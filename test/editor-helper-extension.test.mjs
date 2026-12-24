// The extension in the editor (src/editor-helper) against a made-up editor: which tab it closes and reopens, and when not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ID, QUIET_MS, TITLE, atTheComputer, chatInTab, later, platform, start } from './support/editor-window.mjs';

/** No tab is known for certain, so the window is loaded again instead. */
async function reloads(it, over) {
  assert.equal(await it.answer(over), 'done');
  await it.looked();
  assert.equal(it.world.reloads, 1);
}

test('closes exactly the chat tab and opens it again in the same column', async t => {
  const it = start(t), { world } = it, { tab, other, file } = chatInTab(world);
  world.window.activeTextEditor = { document: 'a.js', viewColumn: 1 };
  assert.equal(await it.answer(), 'done');
  assert.deepEqual(world.closed, [tab]);
  assert.deepEqual(world.opened, [{ id: ID, column: undefined }, { id: ID, column: 2 }]);
  assert.deepEqual(world.groups[1].tabs, [other, world.chats[ID].tab]);
  assert.deepEqual(world.groups[0].tabs, [file]);
  assert.deepEqual(world.shown, [{ document: 'a.js', column: 1 }]);
});

test('a window in front and a computer that was touched: nothing is moved', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  atTheComputer(world, QUIET_MS - 1000);
  assert.equal(await it.answer(), 'in-use');
  assert.deepEqual([world.opened, world.closed], [[], []]);
});

test('a window in front of a computer nobody touched for the quiet time is not in use', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  atTheComputer(world, QUIET_MS);
  assert.equal(await it.answer(), 'done');
});

test('a window that was not in front for the quiet time is not in use, whatever the computer says', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  Object.assign(world.window.state, { focused: false, active: true });
  world.idleMs = 0;
  assert.equal(await it.answer(), 'done');
});

test('a window that was in front a moment ago is in use, and soon no longer', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  atTheComputer(world, 0);
  await it.looked();
  world.window.state.focused = false;
  assert.equal(await it.answer(), 'in-use');
  assert.deepEqual([world.opened, world.closed], [[], []]);
  later(3000);
  assert.equal(await it.answer(), 'done');
});

const UNKNOWN = [
  ['ioreg fails', world => { world.fails = true; }],
  ['ioreg does not say how long', world => { world.output = 'nothing of use'; }],
  ['there is no ioreg', () => platform('linux')],
];
for (const [what, arrange] of UNKNOWN) {
  test(`${what}: a window in front counts as used, one that is not does not`, async t => {
    const it = start(t), { world } = it;
    chatInTab(world);
    arrange(world);
    world.window.state.focused = true;
    assert.equal(await it.answer(), 'in-use');
    assert.deepEqual([world.opened, world.closed], [[], []]);
    world.window.state.focused = false;
    later(QUIET_MS + 1000);
    assert.equal(await it.answer(), 'done');
  });
}

test('an ask that is no longer valid is not acted on', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  assert.equal(await it.answer({ until: Date.now() - 1 }), 'too-late');
  assert.deepEqual([world.opened, world.closed], [[], []]);
});

test('an ask that runs out while the tab is shown closes nothing', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  world.onOpen = () => { later(11_000); };
  assert.equal(await it.answer(), 'too-late');
  assert.deepEqual(world.closed, []);
  assert.equal(world.opened.length, 1);
});

test('an ask that runs out while the computer is asked closes nothing', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  atTheComputer(world, QUIET_MS);
  world.onIoreg = times => { if (times === 2) later(11_000); };           // ioreg may take up to 3 s
  assert.equal(await it.answer(), 'too-late');
  assert.deepEqual(world.closed, []);
});

test('somebody who touches the computer while the tab is shown keeps the tab', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  atTheComputer(world, QUIET_MS);
  world.onOpen = () => { world.idleMs = 0; };
  assert.equal(await it.answer(), 'in-use');
  assert.deepEqual(world.closed, []);
  assert.equal(world.opened.length, 1);
});

test('another tab that is in front by the time of closing: nothing is closed', async t => {
  const it = start(t), { world } = it, { other } = chatInTab(world);
  atTheComputer(world, QUIET_MS);
  world.onIoreg = times => { if (times === 2) world.show(other); };
  assert.equal(await it.answer(), 'in-use');
  assert.deepEqual(world.closed, []);
});

for (const [what, about] of [['says it does not rest', { rests: false }], ['has a busy list file', { status: 'busy' }]]) {
  test(`more chats than chat tabs and another one that ${what}: at work`, async t => {
    const it = start(t), { world } = it;
    world.add(TITLE, 1);
    world.chats[ID] = { tab: world.groups[0].tabs[0], label: TITLE };
    assert.equal(await it.answer({ others: [it.other(about)] }), 'at-work');
    assert.deepEqual([world.opened, world.closed], [[], []]);
  });

  test(`another one that ${what}, in a tab of its own: it is opened anew`, async t => {
    const it = start(t), { world } = it;
    chatInTab(world);                     // two chat tabs, and a file
    assert.equal(await it.answer({ others: [it.other({ ...about, title: 'Another chat' })] }), 'done');
  });

  test(`another one that ${what}, which no tab shows though there are enough: at work`, async t => {
    const it = start(t), { world } = it, { tab } = chatInTab(world);
    assert.equal(await it.answer({ others: [it.other(about)] }), 'at-work');
    assert.ok(!world.closed.includes(tab));
  });
}

test('more chats than chat tabs, all of them at rest: it is opened anew', async t => {
  const it = start(t), { world } = it;
  world.chats[ID] = { tab: world.add(TITLE, 1), label: TITLE };
  assert.equal(await it.answer({ others: [it.other()] }), 'done');
});

test('another chat that starts to work while the tab is shown: at work, nothing closed', async t => {
  const it = start(t), { world } = it, beside = it.other();
  world.chats[ID] = { tab: world.add(TITLE, 1), label: TITLE };
  world.onOpen = () => writeFileSync(beside.list, JSON.stringify({ status: 'busy' }));
  assert.equal(await it.answer({ others: [beside] }), 'at-work');
  assert.deepEqual(world.closed, []);
});

test('a tab that closes beside the front one does not make that one another tab', async t => {
  const it = start(t), { world } = it, left = world.add('Another one', 1), tab = world.add('Not this one', 1);
  world.chats[ID] = { sideBar: true };
  world.onOpen = () => left.group.tabs.splice(0, 1);
  await reloads(it);
  assert.ok(!world.closed.includes(tab));
});

test('a file that opens meanwhile does not make the tab of the chat a new one', async t => {
  const it = start(t), { world } = it, { tab } = chatInTab(world);
  world.onOpen = (chat, nth) => { if (nth === 1) world.add('b.js', 1, null); };
  assert.equal(await it.answer(), 'done');
  assert.deepEqual([world.closed, world.opened.length], [[tab], 2]);
});

test('the front tab was there already and another chat bears the same title: none is closed', async t => {
  const it = start(t), { world } = it;
  world.add(TITLE, 1);
  world.chats[ID] = { sideBar: true };
  await reloads(it, { others: [it.other({ title: TITLE })] });
  assert.deepEqual(world.closed, []);
});

test('a front tab renamed during the wait does not count as another tab', async t => {
  const it = start(t), { world } = it, tab = world.add('Write the release notes', 1);
  world.chats[ID] = { sideBar: true };
  world.onOpen = () => { tab.label = 'Release notes of May'; };
  await reloads(it);
  assert.deepEqual(world.closed, []);
});

test('opening anew that fails once is tried again', async t => {
  const it = start(t), { world } = it, { tab } = chatInTab(world);
  world.onOpen = (chat, times) => { if (times === 2) throw new Error('not ready'); };
  assert.equal(await it.answer(), 'done');
  assert.deepEqual(world.closed, [tab]);
  assert.deepEqual(world.opened.map(o => o.column), [undefined, 2, 2]);
  assert.ok(world.chats[ID].tab);
});

test('opening anew that fails twice is answered as failed', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  world.onOpen = (chat, times) => { if (times > 1) throw new Error('not ready'); };
  assert.equal(await it.answer(), 'failed');
  assert.equal(world.opened.length, 3);
});

test('a chat that is not idle, or whose list file is missing, is at work', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  writeFileSync(it.list, JSON.stringify({ status: 'busy' }));
  assert.equal(await it.answer(), 'at-work');
  rmSync(it.list);
  assert.equal(await it.answer(), 'at-work');
  assert.deepEqual([world.opened, world.closed], [[], []]);
});

test('a chat that starts to work while its tab is shown keeps the tab', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  world.onOpen = () => writeFileSync(it.list, JSON.stringify({ status: 'busy' }));
  assert.equal(await it.answer(), 'at-work');
  assert.deepEqual(world.closed, []);
  assert.equal(world.opened.length, 1);
});

test('a chat only in the side bar, for which a tab is added: that tab goes again, the others stay', async t => {
  const it = start(t), { world } = it, kept = [world.add('Another chat', 1), world.add('a.js', 1, null)];
  world.chats[ID] = { tab: null, label: TITLE };
  await reloads(it);
  assert.deepEqual(world.closed.map(tab => tab.label), [TITLE]);
  assert.deepEqual(world.groups[0].tabs, kept);
  assert.equal(world.opened.length, 1);
});

test('a side bar that opens while a file is in front closes nothing', async t => {
  const it = start(t), { world } = it;
  world.add('a.js', 1, null);
  world.chats[ID] = { sideBar: true };
  await reloads(it);
  assert.deepEqual(world.closed, []);
});

test('another Claude tab in front with another label is left alone', async t => {
  const it = start(t), { world } = it;
  world.add('Write the release notes', 1);
  world.chats[ID] = { sideBar: true };
  await reloads(it);
  assert.deepEqual(world.closed, []);
});

test('another tab whose whole label is only the start of the title is left alone', async t => {
  const it = start(t), { world } = it;
  world.add('Fix', 1);                          // a chat of its own, not cut off: there is no ellipsis
  world.chats[ID] = { sideBar: true };
  await reloads(it);
  assert.deepEqual(world.closed, []);
});

// Claude Code cuts a title after 24 characters and puts one ellipsis; three dots belong to a title of its own.
for (const [cut, result] of [['…', 'opened anew'], ['...', 'not known by it']]) {
  test(`a tab already in front whose label is the start of the title and "${cut}": ${result}`, async t => {
    const it = start(t), { world } = it, label = `${TITLE.slice(0, 12)}${cut}`, tab = world.add(label, 2);
    world.chats[ID] = { tab, label };
    assert.equal(await it.answer(), 'done');
    assert.deepEqual(world.closed, cut === '…' ? [tab] : []);
  });
}

test('a title is compared with its line breaks and double spaces taken as one space', async t => {
  const it = start(t), { world } = it, tab = world.add(TITLE, 2);
  world.chats[ID] = { tab, label: TITLE };
  assert.equal(await it.answer({ titles: ['Another', `  ${TITLE.replace(' the ', '\n\n the  ')} `] }), 'done');
});

test('a tab that does not close is not opened a second time', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  world.closes = false;
  assert.equal(await it.answer(), 'not-closed');
  assert.equal(world.opened.length, 1);
});

test('a command that fails is answered', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  world.onOpen = () => { throw new Error('no such command'); };
  assert.equal(await it.answer(), 'failed');
  assert.deepEqual(world.closed, []);
});

test('an ask for the window of another process gets no answer', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  it.ask({ host: process.pid + 1 });
  await it.looked();
  assert.equal(existsSync(it.answerFile), false);
  assert.deepEqual([world.opened, world.closed], [[], []]);
});

test('a malformed ask, a bad id and others that are no list are ignored, and later asks still work', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  it.write('{ not json');
  await it.looked();
  for (const over of [{ id: '../../escape' }, { id: undefined }, { others: 'Fix' }, { others: undefined }]) {
    it.ask(over);
    await it.looked();
  }
  assert.equal(existsSync(it.answerFile), false);
  assert.equal(existsSync(join(it.asks, '..', '..', 'escape.answer')), false);
  assert.deepEqual([world.opened, world.closed], [[], []]);
  assert.equal(await it.answer(), 'done');
});

test('the same ask is acted on once, the next one again', async t => {
  const it = start(t), { world } = it;
  chatInTab(world);
  assert.equal(await it.answer({ n: 41 }), 'done');
  rmSync(it.answerFile);
  await it.looked();
  assert.equal(existsSync(it.answerFile), false);
  assert.equal(world.closed.length, 1);
  assert.equal(await it.answer({ n: 42 }), 'done');
  assert.equal(world.closed.length, 2);
});

for (const [what, setting] of [['no wrapper setting', null], ['a wrapper that is not ours', 'my-wrapper.sh']]) {
  test(`${what}: the asks are not read`, async t => {
    const it = start(t, { setting }), { world } = it;
    chatInTab(world);
    it.ask();
    await it.looked();
    assert.equal(existsSync(it.answerFile), false);
    assert.deepEqual([world.opened, world.closed], [[], []]);
  });
}
