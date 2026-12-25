import {
  buildSessionCookie,
  isSecureRequest,
  parseAllowedEmails,
  resolveSessionSecret,
  signSession,
  verifyGoogleIdToken,
} from '../../lib/auth.js';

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
  const secret = resolveSessionSecret(process.env);
  if (!secret) return json({ error: 'auth_unavailable' }, 503);
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const allowedEmails = parseAllowedEmails(process.env.ALLOWED_GOOGLE_EMAILS || '');
  try {
    const body = await request.json();
    const user = await verifyGoogleIdToken(body?.credential, { clientId, allowedEmails });
    const token = await signSession(user, secret);
    return json(
      { ok: true, user },
      200,
      { 'Set-Cookie': buildSessionCookie(token, { secure: isSecureRequest(request) }) },
    );
  } catch (err) {
    return json({ error: err.message || 'google_auth_failed' }, err.status || 401);
  }
}
