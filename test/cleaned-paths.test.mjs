// How the proxy reads an address, for every key: an odd spelling is taken for the plain path wherever it decides by the
// path, so that no account goes along on what belongs to the sign-in of the client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_KEY, CODEX_UPSTREAM, engineWorld, UPSTREAM } from './support/engine-world.mjs';
import { ask, POOL_KEY, raw, upgradeText, WEBSOCKET } from './support/remote-world.mjs';

const BODY = '{"model":"m","max_tokens":1,"messages":[]}';
const signedIn = { type: 'oauth', accessToken: ACCOUNT_KEY, refreshToken: 'made-up', expiresAt: Date.now() + 86_400_000 };
const accounts = [{ ...signedIn, name: 'A' }, { ...signedIn, name: 'C', provider: 'codex', upstream: `http://${CODEX_UPSTREAM}` }];

for (const key of [POOL_KEY, null]) {
  const who = key ? 'with the key of the pool' : 'without a key, on this computer';

  test(`the renewal of a sign-in never gets an account, however it is written (${who})`, async t => {
    const w = await engineWorld(t, { config: { accounts } });
    const paths = ['/v1/oauth/token', '//v1/oauth/token', '/v1//oauth/token', '/v1/oauth%2ftoken', '/v1/oauth/%74oken'];
    for (const path of paths) {
      assert.equal((await ask(w.port, { path, key, body: '{}' })).status, 200, path);
      const { host, url, headers } = w.got.at(-1);
      assert.deepEqual([host, url], [UPSTREAM, path]);
      assert(!JSON.stringify(headers).includes(ACCOUNT_KEY), path);
    }
  });

  test(`telemetry that is switched off stays here, however it is written (${who})`, async t => {
    const w = await engineWorld(t, { config: { accounts, eventLogging: 'block' } });
    const paths = ['/api/event_logging/batch', '//api/event_logging/batch', '/api//event_logging/batch', '/%61pi/event_logging/batch'];
    for (const path of paths) {
      assert.deepEqual(Object.values(await ask(w.port, { path, key, body: '{}' })).filter(x => typeof x !== 'object'), [200, '{}'], path);
    }
    assert.deepEqual(w.got, []);
  });

  test(`the provider and the control routes are chosen by the plain path (${who})`, async t => {
    const w = await engineWorld(t, { config: { accounts } });
    for (const path of ['/backend-api/codex/responses', '//backend-api/codex/responses']) {
      assert.equal((await ask(w.port, { path, key, body: BODY })).status, 200, path);
      assert.equal(w.got.at(-1).host, CODEX_UPSTREAM, path);
    }
    const before = w.got.length;
    assert.equal((await ask(w.port, { path: '//teamclaude/status', method: 'GET', key })).status, 404);
    const headers = key ? [`x-api-key: ${key}`] : [];
    const { text } = await raw(w.port, upgradeText(WEBSOCKET, headers).replace('pool.example.com', '127.0.0.1'));
    assert.match(text, /^HTTP\/1\.1 426 Upgrade Required\r\n/);
    assert.equal(w.got.length, before, 'nothing was sent');
  });
}
