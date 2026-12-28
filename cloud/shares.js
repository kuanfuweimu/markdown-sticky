import {
  SHARE_TOKEN_RE,
  SHARE_NOTE_ID_RE,
  SHARE_ASSET_FILE_RE,
  MAX_SHARE_JSON_BYTES,
  MAX_SHARE_ASSET_BYTES,
  imageMime,
  isValidImageBytes,
  sanitizeSharePayload,
  randomShareToken,
  sharePageUrl,
  publicShareHeaders,
} from '../src/share-protocol.js';

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
});

export async function publicShareRoute(request, env, assets, serveAsset) {
  const url = new URL(request.url);
  const route = url.pathname;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  const pageMatch = route.match(/^\/s\/([A-Za-z0-9_-]{16,64})\/?$/);
  if (pageMatch) {
    const html = assets['/share.html'];
    if (!html) return new Response('Share page unavailable', { status: 404, headers: publicShareHeaders() });
    return serveAsset(html, publicShareHeaders());
  }

  const assetMatch = route.match(/^\/api\/share\/([A-Za-z0-9_-]{16,64})\/assets\/([a-f0-9-]{36}\.[a-z0-9]+)$/i);
  if (assetMatch) {
    const [, token, file] = assetMatch;
    if (!SHARE_TOKEN_RE.test(token) || !SHARE_ASSET_FILE_RE.test(file)) {
      return json({ error: 'not_found' }, 404, publicShareHeaders());
    }
    const row = await env.DB.prepare('SELECT asset_keys FROM shares WHERE token = ? AND revoked = 0').bind(token).first();
    if (!row) return json({ error: 'not_found' }, 404, publicShareHeaders());
    let allowed = [];
    try { allowed = JSON.parse(row.asset_keys || '[]'); } catch { allowed = []; }
    const key = 'assets/' + file;
    if (!allowed.includes(key)) return json({ error: 'not_found' }, 404, publicShareHeaders());
    const object = await env.BUCKET.get(key);
    if (!object) return json({ error: 'not_found' }, 404, publicShareHeaders());
    const mime = imageMime(file);
    if (!mime) return json({ error: 'not_found' }, 404, publicShareHeaders());
    return new Response(request.method === 'HEAD' ? null : object.body, {
      status: 200,
      headers: publicShareHeaders({
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=31536000, immutable',
      }),
    });
  }

  const dataMatch = route.match(/^\/api\/share\/([A-Za-z0-9_-]{16,64})$/);
  if (dataMatch) {
    const token = dataMatch[1];
    if (!SHARE_TOKEN_RE.test(token)) return json({ error: 'not_found' }, 404, publicShareHeaders());
    const row = await env.DB.prepare('SELECT token, payload, created, updated FROM shares WHERE token = ? AND revoked = 0').bind(token).first();
    if (!row) return json({ error: 'not_found' }, 404, publicShareHeaders());
    let payload;
    try { payload = JSON.parse(row.payload); } catch { return json({ error: 'not_found' }, 404, publicShareHeaders()); }
    return json({
      token: row.token,
      title: payload.title || 'Untitled',
      content: payload.content || '',
      tone: payload.tone ?? 0,
      updated: payload.updated ?? row.updated,
      publishedAt: row.updated,
    }, 200, publicShareHeaders());
  }

  return null;
}

export async function manageShareRoute(request, env, authorized, readBody) {
  const url = new URL(request.url);
  const route = url.pathname;

  const assetMatch = route.match(/^\/api\/shares\/([a-f0-9-]{36})\/assets\/([a-f0-9-]{36}\.[a-z0-9]+)$/i);
  if (assetMatch) {
    if (!authorized) return json({ error: 'unauthorized' }, 401);
    const [, noteId, file] = assetMatch;
    if (!SHARE_NOTE_ID_RE.test(noteId) || !SHARE_ASSET_FILE_RE.test(file)) return json({ error: 'invalid_asset' }, 400);
    if (request.method !== 'PUT') return json({ error: 'method_not_allowed' }, 405);
    const bytes = await readBody(request, MAX_SHARE_ASSET_BYTES);
    if (!isValidImageBytes(bytes)) return json({ error: 'invalid_image' }, 400);
    const key = 'assets/' + file;
    if (!await env.BUCKET.head(key)) await env.BUCKET.put(key, bytes);
    return json({ ok: true, key });
  }

  const noteMatch = route.match(/^\/api\/shares\/([a-f0-9-]{36})$/);
  if (!noteMatch) return null;
  if (!authorized) return json({ error: 'unauthorized' }, 401);
  const noteId = noteMatch[1];
  if (!SHARE_NOTE_ID_RE.test(noteId)) return json({ error: 'invalid_id' }, 400);

  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT token, note_id, payload, created, updated FROM shares WHERE note_id = ? AND revoked = 0 ORDER BY updated DESC LIMIT 1').bind(noteId).first();
    if (!row) return json({ share: null });
    let payload = {};
    try { payload = JSON.parse(row.payload); } catch {}
    return json({
      share: {
        token: row.token,
        noteId: row.note_id,
        url: sharePageUrl(url.origin, row.token),
        title: payload.title || 'Untitled',
        content: payload.content, tone: payload.tone,
        updated: payload.updated ?? row.updated,
        publishedAt: row.updated,
      },
    });
  }

  if (request.method === 'PUT') {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'content_type' }, 415);
    const body = JSON.parse(new TextDecoder().decode(await readBody(request, MAX_SHARE_JSON_BYTES)));
    const sanitized = sanitizeSharePayload(body);
    if (!sanitized) return json({ error: 'invalid_share' }, 400);
    const existing = await env.DB.prepare('SELECT token, created, updated FROM shares WHERE note_id = ? AND revoked = 0 ORDER BY updated DESC LIMIT 1').bind(noteId).first();
    if (('expectedVersion' in body && body.expectedVersion !== (existing?.updated ?? null)) ||
        (body.expectedToken && body.expectedToken !== existing?.token)) return json({ error: 'version_conflict' }, 409);
    const now = Math.max(Date.now(), (existing?.updated || 0) + 1);
    const token = existing && !body.rotate ? existing.token : randomShareToken();
    const payload = JSON.stringify({
      title: sanitized.title,
      content: sanitized.content,
      tone: sanitized.tone,
      updated: sanitized.updated,
    });
    const assetKeys = JSON.stringify(sanitized.assetKeys);
    if (existing && !body.rotate) {
      const result = await env.DB.prepare('UPDATE shares SET payload = ?, asset_keys = ?, updated = ? WHERE token = ? AND updated = ? AND revoked = 0')
        .bind(payload, assetKeys, now, token, existing.updated).run();
      if (result.meta?.changes === 0) return json({ error: 'version_conflict' }, 409);
    } else {
      if (existing) {
        await env.DB.prepare('UPDATE shares SET revoked = 1, updated = ? WHERE note_id = ? AND revoked = 0').bind(now, noteId).run();
      }
      await env.DB.prepare('INSERT INTO shares (token, note_id, payload, asset_keys, created, updated, revoked) VALUES (?, ?, ?, ?, ?, ?, 0)')
        .bind(token, noteId, payload, assetKeys, now, now).run();
    }
    return json({
      share: {
        token,
        noteId,
        url: sharePageUrl(url.origin, token),
        title: sanitized.title,
        updated: sanitized.updated,
        publishedAt: now,
        assetKeys: sanitized.assetKeys,
      },
    });
  }

  if (request.method === 'DELETE') {
    const now = Date.now();
    await env.DB.prepare('UPDATE shares SET revoked = 1, updated = ? WHERE note_id = ? AND revoked = 0').bind(now, noteId).run();
    return json({ ok: true });
  }

  return json({ error: 'method_not_allowed' }, 405);
}
