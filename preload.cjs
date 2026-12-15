const { contextBridge, ipcRenderer } = require('electron');
const methods = ['load','meta','list','new','open','switch','minimize','close','folder','export','import','archive','delete','external'];
const api = Object.fromEntries(methods.map(name => [name, (...args) => ipcRenderer.invoke(name, ...args)]));
api.save = (content, revision) => ipcRenderer.sendSync('save', content, revision);
api.onChanged = callback => {
  const listener = () => callback();
  ipcRenderer.on('notes-changed', listener);
  return () => ipcRenderer.removeListener('notes-changed', listener);
};
api.saveImage = payload => ipcRenderer.invoke('save-image', payload);
api.showSchedule = () => ipcRenderer.invoke('schedule-open');
api.calendar = (id, action, payload) => ipcRenderer.invoke('calendar', id, action, payload);
api.onCalendar = callback => {
  const listener = () => callback();
  ipcRenderer.on('calendar-changed', listener);
  return () => ipcRenderer.removeListener('calendar-changed', listener);
};
api.cloudStatus = () => ipcRenderer.invoke('cloud-status');
api.cloudEnable = enabled => ipcRenderer.invoke('cloud-enable', enabled);
api.cloudSync = () => ipcRenderer.invoke('cloud-sync');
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
contextBridge.exposeInMainWorld('notes', api);
