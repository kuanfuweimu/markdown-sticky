import { build } from 'esbuild';
await build({ entryPoints: ['src/renderer.js','src/schedule.js','src/workspace.js'], bundle: true, format: 'iife', outdir: 'dist' });
await import('./build-mobile.mjs');
await import('./build-share.mjs');
