// Updates from the release folder set at build time (AP_UPDATE_URL, see docs/development.md "Releasing").
//
// Windows and Linux: electron-updater downloads the new build and installs it on restart.
// macOS: the build is not signed, so Squirrel.Mac (electron-updater's way) refuses it. Instead the app
// downloads the new .zip, checks its sha512 from latest-mac.yml and swaps its own bundle in place.

const { app, dialog, shell } = require('electron');
const { createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { accessSync, constants, createWriteStream, existsSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');

const CHECK_EVERY = 6 * 60 * 60 * 1000;
const MAC = process.platform === 'darwin';

let updater = null, feedUrl = null, send = () => {}, beforeInstall = async () => {};
let st = { status: 'idle', version: null, notes: null, progress: null, error: null };
let info = null, checking = null;

function set(patch) { st = { ...st, ...patch }; send('ap:update', state()); }
// manual: the user has to finish the install (macOS copy not in a place it can replace itself).
function state() { return { update: { ...st, enabled: !!updater, manual: MAC && !ownBundle() } }; }

function readFeed() {
  const f = join(process.resourcesPath, 'app-update.yml');
  if (!existsSync(f)) return null;
  const m = /^url:\s*['"]?([^'"\n]+)/m.exec(readFileSync(f, 'utf8'));
  return m && /^https?:\/\//.test(m[1].trim()) ? m[1].trim().replace(/\/?$/, '/') : null;
}

function init(opts) {
  send = opts.send; beforeInstall = opts.beforeInstall;
  feedUrl = app.isPackaged ? readFeed() : null;
  if (!feedUrl) { set({ status: 'unsupported' }); return; }
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.logger = null;
  updater.on('download-progress', p => set({ status: 'downloading', progress: Math.round(p.percent) }));
  setTimeout(() => check(false), 5000);
  setInterval(() => check(false), CHECK_EVERY).unref();
}

function notesText(n) {
  if (!n) return null;
  if (Array.isArray(n)) n = n.map(x => x.note).join('\n');
  return String(n).replace(/<[^>]+>/g, '').trim().slice(0, 4000) || null;
}

// Look for a newer version. `interactive` (the menu item) reports the result in a dialog.
async function check(interactive) {
  if (!updater) {
    if (interactive) dialog.showMessageBox({ message: 'Updates are not set up for this build.', detail: 'It was built without an update URL (AP_UPDATE_URL).' });
    return state();
  }
  if (['downloading', 'ready'].includes(st.status)) return state();
  checking ??= (async () => {
    set({ status: 'checking', error: null });
    try {
      const r = await updater.checkForUpdates();
      const newer = r?.isUpdateAvailable ?? (r?.updateInfo && r.updateInfo.version !== app.getVersion());
      if (newer) {
        info = r.updateInfo;
        set({ status: 'available', version: info.version, notes: notesText(info.releaseNotes), progress: null });
      } else set({ status: 'none', version: null });
    } catch (e) {
      set({ status: 'error', error: String(e?.message || e).split('\n')[0] });
    } finally { checking = null; }
  })();
  await checking;
  if (interactive) {
    if (st.status === 'available') dialog.showMessageBox({ message: `Agent Pool ${st.version} is available.`, detail: 'Use the Update button in the window header to install it.' });
    else if (st.status === 'none') dialog.showMessageBox({ message: 'Agent Pool is up to date.', detail: `Version ${app.getVersion()}.` });
    else if (st.status === 'error') dialog.showMessageBox({ type: 'warning', message: 'Could not check for updates.', detail: st.error });
  }
  return state();
}

async function install() {
  if (!updater || !info || !['available', 'error'].includes(st.status)) return state();
  try {
    if (MAC) await installMac();
    else {
      set({ status: 'downloading', progress: 0, error: null });
      await updater.downloadUpdate();
      set({ status: 'ready', progress: 100 });
      await beforeInstall();
      updater.quitAndInstall(true, true);
    }
  } catch (e) {
    set({ status: 'error', error: String(e?.message || e).split('\n')[0] });
  }
  return state();
}

function pick(files, ext) {
  const list = (files || []).filter(f => f.url.toLowerCase().endsWith(ext));
  const arch = process.arch;
  return list.find(f => f.url.includes(arch)) || list.find(f => arch === 'x64' && !/arm64/.test(f.url)) || list[0];
}

// Download a release file to `dest`, reporting progress and checking the sha512 from latest-mac.yml.
async function download(file, dest) {
  const res = await fetch(new URL(file.url, feedUrl).toString());
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || file.size || 0;
  const hash = createHash('sha512');
  const out = createWriteStream(dest);
  let got = 0, shown = -1;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
      got += chunk.length;
      const pct = total ? Math.floor(got * 100 / total) : null;
      if (pct !== shown) { shown = pct; set({ progress: pct }); }
    }
  } finally { await new Promise(r => out.end(r)); }
  if (file.sha512 && hash.digest('base64') !== file.sha512) {
    try { unlinkSync(dest); } catch {}
    throw new Error('The download is damaged (checksum mismatch). Try again.');
  }
}

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, (err, _out, errOut) => err ? reject(new Error(String(errOut || err.message).trim())) : resolve());
});

// The .app this process runs from, when it can be replaced in place: not inside a mounted .dmg and
// not moved aside by App Translocation (an app opened straight from Downloads runs from a read-only copy).
function ownBundle() {
  const m = /^(.*?\.app)\/Contents\/MacOS\//.exec(process.execPath);
  if (!m) return null;
  const bundle = m[1];
  if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) return null;
  try { accessSync(dirname(bundle), constants.W_OK); accessSync(bundle, constants.W_OK); } catch { return null; }
  return bundle;
}

// macOS: the app replaces itself. The new build is downloaded by the app itself, so macOS does not
// mark it as coming from the internet, and it opens without the Gatekeeper prompt.
async function installMac() {
  const bundle = ownBundle();
  const zip = pick(info.files, '.zip');
  if (!bundle || !zip) return installMacByDmg();
  set({ status: 'downloading', progress: 0, error: null });
  const work = mkdtempSync(join(tmpdir(), 'agent-pool-update-'));
  const file = join(work, 'update.zip');
  await download(zip, file);
  const unpacked = join(work, 'app');
  await run('/usr/bin/ditto', ['-x', '-k', file, unpacked]);
  const name = readdirSync(unpacked).find(n => n.endsWith('.app'));
  if (!name) throw new Error('The update has no app inside.');
  const fresh = join(unpacked, name);
  await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', fresh]).catch(() => {});
  set({ status: 'ready', progress: 100 });
  // A small script finishes the job once this process has exited: swap the bundles, then reopen.
  const script = join(work, 'swap.sh');
  writeFileSync(script, `#!/bin/sh
pid="$1"; old="$2"; new="$3"; work="$4"
for i in $(seq 1 100); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
if mv "$old" "$work/previous.app" 2>/dev/null; then
  if mv "$new" "$old"; then rm -rf "$work/previous.app"; else mv "$work/previous.app" "$old"; fi
fi
open "$old"
rm -rf "$work"
`, { mode: 0o755 });
  spawn('/bin/sh', [script, String(process.pid), bundle, fresh, work], { detached: true, stdio: 'ignore' }).unref();
  await beforeInstall();
  app.exit(0);
}

// Fallback when the running copy cannot be replaced (opened from the .dmg or from Downloads):
// open the new .dmg and let the user drag it over.
async function installMacByDmg() {
  const file = pick(info.files, '.dmg');
  if (!file) throw new Error('This release has no .dmg for macOS.');
  const dest = join(app.getPath('downloads'), decodeURIComponent(file.url.split('/').pop()));
  set({ status: 'downloading', progress: 0, error: null });
  await download(file, dest);
  set({ status: 'ready', progress: 100 });
  const err = await shell.openPath(dest);
  if (err) throw new Error(`Downloaded to ${dest}, but it could not be opened: ${err}`);
  await dialog.showMessageBox({
    message: `Install Agent Pool ${info.version}`,
    detail: 'Agent Pool is not running from Applications, so it cannot update itself. In the window that opened, drag Agent Pool onto Applications and choose Replace, then open it from Applications. Later updates install by themselves.',
    buttons: ['Quit Agent Pool'],
  });
  await beforeInstall();
  app.quit();
}

module.exports = { init, check, install, state };
