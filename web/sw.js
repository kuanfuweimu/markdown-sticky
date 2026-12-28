const CACHE = 'markdown-sticky-__VERSION__';
const SHELL = [
  '/', '/index.html', '/style.css', '/mobile.css', '/dist/mobile.js', '/manifest.webmanifest',
  '/icon-192.png', '/icon-512.png',
  '/assets/fonts/GeistMono-Variable.ttf', '/assets/fonts/InterVariable.ttf',
  '/assets/fonts/Sk-Modernist-Bold.otf', '/assets/fonts/Sk-Modernist-Mono.otf', '/assets/fonts/Sk-Modernist-Regular.otf',
];
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  // Never cache a redirected login screen as the app shell.
  for (const path of SHELL) {
    const response = await fetch(path, { redirect: 'error', credentials: 'same-origin', cache: 'reload' });
    if (!response.ok) throw Error('Offline install incomplete');
    await cache.put(path, response);
  }
})()));
// Updates activate after the old app closes, protecting unfinished edits.
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('markdown-sticky-') && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match(url.pathname);
    return cached || fetch(event.request);
  })());
});
