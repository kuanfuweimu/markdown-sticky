import { decide, inform } from './decision.js';
import { resolveImageSrc } from './editors.js';

const ZOOM_MIN = 0.2;
const ZOOM_MAX = 3.0;
const SNAP_PX = 6;
const MAX_HISTORY = 40;
const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:|\[?fc|\[?fd)/i;

export function isSafePublicUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || !parsed.hostname.includes('.') || parsed.username || parsed.password) return null;
  if (PRIVATE_HOST_RE.test(parsed.hostname)) return null;
  return parsed.toString();
}

export function extractPublicUrls(text, maxCount = 6) {
  const lines = String(text || '').trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const out = [];
  const seen = new Set();
  for (const line of lines) {
    const safe = isSafePublicUrl(line);
    if (!safe) return [];
    if (!seen.has(safe)) {
      seen.add(safe);
      out.push(safe);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function fallbackUrlInfo(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^www\./i, '');
  const seg = parsed.pathname.split('/').filter(Boolean).pop();
  let title = host;
  if (seg) {
    try { title = decodeURIComponent(seg).replace(/[-_]+/g, ' ').trim().slice(0, 72) || host; }
    catch { title = seg.slice(0, 72) || host; }
  }
  return { host, title, description: url.length > 96 ? url.slice(0, 93) + '…' : url };
}

function clampZoom(z) {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number.isFinite(z) ? z : 1));
}

function resolveWheelZoomScale(e) {
  const legacy = e;
  const wy = typeof legacy.wheelDeltaY === 'number' ? -legacy.wheelDeltaY : null;
  const isWheelNotch =
    (wy !== null && Math.abs(wy) >= 99 && (wy % 120 === 0 || Number.isInteger(e.deltaY))) ||
    e.deltaMode !== 0 ||
    (Math.abs(e.deltaX) < 1 && Math.abs(e.deltaY) >= 48);
  let delta = e.deltaY;
  if (e.deltaMode === 1) delta *= 40;
  else if (e.deltaMode === 2) delta *= 800;
  const exp = isWheelNotch
    ? (wy !== null && Math.abs(wy) >= 99 ? -(wy / 120) * 0.1 : -Math.sign(delta) * Math.min(0.22, Math.abs(delta) * 0.0011))
    : -delta * 0.0085;
  const clamped = Math.max(-Math.log(1.3), Math.min(Math.log(1.3), exp));
  return Math.exp(clamped);
}

function cloneBoardState(board) {
  return {
    cards: JSON.parse(JSON.stringify(board?.cards || {})),
    lines: JSON.parse(JSON.stringify(board?.lines || {})),
  };
}

function tidyCardsLayout(cards, startX = 60, startY = 60, gap = 22, cols = 4) {
  const sorted = [...cards].sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const colCount = Math.max(1, Math.min(cols, sorted.length));
  const colHeights = new Array(colCount).fill(startY);
  const colW = 280;
  const patches = {};
  for (const card of sorted) {
    let bestCol = 0;
    for (let i = 1; i < colCount; i++) {
      if (colHeights[i] < colHeights[bestCol]) bestCol = i;
    }
    const x = Math.round(startX + bestCol * (colW + gap));
    const y = Math.round(colHeights[bestCol]);
    patches[card.id] = { x, y };
    const estH = card.h || (card.type === 'link' ? 228 : card.type === 'image' ? 220 : card.type === 'swatch' ? 128 : 160);
    colHeights[bestCol] = y + estH + gap;
  }
  return patches;
}

export class ReferCanvas {
  constructor({
    rootEl,
    viewportEl,
    worldEl,
    linesSvgEl,
    guidesSvgEl,
    marqueeEl,
    dockEl,
    zoomLabelEl,
    statusEl,
    lightboxEl,
    contextMenuEl,
    api,
    openPrompt,
    onOpenBoard,
    onMutated,
  }) {
    Object.assign(this, {
      rootEl,
      viewportEl,
      worldEl,
      linesSvgEl,
      guidesSvgEl,
      marqueeEl,
      dockEl,
      zoomLabelEl,
      statusEl,
      lightboxEl,
      contextMenuEl,
      api,
      openPrompt,
      onOpenBoard,
      onMutated,
    });
    this.board = null;
    this.allReferBoards = [];
    this.view = { x: 40, y: 40, zoom: 1 };
    this.selection = new Set();
    this.selectedLineId = null;
    this.connectMode = false;
    this.connectFromId = null;
    this.spacePressed = false;
    this.history = new Map(); // boardId -> { undo: [], redo: [] }
    this.dragState = null;
    this.cardEls = new Map();
    this.bindEvents();
  }

  draftPatches() {
    const changes = {};
    if (!this.board) return changes;
    for (const input of this.worldEl.querySelectorAll('.referNoteBody,.referNoteTitle,.referColTitle,.referImageCaption,.referTodoInput')) {
      const card = this.board.cards[input.closest('[data-card-id]')?.dataset.cardId];
      if (!card) continue;
      const key = input.matches('.referTodoInput') ? 'items' : input.matches('.referNoteBody') ? 'body'
        : input.matches('.referImageCaption') ? 'caption' : 'title';
      if (key === 'items') {
        const item = card.items.find(it => it.id === input.dataset.itemId);
        if (!item || item.text === input.value) continue;
        const patch = changes[card.id] ||= {};
        patch.items = (patch.items || card.items).map(it => it.id === item.id ? { ...it, text: input.value } : it);
      } else if (input.value !== (card[key] || '')) {
        (changes[card.id] ||= {})[key] = input.value;
      }
    }
    return changes;
  }

  canLeave() {
    const patches = this.draftPatches();
    if (!Object.keys(patches).length) return true;
    const result = this.api.referSaveDrafts?.(this.board.id, patches);
    if (!result?.ok) {
      this.setStatus(result?.error || 'Save failed. Keep this board open.');
      return false;
    }
    for (const [id, patch] of Object.entries(patches)) Object.assign(this.board.cards[id], patch);
    return true;
  }

  setData(board, allReferBoards = []) {
    if (this.board?.id === board?.id && this.board) {
      const active = this.worldEl.ownerDocument.activeElement;
      if (active && this.worldEl.contains(active) && active.matches('input:not([type="checkbox"]),textarea')) {
        if (this.pendingBlur !== active) {
          this.pendingBlur = active;
          active.addEventListener('blur', () => {
            this.pendingBlur = null;
            if (this.board?.id === board.id) this.onMutated?.();
          }, { once: true });
        }
        return;
      }
      for (const [id, patch] of Object.entries(this.draftPatches())) {
        const incoming = board.cards?.[id];
        if (!incoming || Object.keys(patch).some(key => JSON.stringify(patch[key]) !== JSON.stringify(incoming[key]))) return;
      }
    }
    const switched = this.board?.id !== board?.id;
    this.board = board ? { ...board, cards: { ...(board.cards || {}) }, lines: { ...(board.lines || {}) } } : null;
    this.allReferBoards = allReferBoards;
    if (switched) {
      this.selection.clear();
      this.selectedLineId = null;
      this.connectFromId = null;
      this.view = { x: 48, y: 48, zoom: 1 };
    } else if (this.board) {
      for (const id of [...this.selection]) {
        if (!this.board.cards[id]) this.selection.delete(id);
      }
      if (this.selectedLineId && !this.board.lines[this.selectedLineId]) this.selectedLineId = null;
    }
    this.render();
    if (switched && this.board && Object.keys(this.board.cards).length > 0) {
      requestAnimationFrame(() => this.fitToContent(false));
    }
  }

  isActive() {
    return Boolean(this.board && !this.rootEl.hidden);
  }

  getHistory(boardId) {
    if (!this.history.has(boardId)) this.history.set(boardId, { undo: [], redo: [] });
    return this.history.get(boardId);
  }

  pushUndoSnapshot() {
    if (!this.board) return;
    const h = this.getHistory(this.board.id);
    h.undo.push(cloneBoardState(this.board));
    if (h.undo.length > MAX_HISTORY) h.undo.shift();
    h.redo = [];
  }

  async undo() {
    if (!this.board) return false;
    const h = this.getHistory(this.board.id);
    if (!h.undo.length) return false;
    const prev = h.undo.pop();
    h.redo.push({ ...cloneBoardState(this.board), newChild: prev.newChild });
    await this.api.referReplaceState(this.board.id, prev);
    await this.onMutated?.();
    this.setStatus('Undone');
    return true;
  }

  async redo() {
    if (!this.board) return false;
    const h = this.getHistory(this.board.id);
    if (!h.redo.length) return false;
    const next = h.redo.pop();
    h.undo.push({ ...cloneBoardState(this.board), newChild: next.newChild });
    await this.api.referReplaceState(this.board.id, next);
    await this.onMutated?.();
    this.setStatus('Redone');
    return true;
  }

  setStatus(text) {
    if (!this.statusEl) return;
    this.statusEl.textContent = text || '';
  }

  screenToWorld(clientX, clientY) {
    const rect = this.viewportEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.view.x) / this.view.zoom,
      y: (clientY - rect.top - this.view.y) / this.view.zoom,
    };
  }

  centerWorldPoint() {
    const rect = this.viewportEl.getBoundingClientRect();
    const w = rect.width || 960;
    const h = rect.height || 640;
    return {
      x: Math.round((w / 2 - this.view.x) / this.view.zoom - 130),
      y: Math.round((h / 2 - this.view.y) / this.view.zoom - 90),
    };
  }

  applyTransform() {
    this.worldEl.style.transform = `translate(${this.view.x}px, ${this.view.y}px) scale(${this.view.zoom})`;
    if (this.zoomLabelEl) this.zoomLabelEl.textContent = `${Math.round(this.view.zoom * 100)}%`;
  }

  zoomAt(targetZoom, screenX, screenY) {
    const next = clampZoom(targetZoom);
    const ratio = next / this.view.zoom;
    this.view = {
      x: screenX - (screenX - this.view.x) * ratio,
      y: screenY - (screenY - this.view.y) * ratio,
      zoom: next,
    };
    this.applyTransform();
  }

  zoomBy(factor) {
    const rect = this.viewportEl.getBoundingClientRect();
    this.zoomAt(this.view.zoom * factor, rect.width / 2, rect.height / 2);
  }

  resetZoom() {
    const rect = this.viewportEl.getBoundingClientRect();
    this.zoomAt(1, rect.width / 2, rect.height / 2);
  }

  focusSearchCard(id) {
    const el = this.cardEls.get(id);
    if (!el || !this.board?.cards?.[id]) return;
    this.selection = new Set([id]);
    this.selectedLineId = null;
    this.renderSelectionClasses();
    const box = this.viewportEl.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    this.view.x += box.left + box.width / 2 - r.left - r.width / 2;
    this.view.y += box.top + box.height / 2 - r.top - r.height / 2;
    this.applyTransform();
  }

  fitToContent(allowZoomIn = true) {
    if (!this.board) return;
    const freeCards = Object.values(this.board.cards).filter(c => c && !c.columnId);
    if (!freeCards.length) {
      this.view = { x: 48, y: 48, zoom: 1 };
      this.applyTransform();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of freeCards) {
      const el = this.cardEls.get(c.id);
      const cw = c.w || 260;
      const ch = c.h || (el ? el.offsetHeight : 180) || 180;
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + cw);
      maxY = Math.max(maxY, c.y + ch);
    }
    const rect = this.viewportEl.getBoundingClientRect();
    const vw = Math.max(320, rect.width || 960) - 96;
    const vh = Math.max(240, rect.height || 640) - 96;
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const maxZ = allowZoomIn ? 1.2 : 1.0;
    const z = clampZoom(Math.min(vw / bw, vh / bh, maxZ));
    this.view = {
      zoom: z,
      x: Math.round((rect.width || 960) / 2 - ((minX + maxX) / 2) * z),
      y: Math.round((rect.height || 640) / 2 - ((minY + maxY) / 2) * z),
    };
    this.applyTransform();
  }

  setConnectMode(enabled) {
    this.connectMode = Boolean(enabled);
    if (!this.connectMode) this.connectFromId = null;
    this.rootEl.classList.toggle('connect-mode', this.connectMode);
    this.dockEl?.querySelector('[data-refer-tool="line"]')?.classList.toggle('active', this.connectMode);
    this.setStatus(this.connectMode ? 'Line mode / Click source card then target card (Esc to exit)' : '');
    this.renderSelectionClasses();
  }

  async addToolCard(kind, at = null) {
    if (!this.board) return;
    const pt = at || this.centerWorldPoint();
    if (kind === 'line') {
      this.setConnectMode(!this.connectMode);
      return;
    }
    if (kind === 'tidy') {
      await this.tidySelection();
      return;
    }
    if (kind === 'image') {
      const picked = await this.api.pickImage?.();
      if (!picked?.length) return;
      this.pushUndoSnapshot();
      const createdIds = [];
      for (let i = 0; i < picked.length; i++) {
        const card = await this.api.referCreateCard(this.board.id, {
          type: 'image',
          x: pt.x + (i % 3) * 284,
          y: pt.y + Math.floor(i / 3) * 240,
          w: 264,
          src: picked[i].src,
          caption: '',
        });
        createdIds.push(card.id);
      }
      this.selection = new Set(createdIds);
      await this.onMutated?.();
      return;
    }
    if (kind === 'link') {
      const raw = await this.openPrompt({
        title: 'Add Reference Link',
        label: 'URL',
        placeholder: 'https://…',
        confirmLabel: 'Add Link',
      });
      if (!raw) return;
      const safe = isSafePublicUrl(raw);
      if (!safe) {
        this.setStatus('Enter a valid public http(s) URL');
        return;
      }
      await this.addLinkCards([safe], pt);
      return;
    }
    if (kind === 'board') {
      const name = await this.openPrompt({
        title: 'New Sub-board',
        label: 'Board name',
        placeholder: 'e.g. Lighting Refs, Typography, Storyboard',
        confirmLabel: 'Create Board',
      });
      if (!name) return;
      this.pushUndoSnapshot();
      const before = this.getHistory(this.board.id).undo.at(-1);
      const card = await this.api.referCreateCard(this.board.id, {
        type: 'board',
        x: pt.x,
        y: pt.y,
        title: name,
        icon: '◫',
      });
      before.newChild = card.targetBoardId;
      this.selection = new Set([card.id]);
      await this.onMutated?.();
      return;
    }
    if (kind === 'swatch') {
      const raw = await this.openPrompt({
        title: 'Add Color Swatch',
        label: 'HEX Color',
        placeholder: '#A581FF',
        defaultValue: '#A581FF',
        confirmLabel: 'Add Swatch',
      });
      if (!raw) return;
      const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim()) ? raw.trim().toUpperCase() : '#A581FF';
      this.pushUndoSnapshot();
      const card = await this.api.referCreateCard(this.board.id, {
        type: 'swatch',
        x: pt.x,
        y: pt.y,
        hex,
        label: hex,
      });
      this.selection = new Set([card.id]);
      await this.onMutated?.();
      return;
    }

    this.pushUndoSnapshot();
    const spec =
      kind === 'column'
        ? { type: 'column', x: pt.x, y: pt.y, title: 'Column', w: 288 }
        : kind === 'todo'
          ? { type: 'todo', x: pt.x, y: pt.y, title: 'To-do', items: [{ id: `td-${Date.now()}`, text: '', done: false }] }
          : { type: 'note', x: pt.x, y: pt.y, title: '', body: '' };
    const card = await this.api.referCreateCard(this.board.id, spec);
    this.selection = new Set([card.id]);
    await this.onMutated?.();
    if (kind === 'note') {
      requestAnimationFrame(() => {
        this.cardEls.get(card.id)?.querySelector('.referNoteBody')?.focus();
      });
    } else if (kind === 'todo') {
      requestAnimationFrame(() => {
        this.cardEls.get(card.id)?.querySelector('.referTodoInput')?.focus();
      });
    }
  }

  async addLinkCards(urls, at = null) {
    if (!this.board || !urls.length) return;
    const pt = at || this.centerWorldPoint();
    this.pushUndoSnapshot();
    const created = [], boardId = this.board.id;
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      const info = fallbackUrlInfo(url);
      const card = await this.api.referCreateCard(boardId, {
        type: 'link',
        x: pt.x + i * 320,
        y: pt.y,
        w: 300,
        url,
        host: info.host,
        title: info.title,
        description: info.description,
        status: 'loading',
      });
      created.push({ cardId: card.id, url, host: info.host });
    }
    this.selection = new Set(created.map(c => c.cardId));
    await this.onMutated?.();
    this.setStatus(`Fetching preview for ${created.length} link${created.length > 1 ? 's' : ''}…`);

    for (const item of created) this.refreshLink(boardId, item.cardId, item.url).catch(err => this.setStatus(err.message));
  }

  async refreshLink(boardId, cardId, url) {
    const safe = isSafePublicUrl(url);
    if (!safe) throw Error('Enter a public HTTP or HTTPS URL.');
    const result = await this.api.fetchLinkPreview(safe).catch(() => null);
    const info = fallbackUrlInfo(safe);
    const preview = result?.ok && result.preview;
    const patch = preview ? {
      status: 'ready', host: preview.host || info.host, siteName: preview.siteName || '',
      title: preview.title || info.title, description: preview.description || '', imageSrc: preview.imageSrc || preview.imageDataUrl || '',
    } : { status: 'fallback' };
    await this.api.referUpdateCards(boardId, { [cardId]: { ...patch, expectedUrl: url } });
    await this.onMutated?.();
    if (this.board?.id === boardId) this.setStatus(preview ? '' : 'Preview unavailable. Use Retry preview to try again.');
  }

  async changeLink(card) {
    const boardId = this.board.id;
    const raw = await decide('Edit link URL', { input: card.url, limit: 2048, accept: 'Save' });
    if (!raw || this.board?.id !== boardId) return;
    const url = isSafePublicUrl(raw);
    if (!url) throw Error('Enter a public HTTP or HTTPS URL.');
    this.pushUndoSnapshot();
    const info = fallbackUrlInfo(url);
    await this.api.referUpdateCards(boardId, { [card.id]: { url, expectedUrl: card.url, host: info.host,
      title: info.title, status: 'loading', description: '', siteName: '', imageSrc: '' } });
    await this.onMutated?.();
    await this.refreshLink(boardId, card.id, url);
  }

  async importImageFiles(files, at = null) {
    if (!this.board || !files.length) return;
    const pt = at || this.centerWorldPoint();
    this.pushUndoSnapshot();
    const created = [];
    let idx = 0;
    for (const file of files) {
      if (!file.type?.startsWith('image/')) continue;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await this.api.saveImage({ bytes, mime: file.type, name: file.name || 'image.png' });
      const card = await this.api.referCreateCard(this.board.id, {
        type: 'image',
        x: pt.x + (idx % 3) * 284,
        y: pt.y + Math.floor(idx / 3) * 240,
        w: 264,
        src: saved.src,
        caption: '',
      });
      created.push(card.id);
      idx++;
    }
    if (created.length) {
      this.selection = new Set(created);
      await this.onMutated?.();
    }
  }

  async tidySelection() {
    if (!this.board) return;
    const targets = this.selection.size > 1
      ? [...this.selection].map(id => this.board.cards[id]).filter(c => c && !c.columnId)
      : Object.values(this.board.cards).filter(c => c && !c.columnId);
    if (targets.length < 2) return;
    this.pushUndoSnapshot();
    const minX = Math.min(...targets.map(c => c.x));
    const minY = Math.min(...targets.map(c => c.y));
    const patches = tidyCardsLayout(targets, minX, minY, 22, Math.min(4, targets.length));
    await this.api.referUpdateCards(this.board.id, patches);
    await this.onMutated?.();
    this.setStatus(`Tidied ${targets.length} cards`);
  }

  async deleteSelection() {
    if (!this.board) return;
    if (this.selectedLineId) {
      this.pushUndoSnapshot();
      await this.api.referDeleteLine(this.board.id, this.selectedLineId);
      this.selectedLineId = null;
      await this.onMutated?.();
      return;
    }
    if (!this.selection.size) return;
    this.pushUndoSnapshot();
    await this.api.referDeleteCards(this.board.id, [...this.selection]);
    this.selection.clear();
    await this.onMutated?.();
  }

  async duplicateSelection() {
    if (!this.board || !this.selection.size) return;
    this.pushUndoSnapshot();
    const clones = await this.api.referDuplicateCards(this.board.id, [...this.selection], { dx: 28, dy: 28 });
    if (clones?.length) this.selection = new Set(clones.map(c => c.id));
    await this.onMutated?.();
  }

  openLightbox(src, caption = '') {
    if (!this.lightboxEl || !src) return;
    const img = this.lightboxEl.querySelector('img');
    const cap = this.lightboxEl.querySelector('.referLightboxCaption');
    if (img) img.src = resolveImageSrc(src);
    if (cap) cap.textContent = caption || '';
    this.lightboxEl.hidden = false;
  }

  closeLightbox() {
    if (this.lightboxEl) this.lightboxEl.hidden = true;
  }

  hideContextMenu() {
    if (this.contextMenuEl) this.contextMenuEl.hidden = true;
  }

  showContextMenu(clientX, clientY, card = null) {
    if (!this.contextMenuEl) return;
    const items = [];
    if (card) {
      const boardId = this.board.id;
      items.push({ label: 'Card color', run: async () => {
        const tint = await decide('Card color', { options: [['clear','Default'], ['#bd8e58','Amber'], ['#8b82bb','Violet'], ['#6b9c7a','Green'], ['#b96872','Rose']], accept: 'Apply' });
        if (!tint || this.board?.id !== boardId) return;
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(boardId, { [card.id]: { tint: tint === 'clear' ? '' : tint } });
        await this.onMutated?.();
      } });
      if (card.type === 'link') {
        items.push({ label: 'Edit URL', run: () => this.changeLink(card) });
        items.push({ label: 'Retry preview', run: () => this.refreshLink(boardId, card.id, card.url) });
      }
      if (card.type === 'link' && isSafePublicUrl(card.url)) {
        items.push({ label: 'Open Link', run: () => this.api.external?.(card.url) });
      }
      if (card.type === 'board' && card.targetBoardId) {
        items.push({ label: 'Open Board', run: () => this.onOpenBoard?.(card.targetBoardId) });
      }
      if (card.type === 'image' && card.src) {
        items.push({ label: 'Preview Full Size', run: () => this.openLightbox(card.src, card.caption) });
      }
      if (card.type !== 'board') {
        items.push({ label: 'Duplicate (Ctrl+D)', run: () => this.duplicateSelection() });
      }
      items.push({
        label: 'Bring to Front',
        run: async () => {
          const maxZ = Object.values(this.board.cards).reduce((m, c) => Math.max(m, c?.z || 0), 0);
          this.pushUndoSnapshot();
          await this.api.referUpdateCards(this.board.id, { [card.id]: { z: maxZ + 1 } });
          await this.onMutated?.();
        },
      });
      if (card.columnId) {
        items.push({
          label: 'Move Out of Column',
          run: async () => {
            const col = this.board.cards[card.columnId];
            this.pushUndoSnapshot();
            await this.api.referMoveToColumn(this.board.id, {
              cardId: card.id,
              columnId: null,
              x: (col?.x ?? 80) + (col?.w ?? 288) + 28,
              y: col?.y ?? 80,
            });
            await this.onMutated?.();
          },
        });
      }
      if (this.selection.size > 1) {
        items.push({ label: 'Tidy Selected Grid', run: () => this.tidySelection() });
      }
      items.push({ label: 'Delete (Del)', danger: true, run: () => this.deleteSelection() });
    } else {
      const worldPt = this.screenToWorld(clientX, clientY);
      items.push({ label: 'New Note Here', run: () => this.addToolCard('note', worldPt) });
      items.push({ label: 'Add Link Here', run: () => this.addToolCard('link', worldPt) });
      items.push({ label: 'Add Column Here', run: () => this.addToolCard('column', worldPt) });
      items.push({ label: 'Add Sub-board Here', run: () => this.addToolCard('board', worldPt) });
      items.push({ label: 'Tidy All into Grid', run: () => this.tidySelection() });
      items.push({ label: 'Fit Canvas', run: () => this.fitToContent(true) });
    }
    this.contextMenuEl.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `referCtxItem${item.danger ? ' danger' : ''}`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.hideContextMenu();
        Promise.resolve().then(item.run).catch(err => inform(err.message));
      });
      this.contextMenuEl.appendChild(btn);
    }
    this.contextMenuEl.hidden = false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(clientX, Math.max(8, vw - 196));
    const top = Math.min(clientY, Math.max(8, vh - items.length * 34 - 16));
    this.contextMenuEl.style.left = `${left}px`;
    this.contextMenuEl.style.top = `${top}px`;
  }

  renderSelectionClasses() {
    for (const [id, el] of this.cardEls.entries()) {
      el.classList.toggle('selected', this.selection.has(id));
      el.classList.toggle('connect-source', this.connectFromId === id);
    }
    this.renderLines();
  }

  getCardWorldRect(cardId) {
    const c = this.board?.cards?.[cardId];
    if (!c) return null;
    const el = this.cardEls.get(cardId);
    if (c.columnId && this.board.cards[c.columnId] && el) {
      const col = this.board.cards[c.columnId];
      const colEl = this.cardEls.get(c.columnId);
      if (colEl) {
        const er = el.getBoundingClientRect();
        const cr = colEl.getBoundingClientRect();
        return {
          x: col.x + (er.left - cr.left) / this.view.zoom,
          y: col.y + (er.top - cr.top) / this.view.zoom,
          w: er.width / this.view.zoom,
          h: er.height / this.view.zoom,
        };
      }
    }
    return {
      x: c.x,
      y: c.y,
      w: c.w || (el ? el.offsetWidth : 260),
      h: c.h || (el ? el.offsetHeight : 160),
    };
  }

  renderLines() {
    if (!this.linesSvgEl || !this.board) return;
    this.linesSvgEl.innerHTML = `
      <defs>
        <marker id="referArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor"></path>
        </marker>
      </defs>
    `;
    const lines = Object.values(this.board.lines || {});
    for (const line of lines) {
      const a = this.getCardWorldRect(line.fromId);
      const b = this.getCardWorldRect(line.toId);
      if (!a || !b) continue;
      const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
      const bx = b.x + b.w / 2, by = b.y + b.h / 2;
      const dx = bx - ax, dy = by - ay;
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const curve = Math.min(80, Math.hypot(dx, dy) * 0.22);
      const cx = mx - (dy / Math.max(1, Math.hypot(dx, dy))) * curve * 0.25;
      const cy = my + (dx / Math.max(1, Math.hypot(dx, dy))) * curve * 0.25;

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', `referLineGroup${this.selectedLineId === line.id ? ' selected' : ''}`);
      const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      hit.setAttribute('d', `M ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`);
      hit.setAttribute('class', 'referLineHit');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`);
      path.setAttribute('class', `referLinePath${line.style === 'dashed' ? ' dashed' : ''}`);
      path.setAttribute('marker-end', 'url(#referArrow)');
      g.appendChild(hit);
      g.appendChild(path);

      if (line.label) {
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', String(cx));
        text.setAttribute('y', String(cy - 6));
        text.setAttribute('class', 'referLineLabel');
        text.setAttribute('text-anchor', 'middle');
        text.textContent = line.label;
        g.appendChild(text);
      }

      const hint = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      hint.textContent = 'Double-click to edit label / Right-click for line style';
      g.append(hint);
      g.addEventListener('pointerdown', e => {
        e.stopPropagation();
        this.selection.clear();
        this.selectedLineId = line.id;
        this.renderSelectionClasses();
      });
      g.addEventListener('contextmenu', async e => {
        e.stopPropagation();
        e.preventDefault();
        const boardId = this.board.id;
        const style = await decide('Connection style', { input: line.style || 'solid', options: [['solid','Solid'], ['dashed','Dashed']], accept: 'Apply' });
        if (!style || this.board?.id !== boardId) return;
        this.pushUndoSnapshot();
        await this.api.referUpdateLine(boardId, line.id, { style });
        await this.onMutated?.();
      });
      g.addEventListener('dblclick', async e => {
        e.stopPropagation();
        const label = await this.openPrompt({
          title: 'Line Label',
          label: 'Label (optional)',
          allowEmpty: true,
          defaultValue: line.label || '',
          confirmLabel: 'Save',
        });
        if (label !== null) {
          this.pushUndoSnapshot();
          await this.api.referUpdateLine(this.board.id, line.id, { label });
          await this.onMutated?.();
        }
      });
      this.linesSvgEl.appendChild(g);
    }
  }

  renderSnapGuides(guides = []) {
    if (!this.guidesSvgEl) return;
    this.guidesSvgEl.innerHTML = '';
    for (const g of guides) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('class', 'referSnapGuide');
      if (g.orientation === 'v') {
        line.setAttribute('x1', String(g.pos));
        line.setAttribute('x2', String(g.pos));
        line.setAttribute('y1', String(g.from));
        line.setAttribute('y2', String(g.to));
      } else {
        line.setAttribute('y1', String(g.pos));
        line.setAttribute('y2', String(g.pos));
        line.setAttribute('x1', String(g.from));
        line.setAttribute('x2', String(g.to));
      }
      this.guidesSvgEl.appendChild(line);
    }
  }

  saveTodoItems(cardId, nextItems, focusIndex = null) {
    const card = this.board?.cards[cardId], el = this.cardEls.get(cardId);
    if (!card || !el) return false;
    if (nextItems.length > 200) { this.setStatus('This list already has 200 tasks.'); return false; }
    const result = this.api.referSaveDrafts(this.board.id, { [cardId]: { items: nextItems } });
    if (!result?.ok) { this.setStatus(result?.error || 'Could not save tasks.'); return false; }
    this.pushUndoSnapshot();
    // Commit the current list before the next action can read a stale closure.
    card.items.splice(0, card.items.length, ...nextItems);
    if (focusIndex != null) {
      const replacement = this.buildCardEl(card, !!card.columnId);
      el.replaceWith(replacement);
      replacement.querySelectorAll('.referTodoInput')[focusIndex]?.focus({ preventScroll: true });
      this.renderLines();
    } else {
      const doneCount = nextItems.filter(it => it.done).length;
      const badge = el.querySelector('.referTodoBadge');
      if (badge) {
        const allDone = nextItems.length > 0 && doneCount === nextItems.length;
        badge.classList.toggle('done', allDone);
        badge.textContent = allDone ? '✓' : `${doneCount}/${nextItems.length}`;
      }
      el.querySelectorAll('.referTodoRow').forEach((row, idx) => {
        if (nextItems[idx]) row.classList.toggle('checked', !!nextItems[idx].done);
      });
    }
    this.onMutated?.();
    return true;
  }

  buildCardEl(card, inColumn = false) {
    const el = document.createElement('article');
    el.className = `referCard referType-${card.type}${inColumn ? ' in-column' : ''}${this.selection.has(card.id) ? ' selected' : ''}${this.connectFromId === card.id ? ' connect-source' : ''}`;
    el.dataset.cardId = card.id;
    if (!inColumn) {
      el.style.left = `${card.x}px`;
      el.style.top = `${card.y}px`;
      el.style.width = `${card.w}px`;
      if (card.h) el.style.height = `${card.h}px`;
      el.style.zIndex = String(card.z || 1);
    }
    if (card.tint) el.style.setProperty('--card-tint', card.tint);

    if (card.type === 'note') {
      const title = document.createElement('input');
      title.className = 'referNoteTitle';
      title.type = 'text';
      title.placeholder = 'Heading…';
      title.value = card.title || '';
      title.addEventListener('pointerdown', e => e.stopPropagation());
      title.addEventListener('change', async () => {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { title: title.value } });
        await this.onMutated?.();
      });

      const body = document.createElement('textarea');
      body.className = 'referNoteBody';
      body.placeholder = 'Write a note…';
      body.rows = 3;
      body.value = card.body || '';
      const autoGrow = () => {
        if (!card.h) {
          body.style.height = 'auto';
          body.style.height = `${Math.max(54, body.scrollHeight)}px`;
        }
      };
      body.addEventListener('pointerdown', e => e.stopPropagation());
      body.addEventListener('input', autoGrow);
      body.addEventListener('change', async () => {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { body: body.value } });
        await this.onMutated?.();
      });
      el.appendChild(title);
      el.appendChild(body);
      requestAnimationFrame(autoGrow);
    } else if (card.type === 'link') {
      // Atomic non-editable bookmark card: click/drag moves the whole card, double-click opens URL.
      const cover = document.createElement('div');
      cover.className = 'referLinkCover';
      if (card.imageSrc) {
        const img = document.createElement('img');
        img.src = resolveImageSrc(card.imageSrc);
        img.alt = '';
        img.draggable = false;
        cover.appendChild(img);
      } else {
        const badge = document.createElement('span');
        badge.className = 'referLinkPlaceholder';
        badge.textContent = card.status === 'loading' ? 'Loading preview…' : (card.host || 'Link');
        cover.appendChild(badge);
      }
      const meta = document.createElement('div');
      meta.className = 'referLinkMeta';
      meta.innerHTML = `
        <div class="referLinkHost"></div>
        <div class="referLinkTitle"></div>
        <div class="referLinkDesc"></div>
      `;
      meta.querySelector('.referLinkHost').textContent = card.host || card.url || '';
      meta.querySelector('.referLinkTitle').textContent = card.title || card.host || card.url || 'Link';
      meta.querySelector('.referLinkDesc').textContent = card.description || card.url || '';
      el.appendChild(cover);
      el.appendChild(meta);
      el.addEventListener('dblclick', e => {
        e.stopPropagation();
        if (isSafePublicUrl(card.url)) this.api.external?.(card.url);
      });
    } else if (card.type === 'image') {
      const imgWrap = document.createElement('div');
      imgWrap.className = 'referImageWrap';
      const img = document.createElement('img');
      img.src = resolveImageSrc(card.src);
      img.alt = card.caption || '';
      img.draggable = false;
      img.addEventListener('load', () => {
        if (!card.naturalW && img.naturalWidth > 0) {
          this.api.referUpdateCards(this.board.id, {
            [card.id]: { naturalW: img.naturalWidth, naturalH: img.naturalHeight },
          }).catch(() => {});
        }
      });
      imgWrap.appendChild(img);
      el.appendChild(imgWrap);

      const cap = document.createElement('input');
      cap.className = 'referImageCaption';
      cap.type = 'text';
      cap.placeholder = 'Add caption…';
      cap.value = card.caption || '';
      cap.addEventListener('pointerdown', e => e.stopPropagation());
      cap.addEventListener('change', async () => {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { caption: cap.value } });
        await this.onMutated?.();
      });
      el.appendChild(cap);
      imgWrap.addEventListener('dblclick', e => {
        e.stopPropagation();
        this.openLightbox(card.src, card.caption);
      });
    } else if (card.type === 'todo') {
      const head = document.createElement('div');
      head.className = 'referTodoHead';
      const title = document.createElement('input');
      title.className = 'referNoteTitle';
      title.type = 'text';
      title.value = card.title || '';
      title.placeholder = 'To-do';
      title.addEventListener('pointerdown', e => e.stopPropagation());
      title.addEventListener('change', async () => {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { title: title.value } });
        await this.onMutated?.();
      });
      const items = Array.isArray(card.items) ? card.items : [];
      const doneCount = items.filter(it => it.done).length;
      const badge = document.createElement('span');
      badge.className = `referTodoBadge${items.length && doneCount === items.length ? ' done' : ''}`;
      badge.textContent = items.length && doneCount === items.length ? '✓' : `${doneCount}/${items.length}`;
      head.appendChild(title);
      head.appendChild(badge);
      el.appendChild(head);

      const list = document.createElement('div');
      list.className = 'referTodoList';
      const saveItems = (nextItems, focusIndex) => {
        if (el.isConnected && this.cardEls.get(card.id) === el) this.saveTodoItems(card.id, nextItems, focusIndex);
      };
      items.forEach((it, idx) => {
        const row = document.createElement('div');
        row.className = `referTodoRow${it.done ? ' checked' : ''}`;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!it.done;
        cb.addEventListener('pointerdown', e => e.stopPropagation());
        cb.addEventListener('change', () => {
          const next = items.map((x, k) => (k === idx ? { ...x, done: cb.checked } : x));
          saveItems(next);
        });
        const txt = document.createElement('input');
        txt.type = 'text';
        txt.className = 'referTodoInput';
        txt.dataset.itemId = it.id;
        txt.maxLength = 400;
        txt.placeholder = 'Task…';
        txt.value = it.text || '';
        txt.addEventListener('pointerdown', e => e.stopPropagation());
        txt.addEventListener('change', () => {
          const next = items.map((x, k) => (k === idx ? { ...x, text: txt.value } : x));
          saveItems(next);
        });
        txt.addEventListener('keydown', e => {
          if (e.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            const next = [...items.map((x, k) => (k === idx ? { ...x, text: txt.value } : x))];
            next.splice(idx + 1, 0, { id: `td-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, text: '', done: false });
            saveItems(next, idx + 1);
          } else if (e.key === 'Backspace' && !txt.value && items.length > 1) {
            e.preventDefault();
            saveItems(items.filter((_, k) => k !== idx), Math.max(0, idx - 1));
          }
        });
        row.appendChild(cb);
        row.appendChild(txt);
        list.appendChild(row);
      });
      el.appendChild(list);

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'referTodoAdd';
      addBtn.textContent = '＋ Add item';
      addBtn.addEventListener('pointerdown', e => e.stopPropagation());
      addBtn.addEventListener('click', () => {
        saveItems([...items, { id: `td-${Date.now()}`, text: '', done: false }], items.length);
      });
      el.appendChild(addBtn);
    } else if (card.type === 'swatch') {
      const well = document.createElement('div');
      well.className = 'referSwatchWell';
      well.style.background = card.hex || '#A581FF';
      const foot = document.createElement('div');
      foot.className = 'referSwatchFoot';
      const hexBtn = document.createElement('button');
      hexBtn.type = 'button';
      hexBtn.className = 'referSwatchHex';
      hexBtn.textContent = card.hex || '#A581FF';
      hexBtn.title = 'Click to copy HEX';
      hexBtn.addEventListener('pointerdown', e => e.stopPropagation());
      hexBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(card.hex || '#A581FF').catch(() => {});
        this.setStatus(`Copied ${card.hex}`);
      });
      const colorPick = document.createElement('input');
      colorPick.type = 'color';
      colorPick.className = 'referSwatchPicker';
      colorPick.value = card.hex || '#A581FF';
      colorPick.title = 'Change swatch color';
      colorPick.addEventListener('pointerdown', e => e.stopPropagation());
      colorPick.addEventListener('change', async () => {
        const hex = colorPick.value.toUpperCase();
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { hex, label: hex } });
        await this.onMutated?.();
      });
      foot.appendChild(hexBtn);
      foot.appendChild(colorPick);
      el.appendChild(well);
      el.appendChild(foot);
    } else if (card.type === 'board') {
      const target = this.allReferBoards.find(b => b.id === card.targetBoardId);
      const count = target ? Object.keys(target.cards || {}).length : 0;
      const icon = document.createElement('div');
      icon.className = 'referSubBoardIcon';
      icon.textContent = card.icon || '◫';
      const meta = document.createElement('div');
      meta.className = 'referSubBoardMeta';
      const title = document.createElement('div');
      title.className = 'referSubBoardTitle';
      title.textContent = target?.name || card.title || 'Board';
      const sub = document.createElement('div');
      sub.className = 'referSubBoardCount';
      sub.textContent = `${count} card${count === 1 ? '' : 's'}`;
      meta.appendChild(title);
      meta.appendChild(sub);
      el.appendChild(icon);
      el.appendChild(meta);
      el.addEventListener('dblclick', e => {
        e.stopPropagation();
        if (card.targetBoardId) this.onOpenBoard?.(card.targetBoardId);
      });
    } else if (card.type === 'column') {
      const head = document.createElement('div');
      head.className = 'referColHead';
      const title = document.createElement('input');
      title.className = 'referColTitle';
      title.type = 'text';
      title.value = card.title || '';
      title.placeholder = 'Column';
      title.placeholder = 'Column title…';
      title.addEventListener('pointerdown', e => e.stopPropagation());
      title.addEventListener('change', async () => {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, { [card.id]: { title: title.value } });
        await this.onMutated?.();
      });
      const count = document.createElement('span');
      count.className = 'referColCount';
      const childIds = (card.cardIds || []).filter(cid => this.board.cards[cid]);
      count.textContent = String(childIds.length);
      head.appendChild(title);
      head.appendChild(count);
      el.appendChild(head);

      const body = document.createElement('div');
      body.className = 'referColBody';
      body.dataset.columnId = card.id;
      if (!childIds.length) {
        const empty = document.createElement('div');
        empty.className = 'referColEmpty';
        empty.textContent = 'Drag cards here';
        body.appendChild(empty);
      } else {
        for (const cid of childIds) {
          const child = this.board.cards[cid];
          if (!child) continue;
          const childEl = this.buildCardEl(child, true);
          body.appendChild(childEl);
        }
      }
      el.appendChild(body);
    }

    if (!inColumn && card.type !== 'board') {
      const resizer = document.createElement('div');
      resizer.className = 'referResizeHandle';
      resizer.title = 'Drag to resize';
      resizer.addEventListener('pointerdown', e => this.startResize(e, card));
      el.appendChild(resizer);
    }

    el.addEventListener('pointerdown', e => this.onCardPointerDown(e, card));
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.selection.has(card.id)) {
        this.selection = new Set([card.id]);
        this.selectedLineId = null;
        this.renderSelectionClasses();
      }
      this.showContextMenu(e.clientX, e.clientY, card);
    });

    this.cardEls.set(card.id, el);
    return el;
  }

  render() {
    this.cardEls.clear();
    if (!this.board) {
      this.worldEl.querySelectorAll('.referCard').forEach(n => n.remove());
      this.renderLines();
      return;
    }
    // Preserve SVG layers inside worldEl while replacing cards
    this.worldEl.querySelectorAll('.referCard').forEach(n => n.remove());
    const freeCards = Object.values(this.board.cards)
      .filter(c => c && !c.columnId)
      .sort((a, b) => (a.z || 0) - (b.z || 0));

    for (const card of freeCards) {
      const el = this.buildCardEl(card, false);
      this.worldEl.appendChild(el);
    }
    this.applyTransform();
    requestAnimationFrame(() => this.renderLines());
  }

  onCardPointerDown(e, card) {
    if (e.button !== 0) return;
    if (this.spacePressed) return;
    e.stopPropagation();
    this.hideContextMenu();

    if (this.connectMode) {
      if (!this.connectFromId) {
        this.connectFromId = card.id;
        this.setStatus('Click target card to connect…');
        this.renderSelectionClasses();
      } else if (this.connectFromId === card.id) {
        this.connectFromId = null;
        this.renderSelectionClasses();
      } else {
        const fromId = this.connectFromId;
        this.connectFromId = null;
        this.pushUndoSnapshot();
        this.api.referCreateLine(this.board.id, { fromId, toId: card.id }).then(async () => {
          await this.onMutated?.();
          this.setStatus('Connected');
        }).catch(() => {});
      }
      return;
    }

    this.selectedLineId = null;
    if (e.shiftKey) {
      if (this.selection.has(card.id)) this.selection.delete(card.id);
      else this.selection.add(card.id);
    } else if (!this.selection.has(card.id)) {
      this.selection = new Set([card.id]);
    }
    this.renderSelectionClasses();

    const dragIds = [...this.selection].filter(id => this.board.cards[id]);
    const origins = {};
    for (const id of dragIds) {
      const r = this.getCardWorldRect(id);
      origins[id] = { x: r?.x ?? this.board.cards[id].x, y: r?.y ?? this.board.cards[id].y, columnId: this.board.cards[id].columnId };
    }
    this.dragState = {
      kind: 'move',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
      primaryId: card.id,
      ids: dragIds,
      origins,
      lastPatches: {},
      hoverColumnId: null,
    };
    this.viewportEl.setPointerCapture?.(e.pointerId);
  }

  startResize(e, card) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = this.cardEls.get(card.id);
    const startW = card.w || (el ? el.offsetWidth : 260);
    const startH = card.h || (el ? el.offsetHeight : 180);
    this.dragState = {
      kind: 'resize',
      pointerId: e.pointerId,
      cardId: card.id,
      cardType: card.type,
      aspect: card.type === 'image' && card.naturalW > 0 && card.naturalH > 0 ? card.naturalW / card.naturalH : null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startW,
      startH,
      nextW: startW,
      nextH: card.h,
      moved: false,
    };
    this.viewportEl.setPointerCapture?.(e.pointerId);
  }

  computeSnap(primaryId, rawX, rawY, movingSet) {
    const rect = this.getCardWorldRect(primaryId);
    const w = rect?.w || 260;
    const h = rect?.h || 160;
    const others = Object.values(this.board.cards).filter(c => c && !c.columnId && !movingSet.has(c.id));
    let bestDx = 0, bestDy = 0;
    let minDistX = SNAP_PX + 1, minDistY = SNAP_PX + 1;
    const guides = [];

    const myXs = [rawX, rawX + w / 2, rawX + w];
    const myYs = [rawY, rawY + h / 2, rawY + h];
    let snapX = null, snapY = null;

    for (const o of others) {
      const or = this.getCardWorldRect(o.id);
      if (!or) continue;
      const oXs = [or.x, or.x + or.w / 2, or.x + or.w];
      const oYs = [or.y, or.y + or.h / 2, or.y + or.h];
      for (const mx of myXs) {
        for (const ox of oXs) {
          const d = Math.abs(ox - mx);
          if (d < minDistX) {
            minDistX = d;
            bestDx = ox - mx;
            snapX = { pos: ox, from: Math.min(rawY, or.y) - 24, to: Math.max(rawY + h, or.y + or.h) + 24 };
          }
        }
      }
      for (const my of myYs) {
        for (const oy of oYs) {
          const d = Math.abs(oy - my);
          if (d < minDistY) {
            minDistY = d;
            bestDy = oy - my;
            snapY = { pos: oy, from: Math.min(rawX, or.x) - 24, to: Math.max(rawX + w, or.x + or.w) + 24 };
          }
        }
      }
    }
    if (snapX && minDistX <= SNAP_PX) guides.push({ orientation: 'v', ...snapX });
    else bestDx = 0;
    if (snapY && minDistY <= SNAP_PX) guides.push({ orientation: 'h', ...snapY });
    else bestDy = 0;
    return { dx: bestDx, dy: bestDy, guides };
  }

  insertionIndex(columnId, cardId, clientY) {
    const ids = (this.board.cards[columnId]?.cardIds || []).filter(id => id !== cardId);
    const index = ids.findIndex(id => {
      const rect = this.cardEls.get(id)?.getBoundingClientRect();
      return rect && clientY < rect.top + rect.height / 2;
    });
    return index < 0 ? ids.length : index;
  }

  findColumnAtPoint(clientX, clientY, excludeIds) {
    for (const card of Object.values(this.board?.cards || {})) {
      if (!card || card.type !== 'column' || excludeIds.has(card.id)) continue;
      const el = this.cardEls.get(card.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return card.id;
      }
    }
    return null;
  }

  bindEvents() {
    this.dockEl?.addEventListener('click', e => {
      const btn = e.target?.closest?.('[data-refer-tool]');
      if (!btn) return;
      this.addToolCard(btn.dataset.referTool);
    });

    this.viewportEl.addEventListener('wheel', e => {
      if (!this.isActive()) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = this.viewportEl.getBoundingClientRect();
        const scale = resolveWheelZoomScale(e);
        this.zoomAt(this.view.zoom * scale, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const dx = e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY) ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY) ? 0 : e.deltaY;
        this.view.x -= dx;
        this.view.y -= dy;
        this.applyTransform();
      }
    }, { passive: false });

    this.viewportEl.addEventListener('pointerdown', e => {
      if (!this.isActive()) return;
      this.hideContextMenu();
      if (e.button === 1 || (e.button === 0 && this.spacePressed)) {
        e.preventDefault();
        this.dragState = {
          kind: 'pan',
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startX: this.view.x,
          startY: this.view.y,
        };
        this.viewportEl.classList.add('panning');
        this.viewportEl.setPointerCapture?.(e.pointerId);
        return;
      }
      if (e.button !== 0) return;
      if (!e.shiftKey) {
        this.selection.clear();
        this.selectedLineId = null;
        this.connectFromId = null;
        this.renderSelectionClasses();
      }
      this.dragState = {
        kind: 'marquee',
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      this.viewportEl.setPointerCapture?.(e.pointerId);
    });

    this.viewportEl.addEventListener('dblclick', e => {
      if (!this.isActive()) return;
      if (e.target !== this.viewportEl && e.target !== this.worldEl) return;
      const pt = this.screenToWorld(e.clientX, e.clientY);
      this.addToolCard('note', { x: Math.round(pt.x - 120), y: Math.round(pt.y - 36) });
    });

    this.viewportEl.addEventListener('contextmenu', e => {
      if (!this.isActive()) return;
      e.preventDefault();
      this.showContextMenu(e.clientX, e.clientY, null);
    });

    this.viewportEl.addEventListener('pointermove', e => {
      const d = this.dragState;
      if (!d || d.pointerId !== e.pointerId) return;
      if (d.kind === 'pan') {
        this.view.x = d.startX + (e.clientX - d.startClientX);
        this.view.y = d.startY + (e.clientY - d.startClientY);
        this.applyTransform();
        return;
      }
      if (d.kind === 'marquee') {
        const rect = this.viewportEl.getBoundingClientRect();
        const x1 = Math.min(d.startClientX, e.clientX) - rect.left;
        const y1 = Math.min(d.startClientY, e.clientY) - rect.top;
        const w = Math.abs(e.clientX - d.startClientX);
        const h = Math.abs(e.clientY - d.startClientY);
        if (w > 4 || h > 4) {
          this.marqueeEl.hidden = false;
          this.marqueeEl.style.left = `${x1}px`;
          this.marqueeEl.style.top = `${y1}px`;
          this.marqueeEl.style.width = `${w}px`;
          this.marqueeEl.style.height = `${h}px`;
          const boxL = Math.min(d.startClientX, e.clientX);
          const boxR = Math.max(d.startClientX, e.clientX);
          const boxT = Math.min(d.startClientY, e.clientY);
          const boxB = Math.max(d.startClientY, e.clientY);
          const nextSel = new Set();
          for (const [id, el] of this.cardEls.entries()) {
            const cr = el.getBoundingClientRect();
            if (cr.right >= boxL && cr.left <= boxR && cr.bottom >= boxT && cr.top <= boxB) {
              nextSel.add(id);
            }
          }
          this.selection = nextSel;
          this.renderSelectionClasses();
        }
        return;
      }
      if (d.kind === 'resize') {
        const dx = (e.clientX - d.startClientX) / this.view.zoom;
        const dy = (e.clientY - d.startClientY) / this.view.zoom;
        if (Math.hypot(dx, dy) > 2) d.moved = true;
        const nextW = Math.max(140, Math.min(1200, Math.round(d.startW + dx)));
        const el = this.cardEls.get(d.cardId);
        d.nextW = nextW;
        if (el) el.style.width = `${nextW}px`;
        if (d.cardType === 'note' || d.cardType === 'link' || d.cardType === 'swatch') {
          const nextH = Math.max(96, Math.min(1200, Math.round(d.startH + dy)));
          d.nextH = nextH;
          if (el) el.style.height = `${nextH}px`;
        } else if (d.cardType === 'image') {
          d.nextH = null;
        }
        this.renderLines();
        return;
      }
      if (d.kind === 'move') {
        const rawDx = (e.clientX - d.startClientX) / this.view.zoom;
        const rawDy = (e.clientY - d.startClientY) / this.view.zoom;
        if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < 4) return;
        d.moved = true;
        const movingSet = new Set(d.ids);
        const primaryOrigin = d.origins[d.primaryId];
        const snap = !e.ctrlKey && !e.metaKey
          ? this.computeSnap(d.primaryId, primaryOrigin.x + rawDx, primaryOrigin.y + rawDy, movingSet)
          : { dx: 0, dy: 0, guides: [] };
        this.renderSnapGuides(snap.guides);
        const dx = rawDx + snap.dx;
        const dy = rawDy + snap.dy;
        for (const id of d.ids) {
          const card = this.board.cards[id];
          if (!card) continue;
          const x = Math.round(d.origins[id].x + dx);
          const y = Math.round(d.origins[id].y + dy);
          d.lastPatches[id] = { x, y };
          const el = this.cardEls.get(id);
          if (el && !card.columnId) {
            el.style.left = `${x}px`;
            el.style.top = `${y}px`;
          } else if (el && card.columnId) {
            el.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
          }
        }
        // Highlight target Column when dragging a single non-column card
        const single = d.ids.length === 1 ? this.board.cards[d.ids[0]] : null;
        const nextCol = single && single.type !== 'column' ? this.findColumnAtPoint(e.clientX, e.clientY, movingSet) : null;
        if (d.hoverColumnId && d.hoverColumnId !== nextCol) {
          this.cardEls.get(d.hoverColumnId)?.classList.remove('drop-target');
        }
        if (nextCol) this.cardEls.get(nextCol)?.classList.add('drop-target');
        d.hoverColumnId = nextCol;
        this.renderLines();
      }
    });

    const finishDrag = async e => {
      const d = this.dragState;
      if (!d || d.pointerId !== e.pointerId) return;
      this.dragState = null;
      this.viewportEl.classList.remove('panning');
      this.marqueeEl.hidden = true;
      this.renderSnapGuides([]);
      if (d.hoverColumnId) this.cardEls.get(d.hoverColumnId)?.classList.remove('drop-target');

      if (d.kind === 'resize' && d.moved) {
        this.pushUndoSnapshot();
        await this.api.referUpdateCards(this.board.id, {
          [d.cardId]: { w: d.nextW, ...(d.nextH !== undefined ? { h: d.nextH } : {}) },
        });
        await this.onMutated?.();
      } else if (d.kind === 'move' && d.moved) {
        const single = d.ids.length === 1 ? this.board.cards[d.ids[0]] : null;
        if (single && single.type !== 'column' && (d.hoverColumnId || single.columnId)) {
          this.pushUndoSnapshot();
          const dropPt = d.lastPatches[single.id] || { x: single.x, y: single.y };
          await this.api.referMoveToColumn(this.board.id, {
            cardId: single.id,
            columnId: d.hoverColumnId || null,
            index: this.insertionIndex(d.hoverColumnId, single.id, e.clientY),
            x: dropPt.x,
            y: dropPt.y,
          });
          await this.onMutated?.();
        } else if (Object.keys(d.lastPatches).length) {
          this.pushUndoSnapshot();
          await this.api.referUpdateCards(this.board.id, d.lastPatches);
          await this.onMutated?.();
        }
      }
    };

    this.viewportEl.addEventListener('pointerup', finishDrag);
    this.viewportEl.addEventListener('pointercancel', finishDrag);

    // Drag & drop image files from OS directly onto Refer canvas
    this.viewportEl.addEventListener('dragover', e => {
      if (!this.isActive()) return;
      if ([...(e.dataTransfer?.types || [])].includes('Files')) {
        e.preventDefault();
        this.viewportEl.classList.add('drag-over-files');
      }
    });
    this.viewportEl.addEventListener('dragleave', () => {
      this.viewportEl.classList.remove('drag-over-files');
    });
    this.viewportEl.addEventListener('drop', async e => {
      if (!this.isActive()) return;
      this.viewportEl.classList.remove('drag-over-files');
      const files = [...(e.dataTransfer?.files || [])].filter(f => f.type?.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      const pt = this.screenToWorld(e.clientX, e.clientY);
      await this.importImageFiles(files, { x: Math.round(pt.x - 130), y: Math.round(pt.y - 90) });
    });

    // Global paste (URL -> atomic Link Card, image -> Image Card) & keyboard shortcuts when Refer view is active
    document.addEventListener('paste', async e => {
      if (!this.isActive() || document.querySelector('dialog[open]') || this.lightboxEl?.hidden === false) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
      const files = [...(e.clipboardData?.files || [])].filter(f => f.type?.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        await this.importImageFiles(files);
        return;
      }
      const text = e.clipboardData?.getData('text/plain') || '';
      const urls = extractPublicUrls(text);
      if (urls.length) {
        e.preventDefault();
        await this.addLinkCards(urls);
      }
    });

    document.addEventListener('keydown', e => {
      if (!this.isActive() || document.querySelector('dialog[open]')) return;
      if (this.lightboxEl?.hidden === false) {
        if (e.key === 'Escape') this.closeLightbox();
        return;
      }
      const active = document.activeElement;
      const editing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (e.code === 'Space' && !editing) {
        this.spacePressed = true;
        this.viewportEl.classList.add('space-pan');
        return;
      }
      if (e.key === 'Escape') {
        this.closeLightbox();
        this.hideContextMenu();
        if (this.connectMode) this.setConnectMode(false);
        else if (!editing) {
          this.selection.clear();
          this.selectedLineId = null;
          this.renderSelectionClasses();
        }
        return;
      }
      if (editing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) void this.redo();
        else void this.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        void this.duplicateSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        this.selection = new Set(Object.keys(this.board?.cards || {}));
        this.renderSelectionClasses();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selection.size || this.selectedLineId) {
          e.preventDefault();
          void this.deleteSelection();
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'n') { e.preventDefault(); void this.addToolCard('note'); }
        else if (k === 'l') { e.preventDefault(); void this.addToolCard('link'); }
        else if (k === 'i') { e.preventDefault(); void this.addToolCard('image'); }
        else if (k === 't') { e.preventDefault(); void this.addToolCard('todo'); }
        else if (k === 'c') { e.preventDefault(); void this.addToolCard('column'); }
        else if (k === 'b') { e.preventDefault(); void this.addToolCard('board'); }
        else if (k === 's') { e.preventDefault(); void this.addToolCard('swatch'); }
        else if (k === 'a') { e.preventDefault(); this.setConnectMode(!this.connectMode); }
      }
    });

    document.addEventListener('keyup', e => {
      if (e.code === 'Space') {
        this.spacePressed = false;
        this.viewportEl.classList.remove('space-pan');
      }
    });

    document.addEventListener('click', e => {
      if (this.contextMenuEl && !this.contextMenuEl.hidden && !this.contextMenuEl.contains(e.target)) {
        this.hideContextMenu();
      }
    });

    this.lightboxEl?.addEventListener('click', e => {
      if (e.target === this.lightboxEl || e.target?.closest?.('.referLightboxClose')) {
        this.closeLightbox();
      }
    });
  }
}
