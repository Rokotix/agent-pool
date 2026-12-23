// Quitting while a sign-in is renewed: the new token reaches the disk, the port is free at once, and the wait has an end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { startApp } from './support/app-server.mjs';
import { exited } from './support/cleanup.mjs';
import { KEY, signInWorld } from './support/sign-in-world.mjs';

const windows = process.platform === 'win32' && 'a signal ends a process at once there';
const saved = (world, row) => !world.service.renewals.includes(row.refreshToken);

/** A request that makes the proxy renew the token of `account`. Its own answer is cut by the quit. */
function askFor(url, account) {
  fetch(`${url}/tc-acct/${account}/v1/messages`, {
    method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
    body: '{"model":"claude-sonnet-5-5","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}',
  }).catch(() => {});
}

async function portFree(world, url) {
  const start = Date.now();
  await world.until('a free port', () => fetch(url).then(() => false, () => true));
  return Date.now() - start;
}

/** `renewal`: gives the promise the token endpoint waits for before it answers. */
async function quitDuring(t, renewal) {
  const world = await signInWorld(t), proxy = await world.proxy();
  const url = `http://127.0.0.1:${world.config.read().proxy.port}`;
  world.service.before = () => renewal(world);
  askFor(url, 'A');
  await world.until('a renewal under way', () => world.service.renewals.length);
  const start = Date.now(), ended = once(proxy.child, 'exit');
  proxy.child.kill('SIGTERM');
  const free = await portFree(world, url);
  assert(free < 1500, `the port was free after ${free} ms`);
  assert(!exited(proxy.child), 'it still waits for the renewal');
  assert.deepEqual(await ended, [0, null], proxy.child.said);
  return { world, ms: Date.now() - start };
}

test('the engine is stopped during a renewal: the new sign-in is on disk', { skip: windows }, async t => {
  const { world, ms } = await quitDuring(t, world => world.sleep(4000));
  assert(saved(world, world.config.row()), 'the sign-in on disk is not used up');
  assert(ms < 7000, `ended after ${ms} ms`);
});

test('a renewal that is never answered holds the engine for 10 s at most', { skip: windows }, async t => {
  const { ms } = await quitDuring(t, () => new Promise(() => {}));
  assert(ms > 9000 && ms < 12_000, `ended after ${ms} ms`);
});

/** The app as a person runs it, with its proxy, on the made-up accounts of `world`. */
async function appOf(world) {
  const env = { ...world.env, NODE_OPTIONS: `--import ${world.preload}` };
  const app = await startApp({ data: world.dir, config: world.config.read(), env });
  await app.startProxy();
  return app;
}

test('the app quits during the renewals of three accounts: all are saved, and the app does not wait', { skip: windows }, async t => {
  const world = await signInWorld(t), config = world.config.read();
  for (const id of ['b', 'c']) {
    world.service.live.add(`refresh-${id}`);
    config.accounts.push({ ...config.accounts[0], id, name: id.toUpperCase(), accessToken: `access-${id}`, refreshToken: `refresh-${id}` });
  }
  world.config.write(config);
  const app = await appOf(world), asked = world.service.renewals;
  // They end one after the other, so the log lines of the first two meet an output that nobody reads any more.
  world.service.before = () => world.sleep(1000 + 1000 * asked.length);
  for (const [i, name] of ['A', 'B', 'C'].entries()) {
    askFor(app.proxyUrl, name);
    await world.until(`the renewal of ${name}`, () => asked.length === i + 1);
  }
  const start = Date.now();
  await app.close();
  assert(Date.now() - start < 2000, `the app took ${Date.now() - start} ms`);
  await portFree(world, app.proxyUrl);
  await world.until('all sign-ins on disk', () => world.config.read().accounts.every(row => saved(world, row)), 8000);
});

test('Stop pressed twice, then the app quits: the renewal is still saved', { skip: windows }, async t => {
  const world = await signInWorld(t);
  const app = await appOf(world);
  world.service.before = () => world.sleep(3000);
  askFor(app.proxyUrl, 'A');
  await world.until('a renewal under way', () => world.service.renewals.length);
  assert.equal((await app.api('/api/proxy/stop', {})).ok, true);
  assert.match((await app.api('/api/proxy/stop', {})).error, /already stopping/);
  await app.close();
  await world.until('the sign-in on disk', () => saved(world, world.config.row()), 8000);
});
