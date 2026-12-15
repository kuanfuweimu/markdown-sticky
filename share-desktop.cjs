const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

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
  constructor({ store, safeStorage, fetchImpl }) {
    this.store = store;
    this.safeStorage = safeStorage;
    this.fetchImpl = fetchImpl;
    this.configPath = path.join(store.root, 'runtime', 'share-config.json');
    this.statePath = path.join(store.root, 'runtime', 'share-state.json');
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
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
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
      const merged = {
        ...remote,
        contentHash: cached && cached.token === remote.token && cached.publishedAt === remote.publishedAt ? cached.contentHash : null,
      };
      state.shares[noteId] = merged;
      this.writeState(state);
      return {
        ...status,
        share: remote,
        dirty: merged.contentHash ? merged.contentHash !== currentHash : false,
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
    return { ...this.status(), share, dirty: false };
  }

  async revoke(noteId) {
    const client = await this.client();
    await client.revoke(noteId);
    const state = this.readState();
    if (state.shares[noteId]) {
      delete state.shares[noteId];
      this.writeState(state);
    }
    return { ...this.status(), share: null, dirty: false };
  }
}

module.exports = { DesktopShare, snapshotHash, normalizeHttpsUrl };
