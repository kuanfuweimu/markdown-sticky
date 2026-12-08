import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { BrowserStore } from '../src/browser-store.js';
import { CloudClient, SyncEngine, payload } from '../src/cloud-sync.js';
import { createWorker } from '../cloud/worker.js';
import { NoteStore } from '../store.cjs';
import { DesktopAdapter } from '../cloud-desktop.cjs';
class Storage {
  data = new Map();
  get length() { return this.data.size; }
  key(i) { return [...this.data.keys()][i]; }
  getItem(k) { return this.data.get(k) ?? null; }
  setItem(k, v) { this.data.set(k, String(v)); }
  removeItem(k) { this.data.delete(k); }
}
export function server(t) {
  const sqlite = new DatabaseSync(':memory:'); for (const migration of ['0000_notes.sql', '0001_devices.sql']) sqlite.exec(fs.readFileSync('drizzle/' + migration, 'utf8')); t.after(() => sqlite.close());
  const env = { STICKY_DEVICE_KEY: 'synthetic-test-key', DB: { prepare(sql) { let values = []; const statement = sqlite.prepare(sql); return {
    bind(...v) { values = v; return this; },
    async all() { return { results: statement.all(...values) }; }, async first() { return statement.get(...values) || null; }, async run() { return { meta: { changes: statement.run(...values).changes } }; },
  }; } }, BUCKET: new class {
    objects = new Map(); async head(k) { return this.objects.has(k) ? {} : null; }
    async put(k, b) { if (!this.objects.has(k)) this.objects.set(k, b); }
    async get(k) { return this.objects.has(k) ? { body: this.objects.get(k) } : null; }
  }() };
  const worker = createWorker({});
  return { env, worker, fetchImpl: (url, options = {}) => worker.fetch(new Request(url, options), env), sqlite };
}
function device(fetchImpl) {
  const storage = new Storage(), store = new BrowserStore(storage, randomUUID), images = new Map();
  store.asset = async n => images.get(n); store.storeAsset = async (n, b) => images.set(n, b);
  const client = new CloudClient({ url: 'https://sync.test', headers: { 'X-Sticky-Device-Key': 'synthetic-test-key' }, fetchImpl });
  return { storage, store, images, client, engine: new SyncEngine({ adapter: store, client, uuid: randomUUID }) };
}
test('desktop Markdown → cloud → phone → desktop preserves nested lists and task state', async t => {
  const cloud = server(t), mobile = device(cloud.fetchImpl);
  fs.mkdirSync('work/test-cloud', { recursive: true }); const root = fs.mkdtempSync(path.resolve('work/test-cloud/case-'));
  const local = new NoteStore(root), adapter = new DesktopAdapter(local, () => {});
  const n = local.create('rich', '# Work\n\n- [ ] One\n  - [x] Two');
  const engine = new SyncEngine({ adapter, client: mobile.client, uuid: randomUUID });
  await engine.sync(); await mobile.engine.sync();
  assert.equal(mobile.store.read(n.id).content, n.content);
  const m = mobile.store.read(n.id); mobile.store.save(n.id, m.content.replace('[ ]', '[x]'), m.revision);
  await mobile.engine.sync(); await engine.sync();
  assert.match(local.read(n.id).content, /- \[x\] One/);
  const remote = await mobile.client.list(); assert.equal(remote.length, 1); assert.equal(remote[0].version, 2);
});
test('two offline devices preserve both concurrent versions and converge without more copies', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl), b = device(cloud.fetchImpl);
  const n = a.store.create('# Original'); await a.engine.sync(); await b.engine.sync();
  a.store.save(n.id, '# Desktop offline', a.store.read(n.id).revision);
  b.store.save(n.id, '# Phone offline', b.store.read(n.id).revision);
  await Promise.all([a.engine.sync(), b.engine.sync()]); await a.engine.sync(); await b.engine.sync();
  const texts = (await a.client.list()).map(r => r.note.content).sort();
  assert.deepEqual(texts, ['# Desktop offline', '# Phone offline']);
  for (let i = 0; i < 3; i++) { await a.engine.sync(); await b.engine.sync(); }
  assert.equal((await a.client.list()).length, 2);
  assert.deepEqual(Object.values(a.store.snapshot()).map(payload).sort((a, b) => a.id.localeCompare(b.id)), Object.values(b.store.snapshot()).map(payload).sort((a, b) => a.id.localeCompare(b.id)));
});
test('an offline deletion stays deleted after another device reconnects', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl), b = device(cloud.fetchImpl);
  const n = a.store.create('# Delete'); await a.engine.sync(); await b.engine.sync();
  a.store.remove(n.id); await a.engine.sync(); await b.engine.sync();
  assert.equal(b.store.list().length, 0); await b.engine.sync(); assert.equal((await a.client.list())[0].note.deleted, true);
  assert.match(b.storage.getItem('markdown-sticky:recovery:' + n.id), /Delete/);
});
test('a deletion racing with an offline edit preserves the edited copy', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl), b = device(cloud.fetchImpl);
  const n = a.store.create('# Original'); await a.engine.sync(); await b.engine.sync();
  a.store.remove(n.id); b.store.save(n.id, '# Still writing', b.store.read(n.id).revision);
  await a.engine.sync(); await b.engine.sync(); await a.engine.sync();
  assert.deepEqual(a.store.list().map(n => n.content), ['# Still writing']);
});
test('network failure leaves durable pending changes and restart can retry', async t => {
  const cloud = server(t); let offline = true;
  const a = device((...args) => { if (offline) throw Error('offline'); return cloud.fetchImpl(...args); });
  const n = a.store.create('# Unsent'); await assert.rejects(a.engine.sync(), /offline/);
  const reloaded = new BrowserStore(a.storage, randomUUID); assert.equal(reloaded.read(n.id).content, '# Unsent');
  offline = false; await a.engine.sync(); assert.equal((await a.client.list())[0].note.content, '# Unsent');
});
test('lost upload acknowledgement is idempotent, with no duplicate conflict note', async t => {
  const cloud = server(t); let drop = true;
  const a = device(async (url, options) => { const response = await cloud.fetchImpl(url, options); if (options.method === 'PUT' && drop) { drop = false; throw Error('lost response'); } return response; });
  const n = a.store.create('# Once'); await assert.rejects(a.engine.sync()); await a.engine.sync();
  assert.equal((await a.client.list()).length, 1); assert.equal(a.store.bases()[n.id].version, 1);
});
test('typing during an upload is not replaced by the sent snapshot', async t => {
  const cloud = server(t); let a, edited = false;
  a = device(async (url, options) => {
    const result = await cloud.fetchImpl(url, options);
    if (options.method === 'PUT' && !edited) { edited = true; const n = a.store.list()[0]; a.store.save(n.id, '# Typed during upload', n.revision); }
    return result;
  });
  const n = a.store.create('# Sent'); await a.engine.sync(); assert.equal(a.store.read(n.id).content, '# Typed during upload');
  await a.engine.sync(); assert.equal((await a.client.list())[0].note.content, '# Typed during upload');
});
test('typing during an image download is preserved as a conflict', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl), b = device(cloud.fetchImpl);
  const n = a.store.create('# Shared'); await a.engine.sync(); await b.engine.sync();
  const name = 'assets/' + randomUUID() + '.png'; a.images.set(name, new Uint8Array([137, 80, 78, 71]));
  a.store.save(n.id, '# Image\n\n![](' + name + ')', a.store.read(n.id).revision); await a.engine.sync();
  const original = b.client.download.bind(b.client);
  b.client.download = async name => { const bytes = await original(name); b.store.save(n.id, '# New local input', b.store.read(n.id).revision); return bytes; };
  await b.engine.sync(); assert.ok(b.store.list().some(n => n.content === '# New local input')); assert.ok(b.images.has(name));
});
test('missing images block upload instead of publishing broken notes', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl);
  a.store.create('![](assets/' + randomUUID() + '.png)'); await assert.rejects(a.engine.sync(), /Image missing/);
  assert.equal((await a.client.list()).length, 0);
});
test('stale local tab saves become separate notes; quota failures preserve the existing record', () => {
  const s = new Storage(), a = new BrowserStore(s, randomUUID), b = new BrowserStore(s, randomUUID);
  const n = a.create('# Original'); b.save(n.id, '# Tab B', n.revision); const result = a.save(n.id, '# Tab A', n.revision);
  assert.equal(result.conflict, true); assert.equal(a.list().length, 2);
  const before = a.read(n.id); s.setItem = () => { throw Error('quota'); };
  assert.throws(() => a.save(n.id, '# Failed', before.revision), /quota/); assert.deepEqual(a.read(n.id), before);
});
test('changing note tone while typing does not create a false content conflict', () => {
  const store = new BrowserStore(new Storage(), randomUUID), n = store.create('# Before');
  store.update(n.id, { tone: 0 });
  assert.equal(store.save(n.id, '# After', n.revision).conflict, false);
  assert.equal(store.list().length, 1); assert.equal(store.read(n.id).tone, 0);
});
test('cloud rejects anonymous, cross-origin and malformed writes; CAS rejects stale versions', async t => {
  const { fetchImpl } = server(t), id = randomUUID();
  assert.equal((await fetchImpl('https://sync.test/api/notes')).status, 401);
  const headers = { 'X-Sticky-Device-Key': 'synthetic-test-key', 'Content-Type': 'application/json' };
  assert.equal((await fetchImpl('https://sync.test/api/notes/' + id, { method: 'PUT', headers: { ...headers, Origin: 'https://evil.test' }, body: '{}' })).status, 403);
  assert.equal((await fetchImpl('https://sync.test/api/notes/' + id, { method: 'PUT', headers, body: '{' })).status, 400);
  const note = payload({ id, content: 'One', updated: 1 });
  assert.equal((await fetchImpl('https://sync.test/api/notes/' + id, { method: 'PUT', headers, body: JSON.stringify({ note, version: 0 }) })).status, 200);
  assert.equal((await fetchImpl('https://sync.test/api/notes/' + id, { method: 'PUT', headers, body: JSON.stringify({ note: { ...note, content: 'Two' }, version: 0 }) })).status, 409);
});
test('pagination returns every note across multiple server pages', async t => {
  const cloud = server(t), a = device(cloud.fetchImpl);
  for (let i = 0; i < 57; i++) a.store.create('# Synthetic ' + i);
  await a.engine.sync(); const b = device(cloud.fetchImpl); await b.engine.sync(); assert.equal(b.store.list().length, 57);
});
test('remote deletion keeps desktop file recoverable and late unsaved input becomes a copy', async t => {
  const cloud = server(t), phone = device(cloud.fetchImpl);
  fs.mkdirSync('work/test-cloud', { recursive: true }); const root = fs.mkdtempSync(path.resolve('work/test-cloud/delete-'));
  const s = new NoteStore(root), adapter = new DesktopAdapter(s, () => {}), engine = new SyncEngine({ adapter, client: phone.client, uuid: randomUUID });
  const n = s.create('rich', '# Original'); await engine.sync(); await phone.engine.sync();
  phone.store.remove(n.id); await phone.engine.sync(); await engine.sync();
  assert.equal(s.list().length, 0); assert.equal(fs.readFileSync(s.file(n.id), 'utf8'), '# Original');
  const saved = s.save(n.id, '# Unsaved input', n.revision); assert.notEqual(saved.id, n.id);
  await engine.sync(); assert.ok((await phone.client.list()).some(r => r.note.content === '# Unsaved input'));
});

test('ChatGPT identity alone never authorizes notes or device management', async t => {
  const { fetchImpl } = server(t);
  for (const path of ['/api/notes', '/api/devices']) {
    assert.equal((await fetchImpl('https://sync.test' + path, { headers: { 'oai-authenticated-user-id': 'synthetic-owner' } })).status, 401);
  }
});
test('pairing is single-use under concurrent exchange and stores only credential hashes', async t => {
  const { fetchImpl, sqlite } = server(t), admin = { 'X-Sticky-Device-Key': 'synthetic-test-key' };
  const pair = await (await fetchImpl('https://sync.test/api/pair', { method: 'POST', headers: admin })).json();
  const exchange = () => fetchImpl('https://sync.test/api/pair/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pair.code, name: 'Synthetic phone' }) });
  const responses = await Promise.all([exchange(), exchange()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 410]);
  const device = await responses.find(r => r.status === 200).json();
  assert.equal((await fetchImpl('https://sync.test/api/notes', { headers: { Authorization: 'Bearer ' + device.token } })).status, 200);
  const stored = JSON.stringify({ devices: sqlite.prepare('SELECT * FROM devices').all(), pairings: sqlite.prepare('SELECT * FROM pairings').all() });
  assert.ok(!stored.includes(device.token)); assert.ok(!stored.includes(pair.code));
  assert.equal((await fetchImpl('https://sync.test/api/pair', { method: 'POST', headers: { Authorization: 'Bearer ' + device.token } })).status, 401);
});
test('expired pairing codes and foreign-origin exchanges cannot issue credentials', async t => {
  const { fetchImpl, sqlite } = server(t), headers = { 'X-Sticky-Device-Key': 'synthetic-test-key' };
  const pair = await (await fetchImpl('https://sync.test/api/pair', { method: 'POST', headers })).json();
  const body = JSON.stringify({ code: pair.code, name: 'Phone' });
  assert.equal((await fetchImpl('https://sync.test/api/pair/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.test' }, body })).status, 403);
  sqlite.prepare('UPDATE pairings SET expires = 0').run();
  assert.equal((await fetchImpl('https://sync.test/api/pair/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 410);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM devices').get().n, 0);
});
test('revocation blocks future sync without deleting notes and phone credentials cannot revoke others', async t => {
  const { fetchImpl } = server(t), admin = { 'X-Sticky-Device-Key': 'synthetic-test-key' };
  const pair = await (await fetchImpl('https://sync.test/api/pair', { method: 'POST', headers: admin })).json();
  const issued = await (await fetchImpl('https://sync.test/api/pair/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pair.code }) })).json();
  const headers = { Authorization: 'Bearer ' + issued.token };
  assert.equal((await fetchImpl('https://sync.test/api/devices/' + issued.device.id, { method: 'DELETE', headers })).status, 401);
  assert.equal((await fetchImpl('https://sync.test/api/devices/' + issued.device.id, { method: 'DELETE', headers: admin })).status, 200);
  assert.equal((await fetchImpl('https://sync.test/api/notes', { headers })).status, 401);
  assert.equal((await fetchImpl('https://sync.test/api/notes', { headers: admin })).status, 200);
});
