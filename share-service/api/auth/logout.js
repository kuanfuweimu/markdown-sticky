import { clearSessionCookie, isSecureRequest } from '../../lib/auth.js';

export async function POST(request) {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Set-Cookie': clearSessionCookie({ secure: isSecureRequest(request) }),
    },
  });
}
