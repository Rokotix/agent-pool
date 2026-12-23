// Preloaded into an engine: everything it asks Anthropic by itself (renewals, profiles) goes to the stand-in at
// SIGN_IN_URL. While the file NO_ROOM exists, writing any file fails as on a full disk.
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import './no-internet.mjs';

const realFetch = globalThis.fetch, realOpen = fs.open;

globalThis.fetch = (url, options) => {
  const { hostname, pathname } = new URL(url);
  if (hostname === '127.0.0.1' || hostname === 'localhost') return realFetch(url, options);
  return realFetch(process.env.SIGN_IN_URL + pathname, options);
};

fs.open = async (...args) => {
  const file = await realOpen(...args);
  if (existsSync(process.env.NO_ROOM || '')) {
    file.writeFile = () => Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
  }
  return file;
};
syncBuiltinESMExports();
