// Starts Agent Pool in a throwaway data folder and checks that the page, the proxy and a config edit work.
//   node scripts/smoke.mjs              the source tree, on this Node
//   node scripts/smoke.mjs --packaged   what electron-builder left in dist/, on its own runtime

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function target() {
  if (!process.argv.includes('--packaged')) return { bin: process.execPath, app: ROOT };
  const dist = join(ROOT, 'dist');
  if (process.platform === 'darwin') {
    const dir = process.arch === 'arm64' ? 'mac-arm64' : 'mac', base = join(dist, dir, 'Agent Pool.app', 'Contents');
    return { bin: join(base, 'MacOS', 'Agent Pool'), app: join(base, 'Resources', 'app') };
  }
  const base = join(dist, process.platform === 'win32' ? 'win-unpacked' : 'linux-unpacked');
  const bin = process.platform === 'win32' ? 'Agent Pool.exe' : readdirSync(base).find(f => /^agent-?pool$/i.test(f.replace(/ /g, '')));
  return { bin: join(base, bin || 'agent-pool'), app: join(base, 'resources', 'app') };
}
const freePort = () => new Promise(res => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
});
const until = async (what, fn) => {
  for (const t = Date.now(); Date.now() - t < 40_000;) {
    if (exited) break;
    const v = await fn().catch(() => null);
    if (v) {
      console.log(`ok  ${what}`);
      return v;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`failed: ${what}`);
};

const { bin, app } = target(), data = mkdtempSync(join(tmpdir(), 'agent-pool-smoke-'));
if (!existsSync(bin) || !existsSync(app)) {
  console.error(`not found: ${bin}\n       or: ${app}`);
  process.exit(1);
}
const ui = await freePort(), port = await freePort(), url = `http://127.0.0.1:${ui}`;
console.log(`${bin}\n${app}`);
let exited = false, out = '';
const child = spawn(bin, [join(app, 'src', 'server', 'server.mjs')], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AP_DATA_DIR: data, UI_PORT: String(ui), TC_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
child.stdout.on('data', d => { out += d; });
child.stderr.on('data', d => { out += d; });
child.on('error', e => {
  out += e.message;
  exited = true;
});
const closed = new Promise(r => child.on('exit', () => {
  exited = true;
  r();
}));

let failed = null;
try {
  const token = await until('the page', async () => (await (await fetch(url)).text()).match(/const TOKEN = '([^']+)'/)?.[1]);
  const api = async (path, body) => {
    const headers = { 'x-ui-token': token, 'content-type': 'application/json' };
    const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
    return j;
  };
  await until('the overview', () => api('/api/overview'));
  // The proxy does not start without an account. This one is never used.
  const file = join(data, 'agent-pool.json'), cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...cfg, accounts: [{ name: 'smoke', type: 'apikey', apiKey: 'none', upstream: 'http://127.0.0.1:9' }] }));
  await api('/api/proxy/start', {});
  await until('the proxy', async () => (await api('/api/overview')).up);
  await api('/api/remote/device-add', { name: 'smoke' });
  await until('a config edit', async () => JSON.parse(readFileSync(file, 'utf8')).proxy.clientKeys?.some(k => k.name === 'smoke'));
  await until('the Telegram page', () => api('/api/telegram'));
  // The hook script Claude Code runs (a shell script, or PowerShell on Windows) reports session and process.
  const from = f => import(pathToFileURL(join(app, 'src', 'server', f)).href);
  const { hookServer } = await from('hook-server.mjs'), { openEntry } = await from('open-chats.mjs');
  let told = null;
  const onOpen = async (id, pid) => { told = `${id} ${pid}`; };
  const hook = await hookServer({ port: 0, secret: 'smoke', onAsk: async () => null, onOpen });
  const { command, args } = (await openEntry({ dir: data, port: hook.port, secret: 'smoke' })).hooks[0];
  const run = spawn(command, args, { stdio: ['pipe', 'inherit', 'inherit'] });
  run.stdin.end(JSON.stringify({ session_id: 'smoke-session', last_assistant_message: 'x'.repeat(200_000) }));
  await until('the hook script', async () => told === `smoke-session ${process.pid}`);
  hook.close();
} catch (e) { failed = e; }
if (!exited) {
  child.send({ type: 'shutdown' });
  await Promise.race([closed, new Promise(r => setTimeout(r, 5000))]);
  child.kill();
}
await new Promise(r => setTimeout(r, 1000));      // Windows keeps files locked until the proxy is gone too
try { rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a temp folder */ }
if (failed) {
  console.error(`${failed.message}\n\n${out}`);
  process.exit(1);
}
console.log('Agent Pool runs.');
process.exit(0);
