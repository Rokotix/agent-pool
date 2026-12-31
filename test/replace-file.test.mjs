// Files are saved also while another program has the old one open, for which Windows refuses to replace it at first.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stop, stopAll, throwawayFolder, track } from './support/cleanup.mjs';
import { writeJsonAtomic } from '../engine/src/config.js';

const windowsOnly = { skip: process.platform !== 'win32' && 'only Windows refuses to replace a file that is open' };
const ENGINE = fileURLToPath(new URL('../engine/src/index.js', import.meta.url));
after(stopAll);

/** A process that runs `code` with the path as `file`, once it says that it has begun. */
async function other(file, code) {
  const child = track(spawn(process.execPath, ['-e', `const fs = require('fs'), file = process.argv[1]; ${code}; console.log('up');`, file],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true }));
  await new Promise(done => { child.stdout.once('data', done); });
  return child;
}
function saved() {
  const dir = throwawayFolder(), file = join(dir, 'saved.json');
  writeFileSync(file, '{"was":1}');
  return { dir, file, now: () => JSON.parse(readFileSync(file, 'utf8')) };
}

test('a file that another program has open for a moment is saved', async () => {
  const { dir, file, now } = saved();
  await other(file, 'const fd = fs.openSync(file); setTimeout(() => fs.closeSync(fd), 400)');
  await writeJsonAtomic(file, { is: 2 });
  assert.deepEqual(now(), { is: 2 });
  assert.deepEqual(readdirSync(dir), ['saved.json']);
});

test('one that stays open is said, after less than others wait for the lock, and is as it was', windowsOnly, async () => {
  const { dir, file, now } = saved(), child = await other(file, 'fs.openSync(file); setInterval(() => {}, 1000)');
  const from = Date.now();
  await assert.rejects(writeJsonAtomic(file, { is: 2 }), { code: 'EPERM' });
  assert(Date.now() - from < 2000, `${Date.now() - from} ms`);
  assert.deepEqual(now(), { was: 1 });
  assert.deepEqual(readdirSync(dir), ['saved.json'], 'no copy with keys is left');
  await stop(child);
});

test('settings of the app that are saved at once are all kept', async () => {
  process.env.AP_DATA_DIR = throwawayFolder();
  const { createAppSettings } = await import('../src/server/app-settings.mjs'), settings = createAppSettings();
  await Promise.all([settings.save({ keepAwake: true }), settings.save({ autoOrder: true }), settings.save({ manual: { a: 1 } })]);
  const again = createAppSettings();
  await again.load();
  assert.deepEqual(again.current, { autoOrder: true, manual: { a: 1 }, keepAwake: true });
});

test('a command stores a setting while another program has the config open', async () => {
  const { file, now } = saved(), env = { ...process.env, TEAMCLAUDE_CONFIG: file, TEAMROUTER_CONFIG: file, TEAMCLAUDE_DISABLE_AUTOUPDATE: '1' };
  writeFileSync(file, JSON.stringify({ proxy: { port: 1, apiKey: 'x' }, accounts: [] }));
  // Lets go only once the new file waits beside it, so that the first try always finds it open.
  await other(file, `const fd = fs.openSync(file), dir = require('path').dirname(file);
    const look = setInterval(() => {
      if (!fs.readdirSync(dir).some(name => name.includes('.tmp-'))) return;
      clearInterval(look);
      setTimeout(() => fs.closeSync(fd), 200);
    }, 5)`);
  await new Promise((done, no) => {
    execFile(process.execPath, [ENGINE, 'probe', '300'], { env, windowsHide: true }, (e, out, err) => e ? no(new Error(err || out)) : done());
  });
  assert.equal(now().quotaProbeSeconds, 300);
});
