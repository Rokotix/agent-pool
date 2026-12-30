// Connections to a provider are shared. So the headers of a request name a body exactly when one is sent: otherwise the
// provider takes the next request on that connection, of anybody, for the missing body, or a body for a request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import http2 from 'node:http2';
import { ACCOUNT_KEY, engineWorld } from './support/engine-world.mjs';
import { serveLocalAIPassthrough } from '../engine/src/local-ai.js';
import { createProxyRequestListener } from '../engine/src/server.js';
import { listen } from './support/cleanup.mjs';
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

test('an upgrade announces no body, whatever its method, and spoils nothing when it is refused', async t => {
  const w = await engineWorld(t);
  w.upstream.upgrade = (req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n');
  for (const method of ['GET', 'POST']) {
    for (const header of ['content-length: 42', 'transfer-encoding: chunked']) {
      const text = upgradeText('/v1/code/x', [`x-api-key: ${POOL_KEY}`, header]).replace('pool.example.com', '127.0.0.1');
      await raw(w.port, text.replace('GET', method));
      const { url, headers } = w.got.at(-1);
      assert.equal(url, '/v1/code/x');
      assert(!Number(headers['content-length']) && !headers['transfer-encoding'], `${method} ${header}`);
    }
  }
});

/** A server that keeps [method, path, body] of what it gets. */
async function keeper(t) {
  const got = [];
  const { port, close } = await listen(createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    got.push([req.method, req.url, body]);
    res.end('{}');
  }));
  t.after(close);
  return { got, port };
}

test('over HTTP/2, where a method can be written in small letters and a body has no header', async t => {
  const { got, port } = await keeper(t);
  const proxy = http2.createServer(createProxyRequestListener({ accountManager: {}, upstream: `http://127.0.0.1:${port}` }));
  await new Promise(done => proxy.listen(0, '127.0.0.1', done));
  const client = http2.connect(`http://127.0.0.1:${proxy.address().port}`);
  t.after(() => {
    client.destroy();
    proxy.close();
  });
  const send = (method, body, more = {}) => new Promise((done, failed) => {
    const req = client.request({ ':method': method, ':path': '/v1/code/x', ...more }, { endStream: !body });
    req.on('error', failed).on('end', done).resume();
    if (body) req.end(body);
  });
  const hidden = 'GET /hidden HTTP/1.1\r\nhost: a\r\n\r\n';
  for (const [method, sent] of [['get', ''], ['GET', ''], ['head', ''], ['DELETE', hidden], ['POST', hidden]]) {
    for (const more of [{}, { 'content-length': hidden.length }]) {
      got.length = 0;
      await send(method, hidden, more);
      await send('DELETE');
      assert.deepEqual(got, [[method.toUpperCase(), '/v1/code/x', sent], ['DELETE', '/v1/code/x', '']], method);
    }
  }
});

test('nor does a request to the local AI spoil the next one', async t => {
  const { got, port } = await keeper(t);
  const localAI = { enabled: () => true, ensureRunning: async () => ({ url: `http://127.0.0.1:${port}`, key: 'made-up' }) };
  const proxy = await listen(createServer((req, res) => serveLocalAIPassthrough(req, res, localAI)));
  t.after(proxy.close);
  assert.equal((await ask(proxy.port, { path: '/v1/audio/voices', method: 'GET', ...withBody })).status, 200);
  assert.equal((await ask(proxy.port, { path: '/v1/embeddings', body: BODY })).status, 200);
  assert.deepEqual(got, [['GET', '/v1/audio/voices', ''], ['POST', '/v1/embeddings', BODY]]);
});
