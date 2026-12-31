const { contextBridge, ipcRenderer } = require('electron');

const api = {
  referSaveDrafts: (boardId, patches) => ipcRenderer.sendSync('ws-refer-save-drafts', boardId, patches),
  markEditing: ids => ipcRenderer.send('ws-editing', ids),
  snapshot: () => ipcRenderer.invoke('ws-snapshot'),
  readNote: id => ipcRenderer.invoke('ws-read-note', id),
  saveNote: (id, content, revision) => ipcRenderer.invoke('ws-save-note', id, content, revision),
  saveNoteSync: (id, content, revision) => ipcRenderer.sendSync('ws-save-note-sync', id, content, revision),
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
  referCreateBoard: payload => ipcRenderer.invoke('ws-refer-create-board', payload),
  referUpdateBoard: (boardId, patch) => ipcRenderer.invoke('ws-refer-update-board', boardId, patch),
  referDeleteBoard: boardId => ipcRenderer.invoke('ws-refer-delete-board', boardId),
  referReorderBoards: (boardIds, parentId) => ipcRenderer.invoke('ws-refer-reorder-boards', boardIds, parentId),
  referCreateCard: (boardId, spec) => ipcRenderer.invoke('ws-refer-create-card', boardId, spec),
  referUpdateCards: (boardId, patches) => ipcRenderer.invoke('ws-refer-update-cards', boardId, patches),
  referMoveToColumn: (boardId, payload) => ipcRenderer.invoke('ws-refer-move-to-column', boardId, payload),
  referDeleteCards: (boardId, cardIds) => ipcRenderer.invoke('ws-refer-delete-cards', boardId, cardIds),
  referDuplicateCards: (boardId, cardIds, offset) => ipcRenderer.invoke('ws-refer-duplicate-cards', boardId, cardIds, offset),
  referCreateLine: (boardId, payload) => ipcRenderer.invoke('ws-refer-create-line', boardId, payload),
  referUpdateLine: (boardId, lineId, patch) => ipcRenderer.invoke('ws-refer-update-line', boardId, lineId, patch),
  referDeleteLine: (boardId, lineId) => ipcRenderer.invoke('ws-refer-delete-line', boardId, lineId),
  referReplaceState: (boardId, state) => ipcRenderer.invoke('ws-refer-replace-state', boardId, state),
  fetchLinkPreview: url => ipcRenderer.invoke('ws-fetch-link-preview', url),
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

api.searchData = () => ipcRenderer.invoke('search-data');
api.searchOpen = target => ipcRenderer.invoke('search-open', target);
api.focusOtherEditor = id => ipcRenderer.invoke('focus-other-editor', id);
contextBridge.exposeInMainWorld('workspace', api);
