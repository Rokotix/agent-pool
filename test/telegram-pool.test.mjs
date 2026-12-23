// The pool from Telegram: /pool, /accounts, /proxy and /settings, against a made-up Telegram and the app in a
// throwaway folder with made-up accounts. The numbers in the names are the cases of the plan.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..'), ME = 42;
const BOT = ['123456789', 'A'.repeat(35)].join(':');
const HOME = mkdtempSync(join(tmpdir(), 'agent-pool-tg-')), DATA = join(HOME, 'data'), CONFIG = join(DATA, 'agent-pool.json');
const LONG = `${'very-long-name-'.repeat(8)}@example.com`, ODD = '*bold* <b>[x](y)</b> `code`\nline 2';
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
const freePort = () => new Promise(res => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
});

// ── a made-up Telegram, with the limits of the real one ──
const messages = new Map(), sent = [];
let updates = [], updateId = 1, messageId = 100;
function refusal(b) {
  const rows = b.reply_markup?.inline_keyboard || [], all = rows.flat();
  if (!b.text || b.text.length > 4096) return 'message is too long';
  if (all.length > 100) return 'too many buttons';
  if (all.some(x => !x.text || Buffer.byteLength(x.callback_data) > 64)) return 'BUTTON_DATA_INVALID';
  return null;
}
function edit(b) {
  const m = messages.get(b.message_id), next = JSON.stringify([b.text, b.reply_markup]);
  if (!m) return 'message to edit not found';
  m.tries++;
  if (m.last === next) return 'message is not modified';
  Object.assign(m, b, { last: next, edits: m.edits + 1 });
  return null;
}
const METHODS = {
  getMe: () => ({ username: 'pool_bot' }), getWebhookInfo: () => ({ url: '' }), getMyName: () => ({ name: 'Pool' }),
  async getUpdates() {
    for (let i = 0; i < 20 && !updates.length; i++) await sleep(25);
    return updates.splice(0);
  },
  sendMessage(b) {
    const id = messageId++;
    messages.set(id, { ...b, id, edits: 0, tries: 0, last: JSON.stringify([b.text, b.reply_markup]) });
    return { message_id: id };
  },
};
const telegram = createHttp((q, r) => {
  let body = '';
  q.on('data', d => { body += d; });
  q.on('end', async () => {
    const method = q.url.split('/').pop(), b = JSON.parse(body || '{}');
    sent.push({ method, b });
    const no = /^(send|edit)Message/.test(method) && (refusal(b) || (method === 'editMessageText' && edit(b)))
      || (method === 'answerCallbackQuery' && b.callback_query_id === 'old' && 'query is too old');
    if (no) return r.end(JSON.stringify({ ok: false, error_code: 400, description: `Bad Request: ${no}` }));
    r.end(JSON.stringify({ ok: true, result: await METHODS[method]?.(b) ?? true }));
  });
});

// ── the user ──
const say = (text, x = {}) => updates.push({ update_id: updateId++,
  message: { chat: { id: ME, type: 'private' }, from: { username: 'me' }, text, date: Math.floor(Date.now() / 1000), ...x } });
const press = (data, id, x = {}) => updates.push({ update_id: updateId++,
  callback_query: { id: 'new', data, message: { message_id: id, chat: { id: ME } }, ...x } });
const button = (m, label) => m.reply_markup.inline_keyboard.flat().find(b => label.test(b.text));
async function until(what, fn, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timed out: ${what}\n${[...messages.values()].slice(-3).map(m => `${m.id} ${m.text}`).join('\n---\n')}`);
}
/** Sends a command and gives the message that answers it. */
async function ask(text, title) {
  const from = messageId;
  say(text);
  return until(text, () => [...messages.values()].find(m => m.id >= from && title.test(m.text)));
}
/** Presses what a button carries, and waits until the message was edited (or was right already). */
async function pressed(m, data, x) {
  const { tries } = m;
  press(data, m.id, x);
  await until(data, () => m.tries > tries);
  return m;
}
const tap = (m, label) => {
  const b = button(m, label);
  assert(b, `no button ${label} in:\n${m.text}\n${JSON.stringify(m.reply_markup)}`);
  return pressed(m, b.callback_data);
};

// ── the app ──
const account = (n, x = {}) => ({ id: `ID-SECRET-${n}`, name: `user-${n}@example.com`, type: 'oauth', accessToken: `TOKEN-SECRET-${n}`,
  refreshToken: `TOKEN-SECRET-R${n}`, expiresAt: Date.now() + 9e8, priority: n, ...x });
const keyOf = n => createHash('sha256').update(`id:ID-SECRET-${n}`).digest('hex').slice(0, 12);
const config = () => JSON.parse(readFileSync(CONFIG, 'utf8'));
const stored = n => config().accounts.find(a => a.id === `ID-SECRET-${n}`);
const order = () => config().accounts.map((a, i) => [a.priority ?? 0, i, a.id]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  .map(x => Number(x[2].split('-').pop()));
let app, url, token, proxyPort, output = '';
const upstream = createHttp((q, r) => q.resume().on('end', () => r.writeHead(200, { 'content-type': 'application/json' }).end('{}')));
async function api(path, body) {
  const r = await fetch(url + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'x-ui-token': token, 'content-type': 'application/json' } });
  return { status: r.status, ...await r.json() };
}
const control = on => api('/api/telegram/options', { control: on });

before(async () => {
  await new Promise(r => { telegram.listen(0, '127.0.0.1', r); });
  await new Promise(r => { upstream.listen(0, '127.0.0.1', r); });
  const ui = await freePort(), to = `http://127.0.0.1:${upstream.address().port}`;
  proxyPort = await freePort();
  mkdirSync(DATA, { recursive: true });
  const codex = { provider: 'codex', accountId: 'x' };
  const special = { 3: { name: LONG }, 4: { name: ODD }, 5: { name: 'Twin' }, 6: { name: 'twin' }, 9: codex };
  const extra = n => special[n] || (n > 10 ? { name: `${n}-${LONG}` } : {});
  const accounts = Array.from({ length: 30 }, (_, i) => account(i + 1, { upstream: to, ...extra(i + 1) }));
  const proxy = { port: proxyPort, apiKey: 'KEY-SECRET-proxy' };
  writeFileSync(CONFIG, JSON.stringify({ proxy, upstream: to, autoUpdate: false, accounts }));
  const env = { ...process.env, HOME, USERPROFILE: HOME, APPDATA: HOME, CLAUDE_CONFIG_DIR: join(HOME, 'claude'),
    CODEX_HOME: join(HOME, 'codex'),
    AP_DATA_DIR: DATA, UI_PORT: String(ui), TC_PORT: String(proxyPort), AP_TELEGRAM_API: `http://127.0.0.1:${telegram.address().port}` };
  app = spawn(process.execPath, [join(ROOT, 'src/server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [app.stdout, app.stderr]) s.on('data', d => { output += d; });
  url = `http://127.0.0.1:${ui}`;
  const page = await until('the page', () => fetch(url).then(r => r.text(), () => null));
  token = page.match(/const TOKEN = '([^']+)'/)[1];
  const { link } = await api('/api/telegram/connect', { token: BOT });
  say(`/start ${link.split('=')[1]}`);
  await until('linked', () => [...messages.values()].some(m => /^Linked/.test(m.text)));
});
after(async () => {
  const gone = new Promise(r => { app.once('exit', r); });
  app.kill();
  await Promise.race([gone, sleep(5000)]);
  await sleep(500);
  telegram.close();
  upstream.close();
  rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('1, 2: with control off the state can be read, and nothing changed', async () => {
  const menu = await until('the menu', () => sent.findLast(x => x.method === 'setMyCommands'));
  const names = menu.b.commands.map(c => c.command);
  for (const c of ['pool', 'accounts', 'proxy', 'settings']) assert(names.includes(c), c);
  const pool = await ask('/pool', /^Agent Pool/);
  assert.match(pool.text, /The proxy is off\.[\s\S]*Switch threshold: 98%[\s\S]*Only in the app:/);
  assert.match(pool.text, /Turn it on in Agent Pool: Settings → Telegram → Send messages to agents/);
  await tap(pool, /^Settings/);
  assert.match(pool.text, /^Settings\nAuto order: off/);
  assert.deepEqual(pool.reply_markup.inline_keyboard.flat().map(b => b.text), ['Pool', 'Refresh']);
  await tap(pool, /^Pool/);
  await tap(pool, /^Accounts/);
  await tap(pool, /^1\. user-1@/);
  assert.match(pool.text, /^user-1@example\.com\nClaude, place 1 of 30/);
  assert(!button(pool, /Turn|Move|Take|Use/));
  const was = readFileSync(CONFIG, 'utf8');
  const changes = [`off:${keyOf(1)}`, `place:${keyOf(1)}:3`, 'threshold:90', 'auto:on', 'awake:on', 'start', 'rule:all', 'rule:off'];
  for (const d of changes) {
    await pressed(pool, `pool:${d}`);
    assert.match(pool.text, /^Nothing was changed\.[\s\S]*Turn it on in Agent Pool: Settings/, d);
  }
  assert.equal(readFileSync(CONFIG, 'utf8'), was);
  assert.equal((await api('/api/overview')).managed, false);
});

test('1, 3: strangers, old commands and late taps do nothing; a path is not a command', async () => {
  assert.equal((await control(true)).control, true);
  const m = await ask('/accounts@pool_bot', /^Accounts/), from = messageId;
  say('/pool', { chat: { id: 666, type: 'private' } });
  press(`pool:off:${keyOf(1)}`, m.id, { message: { message_id: m.id, chat: { id: 666 } } });
  await pressed(m, `pool:off:${keyOf(1)}`, { id: 'old' });
  assert.match(m.text, /^That tap came in too late, so nothing was done/);
  assert.equal(messageId, from, 'no answer to a stranger');
  assert(!stored(1).disabled);
  await ask('/proxy', /^Proxy/);
  say('/settings', { date: Math.floor(Date.now() / 1000) - 900 });
  const late = await until('an old command', () => [...messages.values()].find(x => /^That was sent a while ago/.test(x.text)));
  assert(!late.reply_markup);
  await ask('/settings/app.js is broken', /^No Claude Code chat/);
  const forAgents = [...messages.values()].filter(x => /^(No Claude|Which chat)/.test(x.text));
  assert.equal(forAgents.length, 1, 'only the path was meant for an agent');
});

test('4: an account is turned off and on, and closed to new conversations', async () => {
  const m = await ask('/accounts', /^Accounts/);
  await tap(m, /^2\. user-2@/);
  const off = button(m, /^Turn off/).callback_data;
  await tap(m, /^Turn off/);
  assert.match(m.text, /^user-2@example\.com is turned off now\.[\s\S]*Now: off/);
  assert.equal(stored(2).disabled, true);
  await pressed(m, off);
  assert.match(m.text, /is turned off already/);
  assert.equal(stored(2).disabled, true, 'the same tap twice does not turn it on');
  await tap(m, /^Turn on/);
  assert(!stored(2).disabled);
  await tap(m, /^Take no new/);
  assert.equal(stored(2).cordoned, true);
  assert.match(m.text, /takes no new conversations now/);
  await tap(m, /^Take new/);
  assert(!stored(2).cordoned);
  assert(!button(m, /^Use it/), 'not while the proxy is off');
  await pressed(m, `pool:use:${keyOf(2)}`);
  assert.match(m.text, /^Not done: the proxy is off/);
});

test('5: an account is moved to a place, also after others were moved', async () => {
  const m = await ask('/accounts', /^Accounts/);
  await tap(m, /^3\. very-long/);
  const up = button(m, /^Move to place 2$/).callback_data;
  press(up, m.id);
  await tap(m, /^Move to place 2$/);
  await until('both taps', () => /in place 2 already/.test(m.text));
  assert.deepEqual(order().slice(0, 4), [1, 3, 2, 4]);
  const list = (await api('/api/overview')).accounts.map(a => ({ index: a.index, name: a.name }));
  assert.equal((await api('/api/accounts/order', { accounts: list.reverse() })).status, 200);
  await pressed(m, up);
  assert.match(m.text, /is in place 2 now/);
  assert.deepEqual(order().slice(0, 3), [30, 3, 29]);
  await pressed(m, `pool:place:${keyOf(3)}:31`);
  assert.match(m.text, /^Not done: the list is shorter now/);
  await pressed(m, `pool:place:${keyOf(1)}:1`);
  assert.equal(order()[0], 1);
  await pressed(m, 'pool:auto:on');
  assert.match(m.text, /^Auto order is on now/);
  const now = order();
  await pressed(m, `pool:place:${keyOf(1)}:9`);
  assert.match(m.text, /^Not done: Auto order is on/);
  assert.deepEqual(order(), now);
  assert(!button(m, /^Move/));
  await pressed(m, 'pool:auto:off');
  assert.equal(order()[0], 1, 'the own order is back');
});

test('6: accounts with one name are not mixed up, and a removed one is gone', async () => {
  const m = await ask('/accounts', /^Accounts/), was = JSON.stringify(config().accounts);
  await pressed(m, `pool:off:${keyOf(5)}`);
  assert.match(m.text, /^Not done: two accounts have this name/);
  assert.equal(JSON.stringify(config().accounts), was);
  const cfg = config();
  writeFileSync(CONFIG, JSON.stringify({ ...cfg, accounts: cfg.accounts.filter(a => a.id !== 'ID-SECRET-7') }));
  for (const d of [`off:${keyOf(7)}`, `place:${keyOf(7)}:1`, `v:account:${keyOf(7)}`]) {
    await pressed(m, `pool:${d}`);
    assert.match(m.text, /hat account is no longer in the pool\.\n\nAccounts/, d);
  }
  assert.equal(config().accounts.filter(a => a.disabled).length, 0);
  writeFileSync(CONFIG, JSON.stringify({ ...config(), accounts: cfg.accounts }));
});

test('7: settings are stored, and only what is offered is taken', async () => {
  const m = await ask('/settings', /^Settings/);
  await tap(m, /^Switch threshold/);
  await tap(m, /^90%/);
  assert.match(m.text, /^The switch threshold is 90% now\.\n\nSettings/);
  assert.equal(config().switchThreshold, 0.9);
  await tap(m, /^Spread/);
  await tap(m, /by time to reset/);
  assert.match(m.text, /^Sessions are spread like this now: adaptive, by time to reset/);
  assert.equal(config().adaptiveDistribution.scoring, 'pressure');
  for (const v of ['on', 'load', 'adaptive:burndown', 'off']) {
    await pressed(m, `pool:spread:${v}`);
    assert.match(m.text, /^Sessions are spread like this now/, v);
  }
  await tap(m, /^Check quota/);
  await tap(m, /^Every 5 min/);
  assert.equal(config().quotaProbeSeconds, 300);
  await pressed(m, 'pool:check:0');
  assert.equal(config().quotaProbeSeconds, 0);
  await tap(m, /^Turn prefer expiring quota on/);
  assert.match(m.text, /Prefer expiring quota: on/);
  await tap(m, /^Turn prefer expiring quota off/);
  if ((await api('/api/overview')).awake.supported) {
    await tap(m, /^Turn keep awake on/);
    assert.match(m.text, /Keep awake: on, once the proxy runs/);
    await tap(m, /^Turn keep awake off/);
  }
  const was = readFileSync(CONFIG, 'utf8');
  for (const d of ['threshold:1', 'threshold:--help', 'spread:x', 'check:1', 'auto:yes', 'rule:x']) {
    await pressed(m, `pool:${d}`);
    assert.match(m.text, /^Not done: that choice is no longer offered/, d);
  }
  await pressed(m, 'pool:constructor:x');
  assert.match(m.text, /^That button is from another version/);
  assert.equal(readFileSync(CONFIG, 'utf8'), was);
});

test('8: the stop rule changes with Save, not with a tick', async () => {
  const m = await ask('/settings', /^Settings/);
  await tap(m, /^Stop when out/);
  assert(!button(m, /^Save/), 'nothing chosen, nothing to save');
  press(`pool:tick:${keyOf(1)}:0`, m.id);
  await pressed(m, `pool:tick:${keyOf(9)}:0`);
  await until('both are chosen', () => /2 chosen here/.test(m.text));
  await tap(m, /^Next/);
  assert.match(m.text, /2 chosen here[\s\S]*Page 2 of 3/);
  assert.equal(config().stopWhenOut, undefined);
  await tap(m, /^Save: stop when any/);
  assert.match(m.text, /^Saved for 2 accounts\.[\s\S]*when any of 2 chosen accounts is out/);
  assert.deepEqual(config().stopWhenOut, { mode: 'any', accounts: ['ID-SECRET-1', 'ID-SECRET-9'] });
  const other = await ask('/settings', /^Settings/);
  await pressed(other, `pool:untick:${keyOf(1)}:0`);
  assert.match(other.text, /^Not done: what was chosen in this message is no longer known/);
  await pressed(await ask('/pool', /^Agent Pool/), 'pool:rule:all');
  assert.equal(config().stopWhenOut.mode, 'any');
  await tap(m, /^Turn it off/);
  assert.equal(config().stopWhenOut, undefined);
});

test('9: the proxy is started, asked about, stopped and started again', { timeout: 120_000 }, async () => {
  const other = await new Promise(r => { const s = createServer(c => c.destroy()).listen(proxyPort, '127.0.0.1', () => r(s)); });
  const m = await ask('/proxy', /^Proxy/);
  assert.match(m.text, /started outside Agent Pool/);
  assert(!button(m, /^(Start|Stop)/));
  await new Promise(r => { other.close(r); });
  await tap(m, /^Refresh/);
  const go = button(m, /^Start the proxy/).callback_data;
  press(go, m.id);
  press(go, m.id);
  await until('started, twice pressed', () => /^The proxy is on already/.test(m.text), 40_000);
  assert.equal((await api('/api/overview')).managed, true);
  await tap(m, /^Stop the proxy/);
  assert.match(m.text, /^Stop the proxy\?\nNo session is active right now\.[\s\S]*start it again from here[\s\S]*go to sleep/);
  const old = button(m, /^Stop it/).callback_data;
  await tap(m, /^Stop it/);
  await until('stopped', () => /^The proxy is off now/.test(m.text), 30_000);
  assert.equal((await api('/api/overview')).up, false);
  await tap(m, /^Start the proxy/);
  await until('the bot outlives the proxy', () => /^The proxy is on now/.test(m.text), 40_000);
  await pressed(m, old);
  assert.match(m.text, /^Not done: the proxy was started again since you were asked/);
  assert.equal((await api('/api/overview')).up, true);
});

test('4: an account is put to use while the proxy runs', async () => {
  const m = await ask('/accounts', /^Accounts/);
  await pressed(m, `pool:v:account:${keyOf(2)}`);
  await tap(m, /^Use it now/);
  assert.match(m.text, /^user-2@example\.com is in use now\.[\s\S]*Now: in use/);
  assert((await api('/api/overview')).currents.includes('user-2@example.com'));
  await pressed(m, `pool:off:${keyOf(8)}`);
  await tap(m, /^Use it now/);
  assert.match(m.text, /is chosen, but it cannot be used right now/);
  const home = await ask('/pool', /^Agent Pool/);
  assert.match(home.text, /The proxy is on, with 0 active sessions\.[\s\S]*(Claude|Codex) uses /);
});

test('10, 11: long names, one message, a deleted message, and nothing secret', async () => {
  const from = messageId, m = await ask('/accounts', /^Accounts/);
  for (let i = 0; i < 2; i++) await tap(m, /^Next/);
  assert.match(m.text, /Page 3 of 3, 30 accounts/);
  await pressed(m, `pool:v:account:${keyOf(4)}`);
  assert(m.text.startsWith('*bold* <b>[x](y)</b> `code` line 2\n') && !m.parse_mode, 'names are shown as they are');
  assert.equal(messageId, from + 1, 'one message for all of it');
  messages.delete(m.id);
  press('pool:v:home', m.id);
  await until('a new one instead', () => messageId === from + 2);
  const all = sent.filter(x => /Message/.test(x.method)).map(x => JSON.stringify(x.b)).join('\n');
  assert.doesNotMatch(all, /SECRET|AAAAAAAA|127\.0\.0\.1|localhost|agent-pool-tg|\p{Extended_Pictographic}/u);
  assert.doesNotMatch(output, /SECRET|AAAAAAAA|Telegram, pool/);
});

test('12: the endpoints of the window answer as before', async () => {
  const auto = on => api('/api/accounts/auto-order', { on });
  assert.equal((await auto(true)).status, 200);
  const { status, error } = await api('/api/accounts/order', { accounts: [] });
  assert.deepEqual([status, error], [409, 'Auto order is on. Turn it off to set the order by hand.']);
  assert.equal((await auto(false)).status, 200);
  assert.match((await api('/api/accounts/order', { accounts: [] })).error, /changed in the meantime/);
  assert.match((await api('/api/stop-rule', { mode: 'all', accounts: ['nobody'] })).error, /Choose at least one/);
  assert.equal((await api('/api/awake', { on: false })).status, 200);
});
