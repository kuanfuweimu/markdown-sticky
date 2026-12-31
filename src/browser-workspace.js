import libraryTools from '../library.cjs';
import operations from '../workspace-actions.cjs';
const STORAGE_KEY = 'markdown-sticky:workspace';
const PROP_TYPES = new Set(['select', 'multi_select', 'date', 'text', 'checkbox']);

function slugId(prefix = 'id', uuid = () => crypto.randomUUID()) {
  return `${prefix}-${uuid().slice(0, 8)}`;
}

export function defaultProperties() {
  return [
    {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'todo', name: 'To do' },
        { id: 'doing', name: 'In progress' },
        { id: 'done', name: 'Done' },
      ],
    },
    {
      id: 'priority',
      name: 'Priority',
      type: 'select',
      options: [
        { id: 'high', name: 'High' },
        { id: 'med', name: 'Medium' },
        { id: 'low', name: 'Low' },
      ],
    },
    { id: 'tags', name: 'Tags', type: 'multi_select', options: [] },
    { id: 'due', name: 'Due date', type: 'date' },
  ];
}

export function countTodos(content) {
  let done = 0, total = 0;
  for (const line of String(content || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+/);
    if (m) {
      total++;
      if (m[1].toLowerCase() === 'x') done++;
    }
  }
  return { done, total };
}

function emptyData() {
  return { schema: 1, updatedAt: 0, boards: {}, items: {}, referBoards: {} };
}

export class BrowserWorkspace extends operations.WorkspaceActions {
  constructor(storage, store, { uuid = () => crypto.randomUUID(), onDirty = () => {} } = {}) {
    super();
    this.storage = storage;
    this.store = store;
    this.uuid = uuid;
    this.onDirty = onDirty;
    this.listeners = new Set();
    this.data = this.load();
  }

  load() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.boards && parsed.items) {
          return {
            schema: 1,
            updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
            boards: parsed.boards,
            items: parsed.items,
            referBoards: parsed.referBoards && typeof parsed.referBoards === 'object' ? parsed.referBoards : {},
          };
        }
        throw Error('Invalid workspace');
      }
    } catch { throw Error('Cannot read the workspace. Local data was left unchanged.'); }
    return emptyData();
  }

  hasCloudData() {
    return (
      Object.keys(this.data.boards || {}).length > 0 ||
      Object.keys(this.data.items || {}).length > 0 ||
      Object.keys(this.data.referBoards || {}).length > 0
    );
  }

  commit(notify = true, dirty = true) {
    this.data.updatedAt = Date.now();
    try { this.storage.setItem(STORAGE_KEY, JSON.stringify(this.data)); }
    catch (err) { this.data = this.load(); throw err; }
    if (notify) this.notify();
    if (dirty) this.onDirty();
  }

  notify() {
    for (const fn of this.listeners) fn();
  }

  onChanged(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  activeBoards() {
    return Object.values(this.data.boards || {})
      .filter(b => b && !b.deleted)
      .sort((a, b) => {
        const ao = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
        const bo = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
        return ao - bo || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  requireBoard(boardId) {
    const b = this.data.boards[boardId];
    if (!b || b.deleted) throw new Error('Board not found');
    return b;
  }

  groupProp(board) {
    const prop = (board.properties || []).find(p => p.id === board.groupBy && p.type === 'select')
      || (board.properties || []).find(p => p.type === 'select');
    if (!prop) {
      const fallback = defaultProperties()[0];
      board.properties = [fallback, ...(board.properties || [])];
      board.groupBy = fallback.id;
      return fallback;
    }
    board.groupBy = prop.id;
    return prop;
  }

  noteInfo(n) {
    const it = this.data.items[n.id];
    const b = it && !it.deleted && this.data.boards[it.boardId];
    return b && !b.deleted ? { ...n, folder: b.name, boardName: b.name, boardId: b.id } : n;
  }

  ensureFolder(name) {
    const key = name.trim().slice(0, 60);
    if (!key) throw Error('Enter a folder name.');
    const board = this.activeBoards().find(b => b.name.toLowerCase() === key.toLowerCase());
    return board || this.createBoard({ name: key });
  }

  setFolder(id, name) {
    if (!name?.trim()) {
      if (!this.detachFromBoard(id)) this.store.update(id, { folder: '' });
    } else {
      const b = this.ensureFolder(name);
      if (this.data.items[id]?.boardId !== b.id || this.data.items[id]?.deleted) this.attachNoteToBoard(id, b.id);
      else this.store.update(id, { folder: b.name });
    }
    return this.noteInfo(this.store.read(id));
  }

  isInWorkspace(noteId) {
    const it = this.data.items?.[noteId];
    return !!(it && !it.deleted && (it.isPage || it.boardId));
  }

  snapshot() {
    const noteList = this.store.list();
    const noteMap = new Map(noteList.map(n => [n.id, n]));
    const activeItems = {};
    for (const [id, item] of Object.entries(this.data.items || {})) {
      if (!item || item.deleted) continue;
      const meta = noteMap.get(id);
      if (!meta || meta.archived) continue;
      const todos = countTodos(meta.content);
      activeItems[id] = {
        ...item,
        title: meta.title,
        preview: meta.preview,
        tone: meta.tone,
        updated: meta.updated,
        todoDone: todos.done,
        todoTotal: todos.total,
      };
    }

    const boards = this.activeBoards().map(b => {
      const gp = this.groupProp(b);
      const validColIds = new Set((gp.options || []).map(o => o.id));
      const columns = (gp.options || []).map(opt => {
        const ordered = (b.cardOrder?.[opt.id] || []).filter(nid => {
          const it = activeItems[nid];
          return it && it.boardId === b.id && (it.props?.[gp.id] || gp.options[0]?.id) === opt.id;
        });
        const seen = new Set(ordered);
        const extras = Object.values(activeItems)
          .filter(it => it.boardId === b.id && !seen.has(it.noteId) && (it.props?.[gp.id] || gp.options[0]?.id) === opt.id)
          .sort((a, c) => (c.updated || 0) - (a.updated || 0))
          .map(it => it.noteId);
        return { id: opt.id, name: opt.name, cardIds: [...ordered, ...extras] };
      });
      if (columns.length) {
        const placed = new Set(columns.flatMap(c => c.cardIds));
        for (const it of Object.values(activeItems)) {
          if (it.boardId === b.id && !placed.has(it.noteId)) {
            const val = it.props?.[gp.id];
            if (!val || !validColIds.has(val)) columns[0].cardIds.push(it.noteId);
          }
        }
      }
      return { ...b, groupBy: gp.id, columns };
    });

    const pages = Object.values(activeItems)
      .filter(it => it.isPage)
      .sort((a, b) => (a.order || 0) - (b.order || 0) || (b.updated || 0) - (a.updated || 0));

    const unassignedNotes = libraryTools.libraryRows(noteList, this.data)
      .filter(n => !n.archived && !n.folder?.trim() && !activeItems[n.id]?.boardId && !activeItems[n.id]?.isPage)
      .map(n => ({ id: n.id, title: n.title, preview: n.preview, updated: n.updated }));

    const referBoards = this.activeReferBoards().map(b => ({ ...b, cards: b.cards || {}, lines: b.lines || {} }));
    return { boards, items: activeItems, pages, unassignedNotes, referBoards };
  }

  createBoard({ name = 'New Board', icon = '▦' } = {}) {
    const clean = String(name || 'New Board').trim().slice(0, 80) || 'New Board';
    const now = Date.now();
    const id = slugId('board', this.uuid);
    const active = this.activeBoards();
    this.data.boards[id] = {
      id,
      name: clean,
      icon: String(icon || '▦').slice(0, 4),
      order: active.length,
      groupBy: 'status',
      properties: defaultProperties(),
      cardOrder: { todo: [], doing: [], done: [] },
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
    this.commit();
    return this.data.boards[id];
  }

  updateBoard(boardId, patch = {}) {
    const b = this.requireBoard(boardId);
    if (typeof patch.name === 'string') {
      const clean = patch.name.trim().slice(0, 80);
      if (clean) b.name = clean;
    }
    if (typeof patch.icon === 'string') b.icon = patch.icon.trim().slice(0, 4) || '▦';
    if (typeof patch.groupBy === 'string') {
      const prop = (b.properties || []).find(p => p.id === patch.groupBy && p.type === 'select');
      if (prop) b.groupBy = prop.id;
    }
    b.updatedAt = Date.now();
    this.commit();
    return b;
  }

  addColumn(boardId, { propId, name = 'New column' } = {}) {
    const b = this.requireBoard(boardId);
    const prop = propId
      ? (b.properties || []).find(p => p.id === propId && p.type === 'select')
      : this.groupProp(b);
    if (!prop) throw new Error('Select property not found');
    const clean = String(name || 'New column').trim().slice(0, 48) || 'New column';
    const opt = { id: slugId('col', this.uuid), name: clean };
    prop.options = [...(prop.options || []), opt];
    if (!b.cardOrder) b.cardOrder = {};
    b.cardOrder[opt.id] = [];
    b.updatedAt = Date.now();
    this.commit();
    return opt;
  }

  addPropertyOption(boardId, { propId, name }) {
    const b = this.requireBoard(boardId);
    const prop = (b.properties || []).find(p => p.id === propId && (p.type === 'select' || p.type === 'multi_select'));
    if (!prop) throw new Error('Property not found');
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) throw new Error('Enter an option name');
    const existing = (prop.options || []).find(o => o.name.toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    const opt = { id: slugId('opt', this.uuid), name: clean };
    prop.options = [...(prop.options || []), opt];
    b.updatedAt = Date.now();
    this.commit();
    return opt;
  }

  addProperty(boardId, { name, type = 'text', options = [] } = {}) {
    const b = this.requireBoard(boardId);
    const clean = String(name || '').trim().slice(0, 48);
    if (!clean) throw new Error('Enter a property name');
    if (!PROP_TYPES.has(type)) throw new Error('Unsupported property type');
    const prop = {
      id: slugId('prop', this.uuid),
      name: clean,
      type,
      ...(type === 'select' || type === 'multi_select'
        ? {
            options: (Array.isArray(options) ? options : [])
              .map(o => typeof o === 'string' ? o.trim() : String(o?.name || '').trim())
              .filter(Boolean)
              .map(optName => ({ id: slugId('opt', this.uuid), name: optName.slice(0, 40) })),
          }
        : {}),
    };
    if (type === 'select' && !prop.options.length) {
      prop.options = [{ id: slugId('opt', this.uuid), name: 'Option 1' }, { id: slugId('opt', this.uuid), name: 'Option 2' }];
    }
    b.properties = [...(b.properties || []), prop];
    b.updatedAt = Date.now();
    this.commit();
    return prop;
  }

  createCard(boardId, { columnId, title = '', props = {} } = {}) {
    const b = this.requireBoard(boardId);
    const gp = this.groupProp(b);
    const targetCol = (gp.options || []).some(o => o.id === columnId) ? columnId : gp.options[0]?.id;
    const initialMd = title.trim() ? `# ${title.trim()}\n\n` : '';
    const note = this.store.create(initialMd, b.name);
    const now = Date.now();
    this.data.items[note.id] = {
      noteId: note.id,
      boardId: b.id,
      parentId: null,
      isPage: false,
      order: 0,
      icon: '',
      props: { ...props, [gp.id]: targetCol },
      updatedAt: now,
      deleted: false,
    };
    if (!b.cardOrder) b.cardOrder = {};
    b.cardOrder[targetCol] = [...(b.cardOrder[targetCol] || []), note.id];
    b.updatedAt = now;
    this.commit();
    return { note, item: this.data.items[note.id] };
  }

  attachNoteToBoard(noteId, boardId, columnId) {
    if (!this.store.read(noteId)) throw new Error('Note not found');
    const b = this.requireBoard(boardId);
    const gp = this.groupProp(b);
    const targetCol = (gp.options || []).some(o => o.id === columnId) ? columnId : gp.options[0]?.id;
    const now = Date.now();
    const existing = this.data.items[noteId];
    if (existing && !existing.deleted && existing.boardId && existing.boardId !== b.id) {
      const oldBoard = this.data.boards[existing.boardId];
      if (oldBoard?.cardOrder) {
        for (const k of Object.keys(oldBoard.cardOrder)) {
          oldBoard.cardOrder[k] = oldBoard.cardOrder[k].filter(id => id !== noteId);
        }
        oldBoard.updatedAt = now;
      }
    }
    this.data.items[noteId] = {
      noteId,
      boardId: b.id,
      parentId: existing && !existing.deleted ? existing.parentId : null,
      isPage: existing && !existing.deleted ? !!existing.isPage : false,
      order: existing && !existing.deleted ? (existing.order || 0) : 0,
      icon: existing && !existing.deleted ? (existing.icon || '') : '',
      props: { ...(existing && !existing.deleted ? existing.props : {}), [gp.id]: targetCol },
      updatedAt: now,
      deleted: false,
    };
    if (!b.cardOrder) b.cardOrder = {};
    for (const k of Object.keys(b.cardOrder)) {
      b.cardOrder[k] = b.cardOrder[k].filter(id => id !== noteId);
    }
    b.cardOrder[targetCol] = [noteId, ...(b.cardOrder[targetCol] || [])];
    b.updatedAt = now;
    this.commit();
    this.store.update(noteId, { folder: b.name });
    return this.data.items[noteId];
  }

  detachFromBoard(noteId) {
    const item = this.data.items[noteId];
    if (!item || item.deleted || !item.boardId) return false;
    const now = Date.now();
    const b = this.data.boards[item.boardId];
    if (b?.cardOrder) {
      for (const k of Object.keys(b.cardOrder)) {
        b.cardOrder[k] = b.cardOrder[k].filter(id => id !== noteId);
      }
      b.updatedAt = now;
    }
    item.boardId = null;
    if (!item.isPage) item.deleted = true;
    item.updatedAt = now;
    this.commit();
    this.store.update(noteId, { folder: '' });
    return true;
  }

  moveCard(boardId, { noteId, toColumnId, toIndex = -1 } = {}) {
    const b = this.requireBoard(boardId);
    const gp = this.groupProp(b);
    if (!(gp.options || []).some(o => o.id === toColumnId)) throw new Error('Target column not found');
    const item = this.data.items[noteId];
    if (!item || item.deleted) throw new Error('Card not found');
    const now = Date.now();
    item.boardId = b.id;
    item.props = { ...(item.props || {}), [gp.id]: toColumnId };
    item.updatedAt = now;
    if (!b.cardOrder) b.cardOrder = {};
    for (const k of Object.keys(b.cardOrder)) {
      b.cardOrder[k] = b.cardOrder[k].filter(id => id !== noteId);
    }
    const list = [...(b.cardOrder[toColumnId] || [])];
    if (Number.isInteger(toIndex) && toIndex >= 0 && toIndex <= list.length) list.splice(toIndex, 0, noteId);
    else list.push(noteId);
    b.cardOrder[toColumnId] = list;
    b.updatedAt = now;
    this.commit();
    return item;
  }

  isAncestor(candidateAncestorId, nodeId) {
    let cur = nodeId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      if (cur === candidateAncestorId) return true;
      seen.add(cur);
      cur = this.data.items[cur]?.parentId || null;
    }
    return false;
  }

  createPage({ parentId = null, title = '' } = {}) {
    if (parentId && (!this.data.items[parentId] || this.data.items[parentId].deleted)) {
      parentId = null;
    }
    const initialMd = title.trim() ? `# ${title.trim()}\n\n` : '';
    const note = this.store.create(initialMd);
    const now = Date.now();
    const siblings = Object.values(this.data.items).filter(it => it && !it.deleted && it.isPage && it.parentId === parentId);
    this.data.items[note.id] = {
      noteId: note.id,
      boardId: null,
      parentId,
      isPage: true,
      order: siblings.length,
      icon: '',
      props: {},
      updatedAt: now,
      deleted: false,
    };
    this.commit();
    return { note, item: this.data.items[note.id] };
  }

  attachNoteToPages(noteId, parentId = null) {
    if (!this.store.read(noteId)) throw new Error('Note not found');
    if (parentId === noteId || (parentId && this.isAncestor(noteId, parentId))) {
      throw new Error('Cannot nest a page inside itself');
    }
    if (parentId && (!this.data.items[parentId] || this.data.items[parentId].deleted)) {
      parentId = null;
    }
    const now = Date.now();
    const existing = this.data.items[noteId];
    const siblings = Object.values(this.data.items).filter(it => it && !it.deleted && it.isPage && it.parentId === parentId && it.noteId !== noteId);
    this.data.items[noteId] = {
      noteId,
      boardId: existing && !existing.deleted ? existing.boardId : null,
      parentId,
      isPage: true,
      order: siblings.length,
      icon: existing && !existing.deleted ? (existing.icon || '') : '',
      props: existing && !existing.deleted ? { ...(existing.props || {}) } : {},
      updatedAt: now,
      deleted: false,
    };
    this.commit();
    return this.data.items[noteId];
  }

  removeFromPages(noteId) {
    const item = this.data.items[noteId];
    if (!item || item.deleted) return false;
    const now = Date.now();
    const grandParent = item.parentId || null;
    for (const child of Object.values(this.data.items)) {
      if (child && !child.deleted && child.parentId === noteId) {
        child.parentId = grandParent;
        child.updatedAt = now;
      }
    }
    item.isPage = false;
    item.parentId = null;
    if (!item.boardId) item.deleted = true;
    item.updatedAt = now;
    this.commit();
    return true;
  }

  updateItemProps(noteId, patch = {}) {
    const item = this.data.items[noteId];
    if (!item || item.deleted) throw new Error('Workspace item not found');
    const now = Date.now();
    const nextProps = { ...(item.props || {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined || value === '') delete nextProps[key];
      else nextProps[key] = value;
    }
    item.props = nextProps;
    item.updatedAt = now;
    if (item.boardId && this.data.boards[item.boardId]) {
      const b = this.data.boards[item.boardId];
      const gp = this.groupProp(b);
      if (gp.id in patch) {
        const targetCol = nextProps[gp.id];
        if (!b.cardOrder) b.cardOrder = {};
        for (const k of Object.keys(b.cardOrder)) {
          b.cardOrder[k] = b.cardOrder[k].filter(id => id !== noteId);
        }
        if (targetCol) {
          b.cardOrder[targetCol] = [...(b.cardOrder[targetCol] || []), noteId];
        }
        b.updatedAt = now;
      }
    }
    this.commit();
    return item;
  }

  onNoteDeleted(noteId) {
    const item = this.data.items[noteId];
    if (!item || item.deleted) return false;
    const now = Date.now();
    if (item.boardId && this.data.boards[item.boardId]?.cardOrder) {
      const b = this.data.boards[item.boardId];
      for (const k of Object.keys(b.cardOrder)) {
        b.cardOrder[k] = b.cardOrder[k].filter(id => id !== noteId);
      }
      b.updatedAt = now;
    }
    const grandParent = item.parentId || null;
    for (const child of Object.values(this.data.items)) {
      if (child && !child.deleted && child.parentId === noteId) {
        child.parentId = grandParent;
        child.updatedAt = now;
      }
    }
    item.boardId = null;
    item.isPage = false;
    item.parentId = null;
    item.deleted = true;
    item.updatedAt = now;
    this.commit();
    return true;
  }

  exportCloudJson() {
    if (!this.hasCloudData()) return null;
    return JSON.stringify(this.data, null, 2) + '\n';
  }

  importCloudJson(rawText) {
    if (!rawText) return false;
    let remote;
    try { remote = JSON.parse(rawText); } catch { return false; }
    if (!remote || typeof remote !== 'object' || !remote.boards || !remote.items) return false;
    let changed = false;

    const retired = new Set();
    for (const [id, rBoard] of Object.entries(remote.boards)) {
      if (!rBoard || typeof rBoard !== 'object') continue;
      const local = this.data.boards[id];
      const rTs = Number.isFinite(rBoard.updatedAt) ? rBoard.updatedAt : 1;
      const lTs = Number.isFinite(local?.updatedAt) ? local.updatedAt : 0;
      if (!local || rTs > lTs) {
        if (local && !local.deleted && (rBoard.deleted || local.name !== rBoard.name)
            && Array.isArray(rBoard.formerNames) && rBoard.formerNames.includes(local.name)) retired.add(local.name);
        this.data.boards[id] = rBoard;
        changed = true;
      }
    }

    for (const [id, rItem] of Object.entries(remote.items)) {
      if (!rItem || typeof rItem !== 'object') continue;
      const local = this.data.items[id];
      const rTs = Number.isFinite(rItem.updatedAt) ? rItem.updatedAt : 1;
      const lTs = Number.isFinite(local?.updatedAt) ? local.updatedAt : 0;
      if (!local || rTs > lTs) {
        this.data.items[id] = rItem;
        changed = true;
      }
    }

    if (remote.referBoards && typeof remote.referBoards === 'object') {
      if (!this.data.referBoards || typeof this.data.referBoards !== 'object') this.data.referBoards = {};
      for (const [id, rBoard] of Object.entries(remote.referBoards)) {
        if (!rBoard || typeof rBoard !== 'object') continue;
        const local = this.data.referBoards[id];
        const rTs = Number.isFinite(rBoard.updatedAt) ? rBoard.updatedAt : 1;
        const lTs = Number.isFinite(local?.updatedAt) ? local.updatedAt : 0;
        if (!local || rTs > lTs) {
          this.data.referBoards[id] = rBoard;
          changed = true;
        }
      }
    }

    if (!changed) return false;
    if (Number.isFinite(remote.updatedAt) && remote.updatedAt > (this.data.updatedAt || 0)) {
      this.data.updatedAt = remote.updatedAt;
    }
    try { this.storage.setItem(STORAGE_KEY, JSON.stringify(this.data)); }
    catch (err) { this.data = this.load(); throw err; }
    this.notify();
    this.retireFolderNames(retired);
    return true;
  }
}
