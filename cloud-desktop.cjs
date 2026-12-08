const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
class DesktopAdapter {
  constructor(store, onChange) {
    this.store = store; this.notify = onChange;
    this.file = path.join(store.root, 'runtime', 'cloud-state.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { bases: {}, uploaded: {} };
  }
  persist() { this.store.atomic(this.file, JSON.stringify(this.state)); }
  snapshot() {
    const notes = Object.fromEntries(this.store.list().map(n => [n.id, this.store.read(n.id)]));
    for (const id of Object.keys(this.state.bases)) if (!notes[id]) notes[id] = { id, deleted: true };
    return notes;
  }
  bases() { return this.state.bases; }
  setBase(id, record) { const previous = this.state.bases[id]; this.state.bases[id] = record; try { this.persist(); } catch (e) { this.state.bases[id] = previous; throw e; } }
  apply(note) {
    const s = this.store;
    if (note.deleted) {
      // Remote deletion retains the Markdown on disk for recovery, hidden from the active library.
      if (s.meta[note.id]) { s.meta[note.id].cloudDeleted = true; s.commit(); }
      return;
    }
    if (!s.meta[note.id]) s.meta[note.id] = { id: note.id, mode: 'rich', pinned: false };
    const file = s.file(note.id);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== note.content) fs.copyFileSync(file, file + '.bak');
    s.atomic(file, note.content);
    Object.assign(s.meta[note.id], { tone: note.tone, archived: note.archived, updated: note.updated, conflictOf: note.conflictOf, cloudDeleted: false });
    s.commit(); s.sync();
    // sync() may notice the changed file and assign mtime; use server metadata to avoid another upload.
    s.meta[note.id].updated = note.updated; s.commit();
  }
  asset(name) { const a = this.store.resolveAsset(name); return a ? new Uint8Array(fs.readFileSync(a.filePath)) : null; }
  storeAsset(name, bytes) {
    if (!/^assets\/[a-f0-9-]{36}\.(png|jpg|jpeg|gif|webp|bmp|avif)$/.test(name)) throw Error('Invalid image path');
    const file = path.join(this.store.root, 'notes', name); fs.mkdirSync(path.dirname(file), { recursive: true }); this.store.atomicBinary(file, Buffer.from(bytes));
  }
  uploaded(name) { return !!this.state.uploaded[name]; }
  markUploaded(name) { this.state.uploaded[name] = true; this.persist(); }
}
class DesktopCloud {
  constructor({ store, safeStorage, onChange, onStatus }) {
    Object.assign(this, { store, safeStorage, onChange, onStatus }); this.state = { state: 'disabled', message: 'Local only' };
    this.configPath = path.join(store.root, 'runtime', 'cloud-config.json');
  }
  config() { return fs.existsSync(this.configPath) ? JSON.parse(fs.readFileSync(this.configPath, 'utf8')) : null; }
  status() { const c = this.config(); return { ...this.state, enabled: !!c?.enabled, configured: !!c, url: c?.url || '' }; }
  async client() {
    const config = this.config(); if (!config) throw Error('Cloud is not configured for this installation');
    const { CloudClient } = await import('./src/cloud-sync.js');
    if (!this.safeStorage.isEncryptionAvailable()) throw Error('Windows credential encryption unavailable');
    const secret = JSON.parse(this.safeStorage.decryptString(Buffer.from(config.protected, 'base64')));
    return new CloudClient({ url: config.url, headers: { ...(secret.serviceToken ? { 'OAI-Sites-Authorization': 'Bearer ' + secret.serviceToken } : {}), 'X-Sticky-Device-Key': secret.deviceKey } });
  }
  async pair() {
    const client = await this.client(), res = await client.request('/api/pair', { method: 'POST' });
    const { code, expires } = await res.json();
    return { code, expires, url: this.config().url.replace(/\/$/, '') + '/#pair=' + code };
  }
  async devices() { return (await (await this.client()).request('/api/devices')).json(); }
  async revoke(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid device');
    return (await (await this.client()).request('/api/devices/' + id, { method: 'DELETE' })).json();
  }
  async start() {
    if (this.engine) return this.sync();
    const config = this.config(); if (!config?.enabled) return this.status();
    const { SyncEngine } = await import('./src/cloud-sync.js');
    this.engine = new SyncEngine({ adapter: new DesktopAdapter(this.store, this.onChange), uuid: randomUUID,
      client: await this.client(),
      onStatus: s => { this.state = s; this.onStatus(this.status()); } });
    clearInterval(this.timer);
    this.timer = setInterval(() => this.sync().catch(() => {}), 15000); this.timer.unref();
    return this.sync();
  }
  sync() { if (!this.engine) return Promise.resolve(this.status()); return this.engine.sync(); }
  async enable(value) {
    const config = this.config(); if (!config) throw Error('Cloud is not configured for this installation');
    config.enabled = !!value; this.store.atomic(this.configPath, JSON.stringify(config));
    if (value) return this.start();
    this.stop(); this.state = { state: 'disabled', message: 'Sync paused · local notes kept' }; this.onStatus(this.status()); return this.status();
  }
  stop() { clearInterval(this.timer); this.engine = null; }
}
module.exports = { DesktopAdapter, DesktopCloud };
