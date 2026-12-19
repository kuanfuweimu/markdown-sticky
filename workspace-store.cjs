const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PROP_TYPES = new Set(['select', 'multi_select', 'date', 'text', 'checkbox']);

function slugId(prefix = 'id') {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function defaultProperties() {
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

function defaultBoard(now = Date.now()) {
  const id = 'default-board';
  return {
    id,
    name: 'Board',
    icon: '▦',
    groupBy: 'status',
    properties: defaultProperties(),
    cardOrder: { todo: [], doing: [], done: [] },
    createdAt: now,
    updatedAt: now,
    deleted: false,
  };
}

function countTodos(content) {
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

class WorkspaceStore {
  constructor(store, { onChange = () => {} } = {}) {
    this.store = store;
    this.onChange = onChange;
    this.file = path.join(store.root, 'workspace.json');
    this.todoCache = new Map(); // id -> { revision, done, total }
    this.data = this.load();
  }

  load() {
    if (fs.existsSync(this.file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.boards && parsed.items) {
          return {
            schema: 1,
            updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : Date.now(),
            boards: parsed.boards,
            items: parsed.items,
          };
        }
      } catch {}
    }
    const now = Date.now();
    const board = defaultBoard(now);
    const initial = {
      schema: 1,
      updatedAt: now,
      boards: { [board.id]: board },
      items: {},
    };
    this.store.atomic(this.file, JSON.stringify(initial, null, 2) + '\n');
    return initial;
  }

  commit(notify = true) {
    this.data.updatedAt = Date.now();
    this.store.atomic(this.file, JSON.stringify(this.data, null, 2) + '\n');
    if (notify) this.onChange();
  }

  activeBoards() {
    return Object.values(this.data.boards)
      .filter(b => b && !b.deleted)
      .sort((a, b) => {
        const ao = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
        const bo = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
        return ao - bo || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  reorderBoards(boardIds) {
    if (!Array.isArray(boardIds)) return false;
    const active = this.activeBoards().map(b => b.id);
    const seen = new Set();
    const nextOrder = [];
    for (const id of boardIds) {
      if (this.data.boards[id] && !this.data.boards[id].deleted && !seen.has(id)) {
        seen.add(id);
        nextOrder.push(id);
      }
    }
    for (const id of active) {
      if (!seen.has(id)) nextOrder.push(id);
    }
    const now = Date.now();
    nextOrder.forEach((id, idx) => {
      this.data.boards[id].order = idx;
      this.data.boards[id].updatedAt = now;
    });
    this.commit();
    return true;
  }

  reorderPages(pageIds, parentId = null) {
    if (!Array.isArray(pageIds)) return false;
    const targetParent = parentId && this.data.items[parentId]?.isPage && !this.data.items[parentId]?.deleted ? parentId : null;
    const now = Date.now();
    let idx = 0;
    for (const id of pageIds) {
      const it = this.data.items[id];
      if (!it || it.deleted || !it.isPage) continue;
      if (targetParent) {
        let cur = targetParent;
        let cycle = false;
        while (cur) {
          if (cur === id) { cycle = true; break; }
          cur = this.data.items[cur]?.parentId || null;
        }
        if (cycle) continue;
      }
      it.parentId = targetParent;
      it.order = idx++;
      it.updatedAt = now;
    }
    this.commit();
    return true;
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

  snapshot({ sync = true } = {}) {
    if (sync) this.store.sync();
    const noteList = this.store.list({ sync: false });
    const noteMap = new Map(noteList.map(n => [n.id, n]));
    const activeItems = {};
    for (const [id, item] of Object.entries(this.data.items)) {
      if (!item || item.deleted) continue;
      const meta = noteMap.get(id);
      if (!meta || meta.archived) continue;
      let note;
      try { note = this.store.readCached ? this.store.readCached(id) : this.store.read(id); } catch { continue; }
      let todos = this.todoCache.get(id);
      if (!todos || todos.revision !== note.revision) {
        const counted = countTodos(note.content);
        todos = { revision: note.revision, done: counted.done, total: counted.total };
        this.todoCache.set(id, todos);
      }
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
      // Any card with an unrecognized option falls into first column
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

    const unassignedNotes = noteList
      .filter(n => !n.archived && !activeItems[n.id])
      .map(n => ({ id: n.id, title: n.title, preview: n.preview, updated: n.updated }));

    return { boards, items: activeItems, pages, unassignedNotes };
  }

  createBoard({ name = 'New Board', icon = '▦' } = {}) {
    const clean = String(name || 'New Board').trim().slice(0, 80) || 'New Board';
    const now = Date.now();
    const id = slugId('board');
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

  deleteBoard(boardId) {
    const b = this.requireBoard(boardId);
    const now = Date.now();
    b.deleted = true;
    b.updatedAt = now;
    for (const item of Object.values(this.data.items)) {
      if (item && !item.deleted && item.boardId === boardId) {
        item.boardId = null;
        item.updatedAt = now;
      }
    }
    if (!this.activeBoards().length) {
      const fresh = defaultBoard(now);
      fresh.id = slugId('board');
      this.data.boards[fresh.id] = fresh;
    }
    this.commit();
    return true;
  }

  addColumn(boardId, { propId, name = 'New column' } = {}) {
    const b = this.requireBoard(boardId);
    const prop = propId
      ? (b.properties || []).find(p => p.id === propId && p.type === 'select')
      : this.groupProp(b);
    if (!prop) throw new Error('Select property not found');
    const clean = String(name || 'New column').trim().slice(0, 48) || 'New column';
    const opt = { id: slugId('col'), name: clean };
    prop.options = [...(prop.options || []), opt];
    if (!b.cardOrder) b.cardOrder = {};
    b.cardOrder[opt.id] = [];
    b.updatedAt = Date.now();
    this.commit();
    return opt;
  }

  renameColumn(boardId, { propId, optionId, name }) {
    const b = this.requireBoard(boardId);
    const prop = propId
      ? (b.properties || []).find(p => p.id === propId && p.type === 'select')
      : this.groupProp(b);
    const opt = prop?.options?.find(o => o.id === optionId);
    if (!opt) throw new Error('Column not found');
    const clean = String(name || '').trim().slice(0, 48);
    if (!clean) throw new Error('Column name cannot be empty');
    opt.name = clean;
    b.updatedAt = Date.now();
    this.commit();
    return opt;
  }

  deleteColumn(boardId, { propId, optionId }) {
    const b = this.requireBoard(boardId);
    const prop = propId
      ? (b.properties || []).find(p => p.id === propId && p.type === 'select')
      : this.groupProp(b);
    if (!prop || !Array.isArray(prop.options) || prop.options.length <= 1) {
      throw new Error('Board must keep at least one column');
    }
    const idx = prop.options.findIndex(o => o.id === optionId);
    if (idx === -1) throw new Error('Column not found');
    prop.options.splice(idx, 1);
    const fallbackId = prop.options[0].id;
    const now = Date.now();
    for (const item of Object.values(this.data.items)) {
      if (item && !item.deleted && item.boardId === boardId && item.props?.[prop.id] === optionId) {
        item.props = { ...(item.props || {}), [prop.id]: fallbackId };
        item.updatedAt = now;
      }
    }
    if (b.cardOrder && b.cardOrder[optionId]) {
      b.cardOrder[fallbackId] = [...(b.cardOrder[fallbackId] || []), ...b.cardOrder[optionId]];
      delete b.cardOrder[optionId];
    }
    b.updatedAt = now;
    this.commit();
    return true;
  }

  addProperty(boardId, { name, type = 'text', options = [] } = {}) {
    const b = this.requireBoard(boardId);
    const clean = String(name || '').trim().slice(0, 48);
    if (!clean) throw new Error('Enter a property name');
    if (!PROP_TYPES.has(type)) throw new Error('Unsupported property type');
    const prop = {
      id: slugId('prop'),
      name: clean,
      type,
      ...(type === 'select' || type === 'multi_select'
        ? {
            options: (Array.isArray(options) ? options : [])
              .map(o => typeof o === 'string' ? o.trim() : String(o?.name || '').trim())
              .filter(Boolean)
              .map(optName => ({ id: slugId('opt'), name: optName.slice(0, 40) })),
          }
        : {}),
    };
    if (type === 'select' && !prop.options.length) {
      prop.options = [{ id: slugId('opt'), name: 'Option 1' }, { id: slugId('opt'), name: 'Option 2' }];
    }
    b.properties = [...(b.properties || []), prop];
    b.updatedAt = Date.now();
    this.commit();
    return prop;
  }

  addPropertyOption(boardId, { propId, name }) {
    const b = this.requireBoard(boardId);
    const prop = (b.properties || []).find(p => p.id === propId && (p.type === 'select' || p.type === 'multi_select'));
    if (!prop) throw new Error('Property not found');
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) throw new Error('Enter an option name');
    const existing = (prop.options || []).find(o => o.name.toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    const opt = { id: slugId('opt'), name: clean };
    prop.options = [...(prop.options || []), opt];
    b.updatedAt = Date.now();
    this.commit();
    return opt;
  }

  deleteProperty(boardId, propId) {
    const b = this.requireBoard(boardId);
    const idx = (b.properties || []).findIndex(p => p.id === propId);
    if (idx === -1) throw new Error('Property not found');
    if (b.groupBy === propId) {
      const otherSelect = b.properties.find(p => p.id !== propId && p.type === 'select');
      if (!otherSelect) throw new Error('Cannot delete the only grouping property');
      b.groupBy = otherSelect.id;
    }
    b.properties.splice(idx, 1);
    b.updatedAt = Date.now();
    this.commit();
    return true;
  }

  createCard(boardId, { columnId, title = '', props = {} } = {}) {
    const b = this.requireBoard(boardId);
    const gp = this.groupProp(b);
    const targetCol = (gp.options || []).some(o => o.id === columnId) ? columnId : gp.options[0]?.id;
    const initialMd = title.trim() ? `# ${title.trim()}\n\n` : '';
    const note = this.store.create('rich', initialMd);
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
    this.store.read(noteId); // verify note exists
    const b = this.requireBoard(boardId);
    const gp = this.groupProp(b);
    const targetCol = (gp.options || []).some(o => o.id === columnId) ? columnId : gp.options[0]?.id;
    const now = Date.now();
    const existing = this.data.items[noteId];
    // Remove from old board cardOrder if switching boards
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
    const note = this.store.create('rich', initialMd);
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
    this.store.read(noteId);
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

  movePage(noteId, parentId = null) {
    const item = this.data.items[noteId];
    if (!item || item.deleted) throw new Error('Page not found');
    if (parentId === noteId || (parentId && this.isAncestor(noteId, parentId))) {
      throw new Error('Cannot nest a page inside itself');
    }
    item.parentId = parentId || null;
    item.isPage = true;
    item.updatedAt = Date.now();
    this.commit();
    return item;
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
    return JSON.stringify(this.data, null, 2) + '\n';
  }

  importCloudJson(rawText) {
    if (!rawText) return false;
    let remote;
    try { remote = JSON.parse(rawText); } catch { return false; }
    if (!remote || typeof remote !== 'object' || !remote.boards || !remote.items) return false;
    let changed = false;

    for (const [id, rBoard] of Object.entries(remote.boards)) {
      if (!rBoard || typeof rBoard !== 'object') continue;
      const local = this.data.boards[id];
      const rTs = Number.isFinite(rBoard.updatedAt) ? rBoard.updatedAt : 1;
      const lTs = Number.isFinite(local?.updatedAt) ? local.updatedAt : 0;
      if (!local || rTs > lTs) {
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

    if (!changed) return false;
    this.commit(true);
    return true;
  }
}

module.exports = { WorkspaceStore, countTodos, defaultProperties };
