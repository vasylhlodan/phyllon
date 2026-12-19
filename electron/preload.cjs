// Bridge between the page and the main process. Nothing else from Node is exposed to the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('phyllonNative', {
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  vaultMenu: () => ipcRenderer.send('vault-menu'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  reveal: (rel) => ipcRenderer.send('reveal', rel),
  openVault: () => ipcRenderer.send('open-vault'),
  exportPdf: (opts) => ipcRenderer.invoke('export-pdf', opts),
  showFile: (file) => ipcRenderer.send('show-file', file),
  location: {
    get: () => ipcRenderer.invoke('location:get'),
    choose: () => ipcRenderer.invoke('location:choose'),
    keepFirst: () => ipcRenderer.invoke('location:keep'),
    switchTo: (opts) => ipcRenderer.invoke('location:switch', opts),
    onProgress: (cb) => ipcRenderer.on('location-progress', (_e, p) => cb(p)),
  },
});
