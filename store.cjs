const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const DEFAULT_TONE = 100; // new notes start dark
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
};
const IMAGE_EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};
function detectImageExt(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return '.gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return '.bmp';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp' && /^(avif|avis)/.test(buf.subarray(8, 12).toString('ascii'))) return '.avif';
  return null;
}
const revisionOf = content => createHash('sha256').update(content).digest('hex');
// Plain-text preview for All notes: Markdown markers removed, task state kept as ☐/☑, up to 160 characters.
function previewOf(lines) {
  const out = [];
  for (const raw of lines) {
    const s = raw.replace(/^\s*>+\s?/, '').replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*[-*+]\s+\[( |x|X)\]\s+/, (_, c) => c === ' ' ? '☐ ' : '☑ ').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => alt.trim() ? `[Image: ${alt.trim()}]` : '[Image]')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`~]+/g, '').replace(/^\s*\|?[\s:|-]+\|?\s*$/, '').trim();
    if (s && !/^```/.test(raw.trim())) out.push(s);
    if (out.join(' · ').length > 160) break;
  }
  const text = out.join(' · ');
  return text.length > 160 ? text.slice(0, 159) + '…' : text;
}
function summarizeContent(content) {
  const lines = content.split(/\r?\n/);
  const first = lines.findIndex(s => s.trim());
  const title = lines[first]?.replace(/^#+\s*/, '').slice(0, 70) || 'Untitled';
  const preview = previewOf(lines.slice(first + 1));
  return { title, preview };
}
class NoteStore {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
    this.index = path.join(root, 'index.json');
    this.foldersFile = path.join(root, 'folders.json');
    this.meta = {};
    this.folders = [];
    this.revisions = new Map();
    this.present = new Set();
    this.cache = new Map(); // id -> { mtimeMs, size, content, revision, title, preview }
    if (fs.existsSync(this.index)) {
      try { this.meta = JSON.parse(fs.readFileSync(this.index, 'utf8')); }
      catch { fs.copyFileSync(this.index, this.index + '.recovery-' + Date.now()); }
    }
    if (fs.existsSync(this.foldersFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.foldersFile, 'utf8'));
        if (Array.isArray(parsed?.folders)) this.folders = parsed.folders.filter(s => typeof s === 'string' && s.trim());
      } catch {}
    }
    this.sync();
  }
  _cacheEntry(id, file, content, stat) {
    const revision = revisionOf(content);
    const { title, preview } = summarizeContent(content);
    const s = stat || (() => { try { return fs.statSync(file); } catch { return { mtimeMs: Date.now(), size: Buffer.byteLength(content, 'utf8') }; } })();
    const entry = { created: s.birthtimeMs, mtimeMs: s.mtimeMs, size: s.size, content, revision, title, preview };
    this.cache.set(id, entry);
    return entry;
  }
  // Scan on demand as well as in the background. Uses stat (mtimeMs + size) cache
  // so unchanged files are never re-read or re-hashed, keeping hundreds of notes instant.
  sync() {
    const present = new Set(), changed = new Set();
    let metadataChanged = false;
    const notesDir = path.join(this.root, 'notes');
    for (const name of fs.readdirSync(notesDir)) {
      if (!/^[a-f0-9-]{36}\.md$/.test(name)) continue;
      const id = name.slice(0, -3), file = path.join(notesDir, name);
      let stat;
      try { stat = fs.statSync(file); if (!stat.isFile()) continue; }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      present.add(id);
      const cached = this.cache.get(id);
      let revision;
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        revision = cached.revision;
      } else {
        let content;
        try { content = fs.readFileSync(file, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') { present.delete(id); continue; } throw error; }
        revision = this._cacheEntry(id, file, content, stat).revision;
      }
      const previous = this.revisions.get(id);
      if (!this.meta[id]) {
        this.meta[id] = { id, tone: DEFAULT_TONE, mode: 'rich', pinned: false, updated: stat.mtimeMs };
        metadataChanged = true;
      } else if (previous && previous !== revision) {
        this.meta[id].updated = stat.mtimeMs;
        metadataChanged = true;
      }
      if (!this.present.has(id) || previous !== revision) changed.add(id);
      this.revisions.set(id, revision);
    }
    for (const id of this.present) {
      if (!present.has(id)) {
        changed.add(id);
        this.cache.delete(id);
      }
    }
    this.present = present;
    if (metadataChanged) this.commit();
    return [...changed];
  }
  watch(onChange, { interval = 1200, onError = () => {} } = {}) {
    // Polling also handles atomic file replacement and missed Windows watch
    // events. One timer is shared by all app windows.
    const timer = setInterval(() => {
      try { const changed = this.sync(); if (changed.length) onChange(changed); }
      catch (error) { onError(error); }
    }, interval);
    timer.unref();
    return () => clearInterval(timer);
  }
  atomic(file, value) {
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, value, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  }
  atomicBinary(file, buf) {
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  }
  saveImage(bytes, { mime = '', name = '' } = {}) {
    const buf = Buffer.isBuffer(bytes) ? bytes
      : bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : bytes instanceof ArrayBuffer ? Buffer.from(bytes)
      : null;
    if (!buf || !buf.length) throw new Error('Image is empty');
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('Choose an image smaller than 20 MB');
    const mimeKey = String(mime || '').toLowerCase().split(';')[0].trim();
    const nameExt = path.extname(String(name || '')).toLowerCase();
    const ext = detectImageExt(buf)
      || IMAGE_MIME_TO_EXT[mimeKey]
      || (IMAGE_EXT_TO_MIME[nameExt] ? (nameExt === '.jpeg' ? '.jpg' : nameExt) : null);
    if (!ext) throw new Error('Unsupported image format');
    const assetsDir = path.join(this.root, 'notes', 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const fileName = randomUUID() + ext;
    const filePath = path.join(assetsDir, fileName);
    this.atomicBinary(filePath, buf);
    return { src: 'assets/' + fileName, filePath };
  }
  resolveAsset(relPath) {
    if (typeof relPath !== 'string') return null;
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleaned || cleaned.includes('\0') || /^[a-zA-Z]:/.test(cleaned)) return null;
    const notesDir = path.resolve(this.root, 'notes');
    const target = path.resolve(notesDir, cleaned);
    if (!target.startsWith(notesDir + path.sep)) return null;
    const ext = path.extname(target).toLowerCase();
    const mime = IMAGE_EXT_TO_MIME[ext];
    if (!mime || !fs.existsSync(target)) return null;
    try {
      const realRoot = fs.realpathSync(notesDir);
      const realTarget = fs.realpathSync(target);
      if (!realTarget.startsWith(realRoot + path.sep)) return null;
      if (!fs.statSync(realTarget).isFile()) return null;
      return { filePath: realTarget, mime };
    } catch {
      return null;
    }
  }
  commit() { this.atomic(this.index, JSON.stringify(this.meta, null, 2)); }
  file(id) {
    if (!/^[a-f0-9-]{36}$/.test(id) || !this.meta[id]) throw new Error('Note not found');
    return path.join(this.root, 'notes', id + '.md');
  }
  // Fast read for callers that already called sync() once (avoids O(N^2) directory rescans).
  readCached(id) {
    const file = this.file(id);
    const cached = this.cache.get(id);
    if (cached) {
      return { ...this.meta[id], content: cached.content, revision: cached.revision };
    }
    const content = fs.readFileSync(file, 'utf8');
    const entry = this._cacheEntry(id, file, content);
    return { ...this.meta[id], content: entry.content, revision: entry.revision };
  }
  read(id) {
    this.sync();
    const file = this.file(id);
    // Ensure fresh read if external edit happened within the same filesystem mtime tick.
    const content = fs.readFileSync(file, 'utf8');
    const entry = this._cacheEntry(id, file, content);
    this.revisions.set(id, entry.revision);
    return { ...this.meta[id], content: entry.content, revision: entry.revision };
  }
  list({ sync = true } = {}) {
    if (sync) this.sync();
    return Object.values(this.meta).filter(m => this.present.has(m.id) && !m.cloudDeleted).flatMap(m => {
      let entry = this.cache.get(m.id);
      if (!entry) {
        try {
          const file = this.file(m.id);
          entry = this._cacheEntry(m.id, file, fs.readFileSync(file, 'utf8'));
        } catch (error) {
          if (error.code === 'ENOENT') return [];
          throw error;
        }
      }
      return [{ ...m, created: m.created || entry.created || 0, title: entry.title, preview: entry.preview, searchText: entry.content }];
    }).sort((a, b) => b.updated - a.updated);
  }
  listFolders() {
    const set = new Set(this.folders);
    for (const m of Object.values(this.meta)) {
      if (m && !m.cloudDeleted && typeof m.folder === 'string' && m.folder.trim()) set.add(m.folder.trim());
    }
    return [...set];
  }
  replaceFolder(name, next, ids) {
    const folders = new Set(this.folders.filter(f => f !== name));
    if (next) folders.add(next);
    const meta = { ...this.meta };
    for (const id of ids) {
      if (!meta[id]) continue;
      meta[id] = { ...meta[id], updated: Date.now() };
      if (next) meta[id].folder = next;
      else delete meta[id].folder;
    }
    this.atomic(this.index, JSON.stringify(meta, null, 2));
    this.meta = meta;
    const names = [...folders];
    this.atomic(this.foldersFile, JSON.stringify({ folders: names }, null, 2));
    this.folders = names;
  }
  createFolder(name) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) return this.listFolders();
    if (!this.folders.includes(clean)) {
      this.folders.push(clean);
      this.atomic(this.foldersFile, JSON.stringify({ folders: this.folders }, null, 2));
    }
    return this.listFolders();
  }
  create(mode = 'rich', content = '', opts = {}) {
    const id = randomUUID();
    const folder = typeof opts?.folder === 'string' && opts.folder.trim() ? opts.folder.trim().slice(0, 60) : '';
    this.meta[id] = { id, mode, tone: DEFAULT_TONE, pinned: false, created: Date.now(), updated: Date.now(), ...(folder ? { folder } : {}) };
    if (folder) this.createFolder(folder);
    const file = this.file(id);
    this.atomic(file, content);
    const entry = this._cacheEntry(id, file, content);
    this.revisions.set(id, entry.revision); this.present.add(id);
    this.commit(); return { ...this.meta[id], content: entry.content, revision: entry.revision };
  }
  pruneIdenticalConflicts() {
    this.sync();
    const norm = (t) => String(t || '').replace(/\r\n/g, '\n').trimEnd();
    let pruned = 0;
    for (const m of Object.values(this.meta)) {
      if (!m || !m.conflictOf || m.cloudDeleted || !this.present.has(m.id)) continue;
      const parent = this.meta[m.conflictOf];
      if (!parent || parent.cloudDeleted || !this.present.has(parent.id)) continue;
      try {
        const copyText = norm(this.readCached(m.id).content);
        const parentText = norm(this.readCached(parent.id).content);
        if (!copyText.trim() || copyText === parentText) {
          m.cloudDeleted = true;
          pruned++;
        }
      } catch {}
    }
    if (pruned > 0) this.commit();
    return pruned;
  }
  save(id, content, expectedRevision) {
    if (typeof content !== 'string' || content.length > 5000000) throw new Error('Note is too large');
    this.sync();
    const file = this.file(id);
    let previous;
    try { previous = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const norm = (t) => String(t || '').replace(/\r\n/g, '\n').trimEnd();
    const contentDiffers = previous === undefined || norm(previous) !== norm(content);
    if (this.meta[id].cloudDeleted || previous === undefined || (expectedRevision && revisionOf(previous) !== expectedRevision && contentDiffers)) {
      const targetNorm = norm(content);
      // Reuse existing identical conflict sibling instead of spawning repeated copies
      const existingSibling = Object.values(this.meta).find(
        (m) => m && !m.cloudDeleted && m.conflictOf === id && this.present.has(m.id) && norm(this.readCached(m.id).content) === targetNorm
      );
      if (existingSibling) return this.readCached(existingSibling.id);
      const copy = this.create(this.meta[id].mode, content);
      const { tone, pinned, bounds } = this.meta[id];
      Object.assign(this.meta[copy.id], { tone, pinned, bounds, conflictOf: id });
      this.commit();
      return this.readCached(copy.id);
    }
    if (previous !== content) {
      this.atomic(file, content);
    }
    const entry = this._cacheEntry(id, file, content);
    this.revisions.set(id, entry.revision); this.present.add(id);
    if (this.meta[id].conflictOf) delete this.meta[id].conflictOf;
    this.meta[id].updated = Date.now(); this.commit();
    return { ...this.meta[id], content: entry.content, revision: entry.revision };
  }
  update(id, patch) {
    this.file(id);
    if (Number.isFinite(patch.tone)) this.meta[id].tone = Math.max(0, Math.min(100, Math.round(patch.tone)));
    if (['source', 'rich'].includes(patch.mode)) this.meta[id].mode = patch.mode;
    if (typeof patch.pinned === 'boolean') this.meta[id].pinned = patch.pinned;
    if (['outline', 'mindmap'].includes(patch.view)) this.meta[id].view = patch.view;
    if (typeof patch.archived === 'boolean') this.meta[id].archived = patch.archived;
    if (patch.folder !== undefined) {
      const f = typeof patch.folder === 'string' ? patch.folder.trim().slice(0, 60) : '';
      if (f) { this.meta[id].folder = f; this.createFolder(f); }
      else delete this.meta[id].folder;
    }
    if (patch.bounds && ['x','y','width','height'].every(k => Number.isFinite(patch.bounds[k]))) this.meta[id].bounds = patch.bounds;
    this.commit(); return this.meta[id];
  }
  delete(id) {
    this.sync();
    const file = this.file(id);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmSync(file + '.bak', { force: true });
    this.forgetRecycled(id);
  }
  forgetRecycled(id) {
    if (fs.existsSync(this.file(id))) throw Error('Note still exists');
    delete this.meta[id];
    this.revisions.delete(id);
    this.present.delete(id);
    this.cache.delete(id);
    this.commit();
  }
}
module.exports = { NoteStore, IMAGE_EXT_TO_MIME };
