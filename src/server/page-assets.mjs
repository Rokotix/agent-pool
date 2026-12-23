// The logo and the fonts of the page.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './environment.mjs';
import { send } from './http-io.mjs';

const LOGO = join(ROOT, 'assets', 'logo.svg');
// Fonts of the Rokotix design system, from node_modules so the app works offline.
const FONTS = {
  '/fonts/questrial-400.woff2': '@fontsource/questrial/files/questrial-latin-400-normal.woff2',
  '/fonts/plex-sans-400.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2',
  '/fonts/plex-sans-500.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2',
  '/fonts/plex-sans-ext-400.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-400-normal.woff2',
  '/fonts/plex-sans-ext-500.woff2': '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-500-normal.woff2',
  '/fonts/plex-mono-400.woff2': '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
};

function sendSvg(res, svg) {
  res.writeHead(200, {
    'content-type': 'image/svg+xml',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
  });
  res.end(svg);
}

async function sendFont(res, file) {
  const body = await readFile(join(ROOT, 'node_modules', file)).catch(() => null);
  if (!body) return send(res, 404, { error: 'run npm install' });
  res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

/** Answers only when `p` is one of them. */
export async function serveAsset(req, res, p) {
  if (req.method !== 'GET') return;
  if (FONTS[p]) return sendFont(res, FONTS[p]);
  const icon = p === '/favicon.svg' || p === '/favicon.ico';
  if (!icon && p !== '/logo.svg') return;
  const raw = await readFile(LOGO, 'utf8').catch(() => null);
  if (!raw) return send(res, 404, { error: 'no logo' });
  // The source logo is black; tint it so it shows on light and dark tab strips.
  sendSvg(res, icon ? raw.replace(/fill:\s*#000000/g, 'fill: #c4643a').replace(/fill="#000000"/g, 'fill="#c4643a"') : raw);
}
