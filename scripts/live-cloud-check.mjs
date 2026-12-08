import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { BrowserStore } from '../src/browser-store.js';
import { CloudClient, SyncEngine } from '../src/cloud-sync.js';
class MemoryStorage {
  data = new Map(); get length() { return this.data.size; } key(i) { return [...this.data.keys()][i]; }
  getItem(k) { return this.data.get(k) ?? null; } setItem(k, v) { this.data.set(k, String(v)); }
}
export async function run(config) {
  const gateway = config.serviceToken ? { 'OAI-Sites-Authorization': 'Bearer ' + config.serviceToken } : {};
  const client = new CloudClient({ url: config.url, headers: { ...gateway, 'X-Sticky-Device-Key': config.deviceKey } });
  const pair = await (await client.request('/api/pair', { method: 'POST' })).json();
  const exchange = await fetch(config.url + '/api/pair/exchange', { method: 'POST', redirect: 'error', headers: { ...gateway, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pair.code, name: 'Synthetic acceptance device' }) });
  assert.equal(exchange.status, 200); const paired = await exchange.json();
  const mobile = new CloudClient({ url: config.url, headers: { ...gateway, Authorization: 'Bearer ' + paired.token } });
  const makeDevice = deviceClient => {
    const store = new BrowserStore(new MemoryStorage(), randomUUID), images = new Map();
    store.asset = async n => images.get(n); store.storeAsset = async (n, b) => images.set(n, b);
    return { store, images, engine: new SyncEngine({ adapter: store, client: deviceClient, uuid: randomUUID }) };
  };
  const checks = ['device pairing exchanged without an admin key'], a = makeDevice(client), b = makeDevice(mobile);
  const health = await client.request('/api/health'); assert.equal((await health.json()).protocol, 1); checks.push('authenticated HTTPS health');
  const anon = await fetch(config.url + '/api/notes', { redirect: 'manual' }); assert.notEqual(anon.status, 200); checks.push('anonymous request denied');
  const invalid = await fetch(config.url + '/api/notes', { headers: gateway, redirect: 'manual' }); assert.equal(invalid.status, 401); checks.push('request without device credential denied');
  const replay = await fetch(config.url + '/api/pair/exchange', { method: 'POST', headers: { ...gateway, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pair.code }) }); assert.equal(replay.status, 410); checks.push('pairing replay denied');
  const n = a.store.create('# Synthetic sync acceptance\n\n- [ ] Desktop\n  - [x] Mobile');
  const name = 'assets/' + randomUUID() + '.png';
  a.images.set(name, new Uint8Array(fs.readFileSync('assets/icon-192.png')));
  a.store.save(n.id, n.content + '\n\n![](' + name + ')', a.store.read(n.id).revision);
  try {
    await a.engine.sync(); await b.engine.sync(); assert.equal(b.store.read(n.id).content, a.store.read(n.id).content); assert.ok(b.images.has(name)); checks.push('device A → cloud → device B, including image');
    a.store.save(n.id, '# Synthetic A edit', a.store.read(n.id).revision); b.store.save(n.id, '# Synthetic B edit', b.store.read(n.id).revision);
    await Promise.all([a.engine.sync(), b.engine.sync()]); await a.engine.sync(); await b.engine.sync();
    const matches = a.store.list().filter(x => x.id === n.id || x.conflictOf === n.id); assert.equal(matches.length, 2); checks.push('concurrent real HTTPS writes preserve both versions');
    for (const note of matches) a.store.remove(note.id);
    await a.engine.sync(); await b.engine.sync(); assert.equal(b.store.list().filter(x => x.id === n.id || x.conflictOf === n.id).length, 0); checks.push('deletion propagates without resurrection');
  } finally {
    for (const note of a.store.list()) if (note.id === n.id || note.conflictOf === n.id) a.store.remove(note.id);
    await a.engine.sync();
    await client.request('/api/devices/' + paired.device.id, { method: 'DELETE' });
  }
  const revoked = await fetch(config.url + '/api/notes', { headers: { ...gateway, Authorization: 'Bearer ' + paired.token }, redirect: 'manual' }); assert.equal(revoked.status, 401); checks.push('revoked device denied');
  const result = { passed: true, checkedAt: new Date().toISOString(), url: config.url, checks, syntheticOnly: true };
  fs.mkdirSync('work/acceptance', { recursive: true }); fs.writeFileSync('work/acceptance/live-cloud.json', JSON.stringify(result, null, 2)); return result;
}
