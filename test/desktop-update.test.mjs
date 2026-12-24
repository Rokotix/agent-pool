// The updater of the desktop app, in Node with stand-ins for Electron and electron-updater: a failure is shown, and
// the app goes on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import Module, { createRequire } from 'node:module';
import { join } from 'node:path';
import { listen, throwawayFolder } from './support/cleanup.mjs';

const require = createRequire(import.meta.url), dir = throwawayFolder();
const { download } = require('../src/desktop/download.cjs');

const CONTENT = Buffer.alloc(3_000_000, 'agent pool'), sha512 = createHash('sha512').update(CONTENT).digest('base64');
let web;
before(async () => {
  web = await listen(createServer((req, res) => {
    if (req.url === '/gone.zip') return res.writeHead(404).end();
    res.writeHead(200, { 'content-length': CONTENT.length });
    if (req.url === '/cut.zip') return res.write(CONTENT.subarray(0, 1000), () => res.destroy());
    res.end(CONTENT);
  }));
});
after(() => web.close());
const fetchInto = (dest, file, set = () => {}) => download(file, dest, { feedUrl: `${web.url}/`, set });

test('a download arrives whole, and says how far it is', async () => {
  const dest = join(dir, 'good.zip'), shown = [];
  await fetchInto(dest, { url: 'good.zip', sha512 }, p => shown.push(p.progress));
  assert(readFileSync(dest).equals(CONTENT));
  assert.equal(shown.at(-1), 100);
  assert.equal(new Set(shown).size, shown.length, 'each percent once');
});

test('a download that cannot be written, breaks off, is damaged or is not there fails, and leaves nothing', async () => {
  await assert.rejects(fetchInto(join(dir, 'no', 'folder.zip'), { url: 'good.zip', sha512 }), /ENOENT/);
  for (const [url, sum, why] of [['cut.zip', sha512, /./], ['good.zip', 'other', /damaged/], ['gone.zip', sha512, /HTTP 404/]]) {
    const dest = join(dir, 'bad.zip');
    await assert.rejects(fetchInto(dest, { url, sha512: sum }), why, url);
    assert.equal(existsSync(dest), false, url);
  }
});

/** updates.cjs as on Windows and Linux. `quitAndInstall` is what the updater does then. */
async function updates(quitAndInstall) {
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '9.9.9', files: [] } }),
    downloadUpdate: async () => {},
    quitAndInstall: () => quitAndInstall(updater),
  });
  updater.on('error', () => {});                  // as the real one has
  const load = Module._load, { platform } = process, did = [];
  const electron = { app: { isPackaged: true, getVersion: () => '1.0.0' }, dialog: {}, shell: {} };
  const standIns = { electron, 'electron-updater': { autoUpdater: updater } };
  Module._load = (name, ...rest) => standIns[name] ?? load(name, ...rest);
  Object.defineProperty(process, 'platform', { value: 'linux' });
  writeFileSync(join(dir, 'app-update.yml'), 'url: https://updates.example.com/\n');
  process.resourcesPath = dir;
  try {
    for (const name of ['updates', 'mac-update']) delete require.cache[require.resolve(`../src/desktop/${name}.cjs`)];
    const made = require('../src/desktop/updates.cjs');
    const note = what => async () => did.push(what);
    made.init({ send() {}, beforeInstall: note('stopped'), notInstalled: note('started') });
    await made.check(false);
    return { install: async () => (await made.install()).update, did };
  } finally {
    Module._load = load;
    Object.defineProperty(process, 'platform', { value: platform });
  }
}

test('an installer that does not start: the server is started again, and the reason is shown', async () => {
  const { install, did } = await updates(updater => updater.emit('error', new Error('No installer\nmore')));
  const { status, error, version } = await install();
  assert.deepEqual([status, error, version], ['error', 'No installer If the proxy was running, start it again.', '9.9.9']);
  assert.deepEqual(did, ['stopped', 'started']);
  assert.equal((await install()).status, 'error', 'it can be tried again');
  assert.equal(did.length, 4);
});

test('an installer that starts: the app is about to quit', async () => {
  const { install, did } = await updates(() => {});
  assert.equal((await install()).status, 'ready');
  assert.deepEqual(did, ['stopped']);
});
