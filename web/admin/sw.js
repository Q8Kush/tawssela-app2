// Service worker: static files come straight from this version's cache (instant), pages try the network first.
// A new release ships a new CACHE name: the new worker precaches everything, then old caches are removed.
const CACHE = 'tawseela-admin-v100';
const PRECACHE = ['/admin/', '/shared/styles.css', '/shared/portal.css', '/admin/office.css', '/admin/fin.css', '/admin/hub.css', '/admin/app.js', '/shared/ui.js', '/shared/api.js', '/shared/verified.js', '/shared/prefs.js', '/shared/account.js', '/admin/ai-office.js', '/admin/fin.js', '/admin/payouts.js', '/admin/storeaccounts.js', '/admin/xtable.js', '/admin/offices-page.js', '/shared/i18n.js', '/admin/office.js', '/admin/voice.js', '/shared/voice.js', '/shared/theme-boot.js', '/shared/splash.js', '/shared/zol-sound.m4a', '/icons/admin/icon-192.png', '/icons/admin/favicon.svg'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).catch(() => {})); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('tawseela-admin') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
const STATIC = /\.(js|css|json|svg|png|jpg|webp|woff2?|webmanifest|m4a)$/;
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  if (e.request.mode !== 'navigate' && STATIC.test(url.pathname)) {
    // cache-first: this version's files never change; a miss is fetched once and kept
    e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; }))));
    return;
  }
  // pages: network first (fresh HTML), saved copy if the network is slow (2.5 s) or down
  const net = fetch(e.request).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/admin/', copy)); } return res; });
  const saved = () => caches.match('/admin/');
  const slow = new Promise((ok) => setTimeout(ok, 2500)).then(saved);
  e.respondWith(Promise.race([net.catch(saved), slow.then((r) => r || net)]).then((r) => r || net).catch(() => saved().then((r) => r || Response.error())));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'زول فود', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'زول فود', {
    body: d.body || '', icon: '/icons/admin/icon-192.png', badge: '/icons/admin/badge-96.png', dir: 'rtl', lang: 'ar',
    tag: d.link || undefined, renotify: true, vibrate: [120, 60, 120], data: { url: '/admin/' + (d.link || '') },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/admin/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.includes('/admin/') && 'focus' in c) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
