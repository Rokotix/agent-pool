#!/usr/bin/env node
// Agent Pool: web UI over the proxy engine in ../../engine (vendored teamclaude), isolated from the main proxy on this machine (:3456).
//
// Isolation:
//   - every teamclaude process started here gets TEAMCLAUDE_CONFIG / TEAMROUTER_CONFIG
//     pointing at data/agent-pool.json (state, certs, usage db, local AI sit beside it),
//     so ~/.config/teamclaude.json is never read or written;
//   - the proxy listens on its own port (TC_PORT, default 3466), never 3456;
//   - commands that write outside this folder (run, update, service install/uninstall,
//     alias/codex-config --install, callback, attach, ...) are refused.
// Node built-ins only. Listens on 127.0.0.1 and requires a per-launch token.

import { createServer } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { basename, join } from 'node:path';
import { createIde } from './ide.mjs';
import { createActivity, demoActivity } from './activity.mjs';
import { createRules } from './rules.mjs';
import { createRemote } from './remote.mjs';
import { autoOrder } from './auto-order.mjs';
import { createAwake } from './awake.mjs';
import { createChats } from './chats.mjs';
import { createTelegram, joined } from './telegram.mjs';
import { createTap } from './tap.mjs';
import { createRunner } from './runner.mjs';
import { CAN_ROUTE, createRoutes, installWrapper } from './routes.mjs';
import { hookEntry, hookServer, setHooks } from './approvals.mjs';
import { createOpenChats, openEntry } from './open-chats.mjs';
import { createQuotaAlerts } from './quota-alerts.mjs';
import { createAccountViews, currentNames, stoppedProviders } from './account-views.mjs';
import { checkArgs } from './command-policy.mjs';
import { demoChats } from './demo.mjs';
import { childEnv, loadEngine } from './engine.mjs';
import { CONFIG_PATH, DATA_DIR, DEMO, ENGINE, ENTRY, PROXY_PORT, ROOT, UI_PORT, checkEnvironment } from './environment.mjs';
import { createJobs, runCapture } from './jobs.mjs';
import { stream } from './live-output.mjs';
import { configuredPort, ensureConfig, readConfig } from './pool-config.mjs';
import { createProxyProcess } from './proxy-process.mjs';
import { askIfUp, askProxy, liveStatus, portOpen, proxyStatus } from './proxy-status.mjs';
import { runLine } from './run-line.mjs';
import { createSettingsView } from './settings-view.mjs';

const TOKEN = randomBytes(24).toString('base64url');

checkEnvironment();
const jobs = createJobs();
const proxy = createProxyProcess({ onChange: () => syncAwake() });




function shutdown() {
  remote?.close();
  awake.set(false);
  telegram?.close();
  runner.close();
  hook?.close();
  proxy.close();
  jobs.close();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Started by the desktop app: it asks over IPC (signals do not reach a child on Windows), and if the app
// goes away without asking, the server goes with it.
if (process.send) {
  process.on('message', m => { if (m?.type === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
}

const engine = await loadEngine();
const views = createAccountViews(engine);
const settingsView = createSettingsView(engine);


const rules = createRules({ dataDir: DATA_DIR, readOnly: DEMO });
const ide = createIde({ dataDir: DATA_DIR, port: async () => (await configuredPort()) ?? PROXY_PORT });
// The chats of those devices, for Telegram (see tap.mjs).
const tap = createTap({ wanted: () => telegram.linked, onAnswer: (chat, a) => telegram.answer(chat, a) });
// Remote access for the user's other devices, over a Cloudflare Tunnel (see remote.mjs).
const remote = createRemote({
  dataDir: DATA_DIR, engineDir: ENGINE, childEnv, demo: DEMO, readConfig, tap,
  proxyPort: async () => (await configuredPort()) ?? null,
  getStatus: async () => proxyStatus(await readConfig()),
});

// ── app settings: what the engine's config has no place for ──

const APP_SETTINGS = join(DATA_DIR, 'app-settings.json');
// manual: account id -> priority from before auto order was turned on, put back when it is turned off
let appSettings = { autoOrder: false, manual: {}, keepAwake: false };
async function saveAppSettings(patch) {
  const next = { ...appSettings, ...patch };
  const tmp = APP_SETTINGS + '.tmp';
  await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, APP_SETTINGS);
  appSettings = next;
}

// ── Telegram: the pool's chats in the user's own bot ──
const chats = createChats({
  getSessions: async () => (await askIfUp(await readConfig(), '/teamclaude/chats'))?.sessions || [],
  onUser: (chat, u) => telegram.said(chat, u),
  onAnswer(chat, a) { routed.delete(chat.id); telegram.answer(chat, a); },
  onStep: (chat, s) => telegram.step(chat, s),
  onResult: (id, call) => telegram.prompts.settle(id, call.tool, call.input),
});
const telegram = createTelegram({
  dataDir: DATA_DIR, demo: DEMO,
  getChats: DEMO ? demoChats : () => [...chats.list(), ...tap.list()].sort((a, b) => b.lastSeen - a.lastSeen),
  conversation: async id => tap.conversation(id) ?? chats.conversation(id),
  getChat: id => (DEMO ? demoChats() : tap.list()).find(c => c.id === id) ?? chats.get(id),
  // The models of a chat, and changing it: in the open chat itself, or for its next run in the background.
  models(chat) {
    if (chat.remote || chat.agent !== 'Claude') throw new Error('The model can only be changed in Claude Code chats on this computer.');
    const { models, model } = routes.models(chat.id);
    return { models: models || ['Default', 'Opus', 'Sonnet', 'Haiku'].map(name => ({ value: name.toLowerCase(), name })), model, open: routes.has(chat.id) };
  },
  setModel: (chat, value) => routes.setModel(chat.id, value),
  state: (chat, change) => routes.state(chat.id, change),
  folder: chat => chats.source(chat.id)?.cwd || null,
  sendToAgent, cancelRun(id) {
    if (!id) return false;
    if (runner.cancel(id)) return true;
    return routes.interrupt(id);
  },
});
setInterval(() => { if (telegram.linked) chats.scan().catch(() => {}); }, 3000).unref();

const RUN_SETTINGS = join(DATA_DIR, 'telegram-run.json'), HOOK_STATE = join(DATA_DIR, 'telegram-hook.json');
let hook = null, runPort = PROXY_PORT;   // hook: { port, secret, close }
const runner = createRunner({
  settings() {
    writeFileSync(RUN_SETTINGS, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://localhost:${runPort}` } }), { mode: 0o600 });
    return RUN_SETTINGS;
  },
});

// Chats open in an editor take messages there (route-wrapper.mjs). Opening one there ends what runs in it in the
// background, once that is done or after a while: two processes in one chat lose messages.
let movedAt = null;
const routes = createRoutes({
  sock: join(DATA_DIR, 'route.sock'),
  // Something was said in an open chat: looked at now, not at the next round. Claude Code writes it down a moment later.
  moved() {
    if (movedAt) return;
    movedAt = setTimeout(() => { movedAt = null; if (telegram.linked) chats.scan().catch(() => {}); }, 400);
  },
  async before(id) {
    for (let i = 0; i < 160 && runner.busy(id); i++) await new Promise(ok => setTimeout(ok, 250));
    if (!runner.busy(id)) return;
    runner.cancel(id);
    for (let i = 0; i < 40 && runner.busy(id); i++) await new Promise(ok => setTimeout(ok, 250));
  },
});
const routed = new Set();    // open chats at work on a message from Telegram: what they ask is asked there too
const waiting = new Map();   // chat id -> messages sent while it was at work, for its next turn
/**
 * A message from Telegram. A chat that is open in an editor gets it there, as if typed, also while it is at work.
 * One that is open nowhere goes on in the background. One that is open where it cannot be reached (a terminal) is
 * closed there first, when the user says so (`sure`) and never while it is at work. Throws with what to tell the user.
 */
async function sendToAgent(chat, msg, sure = false) {
  if (chat.remote) throw new Error('that chat runs on another device, so it can only be read here.');
  const src = chats.source(chat.id);
  if (!src) throw new Error('its transcript is no longer on this computer.');
  if (src.kind !== 'claude') throw new Error('Codex chats can only be read here. Claude Code chats take messages.');
  if (routes.has(chat.id)) {
    routed.add(chat.id);
    telegram.fromHere(chat.id, msg.text);
    const { busy } = await routes.send(chat.id, msg);
    await telegram.expectAnswer(chat.id);
    return telegram.notice(chat, busy ? 'Sent. The agent is at work and reads it at its next step.' : 'Working on it.', chat.id);
  }
  if (runner.busy(chat.id)) {
    waiting.set(chat.id, [...(waiting.get(chat.id) || []), msg]);
    return telegram.notice(chat, 'It is still working. This is sent as soon as it has answered.');
  }
  const port = await configuredPort();
  if (!port || !(await portOpen(port))) throw new Error('the proxy is off.');
  const state = await openChats.state(chat.id);
  if (!sure && (state === 'open' || (state === 'unknown' && !src.oneOff))) {
    const last = (await chats.conversation(chat.id))?.turns.at(-1);
    if (state === 'open' && chat.where === 'IDE' && CAN_ROUTE && !wrapTaken.length) throw new Error('this chat was opened in the editor before Telegram could reach it. Close its tab and open it again, or reload the window, then send this again. That is needed only once.');
    if (state === 'open' && last && !last.answer && !last.stopped) throw new Error('the agent is at work in this chat on the computer, where Telegram cannot write to it. Nothing was stopped. Send this again when it has answered.');
    return telegram.offer(chat, msg, { open: state === 'open' });
  }
  if (state === 'open' && !(await openChats.close(chat.id))) throw new Error('it could not be closed on the computer. Close it there and send this again.');
  const taken = state !== 'closed' && !src.oneOff;
  runPort = port;
  telegram.fromHere(chat.id, msg.text);
  runner.run({
    session: chat.id, cwd: src.cwd, text: msg.text, images: msg.images, model: telegram.modelOf(chat.id), effort: telegram.effortOf(chat.id), mode: telegram.modeOf(chat.id),
    onEnd({ error, cancelled }) {
      if (error) telegram.notice(chat, `${error}`);
      else if (cancelled) telegram.notice(chat, 'Stopped.');
      const next = waiting.get(chat.id); waiting.delete(chat.id);
      // The answer goes out before the next turn begins.
      chats.scan().catch(() => {}).then(async () => {
        if (!next || !telegram.options.control) return;
        try { await sendToAgent(chat, joined(next)); } catch (e) { telegram.notice(chat, `Not sent: ${e.message}`); }
      });
    },
  });
  await telegram.expectAnswer(chat.id);
  telegram.notice(chat, `Working on it.${taken ? `\n\nBack at the computer, open this chat again${chat.where === 'IDE' ? ' from the chat history of your editor, or' : ''} with:\n\`claude --resume ${chat.id}\`` : ''}`, chat.id);
}

/** Whether a session is a chat of the pool. */
async function inPool(id) {
  if (!chats.list().some(c => c.id === id)) await chats.scan();
  return chats.list().some(c => c.id === id);
}
const openChats = createOpenChats({ dataDir: DATA_DIR });

/** What Claude Code is about to ask its user. Null: let it ask on the computer only. */
async function onAsk(j, signal) {
  const id = String(j.session_id || '');
  if (!runner.busy(id)) {
    if (!telegram.options.prompts && !routed.has(id)) return null;
    if (!(await inPool(id)) || !telegram.follows(id)) return null;       // not in the pool, or not followed
  }
  const found = chats.list().find(c => c.id === id) || { id, agent: 'Claude', title: '' };
  const chat = { ...found, project: found.project || basename(String(j.cwd || '')) };   // a new chat has no name yet
  return telegram.ask(chat, { tool: String(j.tool_name || ''), input: j.tool_input, signal });
}

let wrapTaken = [];          // editors with a process wrapper of the user's own
async function wrapEditors() {
  if (DEMO || !CAN_ROUTE) return;
  const sh = join(DATA_DIR, 'claude-in-editor.sh'), on = telegram.options.control;
  if (on) await installWrapper({ dir: DATA_DIR, sock: join(DATA_DIR, 'route.sock') });
  wrapTaken = await ide.wrap(on ? sh : null, sh);
}

/** Makes the hook's listener and Claude Code's settings match the options. */
let hookQueue = Promise.resolve();
function syncHook() {
  const run = hookQueue.then(async () => {
    if (DEMO) return;
    const { prompts, control } = telegram.options;
    let state = null; try { state = JSON.parse(await readFile(HOOK_STATE, 'utf8')); } catch { /* never on */ }
    if ((prompts || control) && !hook) {
      const secret = state?.secret || randomBytes(24).toString('base64url');
      hook = { secret, ...(await hookServer({ port: state?.port, secret, onAsk, onOpen: openChats.report })) };
    }
    const on = prompts || control;
    if (hook) {
      const next = { port: hook.port, secret: hook.secret, installed: on };
      // Noted before the settings are changed, so a crash in between still gets cleaned up.
      await writeFile(HOOK_STATE, JSON.stringify({ ...next, installed: on || !!state?.installed }), { mode: 0o600 });
      const report = control ? await openEntry({ dir: DATA_DIR, port: hook.port, secret: hook.secret }) : null;
      await setHooks({
        PermissionRequest: on ? hookEntry(hook.port, hook.secret) : null, SessionStart: report, Stop: report,
      }, state?.installed ? null : join(DATA_DIR, 'claude-backups'));
      await writeFile(HOOK_STATE, JSON.stringify(next), { mode: 0o600 });
    } else if (state?.installed) {
      await setHooks({ PermissionRequest: null, SessionStart: null, Stop: null });
      await writeFile(HOOK_STATE, JSON.stringify({ ...state, installed: false }), { mode: 0o600 });
    }
    if (control) await routes.listen();
    await wrapEditors();
    if (!control) routes.close();
    if (hook && !prompts && !control) { telegram.prompts.closeAll(); hook.close(); hook = null; }
  });
  hookQueue = run.catch(() => {});
  return run;
}

const quotaAlerts = createQuotaAlerts();
setInterval(async () => {
  if (DEMO || !telegram.options.alerts) return void quotaAlerts(null);
  try {
    const cfg = await readConfig(), status = await liveStatus(cfg);
    const stopped = stoppedProviders(status);
    const lines = quotaAlerts(status && await views.withLive(status), { threshold: settingsView(cfg).threshold / 100, stopped });
    for (const l of lines) telegram.alert(l);
  } catch { /* the next look tries again */ }
}, Number(process.env.AP_ALERT_MS) || 30_000).unref();

const awake = createAwake();
function syncAwake() { awake.set(appSettings.keepAwake && proxy.running); }

// One order change at a time: the timer, the toggle and a drag must not interleave.
let orderQueue = Promise.resolve();
const orderly = fn => { const run = orderQueue.then(fn); orderQueue = run.catch(() => {}); return run; };

async function applyAutoOrder() {
  if (!appSettings.autoOrder) return;
  const cfg = await readConfig();
  if (!cfg?.accounts?.length) return;
  // Accounts added since: remember the priority they came with.
  const fresh = cfg.accounts.filter(a => a.id && !Object.hasOwn(appSettings.manual, a.id));
  if (fresh.length) await saveAppSettings({ manual: { ...appSettings.manual, ...Object.fromEntries(fresh.map(a => [a.id, a.priority ?? null])) } });
  const list = await views.withLive(await liveStatus(cfg));
  const next = autoOrder(list, { threshold: settingsView(cfg).threshold / 100 });
  if (next.every((a, i) => a === list[i] && a.priority === i)) return;
  await remote.editConfig({ op: 'order', accounts: next.map(a => ({ index: a.index, name: a.name })) });
  await remote.reloadProxy();
}

async function setAutoOrder(on) {
  if (on === appSettings.autoOrder) return;
  if (on) {
    await saveAppSettings({ autoOrder: true, manual: {} });
    return applyAutoOrder();
  }
  await remote.editConfig({ op: 'priorities', byId: appSettings.manual });
  await saveAppSettings({ autoOrder: false, manual: {} });
  await remote.reloadProxy();
}
setInterval(() => orderly(applyAutoOrder).catch(e => console.error(`Auto order: ${e.message}`)), 60_000).unref();

const activity = createActivity();
// Sampled here too, so the chart has no holes while no window is open.
setInterval(async () => {
  if (DEMO) return;
  try {
    activity.record(await proxyStatus(await readConfig()));
  } catch { /* the next sample tries again */ }
}, 15_000).unref();

async function overview() {
  const cfg = await readConfig();
  const port = cfg?.proxy?.port ?? null;
  const up = DEMO ? true : port ? await portOpen(port) : false;
  const status = DEMO ? await liveStatus(cfg) : up ? await askProxy(cfg, '/teamclaude/status') : null;
  return {
    demo: DEMO,
    serving: views.serving(status),
    configPath: CONFIG_PATH,
    cliEntry: ENTRY,
    runLine: runLine(),
    platform: process.platform,
    desktop: !!process.env.AP_DESKTOP,
    port,
    up,
    managed: proxy.running,
    pid: proxy.pid,
    startedAt: proxy.startedAt,
    settings: cfg ? settingsView(cfg) : null,
    accounts: await views.withLive(status),
    current: status?.currentAccount ?? null,
    currents: currentNames(status),
    stopped: stoppedProviders(status).map(v => ({ provider: v.provider, accounts: v.accounts, until: v.until })),
    autoOrder: appSettings.autoOrder,
    awake: { wanted: appSettings.keepAwake, active: awake.active, supported: awake.supported },
    sessions: status?.sessions ? { active: status.sessions.active ?? null, known: status.sessions.known ?? null } : null,
    remote: remote.summary(),
    activity: DEMO ? demoActivity() : activity.view(),
  };
}

// ── HTTP ────────────────────────────────────────────────────

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, max = 64 * 1024) {
  return new Promise((res, rej) => {
    let b = '';
    req.setEncoding('utf8');   // a character may be split between two chunks
    req.on('data', d => { b += d; if (b.length > max) { rej(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch (e) { rej(e); } });
  });
}

function tokenOk(req, url) {
  const got = req.headers['x-ui-token'] || url.searchParams.get('token') || '';
  const a = Buffer.from(String(got)), b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = createServer(async (req, res) => {
  // DNS-rebinding guard: only our own host names.
  const host = String(req.headers.host || '');
  if (host !== `127.0.0.1:${UI_PORT}` && host !== `localhost:${UI_PORT}`) return send(res, 403, { error: 'bad host' });
  const url = new URL(req.url, `http://${host}`);
  const p = url.pathname;

  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const html = (await readFile(join(ROOT, 'src', 'ui', 'index.html'), 'utf8')).replace('__UI_TOKEN__', TOKEN);
      return send(res, 200, html, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && (p === '/favicon.svg' || p === '/favicon.ico')) {
      const raw = await readFile(join(ROOT, 'assets', 'logo.svg'), 'utf8').catch(() => null);
      if (!raw) return send(res, 404, { error: 'no logo' });
      // The source logo is black; tint it so it shows on light and dark tab strips.
      const svg = raw.replace(/fill:\s*#000000/g, 'fill: #c4643a').replace(/fill="#000000"/g, 'fill="#c4643a"');
      res.writeHead(200, {
        'content-type': 'image/svg+xml',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      });
      return res.end(svg);
    }
    // Fonts of the Rokotix design system, from node_modules so the app works offline.
    const FONTS = {
      '/fonts/questrial-400.woff2': '@fontsource/questrial/files/questrial-latin-400-normal.woff2',
      '/fonts/plex-sans-400.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2',
      '/fonts/plex-sans-500.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2',
      '/fonts/plex-sans-ext-400.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-400-normal.woff2',
      '/fonts/plex-sans-ext-500.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-500-normal.woff2',
      '/fonts/plex-mono-400.woff2': '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
    };
    if (req.method === 'GET' && FONTS[p]) {
      const body = await readFile(join(ROOT, 'node_modules', FONTS[p])).catch(() => null);
      if (!body) return send(res, 404, { error: 'run npm install' });
      res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' });
      return res.end(body);
    }
    if (req.method === 'GET' && p === '/logo.svg') {
      const svg = await readFile(join(ROOT, 'assets', 'logo.svg')).catch(() => null);
      if (!svg) return send(res, 404, { error: 'no logo' });
      res.writeHead(200, {
        'content-type': 'image/svg+xml',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      });
      return res.end(svg);
    }
    if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (!tokenOk(req, url)) return send(res, 401, { error: 'token' });

    if (req.method === 'GET' && p === '/api/overview') return send(res, 200, await overview());

    if (req.method === 'POST' && p === '/api/run') {
      const { args } = await readBody(req);
      const bad = checkArgs(args);
      if (bad) return send(res, 400, { error: bad });
      const job = jobs.start(args);
      return send(res, 200, { id: job.id });
    }
    // Account order from the list (drag and drop): top is used first.
    if (req.method === 'POST' && p === '/api/accounts/order') {
      const { accounts } = await readBody(req);
      try {
        await orderly(async () => {
          if (appSettings.autoOrder) throw new Error('Auto order is on. Turn it off to set the order by hand.');
          await remote.editConfig({ op: 'order', accounts });
          await remote.reloadProxy();
        });
      } catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/accounts/auto-order') {
      const { on } = await readBody(req);
      try { await orderly(() => setAutoOrder(!!on)); } catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, { ok: true });
    }
    // Stop serving when the chosen accounts are out of quota (engine/src/stop-guard.js).
    if (req.method === 'POST' && p === '/api/stop-rule') {
      const { mode, accounts } = await readBody(req);
      try { await remote.editConfig({ op: 'stop', mode, accounts }); await remote.reloadProxy(); }
      catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/awake') {
      const { on } = await readBody(req);
      if (on && !awake.supported) return send(res, 409, { error: 'Keeping the computer awake needs the desktop app on this system.' });
      await saveAppSettings({ keepAwake: !!on });
      syncAwake();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/capture') {
      const { args } = await readBody(req);
      const bad = checkArgs(args);
      if (bad) return send(res, 400, { error: bad });
      return send(res, 200, await runCapture(args));
    }
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/api\/jobs\/(\d+)\/stream$/))) {
      const job = jobs.get(m[1]);
      if (!job) return send(res, 404, { error: 'no job' });
      return stream(res, job);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/jobs\/(\d+)\/stdin$/))) {
      const job = jobs.get(m[1]);
      if (!job || !job.running) return send(res, 404, { error: 'job not running' });
      const { text } = await readBody(req);
      job.child.stdin.write(String(text ?? '') + '\n');
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/jobs\/(\d+)\/kill$/))) {
      const job = jobs.get(m[1]);
      if (job?.running) job.child.kill('SIGTERM');
      return send(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/proxy/start') {
      const err = await proxy.start();
      return send(res, err ? 409 : 200, err ? { error: err } : { ok: true });
    }
    if (req.method === 'POST' && p === '/api/proxy/stop') {
      const err = proxy.stop();
      return send(res, err ? 409 : 200, err ? { error: err } : { ok: true });
    }
    if (req.method === 'GET' && p === '/api/proxy/stream') return stream(res, proxy.output);

    // Remote access (Cloudflare Tunnel) and the devices allowed through it.
    if (req.method === 'GET' && p === '/api/remote') return send(res, 200, await remote.view());
    if (req.method === 'POST' && (m = p.match(/^\/api\/remote\/(install|login|setup|enable|disable|remove|signout|cancel|device-add|device-remove)$/))) {
      const body = await readBody(req);
      const a = m[1];
      // Long steps (download, browser sign-in, tunnel creation) run in the background; the page polls /api/remote.
      // An error within the first moment (busy, bad host name) is answered directly.
      const bg = async fn => {
        const run = fn();
        run.catch(() => {});
        const early = await Promise.race([run.then(() => null, e => e), new Promise(r => setTimeout(() => r(null), 200))]);
        return early ? send(res, 409, { error: early.message }) : send(res, 202, { ok: true });
      };
      try {
        if (a === 'install') return await bg(remote.install);
        if (a === 'login') return await bg(remote.login);
        if (a === 'setup') return await bg(() => remote.setup(body.hostname));
        if (a === 'remove') return await bg(remote.removeTunnel);
        if (a === 'cancel') { remote.cancel(); return send(res, 200, { ok: true }); }
        if (a === 'signout') { await remote.signOut(); return send(res, 200, { ok: true }); }
        if (a === 'enable' || a === 'disable') { await remote.enable(a === 'enable'); return send(res, 200, { ok: true }); }
        if (a === 'device-add') return send(res, 200, await remote.addDevice(body));
        if (a === 'device-remove') { await remote.removeDevice(body.name); return send(res, 200, { ok: true }); }
      } catch (e) { return send(res, 409, { error: e.message }); }
    }

    // Telegram: link a bot, choose which chats it reports.
    if (req.method === 'GET' && p === '/api/telegram') {
      if (telegram.linked) await chats.scan().catch(() => {});
      return send(res, 200, telegram.view());
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/telegram\/(connect|disconnect|follow|test|options)$/))) {
      const body = await readBody(req);
      try {
        if (m[1] === 'connect') await telegram.connect(body.token);
        else if (m[1] === 'disconnect') { await telegram.disconnect(); runner.close(); await syncHook(); }
        else if (m[1] === 'follow') await telegram.setFollow({ id: body.id, on: body.on, all: body.all, send: body.send });
        else if (m[1] === 'options') {
          if (!telegram.linked) throw new Error('Link Telegram first.');
          await telegram.setOptions(body);
          if (body.control === false) runner.close();
          try { await syncHook(); } catch (e) { if (body.prompts || body.control) { await telegram.setOptions(body.prompts ? { prompts: false } : { control: false }); await syncHook().catch(() => {}); } throw e; }
        }
        else telegram.test();
      } catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, telegram.view());
    }

    // Global rules: the proxy adds them to every request (engine/src/pool-rules.js).
    if (req.method === 'GET' && p === '/api/rules') return send(res, 200, await rules.get());
    if (req.method === 'POST' && p === '/api/rules') {
      const body = await readBody(req, 1024 * 1024);   // rules.mjs has the real limit
      try { return send(res, 200, await rules.save(body)); } catch (e) { return send(res, 400, { error: e.message }); }
    }

    // IDE: point the Claude Code extension of VS Code / Cursor / ... at this pool (writes the IDE's settings.json).
    if (req.method === 'GET' && p === '/api/ide') return send(res, 200, { demo: DEMO, ...(await ide.list()) });
    if (req.method === 'POST' && (m = p.match(/^\/api\/ide\/(connect|disconnect)$/))) {
      if (DEMO) return send(res, 409, { error: 'Demo mode: connecting an IDE is disabled (it would point the IDE at a proxy that does not run).' });
      const { id } = await readBody(req);
      if (typeof id !== 'string') return send(res, 400, { error: 'id required' });
      const done = await (m[1] === 'connect' ? ide.connect(id) : ide.disconnect(id));
      await wrapEditors().catch(e => done.log.push(`Telegram: ${e.message}`));
      return send(res, 200, done);
    }

    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

try {
  await ensureConfig();
  try { appSettings = { ...appSettings, ...JSON.parse(await readFile(APP_SETTINGS, 'utf8')) }; } catch { /* none saved yet */ }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
await remote.init();
await telegram.init();
await syncHook().catch(e => console.error(`Telegram prompts: ${e.message}`));
if (await portOpen(UI_PORT)) {
  console.error(`UI_PORT ${UI_PORT} is busy; run with UI_PORT=<another port>.`);
  process.exit(1);
}
server.listen(UI_PORT, '127.0.0.1', () => {
  const cfgPort = PROXY_PORT;
  console.log(`Agent Pool UI:  http://127.0.0.1:${UI_PORT}/${DEMO ? '   (DEMO, simulated data)' : ''}`);
  console.log(`Config:         ${CONFIG_PATH}`);
  console.log(`Proxy port:     see the config (default ${cfgPort}); never 3456.`);
  console.log('Ctrl+C to quit (a proxy started from the UI stops too).');
  process.send?.({ type: 'ready', url: `http://127.0.0.1:${UI_PORT}/` });
});
