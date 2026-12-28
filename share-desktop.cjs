const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function defaultFetch() {
  try {
    const electron = require('electron');
    if (electron?.net?.fetch) {
      return (url, options) => electron.net.fetch(url, options);
    }
  } catch {}
  return globalThis.fetch;
}

function snapshotHash(note) {
  return createHash('sha256')
    .update(String(note?.content || ''))
    .update('\0')
    .update(String(note?.tone ?? 0))
    .digest('hex');
}

function normalizeHttpsUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Enter a share service URL');
  let parsed;
  try { parsed = new URL(trimmed); } catch { throw new Error('Enter a valid https:// URL'); }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) {
    throw new Error('Share service URL must use https://');
  }
  return parsed.origin;
}

class DesktopShare {
  constructor({ store, safeStorage, fetchImpl, onUpdate = () => {} }) {
    this.store = store;
    this.safeStorage = safeStorage;
    this.fetchImpl = fetchImpl;
    this.onUpdate = onUpdate;
    this.configPath = path.join(store.root, 'runtime', 'share-config.json');
    this.statePath = path.join(store.root, 'runtime', 'share-state.json');
    this.autoTimers = new Map();
    this.inFlight = new Map();
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
  }

  readConfig() {
    if (!fs.existsSync(this.configPath)) return null;
    try { return JSON.parse(fs.readFileSync(this.configPath, 'utf8')); } catch { return null; }
  }

  readState() {
    if (!fs.existsSync(this.statePath)) return { shares: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      return { shares: parsed?.shares && typeof parsed.shares === 'object' ? parsed.shares : {} };
    } catch {
      return { shares: {} };
    }
  }

  writeState(state) {
    this.store.atomic(this.statePath, JSON.stringify(state));
  }

  status() {
    const cfg = this.readConfig();
    return {
      configured: !!(cfg && cfg.url && cfg.protected),
      url: cfg?.url || '',
    };
  }

  isShared(noteId) {
    if (!this.status().configured || !noteId) return false;
    const state = this.readState();
    const entry = state.shares[noteId];
    return !!entry?.token && (!entry.server || entry.server === this.status().url);
  }

  configure({ url, adminKey }) {
    const cleanUrl = normalizeHttpsUrl(url);
    const existing = this.readConfig();
    if (existing?.url && cleanUrl !== existing.url && !adminKey?.trim()) throw Error("Enter a key for this server");
    const key = typeof adminKey === 'string' && adminKey.trim()
      ? adminKey.trim()
      : (existing?.protected && this.safeStorage.isEncryptionAvailable()
        ? JSON.parse(this.safeStorage.decryptString(Buffer.from(existing.protected, 'base64'))).adminKey
        : '');
    if (!key) throw new Error('Enter the share access key');
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption unavailable');
    const encrypted = this.safeStorage.encryptString(JSON.stringify({ adminKey: key })).toString('base64');
    if (existing?.url && cleanUrl !== existing.url) {
      const state = this.readState();
      for (const entry of Object.values(state.shares)) entry.server ||= existing.url;
      this.writeState(state);
    }
    this.store.atomic(this.configPath, JSON.stringify({ url: cleanUrl, protected: encrypted }));
    return this.status();
  }

  async client() {
    const cfg = this.readConfig();
    if (!cfg || !cfg.url || !cfg.protected) throw new Error('Share service is not configured yet');
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption unavailable');
    const secret = JSON.parse(this.safeStorage.decryptString(Buffer.from(cfg.protected, 'base64')));
    const { ShareClient } = await import('./src/share-client.js');
    return new ShareClient({
      url: cfg.url,
      headers: { 'X-Mula-Share-Key': secret.adminKey },
      fetchImpl: this.fetchImpl || defaultFetch(),
    });
  }

  remember(id, value) {
    const state = this.readState();
    if (value) {
      const { content, ...meta } = value;
      state.shares[id] = { ...meta, server: this.status().url };
    } else delete state.shares[id];
    this.writeState(state);
  }

  serialize(id, work) {
    const previous = this.inFlight.get(id) || Promise.resolve();
    const task = previous.catch(() => {}).then(work).finally(() => {
      if (this.inFlight.get(id) === task) this.inFlight.delete(id);
    });
    this.inFlight.set(id, task);
    return task;
  }

  get(id) { return this.serialize(id, () => this.reconcile(id)); }

  publish(id, options = {}) {
    return this.serialize(id, () => this.reconcile(id, { ...options, create: true }));
  }

  async reconcile(id, { create = false, rotate = false, resolve, version } = {}) {
    const status = this.status();
    if (!status.configured) return { ...status, share: null, dirty: false };
    const entry = this.readState().shares[id];
    const cached = entry?.server && entry.server !== status.url ? null : entry;
    const client = await this.client();
    try {
      const remote = await client.get(id);
      const note = this.store.read(id);
      const hash = snapshotHash(note);
      if (!remote && !create) {
        if (cached) this.remember(id, null);
        return { ...status, share: null, dirty: false };
      }
      const changed = remote && (!cached || remote.token !== cached.token ||
        remote.publishedAt !== cached.publishedAt || (remote.editedSource === 'web' &&
        typeof remote.content === 'string' && snapshotHash(remote) !== cached.contentHash));
      const same = remote && typeof remote.content === 'string' && remote.content === note.content &&
        (remote.tone == null || note.tone === remote.tone);
      if (changed && !same) {
        const canPull = cached?.contentHash === hash && cached.token === remote.token && typeof remote.content === 'string';
        const choice = version === remote.publishedAt ? resolve : null;
        if (!canPull && (!['local', 'remote'].includes(choice) || typeof remote.content !== 'string')) {
          return { ...status, share: remote, dirty: true, conflict: true,
            warning: 'Both versions are kept. Choose which version to share.' };
        }
        if (!canPull) {
          const source = choice === 'remote' ? note : remote;
          const copy = this.store.create('rich', source.content, { folder: note.folder });
          if (Number.isFinite(source.tone)) this.store.update(copy.id, { tone: source.tone });
        }
        if (canPull || choice === 'remote') {
          const saved = this.store.save(id, remote.content, note.revision);
          if (saved.id !== id) throw Error('Concurrent change preserved separately. Refresh before sharing.');
          if (Number.isFinite(remote.tone)) this.store.update(id, { tone: remote.tone });
          this.remember(id, { ...remote, contentHash: snapshotHash(this.store.read(id)) });
          const result = { ...status, share: remote, dirty: false, pulledFromWeb: true };
          this.onUpdate(id, result);
          return result;
        }
      }
      if (remote && !rotate && (same || (!changed && hash === cached?.contentHash))) {
        this.remember(id, { ...remote, contentHash: hash });
        return { ...status, share: remote, dirty: false };
      }
      const share = await client.publish(note, {
        rotate, expectedVersion: remote?.publishedAt ?? null, expectedToken: remote?.token,
        readAsset: rel => {
          const asset = this.store.resolveAsset(rel);
          return asset ? new Uint8Array(fs.readFileSync(asset.filePath)) : null;
        },
      });
      this.remember(id, { ...share, contentHash: hash });
      const dirty = snapshotHash(this.store.read(id)) !== hash;
      if (dirty) this.scheduleAutoUpdate(id, 600);
      const result = { ...status, share, dirty };
      this.onUpdate(id, result);
      return result;
    } catch (error) {
      if (!cached || create) throw error;
      return { ...status, share: cached, dirty: true, offline: true, warning: error.message };
    }
  }

  scheduleAutoUpdate(id, delayMs = 2000) {
    if (this.stopped || !this.isShared(id)) return false;
    clearTimeout(this.autoTimers.get(id));
    const timer = setTimeout(async () => {
      this.autoTimers.delete(id);
      if (!this.isShared(id) || !this.store.present.has(id) || this.store.meta[id]?.cloudDeleted) return;
      try {
        const result = await this.get(id);
        if (!result.offline) return;
      } catch {}
      if (!this.autoTimers.has(id)) this.scheduleAutoUpdate(id, Math.min(60000, Math.max(5000, delayMs * 2)));
    }, delayMs);
    timer.unref?.();
    this.autoTimers.set(id, timer);
    return true;
  }

  resume() {
    if (!this.status().configured) return;
    let delay = 0;
    for (const id of Object.keys(this.readState().shares)) {
      if (!this.autoTimers.has(id) && !this.inFlight.has(id)) this.scheduleAutoUpdate(id, delay += 500);
    }
  }

  revoke(id) { return this.serialize(id, () => this.stopSharing(id)); }

  async stopSharing(noteId) {
    const prev = this.autoTimers.get(noteId);
    if (prev) {
      clearTimeout(prev);
      this.autoTimers.delete(noteId);
    }
    const client = await this.client();
    await client.revoke(noteId);
    const state = this.readState();
    if (state.shares[noteId]) {
      delete state.shares[noteId];
      this.writeState(state);
    }
    return { ...this.status(), share: null, dirty: false };
  }

  stop() {
    this.stopped = true;
    for (const timer of this.autoTimers.values()) clearTimeout(timer);
    this.autoTimers.clear();
  }
}

module.exports = { DesktopShare, snapshotHash, normalizeHttpsUrl };
