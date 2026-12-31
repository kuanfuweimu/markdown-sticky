import libraryTools from '../library.cjs';
import { BrowserStore, BrowserAssets } from './browser-store.js';
import { BrowserWorkspace } from './browser-workspace.js';
import { BrowserCalendar } from './browser-calendar.js';
import { initMobileViews } from './mobile-views.js';
import { bindMobileViewport } from './mobile-viewport.js';
import { CloudClient, SyncEngine } from './cloud-sync.js';
import { GitHubClient, GitHubSyncEngine, normalizeRepo, normalizeBranch } from './github-sync.js';
import { ShareClient } from './share-client.js';
import { normalizeBaseUrl } from './share-protocol.js';
const store = new BrowserStore(localStorage), assets = new BrowserAssets(indexedDB);
let active, engine, timer, mobileViews, workspace, calendar, cloudState = { state: 'disabled', message: 'Set up Cloud sync on this device' };
const statusListeners = new Set();
const shareAutoTimers = new Map();
const deviceToken = () => localStorage.getItem('markdown-sticky:device-token');
const ghRepo = () => localStorage.getItem('markdown-sticky:gh-repo') || '';
const ghBranch = () => localStorage.getItem('markdown-sticky:gh-branch') || 'main';
const ghToken = () => localStorage.getItem('markdown-sticky:gh-token') || '';
const supportsPairing = !location.hostname.endsWith('.github.io');
const hasGitHub = () => !!(ghRepo() && ghToken());
const enabled = () => !!deviceToken() || hasGitHub();
const currentCloudStatus = () => hasGitHub()
  ? { ...cloudState, provider: 'github', repo: ghRepo(), branch: ghBranch(), url: `https://github.com/${ghRepo()}`, configured: true, enabled: true }
  : { ...cloudState, enabled: enabled(), url: location.origin, configured: !!deviceToken() };
const state = s => { cloudState = { ...s }; const full = currentCloudStatus(); statusListeners.forEach(fn => fn(full)); };
function schedule() { clearTimeout(timer); if (enabled()) timer = setTimeout(() => engine.sync().catch(() => {}), 1200); }
function readSharedNotes() {
  try { return JSON.parse(localStorage.getItem('markdown-sticky:shared-notes') || '{}') || {}; }
  catch { return {}; }
}
function markSharedNote(id, isShared) {
  const map = readSharedNotes();
  if (isShared) map[id] = isShared; else delete map[id];
  try { localStorage.setItem('markdown-sticky:shared-notes', JSON.stringify(map)); } catch {}
}
function getShareClient() {
  const customUrl = localStorage.getItem('markdown-sticky:share-url') || '';
  const customKey = localStorage.getItem('markdown-sticky:share-key') || '';
  const token = deviceToken();
  if (customUrl && customKey) return { url: customUrl, client: new ShareClient({ url: customUrl, headers: { 'X-Mula-Share-Key': customKey } }) };
  if (token) return { url: location.origin, client: new ShareClient({ url: location.origin, headers: { Authorization: 'Bearer ' + token } }) };
  return null;
}
async function contentDigest(text) {
  const raw = String(text ?? '');
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `fnv:${(h >>> 0).toString(16)}:${raw.length}`;
}
function scheduleShareAutoUpdate(id, delay = 2000) {
  if (!id || !readSharedNotes()[id]) return;
  const ctx = getShareClient();
  if (!ctx) return;
  clearTimeout(shareAutoTimers.get(id));
  const t = setTimeout(async () => {
    shareAutoTimers.delete(id);
    if (!readSharedNotes()[id]) return;
    const n = store.read(id);
    if (!n || n.deleted) return;
    try {
      const base = readSharedNotes()[id];
      const remote = await ctx.client.get(id);
      if (!remote) { markSharedNote(id, false); return; }
      if (!base || base.server && ctx.url !== base.server || getShareClient()?.url !== ctx.url) return;
      if (base.token !== remote.token || base.publishedAt !== remote.publishedAt) return;
      const sent = await ctx.client.publish(n, { expectedVersion: remote.publishedAt, expectedToken: remote.token, readAsset: rel => assets.get(rel) });
      markSharedNote(id, { token: sent.token, publishedAt: sent.publishedAt, server: ctx.url, revision: n.revision, contentHash: await contentDigest(n.content) });
      if (store.read(id)?.revision !== n.revision) scheduleShareAutoUpdate(id);
    } catch {
      if (!shareAutoTimers.has(id)) scheduleShareAutoUpdate(id, Math.min(60000, delay * 2));
    }
  }, delay);
  shareAutoTimers.set(id, t);
}
const folderList = () => [...new Set([...workspace.activeBoards().map(b => b.name), ...store.folders()])];
const library = () => libraryTools.libraryRows(store.list().map(n => workspace.noteInfo(n)), workspace.data);
const pickNextNote = () => libraryTools.nextSticky(library());
const current = () => {
  const n = store.read(active); if (n && !n.deleted) return workspace.noteInfo(n);
  active = (pickNextNote() || store.create()).id;
  return workspace.noteInfo(store.read(active));
};
function select(id) { active = id; localStorage.setItem('markdown-sticky:active', id); return current(); }
function pick(accept, multiple = false) {
  return new Promise(resolve => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = accept; input.multiple = multiple;
    input.onchange = () => resolve([...input.files]); input.oncancel = () => resolve([]); input.click();
  });
}
async function image(payload) {
  const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif' })[payload.mime];
  if (!ext) throw Error('Use PNG, JPEG, GIF, WebP, BMP or AVIF');
  if (!payload.bytes?.length || payload.bytes.length > 20 * 1024 * 1024) throw Error('Choose an image smaller than 20 MB');
  const src = 'assets/' + crypto.randomUUID() + '.' + ext; await assets.put(src, payload.bytes); return { src };
}
async function start() {
  await assets.init();
  store.asset = name => assets.get(name); store.storeAsset = (name, bytes) => assets.put(name, bytes);
  workspace = new BrowserWorkspace(localStorage, store, { onDirty: schedule });
  calendar = new BrowserCalendar(localStorage, store, { onDirty: schedule });
  store.extraHandlers = {
    extraFiles() {
      const out = {};
      const ws = workspace.exportCloudJson();
      if (typeof ws === 'string') out['workspace.json'] = ws;
      const cal = calendar.exportCloudJson();
      if (typeof cal === 'string') out['calendar-sync.json'] = cal;
      return out;
    },
    applyExtraFile(name, text) {
      if (name === 'workspace.json') return workspace.importCloudJson(text);
      if (name === 'calendar-sync.json') return calendar.importCloudJson(text);
      return false;
    },
  };
  const configureEngine = () => {
    if (hasGitHub()) {
      engine = new GitHubSyncEngine({
        adapter: store,
        client: new GitHubClient({ repo: ghRepo(), branch: ghBranch(), token: ghToken() }),
        uuid: () => crypto.randomUUID(),
        onStatus: state,
      });
    } else {
      engine = new SyncEngine({ adapter: store, client: new CloudClient({ url: location.origin, headers: deviceToken() ? { Authorization: 'Bearer ' + deviceToken() } : {} }), onStatus: state });
    }
  };
  configureEngine();
  const configureGitHub = async ({ repo, branch = 'main', token }) => {
    const cleanRepo = normalizeRepo(repo);
    const cleanBranch = normalizeBranch(branch);
    const finalToken = (typeof token === 'string' && token.trim()) ? token.trim() : ghToken();
    if (!finalToken) throw Error('Enter a GitHub access token');
    const probe = new GitHubClient({ repo: cleanRepo, branch: cleanBranch, token: finalToken });
    const verified = await probe.verifyRepo();
    clearTimeout(timer);
    if (engine?.running) await engine.running.catch(() => {});
    const targetChanged = ghRepo() !== verified.repo || ghBranch() !== cleanBranch;
    if (targetChanged) store.resetSyncState();
    localStorage.removeItem('markdown-sticky:device-token');
    localStorage.setItem('markdown-sticky:gh-repo', verified.repo);
    localStorage.setItem('markdown-sticky:gh-branch', cleanBranch);
    localStorage.setItem('markdown-sticky:gh-token', finalToken);
    navigator.storage?.persist?.().catch(() => {});
    configureEngine();
    state({ state: 'syncing', message: 'Connected / downloading notes…' });
    engine.sync().catch(error => state({ state: 'error', message: error.message || 'Sync failed' }));
    return currentCloudStatus();
  };
  const pairDevice = async raw => {
    if (!supportsPairing || hasGitHub()) throw Error('Use the same private GitHub repository and branch as your computer.');
    let code = raw.trim();
    if (code.startsWith('https://')) { const url = new URL(code); if (url.origin !== location.origin) throw Error('Use a pairing link for this site'); code = new URLSearchParams(url.hash.slice(1)).get('pair') || ''; }
    if (!/^[a-f0-9]{64}$/.test(code)) throw Error('Paste the pairing code or link from your computer');
    if (engine.running) await engine.running.catch(() => {});
    const res = await fetch('/api/pair/exchange', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Mobile browser' }), signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(res.status === 410 ? 'Pairing code expired or used. Create a new code on your computer.' : 'Could not pair this device');
    const data = await res.json(); if (!/^[a-f0-9]{64}$/.test(data.token || '')) throw Error('Invalid device response');
    localStorage.setItem('markdown-sticky:device-token', data.token);
    navigator.storage?.persist?.().catch(() => {});
    configureEngine();
    state({ state: 'pending', message: 'Paired / syncing your notes' }); await engine.sync();
  };
  const incomingPair = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (incomingPair) history.replaceState(null, '', location.pathname + location.search);
  active = localStorage.getItem('markdown-sticky:active');
  current();
  document.documentElement.classList.add('mobile-app');
  bindMobileViewport(window, document);
  window.notes = {
    platform: 'web', resolveImage: name => assets.urls.get(name) || '',
    load: async () => current(),
    list: async () => library(),
    searchData: async () => {
      const { boards, referBoards } = workspace.snapshot();
      const notes = libraryTools.searchRows(store.list().map(n => workspace.noteInfo(n)), workspace.data);
      return { notes, boards, referBoards, items:workspace.data.items };
    },
    searchOpen: async target => {
      if (!prepareClose()) return;
      if (target.loose || target.page) {
        const row = store.read(target.noteId);
        if (!row || row.archived || row.deleted) throw Error('Item unavailable. Search again.');
        mobileViews.openTab('notes', { fromSearch:true });
        window.dispatchEvent(new CustomEvent('mulanotes:open-note', { detail: select(row.id) }));
      } else mobileViews.openTab('board', { ...target, fromSearch:true });
    },
    save: (content, revision, id = active) => { try { if (id !== active) throw Error('Note changed. Keep this draft open.'); const r = store.save(id, content, revision); active = r.id; schedule(); scheduleShareAutoUpdate(active); return r; } catch (e) { return { ok: false, error: e.name === 'QuotaExceededError' ? 'Device storage full. Free browser storage to keep saving.' : e.message }; } },
    folders: async () => folderList(),
    createFolder: async name => { workspace.ensureFolder(name); return folderList(); },
    changeFolder: async (name, next) => { workspace.changeFolder(name, next); schedule(); return folderList(); },
    meta: async (patch, id = active) => { const n = 'folder' in patch ? workspace.setFolder(id, patch.folder) : store.update(id, patch); schedule(); if (patch && 'tone' in patch) scheduleShareAutoUpdate(id); return n; },
    new: async opts => { const n = store.create('', opts?.folder); if (opts?.folder) workspace.setFolder(n.id, opts.folder); else if (opts?.kind === 'notes') workspace.attachNoteToPages(n.id, opts.parentId || null); schedule(); return select(n.id); },
    switch: async id => { if (store.read(id)?.archived) store.update(id, { archived: false }); schedule(); return select(id); },
    onChanged: fn => { const a = store.onChanged(fn), b = workspace.onChanged(fn); return () => { a?.(); b?.(); }; },
    archive: async (id = active, archived = true) => {
      const kind = library().find(n => n.id === id)?.kind || 'sticky';
      store.update(id, { archived });
      const next = id === active && archived ? select((libraryTools.nextInSection(library(), kind) || store.create()).id) : null;
      schedule(); return { next };
    },
    delete: async (id = active) => {
      const kind = library().find(n => n.id === id)?.kind || 'sticky';
      store.remove(id); workspace.onNoteDeleted(id);
      const next = id === active ? select((libraryTools.nextInSection(library(), kind) || store.create()).id) : null;
      schedule(); return { next };
    },
    showWorkspace: async (target = null) => { mobileViews?.openTab('board', target); },
    showSchedule: async () => { mobileViews?.openTab('calendar'); },
    workspaceBoards: async () => {
      const s = workspace.snapshot();
      return { boards: s.boards, currentItem: s.items[active] || null };
    },
    workspaceAttach: async (payload = {}) => {
      if (payload.mode === 'page') {
        workspace.attachNoteToPages(active, payload.parentId || null);
      } else if (payload.mode === 'board' && payload.boardId) {
        workspace.attachNoteToBoard(active, payload.boardId, payload.columnId);
      } else {
        throw Error('Choose a Board or Pages destination');
      }
      if (payload.open) mobileViews?.openTab('board', { noteId: active });
      return { ok: true };
    },
    syncNow: async () => enabled() ? engine.sync() : currentCloudStatus(),
    mobileWorkspace: workspace,
    mobileCalendar: calendar,
    saveImage: image, pickImage: async () => Promise.all((await pick('image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif', true)).map(async f => image({ bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type }))),
    external: async url => { if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer'); },
    cloudStatus: async () => currentCloudStatus(),
    cloudConfigure: configureGitHub,
    cloudOpen: async () => { const u = currentCloudStatus().url; if (u && /^https:\/\//.test(u)) window.open(u, '_blank', 'noopener,noreferrer'); },
    cloudPairDevice: supportsPairing ? pairDevice : undefined,
    cloudDisconnect: async () => {
      clearTimeout(timer);
      if (engine?.running) await engine.running.catch(() => {});
      localStorage.removeItem('markdown-sticky:device-token');
      localStorage.removeItem('markdown-sticky:gh-repo');
      localStorage.removeItem('markdown-sticky:gh-branch');
      localStorage.removeItem('markdown-sticky:gh-token');
      configureEngine();
      state({ state: 'disabled', message: 'Disconnected / local notes kept' });
    },
    onCloud: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    shareStatus: async () => {
      const ctx = getShareClient();
      const url = localStorage.getItem('markdown-sticky:share-url') || '';
      return ctx ? { configured: true, url: ctx.url } : { configured: false, url };
    },
    shareConfigure: async ({ url, adminKey }) => {
      const clean = normalizeBaseUrl(url);
      if (!/^https:\/\//i.test(clean)) throw Error('Share service URL must use https://');
      if (![location.origin, 'https://mulanotes-share.vercel.app', 'https://notes.kuanfuweimu.com'].includes(clean))
        throw Error('Use this site or an approved MulaNotes share domain.');
      const existingKey = clean === localStorage.getItem('markdown-sticky:share-url') ? localStorage.getItem('markdown-sticky:share-key') : '';
      const key = (adminKey || '').trim() || existingKey;
      if (!key) throw Error('Enter the share access key');
      await new ShareClient({ url: clean, headers: { 'X-Mula-Share-Key': key } }).get(current().id);
      localStorage.setItem('markdown-sticky:share-url', clean);
      localStorage.setItem('markdown-sticky:share-key', key);
      return { configured: true, url: clean };
    },
    shareGet: async (id = active) => {
      const ctx = getShareClient();
      if (!ctx) return { configured: false, url: localStorage.getItem('markdown-sticky:share-url') || '', share: null, dirty: false };
      const remote = await ctx.client.get(id);
      const local = store.read(id);
      if (remote && typeof remote.content === 'string' && local && remote.content !== local.content) {
        const base = readSharedNotes()[id];
        const localHash = await contentDigest(local.content);
        if (base && base.token === remote.token && base.contentHash && base.contentHash === localHash) {
          store.save(id, remote.content, local.revision);
          const updated = store.read(id);
          markSharedNote(id, { token: remote.token, publishedAt: remote.publishedAt, server: ctx.url, revision: updated?.revision, contentHash: await contentDigest(remote.content) });
          schedule();
          return { configured: true, url: ctx.url, share: remote, dirty: false, pulled: true };
        }
        return { configured: true, url: ctx.url, share: remote, dirty: true, conflict: true, warning: 'Web and local versions differ. Choose a version to keep both.' };
      }
      markSharedNote(id, remote && { token: remote.token, publishedAt: remote.publishedAt, server: ctx.url, revision: local?.revision, contentHash: await contentDigest(local?.content ?? '') });
      return { configured: true, url: ctx.url, share: remote, dirty: false };
    },
    sharePublish: async (id = active, options = {}) => {
      const ctx = getShareClient();
      if (!ctx) throw Error('Share service is not configured yet');
      const remote = await ctx.client.get(id);
      const n = store.read(id);
      if (remote && remote.content !== n.content) {
        if (!options.resolve || options.version !== remote.publishedAt || typeof remote.content !== 'string')
          throw Error('Share changed. Reopen to compare versions.');
        const useWeb = options.resolve === 'remote';
        store.create(useWeb ? n.content : remote.content, n.folder);
        if (useWeb) {
          store.save(id, remote.content, n.revision);
          markSharedNote(id, { token: remote.token, publishedAt: remote.publishedAt, server: ctx.url, revision: store.read(id)?.revision, contentHash: await contentDigest(remote.content) });
          schedule();
          return { configured: true, url: ctx.url, share: remote, dirty: false };
        }
      }
      const share = await ctx.client.publish(n, { ...options, expectedVersion: remote?.publishedAt ?? null,
        expectedToken: remote?.token, readAsset: rel => assets.get(rel) });
      markSharedNote(id, { token: share.token, publishedAt: share.publishedAt, server: ctx.url, revision: n.revision, contentHash: await contentDigest(n.content) });
      return { configured: true, url: ctx.url, share, dirty: false };
    },
    shareRevoke: async (id = active) => {
      const ctx = getShareClient();
      if (!ctx) throw Error('Share service is not configured yet');
      clearTimeout(shareAutoTimers.get(id));
      shareAutoTimers.delete(id);
      await ctx.client.revoke(id);
      markSharedNote(id, false);
      return { configured: true, url: ctx.url, share: null, dirty: false };
    },
  };
  window.addEventListener('storage', event => {
    if (event.key?.startsWith('markdown-sticky:note:')) { store.notify(); schedule(); }
    else if (event.key === 'markdown-sticky:workspace') { workspace.data = workspace.load(); workspace.notify(); }
    else if (event.key === 'markdown-sticky:calendar-sync') { calendar.data = calendar.load(); calendar.notify(); }
  });
  const resumeShares = () => {
    for (const [id, base] of Object.entries(readSharedNotes())) {
      if (base?.revision && base.revision !== store.read(id)?.revision) scheduleShareAutoUpdate(id);
    }
  };
  resumeShares();
  window.addEventListener('online', () => { schedule(); resumeShares(); });
  window.addEventListener('focus', schedule);
  setInterval(() => { if (enabled() && document.visibilityState === 'visible') engine.sync().catch(() => {}); }, 15000);
  const { prepareClose } = await import('./renderer.js');
  mobileViews = initMobileViews({
    workspace,
    calendar,
    store,
    prepareClose,
    openNote: id => {
      if (!prepareClose()) return;
      if (store.read(id)?.archived) store.update(id, { archived: false });
      const data = select(id);
      window.dispatchEvent(new CustomEvent('mulanotes:open-note', { detail: data }));
      schedule();
    },
    syncNow: () => enabled() ? engine.sync() : Promise.resolve(currentCloudStatus()),
    openCloudDialog: () => document.getElementById('cloudSettings')?.click(),
    getCloudStatus: () => currentCloudStatus(),
  });
  if (incomingPair) pairDevice(incomingPair).catch(error => state({ state: 'error', message: error.message }));
  if ('serviceWorker' in navigator) {
    let swReg = null;
    const hadController = !!navigator.serviceWorker.controller;
    let reloadingForUpdate = false;
    navigator.serviceWorker.addEventListener?.('controllerchange', () => {
      if (!hadController || reloadingForUpdate) return;
      reloadingForUpdate = true;
      if (!prepareClose() || document.querySelector('dialog[open]')) {
        reloadingForUpdate = false;
        return;
      }
      location.reload();
    });
    const checkSwUpdate = () => { swReg?.update?.().catch(() => {}); };
    navigator.serviceWorker.register('/sw.js')
      .then(reg => {
        swReg = reg;
        checkSwUpdate();
      })
      .catch(() => state({ state: 'error', message: 'Offline setup failed; keep this tab open' }));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSwUpdate(); });
    window.addEventListener('focus', checkSwUpdate);
    window.addEventListener('online', checkSwUpdate);
    setInterval(() => { if (document.visibilityState === 'visible') checkSwUpdate(); }, 5 * 60 * 1000);
  }
  schedule();
}
start().catch(error => { document.getElementById('status').textContent = 'Could not open local storage: ' + error.message; });
