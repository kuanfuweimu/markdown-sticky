import { BrowserStore, BrowserAssets } from './browser-store.js';
import { CloudClient, SyncEngine } from './cloud-sync.js';
import { ShareClient } from './share-client.js';
import { normalizeBaseUrl } from './share-protocol.js';
const store = new BrowserStore(localStorage), assets = new BrowserAssets(indexedDB);
let active, engine, timer, cloudState = { state: 'disabled', message: 'Pair with your computer to sync' };
const statusListeners = new Set();
const state = s => { cloudState = { ...s, configured: !!deviceToken(), enabled: enabled() }; statusListeners.forEach(fn => fn(cloudState)); };
const deviceToken = () => localStorage.getItem('markdown-sticky:device-token');
const enabled = () => !!deviceToken() && localStorage.getItem('markdown-sticky:cloud-enabled') !== '0';
function schedule() { clearTimeout(timer); if (enabled()) timer = setTimeout(() => engine.sync().catch(() => {}), 1200); }
const current = () => {
  const n = store.read(active); if (n && !n.deleted) return n;
  active = store.list().find(n => !n.archived)?.id || store.create().id;
  return store.read(active);
};
function select(id) { active = id; localStorage.setItem('markdown-sticky:active', id); return current(); }
function saveFile(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type })), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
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
  const configureEngine = () => { engine = new SyncEngine({ adapter: store, client: new CloudClient({ url: location.origin, headers: deviceToken() ? { Authorization: 'Bearer ' + deviceToken() } : {} }), onStatus: state }); };
  configureEngine();
  const pairDevice = async raw => {
    let code = raw.trim();
    if (code.startsWith('https://')) { const url = new URL(code); if (url.origin !== location.origin) throw Error('Use a pairing link for this site'); code = new URLSearchParams(url.hash.slice(1)).get('pair') || ''; }
    if (!/^[a-f0-9]{64}$/.test(code)) throw Error('Paste the pairing code or link from your computer');
    if (engine.running) await engine.running.catch(() => {});
    const res = await fetch('/api/pair/exchange', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Mobile browser' }), signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(res.status === 410 ? 'Pairing code expired or used. Create a new code on your computer.' : 'Could not pair this device');
    const data = await res.json(); if (!/^[a-f0-9]{64}$/.test(data.token || '')) throw Error('Invalid device response');
    localStorage.setItem('markdown-sticky:device-token', data.token);
    localStorage.setItem('markdown-sticky:cloud-enabled', '1'); configureEngine();
    state({ state: 'pending', message: 'Paired · syncing your notes' }); await engine.sync();
  };
  const incomingPair = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (incomingPair) history.replaceState(null, '', location.pathname + location.search);
  active = localStorage.getItem('markdown-sticky:active');
  current();
  document.documentElement.classList.add('mobile-app');
  const fitViewport = () => document.documentElement.style.setProperty('--app-height', (window.visualViewport?.height || window.innerHeight) + 'px');
  fitViewport(); window.visualViewport?.addEventListener('resize', fitViewport); window.addEventListener('resize', fitViewport);
  window.notes = {
    platform: 'web', resolveImage: name => assets.urls.get(name) || '',
    load: async () => current(), list: async () => store.list(),
    save: (content, revision) => { try { const r = store.save(active, content, revision); active = r.id; schedule(); return r; } catch (e) { return { ok: false, error: e.name === 'QuotaExceededError' ? 'Device storage full. Export this note before closing.' : e.message }; } },
    meta: async patch => { const n = store.update(active, patch); schedule(); return n; },
    new: async () => { const n = store.create(); select(n.id); schedule(); return n; },
    switch: async id => { if (store.read(id)?.archived) store.update(id, { archived: false }); schedule(); return select(id); },
    onChanged: fn => store.onChanged(fn),
    archive: async (id = active, archived = true) => { store.update(id, { archived }); const next = id === active && archived ? select(store.list().find(n => !n.archived)?.id || store.create().id) : null; schedule(); return { next }; },
    delete: async (id = active) => { store.remove(id); const next = id === active ? current() : null; schedule(); return { next }; },
    export: async () => { const n = current(); saveFile((store.list().find(x => x.id === n.id)?.title || 'Note').replace(/[<>:"/\\|?*]/g, '_') + '.md', n.content, 'text/markdown'); return true; },
    import: async () => { const files = await pick('.md,.markdown,.txt'); if (!files.length) return; if (files[0].size > 5_000_000) throw Error('Choose a file smaller than 5 MB'); const n = store.create(await files[0].text()); select(n.id); schedule(); return n; },
    saveImage: image, pickImage: async () => Promise.all((await pick('image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif', true)).map(async f => image({ bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type }))),
    external: async url => { if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer'); },
    cloudStatus: async () => ({ ...cloudState, enabled: enabled(), url: location.origin, configured: !!deviceToken() }),
    cloudEnable: async value => { if (value && !deviceToken()) throw Error('Pair with your computer first'); localStorage.setItem('markdown-sticky:cloud-enabled', value ? '1' : '0'); if (value) { navigator.storage?.persist?.().catch(() => {}); return engine.sync(); } clearTimeout(timer); state({ state: 'disabled', message: 'Sync paused · local notes kept' }); },
    cloudSync: () => { if (!deviceToken()) throw Error('Pair with your computer first'); return engine.sync(); }, cloudOpen: async () => {},
    cloudPairDevice: pairDevice,
    cloudDisconnect: async () => { localStorage.setItem('markdown-sticky:cloud-enabled', '0'); clearTimeout(timer); if (engine.running) await engine.running.catch(() => {}); localStorage.removeItem('markdown-sticky:device-token'); configureEngine(); state({ state: 'disabled', message: 'Disconnected · local notes kept' }); },
    onCloud: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    shareStatus: async () => {
      const url = localStorage.getItem('markdown-sticky:share-url') || '';
      const key = localStorage.getItem('markdown-sticky:share-key') || '';
      if (url && key) return { configured: true, url };
      if (deviceToken()) return { configured: true, url: location.origin };
      return { configured: false, url };
    },
    shareConfigure: async ({ url, adminKey }) => {
      const clean = normalizeBaseUrl(url);
      if (!/^https:\/\//i.test(clean)) throw Error('Share service URL must use https://');
      const existingKey = localStorage.getItem('markdown-sticky:share-key') || '';
      const key = (adminKey || '').trim() || existingKey;
      if (!key) throw Error('Enter the share access key');
      localStorage.setItem('markdown-sticky:share-url', clean);
      localStorage.setItem('markdown-sticky:share-key', key);
      return { configured: true, url: clean };
    },
    shareGet: async (id = active) => {
      const customUrl = localStorage.getItem('markdown-sticky:share-url') || '';
      const customKey = localStorage.getItem('markdown-sticky:share-key') || '';
      const token = deviceToken();
      if (!(customUrl && customKey) && !token) return { configured: false, url: customUrl, share: null, dirty: false };
      const client = customUrl && customKey
        ? new ShareClient({ url: customUrl, headers: { 'X-Mula-Share-Key': customKey } })
        : new ShareClient({ url: location.origin, headers: { Authorization: 'Bearer ' + token } });
      const remote = await client.get(id);
      return { configured: true, url: customUrl || location.origin, share: remote, dirty: false };
    },
    sharePublish: async (id = active, options = {}) => {
      const customUrl = localStorage.getItem('markdown-sticky:share-url') || '';
      const customKey = localStorage.getItem('markdown-sticky:share-key') || '';
      const token = deviceToken();
      if (!(customUrl && customKey) && !token) throw Error('Share service is not configured yet');
      const client = customUrl && customKey
        ? new ShareClient({ url: customUrl, headers: { 'X-Mula-Share-Key': customKey } })
        : new ShareClient({ url: location.origin, headers: { Authorization: 'Bearer ' + token } });
      const n = store.read(id) || current();
      const share = await client.publish(n, { ...options, readAsset: rel => assets.get(rel) });
      return { configured: true, url: customUrl || location.origin, share, dirty: false };
    },
    shareRevoke: async (id = active) => {
      const customUrl = localStorage.getItem('markdown-sticky:share-url') || '';
      const customKey = localStorage.getItem('markdown-sticky:share-key') || '';
      const token = deviceToken();
      if (!(customUrl && customKey) && !token) throw Error('Share service is not configured yet');
      const client = customUrl && customKey
        ? new ShareClient({ url: customUrl, headers: { 'X-Mula-Share-Key': customKey } })
        : new ShareClient({ url: location.origin, headers: { Authorization: 'Bearer ' + token } });
      await client.revoke(id);
      return { configured: true, url: customUrl || location.origin, share: null, dirty: false };
    },
  };
  window.addEventListener('storage', event => { if (event.key?.startsWith('markdown-sticky:note:')) { store.notify(); schedule(); } });
  window.addEventListener('online', schedule);
  window.addEventListener('focus', schedule);
  setInterval(() => { if (enabled() && document.visibilityState === 'visible') engine.sync().catch(() => {}); }, 15000);
  await import('./renderer.js');
  if (incomingPair) pairDevice(incomingPair).catch(error => state({ state: 'error', message: error.message }));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => state({ state: 'error', message: 'Offline setup failed; keep this tab open' }));
  schedule();
}
start().catch(error => { document.getElementById('status').textContent = 'Could not open local storage: ' + error.message; });
