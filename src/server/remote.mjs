// Remote access: lets the user's other devices use this pool over a Cloudflare Tunnel on their own domain.
//
//   device ──https──▶ Cloudflare ──tunnel──▶ cloudflared (this machine) ──▶ gateway (127.0.0.1:random) ──▶ proxy
//
// Everything Cloudflare-side is done with the cloudflared CLI (tunnel login / create / route dns / run), so no
// Cloudflare API token is needed. cloudflared and its files live in <data>/remote, with HOME pointed there, so
// a cloudflared the user already set up in ~/.cloudflared is never read or changed.
//
// Why the gateway: the proxy admits loopback callers without a key unless the request carries a forwarding
// header. cloudflared connects from 127.0.0.1, so pointing it straight at the proxy would rest the whole pool's
// safety on Cloudflare always adding X-Forwarded-For. The gateway sets that header on every request itself, so
// the proxy always treats tunnel traffic as remote and requires a key; it also refuses keyless requests and the
// proxy's control routes before they reach the proxy.
//
// Devices are entries in proxy.clientKeys (name, key, scope "inference", optional weeklyUsd), written through
// the engine's locked config writer in a child process (config-edit.mjs) and applied with /teamclaude/reload.

import { createServer, request as httpRequest } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, rm, chmod, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const WIN = process.platform === 'win32';
const MAX_LOG = 64 * 1024;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;

function asset() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'darwin') return { file: `cloudflared-darwin-${arch}.tgz`, tgz: true };
  if (process.platform === 'linux') return { file: `cloudflared-linux-${arch}` };
  if (WIN) return { file: 'cloudflared-windows-amd64.exe' };
  return null;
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

// Headers that must not travel on: Cloudflare's own (they would also reach the upstream API, itself behind
// Cloudflare), and any forwarding header the caller sent, which the gateway replaces with its own.
function cleanHeaders(h, port) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    const lk = k.toLowerCase();
    if (lk.startsWith('cf-') || lk === 'cdn-loop' || lk.startsWith('x-forwarded-') || lk === 'forwarded' || lk === 'x-real-ip' || lk === 'host') continue;
    out[k] = v;
  }
  out['x-forwarded-for'] = String(h['cf-connecting-ip'] || 'tunnel').slice(0, 64);
  out.host = `127.0.0.1:${port}`;
  return out;
}

// Only inference goes through; the proxy's control routes stay on this machine (the engine also refuses them
// to an inference-scoped key, status included).
function refusedPath(url) {
  return /^\/(teamclaude|teamrouter)(\/|$)/i.test(String(url || '').split('?')[0]);
}

export function createRemote({ dataDir, engineDir, childEnv, proxyPort, getStatus, readConfig, demo, tap }) {
  const DIR = join(dataDir, 'remote');
  const HOME = join(DIR, 'home');
  const BIN = join(DIR, WIN ? 'cloudflared.exe' : 'cloudflared');
  const CERT = join(HOME, '.cloudflared', 'cert.pem');
  const CRED = join(DIR, 'tunnel.json');
  const STATE = join(DIR, 'remote.json');

  const s = {
    busy: null, log: '', loginUrl: null, error: null,
    tunnel: null, connected: false, gateway: null, gatewayPort: null, restartTimer: null, stopping: false,
    op: null,
  };
  let saved = { enabled: false, hostname: null, tunnelId: null, tunnelName: null };

  function log(line) {
    s.log += line.endsWith('\n') ? line : line + '\n';
    if (s.log.length > MAX_LOG) s.log = s.log.slice(-MAX_LOG);
  }

  async function load() {
    try { saved = { ...saved, ...JSON.parse(await readFile(STATE, 'utf8')) }; } catch {}
  }
  async function save() {
    await mkdir(DIR, { recursive: true, mode: 0o700 });
    const tmp = STATE + '.tmp';
    await writeFile(tmp, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, STATE);
  }

  // Our own copy first; then one the user installed (the desktop app's PATH misses Homebrew's folders).
  function binary() {
    if (existsSync(BIN)) return BIN;
    const dirs = (process.env.PATH || '').split(delimiter);
    if (!WIN) dirs.push('/opt/homebrew/bin', '/usr/local/bin');
    for (const d of dirs) {
      const f = join(d, WIN ? 'cloudflared.exe' : 'cloudflared');
      if (d && existsSync(f)) return f;
    }
    return null;
  }

  function cfEnv() {
    // netdns=cgo: resolve through the OS. cloudflared's own Go resolver sends UDP straight to the router's DNS,
    // which macOS's Local Network privacy can block for an app, so lookups time out (sign-in then cannot
    // fetch its certificate, and the tunnel is slow to connect).
    const env = { ...process.env, HOME, USERPROFILE: HOME, NO_COLOR: '1', GODEBUG: 'netdns=cgo' };
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
  }

  // Runs cloudflared to completion, logging its output. Returns { code, out }.
  function cf(args, { onLine, timeoutMs = 120_000 } = {}) {
    return new Promise(resolve => {
      const bin = binary();
      if (!bin) return resolve({ code: -1, out: 'cloudflared is not installed' });
      const child = spawn(bin, args, { cwd: DIR, env: cfEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      s.op = child;
      let out = '';
      const take = d => { const t = d.toString(); out += t; log(t.replace(/\n$/, '')); if (onLine) for (const l of t.split('\n')) onLine(l); };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      const timer = setTimeout(() => { log('[agent-pool] timed out, stopping cloudflared'); child.kill(); }, timeoutMs);
      child.on('error', e => { clearTimeout(timer); s.op = null; resolve({ code: -1, out: e.message }); });
      child.on('close', code => { clearTimeout(timer); s.op = null; resolve({ code, out }); });
    });
  }

  async function exclusive(name, fn) {
    if (demo) throw new Error('Demo mode: remote access is disabled.');
    if (s.busy) throw new Error(`Busy: ${s.busy}`);
    s.busy = name; s.error = null;
    try { return await fn(); } catch (e) { s.error = e.message; log(`[agent-pool] ${e.message}`); throw e; } finally { s.busy = null; }
  }

  // ── install ──
  async function install() {
    const a = asset();
    if (!a) throw new Error(`No cloudflared build for ${process.platform}/${process.arch}.`);
    await mkdir(DIR, { recursive: true, mode: 0o700 });
    const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${a.file}`;
    log(`[agent-pool] downloading ${url}`);
    const r = await fetch(url, { redirect: 'follow' });
    if (!r.ok) throw new Error(`Download failed: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 1_000_000) throw new Error('Download failed: the file is too small to be cloudflared.');
    const tmp = join(DIR, a.file + '.part');
    await writeFile(tmp, buf, { mode: 0o700 });
    if (a.tgz) {
      const t = spawnSync('tar', ['-xzf', tmp, '-C', DIR, 'cloudflared'], { encoding: 'utf8' });
      await rm(tmp, { force: true });
      if (t.status !== 0) throw new Error(`Could not unpack cloudflared: ${t.stderr || t.error?.message}`);
    } else {
      await rename(tmp, BIN);
    }
    await chmod(BIN, 0o755);
    const v = spawnSync(BIN, ['--version'], { encoding: 'utf8', env: cfEnv(), windowsHide: true });
    if (v.status !== 0) { await rm(BIN, { force: true }); throw new Error('The downloaded cloudflared does not run on this machine.'); }
    log(`[agent-pool] installed ${v.stdout.trim()}`);
  }

  // ── Cloudflare login (browser) ──
  async function login() {
    if (!binary()) await install();
    if (existsSync(CERT)) { log('[agent-pool] already signed in to Cloudflare'); return; }
    await mkdir(join(HOME, '.cloudflared'), { recursive: true, mode: 0o700 });
    s.loginUrl = null;
    log('[agent-pool] waiting for you to authorize in the browser…');
    const r = await cf(['tunnel', 'login'], {
      timeoutMs: 10 * 60_000,
      onLine: l => { const m = l.match(/https:\/\/dash\.cloudflare\.com\/argotunnel\S*/); if (m) s.loginUrl = m[0]; },
    });
    s.loginUrl = null;
    if (!existsSync(CERT)) throw new Error(r.code === null ? 'Sign-in was cancelled.' : 'Sign-in did not finish. Try again.');
    log('[agent-pool] signed in to Cloudflare');
  }

  // ── create the tunnel and its DNS name ──
  async function setup(hostname) {
    hostname = String(hostname || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!HOST_RE.test(hostname)) throw new Error('Enter a full host name, for example pool.example.com.');
    if (!existsSync(CERT)) throw new Error('Sign in to Cloudflare first.');
    const origin = ['--origincert', CERT];
    if (!saved.tunnelId || !existsSync(CRED)) {
      const name = `agent-pool-${randomBytes(3).toString('hex')}`;
      const r = await cf(['tunnel', ...origin, 'create', '--credentials-file', CRED, '--output', 'json', name]);
      let info = null;
      try { info = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)); } catch {}
      if (r.code !== 0 || !info?.id) throw new Error('Could not create the tunnel; see the log.');
      await chmod(CRED, 0o600).catch(() => {});
      saved.tunnelId = info.id; saved.tunnelName = name; saved.hostname = null;
      await save();
    }
    const r = await cf(['tunnel', ...origin, 'route', 'dns', saved.tunnelId, hostname]);
    if (r.code !== 0) {
      if (/already exists/i.test(r.out)) throw new Error(`${hostname} already has a DNS record. Choose another name, or delete that record in Cloudflare first.`);
      throw new Error('Could not add the DNS record; see the log.');
    }
    // cloudflared appends the zone when the name is not inside it; use the name it actually added.
    const added = r.out.match(/(?:Added CNAME|route to your tunnel.*?)\s+([a-z0-9.-]+\.[a-z]{2,63})/i)?.[1] || hostname;
    saved.hostname = added.toLowerCase();
    await save();
    log(`[agent-pool] ${saved.hostname} → tunnel ${saved.tunnelName}`);
  }

  // ── gateway ──
  // Lets tap.mjs look on, for a device whose key is ours.
  async function watcher(req) {
    const key = req.headers['x-api-key'];
    const device = (await readConfig().catch(() => null))?.proxy?.clientKeys?.find?.(k => k?.key === key)?.name;
    return device ? tap.open({ method: req.method, url: req.url, headers: req.headers, device }) : null;
  }
  async function ensureGateway() {
    if (s.gateway) return;
    const deny = (res, code, message) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: code === 401 ? 'authentication_error' : 'api_error', message } }));
    };
    const gw = createServer(async (req, res) => {
      if (!req.headers['x-api-key']) return deny(res, 401, 'Agent Pool: this device has no key (x-api-key).');
      if (refusedPath(req.url)) return deny(res, 403, 'Agent Pool: control routes are only available on the host machine.');
      const port = await proxyPort();
      if (!port || !(await portOpen(port))) return deny(res, 503, 'Agent Pool: the proxy on the host machine is off.');
      const watch = tap ? await watcher(req) : null;
      const up = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: cleanHeaders(req.headers, port) }, r => {
        res.writeHead(r.statusCode || 502, r.headers);
        if (watch) { watch.response(r.statusCode, r.headers); r.on('data', watch.data); r.on('end', watch.end); }
        r.pipe(res);
      });
      up.on('error', e => { if (!res.headersSent) deny(res, 502, `Agent Pool: ${e.message}`); else res.destroy(); });
      res.on('close', () => { if (!res.writableFinished) up.destroy(); });
      if (watch) req.on('data', watch.body);
      req.pipe(up);
    });
    gw.on('upgrade', async (req, socket, head) => {
      const fail = (code, text) => { socket.end(`HTTP/1.1 ${code} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`); };
      socket.on('error', () => {});
      if (!req.headers['x-api-key']) return fail(401, 'Unauthorized');
      if (refusedPath(req.url)) return fail(403, 'Forbidden');
      const port = await proxyPort();
      if (!port || !(await portOpen(port))) return fail(503, 'Service Unavailable');
      const up = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: cleanHeaders(req.headers, port) });
      up.on('upgrade', (r, upSock, upHead) => {
        const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
        for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
        socket.write(lines.join('\r\n') + '\r\n\r\n');
        if (upHead?.length) socket.write(upHead);
        if (head?.length) upSock.write(head);
        upSock.on('error', () => socket.destroy());
        socket.on('error', () => upSock.destroy());
        upSock.pipe(socket); socket.pipe(upSock);
      });
      up.on('response', r => {
        const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
        for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
        socket.write(lines.join('\r\n') + '\r\n\r\n');
        r.pipe(socket);
      });
      up.on('error', () => fail(502, 'Bad Gateway'));
      up.end();
    });
    gw.on('clientError', (e, socket) => socket.destroy());
    await new Promise((res, rej) => { gw.once('error', rej); gw.listen(0, '127.0.0.1', res); });
    s.gateway = gw; s.gatewayPort = gw.address().port;
  }

  // ── run ──
  function runTunnel() {
    clearTimeout(s.restartTimer); s.restartTimer = null;
    if (s.tunnel || !saved.enabled) return;
    const bin = binary();
    if (!bin || !saved.tunnelId || !existsSync(CRED)) { s.error = 'The tunnel is not set up.'; return; }
    s.connected = false; s.stopping = false;
    const child = spawn(bin, ['tunnel', '--no-autoupdate', 'run', '--credentials-file', CRED, '--url', `http://127.0.0.1:${s.gatewayPort}`, saved.tunnelId],
      { cwd: DIR, env: cfEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    s.tunnel = child;
    const take = d => {
      const t = d.toString();
      log(t.replace(/\n$/, ''));
      if (/Registered tunnel connection/.test(t)) { s.connected = true; s.error = null; }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', e => { s.error = e.message; });
    child.on('close', code => {
      s.tunnel = null; s.connected = false;
      if (s.stopping || !saved.enabled) return;
      s.error = `cloudflared exited (${code}); retrying in 10 seconds.`;
      log(`[agent-pool] ${s.error}`);
      s.restartTimer = setTimeout(runTunnel, 10_000);
    });
  }

  function stopTunnel() {
    clearTimeout(s.restartTimer); s.restartTimer = null;
    s.stopping = true; s.connected = false;
    const c = s.tunnel;
    if (c) { c.kill('SIGTERM'); setTimeout(() => { if (s.tunnel === c) c.kill('SIGKILL'); }, 5000); }
  }

  async function enable(on) {
    if (demo) throw new Error('Demo mode: remote access is disabled.');
    if (on && (!saved.tunnelId || !saved.hostname)) throw new Error('Set up the tunnel first.');
    saved.enabled = !!on;
    await save();
    if (on) { await ensureGateway(); runTunnel(); } else stopTunnel();
  }

  async function removeTunnel() {
    stopTunnel();
    if (saved.tunnelId && existsSync(CERT)) {
      await new Promise(r => setTimeout(r, 1500));
      await cf(['tunnel', '--origincert', CERT, 'cleanup', saved.tunnelId]);
      const r = await cf(['tunnel', '--origincert', CERT, 'delete', '-f', saved.tunnelId]);
      if (r.code !== 0) log('[agent-pool] the tunnel could not be deleted in Cloudflare; delete it in the dashboard (Zero Trust → Networks → Tunnels).');
    }
    const host = saved.hostname;
    await rm(CRED, { force: true });
    saved = { enabled: false, hostname: null, tunnelId: null, tunnelName: null };
    await save();
    if (host) log(`[agent-pool] the DNS record for ${host} stays in Cloudflare; delete it there if you no longer need it.`);
  }

  async function signOut() {
    if (saved.tunnelId) throw new Error('Remove the tunnel first.');
    await rm(CERT, { force: true });
    log('[agent-pool] signed out of Cloudflare on this machine');
  }

  // ── devices (proxy.clientKeys) ──
  function editConfig(op) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(HERE, 'config-edit.mjs'), engineDir], { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let out = '', err = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
      child.on('error', reject);
      child.on('close', code => {
        let j = null; try { j = JSON.parse(out); } catch {}
        if (code === 0 && j?.ok) resolve(j);
        else reject(new Error(j?.error || err.trim().split('\n').pop() || `config edit failed (${code})`));
      });
      child.stdin.end(JSON.stringify(op));
    });
  }

  async function reloadProxy() {       // false: it runs, but did not take over the change
    const port = await proxyPort();
    if (!port || !(await portOpen(port))) return;
    return new Promise(res => {
      const r = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/teamclaude/reload', timeout: 8000 }, x => { x.resume(); x.on('close', () => res(x.complete && x.statusCode < 300)); });
      r.on('error', () => res(false)); r.on('timeout', () => { r.destroy(); res(false); });
      r.end();
    });
  }

  async function addDevice({ name, weeklyUsd }) {
    if (demo) throw new Error('Demo mode: remote access is disabled.');
    name = String(name || '').trim();
    if (!NAME_RE.test(name)) throw new Error('Use 1–40 letters, digits, spaces, dots, dashes or underscores.');
    const limit = weeklyUsd === '' || weeklyUsd == null ? null : Number(weeklyUsd);
    if (limit != null && !(Number.isFinite(limit) && limit >= 0.01)) throw new Error('The weekly limit must be at least 0.01 USD, or empty for none.');
    const key = 'apd-' + randomBytes(24).toString('base64url');
    await editConfig({ op: 'add', name, key, weeklyUsd: limit });
    await reloadProxy();
    return { name, key };
  }

  async function removeDevice(name) {
    if (demo) throw new Error('Demo mode: remote access is disabled.');
    await editConfig({ op: 'remove', name: String(name || '') });
    await reloadProxy();
  }

  async function devices() {
    const cfg = await readConfig();
    const keys = Array.isArray(cfg?.proxy?.clientKeys) ? cfg.proxy.clientKeys : [];
    const st = await getStatus().catch(() => null);
    return keys.filter(k => typeof k?.name === 'string').map(k => {
      const u = st?.clients?.[k.name];
      const lim = (st?.clientLimits || []).find(x => x.name === k.name);
      return {
        name: k.name,
        createdAt: k.createdAt ?? null,
        weeklyUsd: k.weeklyUsd ?? null,
        spentUsd: lim?.spentUsd ?? null,
        requests: u?.requests ?? null,
        tokens: u ? (u.inputTokens || 0) + (u.outputTokens || 0) : null,
        lastUsed: u?.lastUsed ?? null,
      };
    });
  }

  // ── views ──
  function summary() {
    return {
      enabled: !!saved.enabled,
      hostname: saved.hostname,
      connected: s.connected,
      running: !!s.tunnel,
      error: s.error,
    };
  }

  async function view() {
    return {
      demo,
      installed: !!binary(),
      signedIn: existsSync(CERT),
      tunnel: saved.tunnelId ? { id: saved.tunnelId, name: saved.tunnelName } : null,
      ...summary(),
      busy: s.busy,
      loginUrl: s.loginUrl,
      log: s.log.split('\n').slice(-80).join('\n'),
      devices: await devices(),
    };
  }

  function cancel() {
    if (s.op) s.op.kill('SIGTERM');
  }

  function close() {
    stopTunnel();
    if (s.op) s.op.kill('SIGTERM');
    s.gateway?.close();
  }

  async function init() {
    await load();
    if (!demo && saved.enabled && saved.tunnelId) {
      try { await ensureGateway(); runTunnel(); } catch (e) { s.error = e.message; }
    }
  }

  return {
    init, summary, view, close, cancel,
    install: () => exclusive('installing cloudflared', install),
    login: () => exclusive('signing in to Cloudflare', login),
    setup: h => exclusive('setting up the tunnel', () => setup(h)),
    removeTunnel: () => exclusive('removing the tunnel', removeTunnel),
    signOut: () => exclusive('signing out', signOut),
    enable,
    addDevice, removeDevice,
    // Also used by the server for other config edits (account order).
    editConfig, reloadProxy,
  };
}
