// The whole app with a fake Claude Code: /stop ends a run in the background, and nothing that waited for it starts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..'), USER = 42, SESSION = '11111111-1111-4111-8111-111111111111';
const FOREIGN = /^(CLAUDE|ANTHROPIC|CODEX|AP_|UI_PORT$|TC_PORT$|ELECTRON_|(HTTPS?|ALL)_PROXY$)/i;
const dir = mkdtempSync(join(tmpdir(), 'ap-stop-')), at = name => join(dir, name), servers = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child = null;
after(async () => {
  const gone = child && new Promise(r => child.once('exit', r));
  child?.kill();
  await gone;
  for (const s of servers) { s.close(); s.closeAllConnections(); }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
async function until(what, check) {
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`timeout: ${what}\n${sent.map(m => m.text).join('\n--\n')}`);
}
async function serve(answer) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', async () => res.end(JSON.stringify(await answer(req.url.split('/').pop(), body))));
  });
  servers.push(server);
  await new Promise(r => { server.listen(0, '127.0.0.1', r); });
  return server.address().port;
}

let updates = [], update = 1;
const sent = [];
const RESULTS = {
  getMe: () => ({ username: 'pool_bot' }), getWebhookInfo: () => ({ url: '' }), getMyName: () => ({ name: 'Bot' }),
  async getUpdates({ offset = 0 }) {
    updates = updates.filter(u => u.update_id >= offset);
    for (let i = 0; i < 10 && !updates.length; i++) await sleep(25);
    return updates;
  },
  sendMessage: b => ({ message_id: sent.push(b) }),
};
const chat = { id: USER, type: 'private' };
const say = text => {
  const message = { message_id: 1000 + update, chat, date: Math.floor(Date.now() / 1000), text };
  updates.push({ update_id: update++, message });
};
const heard = pattern => until(String(pattern), () => sent.find(m => pattern.test(m.text)));
const runs = () => existsSync(at('runs')) ? readFileSync(at('runs'), 'utf8').trim().split('\n') : [];

async function startApp() {
  for (const d of ['data', 'work', 'bin', 'claude/projects/p']) mkdirSync(at(d), { recursive: true });
  // It works until it is stopped.
  writeFileSync(at('bin/claude'), '#!/bin/sh\necho run >> "$FAKE_RUNS"\ntrap "exit 130" INT\nwhile :; do sleep 0.1; done\n');
  chmodSync(at('bin/claude'), 0o755);
  const line = { type: 'assistant', entrypoint: 'sdk-cli', cwd: at('work'), timestamp: new Date(Date.now() - 60_000).toISOString() };
  const message = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'from before' }] };
  writeFileSync(at(`claude/projects/p/${SESSION}.jsonl`), `${JSON.stringify({ ...line, message })}\n`);
  const bot = await serve(async (method, body) => ({ ok: true, result: await RESULTS[method]?.(JSON.parse(body || '{}')) ?? true }));
  const proxy = await serve(() => ({ sessions: [{ session: SESSION, active: true, lastSeen: Date.now() }] }));
  const ui = await serve(() => ({}));
  await new Promise(r => { servers.pop().close(r); });
  const config = { proxy: { port: proxy, apiKey: 'tc-test' }, autoUpdate: false, accounts: [] };
  writeFileSync(at('data/agent-pool.json'), JSON.stringify(config));
  child = spawn(process.execPath, [join(ROOT, 'src', 'server', 'server.mjs')], { stdio: ['ignore', 'ignore', 'inherit'], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !FOREIGN.test(k))),
    HOME: dir, CLAUDE_CONFIG_DIR: at('claude'), CODEX_HOME: at('codex'), AP_DATA_DIR: at('data'),
    UI_PORT: String(ui), TC_PORT: String(proxy), PATH: `${at('bin')}${delimiter}${process.env.PATH}`, AP_TELEGRAM_API: `http://127.0.0.1:${bot}`, FAKE_RUNS: at('runs'),
  } });
  const url = `http://127.0.0.1:${ui}`;
  const page = await until('the app', () => fetch(url).then(r => r.text()).catch(() => null));
  const headers = { 'x-ui-token': page.match(/const TOKEN = '([^']+)'/)[1], 'content-type': 'application/json' };
  return async (path, body) => {
    const response = await fetch(url + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    return response.json();
  };
}

test('/stop ends the run, and the messages that waited do not start another', { skip: process.platform === 'win32' }, async () => {
  const api = await startApp();
  const { link } = await api('/api/telegram/connect', { token: `123456789:${'A'.repeat(35)}` });
  say(`/start ${link.split('=')[1]}`);
  await heard(/Linked/);
  await api('/api/telegram/options', { control: true });
  await until('the chat', async () => (await api('/api/telegram')).chats.length);
  say('/chats');
  const button = (await heard(/Tap a chat/)).reply_markup.inline_keyboard[0][0].callback_data;
  updates.push({ update_id: update++, callback_query: { id: 'q', data: button, message: { message_id: 1, chat } } });
  await heard(/You are in/);
  say('Do it');
  await until('the run', () => runs().length === 1);
  say('and this');
  await until('it waits', () => sent.filter(m => /still working/.test(m.text)).length === 1);
  say('and that');
  await until('both wait', () => sent.filter(m => /still working/.test(m.text)).length === 2);
  say('/stop');
  await heard(/Stopping… 2 messages that were waiting were not sent\./);
  await heard(/\nStopped\.$/);
  await sleep(1500);
  assert.equal(runs().length, 1, 'nothing started by itself');
  say('/stop');
  await heard(/Nothing is running in this chat/);
});
