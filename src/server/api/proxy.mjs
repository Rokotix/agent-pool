// API: the overview, and the proxy itself: start, stop, its output, and keeping the computer awake while it runs.

import { readBody, send } from '../http-io.mjs';
import { stream } from '../live-output.mjs';

export function proxyRoutes({ overview, proxy, awake, settings, syncAwake }) {
  const outcome = (res, err) => send(res, err ? 409 : 200, err ? { error: err } : { ok: true });
  return [
    ['GET', '/api/overview', async ({ res }) => send(res, 200, await overview())],
    ['POST', '/api/proxy/start', async ({ res }) => outcome(res, await proxy.start())],
    ['POST', '/api/proxy/stop', ({ res }) => outcome(res, proxy.stop())],
    ['GET', '/api/proxy/stream', ({ res }) => stream(res, proxy.output)],
    ['POST', '/api/awake', async ({ req, res }) => {
      const { on } = await readBody(req);
      if (on && !awake.supported) return send(res, 409, { error: 'Keeping the computer awake needs the desktop app on this system.' });
      await settings.save({ keepAwake: !!on });
      syncAwake();
      send(res, 200, { ok: true });
    }],
  ];
}
