// Shared mutations. Storage and notifications belong to the host store.
const randomUUID = () => globalThis.crypto.randomUUID();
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


class WorkspaceActions {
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
      if (typeof patch?.expectedUrl === 'string' && existing.url !== patch.expectedUrl) continue;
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

  movePage(noteId, parentId = null) {
    const item = this.data.items[noteId];
    if (!item || item.deleted) throw new Error('Page not found');
    if (!item.isPage) throw Error('Select a page.');
    if (parentId && (!this.data.items[parentId]?.isPage || this.data.items[parentId]?.deleted)) throw Error('Parent page not found');
    if (parentId === noteId || (parentId && this.isAncestor(noteId, parentId))) {
      throw new Error('Cannot nest a page inside itself');
    }
    item.order = Object.values(this.data.items).filter(x => x.isPage && !x.deleted && (x.parentId || null) === parentId)
      .reduce((max, x) => Math.max(max, x.order || 0), -1) + 1;
    item.parentId = parentId || null;
    item.isPage = true;
    item.updatedAt = Date.now();
    this.commit();
    return item;
  }


  retireFolderNames(names) {
    if (!names.size) return;
    // Only retire old names from a known board transition. Keep local-only folders and notes.
    for (const b of this.activeBoards()) names.delete(b.name);
    for (const n of this.store.list()) names.delete(n.folder);
    for (const name of this.store.listFolders()) {
      if (names.has(name)) this.store.replaceFolder(name, '', []);
    }
  }

  changeFolder(name, nextName, boardId = null) {
    const boards = this.activeBoards();
    const matches = boards.filter(b => b.name === name);
    const board = boardId ? this.requireBoard(boardId) : matches[0];
    if (board && board.name !== name) throw Error('Folder changed. Refresh first.');
    if (matches.length > 1 && !boardId) throw Error('Rename the duplicate board in Workspace first.');
    const next = nextName === null ? '' : String(nextName || '').trim();
    if (nextName !== null && (!next || next.length > 60)) throw Error('Enter 1 to 60 characters.');
    if (next === name) return board;
    const folders = this.store.listFolders();
    if (!name || (!board && !folders.includes(name))) throw Error('Folder not found.');
    if (next && [...folders, ...boards.map(b => b.name)].some(n => n !== name && n.toLowerCase() === next.toLowerCase())) throw Error('That name is already in use.');
    const affected = this.store.list().filter(n => {
      const it = this.data.items[n.id];
      if (it && !it.deleted && it.boardId) return it.boardId === board?.id;
      return matches.length <= 1 && n.folder === name;
    });
    if (board) {
      board.formerNames = [...new Set([...(board.formerNames || []), name])].filter(n => n !== next);
      if (next) this.updateBoard(board.id, { name: next });
      else this.deleteBoard(board.id);
    }
    this.store.replaceFolder(matches.length > 1 ? null : name, next, affected.map(n => n.id));
    return board;
  }
}
module.exports = { WorkspaceActions, defaultBoard, defaultReferBoard, defaultProperties, slugId, PROP_TYPES };
