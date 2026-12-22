// Primero la red (para que las actualizaciones lleguen solas); sin conexión, la copia guardada.
const CACHE = 'saccarascan-v1';
const ASSETS = ['./', 'index.html', 'app.js', 'core.js', 'identity.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // La cuenta y el plan nunca se guardan en caché.
  if (e.request.method !== 'GET' || /^\/(api|\.netlify)\//.test(url.pathname)) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
