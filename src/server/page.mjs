// Serves the page itself, with the token of this launch in it.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './environment.mjs';
import { send } from './http-io.mjs';
import { TOKEN } from './page-token.mjs';

/** Answers only when `p` is the page. */
export async function servePage(req, res, p) {
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    const html = (await readFile(join(ROOT, 'src', 'ui', 'index.html'), 'utf8')).replace('__UI_TOKEN__', TOKEN);
    return send(res, 200, html, 'text/html; charset=utf-8');
  }
}
