import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function setup(t) {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!e.message.includes('HTMLCanvasElement')) errors.push(e.message); });
  const dom = new JSDOM(fs.readFileSync('mobile-dist/index.html', 'utf8'), { url: 'https://mobile.test', pretendToBeVisual: true, runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window;
  w.indexedDB = new IDBFactory(); w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
  w.AbortSignal = AbortSignal; w.URL.createObjectURL = () => 'blob:https://mobile.test/synthetic'; w.URL.revokeObjectURL = () => {};
  w.Range.prototype.getClientRects = () => []; w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {}; w.HTMLDialogElement.prototype.showModal = function() { this.open = true; }; w.HTMLDialogElement.prototype.close = function() { this.open = false; };
  w.localStorage.setItem('markdown-sticky:cloud-enabled', '0');
  let registered;
  Object.defineProperty(w.navigator, 'serviceWorker', { value: { async register(path) { registered = path; return {}; } } });
  w.fetch = async () => new Response(JSON.stringify({ records: [], next: null }), { headers: { 'Content-Type': 'application/json' } });
  t.after(() => { w.close(); assert.deepEqual(errors, []); });
  w.eval(fs.readFileSync('mobile-dist/dist/mobile.js', 'utf8'));
  for (let i = 0; i < 50 && !w.document.querySelector('.tiptap'); i++) await delay(20);
  assert.ok(w.document.querySelector('.tiptap'), w.document.getElementById('status').textContent);
  return { w, registered: () => registered };
}
test('mobile starts with shared Tiptap, saves title, creates notes and switches without Electron', async t => {
  const { w, registered } = await setup(t), $ = id => w.document.getElementById(id);
  assert.equal(w.notes.platform, 'web'); assert.equal(registered(), '/sw.js');
  assert.notEqual(w.document.activeElement, w.document.querySelector('.tiptap'));
  $('docTitle').value = 'Mobile draft'; $('docTitle').dispatchEvent(new w.Event('input'));
  w.dispatchEvent(new w.Event('pagehide')); await delay(30);
  const first = await w.notes.load(); assert.match(first.content, /Mobile draft/);
  $('new').click(); await delay(50); const second = await w.notes.load(); assert.notEqual(first.id, second.id);
  $('library').click(); await delay(30);
  const firstCard = w.document.querySelector(`[data-id="${first.id}"]`);
  firstCard.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
  await delay(10); assert.equal($('cardOpenWindow').hidden, true);
  firstCard.click(); await delay(50);
  assert.equal((await w.notes.load()).id, first.id); assert.equal($('docTitle').value, 'Mobile draft');
});
test('mobile archive, restore, image persistence and private sync controls work in isolated DOM', async t => {
  const { w } = await setup(t), $ = id => w.document.getElementById(id);
  $('docTitle').value = 'Keep me'; $('docTitle').dispatchEvent(new w.Event('input')); w.dispatchEvent(new w.Event('pagehide'));
  const n = await w.notes.load(); $('archive').click(); await delay(40);
  assert.notEqual((await w.notes.load()).id, n.id); assert.equal((await w.notes.list()).find(x => x.id === n.id).archived, true);
  await w.notes.switch(n.id); assert.equal((await w.notes.load()).archived, false);
  const image = await w.notes.saveImage({ bytes: new Uint8Array([137, 80, 78, 71]), mime: 'image/png' });
  assert.match(w.notes.resolveImage(image.src), /^blob:/);
  $('cloudSettings').click(); await delay(20); assert.equal($('cloudDialog').open, true); assert.match($('cloudDescription').textContent, /Pair with your computer/);
  assert.equal($('cloudPairInput').hidden, false); assert.equal((await w.notes.cloudStatus()).enabled, false);
});
test('mobile pairing uses a device bearer, rejects foreign links and disconnect retains local notes', async t => {
  const { w } = await setup(t); let authorization;
  const token = 'b'.repeat(64), code = 'a'.repeat(64);
  w.fetch = async (url, options) => {
    if (url === '/api/pair/exchange') return new Response(JSON.stringify({ token }));
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({ records: [], next: null }));
  };
  await assert.rejects(w.notes.cloudPairDevice('https://foreign.test/#pair=' + code), /for this site/);
  assert.equal(w.document.getElementById('cloudToggle'), null);
  assert.equal(w.document.getElementById('cloudNow'), null);
  assert.equal(w.document.getElementById('import'), null);
  assert.equal(w.document.getElementById('export'), null);
  await w.notes.cloudPairDevice('https://mobile.test/#pair=' + code);
  assert.equal(authorization, 'Bearer ' + token); assert.equal((await w.notes.cloudStatus()).configured, true);
  assert.equal((await w.notes.cloudStatus()).enabled, true);
  assert.equal(w.document.getElementById('cloudPairInput').hidden, true);
  const before = await w.notes.list(); await w.notes.cloudDisconnect();
  assert.equal((await w.notes.cloudStatus()).configured, false); assert.deepEqual(await w.notes.list(), before);
  assert.equal(w.document.getElementById('cloudPairInput').hidden, false);
  assert.ok(!w.document.querySelector('[href*="signin-with-chatgpt"]'));
});
test('PWA manifest has genuine 192/512 icons, offline install rejects login redirects and API is never cached', async () => {
  const manifest = JSON.parse(fs.readFileSync('mobile-dist/manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) { const b = fs.readFileSync('mobile-dist' + icon.src); assert.equal(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, icon.sizes); }
  const handlers = {}, entries = new Map(), requests = [];
  const cache = { put: async (p, r) => entries.set(p, r), match: async p => entries.get(p) };
  const context = { self: { addEventListener: (n, fn) => handlers[n] = fn, clients: { claim: async () => {} } }, location: { origin: 'https://mobile.test' }, URL,
    caches: { open: async () => cache, keys: async () => [], delete: async () => true }, fetch: async (p, options) => { requests.push({ p, options }); return new Response('shell'); } };
  vm.runInNewContext(fs.readFileSync('mobile-dist/sw.js', 'utf8'), context);
  let install; handlers.install({ waitUntil: p => { install = p; } }); await install;
  assert.equal(entries.size, 8); assert.ok(requests.every(r => r.options.redirect === 'error'));
  let intercepted = false; handlers.fetch({ request: new Request('https://mobile.test/api/notes'), respondWith: () => { intercepted = true; } }); assert.equal(intercepted, false);
  context.fetch = async () => { throw Error('offline'); };
  let served; handlers.fetch({ request: new Request('https://mobile.test/'), respondWith: p => { served = p; } }); assert.equal(await (await served).text(), 'shell');
});
