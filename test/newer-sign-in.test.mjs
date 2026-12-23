// Whose sign-in the disk ends up with, when a renewal meets another one: of a person, of another process, or of a second
// row with the same sign-in. The newest one stays, and no token is sent twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { signInWorld } from './support/sign-in-world.mjs';

test('a person signs in right after the proxy saved a renewal: that sign-in stays', async t => {
  const world = await signInWorld(t), proxy = await world.proxy();
  world.signInAfterSave();
  assert.equal((await proxy.ask()).status, 200);
  await world.sleep(500);
  assert.equal(world.config.row().refreshToken, 'refresh-again');
});

test('the accounts command waits for a slow account: a sign-in on another one meanwhile stays', async t => {
  const world = await signInWorld(t);
  world.addAccounts(['b']);
  world.service.before = token => world.sleep(token === 'refresh-b' ? 2500 : 50);
  const command = world.run(['accounts']), ended = once(command, 'exit');
  await world.until('A is saved', () => world.config.row().refreshToken.startsWith('refresh-renewed'));
  world.signInAgain();
  assert.deepEqual(await ended, [0, null], command.said);
  assert.equal(world.config.row().refreshToken, 'refresh-again');
  assert(world.config.read().accounts.every(world.service.alive));
});

test('another sign-in on disk is the newer one, also with an earlier end: it is used, and renewed when it has expired', async t => {
  for (const [left, by, renewals] of [[3_600_000, 'other', []], [-7_200_000, 'renewed-1', ['refresh-other']]]) {
    const world = await signInWorld(t, { left: 240_000 }), proxy = await world.proxy();
    // The proxy's own token ends later than the one on disk, and the service takes neither of its tokens any more.
    world.service.live.delete('refresh-0');
    world.service.issue('other');
    if (left < 0) world.config.change({ expiresAt: Date.now() + left });
    world.config.change({ accessToken: 'access-other', refreshToken: 'refresh-other', expiresAt: Date.now() + Math.min(left, 200_000) });
    const answer = await proxy.ask();
    assert.deepEqual([answer.status, answer.by], [200, by]);
    assert.deepEqual(world.service.renewals, renewals);
    assert(world.service.alive(world.config.row()));
  }
});

test('one sign-in in two rows, asked at once: one renewal, and both rows get it', async t => {
  const world = await signInWorld(t, { left: -60_000 }), whole = world.config.read();
  whole.accounts.push({ ...whole.accounts[0], id: 'z', name: 'Z' });
  world.config.write(whole);
  const proxy = await world.proxy();
  world.service.before = () => world.sleep(300);
  const answers = await Promise.all([proxy.ask('A'), proxy.ask('Z')]);
  assert.deepEqual(answers.map(a => [a.status, a.by]), [[200, 'renewed-1'], [200, 'renewed-1']]);
  assert.deepEqual(world.service.renewals, ['refresh-0']);
  assert(world.config.read().accounts.every(world.service.alive));
});
