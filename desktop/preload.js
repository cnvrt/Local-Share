const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('LocalShareDesktop', {
  isDesktopApp: () => true,
  getPlatform: () => process.platform,
  getServerState: () => ipcRenderer.invoke('localshare:get-server-state'),
  switchServer: (opts) => ipcRenderer.invoke('localshare:switch-server', opts),
  openFile: (filePath) => ipcRenderer.invoke('localshare:open-file', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('localshare:show-in-folder', filePath),
});
