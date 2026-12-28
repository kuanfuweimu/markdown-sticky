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
  sha256Hex,
  publicShareHeaders,
} from './protocol.js';
import { getSession, resolveSessionSecret, timingSafeEqualStr } from './auth.js';

const tokenPath = token => `shares/by-token/${token}.json`;
const notePath = noteId => `shares/by-note/${noteId}.json`;
const assetPath = file => `shares/assets/${file}`;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

async function readBoundedBytes(request, max) {
  const lenHeader = Number(request.headers.get('content-length') || 0);
  if (lenHeader > max) {
    const err = new Error('Too large');
    err.status = 413;
    throw err;
  }
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > max) {
    const err = new Error('Too large');
    err.status = 413;
    throw err;
  }
  if (!buf.byteLength) {
    const err = new Error('Empty body');
    err.status = 400;
    throw err;
  }
  return buf;
}

async function isAuthorized(request, adminKey) {
  if (!adminKey) return false;
  const provided = request.headers.get('x-mula-share-key') || request.headers.get('x-sticky-device-key') || '';
  if (!provided) return false;
  return timingSafeEqualStr(await sha256Hex(provided), await sha256Hex(adminKey));
}

const mobileOrigin = 'https://kuanfuweimu.github.io';
export function mobileShareResponse(request, response) {
  if (request.headers.get('origin') !== mobileOrigin) return response || new Response(null, { status: 403 });
  const out = response || new Response(null, { status: 204 });
  out.headers.set('Access-Control-Allow-Origin', mobileOrigin);
  out.headers.set('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
  out.headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Mula-Share-Key');
  out.headers.append('Vary', 'Origin');
  return out;
}

function originDenied(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  if (origin === mobileOrigin && new URL(request.url).pathname.startsWith('/api/shares/') &&
      request.headers.has('x-mula-share-key')) return false;
  try {
    return origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

function resolvePublicBase(request, configuredBase) {
  if (configuredBase) return configuredBase.replace(/\/+$/, '');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  if (host) return `${proto}://${host}`;
  return new URL(request.url).origin;
}

export function createShareHandler({ store, adminKey, publicBaseUrl = '', sessionSecret = '' }) {
  const effectiveSecret = sessionSecret || resolveSessionSecret({ SHARE_SESSION_SECRET: '', SHARE_ADMIN_KEY: adminKey });
  return {
    async getPublicShare(request, token) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405, publicShareHeaders());
      }
      if (!SHARE_TOKEN_RE.test(token || '')) {
        return json({ error: 'not_found' }, 404, publicShareHeaders());
      }
      const record = await store.readJson(tokenPath(token));
      if (!record || record.revoked) {
        return json({ error: 'not_found' }, 404, publicShareHeaders());
      }
      return json({
        token: record.token,
        title: record.title || 'Untitled',
        content: record.content || '',
        tone: record.tone ?? 0,
        updated: record.updated ?? record.publishedAt,
        publishedAt: record.publishedAt,
        editedBy: record.editedBy || '',
      }, 200, publicShareHeaders());
    },

    async updatePublicShare(request, token) {
      if (originDenied(request)) return json({ error: 'origin_denied' }, 403);
      if (request.method !== 'PUT') return json({ error: 'method_not_allowed' }, 405);
      const session = effectiveSecret ? await getSession(request, effectiveSecret) : null;
      const keyOk = !session && await isAuthorized(request, adminKey);
      if (!session && !keyOk) return json({ error: 'unauthorized' }, 401);
      if (!SHARE_TOKEN_RE.test(token || '')) return json({ error: 'not_found' }, 404);
      if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return json({ error: 'content_type' }, 415);
      }
      const record = await store.readJson(tokenPath(token));
      if (!record || record.revoked) return json({ error: 'not_found' }, 404);
      try {
        const bytes = await readBoundedBytes(request, MAX_SHARE_JSON_BYTES);
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (body.expectedVersion != null && body.expectedVersion !== record.publishedAt) return json({ error: 'version_conflict' }, 409);
        const now = Math.max(Date.now(), (record.publishedAt || 0) + 1);
        const sanitized = sanitizeSharePayload({
          content: typeof body?.content === 'string' ? body.content : record.content,
          title: typeof body?.title === 'string' ? body.title : undefined,
          tone: body?.tone ?? record.tone ?? 0,
          updated: now,
          assetKeys: Array.isArray(record.assetKeys) ? record.assetKeys : [],
        });
        if (!sanitized) return json({ error: 'invalid_share' }, 400);
        const editedBy = session?.email || 'owner';
        const nextRecord = {
          ...record,
          title: sanitized.title,
          content: sanitized.content,
          tone: sanitized.tone,
          updated: now,
          publishedAt: now,
          editedBy,
          editedSource: 'web',
          revoked: false,
        };
        await store.writeJson(tokenPath(token), nextRecord, record);
        if (record.noteId) {
          await store.writeJson(notePath(record.noteId), {
            token,
            noteId: record.noteId,
            publishedAt: now,
            updated: now,
            editedBy,
            editedSource: 'web',
            revoked: false,
          });
        }
        return json({
          ok: true,
          share: {
            token: nextRecord.token,
            title: nextRecord.title,
            content: nextRecord.content,
            tone: nextRecord.tone,
            updated: nextRecord.updated,
            publishedAt: nextRecord.publishedAt,
            editedBy: nextRecord.editedBy,
          },
        });
      } catch (err) {
        return json({ error: err instanceof SyntaxError ? 'invalid_json' : 'request_rejected' }, err.status || 400);
      }
    },

    async getPublicAsset(request, token, file) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405, publicShareHeaders());
      }
      if (!SHARE_TOKEN_RE.test(token || '') || !SHARE_ASSET_FILE_RE.test(file || '')) {
        return json({ error: 'not_found' }, 404, publicShareHeaders());
      }
      const record = await store.readJson(tokenPath(token));
      if (!record || record.revoked) {
        return json({ error: 'not_found' }, 404, publicShareHeaders());
      }
      const key = 'assets/' + file;
      if (!Array.isArray(record.assetKeys) || !record.assetKeys.includes(key)) {
        return json({ error: 'not_found' }, 404, publicShareHeaders());
      }
      const mime = imageMime(file);
      if (!mime) return json({ error: 'not_found' }, 404, publicShareHeaders());
      const bytes = await store.readBytes(assetPath(file));
      if (!bytes) return json({ error: 'not_found' }, 404, publicShareHeaders());
      return new Response(request.method === 'HEAD' ? null : bytes, {
        status: 200,
        headers: publicShareHeaders({
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=31536000, immutable',
        }),
      });
    },

    async manageNoteShare(request, noteId) {
      if (originDenied(request)) return json({ error: 'origin_denied' }, 403);
      if (!await isAuthorized(request, adminKey)) return json({ error: 'unauthorized' }, 401);
      if (!SHARE_NOTE_ID_RE.test(noteId || '')) return json({ error: 'invalid_id' }, 400);

      const base = resolvePublicBase(request, publicBaseUrl);

      if (request.method === 'GET') {
        const ref = await store.readJson(notePath(noteId));
        if (!ref || ref.revoked || !ref.token) return json({ share: null });
        const record = await store.readJson(tokenPath(ref.token));
        if (!record || record.revoked) return json({ share: null });
        return json({
          share: {
            token: record.token,
            noteId,
            url: sharePageUrl(base, record.token),
            title: record.title || 'Untitled',
            content: record.content || '',
            tone: record.tone ?? 0,
            updated: record.updated ?? record.publishedAt,
            publishedAt: record.publishedAt,
            editedBy: record.editedBy || '',
            editedSource: record.editedSource || 'desktop',
          },
        });
      }

      if (request.method === 'PUT') {
        if (!request.headers.get('content-type')?.startsWith('application/json')) {
          return json({ error: 'content_type' }, 415);
        }
        try {
          const bytes = await readBoundedBytes(request, MAX_SHARE_JSON_BYTES);
          const body = JSON.parse(new TextDecoder().decode(bytes));
          const sanitized = sanitizeSharePayload(body);
          if (!sanitized) return json({ error: 'invalid_share' }, 400);

          const existingRef = await store.readJson(notePath(noteId));
          const prior = existingRef?.token && !existingRef.revoked ? await store.readJson(tokenPath(existingRef.token)) : null;
          if (('expectedVersion' in body && body.expectedVersion !== (prior?.publishedAt ?? null)) ||
              (body.expectedToken && body.expectedToken !== prior?.token)) return json({ error: 'version_conflict' }, 409);
          const now = Math.max(Date.now(), (prior?.publishedAt || 0) + 1);
          const keepToken = existingRef && !existingRef.revoked && existingRef.token && !body.rotate;
          const token = keepToken ? existingRef.token : randomShareToken();

          if (existingRef?.token && existingRef.token !== token) {
            await store.deletePath(tokenPath(existingRef.token));
          }

          const record = {
            token,
            noteId,
            title: sanitized.title,
            content: sanitized.content,
            tone: sanitized.tone,
            updated: sanitized.updated,
            assetKeys: sanitized.assetKeys,
            publishedAt: now,
            revoked: false,
          };
          await store.writeJson(tokenPath(token), record, keepToken ? prior : null);
          await store.writeJson(notePath(noteId), {
            token,
            noteId,
            publishedAt: now,
            updated: sanitized.updated,
            revoked: false,
          });

          return json({
            share: {
              token,
              noteId,
              url: sharePageUrl(base, token),
              title: sanitized.title,
              updated: sanitized.updated,
              publishedAt: now,
              assetKeys: sanitized.assetKeys,
            },
          });
        } catch (err) {
          return json({ error: err instanceof SyntaxError ? 'invalid_json' : 'request_rejected' }, err.status || 400);
        }
      }

      if (request.method === 'DELETE') {
        const existingRef = await store.readJson(notePath(noteId));
        if (existingRef?.token) {
          await store.deletePath(tokenPath(existingRef.token));
        }
        await store.deletePath(notePath(noteId));
        return json({ ok: true });
      }

      return json({ error: 'method_not_allowed' }, 405);
    },

    async uploadShareAsset(request, noteId, file) {
      if (originDenied(request)) return json({ error: 'origin_denied' }, 403);
      if (!await isAuthorized(request, adminKey)) return json({ error: 'unauthorized' }, 401);
      if (request.method !== 'PUT') return json({ error: 'method_not_allowed' }, 405);
      if (!SHARE_NOTE_ID_RE.test(noteId || '') || !SHARE_ASSET_FILE_RE.test(file || '')) {
        return json({ error: 'invalid_asset' }, 400);
      }
      const mime = imageMime(file);
      if (!mime) return json({ error: 'invalid_asset' }, 400);
      try {
        const bytes = await readBoundedBytes(request, MAX_SHARE_ASSET_BYTES);
        if (!isValidImageBytes(bytes)) return json({ error: 'invalid_image' }, 400);
        await store.writeBytes(assetPath(file), bytes, mime);
        return json({ ok: true, key: 'assets/' + file });
      } catch (err) {
        return json({ error: 'request_rejected' }, err.status || 400);
      }
    },
  };
}
