import { assetsIn } from './cloud-sync.js';
import { normalizeBaseUrl, extractTitle, clampShareTone } from './share-protocol.js';

export class ShareClient {
  constructor({ url, headers = {}, fetchImpl = globalThis.fetch } = {}) {
    this.url = normalizeBaseUrl(url);
    this.headers = headers;
    this.fetch = fetchImpl;
  }

  async request(path, options = {}) {
    if (!this.url) throw new Error('Share service URL is not configured');
    const res = await this.fetch(this.url + path, {
      ...options,
      redirect: 'error',
      headers: { ...this.headers, ...options.headers },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      let detail = '';
      try {
        const err = await res.json();
        detail = err?.error || '';
      } catch {}
      const msg = res.status === 401
        ? 'Share access key was rejected'
        : res.status === 413
          ? 'Note or image is too large to share'
          : detail ? `Share error (${res.status}): ${detail}` : `Share error (${res.status})`;
      const error = new Error(msg);
      error.status = res.status;
      throw error;
    }
    return res;
  }

  async get(noteId) {
    const res = await this.request(`/api/shares/${encodeURIComponent(noteId)}`, { method: 'GET' });
    const data = await res.json();
    return data.share || null;
  }

  async uploadAsset(noteId, relPath, bytes) {
    const file = String(relPath).replace(/^assets\//, '');
    await this.request(`/api/shares/${encodeURIComponent(noteId)}/assets/${encodeURIComponent(file)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
  }

  async publish(note, { readAsset, rotate = false, expectedVersion, expectedToken } = {}) {
    const requiredAssets = assetsIn(note);
    for (const rel of requiredAssets) {
      if (typeof readAsset !== 'function') throw new Error(`Image missing: ${rel}`);
      const bytes = await readAsset(rel);
      if (!bytes || !bytes.byteLength) throw new Error(`Image missing: ${rel}`);
      await this.uploadAsset(note.id, rel, bytes);
    }
    const payload = {
      title: extractTitle(note.content),
      content: note.content,
      tone: clampShareTone(note.tone),
      updated: note.updated || Date.now(),
      expectedVersion, expectedToken,
      ...(rotate ? { rotate: true } : {}),
    };
    const res = await this.request(`/api/shares/${encodeURIComponent(note.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return data.share;
  }

  async revoke(noteId) {
    await this.request(`/api/shares/${encodeURIComponent(noteId)}`, { method: 'DELETE' });
    return { ok: true };
  }
}
