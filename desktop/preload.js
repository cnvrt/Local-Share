const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('LocalShareDesktop', {
  isDesktopApp: () => true,
  openFile: (filePath) => ipcRenderer.invoke('localshare:open-file', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('localshare:show-in-folder', filePath),
});
