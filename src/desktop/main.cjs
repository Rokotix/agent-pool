// Agent Pool desktop shell.
//
// The window is the same web UI that `npm start` serves. The server runs as a child process on this
// app's own binary in Node mode (ELECTRON_RUN_AS_NODE), so the desktop build needs no separate Node.
// Its data lives in the app's user-data folder instead of the repo's data/ folder.

const { app, BrowserWindow, ipcMain, shell, dialog, Menu, screen, powerSaveBlocker } = require('electron');
const { fork } = require('node:child_process');
const { createServer } = require('node:net');
const { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const updates = require('./updates.cjs');

const ROOT = join(__dirname, '..', '..');
const SERVER = join(ROOT, 'src', 'server', 'server.mjs');
const RESERVED = new Set([3456, 3466, 3467]); // the standalone teamclaude and Agent Pool's proxies

// AP_USER_DATA points a test run at a throwaway folder.
if (process.env.AP_USER_DATA) app.setPath('userData', process.env.AP_USER_DATA);
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

// Keep awake: asked for by the server (src/server/awake.mjs). The display may still sleep.
let blocker = null;
function keepAwake(on) {
  if (on && blocker == null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; }
}

let win = null, server = null, serverUrl = null, quitting = false;
const userData = app.getPath('userData');
const logDir = join(userData, 'logs');
mkdirSync(logDir, { recursive: true });
const log = createWriteStream(join(logDir, 'server.log'), { flags: 'a' });

// Pages keep their preferences in localStorage, which is per port: reuse the last port when it is free.
const portFile = join(userData, 'ui-port');
function free(port) {
  return new Promise(res => {
    const s = createServer().once('error', () => res(null));
    s.listen(port, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  });
}
async function pickPort() {
  let last = 0;
  try { last = Number(readFileSync(portFile, 'utf8')) || 0; } catch {}
  for (const p of [last, 4757, 4758, 4759, 4760].filter(Boolean)) {
    if (!RESERVED.has(p) && await free(p)) return p;
  }
  for (;;) { const p = await free(0); if (!RESERVED.has(p)) return p; }
}

async function startServer() {
  const port = await pickPort();
  writeFileSync(portFile, String(port));
  log.write(`\n── ${new Date().toISOString()} starting server on ${port} (v${app.getVersion()})\n`);
  server = fork(SERVER, [], {
    cwd: userData,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', UI_PORT: String(port), AP_DATA_DIR: join(userData, 'data'), AP_DESKTOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  let tail = '';
  server.stderr.on('data', d => { tail = (tail + d).slice(-2000); });
  return new Promise((resolve, reject) => {
    server.on('message', m => {
      if (m?.type === 'ready') { serverUrl = m.url; resolve(m.url); }
      else if (m?.type === 'awake') keepAwake(!!m.on);
    });
    server.on('exit', code => {
      server = null;
      keepAwake(false);
      if (!serverUrl) return reject(new Error(tail.trim() || `The server exited with code ${code}.`));
      if (!quitting) {
        dialog.showErrorBox('Agent Pool stopped', `The background server exited (code ${code}).\n\n${tail.trim()}\n\nLog: ${join(logDir, 'server.log')}`);
        app.quit();
      }
    });
  });
}

// The server ends within 2.5 s of being asked (MAX_MS in shutdown.mjs), so it is gone before an update begins.
function stopServer() {
  return new Promise(res => {
    if (!server) return res();
    const s = server;
    const t = setTimeout(() => { try { s.kill(); } catch {} res(); }, 3000);
    s.once('exit', () => { clearTimeout(t); res(); });
    try { s.send({ type: 'shutdown' }); } catch { s.kill(); }
  });
}

function createWindow() {
  win = new BrowserWindow({
    // One fixed size; shorter only where the screen is, since it cannot be resized to fit.
    width: 480, height: Math.min(860, screen.getPrimaryDisplay().workAreaSize.height),
    resizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: '#14161a', title: 'Agent Pool', show: false,
    icon: existsSync(join(ROOT, 'build', 'icon.png')) ? join(ROOT, 'build', 'icon.png') : undefined,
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
    if (!own(url)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
  win.on('closed', () => { win = null; });
  win.loadURL(serverUrl);
}

function menu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu', submenu: [
      { role: 'about' },
      { label: 'Check for Updates…', click: () => updates.check(true) },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit' },
    ] }] : [{ label: 'File', submenu: [{ label: 'Check for Updates…', click: () => updates.check(true) }, { type: 'separator' }, { role: 'quit' }] }]),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Server Log', click: () => shell.openPath(join(logDir, 'server.log')) }, { label: 'Data Folder', click: () => shell.openPath(join(userData, 'data')) }] },
  ]));
}

// Only the UI page may use the bridge.
const fromUi = e => !!serverUrl && e.senderFrame?.url?.startsWith(serverUrl);
ipcMain.handle('ap:info', e => fromUi(e) ? { version: app.getVersion(), platform: process.platform, ...updates.state() } : null);
ipcMain.handle('ap:check', e => fromUi(e) ? updates.check(false) : null);
ipcMain.handle('ap:install', e => fromUi(e) ? updates.install() : null);

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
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
  menu();
  try {
    await startServer();
  } catch (e) {
    dialog.showErrorBox('Agent Pool could not start', `${e.message}\n\nLog: ${join(logDir, 'server.log')}`);
    return app.exit(1);
  }
  createWindow();
  updates.init({ send: (ch, data) => win?.webContents.send(ch, data), beforeInstall: () => { quitting = true; return stopServer(); } });
});
