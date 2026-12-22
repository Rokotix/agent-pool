// Updates from the release folder set at build time (AP_UPDATE_URL, see README "Releasing").
//
// Windows and Linux: electron-updater downloads the new build and installs it on restart.
// macOS: the build is not signed, and macOS only lets a signed app replace itself, so the new .dmg is
// downloaded, checked against the sha512 in latest-mac.yml and opened; the user drags the app over.

const { app, dialog, shell } = require('electron');
const { createHash } = require('node:crypto');
const { createWriteStream, existsSync, readFileSync, unlinkSync } = require('node:fs');
const { join } = require('node:path');

const CHECK_EVERY = 6 * 60 * 60 * 1000;
const MAC = process.platform === 'darwin';

let updater = null, feedUrl = null, send = () => {}, beforeInstall = async () => {};
let st = { status: 'idle', version: null, notes: null, progress: null, error: null };
let info = null, checking = null;

function set(patch) { st = { ...st, ...patch }; send('ap:update', state()); }
function state() { return { update: { ...st, enabled: !!updater, manual: MAC } }; }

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

function pickDmg(files) {
  const dmgs = (files || []).filter(f => /\.dmg$/i.test(f.url));
  const arch = process.arch;
  return dmgs.find(f => f.url.includes(arch)) || dmgs.find(f => arch === 'x64' && !/arm64/.test(f.url)) || dmgs[0];
}

async function installMac() {
  const file = pickDmg(info.files);
  if (!file) throw new Error('This release has no .dmg for macOS.');
  const url = new URL(file.url, feedUrl).toString();
  const dest = join(app.getPath('downloads'), decodeURIComponent(file.url.split('/').pop()));
  set({ status: 'downloading', progress: 0, error: null });
  const res = await fetch(url);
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
  set({ status: 'ready', progress: 100 });
  const err = await shell.openPath(dest);
  if (err) throw new Error(`Downloaded to ${dest}, but it could not be opened: ${err}`);
  await dialog.showMessageBox({
    message: `Install Agent Pool ${info.version}`,
    detail: 'In the window that opened, drag Agent Pool onto Applications and choose Replace. Agent Pool quits now; open it again from Applications when the copy is done.',
    buttons: ['Quit Agent Pool'],
  });
  await beforeInstall();
  app.quit();
}

module.exports = { init, check, install, state };
