// Whatever the target of a request looks like, the proxy sends the credential of an account to the configured host only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect as connectHttp2 } from 'node:http2';
import { connect as connectTls } from 'node:tls';
import { ACCOUNT_KEY, CODEX_UPSTREAM, engineWorld, UPSTREAM } from './support/engine-world.mjs';
import { ask, DEVICE_KEY, raw, upgradeText } from './support/remote-world.mjs';

const NOT_PATHS = ['other://x/v1/messages', 'other://x/backend-api/codex/responses', 'other://x/api/oauth/profile', '*'];
// Refused before the proxy sees them on HTTP/1, but not on HTTP/2.
const NO_SLASH = ['http:/v1/messages', '@other.example.com/v1/messages', ':81/v1/messages', '.example.com/v1/messages', 'v1/messages',
  '\\v1/messages'];
// Odd, and still paths: they may be served, but only by the configured host.
const ODD_PATHS = ['//other.example.com/v1/messages', '/\\other.example.com/v1/messages', '/@other.example.com/v1/messages',
  '/:81/v1/messages', '/%2f%2fother.example.com', '/%40other.example.com', '/tc-acct/A//other.example.com/v1/x',
  '/tc-acct/A/@other.example.com'];
const BODY = { headers: { 'content-type': 'application/json' }, body: '{"model":"m","max_tokens":1,"messages":[]}' };
const PATHS = [['/v1/messages?beta=true&x=//y', UPSTREAM], ['/tc-acct/C/backend-api/codex/responses?a=1', CODEX_UPSTREAM]];

const onlyConfigured = w => {
  for (const host of [...w.hosts(), ...w.got.map(r => r.host)]) assert([UPSTREAM, CODEX_UPSTREAM].includes(host), host);
};

for (const place of ['port', 'gateway']) {
  test(`a target that is not a path gets 400 and nothing is sent (${place})`, async t => {
    const w = await engineWorld(t);
    for (const path of NOT_PATHS) {
      for (const options of [{ method: 'GET' }, { method: 'POST', ...BODY }]) {
        const answer = await ask(w[place], { ...options, path });
        assert.equal(answer.status, 400, `${options.method} ${path}: ${answer.text}`);
        assert.match(answer.text, /must be a path/);
      }
      assert.match((await raw(w[place], upgradeText(path))).text, /^HTTP\/1\.1 400 /, path);
    }
    for (const path of NO_SLASH) assert.match((await raw(w[place], upgradeText(path))).text, /^(HTTP\/1\.1 400 |$)/, path);
    assert.deepEqual([w.got, w.hosts()], [[], []]);
  });

  test(`paths, plain and odd, reach the configured host as written (${place})`, async t => {
    const w = await engineWorld(t);
    for (const [path, host] of PATHS) {
      assert.equal((await ask(w[place], { ...BODY, path })).text, '{"from":"upstream"}', path);
      const { headers, ...last } = w.got.at(-1);
      assert.deepEqual(last, { host, url: path.replace('/tc-acct/C', '') });
      assert(JSON.stringify(headers).includes(ACCOUNT_KEY), 'with the credential of the account');
    }
    assert.match((await raw(w[place], upgradeText('/v1/ws?a=1'))).text, /^HTTP\/1\.1 101 /);
    assert.deepEqual([w.got.at(-1).host, w.got.at(-1).url], [UPSTREAM, '/v1/ws?a=1']);
    for (const path of ODD_PATHS) {
      await ask(w[place], { ...BODY, path });
      await raw(w[place], upgradeText(path));
    }
    assert(w.got.length > ODD_PATHS.length, 'they were tried');
    onlyConfigured(w);
  });
}

/** An HTTP/2 connection to the proxy in the place of the upstream, as a program with HTTPS_PROXY has it. */
async function tunnel(t, port) {
  const auth = `Basic ${Buffer.from(`${DEVICE_KEY}:`).toString('base64')}`;
  const req = request({ host: '127.0.0.1', port, method: 'CONNECT', path: `${UPSTREAM}:443`, headers: { 'proxy-authorization': auth } });
  const [answer, socket] = await new Promise((done, failed) => req.on('connect', (...got) => done(got)).on('error', failed).end());
  assert.equal(answer.statusCode, 200);
  // The certificate is one the proxy made for itself a moment ago.
  const secure = connectTls({ socket, servername: UPSTREAM, ALPNProtocols: ['h2'], rejectUnauthorized: false });
  const session = connectHttp2(`https://${UPSTREAM}`, { createConnection: () => secure });
  t.after(() => session.destroy());
  return path => new Promise((done, failed) => {
    let status;
    const stream = session.request({ ':path': path, ':method': 'POST', ':scheme': 'other', 'content-type': 'application/json' });
    stream.on('response', headers => { status = headers[':status']; });
    stream.on('error', failed).on('end', () => done(status)).resume().end(BODY.body);
  });
}

test('inside a tunnel the same targets, and whole addresses, get 400', async t => {
  const w = await engineWorld(t);
  const send = await tunnel(t, w.port);
  for (const path of [...NOT_PATHS, ...NO_SLASH, 'http://other.example.com/v1/messages']) assert.equal(await send(path), 400, path);
  assert.deepEqual([w.got, w.hosts()], [[], []]);
  assert.equal(await send('/v1/messages'), 200);
  for (const path of ODD_PATHS) await send(path);
  onlyConfigured(w);
});

test('a whole http address is still fetched from its own host, without the account', async t => {
  const w = await engineWorld(t);
  const path = 'http://printer.example.com/page?a=1';
  assert.equal((await ask(w.port, { path, method: 'GET' })).status, 200);
  assert.deepEqual([w.got[0].host, w.got[0].url, w.hosts()], ['printer.example.com', '/page?a=1', ['printer.example.com']]);
  const sent = JSON.stringify(w.got[0].headers);
  assert(!sent.includes(ACCOUNT_KEY) && !sent.includes(DEVICE_KEY), sent);
  assert.equal((await ask(w.gateway, { path, method: 'GET' })).status, 400);
  assert.equal(w.got.length, 1);
});
