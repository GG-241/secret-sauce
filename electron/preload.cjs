const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('secretSauceDesktop', {
  exportBackup: () => ipcRenderer.invoke('journal:export-backup'),
  importBackup: () => ipcRenderer.invoke('journal:import-backup'),
  replaceFromBackup: () => ipcRenderer.invoke('journal:replace-from-backup'),
});
