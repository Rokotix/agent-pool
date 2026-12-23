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

import { createServer, request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, chmod, rename } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createIde } from './ide.mjs';
import { createActivity, demoActivity } from './activity.mjs';
import { createRules, rulesFile } from './rules.mjs';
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

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');                          // agent-pool (this file is src/server/server.mjs)
const ENGINE = process.env.AP_ENGINE_DIR || join(ROOT, 'engine');   // vendored teamclaude runtime
const ENTRY = join(ENGINE, 'src', 'index.js');
// As a file:// URL: Windows refuses to import a plain path (C:\...).
const engineModule = file => import(pathToFileURL(join(ENGINE, 'src', file)).href);
// DEMO=1: a separate data dir with fake accounts and simulated live data, for trying the UI.
const DEMO = process.env.DEMO === '1';
// AP_DATA_DIR: where config, state and backups live (the desktop app points it at the OS app-data folder).
const DATA_DIR = process.env.AP_DATA_DIR || join(ROOT, DEMO ? 'data-demo' : 'data');
const CONFIG_PATH = join(DATA_DIR, 'agent-pool.json');
const UI_PORT = Number(process.env.UI_PORT) || 4747;
const PROXY_PORT = Number(process.env.TC_PORT) || (DEMO ? 3467 : 3466);
const RESERVED_PORTS = new Set([3456]);                          // the other teamclaude's port
const TOKEN = randomBytes(24).toString('base64url');

if (!existsSync(ENTRY)) {
  console.error(`teamclaude not found at ${ENTRY}`);
  process.exit(1);
}
if (RESERVED_PORTS.has(PROXY_PORT) || PROXY_PORT === UI_PORT) {
  console.error(`TC_PORT=${PROXY_PORT} is not allowed (3456 belongs to the other teamclaude, or it equals UI_PORT).`);
  process.exit(1);
}

// ── isolated config ─────────────────────────────────────────

async function ensureConfig() {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(CONFIG_PATH)) {
    const cfg = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
    const port = cfg?.proxy?.port;
    if (RESERVED_PORTS.has(port)) {
      throw new Error(`${CONFIG_PATH} uses port ${port}, which belongs to the other teamclaude. Change proxy.port first.`);
    }
    return;
  }
  const { createDefaultConfig } = await engineModule('config.js');
  const cfg = createDefaultConfig();
  cfg.proxy.port = PROXY_PORT;
  cfg.autoUpdate = false;
  if (DEMO) cfg.accounts = demoAccounts();
  await writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  await chmod(CONFIG_PATH, 0o600);
}

// ── demo data ──────────────────────────────────────────────

function demoAccounts() {
  const team = { organizationType: 'claude_team', seatTier: 'team_standard' };
  return [
    { name: 'max-01@example.com', hasClaudeMax: true, priority: 0 },
    { name: 'max-02@example.com', hasClaudeMax: true, priority: 0 },
    { name: 'max-03@example.com', hasClaudeMax: true, priority: 0 },
    { name: 'max-04@example.com', hasClaudeMax: true, priority: 1, cordoned: true },
    { name: 'pro-01@example.com', hasClaudePro: true, priority: 2 },
    { name: 'pro-02@example.com', hasClaudePro: true, priority: 2, endsAt: '2027-01-15T00:00:00.000Z' },
    { name: 'pro-03@example.com', hasClaudePro: true, priority: 2, disabled: true },
    { name: 'team-01@example.com', ...team, orgName: 'Example Co', priority: 1, routing: 'socks5h://demo:***@proxy.example.com:1080' },
    { name: 'codex-01@example.com', type: 'oauth', provider: 'codex', priority: 0 },
    { name: 'api-1', type: 'apikey', priority: 100 },
    { name: 'max-05@example.com', hasClaudeMax: true, priority: 0 },
    { name: 'max-06@example.com', hasClaudeMax: true, priority: 1 },
    { name: 'max-07@example.com', hasClaudeMax: true, priority: 1, endsAt: '2027-02-01T00:00:00.000Z' },
    { name: 'pro-04@example.com', hasClaudePro: true, priority: 2 },
    { name: 'pro-05@example.com', hasClaudePro: true, priority: 3, cordoned: true },
    { name: 'team-02@example.com', ...team, orgName: 'Example Co', priority: 1 },
    { name: 'team-03@example.com', ...team, orgName: 'Acme Labs', priority: 2, disabled: true },
    { name: 'codex-02@example.com', type: 'oauth', provider: 'codex', priority: 0 },
    { name: 'codex-03@example.com', type: 'oauth', provider: 'codex', priority: 1 },
    { name: 'api-2', type: 'apikey', priority: 100 },
  ].map((a, i) => ({ type: 'oauth', source: 'demo', id: `demo-${i + 1}`, ...a }));
}

// Deterministic pseudo-random in [0,1) per (seed, salt), so numbers stay put between polls.
function rnd(seed, salt) {
  let h = 2166136261;
  for (const c of `${seed}:${salt}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

const demoState = { current: null };

function demoStatus(cfg) {
  const now = Date.now();
  const H = 3600_000;
  const accts = cfg?.accounts || [];
  const usable = accts.filter(a => !a.disabled && !a.cordoned);
  if (!usable.some(a => a.name === demoState.current)) demoState.current = usable[0]?.name ?? null;
  const models = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];
  const drift = (now / 60_000) % 60 / 600;   // creeps up ~0.1 per hour, so the bars move a little
  const codexNow = usable.find(a => a.provider === 'codex')?.name ?? null;
  return {
    currentAccount: demoState.current,
    currentAccounts: { anthropic: demoState.current, codex: codexNow },
    sessions: { active: 7, known: 23 },
    modelFallback: [],
    accounts: accts.map((a, i) => {
      const off = a.disabled;
      const isApi = a.type === 'apikey';
      const codex = a.provider === 'codex';
      const h5 = isApi ? null : Math.min(1, rnd(a.name, 'h5') * 0.95 + (a.name === demoState.current ? drift : 0) + (i === 2 ? 0.4 : 0));
      const d7 = isApi ? null : Math.min(1, 0.15 + rnd(a.name, 'd7') * 0.8);
      const recent = {};
      if (!off && !isApi) {
        const n = Math.floor(rnd(a.name, 'n') * 3);
        for (let k = 0; k < n; k++) recent[codex ? 'gpt-5.5-codex' : models[Math.floor(rnd(a.name, 'm' + k) * models.length)]] = now - Math.floor(rnd(a.name, 't' + k) * 14) * 60_000;
      }
      if (a.name === demoState.current) recent['claude-opus-5-5'] = now - 20_000;
      return {
        name: a.name,
        status: off ? 'disabled' : i === 5 ? 'error' : 'active',
        errorReason: i === 5 ? { message: 'Token refresh failed (demo): sign in again' } : null,
        unavailable: i === 3 ? 'cordoned' : null,
        sessions: off ? 0 : Math.floor(rnd(a.name, 's') * 4),
        usage: {
          totalRequests: Math.floor(rnd(a.name, 'r') * 4000),
          totalInputTokens: Math.floor(rnd(a.name, 'ti') * 9e6),
          totalOutputTokens: Math.floor(rnd(a.name, 'to') * 2e6),
          lastUsed: off ? null : Math.max(now - Math.floor(rnd(a.name, 'lu') * 90) * 60_000, ...Object.values(recent)),
          recentModels: recent,
        },
        quota: isApi ? {} : {
          unified5h: h5, unified5hReset: now + (1 + rnd(a.name, 'r5') * 4) * H,
          unified7d: d7, unified7dReset: now + (12 + rnd(a.name, 'r7') * 140) * H,
          ...(codex ? {} : { unified7dSonnet: Math.min(1, d7 * 0.7), unified7dSonnetReset: now + (12 + rnd(a.name, 'r7') * 140) * H }),
          ...(a.hasClaudeMax ? { unified7dFable: Math.min(1, rnd(a.name, 'f') * 0.9), unified7dFableReset: now + 50 * H } : {}),
          unified7dSeenAt: now - 30_000,
        },
      };
    }),
  };
}

// switch / release need a running server; in demo they act on the simulation.
function demoJob(args) {
  const id = String(++jobSeq);
  let out;
  if (args[0] === 'switch' && args[1]) { demoState.current = args[1]; out = `[demo] Now preferring "${args[1]}"\n`; }
  else if (args[0] === 'switch') out = '[demo] switch needs an account name\n';
  else out = `[demo] Released the conversations on "${args[1]}"\n`;
  const job = { id, args, child: null, out, running: false, code: 0, listeners: new Set(), started: Date.now() };
  jobs.set(id, job);
  return job;
}

async function readConfig() {
  try { return JSON.parse(await readFile(CONFIG_PATH, 'utf8')); } catch { return null; }
}

function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(TEAMCLAUDE_|TEAMROUTER_)/.test(k) || k === 'TC_ACCT') continue;
    env[k] = v;
  }
  env.TEAMCLAUDE_CONFIG = CONFIG_PATH;
  env.TEAMROUTER_CONFIG = CONFIG_PATH;
  env.AGENT_POOL_RULES = rulesFile(DATA_DIR);
  env.TEAMCLAUDE_DISABLE_AUTOUPDATE = '1';
  env.TEAMROUTER_DISABLE_AUTOUPDATE = '1';
  env.NO_COLOR = '1';
  env.FORCE_COLOR = '0';
  return env;
}

function portOpen(port) {
  return new Promise(res => {
    const s = createConnection({ host: '127.0.0.1', port });
    const done = v => { s.destroy(); res(v); };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(800, () => done(false));
  });
}

// ── command policy ──────────────────────────────────────────

const ALLOWED = new Set([
  'login', 'import', 'accounts', 'status', 'env', 'alias', 'codex-config', 'switch',
  'remove', 'disable', 'enable', 'cordon', 'uncordon', 'release', 'priority', 'ends',
  'rename', 'route', 'routes', 'routing', 'threshold', 'distribute', 'expiry', 'probe',
  'warmup', 'api', 'encryption', 'local', 'service', 'version', 'help',
]);
const REFUSED = {
  server: 'Use the power button in the header.',
  run: 'Needs a real terminal. Copy the command from Settings → Connect.',
  attach: 'Needs a real terminal.',
  dashboard: 'The browser dashboard is turned off; this app shows the same information.',
  update: 'Updating the global install would affect the main proxy on this machine (:3456).',
  callback: 'Syncing tokens between installs could clash with the running proxy.',
  statusline: 'Only used inside Claude Code.',
  'stop-hook': 'Only used inside Claude Code.',
};

function checkArgs(args) {
  if (!Array.isArray(args) || args.length === 0 || args.length > 40) return 'Empty or too long command.';
  for (const a of args) {
    if (typeof a !== 'string' || a.length > 4000 || a.includes('\0')) return 'Invalid argument.';
  }
  const [cmd, ...rest] = args;
  if (REFUSED[cmd]) return `"${cmd}" is blocked: ${REFUSED[cmd]}`;
  if (!ALLOWED.has(cmd)) return `Command not allowed: ${cmd}`;
  if ((cmd === 'alias' || cmd === 'codex-config') && rest.some(a => a === '--install' || a === '--uninstall')) {
    return `${cmd} --install/--uninstall writes outside agent-pool (shell rc / ~/.codex). Only printing is allowed.`;
  }
  if (cmd === 'service' && !['status', 'print'].includes(rest[0])) {
    return 'service install/uninstall would replace the LaunchAgent of the main proxy on this machine (:3456). Only status/print are allowed.';
  }
  return null;
}

// ── jobs (one-shot commands with streamed output and stdin) ─

const jobs = new Map();
let jobSeq = 0;
const MAX_OUT = 512 * 1024;

function emit(target, chunk) {
  target.out += chunk;
  if (target.out.length > MAX_OUT) target.out = target.out.slice(-MAX_OUT);
  for (const res of target.listeners) res.write(`data: ${JSON.stringify({ t: chunk })}\n\n`);
}
function finish(target, code) {
  target.code = code;
  target.running = false;
  for (const res of target.listeners) { res.write(`data: ${JSON.stringify({ exit: code })}\n\n`); res.end(); }
  target.listeners.clear();
}

function startJob(args) {
  const id = String(++jobSeq);
  const child = spawn(process.execPath, [ENTRY, ...args], {
    cwd: DATA_DIR, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'],
  });
  const job = { id, args, child, out: '', running: true, code: null, listeners: new Set(), started: Date.now() };
  jobs.set(id, job);
  child.stdout.on('data', d => emit(job, d.toString()));
  child.stderr.on('data', d => emit(job, d.toString()));
  child.on('error', e => emit(job, `\n[ui] ${e.message}\n`));
  child.on('close', code => finish(job, code));
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => { if (job.running) { emit(job, '\n[ui] over 15 minutes, stopping the command.\n'); child.kill('SIGTERM'); } }, 15 * 60_000);
  child.on('close', () => clearTimeout(timer));
  for (const [k, j] of jobs) if (!j.running && jobs.size > 30) jobs.delete(k);
  return job;
}

// Runs a command to completion and returns its output (for data the page renders).
function runCapture(args, timeoutMs = 20_000) {
  return new Promise(res => {
    const child = spawn(process.execPath, [ENTRY, ...args], { cwd: DATA_DIR, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('close', code => { clearTimeout(t); res({ code, out, err }); });
    child.on('error', e => { clearTimeout(t); res({ code: -1, out, err: e.message }); });
  });
}

// ── managed proxy server ───────────────────────────────────

const proxy = { child: null, out: '', listeners: new Set(), running: false, code: null, startedAt: null };

async function startProxy() {
  if (DEMO) return 'Demo mode: the fake accounts have no tokens, so the proxy cannot start.';
  if (proxy.child) return 'The proxy is already running.';
  const cfg = await readConfig();
  const port = cfg?.proxy?.port;
  if (!port) return 'Could not read proxy.port from the config.';
  if (RESERVED_PORTS.has(port)) return `Port ${port} belongs to the main proxy on this machine (:3456); change proxy.port.`;
  if (await portOpen(port)) return `Something else is listening on port ${port}. Not starting, to avoid a clash.`;
  proxy.out = '';
  proxy.code = null;
  const child = spawn(process.execPath, [ENTRY, 'server', '--headless'], {
    cwd: DATA_DIR, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'],
  });
  proxy.child = child;
  proxy.running = true;
  proxy.startedAt = Date.now();
  syncAwake();
  child.stdout.on('data', d => emit(proxy, d.toString()));
  child.stderr.on('data', d => emit(proxy, d.toString()));
  child.on('error', e => emit(proxy, `\n[ui] ${e.message}\n`));
  child.on('close', code => {
    emit(proxy, `\n[ui] proxy stopped (exit ${code}).\n`);
    proxy.child = null; proxy.running = false; proxy.code = code;
    syncAwake();
  });
  return null;
}

function stopProxy() {
  if (!proxy.child) return 'The proxy is not running.';
  proxy.child.kill('SIGTERM');
  const c = proxy.child;
  setTimeout(() => { if (proxy.child === c) c.kill('SIGKILL'); }, 8000);
  return null;
}

function shutdown() {
  remote?.close();
  awake.set(false);
  telegram?.close();
  runner.close();
  hook?.close();
  if (proxy.child) proxy.child.kill('SIGTERM');
  for (const j of jobs.values()) if (j.running) j.child.kill('SIGTERM');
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

// ── data for the page ──────────────────────────────────────

function maskUrl(u) {
  if (typeof u !== 'string') return u ?? null;
  return u.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@');
}

const { providerOf } = await engineModule('provider.js');

async function accountsView() {
  const cfg = await readConfig();
  const list = (cfg?.accounts || []).map((a, i) => ({
    index: i,
    id: a.id ?? null,
    name: a.name,
    email: a.email ?? null,
    type: a.type ?? null,
    provider: (() => { try { return providerOf(a); } catch { return a.provider ?? null; } })(),
    tier: a.hasClaudeMax ? 'Max' : a.hasClaudePro ? 'Pro' : a.longLived ? 'long-lived'
      : a.organizationType === 'claude_team' ? 'Team' : a.organizationType === 'claude_enterprise' ? 'Enterprise'
      : a.type === 'apikey' ? 'API key' : null,
    mirrored: a.source === 'agent-pool-mirror' && !a.accessToken && !a.apiKey,
    priority: a.priority ?? 0,
    disabled: !!a.disabled,
    cordoned: !!a.cordoned,
    endsAt: a.endsAt ?? null,
    routing: maskUrl(a.routing),
  }));
  // Shown top to bottom in rotation order: lower priority first, config order among equals.
  return list.sort((x, y) => x.priority - y.priority || x.index - y.index);
}

function httpGetJson(port, path, apiKey) {
  return new Promise(res => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { 'x-api-key': apiKey }, timeout: 4000 }, r => {
      let b = '';
      r.on('data', d => { b += d; });
      r.on('end', () => { try { res(JSON.parse(b)); } catch { res(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => res(null));
    req.end();
  });
}

const { servingRows, recentModelLabels } = await engineModule('dashboard.js');
const AM = await engineModule('account-manager.js').catch(() => ({}));

function settingsView(cfg) {
  let distribute = 'off', expiry = false;
  try { distribute = AM.distributionMode(cfg.distributeSessions); } catch {}
  if (distribute === 'even') distribute = 'on';
  try { expiry = !!AM.resolveExpiryRouting(cfg.expiryRouting).enabled; } catch {}
  const t = Number(cfg.switchThreshold);
  return {
    threshold: Number.isFinite(t) ? Math.round(t * 1000) / 10 : 98,
    distribute,
    scoring: typeof cfg.adaptiveDistribution?.scoring === 'string' ? cfg.adaptiveDistribution.scoring : '',
    expiry,
    probe: Number(cfg.quotaProbeSeconds) || 0,
    warmup: Number(cfg.warmupSeconds) || 0,
    warmupSchedule: cfg.warmupSchedule || null,
    stop: { mode: cfg.stopWhenOut?.accounts?.length ? (cfg.stopWhenOut.mode === 'any' ? 'any' : 'all') : 'off', accounts: cfg.stopWhenOut?.accounts || [] },
    routes: (Array.isArray(cfg.routes) ? cfg.routes : []).map(r => ({
      name: r.name,
      match: Array.isArray(r.match) ? r.match : r.match ? [r.match] : [],
      accounts: Array.isArray(r.accounts) && r.accounts.length ? r.accounts.map(String) : null,
    })),
  };
}

// Quota fractions (0..1) and reset times (epoch ms) for one account, from a live
// status row or a saved state entry; both carry the same `quota` object.
function quotaView(q) {
  if (!q || typeof q !== 'object') return null;
  const ms = v => (v == null ? null : Number(v) < 1e12 ? Number(v) * 1000 : Number(v));
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = {
    h5: num(q.unified5h), h5Reset: ms(q.unified5hReset),
    d7: num(q.unified7d), d7Reset: ms(q.unified7dReset),
    sonnet: num(q.unified7dSonnet), sonnetReset: ms(q.unified7dSonnetReset),
    fable: num(q.unified7dFable), fableReset: ms(q.unified7dFableReset),
    seenAt: ms(q.unified7dSeenAt ?? q.unified5hSeenAt ?? q.unifiedStatusSeenAt),
  };
  return Object.values(out).some(v => v != null) ? out : null;
}

async function savedQuota() {
  const statePath = CONFIG_PATH.replace(/\.json$/, '.state.json');
  try {
    const st = JSON.parse(await readFile(statePath, 'utf8'));
    return Array.isArray(st.quota) ? st.quota : [];
  } catch { return []; }
}

const currentNames = status => [...new Set([status?.currentAccount, ...Object.values(status?.currentAccounts || {})].filter(Boolean))];

async function withLive(list, cfg, status) {
  const rows = status?.accounts || [];
  const saved = rows.length ? [] : await savedQuota();
  // One account in use per provider: Claude and Codex requests run side by side.
  const inUse = new Set(currentNames(status));
  return list.map(a => {
    const row = rows.find(r => r.name === a.name);
    const st = row ? null : saved.find(e => a.id && e.id === a.id) ?? saved.find(e => e.name === a.name);
    const u = row?.usage || {};
    return {
      ...a,
      live: row ? {
        active: inUse.has(a.name),
        status: row.status ?? null,
        unavailable: row.unavailable ?? null,
        error: row.errorReason?.message ?? row.errorReason?.reason ?? null,
        sessions: row.sessions ?? 0,
        requests: u.totalRequests ?? 0,
        tokens: (u.totalInputTokens || 0) + (u.totalOutputTokens || 0) + (u.totalCacheReadTokens || 0) + (u.totalCacheCreationTokens || 0),
        lastUsed: u.lastUsed ?? null,
        rateLimitedUntil: row.rateLimitedUntil ?? null,
        recentModels: (() => { try { return recentModelLabels(u, Date.now()); } catch { return []; } })(),
      } : null,
      quota: quotaView(row?.quota ?? st?.quota),
      quotaSource: row ? 'live' : st?.quota ? 'saved' : null,
    };
  });
}

const WIN = process.platform === 'win32';

// The command that starts the engine's `run` in the user's terminal. In the desktop app the engine runs on
// the app's own binary in Node mode; on Windows the terminal is PowerShell.
function runLine() {
  const q = s => JSON.stringify(s);
  const vars = { TEAMCLAUDE_CONFIG: CONFIG_PATH, TEAMROUTER_CONFIG: CONFIG_PATH, TEAMCLAUDE_DISABLE_AUTOUPDATE: '1', TEAMROUTER_DISABLE_AUTOUPDATE: '1' };
  const electron = !!process.versions.electron;
  if (electron) vars.ELECTRON_RUN_AS_NODE = '1';
  const node = electron || WIN ? q(process.execPath) : 'node';
  if (WIN) return Object.entries(vars).map(([k, v]) => `$env:${k}=${q(v)}; `).join('') + `& ${node} ${q(ENTRY)} run`;
  return Object.entries(vars).map(([k, v]) => `${k}=${v === '1' ? v : q(v)} `).join('') + `${node} ${q(ENTRY)} run`;
}

const rules = createRules({ dataDir: DATA_DIR, readOnly: DEMO });
const ide = createIde({ dataDir: DATA_DIR, port: async () => (await readConfig())?.proxy?.port ?? PROXY_PORT });
// The chats of those devices, for Telegram (see tap.mjs).
const tap = createTap({ wanted: () => telegram.linked, onAnswer: (chat, a) => telegram.answer(chat, a) });
// Remote access for the user's other devices, over a Cloudflare Tunnel (see remote.mjs).
const remote = createRemote({
  dataDir: DATA_DIR, engineDir: ENGINE, childEnv, demo: DEMO, readConfig, tap,
  proxyPort: async () => (await readConfig())?.proxy?.port ?? null,
  getStatus: async () => {
    const cfg = await readConfig();
    const port = cfg?.proxy?.port;
    return port && await portOpen(port) ? httpGetJson(port, '/teamclaude/status', cfg.proxy.apiKey) : null;
  },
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
  getSessions: async () => {
    const cfg = await readConfig(), port = cfg?.proxy?.port;
    return port && await portOpen(port) ? (await httpGetJson(port, '/teamclaude/chats', cfg.proxy.apiKey))?.sessions || [] : [];
  },
  onUser: (chat, u) => telegram.said(chat, u),
  onAnswer(chat, a) { routed.delete(chat.id); telegram.answer(chat, a); },
  onStep: (chat, s) => telegram.step(chat, s),
  onResult: (id, call) => telegram.prompts.settle(id, call.tool, call.input),
});
const demoChats = () => [
  { id: 'demo-a', agent: 'Claude', where: 'CLI', project: 'shop-api', title: 'Fix the login redirect', active: true, lastSeen: Date.now() - 20_000 },
  { id: 'demo-b', agent: 'Claude', where: 'IDE', project: 'website', title: 'Pricing page', active: true, lastSeen: Date.now() - 180_000 },
  { id: 'demo-c', agent: 'Codex', where: 'IDE', project: 'shop-api', title: '', active: false, lastSeen: Date.now() - 1500_000 },
];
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
  dropWaiting,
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
/** Forgets the messages that wait for the run in this chat to end. Returns how many there were. */
function dropWaiting(id) {
  const n = waiting.get(id)?.length || 0;
  waiting.delete(id);
  return n;
}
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
  const port = (await readConfig())?.proxy?.port;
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
      telegram.runEnded(chat.id);
      // The answer goes out before the next turn begins. Looked at twice, as a look under way may miss the last lines.
      const look = () => chats.scan().catch(() => {});
      look().then(look).then(async () => {
        if (!runner.busy(chat.id)) telegram.runEnded(chat.id);
        const next = waiting.get(chat.id);
        waiting.delete(chat.id);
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
    const stopped = Object.entries(status?.stopped || {}).filter(([, v]) => v).map(([provider, v]) => ({ provider, ...v }));
    const lines = quotaAlerts(status && await withLive(await accountsView(), cfg, status), { threshold: settingsView(cfg).threshold / 100, stopped });
    for (const l of lines) telegram.alert(l);
  } catch { /* the next look tries again */ }
}, Number(process.env.AP_ALERT_MS) || 30_000).unref();

const awake = createAwake();
function syncAwake() { awake.set(appSettings.keepAwake && proxy.running); }

// One order change at a time: the timer, the toggle and a drag must not interleave.
let orderQueue = Promise.resolve();
const orderly = fn => { const run = orderQueue.then(fn); orderQueue = run.catch(() => {}); return run; };

async function liveStatus(cfg) {
  if (DEMO) return demoStatus(cfg);
  const port = cfg?.proxy?.port;
  return port && await portOpen(port) ? httpGetJson(port, '/teamclaude/status', cfg.proxy.apiKey) : null;
}

async function applyAutoOrder() {
  if (!appSettings.autoOrder) return;
  const cfg = await readConfig();
  if (!cfg?.accounts?.length) return;
  // Accounts added since: remember the priority they came with.
  const fresh = cfg.accounts.filter(a => a.id && !Object.hasOwn(appSettings.manual, a.id));
  if (fresh.length) await saveAppSettings({ manual: { ...appSettings.manual, ...Object.fromEntries(fresh.map(a => [a.id, a.priority ?? null])) } });
  const list = await withLive(await accountsView(), cfg, await liveStatus(cfg));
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
    const cfg = await readConfig();
    const port = cfg?.proxy?.port;
    activity.record(port && await portOpen(port) ? await httpGetJson(port, '/teamclaude/status', cfg.proxy.apiKey) : null);
  } catch { /* the next sample tries again */ }
}, 15_000).unref();

async function overview() {
  const cfg = await readConfig();
  const port = cfg?.proxy?.port ?? null;
  const up = DEMO ? true : port ? await portOpen(port) : false;
  const status = DEMO ? demoStatus(cfg) : up ? await httpGetJson(port, '/teamclaude/status', cfg.proxy.apiKey) : null;
  return {
    demo: DEMO,
    serving: status ? servingRows(status).map(r => ({ label: r.label, side: r.side, movedFrom: r.movedFrom, accounts: r.accounts.map(x => ({ name: x.name, at: x.at, moved: !!x.from })) })) : [],
    configPath: CONFIG_PATH,
    cliEntry: ENTRY,
    runLine: runLine(),
    platform: process.platform,
    desktop: !!process.env.AP_DESKTOP,
    port,
    up,
    managed: proxy.running,
    pid: proxy.child?.pid ?? null,
    startedAt: proxy.startedAt,
    settings: cfg ? settingsView(cfg) : null,
    accounts: await withLive(await accountsView(), cfg, status),
    current: status?.currentAccount ?? null,
    currents: currentNames(status),
    stopped: Object.entries(status?.stopped || {}).filter(([, v]) => v).map(([provider, v]) => ({ provider, accounts: v.accounts, until: v.until })),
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

function stream(res, target) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  if (target.out) res.write(`data: ${JSON.stringify({ t: target.out })}\n\n`);
  if (!target.running && target.code !== undefined && target.code !== null && target.id) {
    res.write(`data: ${JSON.stringify({ exit: target.code })}\n\n`);
    return res.end();
  }
  target.listeners.add(res);
  res.on('close', () => target.listeners.delete(res));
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
      const job = DEMO && (args[0] === 'switch' || args[0] === 'release') ? demoJob(args) : startJob(args);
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
      const err = await startProxy();
      return send(res, err ? 409 : 200, err ? { error: err } : { ok: true });
    }
    if (req.method === 'POST' && p === '/api/proxy/stop') {
      const err = stopProxy();
      return send(res, err ? 409 : 200, err ? { error: err } : { ok: true });
    }
    if (req.method === 'GET' && p === '/api/proxy/stream') return stream(res, proxy);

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
