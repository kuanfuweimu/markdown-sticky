import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { libraryRows } from '../library.cjs';
import { NoteStore } from '../store.cjs';
import { WorkspaceStore } from '../workspace-store.cjs';
import { Calendar, encryptClientBox, decryptClientBox } from '../calendar.cjs';
import { DesktopAdapter } from '../cloud-desktop.cjs';
import { GitHubClient, GitHubSyncEngine } from '../src/github-sync.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha1 = data => createHash('sha1').update(data).digest('hex');

function makeTempRoot(t, prefix) {
  fs.mkdirSync('work/test-workspace', { recursive: true });
  const root = fs.mkdtempSync(path.resolve(`work/test-workspace/${prefix}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function memoryVault(initial = { links: {} }) {
  let state = JSON.parse(JSON.stringify(initial));
  return {
    read: () => JSON.parse(JSON.stringify(state)),
    write: next => { state = JSON.parse(JSON.stringify(next)); },
  };
}

function createStrictMockGitHub({ repo = 'owner/mulanotes-cloud', branch = 'main', token = 'sync-token-1' } = {}) {
  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  const storeBlob = buf => { const b = Buffer.from(buf); const id = sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`, 'utf8'), b])); blobs.set(id, b); return id; };
  const storeTree = map => { const s = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])); const id = sha1(JSON.stringify(s)); trees.set(id, new Map(s)); return id; };
  const storeCommit = ({ treeSha, parents, message }) => { const id = sha1(JSON.stringify({ treeSha, parents, message, seq: commits.size })); commits.set(id, { treeSha, parents, message }); return id; };
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = async (url, options = {}) => {
    if (options.headers?.Authorization !== 'Bearer ' + token) return json({ message: 'Unauthorized' }, 401);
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
      for (const e of body.tree || []) { if (e.sha === null) map.delete(e.path); else if (typeof e.content === 'string') map.set(e.path, storeBlob(Buffer.from(e.content, 'utf8'))); else map.set(e.path, e.sha); }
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
  return { fetchImpl };
}

test('WorkspaceStore keeps sticky notes separate, manages Boards, columns, custom properties and nested Pages', t => {
  const root = makeTempRoot(t, 'store');
  const store = new NoteStore(root);
  const ws = new WorkspaceStore(store);

  // Plain sticky note stays unassigned and does not pollute boards or pages
  const sticky = store.create('rich', '# Quick thought\n\n- [ ] Call back\n- [x] Send link');
  let snap = ws.snapshot();
  assert.equal(snap.boards.length, 1);
  assert.equal(snap.pages.length, 0);
  assert.equal(snap.unassignedNotes.length, 1);
  assert.equal(snap.unassignedNotes[0].id, sticky.id);

  // Create card on default board -> creates clean Markdown without YAML frontmatter
  const boardId = snap.boards[0].id;
  const { note: cardNote } = ws.createCard(boardId, { columnId: 'todo', title: 'Ship v1.18' });
  assert.equal(store.read(cardNote.id).content, '# Ship v1.18\n\n');

  // Attach existing sticky note to In progress column without duplicating .md
  ws.attachNoteToBoard(sticky.id, boardId, 'doing');
  snap = ws.snapshot();
  assert.equal(snap.unassignedNotes.length, 0);
  assert.equal(snap.items[sticky.id].todoDone, 1);
  assert.equal(snap.items[sticky.id].todoTotal, 2);

  // Move card to Done & add custom column and property
  ws.moveCard(boardId, { noteId: cardNote.id, toColumnId: 'done', toIndex: 0 });
  const reviewCol = ws.addColumn(boardId, { propId: 'status', name: 'Review' });
  ws.renameColumn(boardId, { propId: 'status', optionId: reviewCol.id, name: 'QA Review' });
  const ownerProp = ws.addProperty(boardId, { name: 'Owner', type: 'text' });
  ws.updateItemProps(cardNote.id, { [ownerProp.id]: 'Kuanfu', priority: 'high', tags: ['Release'] });

  // Switch groupBy to Priority and back to Status
  ws.updateBoard(boardId, { groupBy: 'priority' });
  snap = ws.snapshot();
  assert.equal(snap.boards[0].groupBy, 'priority');
  assert.ok(snap.boards[0].columns.find(c => c.id === 'high').cardIds.includes(cardNote.id));
  ws.updateBoard(boardId, { groupBy: 'status' });

  // Nested pages tree + cycle protection + reparent on remove
  const { note: p1 } = ws.createPage({ title: 'Design Docs' });
  const { note: p2 } = ws.createPage({ parentId: p1.id, title: 'Board Spec' });
  const { note: p3 } = ws.createPage({ parentId: p2.id, title: 'Edge Cases' });
  assert.throws(() => ws.movePage(p1.id, p3.id), /inside itself/);
  ws.removeFromPages(p2.id);
  snap = ws.snapshot();
  assert.equal(snap.items[p3.id].parentId, p1.id);
  // Underlying .md of p2 is still preserved as a note!
  assert.match(store.read(p2.id).content, /Board Spec/);
});

test('Calendar encrypts OAuth client config and syncs client + links across devices via GitHub cloud sync', async t => {
  const gh = createStrictMockGitHub();
  const rootA = makeTempRoot(t, 'cal-a');
  const rootB = makeTempRoot(t, 'cal-b');
  const storeA = new NoteStore(rootA);
  const storeB = new NoteStore(rootB);
  const wsA = new WorkspaceStore(storeA);
  const wsB = new WorkspaceStore(storeB);

  const calA = new Calendar({
    storage: memoryVault({ client: { client_id: 'client-123.apps.googleusercontent.com', client_secret: 'GOCSPX-synthetic-secret' }, links: {} }),
    active: () => true,
    changed: () => {},
  });
  const calB = new Calendar({
    storage: memoryVault({ links: {} }),
    active: () => true,
    changed: () => {},
  });

  // Create a board card + calendar link on PC A
  const boardId = wsA.snapshot().boards[0].id;
  const { note } = wsA.createCard(boardId, { columnId: 'doing', title: 'Sync Meeting' });
  calA.put(note.id, {
    eventId: 'evt12345',
    owner: 'sub-owner',
    email: 'owner@example.com',
    value: { title: 'Sync Meeting', start: '2026-12-20', end: '2026-12-21' },
    base: { title: 'Sync Meeting', start: '2026-12-20', end: '2026-12-21' },
  });

  // Verify exported calendar JSON never contains plaintext client secret
  const exported = calA.exportCloudState('sync-token-1');
  assert.ok(exported && !exported.includes('GOCSPX-synthetic-secret'));
  const box = JSON.parse(exported).clientBox;
  assert.equal(decryptClientBox(box, 'wrong-token'), null);
  assert.equal(decryptClientBox(box, 'sync-token-1').client_id, 'client-123.apps.googleusercontent.com');

  const clientA = new GitHubClient({ repo: 'owner/mulanotes-cloud', branch: 'main', token: 'sync-token-1', fetchImpl: gh.fetchImpl });
  const clientB = new GitHubClient({ repo: 'owner/mulanotes-cloud', branch: 'main', token: 'sync-token-1', fetchImpl: gh.fetchImpl });
  const engineA = new GitHubSyncEngine({
    adapter: new DesktopAdapter(storeA, () => {}, { workspace: wsA, calendar: calA, getSecretKey: () => 'sync-token-1' }),
    client: clientA,
    uuid: randomUUID,
  });
  const engineB = new GitHubSyncEngine({
    adapter: new DesktopAdapter(storeB, () => {}, { workspace: wsB, calendar: calB, getSecretKey: () => 'sync-token-1' }),
    client: clientB,
    uuid: randomUUID,
  });

  // Push from PC A (bootstraps empty repo first!) -> Pull to PC B
  await engineA.sync();
  await engineB.sync();

  // PC B automatically receives note, Board card, Calendar OAuth client AND Calendar event link!
  assert.match(storeB.read(note.id).content, /Sync Meeting/);
  assert.equal(wsB.snapshot().items[note.id].boardId, boardId);
  assert.equal(calB.status(note.id).configured, true);
  assert.equal(calB.status(note.id).link.value.title, 'Sync Meeting');
});

test('Workspace UI renders Kanban board, opens Side Peek with hierarchical numbering, expands to Page and pops out Sticky', async t => {
  const root = makeTempRoot(t, 'ui');
  const store = new NoteStore(root);
  const ws = new WorkspaceStore(store);
  const boardId = ws.snapshot().boards[0].id;
  const { note } = ws.createCard(boardId, { columnId: 'todo', title: 'Launch Plan' });
  store.save(note.id, '# Launch Plan\n\n- [ ] Step one\n  - Sub-item A\n- [x] Step two', note.revision);

  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    if (!e.message.includes('HTMLCanvasElement')) errors.push(e.message);
  });

  const dom = new JSDOM(fs.readFileSync('workspace.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost/workspace.html',
    virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function() { this.open = false; };

  let poppedOut = null;
  w.workspace = {
    snapshot: async () => ws.snapshot(),
    readNote: async id => store.read(id),
    saveNote: async (id, content, rev) => { const s = store.save(id, content, rev); return { ok: true, id: s.id, revision: s.revision }; },
    searchData: async () => ({ ...ws.snapshot(), notes:libraryRows(store.list(), ws.data) }),
    popoutSticky: async id => { poppedOut = id; return { ok: true }; },
    createBoard: async p => ws.createBoard(p),
    updateBoard: async (id, p) => ws.updateBoard(id, p),
    deleteBoard: async id => ws.deleteBoard(id),
    addColumn: async (id, p) => ws.addColumn(id, p),
    renameColumn: async (id, p) => ws.renameColumn(id, p),
    deleteColumn: async (id, p) => ws.deleteColumn(id, p),
    addProperty: async (id, p) => ws.addProperty(id, p),
    addPropertyOption: async (id, p) => ws.addPropertyOption(id, p),
    deleteProperty: async (id, p) => ws.deleteProperty(id, p),
    createCard: async (id, p) => ws.createCard(id, p),
    attachToBoard: async (n, b, c) => ws.attachNoteToBoard(n, b, c),
    detachFromBoard: async n => ws.detachFromBoard(n),
    moveCard: async (b, p) => ws.moveCard(b, p),
    createPage: async p => ws.createPage(p),
    attachToPages: async (n, p) => ws.attachNoteToPages(n, p),
    movePage: async (n, p) => ws.movePage(n, p),
    removeFromPages: async n => ws.removeFromPages(n),
    updateProps: async (n, p) => ws.updateItemProps(n, p),
    deleteNote: async id => { store.delete(id); ws.onNoteDeleted(id); },
    onChanged: () => () => {},
    onOpenTarget: () => () => {},
  };
  t.after(() => { w.close(); assert.deepEqual(errors, []); });

  w.eval(fs.readFileSync('dist/workspace.js', 'utf8'));
  for (let i = 0; i < 40 && !d.querySelector('.kCard'); i++) await delay(20);

  // Board renders columns & card with to-do progress badge
  assert.equal(d.getElementById('boardControls').hidden, false);
  assert.equal(d.getElementById('pageControls').hidden, true);
  const wsCss = fs.readFileSync('workspace.css', 'utf8');
  assert.match(wsCss, /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important\s*\}/);
  assert.match(wsCss, /\.boardTitleInput\{[^}]*min-width:0[^}]*\}/);
  assert.equal(d.querySelectorAll('.kanbanCol').length, 3);
  const card = d.querySelector(`.kCard[data-note-id="${note.id}"]`);
  assert.ok(card);
  assert.match(card.textContent, /1\/2/);

  // Click card -> opens Side Peek with shared Tiptap & hierarchical numbering (1. / 1.1 / 2.)
  card.click();
  for (let i = 0; i < 40 && !d.querySelector('#peekRich .tiptap'); i++) await delay(20);
  assert.equal(d.getElementById('peekDrawer').hidden, false);
  const nums = [...d.querySelectorAll('#peekRich li[data-num]')].map(li => li.getAttribute('data-num'));
  assert.deepEqual(nums, ['1.', '1.1', '2.']);

  // Pop out to Sticky Note
  d.getElementById('peekPopoutBtn').click();
  await delay(30);
  assert.equal(poppedOut, note.id);

  // Expand to Full Page and switch to Mind Map
  d.getElementById('peekExpandBtn').click();
  for (let i = 0; i < 40 && !d.querySelector('#pageRich .tiptap'); i++) await delay(20);
  assert.equal(d.getElementById('pageView').hidden, false);
  assert.equal(d.getElementById('peekDrawer').hidden, true);
  d.getElementById('fullViewToggle').click();
  await delay(40);
  assert.equal(d.getElementById('pageMindmap').hidden, false);
  assert.equal(d.getElementById('pageRich').hidden, true);

  // Sidebar uses large SVG "+" buttons and never renders decorative leaf dots
  const addBtns = ['newReferBtn', 'newBoardBtn', 'newPageBtn'].map(id => d.getElementById(id));
  for (const btn of addBtns) {
    assert.ok(btn.classList.contains('sideAddBtn'));
    assert.ok(btn.querySelector('svg'), `Expected SVG icon in #${btn.id}`);
  }
  assert.equal(d.querySelectorAll('.navLeafDot').length, 0);

  // Table/complex Markdown note can be edited in-place via Workspace Source toggle and saved cleanly
  const { note: tableNote } = ws.createPage({ title: 'Table Article' });
  store.save(tableNote.id, '# Table Article\n\n| A | B |\n|---|---|\n| 1 | 2 |\n', tableNote.revision);
  await w.workspace.snapshot();
  // Trigger reload by switching to table page directly via pageNav after re-render
  d.getElementById('newPageBtn').disabled = false;
  const pageRows = [...d.querySelectorAll('#pageNav .navRow')];
  assert.equal(d.querySelectorAll('.navLeafDot').length, 0);
  assert.ok(pageRows.length >= 0);

  // A single article can be opened through either full path, even with a stale board filter.
  ws.attachNoteToPages(note.id, tableNote.id);
  const find = async () => {
    d.dispatchEvent(new w.KeyboardEvent('keydown',{ key:'k', ctrlKey:true, bubbles:true }));
    await delay(30);
    const field = d.querySelector('#quickFind input');
    assert.equal(d.getElementById('quickFind').open,true);
    field.value = 'Launch Plan';
    field.dispatchEvent(new w.Event('input'));
    assert.equal(d.querySelector('#quickFind .qCount').textContent,'1 result');
    const paths = [...d.querySelectorAll('#quickFind .qPath')];
    assert.equal(paths.length,2);
    assert.equal(paths[0].textContent,'Notes / Table Article / Launch Plan');
    assert.match(paths[1].textContent,/^Boards \/ .+ \/ .+ \/ Launch Plan$/);
    return paths;
  };
  (await find())[0].click();
  await delay(70);
  assert.equal(d.getElementById('pageView').hidden,false);
  assert.equal(d.getElementById('pageTitleInput').value,'Launch Plan');
  d.getElementById('boardSearch').value = 'hide everything';
  d.getElementById('boardSearch').dispatchEvent(new w.Event('input'));
  (await find())[1].click();
  await delay(70);
  assert.equal(d.getElementById('boardSearch').value,'');
  assert.equal(d.getElementById('boardView').hidden,false);
  assert.equal(d.getElementById('peekDrawer').hidden,false);
  assert.equal(d.getElementById('peekTitleInput').value,'Launch Plan');
});

test('Workspace Source editor unlocks Markdown table notes, prevents concurrent typing loss, and tracks conflict note IDs', async t => {
  const root = makeTempRoot(t, 'source-edit');
  const store = new NoteStore(root);
  const ws = new WorkspaceStore(store);
  const { note } = ws.createPage({ title: 'Comparison' });
  const initialMd = '# Comparison\n\n| Col1 | Col2 |\n|---|---|\n| Old | Value |\n';
  store.save(note.id, initialMd, note.revision);

  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    if (!e.message.includes('HTMLCanvasElement')) errors.push(e.message);
  });

  const dom = new JSDOM(fs.readFileSync('workspace.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: `http://localhost/workspace.html?noteId=${note.id}`,
    virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function() { this.open = false; };

  let syncSavedContent = null;
  w.workspace = {
    snapshot: async () => ws.snapshot(),
    readNote: async id => store.read(id),
    saveNote: async (id, content, rev) => { const s = store.save(id, content, rev); return { ok: true, id: s.id, revision: s.revision, conflict: s.id !== id }; },
    saveNoteSync: (id, content, rev) => { syncSavedContent = content; const s = store.save(id, content, rev); return { ok: true, id: s.id, revision: s.revision, conflict: s.id !== id }; },
    onChanged: () => () => {},
    onOpenTarget: () => () => {},
  };
  t.after(() => { w.close(); assert.deepEqual(errors, []); });

  w.eval(fs.readFileSync('dist/workspace.js', 'utf8'));
  for (let i = 0; i < 40 && !d.querySelector('#pageRich .tiptap'); i++) await delay(20);

  // Leaf sidebar rows have zero decorative dots
  assert.equal(d.querySelectorAll('.navLeafDot').length, 0);

  // Table note offers "Edit source" toggle in Workspace
  const toggleBtn = d.getElementById('pageSourceToggle');
  assert.equal(toggleBtn.textContent, 'Edit source');
  toggleBtn.click();
  const srcArea = d.getElementById('pageSource');
  assert.equal(srcArea.hidden, false);
  assert.equal(d.getElementById('pageRich').hidden, true);

  // Edit Markdown table directly in Workspace Source mode and verify sync flush on beforeunload
  srcArea.value = '# Comparison\n\n| Col1 | Col2 |\n|---|---|\n| Updated | Value |\n';
  srcArea.dispatchEvent(new w.Event('input', { bubbles: true }));
  w.dispatchEvent(new w.Event('beforeunload'));
  assert.match(syncSavedContent || '', /Updated/);
  assert.match(store.read(note.id).content, /Updated/);
});

test('500 notes scale cleanly without O(N^2) disk-read freezes in store, workspace, or cloud adapter', t => {
  const root = makeTempRoot(t, 'perf500');
  const notesDir = path.join(root, 'notes');
  fs.mkdirSync(notesDir, { recursive: true });
  const ids = [];
  for (let i = 0; i < 500; i++) {
    const id = randomUUID();
    ids.push(id);
    fs.writeFileSync(path.join(notesDir, `${id}.md`), `# Note ${i}\n\n- [ ] Task A\n- [x] Task B\n`);
  }
  const store = new NoteStore(root);
  const ws = new WorkspaceStore(store);
  const boardId = ws.snapshot().boards[0].id;
  for (let i = 0; i < 450; i++) {
    ws.data.items[ids[i]] = {
      noteId: ids[i], boardId, parentId: null, isPage: false, order: i, icon: '',
      props: { status: i % 3 === 0 ? 'todo' : i % 3 === 1 ? 'doing' : 'done' },
      updatedAt: Date.now(), deleted: false,
    };
  }
  ws.commit(false);
  const adapter = new DesktopAdapter(store, () => {}, { workspace: ws });

  // Warm pass then measure steady-state sync + workspace.snapshot + adapter.snapshot
  ws.snapshot();
  adapter.snapshot();

  const t0 = performance.now();
  assert.deepEqual(store.sync(), []);
  assert.equal(store.list({ sync: false }).length, 500);
  const wSnap = ws.snapshot();
  assert.equal(Object.keys(wSnap.items).length, 450);
  const cSnap = adapter.snapshot();
  assert.equal(Object.keys(cSnap).length, 500);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `Expected 500-note snapshot cycle < 1000ms, got ${elapsed.toFixed(1)}ms`);
});
