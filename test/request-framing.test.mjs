// Connections to a provider are shared. So the headers of a request name a body exactly when one is sent: otherwise the
// provider takes the next request on that connection, of anybody, for the missing body, or a body for a request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_KEY, engineWorld } from './support/engine-world.mjs';
import { framedLike } from '../engine/src/framing.js';
import { ask, DEVICE_KEY, POOL_KEY, raw, upgradeText } from './support/remote-world.mjs';

const BODY = '{"model":"m","max_tokens":1,"messages":[]}';
const withBody = { body: BODY, headers: { 'content-type': 'application/json', 'content-length': String(BODY.length) } };

/** Sends the request, then one of somebody else, and says what the provider got of both. */
async function followed(w, port, request) {
  const before = w.got.length;
  const first = await ask(port, { method: 'GET', ...withBody, ...request });
  const next = await ask(w.port, { key: POOL_KEY, body: BODY });
  assert.equal(next.status, 200, `${request.path}: the next request failed: ${next.text}`);
  const got = w.got.slice(before);
  assert.deepEqual([first.status, got.length], [200, 2], request.path);
  assert.equal(got[0].headers['content-length'], undefined, request.path);
  assert.equal(got[1].headers['content-length'], String(BODY.length), 'a POST keeps its length');
}

test('a device cannot break the next request with a GET that has a body', async t => {
  const w = await engineWorld(t);
  for (const port of [w.gateway, w.port]) {
    for (const path of ['/v1/models', '/v1/models/m', '/backend-api/codex/models']) await followed(w, port, { path, key: DEVICE_KEY });
  }
});

test('nor does any other request without a body, whatever way it is relayed', async t => {
  const w = await engineWorld(t);
  const requests = [
    { path: '/v1/models' },
    { path: '/v1/models', method: 'HEAD' },
    { path: '/v1/code/sessions' },                                    // on the sign-in of the client, piped
    { path: '/api/oauth/profile', method: 'HEAD' },
    { path: 'http://other.example.com/v1/models' },                   // as a plain HTTP proxy
  ];
  for (const request of requests) await followed(w, w.port, { key: POOL_KEY, ...request });
});

test('nor one whose body the proxy would have changed', async t => {
  const w = await engineWorld(t, { config: { accounts: [
    { name: 'A', type: 'apikey', apiKey: ACCOUNT_KEY, modelMap: { m: 'a-longer-name' } },
  ] } });
  const before = w.got.length;
  assert.equal((await ask(w.port, { path: '/v1/messages', method: 'GET', key: POOL_KEY, ...withBody })).status, 200);
  assert.equal((await ask(w.port, { key: POOL_KEY, body: BODY })).status, 200);
  const lengths = w.got.slice(before).map(r => r.headers['content-length']);
  assert.deepEqual(lengths, [undefined, String(BODY.length + 'a-longer-name'.length - 1)]);
});

test('a body without a length is never read as a request of its own', async t => {
  const w = await engineWorld(t);
  const hidden = 'GET /hidden HTTP/1.1\r\nhost: a\r\n\r\n';
  const bodies = [];
  w.upstream.answer = async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push([req.method, body]);
    res.writeHead(200).end('{}');
  };
  for (const path of ['/v1/x', '/v1/code/x', 'http://other.example.com/x']) {
    for (const method of ['DELETE', 'OPTIONS', 'POST']) {
      bodies.length = 0;
      const head = [`${method} ${path} HTTP/1.1`, 'host: 127.0.0.1', `x-api-key: ${POOL_KEY}`, 'transfer-encoding: chunked',
        'connection: close'];
      const { text } = await raw(w.port, `${head.join('\r\n')}\r\n\r\n${hidden.length.toString(16)}\r\n${hidden}\r\n0\r\n\r\n`);
      assert.match(text, /^HTTP\/1\.1 200 /, `${method} ${path}`);
      assert.equal((await ask(w.port, { key: POOL_KEY, body: BODY })).status, 200);
      assert.deepEqual(bodies, [[method, hidden], ['POST', BODY]], `${method} ${path}`);
    }
  }
});

test('a DELETE without a body stays without one', async t => {
  const w = await engineWorld(t);
  for (const path of ['/v1/x', '/v1/code/x', 'http://other.example.com/x']) {
    assert.equal((await ask(w.port, { path, method: 'DELETE', key: POOL_KEY })).status, 200, path);
    const { headers } = w.got.at(-1);
    assert.deepEqual([headers['content-length'], headers['transfer-encoding']], [undefined, undefined], path);
  }
});

test('an upgrade does not take a length along either', async t => {
  const w = await engineWorld(t);
  await raw(w.port, upgradeText('/v1/code/x', [`x-api-key: ${POOL_KEY}`, 'content-length: 42']).replace('pool.example.com', '127.0.0.1'));
  assert.deepEqual([w.got.at(-1).url, w.got.at(-1).headers['content-length']], ['/v1/code/x', undefined]);
});

test('over HTTP/2 the end of the stream says whether there is a body', () => {
  const req = endAfterHeaders => ({ method: 'DELETE', headers: {}, httpVersionMajor: 2, stream: { endAfterHeaders } });
  assert.deepEqual(framedLike(req(false), {}), { 'transfer-encoding': 'chunked' });
  assert.deepEqual(framedLike(req(true), {}), {});
});
