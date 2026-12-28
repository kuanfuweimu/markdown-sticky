const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PROP_TYPES = new Set(['select', 'multi_select', 'date', 'text', 'checkbox']);
const REFER_CARD_TYPES = new Set(['note', 'link', 'image', 'todo', 'column', 'board', 'swatch']);

function sanitizeReferCard(raw, existing = null) {
  const type = REFER_CARD_TYPES.has(raw?.type) ? raw.type : existing?.type || 'note';
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback);
  const str = (v, max, fallback = '') =>
    typeof v === 'string' ? v.slice(0, max) : existing && typeof existing[v] === 'string' ? existing[v] : fallback;
  const base = {
    id: existing?.id || (typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : slugId('rc')),
    type,
    x: num(raw?.x, existing?.x ?? 80),
    y: num(raw?.y, existing?.y ?? 80),
    w: Math.max(120, Math.min(1600, num(raw?.w, existing?.w ?? (type === 'column' ? 284 : type === 'link' ? 300 : type === 'swatch' ? 176 : type === 'board' ? 196 : 260)))),
    h: raw?.h === null ? null : Number.isFinite(Number(raw?.h)) ? Math.max(48, Math.min(1600, Math.round(Number(raw.h)))) : (existing?.h ?? null),
    z: num(raw?.z, existing?.z ?? 1),
    tint: typeof raw?.tint === 'string' ? raw.tint.slice(0, 32) : (existing?.tint ?? ''),
    columnId: raw?.columnId === null ? null : typeof raw?.columnId === 'string' ? raw.columnId : (existing?.columnId ?? null),
  };

  if (type === 'note') {
    base.title = typeof raw?.title === 'string' ? raw.title.slice(0, 200) : (existing?.title ?? '');
    base.body = typeof raw?.body === 'string' ? raw.body.slice(0, 20000) : (existing?.body ?? '');
  } else if (type === 'link') {
    base.url = typeof raw?.url === 'string' ? raw.url.slice(0, 2048) : (existing?.url ?? '');
    base.host = typeof raw?.host === 'string' ? raw.host.slice(0, 128) : (existing?.host ?? '');
    base.siteName = typeof raw?.siteName === 'string' ? raw.siteName.slice(0, 80) : (existing?.siteName ?? '');
    base.title = typeof raw?.title === 'string' ? raw.title.slice(0, 200) : (existing?.title ?? '');
    base.description = typeof raw?.description === 'string' ? raw.description.slice(0, 320) : (existing?.description ?? '');
    base.imageSrc = typeof raw?.imageSrc === 'string' ? raw.imageSrc.slice(0, 512) : (existing?.imageSrc ?? '');
    base.status = ['loading', 'ready', 'fallback'].includes(raw?.status) ? raw.status : (existing?.status || 'ready');
  } else if (type === 'image') {
    base.src = typeof raw?.src === 'string' ? raw.src.slice(0, 512) : (existing?.src ?? '');
    base.caption = typeof raw?.caption === 'string' ? raw.caption.slice(0, 300) : (existing?.caption ?? '');
    base.naturalW = Number.isFinite(Number(raw?.naturalW)) ? Math.max(1, Math.round(Number(raw.naturalW))) : (existing?.naturalW ?? 0);
    base.naturalH = Number.isFinite(Number(raw?.naturalH)) ? Math.max(1, Math.round(Number(raw.naturalH))) : (existing?.naturalH ?? 0);
  } else if (type === 'todo') {
    base.title = typeof raw?.title === 'string' ? raw.title.slice(0, 160) : (existing?.title ?? 'To-do');
    const items = Array.isArray(raw?.items) ? raw.items : (existing?.items ?? []);
    base.items = items
      .filter(it => it && typeof it === 'object')
      .slice(0, 200)
      .map(it => ({
        id: typeof it.id === 'string' && it.id ? it.id.slice(0, 48) : slugId('td'),
        text: String(it.text || '').slice(0, 400),
        done: Boolean(it.done),
      }));
  } else if (type === 'column') {
    base.title = typeof raw?.title === 'string' ? raw.title.slice(0, 120) : (existing?.title ?? 'Column');
    const ids = Array.isArray(raw?.cardIds) ? raw.cardIds : (existing?.cardIds ?? []);
    base.cardIds = [...new Set(ids.filter(id => typeof id === 'string' && id && id !== base.id))];
    base.columnId = null;
  } else if (type === 'board') {
    base.targetBoardId = typeof raw?.targetBoardId === 'string' ? raw.targetBoardId.slice(0, 64) : (existing?.targetBoardId ?? '');
    base.title = typeof raw?.title === 'string' ? raw.title.slice(0, 120) : (existing?.title ?? 'Board');
    base.icon = typeof raw?.icon === 'string' ? raw.icon.slice(0, 4) : (existing?.icon ?? '◫');
  } else if (type === 'swatch') {
    const rawHex = typeof raw?.hex === 'string' ? raw.hex.trim() : (existing?.hex ?? '#A581FF');
    base.hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawHex) ? rawHex.toUpperCase() : '#A581FF';
    base.label = typeof raw?.label === 'string' ? raw.label.slice(0, 80) : (existing?.label ?? '');
  }
  void str;
  return base;
}

function defaultReferBoard(now = Date.now(), { id = 'default-refer', name = 'Refer', parentId = null, order = 0 } = {}) {
  return {
    id,
    name,
    icon: '◫',
    parentId,
    order,
    cards: {},
    lines: {},
    createdAt: now,
    updatedAt: now,
    deleted: false,
  };
}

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
          const referBoards = parsed.referBoards && typeof parsed.referBoards === 'object' ? parsed.referBoards : {};
          return {
            schema: 1,
            updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : Date.now(),
            boards: parsed.boards,
            items: parsed.items,
            referBoards,
          };
        }
      } catch {}
    }
    const now = Date.now();
    const board = defaultBoard(now);
    const refer = defaultReferBoard(now);
    const initial = {
      schema: 1,
      updatedAt: now,
      boards: { [board.id]: board },
      items: {},
      referBoards: { [refer.id]: refer },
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
      .filter(n => !n.archived && !activeItems[n.id]?.boardId && !activeItems[n.id]?.isPage)
      .map(n => ({ id: n.id, title: n.title, preview: n.preview, updated: n.updated }));

    const referBoards = this.activeReferBoards().map(rb => {
      const cards = rb.cards && typeof rb.cards === 'object' ? rb.cards : {};
      const lines = rb.lines && typeof rb.lines === 'object' ? rb.lines : {};
      return {
        ...rb,
        cards,
        lines,
        cardCount: Object.keys(cards).length,
      };
    });

    return { boards, items: activeItems, pages, unassignedNotes, referBoards };
  }

  ensureReferMap() {
    if (!this.data.referBoards || typeof this.data.referBoards !== 'object') {
      this.data.referBoards = {};
    }
    return this.data.referBoards;
  }

  activeReferBoards() {
    const map = this.ensureReferMap();
    return Object.values(map)
      .filter(b => b && !b.deleted)
      .sort((a, b) => {
        const ao = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
        const bo = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
        return ao - bo || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  requireReferBoard(boardId) {
    const map = this.ensureReferMap();
    const b = map[boardId];
    if (!b || b.deleted) throw new Error('Refer board not found');
    if (!b.cards || typeof b.cards !== 'object') b.cards = {};
    if (!b.lines || typeof b.lines !== 'object') b.lines = {};
    return b;
  }

  isReferAncestor(candidateAncestorId, boardId) {
    const map = this.ensureReferMap();
    let cur = boardId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      if (cur === candidateAncestorId) return true;
      seen.add(cur);
      cur = map[cur]?.parentId || null;
    }
    return false;
  }

  createReferBoard({ name = 'New Refer Board', parentId = null, icon = '◫' } = {}) {
    const map = this.ensureReferMap();
    const clean = String(name || 'New Refer Board').trim().slice(0, 80) || 'New Refer Board';
    const safeParent = parentId && map[parentId] && !map[parentId].deleted ? parentId : null;
    const siblings = this.activeReferBoards().filter(b => (b.parentId || null) === safeParent);
    const now = Date.now();
    const id = slugId('refer');
    map[id] = defaultReferBoard(now, { id, name: clean, parentId: safeParent, order: siblings.length });
    map[id].icon = String(icon || '◫').slice(0, 4);
    this.commit();
    return map[id];
  }

  updateReferBoard(boardId, patch = {}) {
    const b = this.requireReferBoard(boardId);
    const map = this.ensureReferMap();
    if (typeof patch.name === 'string') {
      const clean = patch.name.trim().slice(0, 80);
      if (clean) b.name = clean;
    }
    if (typeof patch.icon === 'string') b.icon = patch.icon.trim().slice(0, 4) || '◫';
    if ('parentId' in patch) {
      const nextParent = patch.parentId && map[patch.parentId] && !map[patch.parentId].deleted ? patch.parentId : null;
      if (nextParent === boardId || (nextParent && this.isReferAncestor(boardId, nextParent))) {
        throw new Error('Cannot nest a refer board inside itself');
      }
      b.parentId = nextParent;
    }
    b.updatedAt = Date.now();
    // Sync nested board card labels pointing to this board
    for (const other of Object.values(map)) {
      if (!other || other.deleted || !other.cards) continue;
      for (const card of Object.values(other.cards)) {
        if (card?.type === 'board' && card.targetBoardId === boardId) {
          card.title = b.name;
          card.icon = b.icon;
          other.updatedAt = b.updatedAt;
        }
      }
    }
    this.commit();
    return b;
  }

  deleteReferBoard(boardId) {
    const b = this.requireReferBoard(boardId);
    const map = this.ensureReferMap();
    const now = Date.now();
    const grandParent = b.parentId || null;
    b.deleted = true;
    b.updatedAt = now;
    for (const child of Object.values(map)) {
      if (child && !child.deleted && child.parentId === boardId) {
        child.parentId = grandParent;
        child.updatedAt = now;
      }
      if (child && !child.deleted && child.cards) {
        for (const [cid, card] of Object.entries(child.cards)) {
          if (card?.type === 'board' && card.targetBoardId === boardId) {
            delete child.cards[cid];
            child.updatedAt = now;
          }
        }
      }
    }
    this.commit();
    return true;
  }

  reorderReferBoards(boardIds, parentId = null) {
    if (!Array.isArray(boardIds)) return false;
    const map = this.ensureReferMap();
    const targetParent = parentId && map[parentId] && !map[parentId].deleted ? parentId : null;
    const now = Date.now();
    let idx = 0;
    for (const id of boardIds) {
      const b = map[id];
      if (!b || b.deleted) continue;
      if (targetParent && (targetParent === id || this.isReferAncestor(id, targetParent))) continue;
      b.parentId = targetParent;
      b.order = idx++;
      b.updatedAt = now;
    }
    this.commit();
    return true;
  }

  createReferCard(boardId, spec = {}) {
    const b = this.requireReferBoard(boardId);
    const maxZ = Object.values(b.cards).reduce((m, c) => Math.max(m, c?.z || 0), 0);
    const nextSpec = { ...spec, z: Number.isFinite(spec.z) ? spec.z : maxZ + 1 };
    if (nextSpec.type === 'board' && !nextSpec.targetBoardId) {
      const sub = this.createReferBoard({ name: nextSpec.title || 'Sub-board', parentId: boardId, icon: nextSpec.icon || '◫' });
      nextSpec.targetBoardId = sub.id;
      nextSpec.title = sub.name;
      nextSpec.icon = sub.icon;
    }
    const card = sanitizeReferCard(nextSpec);
    b.cards[card.id] = card;
    if (card.columnId && b.cards[card.columnId]?.type === 'column') {
      const col = b.cards[card.columnId];
      if (!col.cardIds.includes(card.id)) col.cardIds = [...col.cardIds, card.id];
    } else {
      card.columnId = null;
    }
    b.updatedAt = Date.now();
    this.commit();
    return card;
  }

  updateReferCards(boardId, patches = {}) {
    const b = this.requireReferBoard(boardId);
    if (!patches || typeof patches !== 'object') return false;
    let changed = false;
    for (const [cardId, patch] of Object.entries(patches)) {
      const existing = b.cards[cardId];
      if (!existing || !patch || typeof patch !== 'object') continue;
      const prevCol = existing.columnId;
      const next = sanitizeReferCard({ ...existing, ...patch, id: cardId, type: existing.type }, existing);
      if (prevCol && prevCol !== next.columnId && b.cards[prevCol]?.type === 'column') {
        b.cards[prevCol].cardIds = (b.cards[prevCol].cardIds || []).filter(id => id !== cardId);
      }
      if (next.columnId && b.cards[next.columnId]?.type === 'column' && next.type !== 'column') {
        const col = b.cards[next.columnId];
        if (!col.cardIds.includes(cardId)) col.cardIds = [...col.cardIds, cardId];
      } else if (next.columnId && !b.cards[next.columnId]) {
        next.columnId = null;
      }
      b.cards[cardId] = next;
      changed = true;
    }
    if (!changed) return false;
    b.updatedAt = Date.now();
    this.commit();
    return true;
  }

  moveReferCardToColumn(boardId, { cardId, columnId = null, index = -1, x = null, y = null } = {}) {
    const b = this.requireReferBoard(boardId);
    const card = b.cards[cardId];
    if (!card || card.type === 'column') return false;
    // Remove from any previous column
    for (const c of Object.values(b.cards)) {
      if (c?.type === 'column' && Array.isArray(c.cardIds)) {
        c.cardIds = c.cardIds.filter(id => id !== cardId);
      }
    }
    if (columnId && b.cards[columnId]?.type === 'column') {
      const col = b.cards[columnId];
      const list = [...(col.cardIds || [])];
      if (Number.isInteger(index) && index >= 0 && index <= list.length) list.splice(index, 0, cardId);
      else list.push(cardId);
      col.cardIds = list;
      card.columnId = columnId;
    } else {
      card.columnId = null;
      if (Number.isFinite(Number(x))) card.x = Math.round(Number(x));
      if (Number.isFinite(Number(y))) card.y = Math.round(Number(y));
    }
    b.updatedAt = Date.now();
    this.commit();
    return true;
  }

  deleteReferCards(boardId, cardIds = []) {
    const b = this.requireReferBoard(boardId);
    const removeSet = new Set(Array.isArray(cardIds) ? cardIds : [cardIds]);
    if (!removeSet.size) return false;
    // Deleting a column releases its stacked cards back to the canvas instead of silently destroying user references
    for (const id of [...removeSet]) {
      const c = b.cards[id];
      if (c?.type === 'column' && Array.isArray(c.cardIds)) {
        c.cardIds.forEach((childId, idx) => {
          const child = b.cards[childId];
          if (child && !removeSet.has(childId)) {
            child.columnId = null;
            child.x = c.x + 16;
            child.y = c.y + 44 + idx * 36;
          }
        });
      }
    }
    let changed = false;
    for (const id of removeSet) {
      if (b.cards[id]) {
        delete b.cards[id];
        changed = true;
      }
    }
    for (const c of Object.values(b.cards)) {
      if (c?.type === 'column' && Array.isArray(c.cardIds)) {
        c.cardIds = c.cardIds.filter(cid => !removeSet.has(cid) && b.cards[cid]);
      }
    }
    for (const [lid, line] of Object.entries(b.lines)) {
      if (!line || removeSet.has(line.fromId) || removeSet.has(line.toId)) {
        delete b.lines[lid];
        changed = true;
      }
    }
    if (!changed) return false;
    b.updatedAt = Date.now();
    this.commit();
    return true;
  }

  duplicateReferCards(boardId, cardIds = [], { dx = 28, dy = 28 } = {}) {
    const b = this.requireReferBoard(boardId);
    const ids = (Array.isArray(cardIds) ? cardIds : [cardIds]).filter(id => b.cards[id]);
    if (!ids.length) return [];
    let maxZ = Object.values(b.cards).reduce((m, c) => Math.max(m, c?.z || 0), 0);
    const created = [];
    for (const id of ids) {
      const src = b.cards[id];
      if (!src || src.type === 'board') continue;
      const clone = sanitizeReferCard({
        ...JSON.parse(JSON.stringify(src)),
        id: slugId('rc'),
        x: src.x + dx,
        y: src.y + dy,
        z: ++maxZ,
        columnId: null,
        ...(src.type === 'column' ? { cardIds: [] } : {}),
      });
      b.cards[clone.id] = clone;
      created.push(clone);
    }
    if (created.length) {
      b.updatedAt = Date.now();
      this.commit();
    }
    return created;
  }

  createReferLine(boardId, { fromId, toId, label = '', style = 'solid' } = {}) {
    const b = this.requireReferBoard(boardId);
    if (!fromId || !toId || fromId === toId || !b.cards[fromId] || !b.cards[toId]) {
      throw new Error('Both endpoints must exist on this refer board');
    }
    const existing = Object.values(b.lines).find(l => l && l.fromId === fromId && l.toId === toId);
    if (existing) return existing;
    const line = {
      id: slugId('rl'),
      fromId,
      toId,
      label: String(label || '').slice(0, 80),
      style: style === 'dashed' ? 'dashed' : 'solid',
    };
    b.lines[line.id] = line;
    b.updatedAt = Date.now();
    this.commit();
    return line;
  }

  updateReferLine(boardId, lineId, patch = {}) {
    const b = this.requireReferBoard(boardId);
    const line = b.lines[lineId];
    if (!line) return null;
    if (typeof patch.label === 'string') line.label = patch.label.slice(0, 80);
    if (patch.style === 'solid' || patch.style === 'dashed') line.style = patch.style;
    b.updatedAt = Date.now();
    this.commit();
    return line;
  }

  deleteReferLine(boardId, lineId) {
    const b = this.requireReferBoard(boardId);
    if (!b.lines[lineId]) return false;
    delete b.lines[lineId];
    b.updatedAt = Date.now();
    this.commit();
    return true;
  }

  replaceReferBoardState(boardId, { cards = {}, lines = {}, newChild } = {}) {
    const b = this.requireReferBoard(boardId);
    const cleanCards = {};
    for (const [id, raw] of Object.entries(cards || {})) {
      if (!raw || typeof raw !== 'object') continue;
      cleanCards[id] = sanitizeReferCard({ ...raw, id });
    }
    const cleanLines = {};
    for (const [id, raw] of Object.entries(lines || {})) {
      if (!raw || typeof raw !== 'object') continue;
      if (!cleanCards[raw.fromId] || !cleanCards[raw.toId] || raw.fromId === raw.toId) continue;
      cleanLines[id] = {
        id,
        fromId: raw.fromId,
        toId: raw.toId,
        label: String(raw.label || '').slice(0, 80),
        style: raw.style === 'dashed' ? 'dashed' : 'solid',
      };
    }
    const child = newChild && this.data.referBoards?.[newChild];
    if (child && child.parentId === boardId) {
      const references = cards => Object.values(cards || {}).some(c => c.targetBoardId === newChild);
      if (references(cleanCards) && child.undoneCreation) {
        child.deleted = false;
        delete child.undoneCreation;
        child.updatedAt = Date.now();
      } else if (references(b.cards) && !references(cleanCards) && !child.deleted &&
          !Object.keys(child.cards || {}).length &&
          !this.activeReferBoards().some(x => x.parentId === newChild || (x.id !== boardId && references(x.cards)))) {
        child.deleted = true;
        child.undoneCreation = true;
        child.updatedAt = Date.now();
      }
    }
    b.cards = cleanCards;
    b.lines = cleanLines;
    b.updatedAt = Date.now();
    this.commit();
    return true;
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
        if (!item.isPage) item.deleted = true;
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

    if (remote.referBoards && typeof remote.referBoards === 'object') {
      const localMap = this.ensureReferMap();
      for (const [id, rBoard] of Object.entries(remote.referBoards)) {
        if (!rBoard || typeof rBoard !== 'object') continue;
        const local = localMap[id];
        const rTs = Number.isFinite(rBoard.updatedAt) ? rBoard.updatedAt : 1;
        const lTs = Number.isFinite(local?.updatedAt) ? local.updatedAt : 0;
        if (!local || rTs > lTs) {
          localMap[id] = rBoard;
          changed = true;
        }
      }
    }

    if (!changed) return false;
    this.commit(true);
    return true;
  }
}

module.exports = { WorkspaceStore, countTodos, defaultProperties };
