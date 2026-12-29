import { payload, same, shouldCreateConflictCopy, assetsIn, validateNote, UUID, MAX_SYNC_BYTES } from './cloud-sync.js';

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const NOTE_PATH_RE = /^notes\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.md$/;
const SAFE_EXTRA_PATH_RE = /^[a-z0-9][a-z0-9._-]{0,63}\.json$/;
const SAFE_ASSET_REF_RE = /^assets\/[a-zA-Z0-9._-]+$/;

function extractWorkspaceAssets(rawJson) {
  const out = new Set();
  if (!rawJson) return out;
  try {
    const parsed = JSON.parse(rawJson);
    const boards = parsed?.referBoards;
    if (!boards || typeof boards !== 'object') return out;
    for (const board of Object.values(boards)) {
      if (!board || board.deleted || !board.cards) continue;
      for (const card of Object.values(board.cards)) {
        if (!card || typeof card !== 'object') continue;
        for (const field of ['src', 'imageSrc']) {
          const val = typeof card[field] === 'string' ? card[field].trim() : '';
          if (SAFE_ASSET_REF_RE.test(val)) out.add(val);
        }
      }
    }
  } catch {}
  return out;
}

function toBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary);
}

function fromBase64(b64) {
  const cleaned = String(b64 || '').replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(cleaned, 'base64'));
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function extractTitle(content) {
  const lines = String(content || '').split(/\r?\n/);
  const first = lines.find(line => line.trim());
  return first ? first.replace(/^#+\s*/, '').slice(0, 70) || 'Untitled' : 'Untitled';
}

async function gitBlobSha(text) {
  const content = new TextEncoder().encode(String(text ?? ''));
  const header = new TextEncoder().encode(`blob ${content.byteLength}\0`);
  const full = new Uint8Array(header.byteLength + content.byteLength);
  full.set(header, 0);
  full.set(content, header.byteLength);
  const digest = await globalThis.crypto.subtle.digest('SHA-1', full);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeRepo(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('Enter a GitHub repository (owner/repo)');
  value = value
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!REPO_RE.test(value) || value.includes('..')) {
    throw new Error('Use owner/repo format (for example, name/mulanotes-cloud)');
  }
  return value;
}

export function normalizeBranch(raw) {
  const value = String(raw || 'main').trim() || 'main';
  if (!BRANCH_RE.test(value) || value.startsWith('/') || value.endsWith('/') || value.includes('..')) {
    throw new Error('Invalid branch name');
  }
  return value;
}

export class GitHubClient {
  constructor({ repo, branch = 'main', token, apiBase = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
    this.repo = normalizeRepo(repo);
    this.branch = normalizeBranch(branch);
    this.token = String(token || '').trim();
    if (!this.token) throw new Error('Enter a GitHub access token');
    this.apiBase = String(apiBase || 'https://api.github.com').replace(/\/+$/, '');
    const parsed = new URL(this.apiBase);
    if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) {
      throw new Error('GitHub API requires HTTPS');
    }
    const rawFetch = fetchImpl || globalThis.fetch;
    this.fetch = (...args) => rawFetch.apply(globalThis, args);
  }

  repoUrl() {
    return `https://github.com/${this.repo}`;
  }

  async request(route, { allowStatuses = [], ...options } = {}) {
    const res = await this.fetch(this.apiBase + route, {
      ...options,
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + this.token,
        'X-GitHub-Api-Version': '2022-11-28',
        'Cache-Control': 'no-cache, no-store, max-age=0',
        Pragma: 'no-cache',
        ...(typeof window === 'undefined' ? { 'User-Agent': 'MulaNotes-CloudSync' } : {}),
        ...options.headers,
      },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok && !allowStatuses.includes(res.status)) {
      if (res.status === 429) {
        throw new Error('GitHub rate limit reached / will auto-retry shortly');
      }
      if (res.status === 403) {
        const retryAfter = res.headers?.get?.('retry-after');
        const remaining = res.headers?.get?.('x-ratelimit-remaining');
        let detail = '';
        try { detail = String((await res.json())?.message || ''); } catch {}
        if (retryAfter || remaining === '0' || /rate limit|abuse|secondary/i.test(detail)) {
          throw new Error('GitHub rate limit reached / will auto-retry shortly');
        }
        throw new Error('GitHub token lacks repository access');
      }
      if (res.status === 401) {
        throw new Error('GitHub token is invalid or expired');
      }
      if (res.status === 404) {
        throw new Error(`GitHub repository ${this.repo} or branch ${this.branch} not found`);
      }
      throw new Error(`GitHub sync failed (${res.status})`);
    }
    return res;
  }

  async verifyRepo() {
    const res = await this.request(`/repos/${this.repo}`);
    const data = await res.json();
    if (data.private !== true) {
      throw new Error('Please use a private GitHub repository for note sync');
    }
    return {
      repo: data.full_name || this.repo,
      defaultBranch: data.default_branch || this.branch,
      htmlUrl: data.html_url || this.repoUrl(),
      private: true,
    };
  }

  async getBranchHead() {
    const encoded = this.branch.split('/').map(encodeURIComponent).join('/');
    const res = await this.request(`/repos/${this.repo}/git/ref/heads/${encoded}?_ts=${Date.now()}`, {
      allowStatuses: [404, 409],
    });
    if (res.status === 404 || res.status === 409) return null;
    const data = await res.json();
    const sha = data?.object?.sha;
    if (!sha) throw new Error('Invalid GitHub branch reference');
    return { commitSha: sha };
  }

  async getCommitTree(commitSha) {
    const res = await this.request(`/repos/${this.repo}/git/commits/${encodeURIComponent(commitSha)}`);
    const data = await res.json();
    if (!data?.tree?.sha) throw new Error('Invalid GitHub commit response');
    return { commitSha, treeSha: data.tree.sha };
  }

  async getTree(treeSha) {
    const res = await this.request(`/repos/${this.repo}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`);
    const data = await res.json();
    if (!Array.isArray(data?.tree)) throw new Error('Invalid GitHub tree response');
    const entries = new Map();
    for (const item of data.tree) {
      if (item && item.type === 'blob' && typeof item.path === 'string' && typeof item.sha === 'string') {
        entries.set(item.path, { sha: item.sha, size: item.size || 0 });
      }
    }
    return entries;
  }

  async getBlobBytes(blobSha) {
    const res = await this.request(`/repos/${this.repo}/git/blobs/${encodeURIComponent(blobSha)}`);
    const data = await res.json();
    if (data?.encoding === 'base64') return fromBase64(data.content);
    if (typeof data?.content === 'string') return new TextEncoder().encode(data.content);
    throw new Error('Invalid GitHub blob response');
  }

  async getBlobText(blobSha) {
    const bytes = await this.getBlobBytes(blobSha);
    return new TextDecoder().decode(bytes);
  }

  async createBlobBytes(bytes) {
    const res = await this.request(`/repos/${this.repo}/git/blobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: toBase64(bytes), encoding: 'base64' }),
    });
    const data = await res.json();
    if (!data?.sha) throw new Error('Failed to upload binary blob to GitHub');
    return data.sha;
  }

  async createBlobText(text) {
    const res = await this.request(`/repos/${this.repo}/git/blobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: String(text ?? ''), encoding: 'utf-8' }),
    });
    const data = await res.json();
    if (!data?.sha) throw new Error('Failed to upload text blob to GitHub');
    return data.sha;
  }

  async bootstrapEmptyRepo(initialMeta) {
    const jsonText = JSON.stringify(initialMeta, null, 2) + '\n';
    const res = await this.request(`/repos/${this.repo}/contents/sync-meta.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'chore: initialize MulaNotes cloud sync',
        content: toBase64(new TextEncoder().encode(jsonText)),
        branch: this.branch,
      }),
    });
    const data = await res.json();
    const commitSha = data?.commit?.sha;
    if (!commitSha) throw new Error('Failed to initialize GitHub sync repository');
    return { commitSha, treeSha: data?.commit?.tree?.sha || null };
  }

  async commitTree({ parentSha, baseTreeSha, entries, message }) {
    // Chunk large inline-content tree updates so hundreds of notes commit in a few requests without hitting payload or rate limits.
    const MAX_CHUNK_ITEMS = 150;
    const MAX_CHUNK_BYTES = 3_000_000;
    const chunks = [];
    let current = [];
    let currentBytes = 0;
    for (const entry of entries) {
      const size = typeof entry.content === 'string' ? entry.content.length * 2 + 128 : 160;
      if (current.length >= MAX_CHUNK_ITEMS || (current.length > 0 && currentBytes + size > MAX_CHUNK_BYTES)) {
        chunks.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(entry);
      currentBytes += size;
    }
    if (current.length) chunks.push(current);

    let currentTreeSha = baseTreeSha || null;
    for (const chunk of chunks) {
      const treeRes = await this.request(`/repos/${this.repo}/git/trees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(currentTreeSha ? { base_tree: currentTreeSha } : {}),
          tree: chunk,
        }),
      });
      const treeData = await treeRes.json();
      if (!treeData?.sha) throw new Error('Failed to create GitHub tree');
      currentTreeSha = treeData.sha;
    }

    const commitRes = await this.request(`/repos/${this.repo}/git/commits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        tree: currentTreeSha,
        parents: [parentSha],
      }),
    });
    const commitData = await commitRes.json();
    if (!commitData?.sha) throw new Error('Failed to create GitHub commit');

    const encoded = this.branch.split('/').map(encodeURIComponent).join('/');
    const refRes = await this.request(`/repos/${this.repo}/git/refs/heads/${encoded}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: commitData.sha, force: false }),
      allowStatuses: [422],
    });
    if (refRes.status === 422) {
      return { conflict: true };
    }
    return { conflict: false, commitSha: commitData.sha, treeSha: currentTreeSha };
  }
}

export class GitHubSyncEngine {
  constructor({ adapter, client, onStatus = () => {}, uuid = () => crypto.randomUUID() }) {
    Object.assign(this, { adapter, client, onStatus, uuid });
    this.running = null;
  }

  hasExtraPending() {
    const extras = this.adapter.extraFiles?.() || {};
    const extraBases = this.adapter.extraBases?.() || {};
    for (const [name, text] of Object.entries(extras)) {
      if (!SAFE_EXTRA_PATH_RE.test(name) || typeof text !== 'string') continue;
      if (extraBases[name]?.text !== text) return true;
    }
    return false;
  }

  hasLocalPending() {
    const snapshot = this.adapter.snapshot();
    const bases = this.adapter.bases();
    const ids = new Set([...Object.keys(snapshot), ...Object.keys(bases)]);
    for (const id of ids) {
      const base = bases[id] || null;
      const local = snapshot[id] || (base ? { id, deleted: true } : null);
      if (!base && local && !local.deleted && !local.content && !local.folder && !local.archived) continue;
      if (local && (!base || !same(local, base.note))) return true;
    }
    return this.hasExtraPending();
  }

  sync() {
    if (this.running) return this.running;
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  async loadRemoteState(head) {
    if (!head) {
      return { baseTreeSha: null, remoteTree: new Map(), remoteMeta: { schema: 1, notes: {} }, records: new Map() };
    }
    const { treeSha } = await this.client.getCommitTree(head.commitSha);
    const remoteTree = await this.client.getTree(treeSha);

    let remoteMeta = { schema: 1, notes: {} };
    const metaEntry = remoteTree.get('sync-meta.json');
    if (metaEntry) {
      const raw = await this.client.getBlobText(metaEntry.sha);
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.notes && typeof parsed.notes === 'object') {
        remoteMeta = { schema: 1, notes: parsed.notes };
      }
    }

    const bases = this.adapter.bases();
    const records = new Map();
    const discoveredIds = new Set(Object.keys(remoteMeta.notes).filter(id => UUID.test(id)));
    for (const filePath of remoteTree.keys()) {
      const match = filePath.match(NOTE_PATH_RE);
      if (match) discoveredIds.add(match[1]);
    }

    const toFetch = [];
    for (const id of discoveredIds) {
      const meta = remoteMeta.notes[id] || null;
      const blobEntry = remoteTree.get(`notes/${id}.md`) || null;
      if (meta?.deleted || !blobEntry) continue;
      const base = bases[id];
      if (!(base?.blobSha && base.blobSha === blobEntry.sha && base.note && !base.note.deleted)) {
        toFetch.push({ id, sha: blobEntry.sha });
      }
    }

    const fetchedTexts = new Map();
    if (toFetch.length) {
      let cursor = 0;
      let completed = 0;
      const total = toFetch.length;
      const workers = Array.from({ length: Math.min(12, total) }, async () => {
        while (cursor < total) {
          const item = toFetch[cursor++];
          const text = await this.client.getBlobText(item.sha);
          fetchedTexts.set(item.id, text);
          completed++;
          if (total > 10 && (completed === total || completed % 10 === 0)) {
            this.onStatus({ state: 'syncing', message: `Downloading ${completed}/${total} notes…` });
          }
        }
      });
      await Promise.all(workers);
    }

    for (const id of discoveredIds) {
      const meta = remoteMeta.notes[id] || null;
      const blobEntry = remoteTree.get(`notes/${id}.md`) || null;

      if (meta?.deleted) {
        const version = Number.isSafeInteger(meta.version) && meta.version >= 1 ? meta.version : 1;
        records.set(id, {
          note: validateNote({ id, deleted: true }, id),
          version,
          blobSha: null,
        });
        continue;
      }

      if (!blobEntry && !meta) continue;
      const base = bases[id];
      let content = '';
      if (blobEntry) {
        if (base?.blobSha && base.blobSha === blobEntry.sha && base.note && !base.note.deleted) {
          content = base.note.content || '';
        } else {
          content = fetchedTexts.get(id) ?? '';
        }
      }

      const rawVersion = Number.isSafeInteger(meta?.version) && meta.version >= 1 ? meta.version : 1;
      const editedDirectlyOnGitHub = !!(blobEntry && meta?.contentSha && blobEntry.sha !== meta.contentSha);
      const version = editedDirectlyOnGitHub ? rawVersion + 1 : rawVersion;
      const note = validateNote({
        id,
        content,
        tone: Number.isFinite(meta?.tone) ? meta.tone : 100,
        folder: meta?.folder,
        archived: !!meta?.archived,
        conflictOf: meta?.conflictOf || null,
        updated: Number.isFinite(meta?.updated) ? meta.updated : Date.now(),
      }, id);

      records.set(id, {
        note,
        version,
        blobSha: blobEntry ? blobEntry.sha : null,
      });
    }

    return { baseTreeSha: treeSha, remoteTree, remoteMeta, records };
  }

  async run() {
    this.onStatus({ state: 'syncing', message: 'Syncing…' });
    let conflicts = 0;
    let pulledAny = false;

    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        let head = await this.client.getBranchHead();
        const lastCommit = this.adapter.lastCommit?.() || null;

        if (head && lastCommit && head.commitSha === lastCommit && !this.hasLocalPending()) {
          const result = { state: 'synced', message: 'Auto-synced', conflicts: 0, at: Date.now() };
          this.onStatus(result);
          return result;
        }

        // Guard against stale HTTP cache / GitHub read-replica lag returning an older ancestor commit we already passed.
        // Never treat a previously-seen older commit as a newer remote change that rolls back local notes!
        if (head && lastCommit && head.commitSha !== lastCommit && this.adapter.hasSeenCommit?.(head.commitSha)) {
          const pending = this.hasLocalPending();
          const result = {
            state: pending ? 'pending' : 'synced',
            message: pending ? 'Waiting for GitHub to catch up…' : 'Auto-synced',
            conflicts: 0,
            at: Date.now(),
          };
          this.onStatus(result);
          return result;
        }

        const { baseTreeSha, remoteTree, remoteMeta, records } = await this.loadRemoteState(head);
        let commitParentSha = head?.commitSha || null;
        let commitBaseTreeSha = baseTreeSha;
        // Real GitHub rejects POST /git/blobs on an empty repository (HTTP 409) until at least one commit exists.
        const ensureRepoInitialized = async () => {
          if (commitParentSha) return;
          const init = await this.client.bootstrapEmptyRepo({ schema: 1, notes: {} });
          commitParentSha = init.commitSha;
          commitBaseTreeSha = init.treeSha || (await this.client.getCommitTree(commitParentSha)).treeSha;
          head = { commitSha: commitParentSha };
        };

        const bases = this.adapter.bases();
        const snapshot = this.adapter.snapshot();
        const ids = new Set([...Object.keys(snapshot), ...Object.keys(bases), ...records.keys()]);

        const treeEntries = [];
        const nextMetaNotes = { ...remoteMeta.notes };
        const matchedBases = [];
        const pendingUploads = [];
        const pushed = [];
        const pushedExtras = [];
        const queuedAssets = new Set();

        const readLocal = (id, fresh = false) => {
          const base = this.adapter.bases()[id] || null;
          if (!fresh && Object.prototype.hasOwnProperty.call(snapshot, id)) return snapshot[id];
          if (this.adapter.readOne) return this.adapter.readOne(id);
          return this.adapter.snapshot()[id] || (base ? { id, deleted: true } : null);
        };

        for (const id of ids) {
          const base = this.adapter.bases()[id] || null;
          const remote = records.get(id) || null;
          let local = readLocal(id, false);

          if (!base && !remote && local && !local.deleted && !local.content && !local.folder && !local.archived) continue;
          if (!remote && base) {
            // Never interpret missing server history as deletion when a sync base already exists.
            throw new Error('Cloud history is missing; local notes are kept');
          }

          if (remote && local && same(local, remote.note)) {
            if (!base || base.version !== remote.version || base.blobSha !== remote.blobSha) {
              matchedBases.push([id, { note: payload(remote.note), version: remote.version, blobSha: remote.blobSha }]);
            }
            continue;
          }

          const localChanged = !!(local && (!base || !same(local, base.note)));
          // Never regress a note to an older remote version (protects against stale cache or GitHub replica lag).
          const remoteIsOlderVersion = !!(base && remote && Number.isFinite(base.version) && Number.isFinite(remote.version) && remote.version < base.version);
          const remoteChanged = !!(remote && !remoteIsOlderVersion && (
            !base
            || remote.version !== base.version
            || (remote.blobSha && remote.blobSha !== base.blobSha)
            || !same(remote.note, base.note)
          ));

          if (remoteChanged) {
            if (!remote.note.deleted) {
              for (const assetName of assetsIn(remote.note)) {
                if (!await this.adapter.asset(assetName)) {
                  const assetEntry = remoteTree.get('notes/' + assetName);
                  if (!assetEntry) throw new Error(`Cloud image missing (${assetName})`);
                  const bytes = await this.client.getBlobBytes(assetEntry.sha);
                  await this.adapter.storeAsset(assetName, bytes);
                }
              }
            }
            // Re-read local state freshly from disk after async downloads so concurrent typing is never lost.
            local = readLocal(id, true);
            const hasConcurrentLocalEdit = !!(local && !local.deleted && !same(local, remote.note) && (!base || !same(local, base.note)));
            // If this note is currently open in an editor on this device and has local edits, NEVER clobber
            // the user's open window with the older remote version: keep local edits in place and preserve
            // the remote version as a conflict sibling, then push the local note as remote.version + 1.
            if (hasConcurrentLocalEdit && this.adapter.isEditing?.(id)) {
              if (!remote.note.deleted && shouldCreateConflictCopy(remote.note, local, snapshot, id)) {
                const copy = { ...payload(remote.note), id: this.uuid(), conflictOf: id, updated: remote.note.updated || Date.now() };
                this.adapter.apply(copy);
                snapshot[copy.id] = copy;
                ids.add(copy.id);
                conflicts++;
              }
              const sent = validateNote(payload(local), id);
              if (new TextEncoder().encode(JSON.stringify(sent)).length > MAX_SYNC_BYTES) {
                throw new Error('Note exceeds cloud limit (900 KB); local copy is safe');
              }
              const nextVersion = Math.max(remote.version || 0, base?.version || 0) + 1;
              pendingUploads.push({ id, sent, nextVersion });
              pulledAny = true;
              continue;
            }
            if (hasConcurrentLocalEdit && shouldCreateConflictCopy(local, remote.note, snapshot, id)) {
              const copy = { ...payload(local), id: this.uuid(), conflictOf: id, updated: Date.now() };
              this.adapter.apply(copy);
              snapshot[copy.id] = copy;
              ids.add(copy.id);
              conflicts++;
            }
            this.adapter.apply(remote.note);
            snapshot[id] = remote.note;
            matchedBases.push([id, { note: payload(remote.note), version: remote.version, blobSha: remote.blobSha }]);
            pulledAny = true;
            continue;
          }

          if (!local || !localChanged) continue;

          const sent = validateNote(payload(local), id);
          if (new TextEncoder().encode(JSON.stringify(sent)).length > MAX_SYNC_BYTES) {
            throw new Error('Note exceeds cloud limit (900 KB); local copy is safe');
          }

          const nextVersion = Math.max(remote?.version || 0, base?.version || 0) + 1;
          if (!sent.deleted) {
            pendingUploads.push({ id, sent, nextVersion });
          } else {
            if (remoteTree.has(`notes/${id}.md`)) {
              treeEntries.push({ path: `notes/${id}.md`, mode: '100644', type: 'blob', sha: null });
            }
            nextMetaNotes[id] = {
              id,
              deleted: true,
              version: nextVersion,
              updated: Date.now(),
            };
            pushed.push({ id, note: sent, version: nextVersion, blobSha: null });
          }
        }

        if (matchedBases.length > 0) {
          if (this.adapter.setBases) this.adapter.setBases(matchedBases);
          else for (const [id, rec] of matchedBases) this.adapter.setBase(id, rec);
        }

        if (pendingUploads.length > 0) {
          await ensureRepoInitialized();
          // Text notes go inline inside POST /git/trees (zero POST /git/blobs per note — avoids GitHub secondary rate limits!).
          // Only binary images upload via POST /git/blobs sequentially.
          for (const { id, sent, nextVersion } of pendingUploads) {
            for (const assetName of assetsIn(sent)) {
              const repoAssetPath = 'notes/' + assetName;
              if (remoteTree.has(repoAssetPath) || queuedAssets.has(repoAssetPath)) {
                this.adapter.markUploaded(assetName);
                continue;
              }
              const bytes = await this.adapter.asset(assetName);
              if (!bytes) throw new Error('Image missing locally; note is kept pending');
              queuedAssets.add(repoAssetPath);
              const assetSha = await this.client.createBlobBytes(bytes);
              treeEntries.push({ path: repoAssetPath, mode: '100644', type: 'blob', sha: assetSha });
              this.adapter.markUploaded(assetName);
            }
            const mdSha = await gitBlobSha(sent.content);
            treeEntries.push({ path: `notes/${id}.md`, mode: '100644', type: 'blob', content: sent.content });
            nextMetaNotes[id] = {
              id,
              title: extractTitle(sent.content),
              tone: sent.tone,
              folder: sent.folder,
              archived: sent.archived,
              conflictOf: sent.conflictOf,
              updated: sent.updated,
              deleted: false,
              version: nextVersion,
              contentSha: mdSha,
            };
            pushed.push({ id, note: sent, version: nextVersion, blobSha: mdSha });
          }
        }

        // Reconcile optional extra JSON files (e.g. workspace.json, calendar-sync.json)
        if (this.adapter.extraFiles) {
          const localExtras = this.adapter.extraFiles() || {};
          const extraBases = this.adapter.extraBases?.() || {};
          const extraNames = new Set(Object.keys(localExtras).filter(n => SAFE_EXTRA_PATH_RE.test(n)));
          for (const candidate of ['workspace.json', 'calendar-sync.json']) {
            if (remoteTree.has(candidate)) extraNames.add(candidate);
          }
          for (const name of extraNames) {
            const remoteEntry = remoteTree.get(name) || null;
            const base = extraBases[name] || null;
            let remoteText = null;
            const remoteChanged = !!(remoteEntry && (!base || remoteEntry.sha !== base.blobSha));
            if (remoteChanged) {
              remoteText = await this.client.getBlobText(remoteEntry.sha);
              if (name === 'workspace.json' && typeof this.adapter.storeAsset === 'function') {
                for (const assetName of extractWorkspaceAssets(remoteText)) {
                  const repoAssetPath = 'notes/' + assetName;
                  const entry = remoteTree.get(repoAssetPath);
                  if (!entry) continue;
                  const hasLocal = typeof this.adapter.asset === 'function' && !!(await this.adapter.asset(assetName));
                  if (hasLocal) continue;
                  try {
                    const bytes = await this.client.getBlobBytes(entry.sha);
                    await this.adapter.storeAsset(assetName, bytes);
                  } catch {}
                }
              }
              // Do not let a newer timestamp discard simultaneous canvas edits.
              const incoming = name === 'workspace.json'
                ? preserveReferEdits(this.adapter.extraFiles()?.[name], remoteText, base?.text)
                : remoteText;
              const changed = await this.adapter.applyExtraFile?.(name, incoming);
              if (changed) pulledAny = true;
            }
            const currentExtras = this.adapter.extraFiles() || {};
            const localText = typeof currentExtras[name] === 'string' ? currentExtras[name] : null;
            if (localText === null) continue;
            if (remoteEntry && remoteText !== null && localText === remoteText) {
              this.adapter.setExtraBase?.(name, { blobSha: remoteEntry.sha, text: localText });
              continue;
            }
            if (!remoteEntry || remoteChanged || !base || base.text !== localText) {
              if (remoteEntry && !remoteChanged && base && base.text === localText) continue;
              if (remoteText !== null && localText === remoteText) continue;
              await ensureRepoInitialized();
              if (name === 'workspace.json' && typeof this.adapter.asset === 'function') {
                for (const assetName of extractWorkspaceAssets(localText)) {
                  const repoAssetPath = 'notes/' + assetName;
                  if (remoteTree.has(repoAssetPath) || queuedAssets.has(repoAssetPath)) continue;
                  const bytes = await this.adapter.asset(assetName);
                  if (!bytes) continue;
                  queuedAssets.add(repoAssetPath);
                  const assetSha = await this.client.createBlobBytes(bytes);
                  treeEntries.push({ path: repoAssetPath, mode: '100644', type: 'blob', sha: assetSha });
                  this.adapter.markUploaded?.(assetName);
                }
              }
              const sha = await gitBlobSha(localText);
              treeEntries.push({ path: name, mode: '100644', type: 'blob', content: localText });
              pushedExtras.push({ name, blobSha: sha, text: localText });
            }
          }
        }

        if (pushed.length > 0 || pushedExtras.length > 0) {
          await ensureRepoInitialized();

          if (pushed.length > 0) {
            const metaText = JSON.stringify({ schema: 1, notes: nextMetaNotes }, null, 2) + '\n';
            treeEntries.push({ path: 'sync-meta.json', mode: '100644', type: 'blob', content: metaText });
          }

          const parts = [];
          if (pushed.length === 1) {
            parts.push(`${pushed[0].note.deleted ? 'delete' : 'update'} ${pushed[0].id.slice(0, 8)}`);
          } else if (pushed.length > 1) {
            parts.push(`update ${pushed.length} notes`);
          }
          if (pushedExtras.length > 0) {
            parts.push(pushedExtras.map(e => e.name.replace(/\.json$/, '')).join(', '));
          }
          const message = `sync: ${parts.join(' + ')}`;

          const committed = await this.client.commitTree({
            parentSha: commitParentSha,
            baseTreeSha: commitBaseTreeSha,
            entries: treeEntries,
            message,
          });
          if (committed.conflict) continue;

          const pushedBases = pushed.map(item => [item.id, { note: item.note, version: item.version, blobSha: item.blobSha }]);
          if (this.adapter.setBases) this.adapter.setBases(pushedBases);
          else for (const [id, rec] of pushedBases) this.adapter.setBase(id, rec);
          for (const extra of pushedExtras) {
            this.adapter.setExtraBase?.(extra.name, { blobSha: extra.blobSha, text: extra.text });
          }
          this.adapter.setLastCommit?.(committed.commitSha);
        } else if (head) {
          this.adapter.setLastCommit?.(head.commitSha);
        }

        const pending = this.hasLocalPending();
        const result = {
          state: pending ? 'pending' : 'synced',
          message: pending
            ? 'Syncing local changes…'
            : conflicts
              ? `Auto-synced / ${conflicts} conflict copies kept`
              : 'Auto-synced',
          conflicts,
          at: Date.now(),
        };
        this.onStatus(result);
        if (pulledAny || conflicts > 0) this.adapter.notify?.();
        return result;
      }

      throw new Error('Cloud sync busy; will retry automatically');
    } catch (error) {
      const result = {
        state: 'error',
        message: error.message || 'Offline / changes saved locally, will auto-sync',
      };
      this.onStatus(result);
      throw error;
    }
  }
}

export function preserveReferEdits(localText, remoteText, baseText) {
  if (!localText || !remoteText || localText === remoteText) return remoteText;
  const local = JSON.parse(localText), remote = JSON.parse(remoteText);
  const base = baseText ? JSON.parse(baseText) : {};
  const shape = board => JSON.stringify([board?.name, board?.deleted, board?.parentId, board?.cards, board?.lines]);
  for (const [id, theirs] of Object.entries(remote.referBoards || {})) {
    const ours = local.referBoards?.[id], original = base.referBoards?.[id];
    if (!ours || !theirs || shape(ours) === shape(theirs)) continue;
    // A single writer wins even when device clocks disagree or a save shares a millisecond.
    if (original && shape(theirs) === shape(original)) {
      remote.referBoards[id] = ours;
      continue;
    }
    if (original && shape(ours) === shape(original)) {
      if ((theirs.updatedAt || 0) <= (ours.updatedAt || 0)) theirs.updatedAt = (ours.updatedAt || 0) + 1;
      continue;
    }
    const loser = (theirs.updatedAt || 0) > (ours.updatedAt || 0) ? ours : theirs;
    if (loser.deleted || !Object.keys(loser.cards || {}).length) continue;
    const copy = { ...loser, parentId: null, name: loser.name + ' (conflict)', conflictOf: id };
    if ([...Object.values(local.referBoards), ...Object.values(remote.referBoards)].some(b => b?.conflictOf === id && shape(b) === shape(copy))) continue;
    copy.id = 'refer-' + crypto.randomUUID();
    remote.referBoards[copy.id] = copy;
  }
  return JSON.stringify(remote);
}
