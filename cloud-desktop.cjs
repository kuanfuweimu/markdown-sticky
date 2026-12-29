const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function defaultFetch() {
  try {
    const electron = require('electron');
    if (electron?.net?.fetch) {
      return (url, options) => electron.net.fetch(url, options);
    }
  } catch {}
  return globalThis.fetch;
}

class DesktopAdapter {
  constructor(store, onChange, { workspace = null, calendar = null, getSecretKey = null, isEditing = null } = {}) {
    this.store = store;
    this.notify = onChange;
    this.workspace = workspace;
    this.calendar = calendar;
    this.getSecretKey = getSecretKey;
    this.isEditingFn = isEditing;
    this.file = path.join(store.root, 'runtime', 'cloud-state.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.state = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { bases: {}, uploaded: {}, lastCommit: null, seenCommits: [], extraBases: {} };
    if (!this.state.bases || typeof this.state.bases !== 'object') this.state.bases = {};
    if (!this.state.uploaded || typeof this.state.uploaded !== 'object') this.state.uploaded = {};
    if (!Array.isArray(this.state.seenCommits)) this.state.seenCommits = this.state.lastCommit ? [this.state.lastCommit] : [];
    if (!this.state.extraBases || typeof this.state.extraBases !== 'object') this.state.extraBases = {};
  }
  persist() { this.store.atomic(this.file, JSON.stringify(this.state)); }
  snapshot() {
    this.store.sync();
    const notes = {};
    for (const n of this.store.list({ sync: false })) {
      notes[n.id] = this.store.readCached ? this.store.readCached(n.id) : this.store.read(n.id);
    }
    for (const id of Object.keys(this.state.bases)) if (!notes[id]) notes[id] = { id, deleted: true };
    return notes;
  }
  isEditing(id) {
    try { return !!(this.isEditingFn && this.isEditingFn(id)); }
    catch { return false; }
  }
  readOne(id) {
    // Always read fresh from disk so concurrent local edits made during async cloud downloads are never missed.
    try { this.store.sync(); } catch {}
    if (!this.store.present.has(id) || this.store.meta[id]?.cloudDeleted) {
      return this.state.bases[id] ? { id, deleted: true } : null;
    }
    try { return this.store.read(id); }
    catch { return this.state.bases[id] ? { id, deleted: true } : null; }
  }
  bases() { return this.state.bases; }
  setBase(id, record) {
    const previous = this.state.bases[id];
    this.state.bases[id] = record;
    try { this.persist(); } catch (e) { this.state.bases[id] = previous; throw e; }
  }
  setBases(entries) {
    if (!entries || !entries.length) return;
    const prev = {};
    for (const [id, record] of entries) {
      prev[id] = this.state.bases[id];
      this.state.bases[id] = record;
    }
    try { this.persist(); }
    catch (e) {
      for (const [id, old] of Object.entries(prev)) {
        if (old === undefined) delete this.state.bases[id];
        else this.state.bases[id] = old;
      }
      throw e;
    }
  }
  extraBases() { return this.state.extraBases; }
  setExtraBase(name, record) {
    const previous = this.state.extraBases[name];
    this.state.extraBases[name] = record;
    try { this.persist(); } catch (e) { this.state.extraBases[name] = previous; throw e; }
  }
  extraFiles() {
    const out = {};
    if (this.workspace) {
      const ws = this.workspace.exportCloudJson?.();
      if (typeof ws === 'string') out['workspace.json'] = ws;
    }
    if (this.calendar) {
      const cal = this.calendar.exportCloudState?.(this.getSecretKey?.());
      if (typeof cal === 'string') out['calendar-sync.json'] = cal;
    }
    return out;
  }
  applyExtraFile(name, text) {
    if (name === 'workspace.json' && this.workspace) {
      return !!this.workspace.importCloudJson?.(text);
    }
    if (name === 'calendar-sync.json' && this.calendar) {
      return !!this.calendar.importCloudState?.(text, this.getSecretKey?.());
    }
    return false;
  }
  lastCommit() { return this.state.lastCommit || null; }
  hasSeenCommit(sha) {
    return !!(sha && Array.isArray(this.state.seenCommits) && this.state.seenCommits.includes(sha));
  }
  setLastCommit(sha) {
    const clean = sha || null;
    const prevCommit = this.state.lastCommit;
    const prevSeen = Array.isArray(this.state.seenCommits) ? [...this.state.seenCommits] : [];
    if (clean && !this.state.seenCommits.includes(clean)) {
      this.state.seenCommits.push(clean);
      if (this.state.seenCommits.length > 80) this.state.seenCommits = this.state.seenCommits.slice(-80);
    }
    if (this.state.lastCommit === clean && prevSeen.length === this.state.seenCommits.length) return;
    this.state.lastCommit = clean;
    try { this.persist(); }
    catch (e) { this.state.lastCommit = prevCommit; this.state.seenCommits = prevSeen; throw e; }
  }
  reset() {
    this.state = { bases: {}, uploaded: {}, lastCommit: null, seenCommits: [], extraBases: {} };
    this.persist();
  }
  apply(note) {
    const s = this.store;
    if (note.deleted) {
      // Remote deletion retains the Markdown on disk for recovery, hidden from the active library.
      if (s.meta[note.id]) { s.meta[note.id].cloudDeleted = true; s.commit(); }
      return;
    }
    if (!s.meta[note.id]) s.meta[note.id] = { id: note.id, mode: 'rich', pinned: false };
    const file = s.file(note.id);
    let existing = null;
    try { existing = fs.readFileSync(file, 'utf8'); } catch {}
    if (existing !== note.content) {
      s.atomic(file, note.content);
    }
    Object.assign(s.meta[note.id], {
      folder: note.folder ?? s.meta[note.id].folder ?? '',
      tone: note.tone,
      archived: note.archived,
      updated: note.updated,
      conflictOf: note.conflictOf,
      cloudDeleted: false,
    });
    s.commit();
    s.sync();
    // sync() may notice the changed file and assign mtime; use server metadata to avoid another upload.
    s.meta[note.id].updated = note.updated;
    s.commit();
  }
  asset(name) {
    const a = this.store.resolveAsset(name);
    return a ? new Uint8Array(fs.readFileSync(a.filePath)) : null;
  }
  storeAsset(name, bytes) {
    if (!/^assets\/[a-f0-9-]{36}\.(png|jpg|jpeg|gif|webp|bmp|avif)$/.test(name)) throw Error('Invalid image path');
    const file = path.join(this.store.root, 'notes', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.store.atomicBinary(file, Buffer.from(bytes));
  }
  uploaded(name) { return !!this.state.uploaded[name]; }
  markUploaded(name) { this.state.uploaded[name] = true; this.persist(); }
}

class DesktopCloud {
  constructor({ store, safeStorage, onChange, onStatus, fetchImpl, apiBase, workspace = null, calendar = null, isEditing = null }) {
    Object.assign(this, { store, safeStorage, onChange, onStatus, fetchImpl, apiBase, workspace, calendar, isEditing });
    this.state = { state: 'disabled', message: 'Not configured' };
    this.configPath = path.join(store.root, 'runtime', 'cloud-config.json');
    this.debounceTimer = null;
    this.pendingResync = false;
    this.lastFocusCheck = 0;
  }

  config() {
    if (!fs.existsSync(this.configPath)) return null;
    try { return JSON.parse(fs.readFileSync(this.configPath, 'utf8')); }
    catch { return null; }
  }

  isGitHubConfig(cfg) {
    return !!(cfg && (cfg.provider === 'github' || cfg.repo));
  }

  status() {
    const c = this.config();
    const configured = !!(c && c.protected && (c.repo || c.url));
    const provider = configured ? (this.isGitHubConfig(c) ? 'github' : 'worker') : null;
    const url = configured
      ? (provider === 'github' ? `https://github.com/${c.repo}` : (c.url || ''))
      : '';
    return {
      ...this.state,
      provider,
      repo: c?.repo || '',
      branch: c?.branch || 'main',
      enabled: configured,
      configured,
      url,
    };
  }

  decryptSecret(config) {
    if (!this.safeStorage.isEncryptionAvailable()) throw Error('Windows credential encryption unavailable');
    return JSON.parse(this.safeStorage.decryptString(Buffer.from(config.protected, 'base64')));
  }

  resolveFetch() {
    return this.fetchImpl || defaultFetch();
  }

  async client() {
    const config = this.config();
    if (!config) throw Error('Cloud is not configured for this installation');
    const secret = this.decryptSecret(config);
    const fetchImpl = this.resolveFetch();
    if (this.isGitHubConfig(config)) {
      const { GitHubClient } = await import('./src/github-sync.js');
      return new GitHubClient({
        repo: config.repo,
        branch: config.branch || 'main',
        token: secret.token,
        ...(this.apiBase ? { apiBase: this.apiBase } : {}),
        fetchImpl,
      });
    }
    const { CloudClient } = await import('./src/cloud-sync.js');
    return new CloudClient({
      url: config.url,
      headers: {
        ...(secret.serviceToken ? { 'OAI-Sites-Authorization': 'Bearer ' + secret.serviceToken } : {}),
        'X-Sticky-Device-Key': secret.deviceKey,
      },
      fetchImpl,
    });
  }

  async configure({ repo, branch = 'main', token }) {
    const { GitHubClient, normalizeRepo, normalizeBranch } = await import('./src/github-sync.js');
    const cleanRepo = normalizeRepo(repo);
    const cleanBranch = normalizeBranch(branch);
    const existing = this.config();
    let finalToken = typeof token === 'string' && token.trim() ? token.trim() : '';
    if (!finalToken && existing && this.isGitHubConfig(existing) && existing.protected) {
      finalToken = this.decryptSecret(existing).token || '';
    }
    if (!finalToken) throw Error('Enter a GitHub access token');

    const probe = new GitHubClient({
      repo: cleanRepo,
      branch: cleanBranch,
      token: finalToken,
      ...(this.apiBase ? { apiBase: this.apiBase } : {}),
      fetchImpl: this.resolveFetch(),
    });
    const verified = await probe.verifyRepo();

    if (!this.safeStorage.isEncryptionAvailable()) throw Error('Windows credential encryption unavailable');
    const encrypted = this.safeStorage.encryptString(JSON.stringify({ token: finalToken })).toString('base64');

    const targetChanged = !existing || !this.isGitHubConfig(existing)
      || existing.repo !== verified.repo || (existing.branch || 'main') !== cleanBranch;
    this.stop();
    if (targetChanged) {
      new DesktopAdapter(this.store, this.onChange).reset();
    }
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    this.store.atomic(this.configPath, JSON.stringify({
      provider: 'github',
      repo: verified.repo,
      branch: cleanBranch,
      url: verified.htmlUrl,
      protected: encrypted,
      enabled: true,
    }));
    await this.start();
    return this.status();
  }

  async disconnect() {
    this.stop();
    if (fs.existsSync(this.configPath)) {
      fs.rmSync(this.configPath, { force: true });
    }
    this.state = { state: 'disabled', message: 'Not configured' };
    this.onStatus?.(this.status());
    return this.status();
  }

  async pair() {
    const config = this.config();
    if (this.isGitHubConfig(config)) throw Error('Device pairing is only used with private Worker sync');
    const client = await this.client();
    const res = await client.request('/api/pair', { method: 'POST' });
    const { code, expires } = await res.json();
    return { code, expires, url: config.url.replace(/\/$/, '') + '/#pair=' + code };
  }

  async devices() {
    const config = this.config();
    if (this.isGitHubConfig(config)) return { devices: [] };
    return (await (await this.client()).request('/api/devices')).json();
  }

  async revoke(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid device');
    return (await (await this.client()).request('/api/devices/' + id, { method: 'DELETE' })).json();
  }

  async start() {
    if (this.engine) return this.sync();
    const config = this.config();
    if (!config || !config.protected) {
      this.state = { state: 'disabled', message: 'Not configured' };
      this.onStatus?.(this.status());
      return this.status();
    }
    const client = await this.client();
    const adapter = new DesktopAdapter(this.store, this.onChange, {
      workspace: this.workspace,
      calendar: this.calendar,
      getSecretKey: () => client.token || null,
      isEditing: this.isEditing,
    });
    const onStatus = s => {
      this.state = s;
      this.onStatus?.(this.status());
    };
    if (this.isGitHubConfig(config)) {
      const { GitHubSyncEngine } = await import('./src/github-sync.js');
      this.engine = new GitHubSyncEngine({ adapter, client, uuid: randomUUID, onStatus });
    } else {
      const { SyncEngine } = await import('./src/cloud-sync.js');
      this.engine = new SyncEngine({ adapter, client, uuid: randomUUID, onStatus });
    }
    clearInterval(this.timer);
    const intervalMs = this.isGitHubConfig(config) ? 30000 : 15000;
    this.timer = setInterval(() => {
      this.sync().catch(() => {});
    }, intervalMs);
    this.timer.unref();
    return this.sync();
  }

  async sync() {
    if (!this.engine) {
      const cfg = this.config();
      if (cfg && cfg.protected) return this.start();
      return this.status();
    }
    clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    const result = await this.engine.sync();
    // Keep existing conflict copies. Identical text does not imply identical metadata or usage.
    if (this.pendingResync || result?.state === 'pending') {
      this.pendingResync = false;
      this.scheduleSync(600);
    }
    return result;
  }

  scheduleSync(delayMs = 2500) {
    const cfg = this.config();
    if (!cfg || !cfg.protected) return;
    if (this.engine?.running) {
      this.pendingResync = true;
      return;
    }
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.sync().catch(() => {});
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  syncOnFocus() {
    const cfg = this.config();
    if (!cfg || !cfg.protected) return;
    const now = Date.now();
    if (now - this.lastFocusCheck < 15000) return;
    this.lastFocusCheck = now;
    this.sync().catch(() => {});
  }

  async flushBeforeQuit(timeoutMs = 4000) {
    const cfg = this.config();
    if (!cfg || !cfg.protected) return;
    const needsPush = !!(this.debounceTimer || this.pendingResync || this.engine?.hasLocalPending?.());
    clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    if (!needsPush && !this.engine?.running) return;
    try {
      await Promise.race([
        this.sync(),
        new Promise(resolve => {
          const t = setTimeout(resolve, timeoutMs);
          t.unref?.();
        }),
      ]);
    } catch {}
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.debounceTimer);
    this.timer = null;
    this.debounceTimer = null;
    this.pendingResync = false;
    this.engine = null;
  }
}

module.exports = { DesktopAdapter, DesktopCloud };
