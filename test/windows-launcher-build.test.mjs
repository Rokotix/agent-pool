// The launcher for editors on Windows makes itself when the app runs from source, and what is said when it cannot: alone,
// then in the whole app with a message's way into an editor. Each in a copy of the app in a throwaway folder.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync,
  utimesSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..'), WINDOWS = process.env.WINDIR || 'C:\\Windows';
const CSC = join(WINDOWS, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const skip = (process.platform !== 'win32' && 'the launcher is for Windows only')
  || (!existsSync(CSC) && 'the C# compiler of Windows is missing');
const LAUNCHER = 'claude-in-editor.exe', NODE = `node-${process.versions.node}.exe`;
const self = { file: process.execPath, version: process.versions.node };

let rig, build;
before(async () => {
  if (skip) return;
  // The copy that telegram-app.mjs starts. Named before the rig loads, which reads it then.
  const { throwawayFolder } = await import('./support/cleanup.mjs');
  process.env.AP_TEST_ROOT = join(throwawayFolder(), 'app');
  for (const part of ['src', 'engine', 'package.json']) cpSync(join(HERE, part), join(process.env.AP_TEST_ROOT, part), { recursive: true });
  rig = await import('./support/telegram-rig.mjs');
  build = await import('../src/server/windows-launcher-build.mjs');
});
after(() => rig?.stopAll());

/** Only what the launcher is made from, in a folder of its own. */
function sources() {
  const root = rig.folder(), made = join(root, 'build', 'windows'), cs = join(root, 'src', 'windows', 'claude-in-editor.cs');
  cpSync(join(HERE, 'src', 'windows'), dirname(cs), { recursive: true });
  return { root, made, cs, launcher: join(made, LAUNCHER) };
}
const ensure = (root, node = self) => build.ensureLauncher({ root, findNode: async () => node });
const notAsked = { root: null, findNode: () => assert.fail('nothing had to be made') };
const inside = made => readdirSync(made).filter(name => name !== 'node-LICENSE').sort();

/** What was made really runs: the launcher starts the Node beside it. */
function runs(made) {
  const { stdout, status } = spawnSync(join(made, LAUNCHER), [join(made, NODE), '-p', '6*7'], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual([status, stdout.trim()], [0, '42']);
}

test('a launcher that is missing is made, runs, and is not made again', { skip }, async () => {
  const { root, made, launcher } = sources();
  assert.equal(build.canHaveLauncher(root), true, 'said before it is made');
  await ensure(root);
  assert.deepEqual(inside(made), [LAUNCHER, NODE].sort(), 'nothing is left aside');
  runs(made);
  const { mtimeMs } = statSync(launcher);
  await build.ensureLauncher({ ...notAsked, root });
  assert.equal(statSync(launcher).mtimeMs, mtimeMs);
});

test('a launcher older than any of its sources is made again, with the Node of now only', { skip }, async () => {
  const { root, made, cs, launcher } = sources();
  await ensure(root);
  writeFileSync(join(made, 'node-1.2.3.exe'), 'of an older Node');
  for (const source of [cs, join(dirname(cs), 'win32-calls.cs')]) {
    const old = new Date(Date.now() - 60_000);
    utimesSync(launcher, old, old);
    for (const name of readdirSync(dirname(cs))) utimesSync(join(dirname(cs), name), new Date(0), new Date(0));
    await build.ensureLauncher({ ...notAsked, root });
    utimesSync(source, new Date(old.getTime() + 1000), new Date(old.getTime() + 1000));
    await ensure(root);
    assert.ok(statSync(launcher).mtimeMs > old.getTime() + 1000, source);
    assert.deepEqual(inside(made), [LAUNCHER, NODE].sort());
  }
});

test('what a build that was cut short leaves is not taken for a good one', { skip }, async () => {
  for (const left of [LAUNCHER, NODE, join('making-x', LAUNCHER)]) {
    const { root, made } = sources();
    mkdirSync(dirname(join(made, left)), { recursive: true });
    writeFileSync(join(made, left), 'half');
    await ensure(root);
    runs(made);
  }
});

test('sources that do not compile: the reason in one line, nothing put in place, good once they are', { skip }, async () => {
  const { root, made, cs } = sources(), good = readFileSync(cs);
  appendFileSync(cs, '\nnot C#');
  await assert.rejects(ensure(root), e => {
    assert.match(e.message, /^The program for editors could not be made\. The C# compiler .*error CS\d+.*\. Correct that/);
    assert.doesNotMatch(e.message, /[\r\n]/);
    return true;
  });
  assert.deepEqual(readdirSync(made), []);
  writeFileSync(cs, good);
  await ensure(root);
  runs(made);
});

test('a Node that cannot be copied leaves no launcher behind', { skip }, async () => {
  const { root, made } = sources();
  await assert.rejects(ensure(root, { file: join(root, 'gone.exe'), version: '26.0.0' }), /could not be made\. ENOENT/);
  assert.deepEqual(readdirSync(made), []);
});

test('two copies of the app that make it at once both have it', { skip }, async () => {
  const { root, made } = sources();
  await Promise.all([ensure(root), ensure(root), ensure(root)]);
  assert.deepEqual(inside(made), [LAUNCHER, NODE].sort());
  runs(made);
});

test('a package, which has no sources, never compiles: it has the launcher or says that it is missing', { skip }, async () => {
  const { root, made } = sources();
  await ensure(root);
  rmSync(join(root, 'src'), { recursive: true });
  await build.ensureLauncher({ ...notAsked, root });
  assert.equal(build.canHaveLauncher(root), true);
  rmSync(join(made, LAUNCHER));
  assert.equal(build.canHaveLauncher(root), false);
  await assert.rejects(build.ensureLauncher({ ...notAsked, root }), /is missing from this copy of Agent Pool.*Install Agent Pool again\.$/);
});

test('under Electron the Node is the first real one on the PATH, by its own path', { skip }, async () => {
  const fake = rig.folder(), versions = { ...process.versions, electron: '45.0.0' };
  copyFileSync(join(WINDOWS, 'System32', 'where.exe'), join(fake, 'node.exe'));      // a program, but no Node
  const path = dirs => dirs.join(delimiter);
  assert.deepEqual(await build.plainNode({ versions, path: path(['', '.', rig.folder(), fake, `"${dirname(process.execPath)}"`]) }), self);
  await assert.rejects(build.plainNode({ versions, path: path(['', '.', fake]) }),
    /^Error: No Node 22 or newer.*https:\/\/nodejs\.org, then open Agent Pool again\.$/);
  assert.deepEqual(await build.plainNode({ path: '' }), self, 'without Electron it is the one that runs');
});

/** The whole app from the copy, whose launcher is gone. `log()` is what the server said. */
async function appFromSource() {
  const { app } = await import('./support/telegram-app.mjs');
  const said = join(rig.folder(), 'server.log'), log = openSync(said, 'a'), tg = await rig.fakeTelegram();
  rig.atEnd(() => closeSync(log));         // or Windows keeps the folder
  rmSync(join(rig.ROOT, 'build'), { recursive: true, force: true });
  const a = await app(tg, { from: 'claude-vscode', log });
  return { a, tg, view: () => a.api('/api/telegram'), log: () => readFileSync(said, 'utf8') };
}
const MADE_HERE = () => join(rig.ROOT, 'build', 'windows', LAUNCHER);

test('the app started from source without a launcher makes it, and a message reaches the chat in the editor', { skip }, async () => {
  const { a, tg, view } = await appFromSource();
  await rig.until('messages to reach editors', async () => (await view()).reachesEditors, 30_000);
  assert.ok(existsSync(MADE_HERE()));
  assert.equal((await view()).editorProblem, null);
  const { child } = await a.editor();
  tg.say('into the editor');
  await rig.until('the message', () => a.runs().some(r => r.got === 'into the editor'), 20_000);
  child.stdin.end();
});

test('a launcher that cannot be made: the app runs, the page and the log say why, until it can be', { skip }, async () => {
  const cs = join(rig.ROOT, 'src', 'windows', 'claude-in-editor.cs'), good = readFileSync(cs);
  appendFileSync(cs, '\nnot C#');
  try {
    const { a, view, log } = await appFromSource();
    await rig.until('the problem', async () => (await view()).editorProblem, 30_000);
    const { editorProblem, reachesEditors, setupProblem } = await view();
    assert.match(editorProblem, /^Messages cannot go into a chat that is open in an editor: The program for editors could not be made\./);
    assert.match(editorProblem, /error CS\d+/);
    assert.deepEqual([reachesEditors, setupProblem], [false, null]);
    assert.match(log(), /^Telegram: The program for editors could not be made\..*error CS\d+/m);

    await a.api('/api/telegram/options', { control: false });
    assert.equal((await view()).editorProblem, null, 'nothing to say while writing to agents is off');
    writeFileSync(cs, good);
    const { reachesEditors: now, editorProblem: wrong } = await a.api('/api/telegram/options', { control: true });
    assert.deepEqual([now, wrong], [true, null], 'made once it can be, without a restart');
  } finally {
    writeFileSync(cs, good);
  }
});

test('a package without its launcher says so, and compiles nothing', { skip }, async () => {
  const dir = join(rig.ROOT, 'src', 'windows');
  rmSync(dir, { recursive: true });
  try {
    const { view, log } = await appFromSource();
    await rig.until('the problem', async () => (await view()).editorProblem, 30_000);
    assert.match((await view()).editorProblem, /missing from this copy of Agent Pool.*Install Agent Pool again\./);
    assert.match(log(), /^Telegram: The program for editors is missing/m);
    assert.ok(!existsSync(MADE_HERE()));
  } finally {
    cpSync(join(HERE, 'src', 'windows'), dir, { recursive: true });
  }
});
