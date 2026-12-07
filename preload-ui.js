// Bridge for MeetDesk's own pages (tab bar, home, settings, floating widgets).
const { contextBridge, ipcRenderer } = require('electron');
const ok = (c) => typeof c === 'string' && c.startsWith('md:');
contextBridge.exposeInMainWorld('md', {
  send: (c, ...a) => { if (ok(c)) ipcRenderer.send(c, ...a); },
  invoke: (c, ...a) => (ok(c) ? ipcRenderer.invoke(c, ...a) : Promise.reject(new Error('blocked'))),
  on: (c, cb) => { if (ok(c)) ipcRenderer.on(c, (_e, ...a) => cb(...a)); },
});
