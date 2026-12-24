// "Start 5-hour windows early": the real proxy starts Claude Code once for each account whose window is not running.
// A window starts with a request that carries the account's own token, so that is what is looked at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE, needsClaude } from './support/claude-program.mjs';
import { throwawayFolder } from './support/cleanup.mjs';
import { engineWorld } from './support/engine-world.mjs';
import { ask, POOL_KEY } from './support/remote-world.mjs';
import { until } from './support/wait.mjs';

const WIN = process.platform === 'win32' && 'the stand-in is a script, which Windows cannot run as claude.exe';
const FINDER = new URL('../src/server/claude-program.mjs', import.meta.url).href;
const NEVER = 'http://127.0.0.1:9';        // what the user's own settings say: nothing listens there
const STAND_IN = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.HOME + '/args', JSON.stringify(process.argv.slice(2)) + '\\n');
const r = await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
  body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }) });
await r.text();
process.exit(r.ok ? 0 : 1);
`;
const event = data => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const MESSAGE = { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], usage: { input_tokens: 1, output_tokens: 1 } };
const REPLY = [
  { type: 'message_start', message: MESSAGE },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
].map(event).join('');

const claude = (name, more = {}) => ({
  id: `id-${name}`, name, type: 'oauth', accessToken: `token-${name}`, refreshToken: 'made-up', expiresAt: Date.now() + 86_400_000,
  accountUuid: `uuid-${name}`, orgUuid: `org-${name}`, ...more,
});

/** A home in which only the extension of VS Code brings a Claude Code. */
function homeWith(put) {
  const home = throwawayFolder(), bin = join(home, 'bin');
  const program = join(home, '.vscode', 'extensions', 'anthropic.claude-code-9.0.0', 'resources', 'native-binary');
  for (const dir of [bin, program, join(home, '.claude')]) mkdirSync(dir, { recursive: true });
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: NEVER } }));
  put(join(program, 'claude'));
  const own = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, AGENT_POOL_CLAUDE_FINDER: FINDER, CLAUDE_CONFIG_DIR: join(home, '.claude') };
  return { home, own };
}
/** The proxy with two idle Claude accounts, one that is off, and a Codex account; it looks every 2 seconds. */
async function started(t, own) {
  const reset = Math.floor(Date.now() / 1000) + 18_000, sent = [];
  const answer = (req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/v1/messages')) sent.push(req.headers.authorization);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-utilization': '0.01', 'anthropic-ratelimit-unified-5h-reset': String(reset) }).end(REPLY);
  };
  const accounts = [claude('one'), claude('two'), claude('off', { disabled: true }), claude('codex', { provider: 'codex' })];
  const w = await engineWorld(t, { answer, own, config: { accounts, warmupSeconds: 2 } });
  const warm = async () => JSON.parse((await ask(w.port, { path: '/teamclaude/status', key: POOL_KEY, method: 'GET' })).text).warm;
  const row = async name => (await warm())?.accounts.find(a => a.name === name) ?? {};     // it is there a moment after the port
  return { sent, row };
}
async function bothOnce({ sent, row }) {
  await until('both accounts', async () => (await row('one')).status === 'ok' && (await row('two')).status === 'ok', 30_000);
  await new Promise(done => { setTimeout(done, 5000); });
  assert.deepEqual(sent.sort(), ['Bearer token-one', 'Bearer token-two'], 'each with its own token, and only once');
  assert.deepEqual([(await row('off')).status, (await row('codex')).status], ['never', 'not-applicable']);
}

test('each idle account gets one message of its own, by the Claude Code of the extension', { skip: WIN }, async t => {
  const { home, own } = homeWith(file => {
    writeFileSync(file, STAND_IN);
    chmodSync(file, 0o755);
  });
  await bothOnce(await started(t, own));
  const lines = readFileSync(join(home, 'args'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  for (const args of lines) assert(args.includes('--setting-sources=') && args.includes('--no-session-persistence'), args.join(' '));
});

test('the real Claude Code does that whatever the settings of the user say, and leaves no chat', { skip: needsClaude() }, async t => {
  const { home, own } = homeWith(file => symlinkSync(CLAUDE, file));
  await bothOnce(await started(t, own));
  const chats = join(home, '.claude', 'projects');
  const left = existsSync(chats) ? readdirSync(chats, { recursive: true }).filter(f => f.endsWith('.jsonl')) : [];
  assert.deepEqual(left, []);
});

test('without a Claude Code on this computer it says why', { skip: WIN }, async t => {
  const { own } = homeWith(() => {}), { sent, row } = await started(t, own);
  await until('the reason', async () => (await row('one')).status === 'error', 30_000);
  assert.match((await row('one')).error, /ENOENT/);
  assert.deepEqual(sent, []);
});
