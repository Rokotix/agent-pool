// After an editor was connected: its open windows are loaded again one by one, and the extension that does it goes again.
// The windows are made up: a process id in a list, and the file that our extension would write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWindowSwitch } from '../src/server/window-switch.mjs';
import { throwawayFolder } from './support/cleanup.mjs';
import { until } from './support/wait.mjs';

const IDE = { id: 'vscode', name: 'VS Code', cli: '/made/up/code', program: '/made/up/', root: '/made/up/resources/app' };
const TIMES = { look: 10, answers: 150, limit: 20_000 };
// Ids that are alive for certain, or not: this process, its parent, and one no computer gives.
const A = process.pid, B = process.ppid, GONE = 2 ** 30;

function world(t, { installs = true, possible = true, chats = [], times = {} } = {}) {
  const asks = join(throwawayFolder(), 'switch'), dir = join(asks, IDE.id), held = [];
  const all = new Map([[7, { parent: 1, line: '/made/up/code' }]]);
  const it = { all, rest: { others: [], othersWork: false }, unknown: false, processes: () => all };
  const helper = {
    asks, possible,
    hold: async ide => {
      held.push(`hold ${ide.id}`);
      return installs;
    },
    release: ide => { held.push(`release ${ide.id}`); },
  };
  const rest = {
    processes: async () => it.processes(), windows: async () => new Set(chats),
    unknown: async () => it.unknown, of: async () => it.rest,
  };
  const windows = createWindowSwitch({ helper, rest, times: { ...TIMES, ...times } });
  t.after(() => windows.stop());
  const open = pid => all.set(pid, { parent: 7, line: '/made/up/code window' });
  const says = (pid, result = 'here') => writeFileSync(join(dir, `${pid}.json`), JSON.stringify({ result }));
  const ask = () => {
    try { return JSON.parse(readFileSync(join(dir, 'ask.json'), 'utf8')); } catch { return null; }      // not asked
  };
  return Object.assign(it, { windows, held, dir, asks, open, close: pid => all.delete(pid), says, ask });
}
const asked = w => until('it asks', () => w.ask());

test('each window that is there is told what its chats do, and once none is left the extension goes', async t => {
  const w = world(t, { chats: [A] }), began = Date.now();
  w.open(A);
  const over = w.windows.start(IDE);
  assert.equal(w.windows.state(IDE.id), 'waiting');
  const first = await asked(w);
  assert.deepEqual([first.root, first.windows], [IDE.root, {}]);
  assert(first.at >= began && first.until > Date.now());
  w.says(A);
  await until('the window is in it', () => w.ask()?.windows[A]);
  assert.deepEqual(w.ask().windows[A], w.rest);
  w.unknown = true;
  await until('it is not known what it does', () => w.ask()?.windows[A].unknown);
  w.close(A);
  await over;
  assert.equal(w.windows.state(IDE.id), null);
  assert.deepEqual(w.held, ['hold vscode', 'release vscode']);
  assert.equal(existsSync(w.dir), false, 'nothing is asked any more');
});

test('it waits as long as a window is at work, and does not mistake it for one that is done', async t => {
  const w = world(t);
  w.open(A);
  w.open(B);
  const over = w.windows.start(IDE);
  await asked(w);
  w.says(A, 'at-work');
  w.says(B, 'reload');
  w.close(B);
  await new Promise(done => { setTimeout(done, TIMES.answers * 2); });
  assert.equal(w.windows.state(IDE.id), 'waiting');
  w.close(A);
  await over;
  assert.equal(w.windows.state(IDE.id), null);
});

test('an editor that is closed needs nothing, and one that closes meanwhile neither', async t => {
  const w = world(t);
  w.all.clear();
  await w.windows.start(IDE);
  assert.deepEqual([w.held, w.windows.state(IDE.id)], [[], null]);
  const later = world(t);
  later.open(A);
  const over = later.windows.start(IDE);
  await asked(later);
  later.says(A);
  later.all.clear();
  await over;
  assert.equal(later.windows.state(IDE.id), null);
});

for (const [what, options] of [
  ['the extension cannot be installed', { installs: false }], ['Windows has no such extension', { possible: false }],
  ['a window has an older one that does not answer', {}],
]) {
  test(`${what}: the user is told, until those windows are gone`, async t => {
    const w = world(t, { chats: [A], ...options });
    w.open(A);
    await w.windows.start(IDE);
    assert.equal(w.windows.state(IDE.id), 'manual');
    assert.equal(existsSync(w.dir), false);
  });
}

test('without a chat from before there is nothing to tell', async t => {
  const w = world(t, { installs: false });
  await w.windows.start(IDE);
  assert.equal(w.windows.state(IDE.id), null);
});

test('a window that is gone by the time somebody looks is not named', async t => {
  const w = world(t, { possible: false, chats: [GONE] });
  await w.windows.start(IDE);
  assert.equal(w.windows.state(IDE.id), null);
});

test('after the limit it is left to the user', async t => {
  const w = world(t, { times: { limit: 300 } });
  w.open(A);
  const over = w.windows.start(IDE);
  await asked(w);
  w.says(A, 'at-work');
  await over;
  assert.equal(w.windows.state(IDE.id), 'manual');
  assert.deepEqual(w.held, ['hold vscode', 'release vscode']);
});

test('disconnected again meanwhile: only the newer change counts', async t => {
  const w = world(t);
  w.open(A);
  const first = w.windows.start(IDE), { at } = await asked(w);
  w.says(A, 'at-work');
  const second = w.windows.start(IDE);
  await first;
  await until('it asks anew', () => w.ask()?.at > at);
  assert.equal(w.windows.state(IDE.id), 'waiting');
  w.close(A);
  await second;
  assert.equal(w.held.at(-1), 'release vscode');
  assert.equal(w.held.filter(h => h.startsWith('release')).length, 1);
});

test('a computer too busy to list its processes is asked again', async t => {
  const w = world(t);
  w.open(A);
  const over = w.windows.start(IDE);
  await asked(w);
  w.says(A);
  w.processes = () => null;
  await new Promise(done => { setTimeout(done, TIMES.answers * 2); });
  assert.equal(w.windows.state(IDE.id), 'waiting');
  w.processes = () => w.all;
  w.close(A);
  await over;
  assert.equal(w.windows.state(IDE.id), null);
});

test('the app ends: nothing is asked any more, and what an earlier run asked is gone at the start', async t => {
  const w = world(t);
  w.open(A);
  const over = w.windows.start(IDE);
  await asked(w);
  await w.windows.stop();
  await over;
  assert.equal(existsSync(w.asks) && readdirSync(w.asks).some(id => existsSync(join(w.asks, id, 'ask.json'))), false);
  mkdirSync(w.dir, { recursive: true });
  writeFileSync(join(w.dir, 'ask.json'), '{}');
  createWindowSwitch({ helper: { asks: w.asks }, rest: {} });
  await until('it is cleared', () => !existsSync(w.dir));
});

test('a fault is written down and never thrown', async t => {
  const said = t.mock.method(console, 'error', () => {}), w = world(t);
  w.processes = () => { throw new Error('made up'); };
  await w.windows.start(IDE);
  assert.match(said.mock.calls[0].arguments[0], /^VS Code: its open windows could not be loaded again\. made up/);
  assert.equal(w.windows.state(IDE.id), null);
});
