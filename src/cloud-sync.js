// Shared, storage-independent sync. The server assigns versions; device clocks never win conflicts.
export const MAX_SYNC_BYTES = 900_000;
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function payload(note) {
  if (note.deleted) return { id: note.id, deleted: true };
  return { id: note.id, content: note.content || '', tone: Number.isFinite(note.tone) ? note.tone : 100,
    folder: typeof note.folder === 'string' ? note.folder.trim().slice(0, 60) : '', archived: !!note.archived, conflictOf: note.conflictOf || null, updated: note.updated || 0 };
}
function normContent(text) {
  return String(text || '').replace(/\r\n/g, '\n').trimEnd();
}
function comparable(note) {
  if (!note) return null;
  if (note.deleted) return { id: note.id, deleted: true };
  return { id: note.id, content: normContent(note.content), tone: Number.isFinite(note.tone) ? note.tone : 100,
    folder: typeof note.folder === 'string' ? note.folder.trim().slice(0, 60) : '', archived: !!note.archived, conflictOf: note.conflictOf || null };
}
export const same = (a, b) => JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
export function shouldCreateConflictCopy(local, remoteNote, existingNotes, parentId) {
  if (!local || local.deleted) return false;
  const localNorm = normContent(local.content);
  const remoteNorm = remoteNote?.deleted ? '' : normContent(remoteNote?.content);
  // Metadata-only differences (tone / archived / updated), CRLF/trailing whitespace diffs, or empty drafts never justify cloning a duplicate note.
  if (!localNorm.trim() || localNorm === remoteNorm) return false;
  // Never mint a second conflict copy if an active sibling copy already holds identical content.
  if (existingNotes) {
    for (const note of Object.values(existingNotes)) {
      if (!note || note.deleted) continue;
      if (note.conflictOf === parentId && normContent(note.content) === localNorm) return false;
    }
  }
  return true;
}
export function assetsIn(note) {
  return [...new Set((note.content || '').match(/assets\/[a-f0-9-]{36}\.(?:png|jpg|jpeg|gif|webp|bmp|avif)/g) || [])];
}
export function validateNote(note, id) {
  if (!note || !UUID.test(id) || note.id !== id || typeof note.deleted !== 'undefined' && typeof note.deleted !== 'boolean') throw Error('Invalid note');
  if (!note.deleted && (typeof note.content !== 'string' || !Number.isFinite(note.tone) || note.tone < 0 || note.tone > 100 || typeof note.archived !== 'boolean' || !Number.isFinite(note.updated) || note.conflictOf != null && !UUID.test(note.conflictOf))) throw Error('Invalid note');
  if (new TextEncoder().encode(JSON.stringify(note)).length > MAX_SYNC_BYTES) throw Error('Note exceeds cloud limit (900 KB); local copy is safe');
  return payload(note);
}
export class CloudClient {
  constructor({ url, headers = {}, fetchImpl = globalThis.fetch }) {
    this.url = url.replace(/\/$/, ''); this.headers = headers; this.fetch = fetchImpl;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) throw Error('Cloud requires HTTPS');
  }
  async request(route, options = {}) {
    const res = await this.fetch(this.url + route, { ...options, redirect: 'error', credentials: 'same-origin',
      headers: { ...this.headers, ...options.headers }, signal: AbortSignal.timeout(30000) });
    if (!res.ok && res.status !== 409) throw Error(res.status === 401 || res.status === 403 ? 'Sign in or reconnect cloud sync' : `Cloud request failed (${res.status})`);
    return res;
  }
  async list() {
    const records = []; let after = '';
    do {
      const res = await this.request('/api/notes?after=' + encodeURIComponent(after));
      const page = await res.json();
      if (!Array.isArray(page.records)) throw Error('Invalid cloud response');
      records.push(...page.records); after = page.next || '';
    } while (after);
    return records;
  }
  async put(note, version) {
    validateNote(note, note.id);
    const res = await this.request('/api/notes/' + note.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: payload(note), version }) });
    const data = await res.json();
    return { ...data, conflict: res.status === 409 };
  }
  async upload(name, bytes) { await this.request('/api/' + name, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes }); }
  async download(name) { return new Uint8Array(await (await this.request('/api/' + name)).arrayBuffer()); }
}
export class SyncEngine {
  constructor({ adapter, client, onStatus = () => {}, uuid = () => crypto.randomUUID() }) {
    Object.assign(this, { adapter, client, onStatus, uuid }); this.running = null;
  }
  sync() {
    if (this.running) return this.running;
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }
  async run() {
    this.onStatus({ state: 'syncing', message: 'Syncing…' });
    let conflicts = 0;
    try {
      const remote = new Map((await this.client.list()).map(r => [r.note.id, r]));
      const ids = new Set([...Object.keys(this.adapter.snapshot()), ...Object.keys(this.adapter.bases()), ...remote.keys()]);
      for (const id of ids) {
        let server = remote.get(id) || null;
        for (let attempt = 0; attempt < 5; attempt++) {
          const base = this.adapter.bases()[id] || null;
          let local = this.adapter.snapshot()[id] || (base ? { id, deleted: true } : null);
          if (!base && !server && local && !local.deleted && !local.content && !local.folder && !local.archived) break;
          if (server && (!Number.isSafeInteger(server.version) || server.version < 1)) throw Error('Invalid cloud version');
          if (server) validateNote(server.note, id);
          // Never interpret a missing server row as deletion: tombstones are explicit.
          if (!server && base) throw Error('Cloud history is missing; local notes are kept');
          if (server && same(local, server.note)) { this.adapter.setBase(id, server); break; }
          const localChanged = local && (!base || !same(local, base.note));
          const remoteChanged = server && (!base || server.version !== base.version);
          if (remoteChanged) {
            // Downloads may yield. Re-read local state afterwards before deciding whether to preserve it.
            for (const name of assetsIn(server.note)) if (!await this.adapter.asset(name)) await this.adapter.storeAsset(name, await this.client.download(name));
            local = this.adapter.snapshot()[id] || (base ? { id, deleted: true } : null);
            if (local && !same(local, server.note) && (!base || !same(local, base.note))
              && shouldCreateConflictCopy(local, server.note, this.adapter.snapshot(), id)) {
              const copy = { ...payload(local), id: this.uuid(), conflictOf: id, updated: Date.now() };
              this.adapter.apply(copy); ids.add(copy.id); conflicts++;
            }
            // A local deletion loses to a concurrent remote edit; the edited note remains available.
            this.adapter.apply(server.note); this.adapter.setBase(id, server); break;
          }
          if (!local || !localChanged) break;
          for (const name of assetsIn(local)) {
            const bytes = await this.adapter.asset(name);
            if (!bytes) throw Error('Image missing locally; note is kept pending');
            if (!this.adapter.uploaded(name)) { await this.client.upload(name, bytes); this.adapter.markUploaded(name); }
          }
          const sent = payload(local);
          const response = await this.client.put(sent, base?.version || 0);
          if (response.conflict) { server = response.record; if (!server) throw Error('Cloud conflict without current record'); continue; }
          this.adapter.setBase(id, { note: sent, version: response.version });
          // Do not replace local data after an upload: typing may have continued during the request.
          break;
        }
      }
      const pending = Object.entries(this.adapter.snapshot()).some(([id, n]) => (n.content || n.folder || n.deleted || this.adapter.bases()[id]) && !same(n, this.adapter.bases()[id]?.note));
      const result = { state: pending ? 'pending' : 'synced', message: pending ? 'Local changes waiting to sync' : conflicts ? `Synced / ${conflicts} conflict copies kept` : 'Synced', conflicts, at: Date.now() };
      this.onStatus(result); this.adapter.notify?.(); return result;
    } catch (error) {
      const result = { state: 'error', message: error.message || 'Offline / changes saved on this device' };
      this.onStatus(result); throw error;
    }
  }
}
