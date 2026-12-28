// Putting the program for editors in place on Windows, while an older copy of it may still be running: a
// program that runs cannot be written to there, but it can be renamed, so the old one is moved aside.
//
// Windows only, and really running programs: on another system nothing holds a file open this way, so the
// case it is here to cover would not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installWindowsProgram, replaceProgram, whatRuns } from '../src/server/editor-program-windows.mjs';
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

const CSC = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const noCompiler = skip || (!existsSync(CSC) && 'the C# compiler of Windows is missing');

/**
 * A stand-in for the launcher that says `says` on its error output and `it runs` on its output, in a folder
 * shaped like build/windows/. Its Node is never started, only copied, so a few bytes of it are enough.
 */
function madeFolder(says) {
  const made = throwawayFolder();
  const source = join(made, 'stub.cs');
  writeFileSync(source, `using System;
class Stub {
  static int Main() {
    ${says ? `Console.Error.WriteLine(${JSON.stringify(says)}); Console.Error.Flush();` : ''}
    Console.Out.WriteLine("it runs");
    return 0;
  }
}
`);
  execFileSync(CSC, ['/nologo', '/target:winexe', '/platform:x64', `/out:${join(made, 'claude-in-editor.exe')}`,
    source], { stdio: 'pipe' });
  writeFileSync(join(made, 'node-1.2.3.exe'), 'never started, only copied and named in the list');
  return made;
}

/** Puts the stand-in in place the way the app does, and gives back whatever the trial run made of it. */
const putInPlace = made => {
  const dir = throwawayFolder();
  return installWindowsProgram({
    dir, made, js: join(dir, 'route-wrapper.mjs'), sock: join(dir, 'route.json'),
    program: join(dir, 'claude-in-editor.exe'),
  });
};

test('a launcher that cannot tie the agent to its own life fails the trial run, however well it otherwise ran',
  { skip: noCompiler }, async t => {
    // Exactly what src/windows/claude-in-editor.cs writes when Windows refuses it a job object.
    const made = madeFolder('claude-in-editor: Windows made no job object (5)');
    await assert.rejects(putInPlace(made), (e) => {
      assert.match(e.message, /does not end its agent with the editor's tab/);
      assert.match(e.message, /Windows made no job object \(5\)/);
      assert.ok(!/[\r\n]/.test(e.message), `the line break leaked into what the user is shown: ${e.message}`);
      return true;
    });
  });

test('a launcher that says nothing of itself passes the trial run', { skip: noCompiler }, async t => {
  await putInPlace(madeFolder(null));         // resolves, or this test fails with the reason
});

test('what the launcher says on any other subject does not fail the trial run', { skip: noCompiler }, async t => {
  await putInPlace(madeFolder('node: some warning of its own that is nothing to do with us'));
});

test('a program that fails once or twice is not taken for one that does not run', { skip: noCompiler, timeout: 30_000 }, async () => {
  const dir = throwawayFolder(), program = join(dir, 'claude-in-editor.exe'), count = join(dir, 'count'), source = join(dir, 'stub.cs');
  writeFileSync(source, `using System;
using System.IO;
class Stub {
  static int Main() {
    File.AppendAllText(${JSON.stringify(count)}, "x");
    if (File.ReadAllText(${JSON.stringify(count)}).Length < 3) return 1;
    Console.Out.WriteLine("it runs");
    return 0;
  }
}
`);
  execFileSync(CSC, ['/nologo', '/target:winexe', '/platform:x64', `/out:${program}`, source], { stdio: 'pipe' });
  writeFileSync(join(dir, 'claude-in-editor.txt'), `${[process.execPath, source, 'route.json'].join('\n')}\n`);
  assert.equal(await whatRuns(program), 'reaches');
  assert.equal(readFileSync(count, 'utf8'), 'xxx');
});
