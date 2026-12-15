import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

fs.mkdirSync('share-service/public/dist', { recursive: true });
fs.mkdirSync('share-service/lib', { recursive: true });

await build({
  entryPoints: ['src/share-entry.js'],
  bundle: true,
  format: 'iife',
  outfile: 'share-service/public/dist/share.js',
  target: 'es2022',
  minify: true,
});

await build({
  entryPoints: ['src/share-protocol.js'],
  bundle: true,
  format: 'esm',
  outfile: 'share-service/lib/protocol.js',
  target: 'es2022',
});

fs.copyFileSync('web/share.html', 'share-service/public/share.html');
fs.copyFileSync('style.css', 'share-service/public/style.css');
fs.copyFileSync('web/share.css', 'share-service/public/share.css');
fs.copyFileSync('assets/icon-192.png', 'share-service/public/icon-192.png');
fs.mkdirSync('share-service/public/assets/fonts', { recursive: true });
for (const file of fs.readdirSync('assets/fonts')) {
  fs.copyFileSync(path.join('assets/fonts', file), path.join('share-service/public/assets/fonts', file));
}

console.log('Share service built: share-service/public + share-service/lib/protocol.js');
