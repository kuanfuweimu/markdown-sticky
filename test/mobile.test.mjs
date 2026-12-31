import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { NoteStore } from '../store.cjs';
import { WorkspaceStore } from '../workspace-store.cjs';
import { Calendar } from '../calendar.cjs';
import { DesktopAdapter } from '../cloud-desktop.cjs';
import { GitHubClient, GitHubSyncEngine } from '../src/github-sync.js';
import { standaloneHeight } from '../src/mobile-viewport.js';
const sha1 = data => createHash('sha1').update(data).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function setup(t) {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!e.message.includes('HTMLCanvasElement')) errors.push(e.message); });
  const dom = new JSDOM(fs.readFileSync('mobile-dist/index.html', 'utf8'), { url: 'https://mobile.test', pretendToBeVisual: true, runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window;
  w.indexedDB = new IDBFactory(); w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
  Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true });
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
  assert.equal(entries.size, 13); assert.ok(entries.has('/assets/fonts/InterVariable.ttf')); assert.ok(requests.every(r => r.options.redirect === 'error'));
  let intercepted = false; handlers.fetch({ request: new Request('https://mobile.test/api/notes'), respondWith: () => { intercepted = true; } }); assert.equal(intercepted, false);
  context.fetch = async () => { throw Error('offline'); };
  let served; handlers.fetch({ request: new Request('https://mobile.test/'), respondWith: p => { served = p; } }); assert.equal(await (await served).text(), 'shell');
});

function createMockGitHubRepo({ repo = 'owner/mulanotes-cloud', branch = 'main', token = 'ghp_mobile_test_token' } = {}) {
  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  const storeBlob = buf => { const b = Buffer.from(buf); const id = sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`, 'utf8'), b])); blobs.set(id, b); return id; };
  const storeTree = map => { const s = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])); const id = sha1(JSON.stringify(s)); trees.set(id, new Map(s)); return id; };
  const storeCommit = ({ treeSha, parents, message }) => { const id = sha1(JSON.stringify({ treeSha, parents, message, seq: commits.size })); commits.set(id, { treeSha, parents, message }); return id; };
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = async (url, options = {}) => {
    const auth = options.headers?.Authorization || options.headers?.authorization;
    if (auth !== 'Bearer ' + token) return json({ message: 'Unauthorized' }, 401);
    const p = new URL(url).pathname.slice(`/repos/${repo}`.length);
    const m = (options.method || 'GET').toUpperCase();
    if (p === '' && m === 'GET') return json({ full_name: repo, private: true, default_branch: branch, html_url: `https://github.com/${repo}` });
    if (p === `/git/ref/heads/${branch}` && m === 'GET') return refs.has(branch) ? json({ object: { sha: refs.get(branch) } }) : json({ message: 'Empty' }, 409);
    if (p === '/contents/sync-meta.json' && m === 'PUT') {
      const body = JSON.parse(options.body);
      const bSha = storeBlob(Buffer.from(body.content, 'base64'));
      const tSha = storeTree(new Map([['sync-meta.json', bSha]]));
      const cSha = storeCommit({ treeSha: tSha, parents: [], message: body.message });
      refs.set(branch, cSha);
      return json({ commit: { sha: cSha, tree: { sha: tSha } } }, 201);
    }
    if (m === 'POST' && refs.size === 0) return json({ message: 'Git Repository is empty.' }, 409);
    if (p === '/git/blobs' && m === 'POST') {
      const body = JSON.parse(options.body);
      return json({ sha: storeBlob(body.encoding === 'base64' ? Buffer.from(body.content, 'base64') : Buffer.from(body.content, 'utf8')) }, 201);
    }
    if (p === '/git/trees' && m === 'POST') {
      const body = JSON.parse(options.body);
      const map = body.base_tree ? new Map(trees.get(body.base_tree)) : new Map();
      for (const e of body.tree || []) {
        if (e.sha === null) map.delete(e.path);
        else if (typeof e.content === 'string') map.set(e.path, storeBlob(Buffer.from(e.content, 'utf8')));
        else map.set(e.path, e.sha);
      }
      return json({ sha: storeTree(map) }, 201);
    }
    if (p === '/git/commits' && m === 'POST') {
      const body = JSON.parse(options.body);
      return json({ sha: storeCommit({ treeSha: body.tree, parents: body.parents || [], message: body.message }) }, 201);
    }
    if (p === `/git/refs/heads/${branch}` && m === 'PATCH') {
      const body = JSON.parse(options.body);
      refs.set(branch, body.sha);
      return json({ object: { sha: body.sha } });
    }
    let match;
    if ((match = p.match(/^\/git\/commits\/([a-f0-9]+)$/)) && m === 'GET') return json({ sha: match[1], tree: { sha: commits.get(match[1]).treeSha } });
    if ((match = p.match(/^\/git\/trees\/([a-f0-9]+)$/)) && m === 'GET') return json({ tree: [...trees.get(match[1]).entries()].map(([filePath, sha]) => ({ path: filePath, type: 'blob', sha })) });
    if ((match = p.match(/^\/git\/blobs\/([a-f0-9]+)$/)) && m === 'GET') return json({ encoding: 'base64', content: blobs.get(match[1]).toString('base64') });
    return json({ message: 'Not found' }, 404);
  };
  return { fetchImpl, repo, branch, token };
}

test('mobile Board, Pages and Calendar sync two-way with Desktop via GitHub cloud sync', async t => {
  fs.mkdirSync('work/test-mobile-sync', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('work/test-mobile-sync/desk-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const gh = createMockGitHubRepo();
  const deskStore = new NoteStore(root);
  const deskWs = new WorkspaceStore(deskStore);
  const boardId = deskWs.snapshot().boards[0].id;
  deskWs.updateBoard(boardId, { name: 'Mobile Tasks' });
  const { note: cardNote } = deskWs.createCard(boardId, { columnId: 'todo', title: 'Ship Mobile Board' });
  deskStore.save(cardNote.id, '# Ship Mobile Board\n\n- [ ] Verify board\n  - Subcheck\n- [x] Build UI', cardNote.revision);
  const { note: pageNote } = deskWs.createPage({ title: 'Architecture Notes' });
  deskStore.save(pageNote.id, '# Architecture Notes\n\n- Alpha\n  - Beta', pageNote.revision);

  const todayDate = new Date();
  const todayStr = [todayDate.getFullYear(), String(todayDate.getMonth() + 1).padStart(2, '0'), String(todayDate.getDate()).padStart(2, '0')].join('-');
  const evtStart = new Date(`${todayStr}T10:00:00`).toISOString();
  const evtEnd = new Date(`${todayStr}T11:00:00`).toISOString();
  const googlePatchCalls = [];
  let calVaultState = {
    account: { sub: 'sub-1', email: 'me@example.test', refresh_token: 'rt', client: { client_id: 'c.apps.googleusercontent.com', client_secret: 's' } },
    links: {},
  };
  const deskCal = new Calendar({
    storage: {
      read: () => structuredClone(calVaultState),
      write: next => { calVaultState = structuredClone(next); },
    },
    active: () => true,
    changed: () => {},
    google: () => ({
      async list() {
        return [
          { id: 'evt_standup', etag: '"1"', organizer: { self: true }, summary: 'Morning Standup', description: 'Original agenda', start: { dateTime: evtStart }, end: { dateTime: evtEnd } },
          { id: 'evt_linked', etag: '"2"', organizer: { self: true }, summary: 'Review Page', description: '', start: { date: todayStr }, end: { date: new Date(Date.parse(todayStr + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) } },
        ];
      },
      async updateDescription(eventId, description) {
        googlePatchCalls.push({ eventId, description });
        return { id: eventId, description, etag: '"3"' };
      },
    }),
  });
  deskCal.put(pageNote.id, {
    eventId: 'evt_linked',
    owner: 'sub-1',
    email: 'me@example.test',
    value: { title: 'Review Page', start: todayStr, end: new Date(Date.parse(todayStr + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) },
    base: { title: 'Review Page', start: todayStr, end: new Date(Date.parse(todayStr + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) },
  });
  await deskCal.refreshSnapshot(true);

  const deskEngine = new GitHubSyncEngine({
    adapter: new DesktopAdapter(deskStore, () => {}, { workspace: deskWs, calendar: deskCal, getSecretKey: () => gh.token }),
    client: new GitHubClient({ repo: gh.repo, branch: gh.branch, token: gh.token, fetchImpl: gh.fetchImpl }),
    uuid: randomUUID,
  });
  await deskEngine.sync();

  // Boot mobile PWA and connect to the same GitHub repo
  const { w } = await setup(t);
  const $ = id => w.document.getElementById(id);
  w.fetch = gh.fetchImpl;
  await w.notes.cloudConfigure({ repo: gh.repo, branch: gh.branch, token: gh.token });
  await w.notes.syncNow();

  // 1. Open Board tab -> sees synced board, columns, card with 1/2 todo badge
  $('mTabBoard').click();
  await delay(30);
  assert.equal($('mobileWorkspace').hidden, false);
  assert.match($('mBoardTabs').textContent, /Mobile Tasks/);
  const cardEl = w.document.querySelector(`.mCard[data-note-id="${cardNote.id}"]`);
  assert.ok(cardEl, 'synced card should render on mobile board');
  assert.match(cardEl.textContent, /1\/2/);

  // Tap card -> move from To do to Done with 1 tap
  cardEl.click();
  await delay(20);
  assert.equal($('mobileCardDialog').open, true);
  const doneChip = [...$('mCardColChips').querySelectorAll('button')].find(b => /Done/i.test(b.textContent));
  assert.ok(doneChip);
  doneChip.click();
  await delay(20);

  // Open card in Notes editor -> preserves hierarchical numbering 1. / 1.1 / 2. and shows Back to Board pill
  $('mCardEditNote').click();
  await delay(60);
  assert.equal($('mobileBackStrip').hidden, false);
  assert.match($('mobileBackBtn').textContent, /Mobile Tasks/);
  const nums = [...w.document.querySelectorAll('#rich li[data-num]')].map(li => li.getAttribute('data-num'));
  assert.deepEqual(nums, ['1.', '1.1', '2.']);

  // Return to Board, open Pages tab and verify synced page
  $('mobileBackBtn').click();
  await delay(20);
  assert.equal($('mobileWorkspace').hidden, false);
  $('mPagesTabBtn').click();
  await delay(20);
  assert.match($('mPagesList').textContent, /Architecture Notes/);

  // 2. Open Calendar tab -> sees synced events in Agenda, Day, and 3 Days views
  $('mTabCalendar').click();
  await delay(30);
  assert.equal($('mobileCalendar').hidden, false);
  assert.match($('mCalAgendaList').textContent, /Morning Standup/);
  assert.match($('mCalAgendaList').textContent, /Review Page/);

  // Switch to Day timeline view and back to Agenda
  w.document.querySelector('[data-cal-view="day"]').click();
  await delay(20);
  assert.equal($('mCalGridWrap').hidden, false);
  assert.match($('mCalHours').textContent, /Morning Standup/);
  w.document.querySelector('[data-cal-view="3day"]').click();
  await delay(20);
  assert.equal($('mCalDates').querySelectorAll('.mCalDayHead').length, 3);
  w.document.querySelector('[data-cal-view="agenda"]').click();
  await delay(20);

  // Filter Linked only
  $('mCalFilterLinked').click();
  await delay(20);
  assert.doesNotMatch($('mCalAgendaList').textContent, /Morning Standup/);
  assert.match($('mCalAgendaList').textContent, /Review Page/);
  $('mCalFilterLinked').click();
  await delay(20);

  // Tap Morning Standup -> edit content & save -> queues two-way edit to GitHub
  const standupBtn = w.document.querySelector('.mEventCard[data-event-id="evt_standup"]');
  assert.ok(standupBtn);
  standupBtn.click();
  await delay(20);
  assert.equal($('mobileEventDialog').open, true);
  assert.equal($('mEventContent').value, 'Original agenda');
  $('mEventContent').value = 'Updated from iPhone';
  $('mEventSave').click();
  await delay(20);
  $('mEventDialogClose').click();

  // Tap linked event -> Open Note jumps straight to linked note
  const linkedBtn = w.document.querySelector('.mEventCard[data-event-id="evt_linked"]');
  assert.ok(linkedBtn);
  linkedBtn.click();
  await delay(20);
  assert.equal($('mEventOpenNote').hidden, false);
  $('mEventOpenNote').click();
  await delay(50);
  assert.equal((await w.notes.load()).id, pageNote.id);
  assert.match($('mobileBackBtn').textContent, /Calendar/);

  // 3. Push mobile edits to GitHub -> Desktop syncs & receives board move + flushes Google Calendar edit!
  await w.notes.syncNow();
  await deskEngine.sync();
  await deskCal.flushPendingContentEdits();

  const deskSnap = deskWs.snapshot();
  assert.equal(deskSnap.items[cardNote.id].props.status, 'done');
  assert.ok(googlePatchCalls.some(c => c.eventId === 'evt_standup' && c.description === 'Updated from iPhone'));
});

test('portrait Home Screen tabs lower the button edge without shrinking tap targets', () => {
  const css = fs.readFileSync('mobile-dist/mobile.css', 'utf8');
  const [, normal, portrait] = css.match(/--m-tab-bottom:([^;]+);[\s\S]*?@media \(display-mode:standalone\) and \(orientation:portrait\)\{[^}]*--m-tab-bottom:([^;]+);/);
  const { window } = new JSDOM('');
  const probe = window.document.body;
  function bottom(rule, inset) {
    // jsdom can evaluate CSS math once the platform inset has been supplied.
    probe.style.paddingBottom = '';
    probe.style.paddingBottom = rule.replaceAll('var(--m-bottom-inset)', inset + 'px');
    return window.getComputedStyle(probe).paddingBottom;
  }
  assert.equal(bottom(normal, 34), '40px');
  for (const [inset, gap] of [[0, 10], [21, 26], [34, 26], [48, 40]]) {
    assert.equal(bottom(portrait, inset), gap + 'px');
  }
  assert.match(css, /\.mTabBar\{[^}]*padding:[^;]*var\(--m-tab-bottom\)/);
  assert.match(css, /--m-tab-height:46px;/);
  assert.match(css, /\.mTabBar button\{[^}]*min-height:var\(--m-tab-height\)/);
  assert.match(css, /#drawer\{[^}]*bottom:calc\(7px \+ var\(--m-tab-height\) \+ var\(--m-tab-bottom\)\)/);
  window.close();
});

test('restore only a missing top-inset-sized strip on a standalone phone', () => {
  assert.equal(standaloneHeight(812,812,874,62,true,false),874);
  assert.equal(standaloneHeight(813,813,874,62,true,false),874);
  assert.equal(standaloneHeight(874,874,874,62,true,false),874);
  assert.equal(standaloneHeight(812,812,874,0,true,false),812);
  assert.equal(standaloneHeight(812,812,874,62,false,false),812);
  assert.equal(standaloneHeight(812,520,874,62,true,true),520);
  assert.equal(standaloneHeight(705,705,874,62,true,false),705);
});

test('standalone height survives tab changes, keyboard dismissal and rotation', async t => {
  const {w} = await setup(t);
  const root = w.document.documentElement;
  const height = () => root.style.getPropertyValue('--mobile-height');
  Object.defineProperty(w.navigator, 'standalone', {value:true, configurable:true});
  Object.defineProperty(w.screen, 'width', {value:402, configurable:true});
  Object.defineProperty(w.screen, 'height', {value:874, configurable:true});
  w.document.body.style.paddingTop = '62px';
  w.innerWidth = 402;
  w.innerHeight = 812;
  w.visualViewport = {height:812, offsetTop:0, scale:1};
  const resize = () => w.dispatchEvent(new w.Event('resize'));
  for (const tab of ['board','calendar','notes']) {
    root.dataset.mobileTab = tab;
    resize();
    assert.equal(height(),'874px');
  }
  w.visualViewport.height = 490;
  w.visualViewport.offsetTop = 22;
  resize();
  assert.equal(root.style.getPropertyValue('--kb-height'),'490px');
  assert.equal(root.style.getPropertyValue('--kb-top'),'22px');
  w.visualViewport.height = 812;
  w.visualViewport.offsetTop = 0;
  w.dispatchEvent(new w.Event('pageshow'));
  assert.equal(root.classList.contains('kb-open'),false);
  assert.equal(height(),'874px');
  w.innerWidth = 370;
  resize();
  assert.equal(height(),'812px');
  w.innerWidth = 874;
  w.innerHeight = w.visualViewport.height = 402;
  w.dispatchEvent(new w.Event('orientationchange'));
  assert.equal(root.classList.contains('kb-open'),false);
  assert.equal(height(),'402px');
  assert.equal(root.style.getPropertyValue('--kb-top'),'');
});

test('mobile PWA locks viewport edge-to-edge for iPhone safe areas and recovers after keyboard dismiss', async t => {
  const html = fs.readFileSync('mobile-dist/index.html', 'utf8');
  const css = fs.readFileSync('mobile-dist/mobile.css', 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /maximum-scale=1/);
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /height:var\(--mobile-height,100dvh\)/);
  assert.match(css, /\.mobile-app body\{\s*position:absolute/);

  const { w } = await setup(t);
  let vvHeight = 874;
  let vvOffsetTop = 0;
  const vvListeners = new Map();
  w.visualViewport = {
    get height() { return vvHeight; },
    get offsetTop() { return vvOffsetTop; },
    addEventListener(ev, fn) {
      if (!vvListeners.has(ev)) vvListeners.set(ev, []);
      vvListeners.get(ev).push(fn);
    },
  };
  Object.defineProperty(w, 'innerHeight', { value: 874, configurable: true });
  w.dispatchEvent(new w.Event('resize'));
  assert.equal(w.document.documentElement.classList.contains('kb-open'), false);
  // Simulate iOS keyboard opening
  vvHeight = 520;
  w.dispatchEvent(new w.Event('resize'));
  assert.equal(w.document.documentElement.classList.contains('kb-open'), true);
  assert.equal(w.document.documentElement.style.getPropertyValue('--kb-height'), '520px');
  // Simulate iOS keyboard closing
  vvHeight = 874;
  w.dispatchEvent(new w.Event('resize'));
  assert.equal(w.document.documentElement.classList.contains('kb-open'), false);
  assert.equal(w.document.documentElement.style.getPropertyValue('--kb-height'), '');
});

test('Sticky and Notes isolate search and new pages carry an up-to-date path', async t => {
  const { w } = await setup(t), $ = id => w.document.getElementById(id);
  const quick = await w.notes.load();
  $('library').click(); await delay(70);
  const has = id => !!$('noteList').querySelector('[data-id="'+id+'"]');
  assert.ok(has(quick.id));
  $('kindNotes').click();
  assert.ok(!has(quick.id));
  $('libraryNew').click();
  assert.equal($('choosePath').hidden, false);
  $('choosePath').requestSubmit();
  await delay(100);
  const page = await w.notes.load();
  assert.notEqual(page.id,quick.id);
  assert.equal($('noteLocation').textContent,'Notes');
  $('docTitle').value='Essay'; $('docTitle').dispatchEvent(new w.Event('input'));
  $('library').click(); await delay(100);
  assert.ok(has(page.id) && !has(quick.id));
  $('kindSticky').click();
  $('search').value='Essay'; $('search').dispatchEvent(new w.Event('input'));
  assert.ok(!has(page.id));
  $('kindNotes').click();
  $('libraryNew').click();
  $('noteDestination').value='page:'+page.id;
  $('choosePath').requestSubmit(); await delay(90);
  assert.equal($('noteLocation').textContent, 'Notes / Essay');
  const child = await w.notes.load();
  assert.equal((await w.notes.list()).find(n => n.id === child.id).parentId, page.id);
  $('library').click(); await delay(70);
  $('kindSticky').click();
  assert.ok(has(quick.id) && !has(child.id) && !has(page.id));
});

test('same-heading conflict versions stay searchable under one original and readable without rewriting it', async t => {
  const { w } = await setup(t), $ = id => w.document.getElementById(id);
  const root = await w.notes.load();
  const original = '# Shared title\n\nComplete copy';
  w.notes.save(original, root.revision, root.id);
  const makeCopy = (id, body, conflictOf) => {
    const row = { id, conflictOf, content: '# Shared title\n\n' + body, updated: Date.now(), revision: randomUUID(), tone: 100 };
    w.localStorage.setItem('markdown-sticky:note:' + id, JSON.stringify(row));
  };
  const a = randomUUID(), b = randomUUID(), other = randomUUID();
  makeCopy(a,'partial A',root.id);
  makeCopy(b,'partial B',root.id);
  makeCopy(other,'unrelated',null);
  $('library').click(); await delay(90);
  const card = id => $('noteList').querySelector('[data-id="'+id+'"]');
  assert.ok(card(root.id) && card(other));
  assert.ok(!card(a) && !card(b));
  $('search').value='partial B'; $('search').dispatchEvent(new w.Event('input'));
  assert.ok(card(root.id) && !card(other));
  const count = $('noteList').querySelector('.versionCount');
  assert.equal(count.textContent,'Versions (2)');
  count.click();
  assert.ok($('versionsDialog').open);
  assert.equal($('versionText').readOnly,true);
  assert.equal($('versionText').value,'# Shared title\n\npartial B');
  $('versionChoice').value = '0'; $('versionChoice').dispatchEvent(new w.Event('change'));
  assert.equal($('versionText').value, original);
  $('closeVersions').click();
  w.document.querySelector('[data-find-all]').click();
  await delay(30);
  const field = $('quickFind').querySelector('input');
  field.value = 'partial B';
  field.dispatchEvent(new w.Event('input'));
  const route = $('quickFind').querySelector('.qPath');
  assert.match(route.textContent, /Versions/);
  route.click();
  const reader = $('quickFind').querySelector('textarea');
  assert.equal(reader.readOnly,true);
  assert.equal(reader.value,'# Shared title\n\npartial B');
  $('quickFind').querySelector('.qClose').click();
  assert.equal((await w.notes.load()).content,original);
});

test('Ctrl+K searches the local library and opens the selected sticky from another tab', async t => {
  const { w } = await setup(t), d = w.document, $ = id => d.getElementById(id);
  const first = await w.notes.load();
  $('docTitle').value = '蓝色 <draft>';
  $('docTitle').dispatchEvent(new w.Event('input'));
  $('new').click();
  await delay(80);
  assert.notEqual((await w.notes.load()).id,first.id);
  await w.notes.showWorkspace();
  const key = (key,extra={}) => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
  key('k',{ctrlKey:true,isComposing:true});
  assert.equal($('quickFind').open,false);
  key('k',{ctrlKey:true});
  await delay(30);
  const field = d.querySelector('#quickFind input');
  assert.equal(d.activeElement,field);
  field.value = '蓝色';
  field.dispatchEvent(new w.Event('input'));
  assert.equal(d.querySelector('.qPath').textContent,'Sticky / 蓝色 <draft>');
  assert.equal(d.querySelector('.qHit draft'),null);
  key('Enter',{isComposing:true});
  assert.equal($('quickFind').open,true);
  key('Enter');
  await delay(50);
  assert.equal($('quickFind').open,false);
  assert.equal(d.documentElement.dataset.mobileTab,'notes');
  assert.equal((await w.notes.load()).id,first.id);
  assert.equal($('docTitle').value,'蓝色 <draft>');
  d.querySelector('[data-find-all]').click();
  await delay(20);
  assert.equal($('quickFind').open,true);
  key('Escape');
  assert.equal($('quickFind').open,false);
});
