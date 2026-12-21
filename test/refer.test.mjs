import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { NoteStore } from '../store.cjs';
import { WorkspaceStore } from '../workspace-store.cjs';
import { DesktopAdapter } from '../cloud-desktop.cjs';
import { BrowserWorkspace } from '../src/browser-workspace.js';
import { GitHubClient, GitHubSyncEngine } from '../src/github-sync.js';
import {
  extractPublicUrls,
  fetchReferLinkPreview,
  isPrivateIp,
  isSafePublicUrlString,
  parseLinkMetadataFromHtml,
} from '../refer-preview.cjs';

const sha1 = data => createHash('sha1').update(data).digest('hex');

function makeTempRoot(t, prefix) {
  fs.mkdirSync('work/test-refer', { recursive: true });
  const root = fs.mkdtempSync(path.resolve(`work/test-refer/${prefix}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function createMockGitHub({ repo = 'owner/mulanotes-cloud', branch = 'main', token = 'tok' } = {}) {
  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  const storeBlob = buf => {
    const b = Buffer.from(buf);
    const id = sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`, 'utf8'), b]));
    blobs.set(id, b);
    return id;
  };
  const storeTree = map => {
    const s = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const id = sha1(JSON.stringify(s));
    trees.set(id, new Map(s));
    return id;
  };
  const storeCommit = ({ treeSha, parents, message }) => {
    const id = sha1(JSON.stringify({ treeSha, parents, message, seq: commits.size }));
    commits.set(id, { treeSha, parents, message });
    return id;
  };
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = async (url, options = {}) => {
    if (options.headers?.Authorization !== 'Bearer ' + token) return json({ message: 'Unauthorized' }, 401);
    const p = new URL(url).pathname.slice(`/repos/${repo}`.length);
    const m = (options.method || 'GET').toUpperCase();
    if (p === '' && m === 'GET') return json({ full_name: repo, private: true, default_branch: branch });
    if (p === `/git/ref/heads/${branch}` && m === 'GET') return refs.has(branch) ? json({ object: { sha: refs.get(branch) } }) : json({ message: 'Empty' }, 409);
    if (p === '/contents/sync-meta.json' && m === 'PUT') {
      const body = JSON.parse(options.body);
      const bSha = storeBlob(Buffer.from(body.content, 'base64'));
      const tSha = storeTree(new Map([['sync-meta.json', bSha]]));
      const cSha = storeCommit({ treeSha: tSha, parents: [], message: body.message });
      refs.set(branch, cSha);
      return json({ commit: { sha: cSha, tree: { sha: tSha } } }, 201);
    }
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
  return { fetchImpl, trees, commits, refs };
}

test('WorkspaceStore manages Milanote-aligned Refer boards, nested sub-boards, columns, lines, and undo replacement', t => {
  const root = makeTempRoot(t, 'refer-store');
  const store = new NoteStore(root);
  const ws = new WorkspaceStore(store);

  const snap0 = ws.snapshot();
  assert.equal(snap0.referBoards.length, 1);
  const rootBoardId = snap0.referBoards[0].id;

  // Create Note, Link, Image, To-do, Swatch, Column, and nested Sub-board card
  const note = ws.createReferCard(rootBoardId, { type: 'note', x: 40, y: 50, title: 'Art Direction', body: 'Warm rim light' });
  const link = ws.createReferCard(rootBoardId, { type: 'link', x: 340, y: 50, url: 'https://www.dandad.org', host: 'dandad.org', title: 'D&AD' });
  const todo = ws.createReferCard(rootBoardId, {
    type: 'todo',
    x: 40,
    y: 260,
    title: 'Shot list',
    items: [{ text: 'Hero keyframe', done: true }, { text: 'Mood lighting', done: false }],
  });
  const swatch = ws.createReferCard(rootBoardId, { type: 'swatch', x: 340, y: 260, hex: '#a581ff' });
  assert.equal(swatch.hex, '#A581FF');

  const col = ws.createReferCard(rootBoardId, { type: 'column', x: 680, y: 50, title: 'Lighting Refs' });
  const subBoardCard = ws.createReferCard(rootBoardId, { type: 'board', x: 680, y: 320, title: 'Typography' });
  assert.ok(subBoardCard.targetBoardId);

  // Cycle protection on nested refer board reparenting
  assert.throws(() => ws.updateReferBoard(rootBoardId, { parentId: subBoardCard.targetBoardId }), /Cannot nest/);

  // Stack Note and Link into Column, then pull Link back out to canvas
  ws.moveReferCardToColumn(rootBoardId, { cardId: note.id, columnId: col.id });
  ws.moveReferCardToColumn(rootBoardId, { cardId: link.id, columnId: col.id });
  let snap1 = ws.snapshot();
  const rb1 = snap1.referBoards.find(b => b.id === rootBoardId);
  assert.deepEqual(rb1.cards[col.id].cardIds, [note.id, link.id]);
  assert.equal(rb1.cards[note.id].columnId, col.id);

  ws.moveReferCardToColumn(rootBoardId, { cardId: link.id, columnId: null, x: 420, y: 120 });
  snap1 = ws.snapshot();
  assert.deepEqual(snap1.referBoards.find(b => b.id === rootBoardId).cards[col.id].cardIds, [note.id]);
  assert.equal(snap1.referBoards.find(b => b.id === rootBoardId).cards[link.id].columnId, null);
  assert.equal(snap1.referBoards.find(b => b.id === rootBoardId).cards[link.id].x, 420);

  // Connector lines follow cards and auto-clean when a card is deleted
  const line = ws.createReferLine(rootBoardId, { fromId: link.id, toId: todo.id, label: 'inspires' });
  assert.equal(line.label, 'inspires');

  // Snapshot state for undo test, delete column (releases Note back to canvas) + Link (removes Line)
  const beforeDelete = JSON.parse(JSON.stringify({
    cards: ws.requireReferBoard(rootBoardId).cards,
    lines: ws.requireReferBoard(rootBoardId).lines,
  }));
  ws.deleteReferCards(rootBoardId, [col.id, link.id]);
  let rbAfter = ws.requireReferBoard(rootBoardId);
  assert.equal(rbAfter.cards[col.id], undefined);
  assert.equal(rbAfter.cards[link.id], undefined);
  assert.equal(rbAfter.cards[note.id].columnId, null); // Note preserved!
  assert.equal(Object.keys(rbAfter.lines).length, 0);

  // Undo restores column, link, and connector line cleanly
  ws.replaceReferBoardState(rootBoardId, beforeDelete);
  rbAfter = ws.requireReferBoard(rootBoardId);
  assert.ok(rbAfter.cards[col.id]);
  assert.ok(rbAfter.cards[link.id]);
  assert.ok(rbAfter.lines[line.id]);

  // Duplicate preserves data and offsets position
  const dupes = ws.duplicateReferCards(rootBoardId, [todo.id], { dx: 30, dy: 40 });
  assert.equal(dupes.length, 1);
  assert.equal(dupes[0].x, todo.x + 30);
  assert.equal(dupes[0].items.length, 2);
});

test('Refer boards and their local asset images sync two-way via GitHub Cloud and preserve on BrowserWorkspace', async t => {
  const rootA = makeTempRoot(t, 'sync-a');
  const rootB = makeTempRoot(t, 'sync-b');
  const storeA = new NoteStore(rootA);
  const wsA = new WorkspaceStore(storeA);
  const storeB = new NoteStore(rootB);
  const wsB = new WorkspaceStore(storeB);

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const savedImg = storeA.saveImage(tinyPng, { mime: 'image/png', name: 'ref.png' });
  const refBoard = wsA.createReferBoard({ name: 'Film Moodboard' });
  wsA.createReferCard(refBoard.id, { type: 'image', x: 100, y: 120, src: savedImg.src, caption: 'Key frame' });

  const mock = createMockGitHub();
  const clientA = new GitHubClient({ repo: 'owner/mulanotes-cloud', branch: 'main', token: 'tok', fetchImpl: mock.fetchImpl });
  const clientB = new GitHubClient({ repo: 'owner/mulanotes-cloud', branch: 'main', token: 'tok', fetchImpl: mock.fetchImpl });

  const engineA = new GitHubSyncEngine({
    adapter: new DesktopAdapter(storeA, () => {}, { workspace: wsA }),
    client: clientA,
    uuid: randomUUID,
  });
  const engineB = new GitHubSyncEngine({
    adapter: new DesktopAdapter(storeB, () => {}, { workspace: wsB }),
    client: clientB,
    uuid: randomUUID,
  });

  await engineA.sync();
  await engineB.sync();

  const snapB = wsB.snapshot();
  const pulled = snapB.referBoards.find(b => b.name === 'Film Moodboard');
  assert.ok(pulled, 'Refer board synced to Device B');
  const imgCard = Object.values(pulled.cards).find(c => c.type === 'image');
  assert.equal(imgCard.src, savedImg.src);
  assert.equal(imgCard.caption, 'Key frame');
  const downloadedPath = path.join(rootB, 'notes', savedImg.src);
  assert.ok(fs.existsSync(downloadedPath), 'Refer image asset downloaded to Device B');

  // BrowserWorkspace preserves referBoards during cloud JSON merge
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const bw = new BrowserWorkspace(storage, { list: () => [] });
  assert.equal(bw.importCloudJson(wsA.exportCloudJson()), true);
  const exported = JSON.parse(bw.exportCloudJson());
  assert.ok(exported.referBoards[refBoard.id]);
});

test('refer-preview blocks private IPs/URLs, parses OG tags, and embeds cover images safely', async () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('192.168.1.5'), true);
  assert.equal(isPrivateIp('93.184.216.34'), false);
  assert.equal(isSafePublicUrlString('http://localhost:4322'), null);
  assert.equal(isSafePublicUrlString('javascript:alert(1)'), null);
  assert.deepEqual(
    extractPublicUrls('https://dandad.org/work\nhttps://figma.com/community'),
    ['https://dandad.org/work', 'https://figma.com/community']
  );

  const meta = parseLinkMetadataFromHtml(
    `<meta property="og:title" content="Ref &amp; Mood" /><meta property="og:image" content="/og.png" /><meta name="description" content="Visual board" />`,
    'https://example.org/p/1'
  );
  assert.equal(meta.title, 'Ref & Mood');
  assert.equal(meta.imageUrl, 'https://example.org/og.png');

  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const mockFetch = async u => {
    if (String(u) === 'https://studio.example/ref') {
      return new Response(
        '<html><head><meta property="og:title" content="Studio Ref" /><meta property="og:image" content="/cover.png" /></head></html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (String(u) === 'https://studio.example/cover.png') {
      return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response('nope', { status: 404 });
  };
  let savedAsset = null;
  const preview = await fetchReferLinkPreview('https://studio.example/ref', {
    fetchImpl: mockFetch,
    validateUrl: async raw => new URL(raw),
    bypassCache: true,
    saveImage: (bytes, opts) => {
      savedAsset = { len: bytes.length, mime: opts.mime };
      return { src: 'assets/mock-cover.png' };
    },
  });
  assert.equal(preview.title, 'Studio Ref');
  assert.equal(preview.imageSrc, 'assets/mock-cover.png');
  assert.equal(savedAsset.len, pngBytes.length);
});

test('workspace.html exposes Milanote Refer sidebar section, icon dock, canvas, zoom HUD, and lightbox', () => {
  const html = fs.readFileSync(path.resolve('workspace.html'), 'utf8');
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  assert.ok(doc.getElementById('referNav'));
  assert.ok(doc.getElementById('newReferBtn'));
  assert.ok(doc.getElementById('referView'));
  assert.ok(doc.getElementById('referViewport'));
  assert.ok(doc.getElementById('referLightbox'));
  const tools = [...doc.querySelectorAll('#referDock [data-refer-tool]')].map(b => b.dataset.referTool);
  assert.deepEqual(tools, ['note', 'link', 'image', 'todo', 'column', 'board', 'swatch', 'line']);
});
