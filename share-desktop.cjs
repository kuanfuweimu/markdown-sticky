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
    return !!state.shares[noteId]?.token;
  }

  configure({ url, adminKey }) {
    const cleanUrl = normalizeHttpsUrl(url);
    const existing = this.readConfig();
    const key = typeof adminKey === 'string' && adminKey.trim()
      ? adminKey.trim()
      : (existing?.protected && this.safeStorage.isEncryptionAvailable()
        ? JSON.parse(this.safeStorage.decryptString(Buffer.from(existing.protected, 'base64'))).adminKey
        : '');
    if (!key) throw new Error('Enter the share access key');
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption unavailable');
    const encrypted = this.safeStorage.encryptString(JSON.stringify({ adminKey: key })).toString('base64');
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

  async get(noteId) {
    const status = this.status();
    if (!status.configured) return { ...status, share: null, dirty: false };
    const note = this.store.read(noteId);
    const currentHash = snapshotHash(note);
    const state = this.readState();
    const cached = state.shares[noteId] || null;
    try {
      const client = await this.client();
      const remote = await client.get(noteId);
      if (!remote) {
        if (cached) {
          delete state.shares[noteId];
          this.writeState(state);
        }
        return { ...status, share: null, dirty: false };
      }
      // Pull newer web edits cleanly back into the local note if the remote copy was updated from the browser.
      const remoteHasWebEdit = remote.editedSource === 'web'
        && typeof remote.content === 'string'
        && remote.content !== note.content
        && Number(remote.updated || 0) > Number(note.updated || 0)
        && (!cached?.contentHash || cached.contentHash === currentHash);
      if (remoteHasWebEdit) {
        const saved = this.store.save(noteId, remote.content, note.revision);
        const refreshed = this.store.read(saved.id);
        const pulledHash = snapshotHash(refreshed);
        state.shares[noteId] = { ...remote, contentHash: pulledHash };
        this.writeState(state);
        return { ...status, share: remote, dirty: false, pulledFromWeb: true };
      }
      const merged = {
        ...remote,
        contentHash: cached && cached.token === remote.token && cached.publishedAt === remote.publishedAt ? cached.contentHash : null,
      };
      state.shares[noteId] = merged;
      this.writeState(state);
      // If local content drifted while offline, automatically sync it now.
      if (merged.contentHash && merged.contentHash !== currentHash) {
        try {
          return await this.publish(noteId);
        } catch (error) {
          return { ...status, share: remote, dirty: true, warning: error.message };
        }
      }
      return {
        ...status,
        share: remote,
        dirty: false,
      };
    } catch (error) {
      if (cached) {
        return {
          ...status,
          share: cached,
          dirty: cached.contentHash ? cached.contentHash !== currentHash : false,
          offline: true,
          warning: error.message,
        };
      }
      throw error;
    }
  }

  async publish(noteId, { rotate = false } = {}) {
    const existing = this.inFlight.get(noteId);
    if (existing) return existing;
    const task = (async () => {
      const note = this.store.read(noteId);
      const client = await this.client();
      const share = await client.publish(note, {
        rotate,
        readAsset: rel => {
          const asset = this.store.resolveAsset(rel);
          return asset ? new Uint8Array(fs.readFileSync(asset.filePath)) : null;
        },
      });
      const state = this.readState();
      state.shares[noteId] = { ...share, contentHash: snapshotHash(note) };
      this.writeState(state);
      const result = { ...this.status(), share, dirty: false };
      this.onUpdate(noteId, result);
      return result;
    })().finally(() => {
      this.inFlight.delete(noteId);
    });
    this.inFlight.set(noteId, task);
    return task;
  }

  scheduleAutoUpdate(noteId, delayMs = 2000) {
    if (!this.isShared(noteId)) return false;
    const prev = this.autoTimers.get(noteId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(async () => {
      this.autoTimers.delete(noteId);
      if (!this.isShared(noteId)) return;
      let note;
      try { note = this.store.read(noteId); } catch { return; }
      const state = this.readState();
      const cached = state.shares[noteId];
      if (!cached) return;
      const hash = snapshotHash(note);
      if (cached.contentHash && cached.contentHash === hash) return;
      try {
        await this.publish(noteId);
        // If edits happened during the publish request, schedule one more pass.
        try {
          const latest = this.store.read(noteId);
          if (snapshotHash(latest) !== hash) this.scheduleAutoUpdate(noteId, 600);
        } catch {}
      } catch {}
    }, delayMs);
    timer.unref?.();
    this.autoTimers.set(noteId, timer);
    return true;
  }

  async revoke(noteId) {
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
    for (const timer of this.autoTimers.values()) clearTimeout(timer);
    this.autoTimers.clear();
  }
}

module.exports = { DesktopShare, snapshotHash, normalizeHttpsUrl };
