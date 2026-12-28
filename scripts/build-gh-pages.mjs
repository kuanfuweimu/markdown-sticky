import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const src = path.join(root, 'mobile-dist');
const out = path.join(root, 'gh-pages-dist');

if (!fs.existsSync(src)) {
  throw new Error('mobile-dist/ not found. Run `npm run build:mobile` first.');
}

function getBuildTag() {
  const envSha = (process.env.GITHUB_SHA || '').trim();
  if (envSha) return `${pkg.version}-${envSha.slice(0, 7)}`;
  try {
    const sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (sha) return `${pkg.version}-${sha}`;
  } catch {}
  return `${pkg.version}-${Date.now().toString(36)}`;
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

fs.rmSync(out, { recursive: true, force: true });
copyDir(src, out);

// Render full-bleed opaque square icons for iOS Home Screen (no transparent corners -> no black border).
const rawSvg = fs.readFileSync(path.join(root, 'design/MulaNotes_Brand_Kit/mulanotes-icon-dark.svg'), 'utf8');
const fullBleedSvg = rawSvg
  .replace(/<defs>[\s\S]*?<\/defs>/, '')
  .replace(/<rect[^>]*fill="#4C1D95"[^>]*\/>/, '<rect x="0" y="0" width="512" height="512" fill="#4C1D95"/>')
  .replace(/clip-path="url\(#tileClip\)"/, '')
  .replaceAll('y1="20.48" x2="102.91" y2="491.52"', 'y1="0" x2="102.91" y2="512"')
  .replaceAll('y1="20.48" x2="108.33" y2="491.52"', 'y1="0" x2="108.33" y2="512"');
for (const size of [180, 192, 512]) {
  const png = new Resvg(fullBleedSvg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  fs.writeFileSync(path.join(out, `icon-${size}.png`), png);
}

const ver = getBuildTag();
let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  .replaceAll('href="style.css"', `href="./style.css?v=${ver}"`)
  .replaceAll('href="/manifest.webmanifest"', `href="./manifest.webmanifest?v=${ver}"`)
  .replaceAll('href="/icon-192.png"', `href="./icon-180.png?v=${ver}"`)
  .replaceAll('href="/mobile.css"', `href="./mobile.css?v=${ver}"`)
  .replaceAll('src="dist/mobile.js"', `src="./dist/mobile.js?v=${ver}"`);
fs.writeFileSync(path.join(out, 'index.html'), html, 'utf8');

// Hide legacy Worker pairing UI on static GitHub Pages host.
fs.appendFileSync(path.join(out, 'mobile.css'), '\n#cloudPairInput{display:none!important}\n', 'utf8');

let js = fs.readFileSync(path.join(out, 'dist/mobile.js'), 'utf8')
  .replaceAll('register("/sw.js")', `register("./sw.js")`)
  .replaceAll("register('/sw.js')", `register('./sw.js')`);
fs.writeFileSync(path.join(out, 'dist/mobile.js'), js, 'utf8');

const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.webmanifest'), 'utf8'));
manifest.id = './';
manifest.start_url = './';
manifest.scope = './';
manifest.background_color = '#000000';
manifest.theme_color = '#000000';
manifest.icons = [
  { src: `./icon-192.png?v=${ver}`, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
  { src: `./icon-512.png?v=${ver}`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
];
fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const fontFiles = fs.existsSync(path.join(out, 'assets/fonts'))
  ? fs.readdirSync(path.join(out, 'assets/fonts')).sort().map(f => `./assets/fonts/${f}`)
  : [];
const sw = `const CACHE = 'mulanotes-ios-v${ver}';
const SHELL = ${JSON.stringify(['./', './index.html', `./style.css?v=${ver}`, `./mobile.css?v=${ver}`, `./dist/mobile.js?v=${ver}`, `./manifest.webmanifest?v=${ver}`, `./icon-180.png?v=${ver}`, `./icon-192.png?v=${ver}`, `./icon-512.png?v=${ver}`, ...fontFiles])};
self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const p of SHELL) {
      const res = await fetch(p, { cache: 'reload' });
      if (res.ok) await cache.put(new URL(p, self.registration.scope).href, res);
    }
  })());
});
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('mulanotes-ios-') && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  event.respondWith((async () => {
    try {
      const fresh = await fetch(event.request, { cache: 'no-cache' });
      if (fresh.ok) {
        const cache = await caches.open(CACHE);
        cache.put(event.request.url, fresh.clone()).catch(() => {});
      }
      return fresh;
    } catch {
      const cached = await (await caches.open(CACHE)).match(event.request.url);
      if (cached) return cached;
      throw new Error('Offline');
    }
  })());
});
`;
fs.writeFileSync(path.join(out, 'sw.js'), sw, 'utf8');
fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify({ version: ver, builtAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(out, '.nojekyll'), '', 'utf8');

console.log(`Built GitHub Pages mobile PWA (${ver}) -> gh-pages-dist/`);
