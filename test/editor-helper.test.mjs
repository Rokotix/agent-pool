// The package of our extension, and putting it into the editors that start Claude Code through our program.
// No real editor is run: HOME is a throwaway folder and the only editor program is a made-up `codium`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createEditorHelper, HAS_HELPER } from '../src/server/editor-helper.mjs';
import { userDir } from '../src/server/editors.mjs';
import { vsix, zip } from '../src/server/vsix.mjs';
import { throwawayFolder } from './support/cleanup.mjs';

const source = name => readFileSync(new URL(`../src/editor-helper/${name}`, import.meta.url), 'utf8');
const ABOUT = source('package.json'), VERSION = JSON.parse(ABOUT).version;
const CODE = { 'extension.js': source('extension.js'), 'switch.js': source('switch.js') };
const CODIUM = { id: 'vscodium', name: 'VSCodium', dir: 'VSCodium', ext: '.vscode-oss/extensions' };
const NO_UNZIP = spawnSync('unzip', ['-v']).status === 0 ? false : 'unzip is not on this computer';

/** Unpacks with unzip, after it has tested the file. @returns (path) => Buffer */
function unpacked(bytes) {
  const dir = throwawayFolder(), file = join(dir, 'a.vsix'), out = join(dir, 'out');
  writeFileSync(file, bytes);
  execFileSync('unzip', ['-t', file], { stdio: 'pipe' });
  execFileSync('unzip', ['-q', file, '-d', out], { stdio: 'pipe' });
  return path => readFileSync(join(out, path));
}

test('the package is a zip file with the same bytes inside', { skip: NO_UNZIP }, () => {
  const read = unpacked(vsix(ABOUT, CODE));
  assert.deepEqual(read('extension/package.json'), Buffer.from(ABOUT));
  for (const [name, text] of Object.entries(CODE)) assert.deepEqual(read(`extension/${name}`), Buffer.from(text));
  const manifest = read('extension.vsixmanifest').toString();
  assert.match(manifest, new RegExp(`Id="reopen-chats" Version="${VERSION}" Publisher="agent-pool"`));
  assert.match(read('[Content_Types].xml').toString(), /Extension="\.vsixmanifest"/);
});

test('contents that are not ASCII, and empty ones, come out as they went in', { skip: NO_UNZIP }, () => {
  const files = { 'a/words.txt': 'Vi\u1ec7t \u2026\n', 'empty.txt': '' };
  const read = unpacked(zip(files));
  for (const [path, text] of Object.entries(files)) assert.deepEqual(read(path), Buffer.from(text));
});

test('the same input gives the same bytes', () => {
  assert.deepEqual(vsix(ABOUT, CODE), vsix(ABOUT, CODE));
  assert.notDeepEqual(vsix(ABOUT, CODE), vsix(ABOUT, { ...CODE, 'switch.js': `${CODE['switch.js']} ` }));
});

const SKIP = !HAS_HELPER && 'the extension is not used on Windows';

/** A home of its own, and a `codium` that notes what it is asked and keeps the list of extensions as an editor does. */
function world(t, { wrapper = 'ours', cli = true } = {}) {
  const home = throwawayFolder(), bin = join(home, 'bin'), dataDir = join(home, 'data'), program = join(dataDir, 'claude-in-editor.sh');
  const log = join(home, 'calls'), broken = join(home, 'broken'), list = join(home, CODIUM.ext, 'extensions.json');
  const before = { HOME: process.env.HOME, PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    AP_EDITOR_ROOTS: process.env.AP_EDITOR_ROOTS };
  Object.assign(process.env, { HOME: home, PATH: [bin, '/bin'].join(delimiter), AP_EDITOR_ROOTS: join(home, 'Programs') });
  delete process.env.XDG_CONFIG_HOME;
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  assert.equal(homedir(), home);
  for (const dir of [bin, dataDir, dirname(list), userDir(CODIUM)]) mkdirSync(dir, { recursive: true });
  const has = version => writeFileSync(list, JSON.stringify(version ? [{ identifier: { id: 'agent-pool.reopen-chats' }, version }] : []));
  if (cli) {
    writeFileSync(join(bin, 'codium'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (fs.existsSync(${JSON.stringify(broken)})) process.exit(1);
const there = args[0] === '--install-extension';
const entry = { identifier: { id: 'agent-pool.reopen-chats' }, version: ${JSON.stringify(VERSION)} };
fs.writeFileSync(${JSON.stringify(list)}, JSON.stringify(there ? [entry] : []));
`, { mode: 0o755 });
  }
  const settings = join(userDir(CODIUM), 'settings.json');
  const set = to => writeFileSync(settings, JSON.stringify({ 'claudeCode.claudeProcessWrapper': to }));   // none for no `to`
  if (wrapper) set(wrapper === 'ours' ? program : wrapper);
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const helper = createEditorHelper({ dataDir, program });
  /** The same editors, seen by a second copy of the app with a data folder of its own. */
  const another = () => {
    const theirs = join(home, 'data-2'), their = join(theirs, 'claude-in-editor.sh');
    mkdirSync(theirs, { recursive: true });
    return { program: their, helper: createEditorHelper({ dataDir: theirs, program: their }) };
  };
  return { home, dataDir, program, helper, calls, has, set, settings, another, broken: () => writeFileSync(broken, '') };
}

test('installs where the wrapper setting is our program, once', { skip: SKIP }, async t => {
  const w = world(t), file = join(w.dataDir, 'reopen-chats.vsix');
  await w.helper.settle(true);
  assert.deepEqual(w.calls(), [['--install-extension', file, '--force']]);
  const about = { ...JSON.parse(ABOUT), agentPool: { folder: join(w.dataDir, 'switch') } };
  assert.deepEqual(readFileSync(file), vsix(JSON.stringify(about, null, 2), CODE));
  assert.equal(w.helper.ready(), true);
  await w.helper.settle(true);
  assert.equal(w.calls().length, 1);
  assert.equal(w.helper.ready(), true);
});

test('another version is replaced', { skip: SKIP }, async t => {
  const w = world(t);
  w.has('0.9.0');
  await w.helper.settle(true);
  assert.equal(w.calls().length, 1);
  assert.equal(w.helper.ready(), true);
});

test('turned off, it is taken out, and only where it is', { skip: SKIP }, async t => {
  const w = world(t);
  await w.helper.settle(false);
  assert.deepEqual(w.calls(), []);
  await w.helper.settle(true);
  await w.helper.settle(false);
  assert.deepEqual(w.calls()[1], ['--uninstall-extension', 'agent-pool.reopen-chats']);
  assert.equal(w.helper.ready(), false);
  await w.helper.settle(false);
  assert.equal(w.calls().length, 2);
});

test('it is taken out of an editor that no longer starts our program', { skip: SKIP }, async t => {
  const w = world(t);
  await w.helper.settle(true);
  w.set('/opt/their-wrapper.sh');
  await w.helper.settle(true);
  assert.deepEqual(w.calls()[1], ['--uninstall-extension', 'agent-pool.reopen-chats']);
  assert.equal(w.helper.ready(), false);
});

test('it stays while the settings cannot be read, and goes when turned off', { skip: SKIP }, async t => {
  const w = world(t);
  await w.helper.settle(true);
  writeFileSync(w.settings, '{ "a": { b } ');
  await w.helper.settle(true);
  assert.deepEqual([w.calls().length, w.helper.ready()], [1, true]);
  await w.helper.settle(false);
  assert.equal(w.calls().length, 2);
});

for (const [what, wrapper] of [['no settings', null], ['a wrapper of its own', '/opt/their-wrapper.sh']]) {
  test(`an editor with ${what} is not touched`, { skip: SKIP }, async t => {
    const w = world(t, { wrapper }), before = wrapper && readFileSync(w.settings, 'utf8');
    await w.helper.settle(true);
    assert.deepEqual(w.calls(), []);
    assert.equal(w.helper.ready(), false);
    if (wrapper) assert.equal(readFileSync(w.settings, 'utf8'), before);
    else assert.equal(existsSync(w.settings), false);
  });
}

test('a program that fails never rejects, and the next try can work', { skip: SKIP }, async t => {
  const w = world(t), said = t.mock.method(console, 'error', () => {});
  w.broken();
  await w.helper.settle(true);
  assert.equal(w.helper.ready(), false);
  assert.equal(said.mock.callCount(), 1);
  assert.match(said.mock.calls[0].arguments[0], /VSCodium: .*could not be installed/);
  rmSync(join(w.home, 'broken'));
  await w.helper.settle(true);
  assert.equal(w.helper.ready(), true);
});

test('an editor whose program is not found is not counted', { skip: SKIP }, async t => {
  const w = world(t, { cli: false });
  await w.helper.settle(true);
  assert.equal(w.helper.ready(), false);
});

test('a data folder that is gone does not reject', { skip: SKIP }, async t => {
  const w = world(t), said = t.mock.method(console, 'error', () => {});
  rmSync(w.dataDir, { recursive: true });
  await w.helper.settle(true);
  assert.equal(w.helper.ready(), false);
  assert.equal(said.mock.callCount(), 1);
  assert.deepEqual(w.calls(), []);
});

const UNINSTALL = ['--uninstall-extension', 'agent-pool.reopen-chats'];
const verbs = w => w.calls().map(args => args[0]);

test('whether an editor has it is not known until it is settled', { skip: SKIP }, async t => {
  const w = world(t);
  assert.equal(w.helper.ready(), null);
  const settled = w.helper.settle(true);
  assert.equal(w.helper.ready(), null);
  await settled;
  assert.equal(w.helper.ready(), true);
});

test('a copy of the right version that is there is taken over without running the editor', { skip: SKIP }, async t => {
  const w = world(t);
  w.has(VERSION);
  await w.helper.settle(true);
  assert.deepEqual([w.calls(), w.helper.ready()], [[], true]);
  await w.helper.settle(false);
  assert.deepEqual(w.calls(), [UNINSTALL]);
});

for (const on of [false, true]) {
  test(`a second data folder that settles ${on} leaves the extension of the first one`, { skip: SKIP }, async t => {
    const w = world(t), second = w.another();
    await w.helper.settle(true);
    await second.helper.settle(on);
    assert.deepEqual(verbs(w), ['--install-extension']);
    assert.equal(second.helper.ready(), false);
  });

  test(`what another copy of the app needs by now is not taken out, settling ${on}`, { skip: SKIP }, async t => {
    const w = world(t), second = w.another();
    await w.helper.settle(true);
    w.set(second.program);
    await w.helper.settle(on);
    w.set();                                    // and it is not ours any more afterwards either
    await w.helper.settle(false);
    assert.deepEqual(verbs(w), ['--install-extension']);
  });

  test(`our own goes when the wrapper setting is gone, settling ${on}`, { skip: SKIP }, async t => {
    const w = world(t);
    await w.helper.settle(true);
    w.set();
    await w.helper.settle(on);
    assert.deepEqual(w.calls()[1], UNINSTALL);
    assert.equal(w.helper.ready(), false);
  });
}

const WISHES = [
  [[true, false], ['--install-extension', '--uninstall-extension'], false],
  [[false, true], ['--install-extension'], true],
  [[true, false, true], ['--install-extension'], true],
];
for (const [wishes, done, has] of WISHES) {
  test(`wished ${wishes.join(', ')} in quick succession: the last one counts`, { skip: SKIP }, async t => {
    const w = world(t);
    await Promise.all(wishes.map(on => w.helper.settle(on)));
    assert.deepEqual(verbs(w), done);
    assert.equal(w.helper.ready(), has);
  });
}

test('a removal that fails is tried again', { skip: SKIP }, async t => {
  const w = world(t);
  t.mock.method(console, 'error', () => {});
  await w.helper.settle(true);
  w.broken();
  await w.helper.settle(false);
  rmSync(join(w.home, 'broken'));
  await w.helper.settle(false);
  assert.deepEqual(w.calls().slice(1), [UNINSTALL, UNINSTALL]);
});

/** Settles in a process of its own, as part of ending it or not. @returns what ready() said */
function settledInChild(w, ending) {
  const script = join(w.home, 'child.mjs'), said = join(w.home, 'said');
  const from = name => JSON.stringify(new URL(`../src/server/${name}`, import.meta.url).href);
  writeFileSync(script, `
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createEditorHelper } from ${from('editor-helper.mjs')};
import { onShutdown } from ${from('shutdown.mjs')};
if (homedir() !== ${JSON.stringify(w.home)}) process.exit(2);
const helper = createEditorHelper(${JSON.stringify({ dataDir: w.dataDir, program: w.program })});
const settle = async () => {
  await helper.settle(true);
  writeFileSync(${JSON.stringify(said)}, String(helper.ready()));
};
if (${ending}) {
  onShutdown(settle);
  process.emit('SIGTERM');
} else await settle();
`);
  execFileSync(process.execPath, [script], { stdio: 'pipe', timeout: 10_000 });
  return readFileSync(said, 'utf8');
}

test('no editor program is run once the app is ending', { skip: SKIP }, t => {
  const w = world(t);
  assert.equal(settledInChild(w, true), 'false');
  assert.deepEqual(w.calls(), []);
  assert.equal(settledInChild(w, false), 'true');        // the same process does run it otherwise
  assert.deepEqual(verbs(w), ['--install-extension']);
});

test('held for a while, it is there without our program and goes again', { skip: SKIP }, async t => {
  const w = world(t, { wrapper: null });
  assert.equal(await w.helper.hold(CODIUM), true);
  assert.equal(w.helper.ready(), null, 'nobody said yet whether chats are to be written to');
  await w.helper.settle(false);
  assert.equal(w.helper.ready(), false, 'no chat there can be written to');
  assert.deepEqual(verbs(w), ['--install-extension'], 'it stays while it is held');
  await w.helper.release(CODIUM);
  assert.deepEqual(w.calls()[1], UNINSTALL);
});

test('held before it is known what else is wanted: only that editor is looked at', { skip: SKIP }, async t => {
  const w = world(t), first = createEditorHelper({ dataDir: w.dataDir, program: w.program });
  await first.settle(true);
  const later = createEditorHelper({ dataDir: w.dataDir, program: w.program });
  await later.hold({ id: 'cursor' });
  assert.deepEqual(verbs(w), ['--install-extension'], 'what the last run put into another editor stays');
  await later.hold(CODIUM);
  await later.release(CODIUM);
  assert.equal(verbs(w).includes(UNINSTALL[0]), false, 'and so does the one of an editor that starts our program');
  const other = world(t, { wrapper: null });
  await other.helper.hold(CODIUM);
  await other.helper.release(CODIUM);
  assert.deepEqual(other.calls().at(-1), UNINSTALL, 'what was only held goes again');
});

test('held where our program is, it stays afterwards', { skip: SKIP }, async t => {
  const w = world(t);
  await w.helper.settle(true);
  await w.helper.hold(CODIUM);
  await w.helper.release(CODIUM);
  assert.equal(w.calls().filter(args => args[0] === UNINSTALL[0]).length, 0);
  assert.equal(w.helper.ready(), true);
});

test('held while a round is under way that began without it', { skip: SKIP }, async t => {
  const w = world(t, { wrapper: null }), said = t.mock.method(console, 'error', () => {});
  w.helper.settle(false);
  assert.equal(await w.helper.hold(CODIUM), true);
  assert.deepEqual([verbs(w), said.mock.callCount()], [['--install-extension'], 0]);
});

test('what is being installed is noted before, and no longer when that failed', { skip: SKIP }, async t => {
  t.mock.method(console, 'error', () => {});
  const w = world(t, { wrapper: null }), note = join(w.dataDir, 'reopen-chats.json'), noted = () => readFileSync(note, 'utf8');
  const program = join(w.home, 'bin', 'codium'), then = join(w.home, 'noted');
  const text = readFileSync(program, 'utf8').replace('const fs =', `require('node:fs').copyFileSync('${note}', '${then}');\nconst fs =`);
  writeFileSync(program, text);
  await w.helper.hold(CODIUM);
  assert.deepEqual([readFileSync(then, 'utf8'), noted()], ['["vscodium"]', '["vscodium"]']);
  w.has(null);
  w.broken();
  await createEditorHelper({ dataDir: w.dataDir, program: w.program }).hold(CODIUM);
  assert.equal(noted(), '[]');
});

test('held, but it cannot be installed', { skip: SKIP }, async t => {
  t.mock.method(console, 'error', () => {});
  const w = world(t, { wrapper: null });
  w.broken();
  assert.equal(await w.helper.hold(CODIUM), false);
});
