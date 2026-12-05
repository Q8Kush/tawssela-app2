// Network-first service worker: installable app shell, works offline for static files, never caches API.
const CACHE = 'tawseela-courier-v34';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/courier/", "/courier/app.js", "/shared/styles.css", "/shared/theme-boot.js", "/shared/prefs.js", "/shared/i18n.js", "/shared/ui.js", "/shared/api.js", "/shared/map.js", "/icons/icon-192.png", "/customer/customer.css", "/shared/portal.css"])).catch(() => {})); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('tawseela-courier') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Network first, but on a slow connection (no answer within 3.5 s) serve the saved copy; the network answer
  // still lands in the cache for next time.
  const net = fetch(e.request).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; });
  const saved = () => caches.match(e.request).then((r) => r || (e.request.mode === 'navigate' ? caches.match('/courier/') : undefined));
  const slow = new Promise((ok) => setTimeout(ok, 3500)).then(saved);
  e.respondWith(Promise.race([net.catch(saved), slow.then((r) => r || net)]).then((r) => r || net).catch(() => saved().then((r) => r || Response.error())));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'زول فود', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'زول فود', {
    body: d.body || '', icon: '/icons/courier/icon-192.png', badge: '/icons/courier/badge-96.png', dir: 'rtl', lang: 'ar',
    tag: d.link || undefined, renotify: true, vibrate: [120, 60, 120], data: { url: '/courier/' + (d.link || '') },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/courier/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.includes('/courier/') && 'focus' in c) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
