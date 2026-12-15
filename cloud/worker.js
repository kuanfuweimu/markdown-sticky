import { validateNote, UUID, MAX_SYNC_BYTES } from '../src/cloud-sync.js';
import { isAdmin, authorizeDevice, pairingRoute } from './pairing.js';
import { publicShareRoute, manageShareRoute } from './shares.js';
import { SHARE_PAGE_CSP } from '../src/share-protocol.js';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const record = row => row ? { note: JSON.parse(row.payload), version: row.version } : null;
export function createWorker(assets) {
  return { async fetch(request, env) {
    const url = new URL(request.url), route = url.pathname;
    const serveAsset = (asset, extra = {}) => new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(asset.body), c => c.charCodeAt(0)), { headers: {
      'Content-Type': asset.type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin', ...(route === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
      'Content-Security-Policy': SHARE_PAGE_CSP,
      ...extra,
    } });
    if (!route.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
      const sharedPage = await publicShareRoute(request, env, assets, serveAsset);
      if (sharedPage) return sharedPage;
      const asset = assets[route === '/' ? '/index.html' : route];
      if (!asset) return new Response('Not found', { status: 404 });
      return serveAsset(asset);
    }
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'origin_denied' }, 403);
    try {
      const publicShare = await publicShareRoute(request, env, assets, serveAsset);
      if (publicShare) return publicShare;
      const admin = await isAdmin(request, env);
      const pairing = await pairingRoute(request, env, admin, boundedBody);
      if (pairing) return pairing;
      const authorized = admin || await authorizeDevice(request, env);
      const managedShare = await manageShareRoute(request, env, authorized, boundedBody);
      if (managedShare) return managedShare;
      if (!authorized) return json({ error: 'unauthorized' }, 401);
      if (route === '/api/health') return json({ ok: true, protocol: 1, authentication: 'device-pairing' });
      if (route === '/api/notes' && request.method === 'GET') {
        const after = url.searchParams.get('after') || '';
        if (after && !UUID.test(after)) return json({ error: 'invalid_cursor' }, 400);
        const rows = await env.DB.prepare('SELECT id, payload, version FROM notes WHERE id > ? ORDER BY id LIMIT 51').bind(after).all();
        const page = rows.results.slice(0, 50);
        return json({ records: page.map(record), next: rows.results.length > 50 ? page.at(-1).id : null });
      }
      const id = route.slice('/api/notes/'.length);
      if (route.startsWith('/api/notes/') && UUID.test(id) && request.method === 'PUT') {
        if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'content_type' }, 415);
        const bytes = await boundedBody(request, MAX_SYNC_BYTES + 1000);
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!Number.isSafeInteger(body.version) || body.version < 0) return json({ error: 'invalid_version' }, 400);
        const note = validateNote(body.note, id), data = JSON.stringify(note);
        const result = body.version === 0
          ? await env.DB.prepare('INSERT INTO notes (id, payload, version) VALUES (?, ?, 1) ON CONFLICT(id) DO NOTHING').bind(id, data).run()
          : await env.DB.prepare('UPDATE notes SET payload = ?, version = version + 1 WHERE id = ? AND version = ?').bind(data, id, body.version).run();
        if (!result.meta.changes) return json({ record: record(await env.DB.prepare('SELECT payload, version FROM notes WHERE id = ?').bind(id).first()) }, 409);
        return json({ version: body.version + 1 });
      }
      if (/^\/api\/assets\/[a-f0-9-]{36}\.(png|jpg|jpeg|gif|webp|bmp|avif)$/.test(route)) {
        const key = route.slice(5);
        if (request.method === 'PUT') {
          const bytes = await boundedBody(request, 20 * 1024 * 1024);
          // UUID asset names are immutable. Retry is safe and cannot overwrite an existing attachment.
          if (!await env.BUCKET.head(key)) await env.BUCKET.put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' } });
          return json({ ok: true });
        }
        if (request.method === 'GET') {
          const object = await env.BUCKET.get(key);
          if (!object) return json({ error: 'not_found' }, 404);
          return new Response(object.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
        }
      }
      return json({ error: 'not_found' }, 404);
    } catch (error) { return json({ error: error instanceof SyntaxError ? 'invalid_json' : 'request_rejected' }, error.status || 400); }
  } };
}
async function boundedBody(request, max) {
  const reader = request.body?.getReader(); if (!reader) throw Error('Empty body');
  const chunks = []; let size = 0;
  while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length;
    if (size > max) { await reader.cancel(); const error = Error('Too large'); error.status = 413; throw error; } chunks.push(value); }
  const result = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; } return result;
}
