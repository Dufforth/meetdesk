const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pk', {
  onSources: (cb) => ipcRenderer.on('picker-sources', (_e, d) => cb(d)),
  choose: (v) => ipcRenderer.send('picker-choose', v),
});
