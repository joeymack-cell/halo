// The only bridge between the UI windows and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('halo', {
  onOverlay: (fn) => ipcRenderer.on('overlay', (_e, m) => fn(m)),
  onEvent: (fn) => ipcRenderer.on('event', (_e, m) => fn(m)),
  send: (channel, payload) => {
    const allowed = ['user-text', 'stop', 'set-config', 'confirm-reply', 'tts-state', 'new-chat', 'hide', 'stt-status', 'heard', 'hearing', 'overlay-hit', 'card-closed', 'quit', 'copy-text', 'selftest-result', 'panel-ready'];
    if (allowed.includes(channel)) ipcRenderer.send(channel, payload);
  },
  getState: () => ipcRenderer.invoke('get-state'),
});
