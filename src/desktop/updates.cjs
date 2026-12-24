// Updates from the release folder set at build time (AP_UPDATE_URL, see docs/development.md "Releasing").
//
// Windows and Linux: electron-updater downloads the new build and installs it on restart.
// macOS: the app replaces itself (mac-update.cjs).

const { app, dialog } = require('electron');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { installMac, ownBundle } = require('./mac-update.cjs');

const CHECK_EVERY = 6 * 60 * 60 * 1000;
const MAC = process.platform === 'darwin';

let updater = null, feedUrl = null, send = () => {}, beforeInstall = async () => {}, notInstalled = async () => {};
let st = { status: 'idle', version: null, notes: null, progress: null, error: null };
let info = null, checking = null;

function set(patch) {
  st = { ...st, ...patch };
  send('ap:update', state());
}
// manual: the user has to finish the install (macOS copy not in a place it can replace itself).
function state() { return { update: { ...st, enabled: !!updater, manual: MAC && !ownBundle() } }; }

function readFeed() {
  const f = join(process.resourcesPath, 'app-update.yml');
  if (!existsSync(f)) return null;
  const m = /^url:\s*['"]?([^'"\n]+)/m.exec(readFileSync(f, 'utf8'));
  return m && /^https?:\/\//.test(m[1].trim()) ? m[1].trim().replace(/\/?$/, '/') : null;
}

function init(opts) {
  send = opts.send;
  beforeInstall = opts.beforeInstall;
  notInstalled = opts.notInstalled;
  feedUrl = app.isPackaged ? readFeed() : null;
  if (!feedUrl) return set({ status: 'unsupported' });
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

const say = (message, detail, more) => dialog.showMessageBox({ ...more, message, detail });
function sayResult() {
  if (st.status === 'available') {
    say(`Agent Pool ${st.version} is available.`, 'Use the Update button in the window header to install it.');
  } else if (st.status === 'none') say('Agent Pool is up to date.', `Version ${app.getVersion()}.`);
  else if (st.status === 'error') say('Could not check for updates.', st.error, { type: 'warning' });
}

// Look for a newer version. `interactive` (the menu item) reports the result in a dialog.
async function check(interactive) {
  if (!updater) {
    if (interactive) say('Updates are not set up for this build.', 'It was built without an update URL (AP_UPDATE_URL).');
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
  if (interactive) sayResult();
  return state();
}

// quitAndInstall() does not throw when the installer cannot be started. On Linux it tells its listeners at once, and the
// app goes on. On Windows it tells them later, when the app is quitting already: that cannot be shown here.
async function restartInto() {
  let failure = null;
  const note = e => { failure = e; };
  await beforeInstall();
  updater.once('error', note);
  updater.quitAndInstall(true, true);
  updater.off('error', note);
  if (!failure) return;
  await notInstalled();
  throw new Error(`${String(failure.message || failure).split('\n')[0]} If the proxy was running, start it again.`);
}

async function install() {
  if (!updater || !info || !['available', 'error'].includes(st.status)) return state();
  try {
    if (MAC) await installMac({ info, feedUrl, set, beforeInstall });
    else {
      set({ status: 'downloading', progress: 0, error: null });
      await updater.downloadUpdate();
      set({ status: 'ready', progress: 100 });
      await restartInto();
    }
  } catch (e) {
    set({ status: 'error', error: String(e?.message || e).split('\n')[0] });
  }
  return state();
}

module.exports = { init, check, install, state };
