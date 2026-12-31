const { contextBridge, ipcRenderer } = require('electron');
const methods = ['load','meta','list','new','open','switch','minimize','maximize','close','folder','archive','delete','external','folders','createFolder','changeFolder','windowState'];
const api = Object.fromEntries(methods.map(name => [name, (...args) => ipcRenderer.invoke(name === 'createFolder' ? 'create-folder' : name === 'windowState' ? 'window-state' : name, ...args)]));
api.save = (content, revision, id) => ipcRenderer.sendSync('save', content, revision, id);
api.onChanged = callback => {
  const listener = () => callback();
  ipcRenderer.on('notes-changed', listener);
  return () => ipcRenderer.removeListener('notes-changed', listener);
};
api.onWindowState = callback => {
  const listener = (_event, state) => callback(state);
  ipcRenderer.on('window-state', listener);
  return () => ipcRenderer.removeListener('window-state', listener);
};
api.saveImage = payload => ipcRenderer.invoke('save-image', payload);
api.showSchedule = () => ipcRenderer.invoke('schedule-open');
api.showWorkspace = target => ipcRenderer.invoke('workspace-open', target);
api.workspaceBoards = () => ipcRenderer.invoke('workspace-boards');
api.workspaceAttach = payload => ipcRenderer.invoke('workspace-attach', payload);
api.calendar = (id, action, payload) => ipcRenderer.invoke('calendar', id, action, payload);
api.onCalendar = callback => {
  const listener = () => callback();
  ipcRenderer.on('calendar-changed', listener);
  return () => ipcRenderer.removeListener('calendar-changed', listener);
};
api.cloudStatus = () => ipcRenderer.invoke('cloud-status');
api.cloudConfigure = payload => ipcRenderer.invoke('cloud-configure', payload);
api.cloudDisconnect = () => ipcRenderer.invoke('cloud-disconnect');
api.cloudOpen = () => ipcRenderer.invoke('cloud-open');
api.cloudPair = () => ipcRenderer.invoke('cloud-pair');
api.cloudDevices = () => ipcRenderer.invoke('cloud-devices');
api.cloudRevoke = id => ipcRenderer.invoke('cloud-revoke', id);
api.shareStatus = () => ipcRenderer.invoke('share-status');
api.shareConfigure = payload => ipcRenderer.invoke('share-configure', payload);
api.shareGet = id => ipcRenderer.invoke('share-get', id);
api.sharePublish = (id, options) => ipcRenderer.invoke('share-publish', id, options);
api.shareRevoke = id => ipcRenderer.invoke('share-revoke', id);
api.onCloud = callback => {
  const listener = (_event, state) => callback(state);
  ipcRenderer.on('cloud-state', listener);
  return () => ipcRenderer.removeListener('cloud-state', listener);
};
api.pickImage = () => ipcRenderer.invoke('pick-image');
api.updateStatus = () => ipcRenderer.invoke('update-status');
api.updateCheck = () => ipcRenderer.invoke('update-check');
api.updateDownload = () => ipcRenderer.invoke('update-download');
api.updateInstall = () => ipcRenderer.invoke('update-install');
api.updateDismiss = () => ipcRenderer.invoke('update-dismiss');
api.updateSetAuto = enabled => ipcRenderer.invoke('update-set-auto', enabled);
api.onUpdate = callback => {
  const listener = (_event, state) => callback(state);
  ipcRenderer.on('update-state', listener);
  return () => ipcRenderer.removeListener('update-state', listener);
};
api.searchData = () => ipcRenderer.invoke('search-data');
api.searchOpen = target => ipcRenderer.invoke('search-open', target);
api.focusOtherEditor = id => ipcRenderer.invoke('focus-other-editor', id);
contextBridge.exposeInMainWorld('notes', api);
