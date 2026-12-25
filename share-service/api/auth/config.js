import { getSession, resolveSessionSecret } from '../../lib/auth.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function GET(request) {
  const googleClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const secret = resolveSessionSecret(process.env);
  const session = secret ? await getSession(request, secret) : null;
  return json({
    googleEnabled: Boolean(googleClientId),
    googleClientId,
    keyAuthEnabled: Boolean(process.env.SHARE_ADMIN_KEY),
    signedIn: Boolean(session),
    user: session ? { email: session.email, name: session.name, picture: session.picture, method: session.method } : null,
  });
}
