// The only part of the desktop app the page can reach: version info, updates and the theme.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('agentPoolDesktop', {
  info: () => ipcRenderer.invoke('ap:info'),
  checkForUpdates: () => ipcRenderer.invoke('ap:check'),
  installUpdate: () => ipcRenderer.invoke('ap:install'),
  setTheme: choice => ipcRenderer.invoke('ap:theme', choice),
  onUpdate: cb => { ipcRenderer.on('ap:update', (_e, s) => cb(s)); },
});
