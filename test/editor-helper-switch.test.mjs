// Our extension in a made-up editor that was just connected: which window is loaded again, and when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atTheComputer, later, start } from './support/editor-window.mjs';
import { until } from './support/wait.mjs';

const REST = { others: [], othersWork: false, older: true };
/** Agent Pool's side: asks, and reads what the window says. */
function asked(t, options) {
  const it = start(t, options), sessions = join(it.dir, 'sessions');
  const dir = join(it.world.switches, 'vscode'), file = join(dir, `${process.pid}.json`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(sessions);
  const ask = (about, over = {}) => writeFileSync(join(dir, 'ask.json'), JSON.stringify({
    root: realpathSync(it.dir), at: Date.now(), seen: Date.now(), until: Date.now() + 15_000, sessions, known: [],
    windows: about ? { [process.pid]: { ...REST, ...about } } : {}, ...over,
  }));
  const said = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).result : null);
  return { ...it, dir, file, sessions, tell: ask, says: result => until(`the window says ${result}`, () => said() === result), said };
}

test('a window says that it is there, and is loaded again once, when it is known to rest', async t => {
  const it = asked(t);
  it.tell(null);
  await it.says('here');
  assert.equal(it.world.reloads, 0);
  it.tell(REST);
  await it.says('reload');
  await it.looked();
  assert.equal(it.world.reloads, 1);
});

for (const [what, about] of [
  ['a chat at work', it => ({ others: [it.other({ rests: false })], othersWork: false })],
  ['a chat that began to work', it => ({ others: [it.other({ status: 'busy' })], othersWork: false })],
  ['Codex at work', () => ({ others: [], othersWork: true })],
  ['a Claude Code nobody knows about', () => ({ unknown: true })],
]) {
  test(`${what} holds it back, until it rests`, async t => {
    const it = asked(t);
    it.tell(about(it));
    await it.says('at-work');
    assert.equal(it.world.reloads, 0);
    it.tell({ others: [it.other()], othersWork: false });
    await it.says('reload');
    assert.equal(it.world.reloads, 1);
  });
}

test('nothing is loaded again under somebody\'s hands', async t => {
  const it = asked(t);
  atTheComputer(it.world, 0);
  it.tell(REST);
  await it.says('in-use');
  assert.equal(it.world.reloads, 0);
});

test('another editor, a window that began later and a question that is too old are left alone', async t => {
  const it = asked(t);
  for (const over of [{ root: join(it.dir, 'another') }, { at: Date.now() - 86_400_000 }, { until: Date.now() - 1 }]) {
    it.tell(REST, over);
    await it.looked();
    assert.deepEqual([it.said(), it.world.reloads], [null, 0], JSON.stringify(over));
  }
});

test('a question that is no JSON, or taken back, does no harm', async t => {
  const it = asked(t);
  writeFileSync(join(it.dir, 'ask.json'), '{ "root": ');
  await it.looked();
  it.tell(REST);
  await it.says('reload');
});

test('a window on another computer is never loaded again: the settings here are not its own', async t => {
  const it = asked(t, { remoteName: 'ssh-remote' });
  it.tell(REST);
  await it.looked();
  assert.deepEqual([it.said(), it.world.reloads], [null, 0]);
});

test('a window without a chat from before is left alone, but one that shows only the sign-in is loaded again', async t => {
  const it = asked(t);
  it.tell({ older: false });
  await it.says('nothing');
  it.world.add('Claude Code');
  it.tell({ older: false, others: [it.other({ status: 'busy' })] });
  await it.looked();
  assert.deepEqual([it.said(), it.world.reloads], ['nothing', 0], 'its chats are new');
  it.tell({ older: false });
  await it.says('reload');
  assert.equal(it.world.reloads, 1);
});

test('a chat that began since Agent Pool looked holds it back, one that ended does not', async t => {
  const it = asked(t), list = pid => writeFileSync(join(it.sessions, `${pid}.json`), '{}');
  list(process.ppid);
  list(2 ** 30);
  it.tell(REST);
  await it.says('at-work');
  assert.equal(it.world.reloads, 0);
  it.tell(REST, { known: [process.ppid] });
  await it.says('reload');
});

test('a chat that did something since then holds it back, though it rests again', async t => {
  const it = asked(t), chat = it.other();
  utimesSync(chat.list, new Date(), new Date(Date.now() + 5000));
  it.tell({ others: [chat] });
  await it.says('at-work');
  it.tell({ others: [chat] }, { seen: Date.now() + 6000 });
  await it.says('reload');
});

test('it is more patient than for a message that waits: text that was typed would be lost', async t => {
  const it = asked(t);
  atTheComputer(it.world, 30_000);
  it.tell(REST);
  await it.says('in-use');
  it.world.window.state.focused = false;
  await it.looked();
  later(10_000);
  it.tell(REST);
  await it.looked();
  assert.deepEqual([it.said(), it.world.reloads], ['in-use', 0]);
  later(6000);
  it.tell(REST);
  await it.says('reload');
});
