const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('schedule', {
  searchData: () => ipcRenderer.invoke('search-data'),
  searchOpen: target => ipcRenderer.invoke('search-open', target),
  range: (start, end) => ipcRenderer.invoke('schedule', 'range', { start, end }),
  note: id => ipcRenderer.invoke('schedule', 'open-note', id),
  saveContent: (id, content) => ipcRenderer.invoke('schedule', 'save-content', { id, content }),
  onChange(fn) {
    const handle = () => fn();
    ipcRenderer.on('schedule-changed', handle);
    return () => ipcRenderer.removeListener('schedule-changed', handle);
  },
});
