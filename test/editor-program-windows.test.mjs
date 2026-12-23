// Putting the program for editors in place on Windows, while an older copy of it may still be running: a
// program that runs cannot be written to there, but it can be renamed, so the old one is moved aside.
//
// Windows only, and really running programs: on another system nothing holds a file open this way, so the
// case it is here to cover would not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceProgram } from '../src/server/editor-program-windows.mjs';
import { stop, throwawayFolder, track } from './support/cleanup.mjs';
import { until } from './support/wait.mjs';

const MADE = new URL('../build/windows/', import.meta.url).pathname.slice(1);
const nodeExe = () => (existsSync(MADE) ? readdirSync(MADE).find(n => /^node-[\d.]+\.exe$/.test(n)) : null);
const skip = process.platform !== 'win32'
  ? 'a running program only holds its file on Windows'
  : !nodeExe() && 'the program for editors is not built: npm run build:windows';

/** A copy of a real program at `to`, left running, so that its file is held open as in an editor. */
function running(t, to) {
  const child = track(spawn(to, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true }));
  t.after(() => stop(child));
  return child;
}

test('a program is replaced while an older copy of it runs, and the running one is left alone', { skip },
  async t => {
    const dir = throwawayFolder(), to = join(dir, 'claude-in-editor.exe');
    const from = join(dir, 'newer.exe');
    copyFileSync(join(MADE, nodeExe()), to);
    // Anything of other bytes will do: what matters is that `to` is held open while it is replaced.
    copyFileSync(join(MADE, 'claude-in-editor.exe'), from);
    const child = running(t, to);
    await until('the older copy to be running', () => child.pid && child.exitCode === null);

    await replaceProgram(from, to);

    assert.deepEqual(readFileSync(to), readFileSync(from), 'the new program is in its place');
    assert.equal(child.exitCode, null, 'the copy that was running was not ended by it');
    const aside = readdirSync(dir).filter(n => n.includes('.exe.old-'));
    assert.equal(aside.length, 1, `the old one was moved aside, not deleted: ${readdirSync(dir)}`);
    assert.ok(!existsSync(`${to}.tmp`), 'nothing half-written is left behind');
  });

test('a program that is already the right one is left untouched', { skip }, async t => {
  const dir = throwawayFolder(), to = join(dir, 'claude-in-editor.exe'), from = join(dir, 'same.exe');
  copyFileSync(join(MADE, 'claude-in-editor.exe'), to);
  copyFileSync(join(MADE, 'claude-in-editor.exe'), from);
  await replaceProgram(from, to);
  assert.deepEqual(readdirSync(dir).filter(n => n.includes('.old-')), [], 'no copy was made of what matched');
  assert.ok(!existsSync(`${to}.tmp`));
});

test('a program that cannot be read is not put in place, and what was there stays', { skip }, async t => {
  const dir = throwawayFolder(), to = join(dir, 'claude-in-editor.exe');
  writeFileSync(to, 'the one that is already there');
  await assert.rejects(replaceProgram(join(dir, 'not-there.exe'), to), /ENOENT/);
  assert.equal(readFileSync(to, 'utf8'), 'the one that is already there');
});
