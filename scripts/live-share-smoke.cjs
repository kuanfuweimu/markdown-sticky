// Headless Electron smoke check against the live share service using encrypted desktop config.
// Creates ONLY a synthetic note + 1x1 PNG, verifies zero-login read, manual snapshot update,
// image allowlist, and immediately revokes/deletes the synthetic share.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const dataRoot = path.resolve(process.argv[2] || 'D:\\MulaNotes\\data');
const runtime = path.join(dataRoot, 'runtime');
app.setPath('userData', runtime);

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
  'base64',
);

app.whenReady().then(async () => {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(runtime, 'share-config.json'), 'utf8'));
    const secret = JSON.parse(safeStorage.decryptString(Buffer.from(cfg.protected, 'base64')));
    const base = cfg.url.replace(/\/+$/, '');
    const noteId = randomUUID();
    const imgFile = randomUUID() + '.png';
    const otherFile = randomUUID() + '.png';
    const auth = { 'X-Mula-Share-Key': secret.adminKey };

    const assert = (cond, msg) => { if (!cond) throw new Error('Smoke check failed: ' + msg); };

    // 1. Upload synthetic image
    const up = await fetch(`${base}/api/shares/${noteId}/assets/${imgFile}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/octet-stream' },
      body: PNG_1X1,
    });
    assert(up.status === 200, `upload asset returned ${up.status}`);

    // 2. Publish v1 snapshot
    const pub1Res = await fetch(`${base}/api/shares/${noteId}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `# Synthetic Share v1\n\n- Alpha\n  - Beta\n\n![](assets/${imgFile})`,
        tone: 18,
        updated: Date.now(),
      }),
    });
    assert(pub1Res.status === 200, `publish v1 returned ${pub1Res.status}`);
    const { share: s1 } = await pub1Res.json();
    assert(s1 && s1.token, 'missing share token');

    // 3. Zero-login HTML page
    const page = await fetch(`${base}/s/${s1.token}`, { redirect: 'manual' });
    assert(page.status === 200, `/s/${s1.token} returned ${page.status}`);
    assert((page.headers.get('content-type') || '').includes('text/html'), 'HTML content-type missing');
    assert(page.headers.get('x-robots-tag') === 'noindex, nofollow', 'missing noindex header');
    assert(page.headers.get('referrer-policy') === 'no-referrer', 'missing no-referrer header');

    // 4. Zero-login JSON snapshot + image allowlist
    const get1 = await fetch(`${base}/api/share/${s1.token}`, { redirect: 'manual' });
    assert(get1.status === 200, `GET /api/share returned ${get1.status}`);
    const d1 = await get1.json();
    assert(d1.title === 'Synthetic Share v1', `unexpected title ${d1.title}`);

    const imgOk = await fetch(`${base}/api/share/${s1.token}/assets/${imgFile}`);
    assert(imgOk.status === 200 && imgOk.headers.get('content-type') === 'image/png', `allowlisted asset failed: ${imgOk.status}`);

    const imgBlocked = await fetch(`${base}/api/share/${s1.token}/assets/${otherFile}`);
    assert(imgBlocked.status === 404, `unlisted asset should be 404, got ${imgBlocked.status}`);

    // 5. Manual snapshot update preserves token and reflects v2 immediately
    const pub2Res = await fetch(`${base}/api/shares/${noteId}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# Synthetic Share v2\n\nUpdated', tone: 82, updated: Date.now() }),
    });
    assert(pub2Res.status === 200, `publish v2 returned ${pub2Res.status}`);
    const { share: s2 } = await pub2Res.json();
    assert(s2.token === s1.token, 'manual update changed share token');

    const get2 = await fetch(`${base}/api/share/${s1.token}`);
    assert(get2.status === 200, `GET v2 returned ${get2.status}`);
    const d2 = await get2.json();
    assert(d2.title === 'Synthetic Share v2' && d2.tone === 82, `v2 snapshot not reflected immediately: ${JSON.stringify(d2)}`);

    // 6. Revoke immediately returns 404
    const rev = await fetch(`${base}/api/shares/${noteId}`, { method: 'DELETE', headers: auth });
    assert(rev.status === 200, `revoke returned ${rev.status}`);
    const after = await fetch(`${base}/api/share/${s1.token}`);
    assert(after.status === 404, `post-revoke should be 404, got ${after.status}`);

    console.log(JSON.stringify({
      ok: true,
      base,
      checks: [
        'zero-login /s/:token 200 HTML + noindex + no-referrer',
        'zero-login /api/share/:token 200 JSON',
        'asset allowlist 200 image/png + 404 unlisted',
        'manual snapshot update kept same token & immediately served v2',
        'revoke immediately returned 404',
      ],
    }, null, 2));
    app.quit();
  } catch (err) {
    console.error(err.message || err);
    app.exit(1);
  }
});
