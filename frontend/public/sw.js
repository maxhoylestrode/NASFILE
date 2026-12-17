/*
 * Service worker for the installable web app. Deliberately tiny:
 *  - /assets/*  (Vite's content-hashed JS/CSS/fonts): cache-first, they
 *    never change once built, so the app opens instantly.
 *  - page navigations: network-first, falling back to the last cached
 *    app shell when offline, so the installed app still opens.
 *  - everything else (the API, file downloads, presigned MinIO URLs,
 *    other origins, anything not GET): never touched, always live.
 * Your files and API responses are never stored here.
 */
const SHELL = 'silo-shell-v1';
const ASSETS = 'silo-assets-v1';
const KEEP = [SHELL, ASSETS];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add(new Request('/', { cache: 'reload' })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(ASSETS).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Keep the freshest shell for offline starts. Only the plain app
          // page: /s/:token pages carry per-link preview tags.
          if (res.ok && !url.pathname.startsWith('/s/')) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.open(SHELL).then((c) => c.match('/')).then((hit) => hit || Response.error())),
    );
  }
});
