import { validateNote, UUID, MAX_SYNC_BYTES } from '../src/cloud-sync.js';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const record = row => row ? { note: JSON.parse(row.payload), version: row.version } : null;
async function equalSecret(a, b) {
  if (!a || !b) return false;
  const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]); let mismatch = 0;
  for (let i = 0; i < x.length; i++) mismatch |= x[i] ^ y[i];
  return mismatch === 0;
}
export function createWorker(assets) {
  return { async fetch(request, env) {
    const url = new URL(request.url), route = url.pathname;
    if (!route.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
      const asset = assets[route === '/' ? '/index.html' : route];
      if (!asset) return new Response('Not found', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(asset.body), c => c.charCodeAt(0)), { headers: {
        'Content-Type': asset.type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin', ...(route === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
      } });
    }
    // Sites owner-private access is the outer boundary. Desktop requests additionally use a device secret.
    const user = request.headers.get('oai-authenticated-user-id');
    if (!user && !await equalSecret(request.headers.get('X-Sticky-Device-Key'), env.STICKY_DEVICE_KEY)) return json({ error: 'unauthorized' }, 401);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'origin_denied' }, 403);
    if (route === '/api/health') return json({ ok: true, protocol: 1 });
    try {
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
