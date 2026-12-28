import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createWorker } from '../cloud/worker.js';
import { createMemoryShareStore } from '../share-service/lib/store.js';
import { createShareHandler } from '../share-service/lib/handler.js';
import { NoteStore } from '../store.cjs';
import { DesktopShare } from '../share-desktop.cjs';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function workerServer(t) {
  const sqlite = new DatabaseSync(':memory:');
  for (const migration of ['0000_notes.sql', '0001_devices.sql', '0002_shares.sql']) {
    sqlite.exec(fs.readFileSync('drizzle/' + migration, 'utf8'));
  }
  t.after(() => sqlite.close());
  const env = {
    STICKY_DEVICE_KEY: 'synthetic-worker-key',
    DB: {
      prepare(sql) {
        let values = [];
        const statement = sqlite.prepare(sql);
        return {
          bind(...v) { values = v; return this; },
          async all() { return { results: statement.all(...values) }; },
          async first() { return statement.get(...values) || null; },
          async run() { return { meta: { changes: statement.run(...values).changes } }; },
        };
      },
    },
    BUCKET: new class {
      objects = new Map();
      async head(k) { return this.objects.has(k) ? {} : null; }
      async put(k, b) { if (!this.objects.has(k)) this.objects.set(k, b); }
      async get(k) { return this.objects.has(k) ? { body: this.objects.get(k) } : null; }
    }(),
  };
  const assets = {
    '/share.html': { type: 'text/html; charset=utf-8', body: Buffer.from('<!doctype html><title>Share</title>').toString('base64') },
  };
  const worker = createWorker(assets);
  return { env, sqlite, fetchImpl: (url, options = {}) => worker.fetch(new Request(url, options), env) };
}

test('Vercel share handler enforces auth, manual snapshot updates, image allowlist and immediate revocation', async () => {
  const store = createMemoryShareStore();
  const handler = createShareHandler({
    store,
    adminKey: 'synthetic-admin-secret',
    publicBaseUrl: 'https://notes.kuanfuweimu.com',
  });
  const noteId = randomUUID();
  const allowedFile = randomUUID() + '.png';
  const privateFile = randomUUID() + '.png';

  // Unauthorized & foreign origin writes rejected
  const unauth = await handler.manageNoteShare(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '# Secret' }),
  }), noteId);
  assert.equal(unauth.status, 401);

  const foreign = await handler.manageNoteShare(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Mula-Share-Key': 'synthetic-admin-secret', Origin: 'https://evil.test' },
    body: JSON.stringify({ content: '# Secret' }),
  }), noteId);
  assert.equal(foreign.status, 403);

  // Reject non-image bytes on asset upload
  const badAsset = await handler.uploadShareAsset(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}/assets/${allowedFile}`, {
    method: 'PUT',
    headers: { 'X-Mula-Share-Key': 'synthetic-admin-secret' },
    body: new TextEncoder().encode('<svg>not-an-image</svg>'),
  }), noteId, allowedFile);
  assert.equal(badAsset.status, 400);

  // Upload two valid PNGs; only one is referenced in the shared note
  for (const file of [allowedFile, privateFile]) {
    const up = await handler.uploadShareAsset(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}/assets/${file}`, {
      method: 'PUT',
      headers: { 'X-Mula-Share-Key': 'synthetic-admin-secret' },
      body: PNG_BYTES,
    }), noteId, file);
    assert.equal(up.status, 200);
  }

  // First publish creates token and URL on custom domain
  const firstRes = await handler.manageNoteShare(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Mula-Share-Key': 'synthetic-admin-secret' },
    body: JSON.stringify({ content: `# Snapshot v1\n\n![](assets/${allowedFile})`, tone: 18, updated: 1000 }),
  }), noteId);
  assert.equal(firstRes.status, 200);
  const first = (await firstRes.json()).share;
  assert.match(first.url, /^https:\/\/notes\.kuanfuweimu\.com\/s\/[A-Za-z0-9_-]{16,64}$/);

  const stale = await handler.manageNoteShare(new Request(first.url.replace('/s/' + first.token, '/api/shares/' + noteId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Mula-Share-Key': 'synthetic-admin-secret' },
    body: JSON.stringify({ content: 'stale', expectedVersion: first.publishedAt - 1 }),
  }), noteId);
  assert.equal(stale.status, 409);

  // Public GET works with ZERO auth and sets noindex + no-referrer
  const pub1 = await handler.getPublicShare(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}`), first.token);
  assert.equal(pub1.status, 200);
  assert.equal(pub1.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(pub1.headers.get('Referrer-Policy'), 'no-referrer');
  const pubData1 = await pub1.json();
  assert.equal(pubData1.title, 'Snapshot v1');
  assert.equal(pubData1.tone, 18);

  // Asset allowlist: referenced image returns 200 image/png; unreferenced private image returns 404
  const okAsset = await handler.getPublicAsset(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}/assets/${allowedFile}`), first.token, allowedFile);
  assert.equal(okAsset.status, 200);
  assert.equal(okAsset.headers.get('Content-Type'), 'image/png');
  assert.equal(okAsset.headers.get('X-Content-Type-Options'), 'nosniff');

  const blockedAsset = await handler.getPublicAsset(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}/assets/${privateFile}`), first.token, privateFile);
  assert.equal(blockedAsset.status, 404);

  // Manual snapshot update preserves the exact same token and updates content
  const secondRes = await handler.manageNoteShare(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Mula-Share-Key': 'synthetic-admin-secret' },
    body: JSON.stringify({ content: '# Snapshot v2\n\nUpdated text', tone: 82, updated: 2000 }),
  }), noteId);
  assert.equal(secondRes.status, 200);
  const second = (await secondRes.json()).share;
  assert.equal(second.token, first.token);
  assert.equal(second.url, first.url);

  const pub2 = await (await handler.getPublicShare(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}`), first.token)).json();
  assert.equal(pub2.title, 'Snapshot v2');
  assert.equal(pub2.tone, 82);
  // Previously referenced image is no longer in v2's allowlist -> 404!
  const removedAsset = await handler.getPublicAsset(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}/assets/${allowedFile}`), first.token, allowedFile);
  assert.equal(removedAsset.status, 404);

  // Revoke immediately cuts off access
  const delRes = await handler.manageNoteShare(new Request(`https://notes.kuanfuweimu.com/api/shares/${noteId}`, {
    method: 'DELETE',
    headers: { 'X-Mula-Share-Key': 'synthetic-admin-secret' },
  }), noteId);
  assert.equal(delRes.status, 200);
  const afterRevoke = await handler.getPublicShare(new Request(`https://notes.kuanfuweimu.com/api/share/${first.token}`), first.token);
  assert.equal(afterRevoke.status, 404);
});

test('Cloudflare Worker serves public /s/:token and /api/share/:token without login and enforces allowlist', async t => {
  const { fetchImpl } = workerServer(t);
  const noteId = randomUUID();
  const imgFile = randomUUID() + '.png';
  const admin = { 'X-Sticky-Device-Key': 'synthetic-worker-key' };

  assert.equal((await fetchImpl(`https://sync.test/api/shares/${noteId}/assets/${imgFile}`, {
    method: 'PUT',
    headers: admin,
    body: PNG_BYTES,
  })).status, 200);

  const pub = await fetchImpl(`https://sync.test/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { ...admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: `# Worker Note\n\n![](assets/${imgFile})`, tone: 6, updated: 1234 }),
  });
  assert.equal(pub.status, 200);
  const { share } = await pub.json();

  // No-login HTML route
  const htmlRes = await fetchImpl(`https://sync.test/s/${share.token}`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(htmlRes.headers.get('Referrer-Policy'), 'no-referrer');

  // No-login snapshot JSON and allowlisted asset
  const jsonRes = await fetchImpl(`https://sync.test/api/share/${share.token}`);
  assert.equal(jsonRes.status, 200);
  assert.equal((await jsonRes.json()).title, 'Worker Note');
  assert.equal((await fetchImpl(`https://sync.test/api/share/${share.token}/assets/${imgFile}`)).status, 200);

  // Manual update keeps token
  const upd = await (await fetchImpl(`https://sync.test/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { ...admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '# Worker Note v2', tone: 100, updated: 5678 }),
  })).json();
  assert.equal(upd.share.token, share.token);
  assert.equal((await (await fetchImpl(`https://sync.test/api/share/${share.token}`)).json()).title, 'Worker Note v2');

  // Revoke
  assert.equal((await fetchImpl(`https://sync.test/api/shares/${noteId}`, { method: 'DELETE', headers: admin })).status, 200);
  assert.equal((await fetchImpl(`https://sync.test/api/share/${share.token}`)).status, 404);
});

test('DesktopShare encrypts credentials, publishes manual snapshots with images, tracks local edits and revokes', async t => {
  fs.mkdirSync('work/test-share', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('work/test-share/case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new NoteStore(root);
  const savedImg = store.saveImage(PNG_BYTES, { mime: 'image/png', name: 'shot.png' });
  const note = store.create('rich', `# Project Plan\n\n- Alpha\n  - Beta\n\n![](${savedImg.src})`);

  const mem = createMemoryShareStore();
  const handler = createShareHandler({
    store: mem,
    adminKey: 'desktop-test-key',
    publicBaseUrl: 'https://notes.kuanfuweimu.com',
  });
  const fetchImpl = (url, options = {}) => {
    const req = new Request(url, options);
    const p = new URL(url).pathname;
    let m;
    if ((m = p.match(/^\/api\/shares\/([^/]+)\/assets\/([^/]+)$/))) return handler.uploadShareAsset(req, m[1], m[2]);
    if ((m = p.match(/^\/api\/shares\/([^/]+)$/))) return handler.manageNoteShare(req, m[1]);
    if ((m = p.match(/^\/api\/share\/([^/]+)\/assets\/([^/]+)$/))) return handler.getPublicAsset(req, m[1], m[2]);
    if ((m = p.match(/^\/api\/share\/([^/]+)$/))) return handler.getPublicShare(req, m[1]);
    return new Response('Not found', { status: 404 });
  };

  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: buf => {
      const text = buf.toString('utf8');
      assert.ok(text.startsWith('ENC:'));
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };

  const desktopShare = new DesktopShare({ store, safeStorage: mockSafeStorage, fetchImpl });
  assert.equal(desktopShare.status().configured, false);
  desktopShare.configure({ url: 'https://notes.kuanfuweimu.com/', adminKey: 'desktop-test-key' });
  assert.equal(desktopShare.status().configured, true);
  // Raw key never stored in plaintext on disk
  const rawConfig = fs.readFileSync(path.join(root, 'runtime', 'share-config.json'), 'utf8');
  assert.ok(!rawConfig.includes('desktop-test-key'));

  // Publish v1
  const pub1 = await desktopShare.publish(note.id);
  assert.ok(pub1.share.token);
  assert.equal(pub1.dirty, false);

  // Local edit triggers automatic debounced share update keeping the same link
  const current = store.read(note.id);
  store.save(note.id, '# Project Plan Updated\n\n- Alpha\n  - Beta\n  - Gamma', current.revision);
  assert.equal(desktopShare.scheduleAutoUpdate(note.id, 30), true);
  await delay(120);
  const remoteNowV2 = await (await fetchImpl(`https://notes.kuanfuweimu.com/api/share/${pub1.share.token}`)).json();
  assert.equal(remoteNowV2.title, 'Project Plan Updated');

  // If edited while offline, reopening get() also auto-syncs the latest content without manual action
  const v2 = store.read(note.id);
  store.save(note.id, '# Project Plan V3\n\n- Synced on check', v2.revision);
  const syncedOnGet = await desktopShare.get(note.id);
  assert.equal(syncedOnGet.share.token, pub1.share.token);
  assert.equal(syncedOnGet.dirty, false);
  const remoteNowV3 = await (await fetchImpl(`https://notes.kuanfuweimu.com/api/share/${pub1.share.token}`)).json();
  assert.equal(remoteNowV3.title, 'Project Plan V3');

  // Revoke
  const rev = await desktopShare.revoke(note.id);
  desktopShare.stop();
  assert.equal(rev.share, null);
  assert.equal((await fetchImpl(`https://notes.kuanfuweimu.com/api/share/${pub1.share.token}`)).status, 404);
});

test('Public share page renders read-only Outline and Mind Map with identical hierarchical numbering and switching', async t => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    if (!e.message.includes('HTMLCanvasElement')) errors.push(e.message);
  });

  const token = 'SyntheticToken_1234567890';
  const imgName = randomUUID() + '.png';
  const html = fs.readFileSync('share-service/public/share.html', 'utf8');
  const dom = new JSDOM(html, {
    url: `https://notes.kuanfuweimu.com/s/${token}`,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
    virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function() { this.open = false; };
  w.fetch = async url => {
    if (String(url).includes(`/api/share/${token}`)) {
      return new Response(JSON.stringify({
        token,
        title: 'Design Spec',
        content: `# Design Spec\n\n- Phase One\n  - Detail A\n  - [x] Done task\n- Phase Two\n\n![](assets/${imgName})`,
        tone: 0,
        updated: 1797300000000,
        publishedAt: 1797300000000,
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };
  t.after(() => { w.close(); assert.deepEqual(errors, []); });

  w.eval(fs.readFileSync('share-service/public/dist/share.js', 'utf8'));
  for (let i = 0; i < 40 && !d.querySelector('.tiptap'); i++) await delay(20);

  // Outline view loaded, read-only, with iron-rule hierarchical numbering
  assert.equal(d.getElementById('shareTitle').textContent, 'Design Spec');
  assert.ok(d.querySelector('.tiptap[contenteditable=false]'));
  const outlineNums = [...d.querySelectorAll('.prose li[data-num]')].map(li => li.getAttribute('data-num'));
  assert.deepEqual(outlineNums, ['1.', '1.1', '1.2', '2.']);

  // Image resolves to the public share asset endpoint
  const img = d.querySelector('img.note-image');
  assert.ok(img);
  assert.equal(img.getAttribute('src'), `/api/share/${token}/assets/${imgName}`);

  // Switch to Mind Map right inside the share page
  d.getElementById('shareViewMindmap').click();
  await delay(50);
  assert.equal(d.getElementById('mindmap').hidden, false);
  assert.equal(d.getElementById('rich').hidden, true);
  assert.ok(d.getElementById('mindmap').classList.contains('readonly'));

  // Mind Map shows the exact same hierarchical numbering from outlineKey
  const mapNums = [...d.querySelectorAll('#mindmap .mm-num')].map(el => el.textContent);
  assert.deepEqual(mapNums, ['1', '1.1', '1.2', '2']);

  // Attempting to double-click a node in Mind Map does not open an editor input
  const firstBranch = d.querySelector('#mindmap .mm-node:not(.root)');
  firstBranch.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  await delay(20);
  assert.equal(d.querySelector('#mindmap .mm-input'), null);

  // Switch back to Outline
  d.getElementById('shareViewOutline').click();
  await delay(30);
  assert.equal(d.getElementById('rich').hidden, false);
  assert.equal(d.getElementById('mindmap').hidden, true);

  // Theme toggle works
  assert.equal(d.body.style.colorScheme, 'light');
  d.getElementById('shareTheme').click();
  assert.equal(d.body.style.colorScheme, 'dark');
});

test('Renderer share dialog creates link, warns on local edits, updates snapshot and revokes', async t => {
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
  let copied = '';
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async txt => { copied = txt; } } });

  let share = null;
  let publishCount = 0;
  w.notes = {
    load: async () => ({ id: '11111111-1111-1111-1111-111111111111', mode: 'rich', tone: 0, content: '# Share me', pinned: false, revision: 'r1' }),
    save: () => ({ ok: true, id: '11111111-1111-1111-1111-111111111111', revision: 'r2' }),
    shareStatus: async () => ({ configured: true, url: 'https://notes.kuanfuweimu.com' }),
    shareGet: async () => ({ configured: true, url: 'https://notes.kuanfuweimu.com', share, dirty: !!share }),
    sharePublish: async () => {
      publishCount++;
      share = { token: 'SameToken_1234567890', url: 'https://notes.kuanfuweimu.com/s/SameToken_1234567890', publishedAt: Date.now() };
      return { configured: true, url: 'https://notes.kuanfuweimu.com', share, dirty: false };
    },
    shareRevoke: async () => {
      share = null;
      return { configured: true, url: 'https://notes.kuanfuweimu.com', share: null, dirty: false };
    },
  };
  t.after(() => { w.close(); assert.deepEqual(errors, []); });

  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await delay(60);

  assert.equal(d.getElementById('shareBtn').hidden, false);
  assert.equal(d.getElementById('shareUpdate'), null);
  assert.equal(d.getElementById('shareDirtyHint'), null);
  d.getElementById('shareBtn').click();
  await delay(40);
  assert.equal(d.getElementById('shareDialog').open, true);
  assert.equal(d.getElementById('shareUnpublished').hidden, false);

  // Create link
  d.getElementById('sharePublish').click();
  await delay(40);
  assert.equal(publishCount, 1);
  assert.equal(d.getElementById('sharePublished').hidden, false);
  assert.equal(d.getElementById('shareUrlInput').value, 'https://notes.kuanfuweimu.com/s/SameToken_1234567890');
  assert.equal(copied, 'https://notes.kuanfuweimu.com/s/SameToken_1234567890');
  assert.match(d.getElementById('shareSnapshotMeta').textContent, /Auto-synced/);

  // Stop sharing
  d.getElementById('shareRevoke').click();
  await delay(40);
  assert.equal(d.getElementById('shareUnpublished').hidden, false);
  assert.equal(d.getElementById('sharePublished').hidden, true);
});

test('Google ID token verification, signed session cookie and authenticated Web editing PUT /api/share/:token', async () => {
  const { signSession, verifySession, verifyGoogleIdToken, buildSessionCookie } = await import('../share-service/lib/auth.js');
  const secret = 'test-session-secret-0123456789';

  // 1. Verify Google ID token with allowlist check
  const fakeFetch = async () => new Response(JSON.stringify({
    aud: 'google-client-123.apps.googleusercontent.com',
    email: 'designer@example.com',
    email_verified: 'true',
    name: 'Kuanfu Designer',
    picture: 'https://lh3.googleusercontent.com/a/demo',
    exp: String(Math.floor(Date.now() / 1000) + 3600),
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const user = await verifyGoogleIdToken('x'.repeat(64), {
    clientId: 'google-client-123.apps.googleusercontent.com',
    allowedEmails: ['designer@example.com'],
    fetchImpl: fakeFetch,
  });
  assert.equal(user.email, 'designer@example.com');
  assert.equal(user.method, 'google');

  await assert.rejects(() => verifyGoogleIdToken('x'.repeat(64), {
    clientId: 'google-client-123.apps.googleusercontent.com',
    allowedEmails: ['other@example.com'],
    fetchImpl: fakeFetch,
  }), /not authorized/);

  // Fail closed if allowlist is empty
  await assert.rejects(() => verifyGoogleIdToken('x'.repeat(64), {
    clientId: 'google-client-123.apps.googleusercontent.com',
    allowedEmails: [],
    fetchImpl: fakeFetch,
  }), /allowlist is not configured/);

  // 2. Session cookie signs & verifies cleanly, rejects tampering
  const token = await signSession(user, secret);
  const verified = await verifySession(token, secret);
  assert.equal(verified?.email, 'designer@example.com');
  assert.equal(await verifySession(token + 'x', secret), null);

  // 3. PUT /api/share/:token blocks anonymous callers (401) and persists edits for signed-in Google user
  const mem = createMemoryShareStore();
  const handler = createShareHandler({
    store: mem,
    adminKey: 'admin-key-xyz',
    sessionSecret: secret,
    publicBaseUrl: 'https://mulanotes-share.vercel.app',
  });
  const noteId = randomUUID();
  const pubRes = await handler.manageNoteShare(new Request(`https://mulanotes-share.vercel.app/api/shares/${noteId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Mula-Share-Key': 'admin-key-xyz' },
    body: JSON.stringify({ content: '# Initial Note\n\n- Line 1', tone: 100, updated: 1000 }),
  }), noteId);
  const { share } = await pubRes.json();

  const unauthRes = await handler.updatePublicShare(new Request(`https://mulanotes-share.vercel.app/api/share/${share.token}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '# Hacked' }),
  }), share.token);
  assert.equal(unauthRes.status, 401);

  const cookieHeader = buildSessionCookie(token).split(';')[0];
  const editRes = await handler.updatePublicShare(new Request(`https://mulanotes-share.vercel.app/api/share/${share.token}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
    body: JSON.stringify({ content: '# Edited on Web\n\n- Saved via Google Sign-In', tone: 100 }),
  }), share.token);
  assert.equal(editRes.status, 200);
  const edited = await editRes.json();
  assert.equal(edited.share.title, 'Edited on Web');
  assert.equal(edited.share.editedBy, 'designer@example.com');

  const reloaded = await (await handler.getPublicShare(new Request(`https://mulanotes-share.vercel.app/api/share/${share.token}`), share.token)).json();
  assert.equal(reloaded.title, 'Edited on Web');
  assert.match(reloaded.content, /Saved via Google Sign-In/);
});
