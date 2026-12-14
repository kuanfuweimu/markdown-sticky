const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('schedule', {
  range: (start, end) => ipcRenderer.invoke('schedule', 'range', {start, end}),
  google: id => ipcRenderer.invoke('schedule', 'open-google', id),
  note: id => ipcRenderer.invoke('schedule', 'open-note', id),
  onChange(fn) {
    const handle = () => fn();
    ipcRenderer.on('schedule-changed', handle);
    return () => ipcRenderer.removeListener('schedule-changed', handle);
  },
});
