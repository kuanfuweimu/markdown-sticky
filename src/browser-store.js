import { UUID, payload } from './cloud-sync.js';
const PREFIX = 'markdown-sticky:note:';
const BASE = 'markdown-sticky:base:';
// Each note has its own durable write. Quota errors are surfaced before the editor clears its dirty flag.
export class BrowserStore {
  constructor(storage, uuid = () => crypto.randomUUID()) { this.storage = storage; this.uuid = uuid; this.listeners = new Set(); }
  entries(prefix) {
    const result = {};
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i); if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length); if (!UUID.test(id)) continue;
      // A damaged record must stop sync rather than be silently interpreted as a deletion.
      result[id] = JSON.parse(this.storage.getItem(key));
    }
    return result;
  }
  snapshot() { return this.entries(PREFIX); }
  readOne(id) { return this.read(id); }
  bases() { return this.entries(BASE); }
  setBase(id, record) { this.storage.setItem(BASE + id, JSON.stringify(record)); }
  setBases(entries) { for (const [id, record] of entries || []) this.setBase(id, record); }
  lastCommit() { return this.storage.getItem('markdown-sticky:gh-commit') || null; }
  setLastCommit(sha) { if (sha) this.storage.setItem('markdown-sticky:gh-commit', sha); else this.storage.removeItem('markdown-sticky:gh-commit'); }
  extraBases() { try { return JSON.parse(this.storage.getItem('markdown-sticky:gh-extra-bases') || '{}') || {}; } catch { return {}; } }
  setExtraBase(name, record) { const all = this.extraBases(); all[name] = record; this.storage.setItem('markdown-sticky:gh-extra-bases', JSON.stringify(all)); }
  extraFiles() { return this.extraHandlers?.extraFiles?.() || {}; }
  applyExtraFile(name, text) { return this.extraHandlers?.applyExtraFile?.(name, text) || false; }
  resetSyncState() {
    const keys = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k && (k.startsWith(BASE) || k === 'markdown-sticky:gh-commit' || k === 'markdown-sticky:gh-extra-bases')) keys.push(k);
    }
    keys.forEach(k => this.storage.removeItem(k));
  }
  apply(note) {
    const previous = this.read(note.id);
    if (previous && !previous.deleted && !sameContent(previous, note)) this.storage.setItem('markdown-sticky:recovery:' + note.id, JSON.stringify(previous));
    const saved = { ...payload(note), created: previous?.created || previous?.updated || note.updated || Date.now(), revision: previous && sameContent(previous, note) ? previous.revision : this.uuid() };
    this.storage.setItem(PREFIX + note.id, JSON.stringify(saved)); return saved;
  }
  read(id) { const raw = this.storage.getItem(PREFIX + id); return raw ? JSON.parse(raw) : null; }
  list() {
    return Object.values(this.snapshot()).filter(n => !n.deleted).map(n => {
      const lines = n.content.split(/\r?\n/).filter(s => s.trim());
      return { ...n, title: lines[0]?.replace(/^#+\s*/, '') || 'Untitled', preview: lines.slice(1).join(' / ').slice(0, 160) };
    }).sort((a, b) => b.updated - a.updated);
  }
  folders() {
    const local = JSON.parse(this.storage.getItem('markdown-sticky:folders') || '[]');
    return [...new Set([...local, ...this.list().map(n => n.folder)].filter(Boolean))];
  }
  listFolders() { return this.folders(); }
  replaceFolder(name, next, ids) {
    const folders = new Set(this.folders().filter(f => f !== name));
    if (next) folders.add(next);
    for (const id of ids) {
      const n = this.read(id);
      if (n && !n.deleted) this.apply({ ...n, folder: next, updated: Date.now() });
    }
    this.storage.setItem('markdown-sticky:folders', JSON.stringify([...folders]));
    this.notify();
  }
  createFolder(name) {
    const folders = new Set(this.folders());
    const clean = String(name || '').trim().slice(0, 60);
    if (clean) folders.add(clean);
    this.storage.setItem('markdown-sticky:folders', JSON.stringify([...folders]));
    return [...folders];
  }
  create(content = '', folder = '') { const n = this.apply({ id: this.uuid(), content, folder, tone: 100, updated: Date.now() }); this.notify(); return n; }
  save(id, content, revision) {
    if (typeof content !== 'string' || content.length > 5_000_000) throw Error('Note is too large');
    const previous = this.read(id);
    const conflict = !previous || previous.deleted || previous.revision !== revision && previous.content !== content;
    const note = this.apply({ ...previous, id: conflict ? this.uuid() : id, content, deleted: false, ...(conflict ? { conflictOf: id } : {}), updated: Date.now() });
    this.notify(); return { ok: true, id: note.id, revision: note.revision, conflict };
  }
  update(id, patch) {
    const note = this.read(id); if (!note || note.deleted) throw Error('Note not found');
    const allowed = {};
    if (typeof patch.folder === 'string') allowed.folder = patch.folder.trim().slice(0, 60);
    if (Number.isFinite(patch.tone)) allowed.tone = Math.max(0, Math.min(100, patch.tone));
    if (typeof patch.archived === 'boolean') allowed.archived = patch.archived;
    if (!Object.keys(allowed).length) return note;
    const n = this.apply({ ...note, ...allowed, updated: Date.now() }); this.notify(); return n;
  }
  remove(id) { this.apply({ id, deleted: true }); this.notify(); }
  notify() { for (const fn of this.listeners) fn(); }
  onChanged(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  uploaded(name) { return this.storage.getItem('markdown-sticky:uploaded:' + name) === '1'; }
  markUploaded(name) { this.storage.setItem('markdown-sticky:uploaded:' + name, '1'); }
}
function sameContent(a, b) { return a.content === b.content && !!a.deleted === !!b.deleted; }
export class BrowserAssets {
  constructor(indexedDB, urlAPI = URL) { this.indexedDB = indexedDB; this.urls = new Map(); this.urlAPI = urlAPI; }
  async init() {
    this.db = await new Promise((resolve, reject) => {
      const req = this.indexedDB.open('markdown-sticky-assets', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('assets');
      req.onerror = () => reject(req.error); req.onsuccess = () => resolve(req.result);
    });
    const rows = await this.request('readonly', store => store.getAll());
    const keys = await this.request('readonly', store => store.getAllKeys());
    keys.forEach((name, i) => this.makeURL(name, rows[i]));
  }
  request(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('assets', mode), req = action(tx.objectStore('assets'));
      tx.oncomplete = () => resolve(req.result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || Error('Storage interrupted'));
    });
  }
  makeURL(name, bytes) {
    const ext = name.split('.').at(-1), mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext;
    const previous = this.urls.get(name); if (previous) this.urlAPI.revokeObjectURL(previous);
    this.urls.set(name, this.urlAPI.createObjectURL(new Blob([bytes], { type: mime })));
  }
  get(name) { return this.request('readonly', store => store.get(name)); }
  async put(name, bytes) { await this.request('readwrite', store => store.put(bytes, name)); this.makeURL(name, bytes); }
}
