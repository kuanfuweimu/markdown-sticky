const { contextBridge, ipcRenderer } = require('electron');

const api = {
  snapshot: () => ipcRenderer.invoke('ws-snapshot'),
  readNote: id => ipcRenderer.invoke('ws-read-note', id),
  saveNote: (id, content, revision) => ipcRenderer.invoke('ws-save-note', id, content, revision),
  saveImage: payload => ipcRenderer.invoke('ws-save-image', payload),
  pickImage: () => ipcRenderer.invoke('ws-pick-image'),
  popoutSticky: id => ipcRenderer.invoke('ws-popout-sticky', id),
  deleteNote: id => ipcRenderer.invoke('ws-delete-note', id),
  createBoard: payload => ipcRenderer.invoke('ws-create-board', payload),
  updateBoard: (boardId, patch) => ipcRenderer.invoke('ws-update-board', boardId, patch),
  deleteBoard: boardId => ipcRenderer.invoke('ws-delete-board', boardId),
  reorderBoards: boardIds => ipcRenderer.invoke('ws-reorder-boards', boardIds),
  reorderPages: (pageIds, parentId) => ipcRenderer.invoke('ws-reorder-pages', pageIds, parentId),
  addColumn: (boardId, payload) => ipcRenderer.invoke('ws-add-column', boardId, payload),
  renameColumn: (boardId, payload) => ipcRenderer.invoke('ws-rename-column', boardId, payload),
  deleteColumn: (boardId, payload) => ipcRenderer.invoke('ws-delete-column', boardId, payload),
  addProperty: (boardId, payload) => ipcRenderer.invoke('ws-add-property', boardId, payload),
  addPropertyOption: (boardId, payload) => ipcRenderer.invoke('ws-add-property-option', boardId, payload),
  deleteProperty: (boardId, propId) => ipcRenderer.invoke('ws-delete-property', boardId, propId),
  createCard: (boardId, payload) => ipcRenderer.invoke('ws-create-card', boardId, payload),
  attachToBoard: (noteId, boardId, columnId) => ipcRenderer.invoke('ws-attach-board', noteId, boardId, columnId),
  detachFromBoard: noteId => ipcRenderer.invoke('ws-detach-board', noteId),
  moveCard: (boardId, payload) => ipcRenderer.invoke('ws-move-card', boardId, payload),
  createPage: payload => ipcRenderer.invoke('ws-create-page', payload),
  attachToPages: (noteId, parentId) => ipcRenderer.invoke('ws-attach-pages', noteId, parentId),
  movePage: (noteId, parentId) => ipcRenderer.invoke('ws-move-page', noteId, parentId),
  removeFromPages: noteId => ipcRenderer.invoke('ws-remove-pages', noteId),
  updateProps: (noteId, patch) => ipcRenderer.invoke('ws-update-props', noteId, patch),
  setTheme: theme => ipcRenderer.invoke('ws-set-theme', theme),
  external: url => ipcRenderer.invoke('ws-external', url),
  onChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('workspace-changed', listener);
    return () => ipcRenderer.removeListener('workspace-changed', listener);
  },
  onOpenTarget: callback => {
    const listener = (_e, target) => callback(target);
    ipcRenderer.on('workspace-open-target', listener);
    return () => ipcRenderer.removeListener('workspace-open-target', listener);
  },
};

contextBridge.exposeInMainWorld('workspace', api);
