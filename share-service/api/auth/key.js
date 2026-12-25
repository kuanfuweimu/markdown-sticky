import { sha256Hex } from '../../lib/protocol.js';
import { buildSessionCookie, isSecureRequest, resolveSessionSecret, signSession, timingSafeEqualStr } from '../../lib/auth.js';

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

function originDenied(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

export async function POST(request) {
  if (originDenied(request)) return json({ error: 'origin_denied' }, 403);
  const adminKey = String(process.env.SHARE_ADMIN_KEY || '').trim();
  const secret = resolveSessionSecret(process.env);
  if (!adminKey || !secret) return json({ error: 'auth_unavailable' }, 503);
  try {
    const body = await request.json();
    const provided = String(body?.key || '').trim();
    if (!provided || !timingSafeEqualStr(await sha256Hex(provided), await sha256Hex(adminKey))) {
      return json({ error: 'invalid_key' }, 401);
    }
    const user = { email: 'owner', name: 'Owner', picture: '', method: 'key' };
    const token = await signSession(user, secret);
    return json(
      { ok: true, user },
      200,
      { 'Set-Cookie': buildSessionCookie(token, { secure: isSecureRequest(request) }) },
    );
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
}
