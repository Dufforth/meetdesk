const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pk', {
  onSources: (cb) => ipcRenderer.on('picker-sources', (_e, d) => cb(d)),
  onThumbs: (cb) => ipcRenderer.on('picker-thumbs', (_e, d) => cb(d)),
  wantWindows: () => ipcRenderer.send('picker-want-windows'),
  choose: (v) => ipcRenderer.send('picker-choose', v),
});
