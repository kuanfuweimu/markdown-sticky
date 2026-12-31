const CACHE = 'mulanotes-ios-v1.25.0-af05f02';
const SHELL = ["./","./index.html","./style.css?v=1.25.0-af05f02","./mobile.css?v=1.25.0-af05f02","./dist/mobile.js?v=1.25.0-af05f02","./manifest.webmanifest?v=1.25.0-af05f02","./icon-180.png?v=1.25.0-af05f02","./icon-192.png?v=1.25.0-af05f02","./icon-512.png?v=1.25.0-af05f02","./assets/fonts/GeistMono-Variable.ttf","./assets/fonts/InterVariable.ttf","./assets/fonts/Sk-Modernist-Bold.otf","./assets/fonts/Sk-Modernist-Mono.otf","./assets/fonts/Sk-Modernist-Regular.otf"];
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
