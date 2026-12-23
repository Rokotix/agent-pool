// API: the order of the accounts, and when to stop serving.

import { readBody, send } from '../http-io.mjs';

/** Runs a change, and answers 409 with the reason when it fails. */
async function change(res, run) {
  try { await run(); } catch (e) { return send(res, 409, { error: e.message }); }
  send(res, 200, { ok: true });
}

export function accountRoutes({ order, remote }) {
  return [
    // Account order from the list (drag and drop): top is used first.
    ['POST', '/api/accounts/order', async ({ req, res }) => {
      const { accounts } = await readBody(req);
      await change(res, () => order.setByHand(accounts));
    }],
    ['POST', '/api/accounts/auto-order', async ({ req, res }) => {
      const { on } = await readBody(req);
      await change(res, () => order.setAuto(!!on));
    }],
    // Stop serving when the chosen accounts are out of quota (engine/src/stop-guard.js).
    ['POST', '/api/stop-rule', async ({ req, res }) => {
      const { mode, accounts } = await readBody(req);
      await change(res, async () => {
        await remote.editConfig({ op: 'stop', mode, accounts });
        await remote.reloadProxy();
      });
    }],
  ];
}
