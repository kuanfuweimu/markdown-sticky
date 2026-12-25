const COOKIE_NAME = 'mula_session';
const DEFAULT_MAX_AGE_SEC = 60 * 60 * 24 * 30;

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = String(str || '').replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(str || '').length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSign(data, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function resolveSessionSecret(env = process.env) {
  return String(env?.SHARE_SESSION_SECRET || env?.SHARE_ADMIN_KEY || '').trim();
}

export function parseAllowedEmails(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[\s,;]+/)
    .map(v => v.trim().toLowerCase())
    .filter(Boolean);
}

export async function signSession(user, secret, maxAgeSec = DEFAULT_MAX_AGE_SEC) {
  if (!secret) throw new Error('Session secret unavailable');
  const payload = {
    email: String(user.email || '').trim().toLowerCase(),
    name: String(user.name || user.email || 'Owner').trim().slice(0, 120),
    picture: typeof user.picture === 'string' && /^https:\/\//i.test(user.picture) ? user.picture.slice(0, 500) : '',
    method: user.method === 'google' ? 'google' : 'key',
    exp: Date.now() + maxAgeSec * 1000,
  };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSign(encoded, secret);
  return `${encoded}.${sig}`;
}

export async function verifySession(token, secret) {
  if (!token || !secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const expected = await hmacSign(parts[0], secret);
    if (!timingSafeEqualStr(parts[1], expected)) return null;
    const json = new TextDecoder().decode(fromBase64Url(parts[0]));
    const payload = JSON.parse(json);
    if (!payload || typeof payload !== 'object') return null;
    if (!Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;
    return {
      email: String(payload.email || ''),
      name: String(payload.name || payload.email || 'Owner'),
      picture: typeof payload.picture === 'string' ? payload.picture : '',
      method: payload.method === 'google' ? 'google' : 'key',
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

export function readCookie(request, name = COOKIE_NAME) {
  const raw = request.headers.get('cookie') || '';
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

export async function getSession(request, secret) {
  const token = readCookie(request, COOKIE_NAME);
  if (!token) return null;
  return verifySession(token, secret);
}

export function isSecureRequest(request) {
  try {
    const proto = request.headers.get('x-forwarded-proto');
    if (proto) return proto.split(',')[0].trim() === 'https';
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

export function buildSessionCookie(token, { secure = true, maxAge = DEFAULT_MAX_AGE_SEC } = {}) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie({ secure = true } = {}) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export async function verifyGoogleIdToken(credential, { clientId, allowedEmails = [], fetchImpl = globalThis.fetch } = {}) {
  if (!clientId) {
    const err = new Error('Google Sign-In is not configured on this server');
    err.status = 503;
    throw err;
  }
  if (typeof credential !== 'string' || credential.length < 40 || credential.length > 8192) {
    const err = new Error('Invalid Google credential');
    err.status = 400;
    throw err;
  }
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`;
  const res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!res.ok) {
    const err = new Error('Google credential verification failed');
    err.status = 401;
    throw err;
  }
  const data = await res.json();
  if (!data || data.aud !== clientId) {
    const err = new Error('Google token audience mismatch');
    err.status = 401;
    throw err;
  }
  if (String(data.email_verified) !== 'true' || !data.email) {
    const err = new Error('Google account email is not verified');
    err.status = 401;
    throw err;
  }
  const expMs = Number(data.exp) * 1000;
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    const err = new Error('Google token has expired');
    err.status = 401;
    throw err;
  }
  const email = String(data.email).trim().toLowerCase();
  const list = Array.isArray(allowedEmails) ? allowedEmails : parseAllowedEmails(allowedEmails);
  if (list.length === 0) {
    const err = new Error('Google Sign-In allowlist is not configured on this server');
    err.status = 503;
    throw err;
  }
  if (!list.includes(email)) {
    const err = new Error('This Google account is not authorized to edit');
    err.status = 403;
    throw err;
  }
  return {
    email,
    name: String(data.name || email).trim(),
    picture: typeof data.picture === 'string' ? data.picture : '',
    method: 'google',
  };
}
