// A chat in the side bar has no tab to open again, so its window is loaded again. That ends whatever runs in the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ID, atTheComputer, chatInTab, later, start } from './support/editor-window.mjs';

/** A chat in the side bar, beside a file. */
function inSideBar(t) {
  const it = start(t);
  it.world.add('a.js', 1, null);
  it.world.chats[ID] = { sideBar: true };
  return it;
}
async function answers(it, result, over) {
  assert.equal(await it.answer(over), result);
  await it.looked();
}

test('the window is loaded again once, after the answer was given', async t => {
  const it = inSideBar(t);
  await answers(it, 'done');
  assert.deepEqual([it.world.reloads, it.world.closed], [1, []]);
});

test('a chat in a tab never has the window loaded again', async t => {
  const it = start(t);
  chatInTab(it.world);
  await answers(it, 'done');
  assert.equal(it.world.reloads, 0);
});

const BUSY = [
  ['another chat that does not rest', 'at-work', () => {}, it => ({ others: [it.other({ rests: false, title: 'Another chat' })] })],
  ['another chat that began to work', 'at-work', () => {}, it => ({ others: [it.other({ status: 'busy', title: 'Another chat' })] })],
  ['an agent of another kind at work', 'at-work', () => {}, () => ({ othersWork: true })],
  ['a notebook', 'notebook', world => { world.workspace.notebookDocuments.push({}); }],
  ['a terminal drawn by an extension', 'terminal', world => { world.window.terminals.push({ creationOptions: { pty: {} } }); }],
  ['a terminal that is not kept', 'terminal', world => {
    world.keepsTerminals = false;
    world.window.terminals.push({ creationOptions: {} });
  }],
  ['a program being debugged', 'at-work', world => { world.debug.activeDebugSession = {}; }],
  ['a task that runs', 'at-work', world => { world.tasks.taskExecutions.push({}); }],
  ['a file that would be lost', 'unsaved', world => {
    world.hotExit = 'off';
    world.workspace.textDocuments.push({ isDirty: true });
  }],
];
for (const [what, result, arrange, over = () => ({})] of BUSY) {
  test(`${what}: the window is not loaded again`, async t => {
    const it = inSideBar(t);
    it.world.add('Another chat', 1);            // shown in a tab, which ends with the window all the same
    arrange(it.world);
    await answers(it, result, over(it));
    assert.deepEqual([it.world.reloads, it.world.closed], [0, []]);
  });
}

test('a file and a terminal that the editor keeps do not hold it back', async t => {
  const it = inSideBar(t);
  it.world.workspace.textDocuments.push({ isDirty: true });
  it.world.window.terminals.push({ creationOptions: {} });
  await answers(it, 'done');
  assert.equal(it.world.reloads, 1);
});

test('while another chat is at work the side bar is shown only once, and later the window is loaded again', async t => {
  const it = inSideBar(t), others = [it.other({ rests: false, title: 'Another chat' })];
  it.world.add('Another chat', 1);
  for (let i = 0; i < 3; i++) await answers(it, 'at-work', { others });
  assert.equal(it.world.opened.length, 1);
  await answers(it, 'done', { others: [it.other()] });
  assert.deepEqual([it.world.opened.length, it.world.reloads], [1, 1]);
});

test('somebody who came to the window meanwhile keeps it', async t => {
  const it = inSideBar(t);
  later(1000);
  it.world.onOpen = () => atTheComputer(it.world, 0);
  await answers(it, 'in-use');
  assert.equal(it.world.reloads, 0);
});

test('once the window is about to be loaded again, nothing else is begun in it', async t => {
  const it = inSideBar(t);
  await answers(it, 'done');
  it.world.chats[ID] = { tab: it.world.add('Fix the login page of the shop', 1), label: 'Fix the login page of the shop' };
  it.ask();
  await it.looked();
  assert.deepEqual([it.world.reloads, it.world.closed], [1, []]);
});
