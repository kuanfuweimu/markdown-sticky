import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { GitHubClient, GitHubSyncEngine, normalizeRepo, normalizeBranch } from '../src/github-sync.js';
import { NoteStore } from '../store.cjs';
import { DesktopAdapter, DesktopCloud } from '../cloud-desktop.cjs';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha1 = data => createHash('sha1').update(data).digest('hex');

function createMockGitHub({ repo = 'owner/mulanotes-cloud', branch = 'main', isPrivate = true, token = 'synthetic-gh-token' } = {}) {
  const blobs = new Map(); // sha -> Buffer
  const trees = new Map(); // sha -> Map(path -> blobSha)
  const commits = new Map(); // sha -> { treeSha, parents, message }
  const refs = new Map(); // branch -> commitSha
  let stats = { requests: 0, treeReads: 0, blobReads: 0, commits: 0 };
  let forceNextRefConflict = false;

  const storeBlob = buf => {
    const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const id = sha1(Buffer.concat([Buffer.from(`blob ${buffer.length}\0`, 'utf8'), buffer]));
    blobs.set(id, buffer);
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
    stats.commits++;
    return id;
  };

  const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

  const fetchImpl = async (url, options = {}) => {
    stats.requests++;
    const auth = options.headers?.Authorization || options.headers?.authorization;
    if (auth !== 'Bearer ' + token) return json({ message: 'Bad credentials' }, 401);

    const parsed = new URL(url);
    const p = parsed.pathname;
    const method = (options.method || 'GET').toUpperCase();
    const prefix = `/repos/${repo}`;
    if (!p.startsWith(prefix)) return json({ message: 'Not Found' }, 404);
    const sub = p.slice(prefix.length);

    if (sub === '' && method === 'GET') {
      return json({
        full_name: repo,
        private: isPrivate,
        default_branch: branch,
        html_url: `https://github.com/${repo}`,
      });
    }

    if (sub === `/git/ref/heads/${branch}` && method === 'GET') {
      const head = refs.get(branch);
      if (!head) return json({ message: 'Git Repository is empty.' }, 409);
      return json({ ref: `refs/heads/${branch}`, object: { sha: head, type: 'commit' } });
    }

    if (sub === `/git/refs/heads/${branch}` && method === 'PATCH') {
      const body = JSON.parse(options.body);
      const currentHead = refs.get(branch);
      const target = commits.get(body.sha);
      if (!target) return json({ message: 'Commit not found' }, 422);
      if (forceNextRefConflict) {
        forceNextRefConflict = false;
        return json({ message: 'Update is not a fast forward' }, 422);
      }
      if (!body.force && currentHead && !target.parents.includes(currentHead)) {
        return json({ message: 'Update is not a fast forward' }, 422);
      }
      refs.set(branch, body.sha);
      return json({ ref: `refs/heads/${branch}`, object: { sha: body.sha, type: 'commit' } });
    }

    if (sub === '/contents/sync-meta.json' && method === 'PUT') {
      const body = JSON.parse(options.body);
      const buf = Buffer.from(body.content, 'base64');
      const bSha = storeBlob(buf);
      const tSha = storeTree(new Map([['sync-meta.json', bSha]]));
      const cSha = storeCommit({ treeSha: tSha, parents: [], message: body.message });
      refs.set(body.branch || branch, cSha);
      return json({ commit: { sha: cSha, tree: { sha: tSha } } }, 201);
    }

    let m;
    if ((m = sub.match(/^\/git\/commits\/([a-f0-9]+)$/)) && method === 'GET') {
      const c = commits.get(m[1]);
      if (!c) return json({ message: 'Not Found' }, 404);
      return json({ sha: m[1], tree: { sha: c.treeSha }, parents: c.parents.map(sha => ({ sha })) });
    }

    if ((m = sub.match(/^\/git\/trees\/([a-f0-9]+)$/)) && method === 'GET') {
      stats.treeReads++;
      const t = trees.get(m[1]);
      if (!t) return json({ message: 'Not Found' }, 404);
      return json({
        sha: m[1],
        tree: [...t.entries()].map(([filePath, sha]) => ({
          path: filePath,
          mode: '100644',
          type: 'blob',
          sha,
          size: blobs.get(sha)?.length || 0,
        })),
      });
    }

    if ((m = sub.match(/^\/git\/blobs\/([a-f0-9]+)$/)) && method === 'GET') {
      stats.blobReads++;
      const buf = blobs.get(m[1]);
      if (!buf) return json({ message: 'Not Found' }, 404);
      return json({ sha: m[1], encoding: 'base64', content: buf.toString('base64') });
    }

    if (sub === '/git/blobs' && method === 'POST') {
      if (refs.size === 0) return json({ message: 'Git Repository is empty.' }, 409);
      const body = JSON.parse(options.body);
      const buf = body.encoding === 'base64'
        ? Buffer.from(body.content, 'base64')
        : Buffer.from(String(body.content || ''), 'utf8');
      return json({ sha: storeBlob(buf) }, 201);
    }

    if (sub === '/git/trees' && method === 'POST') {
      if (refs.size === 0) return json({ message: 'Git Repository is empty.' }, 409);
      const body = JSON.parse(options.body);
      const map = body.base_tree && trees.has(body.base_tree)
        ? new Map(trees.get(body.base_tree))
        : new Map();
      for (const entry of body.tree || []) {
        if (entry.sha === null) map.delete(entry.path);
        else if (typeof entry.content === 'string') map.set(entry.path, storeBlob(Buffer.from(entry.content, 'utf8')));
        else map.set(entry.path, entry.sha);
      }
      return json({ sha: storeTree(map) }, 201);
    }

    if (sub === '/git/commits' && method === 'POST') {
      if (refs.size === 0) return json({ message: 'Git Repository is empty.' }, 409);
      const body = JSON.parse(options.body);
      const sha = storeCommit({ treeSha: body.tree, parents: body.parents || [], message: body.message });
      return json({ sha, tree: { sha: body.tree } }, 201);
    }

    return json({ message: `Unhandled ${method} ${sub}` }, 404);
  };

  const editFileOnGitHubWeb = (filePath, text) => {
    const head = refs.get(branch);
    const parentCommit = commits.get(head);
    const nextMap = new Map(trees.get(parentCommit.treeSha));
    const bSha = storeBlob(Buffer.from(text, 'utf8'));
    nextMap.set(filePath, bSha);
    const tSha = storeTree(nextMap);
    const cSha = storeCommit({ treeSha: tSha, parents: [head], message: `web edit ${filePath}` });
    refs.set(branch, cSha);
    return cSha;
  };

  const currentFiles = () => {
    const head = refs.get(branch);
    if (!head) return new Map();
    const tree = trees.get(commits.get(head).treeSha);
    const out = new Map();
    for (const [k, sha] of tree.entries()) out.set(k, blobs.get(sha));
    return out;
  };

  return {
    fetchImpl,
    stats,
    currentFiles,
    editFileOnGitHubWeb,
    triggerNextConflict: () => { forceNextRefConflict = true; },
  };
}

function makeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: buf => {
      const text = buf.toString('utf8');
      assert.ok(text.startsWith('ENC:'));
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };
}

function makeDesktop(t, gh, { repo = 'owner/mulanotes-cloud', token = 'synthetic-gh-token' } = {}) {
  fs.mkdirSync('work/test-github-sync', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('work/test-github-sync/dev-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new NoteStore(root);
  const adapter = new DesktopAdapter(store, () => {});
  const client = new GitHubClient({ repo, branch: 'main', token, fetchImpl: gh.fetchImpl });
  const engine = new GitHubSyncEngine({ adapter, client, uuid: randomUUID });
  return { root, store, adapter, client, engine };
}

test('normalizeRepo and normalizeBranch accept clean formats and reject invalid input', () => {
  assert.equal(normalizeRepo('kuanfuweimu/mulanotes-cloud'), 'kuanfuweimu/mulanotes-cloud');
  assert.equal(normalizeRepo('https://github.com/kuanfuweimu/mulanotes-cloud.git'), 'kuanfuweimu/mulanotes-cloud');
  assert.equal(normalizeBranch('main'), 'main');
  assert.equal(normalizeBranch('sync/notes'), 'sync/notes');
  assert.throws(() => normalizeRepo('not-a-repo'));
  assert.throws(() => normalizeRepo('../evil/repo'));
  assert.throws(() => normalizeBranch('../bad'));
});

test('GitHubClient refuses public repositories to protect private notes', async () => {
  const gh = createMockGitHub({ isPrivate: false });
  const client = new GitHubClient({ repo: 'owner/mulanotes-cloud', token: 'synthetic-gh-token', fetchImpl: gh.fetchImpl });
  await assert.rejects(() => client.verifyRepo(), /private GitHub repository/i);
});

test('GitHubSyncEngine bootstraps empty repo, syncs notes and images across devices, and skips idle reads', async t => {
  const gh = createMockGitHub();
  const a = makeDesktop(t, gh);
  const b = makeDesktop(t, gh);

  const img = a.store.saveImage(PNG_BYTES, { mime: 'image/png', name: 'shot.png' });
  const note = a.store.create('rich', `# Roadmap\n\n- [ ] Task one\n\n![](${img.src})`);

  await a.engine.sync();

  // Verify real readable Markdown and image files were committed to GitHub
  const files = gh.currentFiles();
  assert.equal(files.get(`notes/${note.id}.md`).toString('utf8'), note.content);
  assert.deepEqual(new Uint8Array(files.get(`notes/${img.src}`)), PNG_BYTES);
  assert.ok(files.has('sync-meta.json'));

  // Device B pulls both Markdown and binary image
  await b.engine.sync();
  assert.equal(b.store.read(note.id).content, note.content);
  assert.deepEqual(b.adapter.asset(img.src), PNG_BYTES);

  // Idle fast-path: no extra tree/blob reads when remote commit SHA is unchanged
  const treeReadsBefore = gh.stats.treeReads;
  const blobReadsBefore = gh.stats.blobReads;
  await b.engine.sync();
  assert.equal(gh.stats.treeReads, treeReadsBefore);
  assert.equal(gh.stats.blobReads, blobReadsBefore);

  // Device B edits note -> Device A receives the update without creating .bak files
  const bNote = b.store.read(note.id);
  b.store.save(note.id, bNote.content.replace('[ ]', '[x]'), bNote.revision);
  await b.engine.sync();
  await a.engine.sync();
  assert.match(a.store.read(note.id).content, /- \[x\] Task one/);
  assert.equal(fs.existsSync(a.store.file(note.id) + '.bak'), false);
});

test('concurrent offline edits and 422 ref conflicts preserve both versions cleanly', async t => {
  const gh = createMockGitHub();
  const a = makeDesktop(t, gh);
  const b = makeDesktop(t, gh);

  const note = a.store.create('rich', '# Shared');
  await a.engine.sync();
  await b.engine.sync();

  a.store.save(note.id, '# Edited on PC A', a.store.read(note.id).revision);
  b.store.save(note.id, '# Edited on PC B', b.store.read(note.id).revision);

  gh.triggerNextConflict();
  await a.engine.sync();
  await b.engine.sync();
  await a.engine.sync();

  const aContents = a.store.list().map(n => a.store.read(n.id).content).sort();
  const bContents = b.store.list().map(n => b.store.read(n.id).content).sort();
  assert.deepEqual(aContents, ['# Edited on PC A', '# Edited on PC B']);
  assert.deepEqual(bContents, ['# Edited on PC A', '# Edited on PC B']);
});

test('direct edits on GitHub web UI pull automatically and deletions tombstone safely', async t => {
  const gh = createMockGitHub();
  const a = makeDesktop(t, gh);
  const b = makeDesktop(t, gh);

  const note = a.store.create('rich', '# Initial');
  await a.engine.sync();
  await b.engine.sync();

  // Direct edit on GitHub web without touching sync-meta.json
  gh.editFileOnGitHubWeb(`notes/${note.id}.md`, '# Edited directly on GitHub');
  await a.engine.sync();
  assert.equal(a.store.read(note.id).content, '# Edited directly on GitHub');

  // Delete on A -> removes notes/<id>.md on HEAD and hides on B
  a.store.delete(note.id);
  await a.engine.sync();
  assert.equal(gh.currentFiles().has(`notes/${note.id}.md`), false);
  await b.engine.sync();
  assert.equal(b.store.list().length, 0);
});

test('DesktopCloud encrypts GitHub token, auto-syncs on edits with zero manual buttons, and disconnects cleanly', async t => {
  fs.mkdirSync('work/test-github-sync', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('work/test-github-sync/desktop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const gh = createMockGitHub();
  const store = new NoteStore(root);
  const note = store.create('rich', '# Auto Cloud Note');
  const statuses = [];
  const cloud = new DesktopCloud({
    store,
    safeStorage: makeSafeStorage(),
    fetchImpl: gh.fetchImpl,
    onChange: () => {},
    onStatus: s => statuses.push(s),
  });
  t.after(() => cloud.stop());

  assert.equal(cloud.status().configured, false);
  const configured = await cloud.configure({ repo: 'owner/mulanotes-cloud', branch: 'main', token: 'synthetic-gh-token' });
  assert.equal(configured.configured, true);
  assert.equal(configured.enabled, true);
  assert.equal(configured.provider, 'github');

  // Token must never be stored in plaintext
  const rawConfig = fs.readFileSync(path.join(root, 'runtime', 'cloud-config.json'), 'utf8');
  assert.ok(!rawConfig.includes('synthetic-gh-token'));
  assert.equal(gh.currentFiles().get(`notes/${note.id}.md`).toString('utf8'), '# Auto Cloud Note');

  // Edit note -> scheduleSync auto-pushes without any manual click
  const cur = store.read(note.id);
  store.save(note.id, '# Auto Cloud Note v2', cur.revision);
  cloud.scheduleSync(30);
  await delay(140);
  assert.equal(gh.currentFiles().get(`notes/${note.id}.md`).toString('utf8'), '# Auto Cloud Note v2');

  // Disconnect keeps local notes intact
  const afterDisconnect = await cloud.disconnect();
  assert.equal(afterDisconnect.configured, false);
  assert.equal(store.read(note.id).content, '# Auto Cloud Note v2');
});

test('Renderer removes manual backup controls and connects GitHub auto-sync in Cloud dialog', async t => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));

  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost',
    virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function() { this.open = false; };

  let cloudState = { configured: false, enabled: false, provider: null, repo: '', branch: 'main', state: 'disabled', message: 'Not configured', url: '' };
  let configuredPayload = null;
  w.notes = {
    load: async () => ({ id: '11111111-1111-1111-1111-111111111111', mode: 'rich', tone: 100, content: '# Hello', pinned: false, revision: 'r1' }),
    save: () => ({ ok: true, id: '11111111-1111-1111-1111-111111111111', revision: 'r2' }),
    cloudStatus: async () => cloudState,
    cloudConfigure: async payload => {
      configuredPayload = payload;
      cloudState = {
        configured: true,
        enabled: true,
        provider: 'github',
        repo: payload.repo,
        branch: payload.branch,
        state: 'synced',
        message: 'Auto-synced',
        url: `https://github.com/${payload.repo}`,
        at: Date.now(),
      };
      return cloudState;
    },
    cloudDisconnect: async () => {
      cloudState = { configured: false, enabled: false, provider: null, repo: '', branch: 'main', state: 'disabled', message: 'Not configured', url: '' };
      return cloudState;
    },
    cloudOpen: async () => {},
  };
  t.after(() => { w.close(); assert.deepEqual(errors, []); });

  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await delay(60);

  // Manual backup buttons must be completely gone
  assert.equal(d.getElementById('import'), null);
  assert.equal(d.getElementById('export'), null);
  assert.equal(d.getElementById('cloudToggle'), null);
  assert.equal(d.getElementById('cloudNow'), null);
  assert.equal(d.getElementById('shareUpdate'), null);

  // Open Cloud sync dialog -> shows GitHub setup form when unconfigured
  d.getElementById('cloudSettings').click();
  await delay(30);
  assert.equal(d.getElementById('cloudDialog').open, true);
  assert.equal(d.getElementById('cloudSetup').hidden, false);

  d.getElementById('cloudRepo').value = 'owner/mulanotes-cloud';
  d.getElementById('cloudBranch').value = 'main';
  d.getElementById('cloudToken').value = 'synthetic-token';
  d.getElementById('cloudConfigSave').click();
  await delay(40);

  assert.deepEqual({ ...configuredPayload }, { repo: 'owner/mulanotes-cloud', branch: 'main', token: 'synthetic-token' });
  assert.equal(d.getElementById('cloudSetup').hidden, true);
  assert.equal(d.getElementById('cloudConnectedActions').hidden, false);
  assert.equal(d.getElementById('cloudLabel').textContent, 'Auto-synced');
  assert.match(d.getElementById('cloudDetail').textContent, /owner\/mulanotes-cloud/);
  assert.equal(d.getElementById('cloudToken').value, '');
});

test('timestamp drift, metadata-only edits, and identical conflict siblings never spawn duplicate conflict copies', async t => {
  const gh = createMockGitHub();
  const a = makeDesktop(t, gh);
  const b = makeDesktop(t, gh);

  const note = a.store.create('rich', '1. 订餐厅\n2. demo 找花店');
  await a.engine.sync();
  await b.engine.sync();

  // Case 1: Timestamp drift + metadata-only divergence (tone on A, archived on B) with identical content
  a.store.meta[note.id].updated = Date.now() + 60_000;
  a.store.meta[note.id].tone = 60;
  a.store.commit();
  await a.engine.sync();

  b.store.meta[note.id].updated = Date.now() + 120_000;
  b.store.meta[note.id].archived = true;
  b.store.commit();
  const res = await b.engine.sync();
  assert.equal(res.conflicts, 0);
  assert.equal(b.store.list().length, 1);

  // Case 2: If a conflict copy with identical content already exists, do not mint a second identical copy
  b.store.meta[note.id].archived = false;
  b.store.commit();
  await b.engine.sync();
  await a.engine.sync();

  const existingCopy = a.store.create('rich', 'Local unique draft');
  a.store.meta[existingCopy.id].conflictOf = note.id;
  a.store.commit();
  await a.engine.sync();
  await b.engine.sync();

  // Now A edits original remotely while B edits original to the exact same text as existingCopy
  a.store.save(note.id, 'Remote version from A');
  await a.engine.sync();
  b.store.save(note.id, 'Local unique draft');
  const res2 = await b.engine.sync();
  assert.equal(res2.conflicts, 0);
  const copies = b.store.list().filter(n => b.store.meta[n.id]?.conflictOf === note.id);
  assert.equal(copies.length, 1);

  // Case 3: CRLF / trailing whitespace differences never trigger conflicts, and identical conflict copies prune automatically
  a.store.save(note.id, 'Remote version from A\r\n');
  await a.engine.sync();
  const res3 = await b.engine.sync();
  assert.equal(res3.conflicts, 0);

  const dupCopy = b.store.create('rich', 'Remote version from A\n');
  b.store.meta[dupCopy.id].conflictOf = note.id;
  b.store.commit();
  const pruned = b.store.pruneIdenticalConflicts();
  assert.equal(pruned, 1);
  assert.equal(b.store.list().some(n => n.id === dupCopy.id), false);
});
