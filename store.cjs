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
class NoteStore {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
    this.index = path.join(root, 'index.json');
    this.meta = {};
    this.revisions = new Map();
    this.present = new Set();
    if (fs.existsSync(this.index)) {
      try { this.meta = JSON.parse(fs.readFileSync(this.index, 'utf8')); }
      catch { fs.copyFileSync(this.index, this.index + '.recovery-' + Date.now()); }
    }
    this.sync();
  }
  // Scan on demand as well as in the background. The directory is the source of
  // truth; an in-memory index must never hide a new Markdown file.
  sync() {
    const present = new Set(), changed = new Set();
    let metadataChanged = false;
    for (const name of fs.readdirSync(path.join(this.root, 'notes'))) {
      if (!/^[a-f0-9-]{36}\.md$/.test(name)) continue;
      const id = name.slice(0, -3), file = path.join(this.root, 'notes', name);
      let content, stat;
      try { stat = fs.statSync(file); if (!stat.isFile()) continue; content = fs.readFileSync(file, 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      present.add(id);
      const revision = revisionOf(content), previous = this.revisions.get(id);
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
    for (const id of this.present) if (!present.has(id)) changed.add(id);
    this.present = present;
    if (metadataChanged) this.commit();
    return [...changed];
  }
  watch(onChange, { interval = 750, onError = () => {} } = {}) {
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
  read(id) {
    this.sync();
    const content = fs.readFileSync(this.file(id), 'utf8');
    return { ...this.meta[id], content, revision: revisionOf(content) };
  }
  list() {
    this.sync();
    return Object.values(this.meta).filter(m => this.present.has(m.id) && !m.cloudDeleted).flatMap(m => {
      let content;
      try { content = fs.readFileSync(this.file(m.id), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const lines = content.split(/\r?\n/);
      const first = lines.findIndex(s => s.trim());
      const title = lines[first]?.replace(/^#+\s*/, '').slice(0, 70) || 'Untitled';
      return [{ ...m, title: title + (m.conflictOf ? ' · Local copy' : ''), preview: previewOf(lines.slice(first + 1)) }];
    }).sort((a,b) => b.updated - a.updated);
  }
  create(mode = 'rich', content = '') {
    const id = randomUUID();
    this.meta[id] = { id, mode, tone: DEFAULT_TONE, pinned: false, updated: Date.now() };
    this.atomic(this.file(id), content);
    this.revisions.set(id, revisionOf(content)); this.present.add(id);
    this.commit(); return this.read(id);
  }
  save(id, content, expectedRevision) {
    if (typeof content !== 'string' || content.length > 5000000) throw new Error('Note is too large');
    this.sync();
    const file = this.file(id);
    let previous;
    try { previous = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (this.meta[id].cloudDeleted || previous === undefined || (expectedRevision && revisionOf(previous) !== expectedRevision && previous !== content)) {
      const copy = this.create(this.meta[id].mode, content);
      const { tone, pinned, bounds } = this.meta[id];
      Object.assign(this.meta[copy.id], { tone, pinned, bounds, conflictOf: id });
      this.commit();
      return this.read(copy.id);
    }
    if (previous !== content) {
      fs.copyFileSync(file, file + '.bak');
      this.atomic(file, content);
    }
    this.revisions.set(id, revisionOf(content)); this.present.add(id);
    this.meta[id].updated = Date.now(); this.commit();
    return this.read(id);
  }
  update(id, patch) {
    this.file(id);
    if (Number.isFinite(patch.tone)) this.meta[id].tone = Math.max(0, Math.min(100, Math.round(patch.tone)));
    if (['source', 'rich'].includes(patch.mode)) this.meta[id].mode = patch.mode;
    if (typeof patch.pinned === 'boolean') this.meta[id].pinned = patch.pinned;
    if (['outline', 'mindmap'].includes(patch.view)) this.meta[id].view = patch.view;
    if (typeof patch.archived === 'boolean') this.meta[id].archived = patch.archived;
    if (patch.bounds && ['x','y','width','height'].every(k => Number.isFinite(patch.bounds[k]))) this.meta[id].bounds = patch.bounds;
    this.commit(); return this.meta[id];
  }
  delete(id) {
    this.sync();
    const file = this.file(id);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmSync(file + '.bak', { force: true });
    delete this.meta[id];
    this.revisions.delete(id);
    this.present.delete(id);
    this.commit();
  }
}
module.exports = { NoteStore, IMAGE_EXT_TO_MIME };
