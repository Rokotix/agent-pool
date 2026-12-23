// One made-up account, engines that share its config, and a stand-in for Anthropic that treats refresh tokens the
// strict way: each works once, and one that comes a second time ends the whole sign-in.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnv } from './app-server.mjs';
import { freePort, listen, stopAll, throwawayFolder, track } from './cleanup.mjs';
import { sleep, until } from './wait.mjs';

const SUPPORT = dirname(fileURLToPath(import.meta.url));
const PRELOAD = pathToFileURL(join(SUPPORT, 'fake-sign-in.mjs')).href;
const ENTRY = resolve(SUPPORT, '..', '..', 'engine', 'src', 'index.js');
const HOUR = 3_600_000;
export const KEY = 'tc-made-up-pool-key';

async function bodyOf(req) {
  let text = '';
  for await (const part of req) text += part;
  return text;
}

async function answerRenewal(service, req, res) {
  const { refresh_token: token } = JSON.parse(await bodyOf(req));
  service.renewals.push(token);
  await service.before();
  if (res.destroyed) return;                       // who asked is gone, so nothing was used up
  if (service.ended || !service.live.delete(token)) {
    service.ended = true;
    res.writeHead(400).end('{"error":"invalid_grant","error_description":"Refresh token not found or invalid"}');
    return;
  }
  res.end(JSON.stringify(service.issue(`renewed-${service.renewals.length}`)));
}

async function signInService() {
  const service = {
    live: new Set(), renewals: [], ended: false, before: async () => {},
    issue(name) {
      service.live.add(`refresh-${name}`);
      return { access_token: `access-${name}`, refresh_token: `refresh-${name}`, expires_in: 8 * 3600 };
    },
    /** Whether the sign-in saved in `row` can still be renewed. */
    alive: row => !service.ended && service.live.has(row.refreshToken),
  };
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/oauth/token') return answerRenewal(service, req, res);
    await bodyOf(req);
    const name = (req.headers.authorization || '').replace('Bearer access-', '');
    const known = !service.ended && (service.live.has(`refresh-${name}`) || service.accepts === name);
    res.writeHead(known ? 200 : 401, { 'content-type': 'application/json' });
    res.end(known ? `{"content":[],"by":"${name}"}` : '{"type":"error","error":{"type":"authentication_error","message":"no"}}');
  });
  return Object.assign(service, await listen(server));
}

function configFile(dir, url) {
  const file = join(dir, 'agent-pool.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const write = config => writeFileSync(file, JSON.stringify(config));
  write({
    proxy: { apiKey: KEY }, upstream: url, autoUpdate: false,
    accounts: [{ id: 'a', name: 'A', type: 'oauth', accessToken: 'access-0', refreshToken: 'refresh-0' }],
  });
  const change = patch => {
    const config = read();
    Object.assign(config.accounts[0], patch);
    write(config);
  };
  return { file, read, write, change, row: () => read().accounts[0] };
}

/** What a request to the proxy at `port` gets: its status, the sign-in it was served by, and how long it took. */
export async function ask(port) {
  const start = Date.now();
  const response = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
    body: '{"model":"claude-sonnet-5-5","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}',
  });
  const answer = await response.json();
  return { status: response.status, by: answer.by, ms: Date.now() - start, answer };
}

/** `left`: how long the account's token still works, in ms (a renewal is due five minutes before the end). */
export async function signInWorld(t, { left = 60_000 } = {}) {
  const dir = throwawayFolder(), service = await signInService(), config = configFile(dir, service.url);
  t.after(async () => {
    await stopAll();
    service.close();
  });
  service.live.add('refresh-0');
  config.change({ expiresAt: Date.now() + left });
  const noRoom = join(dir, 'no-room');
  const env = {
    ...isolatedEnv(dir), TEAMCLAUDE_CONFIG: config.file, TEAMCLAUDE_DISABLE_AUTOUPDATE: '1', NO_COLOR: '1',
    SIGN_IN_URL: service.url, NO_ROOM: noRoom, REFUSED_LOG: join(dir, 'refused'),
  };
  const run = (args, more) => {
    const child = track(spawn(process.execPath, ['--import', PRELOAD, ENTRY, ...args],
      { cwd: dir, env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] }));
    child.said = '';
    for (const out of [child.stdout, child.stderr]) out.on('data', d => { child.said += d; });
    return child;
  };
  const proxy = async more => {
    const port = await freePort(), whole = config.read();
    config.write({ ...whole, proxy: { ...whole.proxy, port } });
    const child = run(['server', '--headless'], more);
    await until('the proxy', () => child.said.includes('Run Claude through proxy'), 30_000, () => child.said);
    const reload = () => fetch(`http://127.0.0.1:${port}/teamclaude/reload`, { method: 'POST', headers: { 'x-api-key': KEY } });
    return { child, ask: () => ask(port), reload };
  };
  return {
    dir, env, preload: PRELOAD, service, config, run, proxy, sleep, until,
    fillDisk: () => writeFileSync(noRoom, ''), makeRoom: () => rmSync(noRoom),
    signInAgain: () => {
      service.issue('again');
      config.change({ accessToken: 'access-again', refreshToken: 'refresh-again', expiresAt: Date.now() + 9 * HOUR });
    },
  };
}
