import { build } from 'esbuild';
await build({ entryPoints: ['src/renderer.js'], bundle: true, format: 'iife', outfile: 'dist/renderer.js' });
await import('./build-mobile.mjs');
