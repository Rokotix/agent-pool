// The HTTP server of the page: its files for anybody on this computer, the API only with the page's token.

import { createServer } from 'node:http';
import { UI_PORT } from './environment.mjs';
import { send } from './http-io.mjs';
import { serveAsset } from './page-assets.mjs';
import { tokenOk } from './page-token.mjs';
import { servePage } from './page.mjs';

/**
 * @param routes the API as [method, path, run]: path is a string, or a pattern whose groups run gets as `match`.
 *   run({ req, res, match }) answers; what it throws is answered with 500.
 */
export function createHttpServer(routes) {
  async function serveApi(req, res, p) {
    for (const [method, path, run] of routes) {
      if (req.method !== method) continue;
      const match = typeof path === 'string' ? path === p : p.match(path);
      if (match) return run({ req, res, match });
    }
    return send(res, 404, { error: 'not found' });
  }

  return createServer(async (req, res) => {
    // DNS-rebinding guard: only our own host names.
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${UI_PORT}` && host !== `localhost:${UI_PORT}`) return send(res, 403, { error: 'bad host' });
    const url = new URL(req.url, `http://${host}`);
    const p = url.pathname;
    try {
      await servePage(req, res, p);
      if (!res.headersSent) await serveAsset(req, res, p);
      if (res.headersSent) return;
      if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      if (!tokenOk(req, url)) return send(res, 401, { error: 'token' });
      await serveApi(req, res, p);
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  });
}
