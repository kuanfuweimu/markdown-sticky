const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export async function digest(value) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
}
const token = () => [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2, '0')).join('');
export async function isAdmin(request, env) {
  const value = request.headers.get('X-Sticky-Device-Key');
  return !!value && !!env.STICKY_DEVICE_KEY && await digest(value) === await digest(env.STICKY_DEVICE_KEY);
}
export async function authorizeDevice(request, env) {
  const value = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!value) return false;
  return !!await env.DB.prepare('SELECT id FROM devices WHERE token_hash = ? AND revoked = 0').bind(await digest(value)).first();
}
// Only the desktop's existing admin secret can issue/revoke credentials. ChatGPT identity is deliberately ignored.
export async function pairingRoute(request, env, admin, readBody) {
  const route = new URL(request.url).pathname, now = Date.now();
  if (route === '/api/pair' && request.method === 'POST') {
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const code = token(), expires = now + 5 * 60 * 1000;
    await env.DB.prepare('INSERT INTO pairings (code_hash, expires, consumed) VALUES (?, ?, 0)').bind(await digest(code), expires).run();
    return json({ code, expires });
  }
  if (route === '/api/pair/exchange' && request.method === 'POST') {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'content_type' }, 415);
    const input = JSON.parse(new TextDecoder().decode(await readBody(request, 2048)));
    if (!/^[a-f0-9]{64}$/.test(input.code || '')) return json({ error: 'invalid_pairing' }, 400);
    const codeHash = await digest(input.code), deviceToken = token(), tokenHash = await digest(deviceToken), id = crypto.randomUUID();
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : 'Mobile';
    // One SQL statement claims the code and creates the device. A unique pairing_hash prevents concurrent replay.
    const result = await env.DB.prepare('INSERT INTO devices (id, name, token_hash, pairing_hash, created, revoked) SELECT ?, ?, ?, code_hash, ?, 0 FROM pairings WHERE code_hash = ? AND expires > ? AND consumed = 0 ON CONFLICT(pairing_hash) DO NOTHING')
      .bind(id, name || 'Mobile', tokenHash, now, codeHash, now).run();
    if (!result.meta.changes) return json({ error: 'pairing_expired_or_used' }, 410);
    // Unique pairing_hash is authoritative even if this cosmetic consumed update is interrupted.
    await env.DB.prepare('UPDATE pairings SET consumed = 1 WHERE code_hash = ?').bind(codeHash).run();
    return json({ token: deviceToken, device: { id, name: name || 'Mobile', created: now } });
  }
  if (route === '/api/devices' && request.method === 'GET') {
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const rows = await env.DB.prepare('SELECT id, name, created, revoked FROM devices ORDER BY created DESC LIMIT 100').all();
    return json({ devices: rows.results });
  }
  if (/^\/api\/devices\/[a-f0-9-]{36}$/.test(route) && request.method === 'DELETE') {
    if (!admin) return json({ error: 'unauthorized' }, 401);
    await env.DB.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').bind(route.split('/').at(-1)).run();
    return json({ ok: true });
  }
  return null;
}
