// Our extension in a made-up editor that was just connected: which window is loaded again, and when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atTheComputer, start } from './support/editor-window.mjs';
import { until } from './support/wait.mjs';

const REST = { others: [], othersWork: false };
/** Agent Pool's side: asks, and reads what the window says. */
function asked(t) {
  const it = start(t), dir = join(it.world.switches, 'vscode'), file = join(dir, `${process.pid}.json`);
  mkdirSync(dir, { recursive: true });
  const ask = (about, over = {}) => writeFileSync(join(dir, 'ask.json'), JSON.stringify({
    root: realpathSync(it.dir), at: Date.now(), until: Date.now() + 15_000, windows: about ? { [process.pid]: about } : {}, ...over,
  }));
  const said = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).result : null);
  return { ...it, dir, file, tell: ask, says: result => until(`the window says ${result}`, () => said() === result), said };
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
