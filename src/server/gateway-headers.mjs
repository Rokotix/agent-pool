// What the remote gateway (remote.mjs) lets through between a device and the proxy, and how it is written.

// Cloudflare's own headers must not travel on (they would also reach the upstream API, itself behind Cloudflare), nor any
// forwarding header the caller sent, which the gateway replaces with its own. Trailers are not passed on, so neither is
// the header that announces them.
const DROPPED = new Set(['cdn-loop', 'forwarded', 'x-real-ip', 'host', 'trailer']);

export function cleanHeaders(h, port) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    const lk = k.toLowerCase();
    if (lk.startsWith('cf-') || lk.startsWith('x-forwarded-') || DROPPED.has(lk)) continue;
    out[k] = v;
  }
  out['x-forwarded-for'] = String(h['cf-connecting-ip'] || 'tunnel').slice(0, 64);
  out.host = `127.0.0.1:${port}`;
  return out;
}

// Only inference goes through; the proxy's control routes stay on this machine (the engine also refuses them
// to an inference-scoped key, status included).
export function refusedPath(url) {
  return /^\/(teamclaude|teamrouter)(\/|$)/i.test(String(url || '').split('?')[0]);
}

/** Devices ask for paths only. A whole address would make the host fetch from elsewhere for them. */
export const isPath = url => String(url || '').startsWith('/');

/** The first lines of the proxy's answer to an upgrade, as they came. */
export function headOf(r) {
  const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
  for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
  return lines.join('\r\n') + '\r\n\r\n';
}
