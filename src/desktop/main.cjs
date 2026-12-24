// Agent Pool desktop shell.
//
// The window is the same web UI that `npm start` serves. The server runs as a child process on this
// app's own binary in Node mode (ELECTRON_RUN_AS_NODE), so the desktop build needs no separate Node.
// Its data lives in the app's user-data folder instead of the repo's data/ folder.

const { app, BrowserWindow, ipcMain, shell, dialog, screen, powerSaveBlocker } = require('electron');
const { fork } = require('node:child_process');
const { createWriteStream, existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { setMenu } = require('./menu.cjs');
const { pickPort } = require('./ui-port.cjs');
const updates = require('./updates.cjs');
const { background, followTheme } = require('./window-theme.cjs');

const ROOT = join(__dirname, '..', '..'), ICON = join(ROOT, 'build', 'icon.png');
const SERVER = join(ROOT, 'src', 'server', 'server.mjs');
// How long the server may take to end: 2.5 s, or on Windows 14 s while its proxy saves a sign-in (shutdown.mjs).
const STOP_MS = process.platform === 'win32' ? 15_000 : 3000;

// AP_USER_DATA points a test run at a throwaway folder.
if (process.env.AP_USER_DATA) app.setPath('userData', process.env.AP_USER_DATA);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// Keep awake: asked for by the server (src/server/awake.mjs). The display may still sleep.
let blocker = null;
function keepAwake(on) {
  if (on && blocker == null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && blocker != null) {
    powerSaveBlocker.stop(blocker);
    blocker = null;
  }
}

let win = null, server = null, serverUrl = null, quitting = false;
const userData = app.getPath('userData');
const dataDir = join(userData, 'data');
const logDir = join(userData, 'logs');
mkdirSync(logDir, { recursive: true });
const logFile = join(logDir, 'server.log');
const log = createWriteStream(logFile, { flags: 'a' });

async function startServer() {
  const port = await pickPort(join(userData, 'ui-port'));
  log.write(`\n── ${new Date().toISOString()} starting server on ${port} (v${app.getVersion()})\n`);
  server = fork(SERVER, [], {
    cwd: userData,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', UI_PORT: String(port), AP_DATA_DIR: dataDir, AP_DESKTOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  let tail = '';
  server.stderr.on('data', d => { tail = (tail + d).slice(-2000); });
  return new Promise((resolve, reject) => {
    server.on('message', m => {
      if (m?.type === 'ready') {
        serverUrl = m.url;
        resolve(m.url);
      } else if (m?.type === 'awake') keepAwake(!!m.on);
    });
    server.on('exit', code => {
      server = null;
      keepAwake(false);
      if (!serverUrl) return reject(new Error(tail.trim() || `The server exited with code ${code}.`));
      if (quitting) return;
      dialog.showErrorBox('Agent Pool stopped',
        `The background server exited (code ${code}).\n\n${tail.trim()}\n\nLog: ${logFile}`);
      app.quit();
    });
  });
}

async function startOrExit() {
  try {
    await startServer();
    return true;
  } catch (e) {
    dialog.showErrorBox('Agent Pool could not start', `${e.message}\n\nLog: ${logFile}`);
    app.exit(1);
    return false;
  }
}

// It is gone before an update begins.
function stopServer() {
  return new Promise(res => {
    if (!server) return res();
    const s = server;
    const t = setTimeout(() => {
      try { s.kill(); } catch { /* it cannot be stopped: the app still quits */ }
      res();
    }, STOP_MS);
    s.once('exit', () => {
      clearTimeout(t);
      res();
    });
    try { s.send({ type: 'shutdown' }); } catch { s.kill(); }
  });
}

function createWindow() {
  win = new BrowserWindow({
    // One fixed size; shorter only where the screen is, since it cannot be resized to fit.
    width: 480, height: Math.min(860, screen.getPrimaryDisplay().workAreaSize.height),
    resizable: false, maximizable: false, fullscreenable: false, icon: existsSync(ICON) ? ICON : undefined,
    backgroundColor: background(), title: 'Agent Pool', show: false,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  // Links to anything but the UI itself (sign-in pages, docs, the proxy dashboard) open in the browser.
  const own = url => serverUrl && url.startsWith(serverUrl);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (own(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  win.on('closed', () => { win = null; });
  win.loadURL(serverUrl);
}

// Only the UI page may use the bridge.
const fromUi = e => !!serverUrl && e.senderFrame?.url?.startsWith(serverUrl);
ipcMain.handle('ap:info', e => fromUi(e) ? { version: app.getVersion(), platform: process.platform, ...updates.state() } : null);
ipcMain.handle('ap:check', e => fromUi(e) ? updates.check(false) : null);
ipcMain.handle('ap:install', e => fromUi(e) ? updates.install() : null);
followTheme({ fromUi, getWindow: () => win });

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!win && serverUrl) createWindow(); });
app.on('before-quit', e => {
  if (quitting || !server) return;
  // Stop the server (and any proxy it started) before the app goes away.
  e.preventDefault();
  quitting = true;
  stopServer().then(() => app.exit(0));
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => app.quit());

app.whenReady().then(async () => {
  setMenu({
    checkForUpdates: () => updates.check(true),
    openLog: () => shell.openPath(logFile),
    openData: () => shell.openPath(dataDir),
  });
  if (!(await startOrExit())) return;
  createWindow();
  if (!app.isPackaged && existsSync(ICON)) app.dock?.setIcon(ICON);      // started from source, the Dock shows Electron's
  updates.init({
    send: (ch, data) => win?.webContents.send(ch, data),
    beforeInstall() {
      quitting = true;
      return stopServer();
    },
    // The installer did not start: the app goes on, and the page of the new server shows why.
    async notInstalled() {
      quitting = false;
      serverUrl = null;
      if (await startOrExit()) await win?.loadURL(serverUrl);
    },
  });
});
