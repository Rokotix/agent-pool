// What becomes of the way into the editors when a part of it fails, on Windows: the program for editors cannot be put in
// place, or Claude Code's settings cannot be changed. The whole app, from a copy whose files can be broken and put right.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { throwawayFolder } from './support/cleanup.mjs';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..'), WINDOWS = process.env.WINDIR || 'C:\\Windows';
const skip = (process.platform !== 'win32' && 'the program for editors is another one there')
  || (!existsSync(join(WINDOWS, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')) && 'the C# compiler of Windows is missing');
const SETTING = 'claudeCode.claudeProcessWrapper', EXE = 'data/claude-in-editor.exe';

let rig, app, cs, good;
before(async () => {
  if (skip) return;
  const root = join(throwawayFolder(), 'app');
  process.env.AP_TEST_ROOT = root;             // read by the rig when it loads
  process.env.AP_HOOK_RETRY_MS = '500';
  for (const part of ['src', 'engine', 'package.json']) cpSync(join(HERE, part), join(root, part), { recursive: true });
  cs = join(root, 'src', 'windows', 'claude-in-editor.cs');
  good = readFileSync(cs);
  const { ensureLauncher } = await import('../src/server/windows-launcher-build.mjs');
  await ensureLauncher({ root });              // now, or linking the first bot waits for it
  rig = await import('./support/telegram-rig.mjs');
  ({ app } = await import('./support/telegram-app.mjs'));
});
beforeEach(() => { if (!skip) mend(); });
after(() => rig?.stopAll());

// The source is newer than the launcher then, so it has to be made again, and cannot be.
const spoil = () => appendFileSync(cs, '\nnot C#');
const mend = () => writeFileSync(cs, good);

/** The app with VS Code connected to it. */
async function connected(options) {
  const tg = await rig.fakeTelegram(), a = await app(tg, { from: 'claude-vscode', ...options });
  const file = a.at('appdata/Code/User/settings.json');
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(a.at('home/.vscode/extensions/anthropic.claude-code-2.1.355'), { recursive: true });
  writeFileSync(file, '{}\n');
  await a.api('/api/ide/connect', { id: 'vscode' });
  const set = () => JSON.parse(readFileSync(file, 'utf8'))[SETTING];
  const view = () => a.api('/api/telegram');
  /** Quits the app, does `closed`, and waits until the app that was started again has said `what` of itself. */
  async function again(closed, what) {
    await a.restart(closed);
    let last;
    await rig.until('the app started again', async () => what(last = await view().catch(() => ({}))), 30_000, () => JSON.stringify(last));
  }
  /** A message reaches the chat that is opened in the editor now. */
  async function getsIn(text) {
    const { child } = await a.editor();
    tg.say(text);
    await rig.until(text, () => a.runs().some(r => r.got === text), 20_000, () => JSON.stringify(tg.sent.slice(-3).map(m => m.text)));
    child.stdin.end();
  }
  return { ...a, tg, set, view, again, getsIn };
}

test('a newer program cannot be made: the one from before goes on, it is said, and it is tried again', { skip }, async () => {
  const a = await connected(), program = a.at(EXE);
  assert.equal(a.set(), program);
  await a.again(spoil, t => t.editorProblem);
  const { editorProblem, reachesEditors } = await a.view();
  assert.match(editorProblem, /^The program for editors stays the one from before: .*could not be made\..*tries again every minute\.$/);
  assert.deepEqual([a.set(), reachesEditors], [program, true]);
  await a.getsIn('with the program from before');
  mend();
  await rig.until('nothing wrong', async () => (await a.view()).editorProblem === null, 20_000);
  assert.deepEqual([a.set(), (await a.view()).reachesEditors], [program, true]);
});

test('the program is gone and cannot be made: the setting is taken out, and comes back by itself', { skip }, async () => {
  const a = await connected(), program = a.at(EXE);
  await a.again(() => {
    spoil();
    rmSync(program);
  }, t => t.editorProblem);
  assert.match((await a.view()).editorProblem, /^Messages cannot go into a chat that is open in an editor: /);
  await rig.until('the setting to go: no chat would start through it', () => !a.set());
  assert.equal((await a.view()).reachesEditors, false);
  mend();
  await rig.until('the setting', () => a.set() === program, 20_000);
  await rig.until('it to be said', async () => (await a.view()).reachesEditors, 20_000);
  assert.equal((await a.view()).editorProblem, null);
  await a.getsIn('after it came back');
});

test('a program that is there but does not run is taken out of the editors, until one that runs is', { skip }, async () => {
  const a = await connected(), program = a.at(EXE);
  await a.again(() => {
    spoil();
    copyFileSync(join(WINDOWS, 'System32', 'where.exe'), program);
  }, t => t.editorProblem);
  await rig.until('the setting to go', () => !a.set());
  assert.equal((await a.view()).reachesEditors, false);
  mend();
  await rig.until('the setting', () => a.set() === program, 20_000);
});

test('a program that only starts Claude Code stays where it is set, and no message is promised', { skip }, async () => {
  const a = await connected(), program = a.at(EXE);
  await a.again(() => {
    spoil();
    rmSync(a.at('data/claude-in-editor.txt'));      // without it the launcher starts Claude Code directly
  }, t => t.editorProblem);
  await rig.sleep(3000);                 // some tries later too
  const { editorProblem, reachesEditors } = await a.view();
  assert.match(editorProblem, /^Messages cannot go into/);
  assert.deepEqual([a.set(), reachesEditors], [program, false]);
});

test('an editor that could not be set up is not pointed at a program that has gone since', { skip }, async () => {
  const a = await connected(), program = a.at(EXE), file = a.at('appdata/Code/User/settings.json');
  const { [SETTING]: _, ...others } = JSON.parse(readFileSync(file, 'utf8'));
  await a.again(() => writeFileSync(file, 'not json'), t => t.editorProblem);
  spoil();
  rmSync(program);
  writeFileSync(file, JSON.stringify(others));
  await rig.until('it is looked at again', async () => /^Messages cannot go/.test((await a.view()).editorProblem), 20_000);
  assert.equal(a.set(), undefined);
  mend();
  await rig.until('the setting', () => a.set() === program, 20_000);
});

test('settings of Claude Code that cannot be changed keep no message out of an open chat', { skip }, async () => {
  const a = await connected({ settings: 'not json' });
  const { setupProblem, reachesEditors, editorProblem } = await a.view();
  assert.match(setupProblem, /not valid JSON/, 'it is still said');
  assert.deepEqual([a.set(), reachesEditors, editorProblem], [a.at(EXE), true, null]);
  await a.getsIn('without the hooks');
  await a.again(() => {}, t => t.setupProblem);      // and the same from a start, where nothing else had set it up before
  assert.equal((await a.view()).reachesEditors, true);
  await a.getsIn('without the hooks, after a start');
  writeFileSync(a.at('claude/settings.json'), '{}');
  await rig.until('the hooks', async () => (await a.view()).setupProblem === null, 20_000);
  assert.match(readFileSync(a.at('claude/settings.json'), 'utf8'), /PermissionRequest/);
});
