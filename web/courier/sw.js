// Network-first service worker: installable app shell, works offline for static files, never caches API.
const CACHE = 'tawseela-courier-v2';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/courier/", "/courier/app.js", "/shared/styles.css", "/shared/ui.js", "/shared/api.js", "/shared/map.js", "/icons/icon-192.png", "/customer/customer.css", "/shared/portal.css"])).catch(() => {})); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('tawseela-courier') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; }).catch(() => caches.match(e.request).then((r) => r || caches.match('/courier/'))));
});
