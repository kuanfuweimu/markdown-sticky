const { app, BrowserWindow, Menu, ipcMain, dialog, shell, screen, systemPreferences, protocol, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { NoteStore } = require('./store.cjs');
const { AutoUpdater } = require('./updater.cjs');
const { DesktopCloud } = require('./cloud-desktop.cjs');
const { DesktopShare } = require('./share-desktop.cjs');
const { resolveWindowBounds } = require('./window-bounds.cjs');
protocol.registerSchemesAsPrivileged([
  { scheme: 'note-asset', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } },
]);
const root = path.join(app.isPackaged ? path.dirname(process.execPath) : __dirname, 'data');
fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
app.setPath('userData', path.join(root, 'runtime'));
app.setPath('sessionData', path.join(root, 'runtime'));
app.setPath('crashDumps', path.join(root, 'runtime', 'crashes'));
const APP_ID = 'studio.weimu.markdownsticky';
app.setAppUserModelId(APP_ID);
const { Calendar, vault } = require('./calendar.cjs');
const { CalendarError } = require('./google-calendar.cjs');
const { WorkspaceStore } = require('./workspace-store.cjs');
const { fetchReferLinkPreview } = require('./refer-preview.cjs');
let store, stopWatching, updater, cloud, share, calendar, workspace;
const windows = new Map();
let scheduleWindow, workspaceWindow;
function showWorkspace(from, target = null) {
  if (workspaceWindow && !workspaceWindow.isDestroyed()) {
    if (workspaceWindow.isMinimized()) workspaceWindow.restore();
    workspaceWindow.show(); workspaceWindow.focus();
    if (target) workspaceWindow.webContents.send('workspace-open-target', target);
    return;
  }
  const area = from && !from.isDestroyed()
    ? screen.getDisplayMatching(from.getBounds()).workArea
    : screen.getPrimaryDisplay().workArea;
  const dark = from && from.noteId ? (store.meta[from.noteId]?.tone ?? 100) > 55 : true;
  const width = Math.min(1280, area.width), height = Math.min(860, area.height);
  const win = workspaceWindow = new BrowserWindow({
    width, height, minWidth: 720, minHeight: 500, show: false, autoHideMenuBar: true,
    x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2),
    backgroundColor: process.platform === 'win32' ? '#00000000' : (dark ? '#141414' : '#f6f6f6'),
    ...(process.platform === 'win32' && {
      backgroundMaterial: 'acrylic',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#f2f2f2' : '#141414', height: 48 },
    }),
    title: 'Workspace / MulaNotes',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'workspace-preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show(); });
  win.once('closed', () => { if (workspaceWindow === win) workspaceWindow = null; });
  win.on('focus', () => {
    try { refreshNotes(); } catch {}
    cloud?.syncOnFocus();
  });
  const query = { theme: dark ? 'dark' : 'light' };
  if (target?.noteId) query.noteId = target.noteId;
  if (target?.boardId) query.boardId = target.boardId;
  if (target?.referId) query.referId = target.referId;
  if (target?.cardId) query.cardId = target.cardId;
  if (target?.page) query.page = '1';
  if (target?.fromSearch) query.fromSearch = '1';
  win.loadFile('workspace.html', { query });
}
function notifyWorkspaceChanged() {
  if (workspaceWindow && !workspaceWindow.isDestroyed()) {
    workspaceWindow.webContents.send('workspace-changed');
  }
}
function showSchedule(from) {
  if (scheduleWindow && !scheduleWindow.isDestroyed()) {
    if (scheduleWindow.isMinimized()) scheduleWindow.restore();
    scheduleWindow.show(); scheduleWindow.focus(); return;
  }
  const area = screen.getDisplayMatching(from.getBounds()).workArea;
  const dark = (store.meta[from.noteId]?.tone || 0) > 55;
  const width = Math.min(1220, area.width), height = Math.min(840, area.height);
  const win = scheduleWindow = new BrowserWindow({
    width, height, minWidth: 580, minHeight: 440, show: false, autoHideMenuBar: true,
    x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2),
    backgroundColor: process.platform === 'win32' ? '#00000000' : (dark ? '#1c1c1c' : '#ffffff'),
    ...(process.platform === 'win32' && {
      backgroundMaterial: 'acrylic',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#f2f1ee' : '#242423', height: 48 },
    }),
    title: 'Calendar / MulaNotes',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'schedule-preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show(); });
  win.once('closed', () => { if (scheduleWindow === win) scheduleWindow = null; });
  win.loadFile('schedule.html', { query: { theme: dark ? 'dark' : 'light' } });
}
function notifyNotesChanged(excludeWin = null) {
  for (const win of windows.values()) {
    if (!win.isDestroyed() && win !== excludeWin) win.webContents.send('notes-changed');
  }
  if (excludeWin !== workspaceWindow) notifyWorkspaceChanged();
}
function notifyUpdateState(state) {
  for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.send('update-state', state);
}
function refreshNotes() {
  const changed = store.sync();
  if (changed.length) {
    notifyNotesChanged();
    cloud?.scheduleSync();
    for (const id of changed) share?.scheduleAutoUpdate(id);
  }
}
const welcome = () => `# MulaNotes\n\nJust write. Headings and lists format themselves as you type.\n\n## Try lists and indenting\n\n1. Put the cursor at the end of this line and press Enter\n2. Press Tab on an item to nest it\n3. Press Shift+Tab to move it back out\n\n- [ ] Write down the most important thing for today\n- [ ] Open ⋯ and drag the tone slider to shade this note\n- [x] Everything saves automatically as .md\n\nPress Enter on an empty item to end a list.\n\n**Ctrl+N** new note / **Ctrl+S** save\n\nUse the buttons at the top right to keep a note on top or see all notes.`;
const toneHex = tone => { const v = Math.round((100 - Math.max(0, Math.min(100, Number(tone) || 0))) * 2.55).toString(16).padStart(2, '0'); return '#' + v + v + v; };
// Keeps a Start menu entry pointing at this copy of the app, with the AppUserModelID so pinned tiles and taskbar windows group together.
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const programsDir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const link = path.join(programsDir, 'MulaNotes.lnk');
  const legacyLink = path.join(programsDir, 'Markdown Sticky.lnk');
  const icon = path.join(process.resourcesPath, 'icon.ico');
  const wanted = { target: process.execPath, cwd: path.dirname(process.execPath), appUserModelId: APP_ID, description: 'MulaNotes — Markdown notes & mind maps', ...(fs.existsSync(icon) && { icon, iconIndex: 0 }) };
  try {
    if (fs.existsSync(legacyLink)) { try { fs.unlinkSync(legacyLink); } catch {} }
    if (fs.existsSync(link)) {
      const current = shell.readShortcutLink(link);
      if (current.target === wanted.target && current.appUserModelId === APP_ID && (current.icon || '') === (wanted.icon || '')) return;
      shell.writeShortcutLink(link, 'update', wanted);
    } else shell.writeShortcutLink(link, 'create', wanted);
  } catch {}
}
const animated = () => { try { return !systemPreferences.getAnimationSettings().prefersReducedMotion; } catch { return true; } };
function fade(win, to, ms) {
  return new Promise(resolve => {
    if (win.isDestroyed()) return resolve();
    const from = win.getOpacity(), start = Date.now();
    if (!animated()) { win.setOpacity(to); return resolve(); }
    const tick = () => {
      if (win.isDestroyed()) return resolve();
      const t = Math.min(1, (Date.now() - start) / ms);
      const eased = to > from ? 1 - (1 - t) ** 3 : t * t;
      win.setOpacity(from + (to - from) * eased);
      if (t < 1) setTimeout(tick, 8); else resolve();
    };
    tick();
  });
}
async function fadeClose(win) {
  if (win.fading) return;
  win.fading = true;
  await fade(win, 0, 140);
  if (win.isDestroyed()) return;
  win.allowClose = true; win.close();
  // beforeunload in the renderer can still cancel the close; bring the window back if it survives.
  setTimeout(() => { if (!win.isDestroyed()) { win.allowClose = false; win.fading = false; fade(win, 1, 160); } }, 400);
}
function bindWindowToNote(w, target) {
  w.noteId = target.id;
  windows.set(target.id, w);
  w.setAlwaysOnTop(!!target.pinned);
  if (process.platform !== 'win32') w.setBackgroundColor(toneHex(target.tone));
  return target;
}
const deleting = new Set();
async function recycleNote(id, owner) {
  if (deleting.has(id)) throw Error('Deletion already in progress.');
  if ((windows.has(id) && windows.get(id) !== owner) ||
      (owner !== workspaceWindow && workspaceWindow?.editingIds?.includes(id))) {
    throw Error('Close the other editor for this note first.');
  }
  const file = store.file(id);
  if (!fs.existsSync(file)) throw Error('Note is no longer available.');
  deleting.add(id);
  try {
    await shell.trashItem(file);
    if (fs.existsSync(file)) throw Error('Could not move the note to the Recycle Bin.');
    store.forgetRecycled(id);
    workspace?.onNoteDeleted(id);
  } finally { deleting.delete(id); }
}
const DEFAULT_COMPACT_SIZE = { width: 450, height: 590 };
function isWindowExpanded(win) {
  if (!win || win.isDestroyed()) return false;
  if (win.isMaximized()) return true;
  try {
    const b = win.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    return b.width >= wa.width * 0.82 && b.height >= wa.height * 0.82;
  } catch {
    return false;
  }
}
function sendWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('window-state', { expanded: isWindowExpanded(win) }); } catch {}
}
function openNote(id, fromWin = null) {
  if (windows.has(id)) { const w = windows.get(id); if (w.isMinimized()) w.restore(); w.show(); w.focus(); return; }
  const note = store.read(id);
  const existingBounds = [...windows.values()].filter(w => !w.isDestroyed()).map(w => w.getBounds());
  const fromBounds = fromWin && !fromWin.isDestroyed() ? fromWin.getBounds() : null;
  const bounds = resolveWindowBounds({ savedBounds: note.bounds, fromBounds, existingBounds, displays: screen.getAllDisplays() });
  const win = new BrowserWindow({ ...bounds, minWidth: 340, minHeight: 300, frame: false, show: false,
    backgroundColor: process.platform === 'win32' ? '#00000000' : toneHex(note.tone),
    ...(process.platform === 'win32' && { backgroundMaterial: 'acrylic' }),
    title: 'MulaNotes', autoHideMenuBar: true, alwaysOnTop: !!note.pinned,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false } });
  windows.set(id, win); win.noteId = id;
  win.loadFile('index.html');
  win.once('ready-to-show', () => { win.setOpacity(0); win.show(); fade(win, 1, 180); sendWindowState(win); });
  win.on('maximize', () => sendWindowState(win));
  win.on('unmaximize', () => sendWindowState(win));
  win.on('resize', () => {
    if (!isWindowExpanded(win)) win.compactBounds = win.getBounds();
    sendWindowState(win);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  // The app handles its own zoom (mind map only). Chromium's page zoom would magnify the whole window and push the
  // title-bar buttons off screen, so it stays at 100%: the default menu (whose View > Zoom owns Ctrl+= / Ctrl+-) is
  // removed at startup, and wheel or pinch page zoom is undone.
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  win.webContents.on('zoom-changed', () => win.webContents.setZoomLevel(0));
  win.webContents.on('did-finish-load', () => win.webContents.setZoomLevel(0));
  win.on('close', event => {
    if (!win.allowClose) { event.preventDefault(); fadeClose(win); return; }
    try { store.update(win.noteId, { bounds: win.getBounds() }); } catch {}
  });
  win.on('closed', () => windows.delete(win.noteId));
  win.on('focus', () => {
    try { refreshNotes(); } catch (error) { console.error('Note refresh failed:', error.message); }
    cloud?.syncOnFocus();
    if (share?.isShared(win.noteId)) share.scheduleAutoUpdate(win.noteId, 800);
  });
}
const { libraryRows, searchRows, nextSticky, nextInSection } = require('./library.cjs');
function library() {
  return libraryRows(store.list({ sync: false }), workspace?.data);
}
function launch() {
  store.sync();
  const notes = library().filter(n => !n.archived);
  if (notes.length) openNote((nextSticky(notes) || notes[0]).id);
  else openNote(store.create('rich', welcome()).id);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', launch);
  app.whenReady().then(() => {
    // The menu bar is never shown. A minimal Edit-only menu keeps clipboard and undo shortcuts but drops the default
    // View > Zoom entries (Ctrl+= / Ctrl+-), which magnified the whole window, and Window > Minimize (Ctrl+M).
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]));
    store = new NoteStore(root);
    protocol.handle('note-asset', request => {
      try {
        const url = new URL(request.url);
        if (url.hostname !== 'notes') return new Response('Forbidden', { status: 403 });
        const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const asset = store.resolveAsset(rel);
        if (!asset) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(asset.filePath), {
          status: 200,
          headers: { 'Content-Type': asset.mime, 'Cache-Control': 'private, max-age=3600' },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    updater = new AutoUpdater({
      currentVersion: app.getVersion(),
      runtimeDir: path.join(root, 'runtime'),
      installDir: app.isPackaged ? path.dirname(process.execPath) : __dirname,
      isPackaged: app.isPackaged,
      onStateChange: notifyUpdateState,
    });
    const sender = e => { const w = BrowserWindow.fromWebContents(e.sender); if (!w || !w.noteId) throw new Error('Invalid window'); return w; };
    calendar = new Calendar({
      storage: vault(root, safeStorage),
      exists: id => store.present.has(id) && !store.meta[id]?.cloudDeleted,
      active: id => store.present.has(id) && !store.meta[id]?.archived && !store.meta[id]?.cloudDeleted,
      onSyncDirty: () => cloud?.scheduleSync(),
      changed: () => {
        for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.send('calendar-changed');
        if (scheduleWindow && !scheduleWindow.isDestroyed()) {
          scheduleWindow.events = null;
          scheduleWindow.rangeVersion = (scheduleWindow.rangeVersion || 0) + 1;
          scheduleWindow.webContents.send('schedule-changed');
        }
      },
    });
    workspace = new WorkspaceStore(store, {
      onChange: () => {
        notifyNotesChanged();
        cloud?.scheduleSync();
      },
    });
    ipcMain.handle('calendar', async (e, id, action, payload = {}) => {
      const w = sender(e);
      if (id !== w.noteId) return { error: 'Note changed. Reopen the calendar.' };
      try {
        if (action === 'import' || action === 'connect') {
          let json;
          if (action === 'import') {
            const choice = await dialog.showOpenDialog(w, {
              title: 'Google Calendar / Desktop app OAuth JSON', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'],
            });
            if (choice.canceled) return { cancelled: true };
            const file = choice.filePaths[0];
            if (fs.statSync(file).size > 65536) throw new CalendarError('Choose a Desktop app JSON file.');
            json = fs.readFileSync(file, 'utf8');
            if (!json) throw new CalendarError('Empty JSON file.');
          }
          await calendar.signIn(json, url => shell.openExternal(url));
        } else if (action === 'disconnect') await calendar.disconnect();
        else if (action === 'find') return { events: await calendar.find(payload.start, payload.end) };
        else if (action !== 'status') await calendar.change(id, action, payload);
        return { state: calendar.status(id) };
      } catch (error) {
        return { error: error instanceof CalendarError ? error.message : 'Calendar unavailable. Check your setup and try again.' };
      }
    });
    ipcMain.handle('schedule-open', e => showSchedule(sender(e)));
    ipcMain.handle('schedule', async (e, action, arg) => {
      const win = scheduleWindow;
      if (!win || win.isDestroyed() || win.webContents !== e.sender) throw Error('Invalid calendar window');
      try {
        if (action === 'range') {
          const seq = win.rangeVersion = (win.rangeVersion || 0) + 1;
          const events = await calendar.overview(arg.start, arg.end);
          if (win.isDestroyed() || seq !== win.rangeVersion) return { stale: true };
          win.events = new Map(events.map(event => [event.id, event]));
          return { events: events.map(({ etag, ...item }) => item) };
        }
        if (action === 'save-content') {
          const event = win.events?.get(arg?.id);
          if (!event) return { error: 'Refresh the calendar and try again.' };
          if (!event.editable) return { error: 'This event is read-only in Google Calendar.' };
          const saved = await calendar.updateEventContent(event.id, String(arg?.content ?? ''), event.etag);
          event.description = saved.description;
          event.etag = saved.etag;
          return { ok: true, description: saved.description };
        }
        const event = win.events?.get(arg);
        if (!event) return { error: 'Refresh the calendar and try again.' };
        if (action === 'open-note' && event.linked) {
          refreshNotes();
          const id = calendar.noteFor(event.id);
          if (id) { openNote(id); return { ok: true }; }
        }
        return { error: 'This link is no longer available.' };
      } catch (error) {
        return { error: error instanceof CalendarError ? error.message : 'Calendar unavailable. Try again.' };
      }
    });
    calendar.start();
    cloud = new DesktopCloud({
      store,
      safeStorage,
      workspace,
      calendar,
      isEditing: id => windows.has(id) || !!(workspaceWindow && !workspaceWindow.isDestroyed() && workspaceWindow.editingIds?.includes(id)),
      onChange: () => notifyNotesChanged(),
      onStatus: state => {
        for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.send('cloud-state', state);
      },
    });
    const wsSender = e => {
      if (!workspaceWindow || workspaceWindow.isDestroyed() || workspaceWindow.webContents !== e.sender) {
        throw new Error('Invalid workspace window');
      }
      return workspaceWindow;
    };
    const findBoardByName = name => {
      const clean = typeof name === 'string' ? name.trim().toLowerCase() : '';
      if (!clean || !workspace) return null;
      return workspace.activeBoards().find(b => b.name.trim().toLowerCase() === clean) || null;
    };
    const ensureBoardForFolder = name => {
      const clean = typeof name === 'string' ? name.trim().slice(0, 60) : '';
      if (!clean) return null;
      const existingBoard = findBoardByName(clean);
      if (existingBoard) {
        store.createFolder(existingBoard.name);
        return existingBoard;
      }
      const existingFolder = store.listFolders().find(f => f.toLowerCase() === clean.toLowerCase());
      const canonical = existingFolder || clean;
      store.createFolder(canonical);
      if (!workspace) return null;
      return workspace.createBoard({ name: canonical });
    };
    const resolveNoteBoard = (noteId, fallbackFolder = '') => {
      const it = workspace?.data?.items?.[noteId];
      if (it && !it.deleted && it.boardId) {
        const board = workspace.data.boards?.[it.boardId];
        if (board && !board.deleted) {
          return { folder: board.name, boardId: board.id, boardName: board.name };
        }
      }
      const cleanFallback = typeof fallbackFolder === 'string' ? fallbackFolder.trim() : '';
      const matched = cleanFallback ? findBoardByName(cleanFallback) : null;
      return {
        folder: matched ? matched.name : cleanFallback,
        boardId: matched ? matched.id : null,
        boardName: matched ? matched.name : '',
      };
    };
    const pickNextStickyNote = () => nextSticky(library(), windows);
    const enrichNote = data => {
      if (!data || !data.id) return data;
      const resolved = resolveNoteBoard(data.id, data.folder || '');
      return { ...data, ...resolved };
    };
    const listUnifiedFolders = () => {
      const out = [];
      const seenLower = new Set();
      const addUnique = raw => {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (!trimmed) return;
        const key = trimmed.toLowerCase();
        if (seenLower.has(key)) return;
        seenLower.add(key);
        out.push(trimmed);
      };
      if (workspace) {
        for (const b of workspace.activeBoards()) addUnique(b?.name);
      }
      for (const f of store.listFolders()) addUnique(f);
      return out;
    };
    const syncFolderToBoard = (noteId, folderName) => {
      if (!workspace) return store.update(noteId, { folder: folderName });
      const clean = typeof folderName === 'string' ? folderName.trim().slice(0, 60) : '';
      if (clean) {
        const board = ensureBoardForFolder(clean);
        if (board) {
          workspace.attachNoteToBoard(noteId, board.id);
          return store.update(noteId, { folder: board.name });
        }
        return store.update(noteId, { folder: clean });
      }
      const it = workspace.data?.items?.[noteId];
      if (it && !it.deleted && it.boardId) workspace.detachFromBoard(noteId);
      return store.update(noteId, { folder: '' });
    };
    ipcMain.handle('focus-other-editor', (e, id) => {
      const source = workspaceWindow?.webContents === e.sender ? wsSender(e) : sender(e);
      const sticky = windows.get(id);
      const target = sticky && sticky !== source ? sticky : workspaceWindow?.editingIds?.includes(id) && workspaceWindow;
      if (!target || target === source || target.isDestroyed()) return false;
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return true;
    });
    function searchSender(e) {
      if (workspaceWindow?.webContents === e.sender) return wsSender(e);
      if (scheduleWindow?.webContents === e.sender) return scheduleWindow;
      return sender(e);
    }
    ipcMain.handle('search-data', e => {
      searchSender(e);
      refreshNotes();
      const {boards,referBoards} = workspace.snapshot({sync:false});
      const notes = searchRows(store.list({ sync:false }), workspace.data);
      return { notes, boards, referBoards, items:workspace.data.items };
    });
    ipcMain.handle('search-open', (e, target) => {
      const from = searchSender(e);
      refreshNotes();
      if (target?.noteId) {
        const id = target.noteId;
        if (!store.present.has(id) || store.meta[id]?.cloudDeleted || store.meta[id]?.archived) {
          throw Error('This item is no longer available. Search again.');
        }
        if (target.loose) { openNote(id, from); return; }
      }
      showWorkspace(from, { noteId:target.noteId, boardId:target.boardId, referId:target.referId,
        cardId:target.cardId, page:!!target.page, fromSearch:true });
    });
    ipcMain.handle('workspace-open', (e, target) => showWorkspace(sender(e), target || null));
    ipcMain.handle('workspace-boards', e => {
      const w = sender(e);
      const s = workspace.snapshot();
      return { boards: s.boards, currentItem: s.items[w.noteId] || null };
    });
    ipcMain.handle('workspace-attach', (e, payload = {}) => {
      const w = sender(e);
      if (payload.mode === 'page') {
        workspace.attachNoteToPages(w.noteId, payload.parentId || null);
      } else if (payload.mode === 'board' && payload.boardId) {
        workspace.attachNoteToBoard(w.noteId, payload.boardId, payload.columnId);
        const board = workspace.data.boards?.[payload.boardId];
        if (board && !board.deleted) store.update(w.noteId, { folder: board.name });
        notifyNotesChanged();
        cloud?.scheduleSync();
      } else {
        throw new Error('Choose a Board or Pages destination');
      }
      if (payload.open) showWorkspace(w, { noteId: w.noteId });
      return { ok: true };
    });
    ipcMain.on('ws-editing', (e, ids) => { wsSender(e).editingIds = ids; });
    ipcMain.on('ws-refer-save-drafts', (e, id, patches) => {
      try {
        wsSender(e);
        const board = workspace.requireReferBoard(id);
        if (Object.keys(patches).some(k => !board.cards[k])) throw Error('Card is no longer available.');
        workspace.updateReferCards(id, patches);
        e.returnValue = { ok: true };
      } catch (error) { e.returnValue = { ok: false, error: error.message }; }
    });
    ipcMain.handle('ws-snapshot', e => { wsSender(e); refreshNotes(); return workspace.snapshot({ sync: false }); });
    ipcMain.handle('ws-read-note', (e, id) => { wsSender(e); refreshNotes(); return store.read(id); });
    const preserveWorkspaceConflictLink = (oldId, newId) => {
      if (!workspace || !oldId || !newId || oldId === newId) return;
      const oldItem = workspace.data?.items?.[oldId];
      if (!oldItem || oldItem.deleted) return;
      try {
        if (oldItem.boardId) {
          const board = workspace.data.boards?.[oldItem.boardId];
          const colId = board && !board.deleted ? oldItem.props?.[board.groupBy] : undefined;
          workspace.attachNoteToBoard(newId, oldItem.boardId, colId);
        }
        if (oldItem.isPage) {
          workspace.attachNoteToPages(newId, oldItem.parentId || null);
        }
      } catch {}
    };
    ipcMain.handle('ws-save-note', (e, id, content, revision) => {
      const wsWin = wsSender(e);
      try {
        if (deleting.has(id)) throw Error('Deletion in progress. Keep the editor open.');
        const saved = store.save(id, content, revision);
        if (saved.id !== id) preserveWorkspaceConflictLink(id, saved.id);
        notifyNotesChanged(saved.id === id ? wsWin : null);
        cloud?.scheduleSync();
        share?.scheduleAutoUpdate(saved.id);
        return { ok: true, id: saved.id, revision: saved.revision, conflict: saved.id !== id };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });
    ipcMain.on('ws-save-note-sync', (e, id, content, revision) => {
      try {
        const wsWin = wsSender(e);
        if (deleting.has(id)) throw Error('Deletion in progress. Keep the editor open.');
        const saved = store.save(id, content, revision);
        if (saved.id !== id) preserveWorkspaceConflictLink(id, saved.id);
        notifyNotesChanged(saved.id === id ? wsWin : null);
        cloud?.scheduleSync();
        share?.scheduleAutoUpdate(saved.id);
        e.returnValue = { ok: true, id: saved.id, revision: saved.revision, conflict: saved.id !== id };
      } catch (error) {
        e.returnValue = { ok: false, error: error.message };
      }
    });
    ipcMain.handle('ws-save-image', (e, payload) => {
      wsSender(e);
      const saved = store.saveImage(payload?.bytes, { mime: payload?.mime, name: payload?.name });
      return { src: saved.src };
    });
    ipcMain.handle('ws-pick-image', async e => {
      const w = wsSender(e);
      const result = await dialog.showOpenDialog(w, {
        title: 'Insert Image',
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled || !result.filePaths.length) return [];
      return result.filePaths.map(file => {
        if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error('Choose an image smaller than 20 MB');
        const saved = store.saveImage(fs.readFileSync(file), { name: path.basename(file) });
        return { src: saved.src, alt: '' };
      });
    });
    ipcMain.handle('ws-popout-sticky', (e, id) => { wsSender(e); refreshNotes(); openNote(id); return { ok: true }; });
    ipcMain.handle('ws-delete-note', async (e, id) => {
      wsSender(e);
      refreshNotes();
      await recycleNote(id, workspaceWindow);
      notifyNotesChanged();
      cloud?.scheduleSync();
      return { ok: true };
    });
    ipcMain.handle('ws-create-board', (e, payload) => { wsSender(e); const b = workspace.createBoard(payload); if (b?.name) store.createFolder(b.name); notifyNotesChanged(); return b; });
    ipcMain.handle('ws-update-board', (e, boardId, patch) => {
      wsSender(e);
      if (typeof patch?.name !== 'string') return workspace.updateBoard(boardId, patch);
      const result = workspace.changeFolder(workspace.requireBoard(boardId).name, patch.name, boardId);
      notifyNotesChanged();
      cloud?.scheduleSync();
      return result;
    });
    ipcMain.handle('ws-delete-board', (e, id) => {
      wsSender(e);
      workspace.changeFolder(workspace.requireBoard(id).name, null, id);
      notifyNotesChanged();
      cloud?.scheduleSync();
      return true;
    });
    ipcMain.handle('changeFolder', (e, name, next) => {
      sender(e);
      workspace.changeFolder(name, next);
      notifyNotesChanged();
      cloud?.scheduleSync();
      return listUnifiedFolders();
    });
    ipcMain.handle('ws-reorder-boards', (e, boardIds) => { wsSender(e); return workspace.reorderBoards(boardIds); });
    ipcMain.handle('ws-reorder-pages', (e, pageIds, parentId) => { wsSender(e); return workspace.reorderPages(pageIds, parentId); });
    ipcMain.handle('ws-add-column', (e, boardId, payload) => { wsSender(e); return workspace.addColumn(boardId, payload); });
    ipcMain.handle('ws-rename-column', (e, boardId, payload) => { wsSender(e); return workspace.renameColumn(boardId, payload); });
    ipcMain.handle('ws-delete-column', (e, boardId, payload) => { wsSender(e); return workspace.deleteColumn(boardId, payload); });
    ipcMain.handle('ws-add-property', (e, boardId, payload) => { wsSender(e); return workspace.addProperty(boardId, payload); });
    ipcMain.handle('ws-add-property-option', (e, boardId, payload) => { wsSender(e); return workspace.addPropertyOption(boardId, payload); });
    ipcMain.handle('ws-delete-property', (e, boardId, propId) => { wsSender(e); return workspace.deleteProperty(boardId, propId); });
    ipcMain.handle('ws-create-card', (e, boardId, payload) => {
      wsSender(e);
      const res = workspace.createCard(boardId, payload);
      const board = workspace.data?.boards?.[boardId];
      if (board && !board.deleted && res?.note?.id) store.update(res.note.id, { folder: board.name });
      notifyNotesChanged();
      cloud?.scheduleSync();
      return res;
    });
    ipcMain.handle('ws-attach-board', (e, noteId, boardId, colId) => {
      wsSender(e);
      const res = workspace.attachNoteToBoard(noteId, boardId, colId);
      const board = workspace.data?.boards?.[boardId];
      if (board && !board.deleted) store.update(noteId, { folder: board.name });
      notifyNotesChanged();
      cloud?.scheduleSync();
      return res;
    });
    ipcMain.handle('ws-detach-board', (e, noteId) => {
      wsSender(e);
      const res = workspace.detachFromBoard(noteId);
      if (store.meta[noteId]) store.update(noteId, { folder: '' });
      notifyNotesChanged();
      cloud?.scheduleSync();
      return res;
    });
    ipcMain.handle('ws-move-card', (e, boardId, payload) => { wsSender(e); return workspace.moveCard(boardId, payload); });
    ipcMain.handle('ws-create-page', (e, payload) => { wsSender(e); const res = workspace.createPage(payload); notifyNotesChanged(); return res; });
    ipcMain.handle('ws-attach-pages', (e, noteId, parentId) => { wsSender(e); return workspace.attachNoteToPages(noteId, parentId); });
    ipcMain.handle('ws-move-page', (e, noteId, parentId) => { wsSender(e); return workspace.movePage(noteId, parentId); });
    ipcMain.handle('ws-remove-pages', (e, noteId) => { wsSender(e); return workspace.removeFromPages(noteId); });
    ipcMain.handle('ws-update-props', (e, noteId, patch) => { wsSender(e); return workspace.updateItemProps(noteId, patch); });
    ipcMain.handle('ws-refer-create-board', (e, payload) => { wsSender(e); return workspace.createReferBoard(payload); });
    ipcMain.handle('ws-refer-update-board', (e, boardId, patch) => { wsSender(e); return workspace.updateReferBoard(boardId, patch); });
    ipcMain.handle('ws-refer-delete-board', (e, boardId) => { wsSender(e); return workspace.deleteReferBoard(boardId); });
    ipcMain.handle('ws-refer-reorder-boards', (e, boardIds, parentId) => { wsSender(e); return workspace.reorderReferBoards(boardIds, parentId); });
    ipcMain.handle('ws-refer-create-card', (e, boardId, spec) => { wsSender(e); return workspace.createReferCard(boardId, spec); });
    ipcMain.handle('ws-refer-update-cards', (e, boardId, patches) => { wsSender(e); return workspace.updateReferCards(boardId, patches); });
    ipcMain.handle('ws-refer-move-to-column', (e, boardId, payload) => { wsSender(e); return workspace.moveReferCardToColumn(boardId, payload); });
    ipcMain.handle('ws-refer-delete-cards', (e, boardId, cardIds) => { wsSender(e); return workspace.deleteReferCards(boardId, cardIds); });
    ipcMain.handle('ws-refer-duplicate-cards', (e, boardId, cardIds, offset) => { wsSender(e); return workspace.duplicateReferCards(boardId, cardIds, offset); });
    ipcMain.handle('ws-refer-create-line', (e, boardId, payload) => { wsSender(e); return workspace.createReferLine(boardId, payload); });
    ipcMain.handle('ws-refer-update-line', (e, boardId, lineId, patch) => { wsSender(e); return workspace.updateReferLine(boardId, lineId, patch); });
    ipcMain.handle('ws-refer-delete-line', (e, boardId, lineId) => { wsSender(e); return workspace.deleteReferLine(boardId, lineId); });
    ipcMain.handle('ws-refer-replace-state', (e, boardId, state) => { wsSender(e); return workspace.replaceReferBoardState(boardId, state); });
    ipcMain.handle('ws-fetch-link-preview', async (e, url) => {
      wsSender(e);
      try {
        const preview = await fetchReferLinkPreview(url, {
          saveImage: (bytes, opts) => store.saveImage(bytes, opts),
        });
        return { ok: true, preview };
      } catch (err) {
        return { ok: false, error: err?.message || 'Link preview unavailable' };
      }
    });
    ipcMain.handle('ws-set-theme', (e, theme) => {
      const w = wsSender(e);
      if (process.platform === 'win32' && typeof w.setTitleBarOverlay === 'function') {
        const isDark = theme !== 'light';
        try {
          w.setTitleBarOverlay({ color: '#00000000', symbolColor: isDark ? '#f2f2f2' : '#141414', height: 48 });
        } catch {}
      }
      return { ok: true };
    });
    ipcMain.handle('ws-external', (e, url) => { wsSender(e); if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url); });
    share = new DesktopShare({ store, safeStorage, onUpdate: (_id, result) => {
      if (result.pulledFromWeb) { notifyNotesChanged(); cloud?.scheduleSync(); }
    } });
    share.resume();
    ipcMain.handle('share-status', e => { sender(e); return share.status(); });
    ipcMain.handle('share-configure', (e, payload) => { sender(e); return share.configure(payload || {}); });
    ipcMain.handle('share-get', (e, id) => { const w = sender(e); return share.get(id || w.noteId); });
    ipcMain.handle('share-publish', (e, id, options) => { const w = sender(e); return share.publish(id || w.noteId, options || {}); });
    ipcMain.handle('share-revoke', (e, id) => { const w = sender(e); return share.revoke(id || w.noteId); });
    ipcMain.handle('cloud-status', e => { sender(e); return cloud.status(); });
    ipcMain.handle('cloud-configure', (e, payload) => { sender(e); return cloud.configure(payload || {}); });
    ipcMain.handle('cloud-disconnect', e => { sender(e); return cloud.disconnect(); });
    ipcMain.handle('cloud-pair', e => { sender(e); return cloud.pair(); });
    ipcMain.handle('cloud-devices', e => { sender(e); return cloud.devices(); });
    ipcMain.handle('cloud-revoke', (e, id) => { sender(e); return cloud.revoke(id); });
    ipcMain.handle('cloud-open', e => { sender(e); const url = cloud.status().url; if (url && /^https:\/\//.test(url)) return shell.openExternal(url); });
    ipcMain.handle('load', e => {
      const w = sender(e); refreshNotes();
      if (store.meta[w.noteId]?.cloudDeleted) {
        windows.delete(w.noteId);
        const candidate = pickNextStickyNote();
        return enrichNote(bindWindowToNote(w, candidate ? store.read(candidate.id) : store.create('rich')));
      }
      return enrichNote(store.read(w.noteId));
    });
    ipcMain.on('save', (e, content, revision, expectedId) => {
      try {
        const w = sender(e), previousId = w.noteId;
        if (expectedId && expectedId !== previousId) throw Error('Note changed in this window. Refresh before saving.');
        if (deleting.has(previousId)) throw Error('Deletion in progress. Keep the editor open.');
        const saved = store.save(previousId, content, revision);
        if (saved.id !== previousId) { windows.delete(previousId); w.noteId = saved.id; windows.set(saved.id, w); }
        e.returnValue = { ok: true, id: saved.id, revision: saved.revision, conflict: saved.id !== previousId };
        notifyNotesChanged(saved.id === previousId ? w : null);
        cloud?.scheduleSync();
        share?.scheduleAutoUpdate(saved.id);
      }
      catch (error) { e.returnValue = { ok: false, error: error.message }; }
    });
    ipcMain.handle('meta', (e, patch, targetId) => {
      const w = sender(e);
      const id = targetId || w.noteId;
      const meta = patch && 'folder' in patch
        ? syncFolderToBoard(id, patch.folder)
        : store.update(id, patch);
      if (patch && 'folder' in patch && Object.keys(patch).length > 1) {
        const rest = { ...patch }; delete rest.folder;
        store.update(id, rest);
      }
      if (id === w.noteId) w.setAlwaysOnTop(!!meta.pinned);
      notifyNotesChanged();
      if (patch && ('tone' in patch || 'archived' in patch || 'folder' in patch)) cloud?.scheduleSync();
      if (patch && 'tone' in patch) share?.scheduleAutoUpdate(id);
      return enrichNote({ ...meta, id });
    });
    ipcMain.handle('list', e => {
      sender(e);
      refreshNotes();
      return library().map(n => ({ ...n, ...resolveNoteBoard(n.id, n.folder) }));
    });
    ipcMain.handle('new', (e, opts) => {
      const w = sender(e);
      const folder = typeof opts?.folder === 'string' ? opts.folder.trim() : '';
      const created = store.create('rich', '', folder ? { folder } : {});
      if (folder) syncFolderToBoard(created.id, folder);
      else if (opts?.kind === 'notes') workspace.attachNoteToPages(created.id, opts.parentId || null);
      if (opts?.sameWindow) {
        try { store.update(w.noteId, { bounds: w.getBounds() }); } catch {}
        windows.delete(w.noteId);
        w.noteId = created.id;
        windows.set(created.id, w);
        const data = enrichNote(store.read(created.id));
        w.setAlwaysOnTop(!!data.pinned);
        if (process.platform !== 'win32') w.setBackgroundColor(toneHex(data.tone));
        notifyNotesChanged();
        cloud?.scheduleSync();
        return data;
      }
      openNote(created.id, w);
      notifyNotesChanged();
      cloud?.scheduleSync();
    });
    ipcMain.handle('open', (e, id) => {
      const w = sender(e); refreshNotes();
      if (store.list().find(n => n.id === id)?.archived) { store.update(id, { archived: false }); cloud?.scheduleSync(); }
      openNote(id, w); notifyNotesChanged();
    });
    // Opening from All notes shows the note in this same window. If it is already open elsewhere, that window is
    // brought forward instead so one note never has two editors.
    ipcMain.handle('switch', (e, id, options) => {
      const w = sender(e); refreshNotes();
      if (options?.fromSearch && (!store.present.has(id) || store.meta[id]?.cloudDeleted || store.meta[id]?.archived)) {
        throw Error('This item is no longer available. Search again.');
      }
      if (id === w.noteId) return enrichNote(store.read(id));
      const other = windows.get(id);
      if (other && other !== w) { if (other.isMinimized()) other.restore(); other.show(); other.focus(); return null; }
      store.read(id);
      try { store.update(w.noteId, { bounds: w.getBounds() }); } catch {}
      if (store.list().find(n => n.id === id)?.archived) { store.update(id, { archived: false }); cloud?.scheduleSync(); }
      windows.delete(w.noteId); w.noteId = id; windows.set(id, w);
      const note = enrichNote(store.read(id));
      w.setAlwaysOnTop(!!note.pinned); if (process.platform !== 'win32') w.setBackgroundColor(toneHex(note.tone));
      notifyNotesChanged();
      return note;
    });
    ipcMain.handle('folders', e => { sender(e); return listUnifiedFolders(); });
    ipcMain.handle('create-folder', (e, name) => {
      sender(e);
      ensureBoardForFolder(name);
      notifyNotesChanged();
      cloud?.scheduleSync();
      return listUnifiedFolders();
    });
    ipcMain.handle('window-state', e => ({ expanded: isWindowExpanded(sender(e)) }));
    ipcMain.handle('minimize', e => sender(e).minimize());
    ipcMain.handle('maximize', e => {
      const w = sender(e);
      if (isWindowExpanded(w)) {
        if (w.isMaximized()) w.unmaximize();
        const cur = w.getBounds();
        const wa = screen.getDisplayMatching(cur).workArea;
        const saved = w.compactBounds;
        const validSaved = saved && saved.width >= 340 && saved.height >= 300 && saved.width < wa.width * 0.78 && saved.height < wa.height * 0.78;
        const targetW = validSaved ? saved.width : DEFAULT_COMPACT_SIZE.width;
        const targetH = validSaved ? saved.height : DEFAULT_COMPACT_SIZE.height;
        const targetX = validSaved
          ? Math.max(wa.x, Math.min(saved.x, wa.x + wa.width - targetW))
          : Math.round(wa.x + (wa.width - targetW) / 2);
        const targetY = validSaved
          ? Math.max(wa.y, Math.min(saved.y, wa.y + wa.height - targetH))
          : Math.round(wa.y + (wa.height - targetH) / 2);
        w.setBounds({ x: targetX, y: targetY, width: targetW, height: targetH }, true);
        sendWindowState(w);
        return { expanded: false };
      }
      w.compactBounds = w.getBounds();
      w.maximize();
      sendWindowState(w);
      return { expanded: true };
    });
    ipcMain.handle('close', e => sender(e).close());
    ipcMain.handle('folder', e => { sender(e); return shell.openPath(path.join(root, 'notes')); });
    ipcMain.handle('save-image', (e, payload) => {
      sender(e);
      const saved = store.saveImage(payload?.bytes, { mime: payload?.mime, name: payload?.name });
      return { src: saved.src };
    });
    ipcMain.handle('pick-image', async e => {
      const w = sender(e);
      const result = await dialog.showOpenDialog(w, {
        title: 'Insert Image',
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled || !result.filePaths.length) return [];
      return result.filePaths.map(file => {
        if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error('Choose an image smaller than 20 MB');
        const saved = store.saveImage(fs.readFileSync(file), { name: path.basename(file) });
        return { src: saved.src, alt: '' };
      });
    });
    ipcMain.handle('archive', (e, targetId, archived = true) => {
      const w = sender(e);
      if (targetId === undefined) {
        store.update(w.noteId, { archived: true });
        w.close();
        notifyNotesChanged();
        cloud?.scheduleSync();
        return { id: w.noteId, archived: true, next: null };
      }
      refreshNotes();
      const nextArchived = !!archived;
      store.update(targetId, { archived: nextArchived });
      let next = null;
      if (nextArchived) {
        const other = windows.get(targetId);
        if (other && other !== w && !other.isDestroyed()) other.close();
        if (targetId === w.noteId) {
          try { store.update(w.noteId, { bounds: w.getBounds() }); } catch {}
          windows.delete(targetId);
          const rows = library();
          const candidate = nextInSection(rows, rows.find(n => n.id === targetId)?.kind || 'sticky', windows);
          next = enrichNote(bindWindowToNote(w, candidate ? store.read(candidate.id) : store.create('rich')));
        }
      }
      notifyNotesChanged();
      cloud?.scheduleSync();
      return { id: targetId, archived: nextArchived, next };
    });
    ipcMain.handle('delete', async (e, targetId) => {
      const w = sender(e);
      const id = targetId === undefined ? w.noteId : targetId;
      refreshNotes();
      const kind = library().find(n => n.id === id)?.kind || 'sticky';
      await recycleNote(id, w);
      const trashed = true;
      let next = null;
      if (id === w.noteId) {
        windows.delete(id);
        const candidate = nextInSection(library(), kind, windows);
        next = enrichNote(bindWindowToNote(w, candidate ? store.read(candidate.id) : store.create('rich')));
      }
      notifyNotesChanged();
      cloud?.scheduleSync();
      return { id, trashed, next };
    });
    ipcMain.handle('external', (e, url) => { sender(e); if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url); });
    ipcMain.handle('update-status', e => { sender(e); return updater.getState(); });
    ipcMain.handle('update-check', e => { sender(e); return updater.check({ manual: true }); });
    ipcMain.handle('update-download', e => { sender(e); return updater.download({ manual: true }); });
    ipcMain.handle('update-dismiss', e => { sender(e); return updater.dismiss(); });
    ipcMain.handle('update-set-auto', (e, enabled) => { sender(e); return updater.setAutoUpdate(enabled); });
    ipcMain.handle('update-install', e => {
      sender(e);
      updater.verifyUpdateHost();
      updater.requestRestartToUpdate();
      scheduleWindow?.close();
      workspaceWindow?.close();
      for (const win of [...windows.values()]) {
        if (!win.isDestroyed()) {
          win.allowClose = true;
          win.close();
        }
      }
      // If a window prevents closing (for example after a real disk save error), cancel the pending relaunch.
      setTimeout(() => {
        if ([...windows.values()].some(w => !w.isDestroyed())) {
          updater.cancelPendingRelaunch();
          for (const win of windows.values()) if (!win.isDestroyed()) win.allowClose = false;
        }
      }, 600);
      return true;
    });
    launch();
    cloud.start().catch(error => console.error('Cloud sync unavailable:', error.message));
    stopWatching = store.watch(changed => {
      notifyNotesChanged();
      cloud?.scheduleSync();
      for (const id of changed) share?.scheduleAutoUpdate(id);
    }, { onError: error => console.error('Note refresh failed:', error.message) });
    updater.start();
    ensureStartMenuShortcut();
  }).catch(error => { dialog.showErrorBox('MulaNotes could not start', error.message); app.quit(); });
}
let quitFlushed = false;
app.on('before-quit', event => {
  if (quitFlushed || !cloud?.status?.().configured) return;
  quitFlushed = true;
  event.preventDefault();
  cloud.flushBeforeQuit(4000).finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { stopWatching?.(); calendar?.stop(); share?.stop(); cloud?.stop(); updater?.stop(); updater?.launchApplierIfScheduled(); });
