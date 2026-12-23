// The gateway: what stands between the tunnel and the proxy.
//
// The proxy admits loopback callers without a key unless the request carries a forwarding header. cloudflared
// connects from 127.0.0.1, so pointing it straight at the proxy would rest the whole pool's safety on Cloudflare
// always adding X-Forwarded-For. The gateway sets that header on every request itself, so the proxy always
// treats tunnel traffic as remote and requires a key; it also refuses keyless requests and the proxy's control
// routes before they reach the proxy.

import { createServer, request as httpRequest } from 'node:http';
import { portOpen } from './port-open.mjs';

// Headers that must not travel on: Cloudflare's own (they would also reach the upstream API, itself behind
// Cloudflare), and any forwarding header the caller sent, which the gateway replaces with its own.
const DROPPED = new Set(['cdn-loop', 'forwarded', 'x-real-ip', 'host']);
const dropped = name => name.startsWith('cf-') || name.startsWith('x-forwarded-') || DROPPED.has(name);

function cleanHeaders(h, port) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (!dropped(k.toLowerCase())) out[k] = v;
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

// The proxy puts the target straight behind the upstream's address, unless it is an http(s) address, which it
// fetches without an account's credential. Anything else, such as "evil://x/v1/messages", would change the host
// there, and the credential would go to that host.
const knownForm = url => /^(\/|https?:\/\/)/i.test(String(url || ''));

const toProxy = (req, port) =>
  ({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: cleanHeaders(req.headers, port) });

function deny(res, code, message) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: code === 401 ? 'authentication_error' : 'api_error', message } }));
}

// The status line and headers of an answer, as they go over a bare socket.
function head(r) {
  const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
  for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
  return lines.join('\r\n') + '\r\n\r\n';
}

/** Listens on a free port of this computer only, and resolves to the server. */
export async function startGateway({ proxyPort, readConfig, tap }) {
  // Lets tap.mjs look on, for a device whose key is ours.
  async function watcher(req) {
    const key = req.headers['x-api-key'];
    const device = (await readConfig().catch(() => null))?.proxy?.clientKeys?.find?.(k => k?.key === key)?.name;
    return device ? tap.open({ method: req.method, url: req.url, headers: req.headers, device }) : null;
  }

  async function onRequest(req, res) {
    if (!req.headers['x-api-key']) return deny(res, 401, 'Agent Pool: this device has no key (x-api-key).');
    if (!knownForm(req.url)) return deny(res, 400, 'Agent Pool: the request target must be a path or an http address.');
    if (refusedPath(req.url)) return deny(res, 403, 'Agent Pool: control routes are only available on the host machine.');
    const port = await proxyPort();
    if (!port || !(await portOpen(port))) return deny(res, 503, 'Agent Pool: the proxy on the host machine is off.');
    const watch = tap ? await watcher(req) : null;
    const up = httpRequest(toProxy(req, port), r => {
      res.writeHead(r.statusCode || 502, r.headers);
      if (watch) {
        watch.response(r.statusCode, r.headers);
        r.on('data', watch.data);
        r.on('end', watch.end);
      }
      r.pipe(res);
    });
    up.on('error', e => {
      if (!res.headersSent) deny(res, 502, `Agent Pool: ${e.message}`);
      else res.destroy();
    });
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    if (watch) req.on('data', watch.body);
    req.pipe(up);
  }

  async function onUpgrade(req, socket, first) {
    const fail = (code, text) => {
      socket.end(`HTTP/1.1 ${code} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    };
    socket.on('error', () => {});
    if (!req.headers['x-api-key']) return fail(401, 'Unauthorized');
    if (!knownForm(req.url)) return fail(400, 'Bad Request');
    if (refusedPath(req.url)) return fail(403, 'Forbidden');
    const port = await proxyPort();
    if (!port || !(await portOpen(port))) return fail(503, 'Service Unavailable');
    const up = httpRequest(toProxy(req, port));
    up.on('upgrade', (r, upSock, upFirst) => {
      socket.write(head(r));
      if (upFirst?.length) socket.write(upFirst);
      if (first?.length) upSock.write(first);
      upSock.on('error', () => socket.destroy());
      socket.on('error', () => upSock.destroy());
      upSock.pipe(socket);
      socket.pipe(upSock);
    });
    up.on('response', r => {
      socket.write(head(r));
      r.pipe(socket);
    });
    up.on('error', () => fail(502, 'Bad Gateway'));
    up.end();
  }

  const gw = createServer(onRequest);
  gw.on('upgrade', onUpgrade);
  gw.on('clientError', (e, socket) => socket.destroy());
  await new Promise((res, rej) => {
    gw.once('error', rej);
    gw.listen(0, '127.0.0.1', res);
  });
  return gw;
}
