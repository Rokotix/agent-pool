// The port the page is served on. Pages keep their preferences in localStorage, which is per port, so the last
// port is used again when it is free.

const { createServer } = require('node:net');
const { readFileSync, writeFileSync } = require('node:fs');

const RESERVED = new Set([3456, 3466, 3467]); // the standalone teamclaude and Agent Pool's proxies

function free(port) {
  return new Promise(res => {
    const s = createServer().once('error', () => res(null));
    s.listen(port, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

async function choose(last) {
  for (const p of [last, 4757, 4758, 4759, 4760].filter(Boolean)) {
    if (!RESERVED.has(p) && await free(p)) return p;
  }
  for (;;) {
    const p = await free(0);
    if (!RESERVED.has(p)) return p;
  }
}

/** A free port, which is kept in `file` for the next start. */
async function pickPort(file) {
  let last = 0;
  try { last = Number(readFileSync(file, 'utf8')) || 0; } catch { /* the first start: no port was used yet */ }
  const port = await choose(last);
  writeFileSync(file, String(port));
  return port;
}

module.exports = { pickPort };
