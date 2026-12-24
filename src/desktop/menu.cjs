// The app's menu.

const { Menu } = require('electron');

function setMenu({ checkForUpdates, openLog, openData }) {
  const line = { type: 'separator' };
  const updates = { label: 'Check for Updates…', click: checkForUpdates };
  const mac = { role: 'appMenu', submenu: [
    { role: 'about' },
    updates,
    line, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
    line, { role: 'quit' },
  ] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    process.platform === 'darwin' ? mac : { label: 'File', submenu: [updates, line, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'reload' }, { role: 'toggleDevTools' },
      line, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Server Log', click: openLog }, { label: 'Data Folder', click: openData }] },
  ]));
}

module.exports = { setMenu };
