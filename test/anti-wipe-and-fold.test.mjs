import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { NoteStore } from '../store.cjs';
import { DesktopAdapter } from '../cloud-desktop.cjs';
import { GitHubClient, GitHubSyncEngine } from '../src/github-sync.js';

const delay = ms => new Promise(r => setTimeout(r, ms));
const sha1 = data => createHash('sha1').update(data).digest('hex');

test('fold toggle chevron sits inside the left gutter (never clipped off-screen) in both sticky and workspace CSS', () => {
  for (const file of ['style.css', 'workspace.css']) {
    const css = fs.readFileSync(file, 'utf8');
    assert.ok(!css.includes('calc(-21px - var(--num-w'), `${file} must not double-subtract --num-w and clip fold-toggle off-screen`);
    assert.ok(!css.includes('calc(-45px - var(--num-w'), `${file} must not clip taskList fold-toggle off-screen`);
    assert.match(css, /\.prose li\[data-num\]\.outline-parent>p>\.fold-toggle[^}]*left:-22px/, `${file} positions numbered list fold-toggle cleanly at -22px`);
    assert.match(css, /\.fold-toggle\[aria-expanded="?false"?\][^}]*color:var\(--ink\)/, `${file} highlights collapsed expand chevron`);
  }
});

test('compositionend does not trigger an immediate stale reload that wipes newly typed Chinese text', async t => {
  const base = path.resolve('work/test-anti-wipe');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'ime-'));
  const store = new NoteStore(root);
  const original = store.create('rich', '1. 原内容');

  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost',
    virtualConsole: vc,
  });
  const w = dom.window;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {};

  let loadCalls = 0;
  let active = original;
  w.notes = {
    load: async () => { loadCalls++; return store.read(active.id); },
    list: async () => store.list(),
    save: (content, revision) => {
      active = store.save(active.id, content, revision);
      return { ok: true, id: active.id, revision: active.revision, conflict: false };
    },
    onChanged: () => () => {},
  };
  t.after(() => {
    w.close();
    assert.deepEqual(errors, []);
    fs.rmSync(root, { recursive: true, force: true });
  });

  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await delay(80);
  const loadsAfterInit = loadCalls;

  // Simulate external disk revert right before Chinese IME commits
  fs.writeFileSync(path.join(root, 'notes', original.id + '.md'), '1. 旧版本内容');
  w.document.dispatchEvent(new w.Event('compositionend', { bubbles: true }));
  await delay(40);
  assert.equal(loadCalls, loadsAfterInit, 'compositionend must not immediately fire api.load() inside ProseMirror flush window');
  assert.match(w.document.querySelector('.tiptap').textContent, /原内容/);
});

test('DesktopAdapter.readOne always reads fresh disk edits even when in-memory cache is stale', t => {
  const base = path.resolve('work/test-anti-wipe');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'readone-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new NoteStore(root);
  const note = store.create('rich', 'v1');
  const adapter = new DesktopAdapter(store, () => {});
  // Populate cache with v1
  assert.equal(store.readCached(note.id).content, 'v1');
  // Simulate external/concurrent write directly to disk without updating cache
  fs.writeFileSync(store.file(note.id), 'v2 fresh typing');
  const fresh = adapter.readOne(note.id);
  assert.equal(fresh.content, 'v2 fresh typing');
});

test('GitHubSyncEngine keeps local edits in place when the active open note conflicts with remote', async t => {
  const base = path.resolve('work/test-anti-wipe');
  fs.mkdirSync(base, { recursive: true });
  const rootA = fs.mkdtempSync(path.join(base, 'ghA-'));
  const rootB = fs.mkdtempSync(path.join(base, 'ghB-'));
  t.after(() => {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  });

  // Minimal mock GitHub API
  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  const storeBlob = buf => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const id = sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`, 'utf8'), b]));
    blobs.set(id, b);
    return id;
  };
  const storeTree = map => {
    const sorted = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const id = sha1(JSON.stringify(sorted));
    trees.set(id, new Map(sorted));
    return id;
  };
  const storeCommit = ({ treeSha, parents, message }) => {
    const id = sha1(JSON.stringify({ treeSha, parents, message, seq: commits.size }));
    commits.set(id, { treeSha, parents, message });
    return id;
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, options = {}) => {
    const sub = new URL(url).pathname.replace('/repos/owner/repo', '');
    const method = (options.method || 'GET').toUpperCase();
    if (sub === '/git/ref/heads/main' && method === 'GET') {
      const h = refs.get('main');
      return h ? json({ object: { sha: h } }) : json({ message: 'empty' }, 409);
    }
    if (sub === '/contents/sync-meta.json' && method === 'PUT') {
      const body = JSON.parse(options.body);
      const tSha = storeTree(new Map([['sync-meta.json', storeBlob(Buffer.from(body.content, 'base64'))]]));
      const cSha = storeCommit({ treeSha: tSha, parents: [], message: body.message });
      refs.set('main', cSha);
      return json({ commit: { sha: cSha, tree: { sha: tSha } } }, 201);
    }
    let m;
    if ((m = sub.match(/^\/git\/commits\/([a-f0-9]+)$/)) && method === 'GET') return json({ sha: m[1], tree: { sha: commits.get(m[1]).treeSha } });
    if ((m = sub.match(/^\/git\/trees\/([a-f0-9]+)$/)) && method === 'GET') {
      return json({ sha: m[1], tree: [...trees.get(m[1]).entries()].map(([p, s]) => ({ path: p, mode: '100644', type: 'blob', sha: s, size: blobs.get(s)?.length || 0 })) });
    }
    if ((m = sub.match(/^\/git\/blobs\/([a-f0-9]+)$/)) && method === 'GET') return json({ sha: m[1], encoding: 'base64', content: blobs.get(m[1]).toString('base64') });
    if (sub === '/git/trees' && method === 'POST') {
      const body = JSON.parse(options.body);
      const map = new Map(trees.get(body.base_tree) || []);
      for (const e of body.tree || []) {
        if (e.sha === null) map.delete(e.path);
        else if (typeof e.content === 'string') map.set(e.path, storeBlob(Buffer.from(e.content, 'utf8')));
        else map.set(e.path, e.sha);
      }
      return json({ sha: storeTree(map) }, 201);
    }
    if (sub === '/git/commits' && method === 'POST') {
      const body = JSON.parse(options.body);
      return json({ sha: storeCommit({ treeSha: body.tree, parents: body.parents || [], message: body.message }), tree: { sha: body.tree } }, 201);
    }
    if (sub === '/git/refs/heads/main' && method === 'PATCH') {
      const body = JSON.parse(options.body);
      refs.set('main', body.sha);
      return json({ object: { sha: body.sha } });
    }
    return json({ message: 'not found' }, 404);
  };

  const storeA = new NoteStore(rootA);
  const storeB = new NoteStore(rootB);
  const note = storeA.create('rich', '1. 初始内容');

  const clientA = new GitHubClient({ repo: 'owner/repo', branch: 'main', token: 'tok', fetchImpl });
  const clientB = new GitHubClient({ repo: 'owner/repo', branch: 'main', token: 'tok', fetchImpl });
  const adapterA = new DesktopAdapter(storeA, () => {}, { isEditing: id => id === note.id });
  const adapterB = new DesktopAdapter(storeB, () => {});
  const engineA = new GitHubSyncEngine({ adapter: adapterA, client: clientA, uuid: randomUUID });
  const engineB = new GitHubSyncEngine({ adapter: adapterB, client: clientB, uuid: randomUUID });

  await engineA.sync();
  await engineB.sync();

  // B pushes a remote update while A has the note open and writes new text
  storeB.save(note.id, '1. 远端旧改', storeB.read(note.id).revision);
  await engineB.sync();

  storeA.save(note.id, '1. 刚刚写完的新内容', storeA.read(note.id).revision);
  await engineA.sync();

  // Critical guarantee: A's currently open note keeps its newly written text!
  assert.equal(storeA.read(note.id).content, '1. 刚刚写完的新内容');
  // And the remote version is preserved as a separate conflict copy (zero data loss)
  const aContents = storeA.list().map(n => storeA.read(n.id).content).sort();
  assert.deepEqual(aContents, ['1. 刚刚写完的新内容', '1. 远端旧改']);
});

test('GitHubClient disables HTTP caching and GitHubSyncEngine never rolls back when getBranchHead returns a stale cached commit', async t => {
  const base = path.resolve('work/test-anti-wipe');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'stale-head-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  let staleHeadOverride = null;
  const headRequests = [];
  const storeBlob = buf => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const id = sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`, 'utf8'), b]));
    blobs.set(id, b);
    return id;
  };
  const storeTree = map => {
    const sorted = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const id = sha1(JSON.stringify(sorted));
    trees.set(id, new Map(sorted));
    return id;
  };
  const storeCommit = ({ treeSha, parents, message }) => {
    const id = sha1(JSON.stringify({ treeSha, parents, message, seq: commits.size }));
    commits.set(id, { treeSha, parents, message });
    return id;
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const sub = parsed.pathname.replace('/repos/owner/repo', '');
    const method = (options.method || 'GET').toUpperCase();
    if (sub === '/git/ref/heads/main' && method === 'GET') {
      headRequests.push({ url, cache: options.cache, cacheControl: options.headers?.['Cache-Control'] || '' });
      const h = staleHeadOverride || refs.get('main');
      return h ? json({ object: { sha: h } }) : json({ message: 'empty' }, 409);
    }
    if (sub === '/contents/sync-meta.json' && method === 'PUT') {
      const body = JSON.parse(options.body);
      const tSha = storeTree(new Map([['sync-meta.json', storeBlob(Buffer.from(body.content, 'base64'))]]));
      const cSha = storeCommit({ treeSha: tSha, parents: [], message: body.message });
      refs.set('main', cSha);
      return json({ commit: { sha: cSha, tree: { sha: tSha } } }, 201);
    }
    let m;
    if ((m = sub.match(/^\/git\/commits\/([a-f0-9]+)$/)) && method === 'GET') return json({ sha: m[1], tree: { sha: commits.get(m[1]).treeSha } });
    if ((m = sub.match(/^\/git\/trees\/([a-f0-9]+)$/)) && method === 'GET') {
      return json({ sha: m[1], tree: [...trees.get(m[1]).entries()].map(([p, s]) => ({ path: p, mode: '100644', type: 'blob', sha: s, size: blobs.get(s)?.length || 0 })) });
    }
    if ((m = sub.match(/^\/git\/blobs\/([a-f0-9]+)$/)) && method === 'GET') return json({ sha: m[1], encoding: 'base64', content: blobs.get(m[1]).toString('base64') });
    if (sub === '/git/trees' && method === 'POST') {
      const body = JSON.parse(options.body);
      const map = new Map(trees.get(body.base_tree) || []);
      for (const e of body.tree || []) {
        if (e.sha === null) map.delete(e.path);
        else if (typeof e.content === 'string') map.set(e.path, storeBlob(Buffer.from(e.content, 'utf8')));
        else map.set(e.path, e.sha);
      }
      return json({ sha: storeTree(map) }, 201);
    }
    if (sub === '/git/commits' && method === 'POST') {
      const body = JSON.parse(options.body);
      return json({ sha: storeCommit({ treeSha: body.tree, parents: body.parents || [], message: body.message }), tree: { sha: body.tree } }, 201);
    }
    if (sub === '/git/refs/heads/main' && method === 'PATCH') {
      const body = JSON.parse(options.body);
      refs.set('main', body.sha);
      return json({ object: { sha: body.sha } });
    }
    return json({ message: 'not found' }, 404);
  };

  const store = new NoteStore(root);
  const note = store.create('rich', '1. \n   1. keyword: 专业、多元\n2. 活动字标');
  const client = new GitHubClient({ repo: 'owner/repo', branch: 'main', token: 'tok', fetchImpl });
  const adapter = new DesktopAdapter(store, () => {});
  const engine = new GitHubSyncEngine({ adapter, client, uuid: randomUUID });

  // Push v1 (short 2-line draft)
  await engine.sync();
  const commitV1 = refs.get('main');
  assert.ok(headRequests.length >= 1);
  assert.equal(headRequests[0].cache, 'no-store');
  assert.match(headRequests[0].cacheControl, /no-store/);
  assert.match(headRequests[0].url, /\?_ts=\d+$/);

  // User types much more content and syncs v2
  const fullContent = '1. 主视觉方向\n   1. keyword: 专业、多元\n   2. 视觉节奏与3D结构\n   3. 空间氛围\n2. 活动字标\n\n补充想法';
  store.save(note.id, fullContent, store.read(note.id).revision);
  await engine.sync();
  const commitV2 = refs.get('main');
  assert.notEqual(commitV2, commitV1);

  // Simulate Electron net.fetch / GitHub replica returning stale commitV1 (max-age=60 cache bug!)
  staleHeadOverride = commitV1;
  let notified = false;
  adapter.notify = () => { notified = true; };
  await engine.sync();

  // MUST NOT roll back the local note to commitV1 or notify "Updated from file"!
  assert.equal(store.read(note.id).content, fullContent);
  assert.equal(notified, false);

  // Even if seenCommits were cleared, per-note version guard (remote.version < base.version) still blocks rollback!
  adapter.state.seenCommits = [];
  await engine.sync();
  assert.equal(store.read(note.id).content, fullContent);
  assert.equal(notified, false);
});

test('empty parent list item reserves a line so 1. and 1.1 never collapse onto the same row', () => {
  for (const file of ['style.css', 'workspace.css']) {
    const css = fs.readFileSync(file, 'utf8');
    assert.match(css, /\.prose li\[data-num\]>p\{min-height:/, `${file} reserves line height on empty parent item paragraph`);
    assert.match(css, /\.prose li\[data-num\]>ol:first-child,\.prose li\[data-num\]>ul:first-child\{padding-top:/, `${file} offsets direct nested lists below parent number`);
  }
});

test('SafeListItems guarantees every empty listItem and empty parent listItem starts with a real <p> so the caret sits beside the number', async t => {
  const dom = new JSDOM('<!doctype html><html><body><div id="e"></div></body></html>');
  const prev = { window: globalThis.window, document: globalThis.document, Node: globalThis.Node, HTMLElement: globalThis.HTMLElement, Element: globalThis.Element };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element });
  t.after(() => {
    dom.window.close();
    Object.assign(globalThis, prev);
  });
  const { Editor } = await import('@tiptap/core');
  const { richExtensions } = await import('../src/editors.js');
  const md = '# Identity\n\n1. Core\n   1. A\n2. \n\nBelow';
  const ed = new Editor({ element: dom.window.document.getElementById('e'), extensions: richExtensions(), content: md, contentType: 'markdown' });

  try {
    const items = [...dom.window.document.querySelectorAll('li[data-num]')];
    assert.ok(items.length >= 3);
    for (const li of items) {
      assert.equal(li.firstElementChild?.tagName, 'P', `list item ${li.getAttribute('data-num')} must always start with a real <p> element`);
    }
    const second = items.find(li => li.getAttribute('data-num') === '2.');
    assert.ok(second, 'item 2. should exist');
    assert.equal(second.firstElementChild?.tagName, 'P');
  } finally {
    ed.destroy();
  }
});
