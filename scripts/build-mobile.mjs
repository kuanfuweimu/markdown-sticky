import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
const version = JSON.parse(fs.readFileSync('package.json')).version;
fs.mkdirSync('mobile-dist/dist', { recursive: true });
fs.mkdirSync('dist/server', { recursive: true });
fs.mkdirSync('dist/.openai', { recursive: true });
await build({ entryPoints: ['src/browser-entry.js'], bundle: true, format: 'iife', outfile: 'mobile-dist/dist/mobile.js', target: 'es2022', minify: true });
await build({ entryPoints: ['src/share-entry.js'], bundle: true, format: 'iife', outfile: 'mobile-dist/dist/share.js', target: 'es2022', minify: true });
let html = fs.readFileSync('index.html', 'utf8')
  .replace('width=device-width, initial-scale=1', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
  .replace("img-src 'self' data: note-asset:; connect-src 'none'", "img-src 'self' data: blob:; connect-src 'self' https://api.github.com https://mulanotes-share.vercel.app https://notes.kuanfuweimu.com")
  .replace('<title>MulaNotes</title>', '<title>MulaNotes</title><meta name="theme-color" content="#000000"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon-192.png"><link rel="stylesheet" href="/mobile.css">')
  .replace('src="dist/renderer.js"', 'src="dist/mobile.js"')
  .replace(/<button id="maximize"[^>]*>[\s\S]*?<\/button>/, '')
  .replace('<span class="formatTools">', '<span class="formatTools"><button data-format="outdent" title="Outdent" aria-label="Outdent">⇤</button><button data-format="indent" title="Indent" aria-label="Indent">⇥</button>')
  .replace('<button data-format="task" title="To-do list">☑</button></span>', '<button data-format="task" title="To-do list">☑</button><button id="insertImage" class="toolIcon" title="Insert image" aria-label="Insert image"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 16-5-5-6 6-2-2-5 4"/></svg></button></span>')
  .replace('<p>Closing a window keeps its content;', '<p><strong>Mobile.</strong> Use the bottom bar to switch between Notes, Board (Kanban &amp; Pages), and Calendar. Use the toolbar to indent lists or insert images from your device. Drag the mind map to pan, pinch or use + / − to zoom. Open Cloud sync under ⋯ to connect your private GitHub repository for automatic sync.</p><p>Closing a window keeps its content;');
if (!html.includes('data-format="indent"') || !html.includes('data-format="outdent"') || !html.includes('id="insertImage"') || html.includes('id="maximize"')) {
  throw Error('Unexpected mobile toolbar');
}
fs.writeFileSync('mobile-dist/index.html', html);
fs.copyFileSync('style.css', 'mobile-dist/style.css'); fs.copyFileSync('web/mobile.css', 'mobile-dist/mobile.css');
fs.copyFileSync('web/share.html', 'mobile-dist/share.html'); fs.copyFileSync('web/share.css', 'mobile-dist/share.css');
for (const name of ['icon-192.png', 'icon-512.png']) fs.copyFileSync('assets/' + name, 'mobile-dist/' + name);
fs.mkdirSync('mobile-dist/assets/fonts', { recursive: true });
for (const file of fs.readdirSync('assets/fonts')) fs.copyFileSync(path.join('assets/fonts', file), path.join('mobile-dist/assets/fonts', file));
fs.writeFileSync('mobile-dist/manifest.webmanifest', JSON.stringify({ id: '/', name: 'MulaNotes', short_name: 'MulaNotes', start_url: '/', scope: '/', display: 'standalone', background_color: '#000000', theme_color: '#000000', icons: [192, 512].map(size => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })) }));
fs.writeFileSync('mobile-dist/sw.js', fs.readFileSync('web/sw.js', 'utf8').replace('__VERSION__', version));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.otf': 'font/otf', '.ttf': 'font/ttf' };
const assets = {};
function walk(dir) { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, f.name); if (f.isDirectory()) walk(full); else assets['/' + path.relative('mobile-dist', full).replaceAll('\\', '/')] = { type: types[path.extname(f.name)], body: fs.readFileSync(full).toString('base64') }; } }
walk('mobile-dist');
await build({ stdin: { contents: `import {createWorker} from './cloud/worker.js'; export default createWorker(${JSON.stringify(assets)});`, resolveDir: process.cwd(), sourcefile: 'cloud-entry.js' }, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, outfile: 'dist/server/index.js' });
fs.copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json');
console.log(`Mobile ${version}: ${Object.keys(assets).length} shell assets, shared Tiptap editor, private sync Worker`);
