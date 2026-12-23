#!/usr/bin/env python3
"""Speed plumbing, run after changing imports or before a release:
 • each app's service worker precaches its whole module graph and serves static files cache-first (instant repeat
   visits and page changes), pages network-first with a short fallback;
 • each index.html gets <link rel="modulepreload"> for every module, so a first visit fetches them in parallel
   instead of one import level at a time.
Usage: python3 scripts/perf_build.py [version]   (version defaults to the one already in the service workers)"""
import re, sys, os
ROOT = os.path.join(os.path.dirname(__file__), '..', 'web')
APPS = ['customer', 'courier', 'merchant', 'admin']
IMP = re.compile(r'''(?:^|\n)\s*import\s[^'"]*?['"]((?:/|\./|\.\./)[^'"]+\.js)['"]|(?:^|\n)\s*export\s[^'"]*?\sfrom\s['"]((?:/|\./|\.\./)[^'"]+\.js)['"]''')
DYN = re.compile(r'''import\(\s*['"]((?:/|\./|\.\./)[^'"]+\.js)['"]\s*\)''')
import posixpath
def resolve(base, d):
    return d if d.startswith('/') else posixpath.normpath(posixpath.join(posixpath.dirname(base), d))

def graph(entry, dynamic=False):
    seen, todo = [], [entry]
    while todo:
        p = todo.pop(0)
        if p in seen: continue
        f = os.path.join(ROOT, p.lstrip('/'))
        if not os.path.exists(f): continue
        seen.append(p)
        src = open(f, encoding='utf-8').read()
        deps = [a or b for a, b in IMP.findall(src)] + (DYN.findall(src) if dynamic else [])
        todo += [resolve(p, d) for d in deps if resolve(p, d) not in seen]
    return seen

def css_of(html):
    return re.findall(r'<link rel="stylesheet" href="(/[^"]+\.css)"', html)

for app in APPS:
    idx = os.path.join(ROOT, app, 'index.html')
    html = open(idx, encoding='utf-8').read()
    static = graph(f'/{app}/app.js')
    allmods = graph(f'/{app}/app.js', dynamic=True)
    # modulepreload (static graph only; dynamic imports load on demand)
    pre = '\n'.join(f'  <link rel="modulepreload" href="{m}">' for m in static)
    block = f'  <!-- modulepreload:start -->\n{pre}\n  <!-- modulepreload:end -->'
    if '<!-- modulepreload:start -->' in html:
        html = re.sub(r'  <!-- modulepreload:start -->.*?<!-- modulepreload:end -->', block, html, flags=re.S)
    else:
        html = html.replace('  <script src="/shared/theme-boot.js"></script>', '  <script src="/shared/theme-boot.js"></script>\n' + block, 1)
    open(idx, 'w', encoding='utf-8').write(html)
    # service worker
    swf = os.path.join(ROOT, app, 'sw.js')
    sw = open(swf, encoding='utf-8').read()
    ver = sys.argv[1] if len(sys.argv) > 1 else re.search(r"-v(\d+)'", sw).group(1)
    pre_list = [f'/{app}/'] + css_of(html) + allmods + ['/shared/theme-boot.js', '/shared/splash.js', '/shared/zol-sound.m4a', f'/icons/{app}/icon-192.png', f'/icons/{app}/favicon.svg']
    pre_list = list(dict.fromkeys(pre_list))
    head = f'''// Service worker: static files come straight from this version's cache (instant), pages try the network first.
// A new release ships a new CACHE name: the new worker precaches everything, then old caches are removed.
const CACHE = 'tawseela-{app}-v{ver}';
const PRECACHE = {pre_list!r};
self.addEventListener('install', (e) => {{ self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).catch(() => {{}})); }});
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('tawseela-{app}') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
const STATIC = /\\.(js|css|json|svg|png|jpg|webp|woff2?|webmanifest|m4a)$/;
self.addEventListener('fetch', (e) => {{
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  if (e.request.mode !== 'navigate' && STATIC.test(url.pathname)) {{
    // cache-first: this version's files never change; a miss is fetched once and kept
    e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, {{ ignoreSearch: true }}).then((hit) => hit || fetch(e.request).then((res) => {{ if (res.ok) c.put(e.request, res.clone()); return res; }}))));
    return;
  }}
  // pages: network first (fresh HTML), saved copy if the network is slow (2.5 s) or down
  const net = fetch(e.request).then((res) => {{ if (res.ok) {{ const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/{app}/', copy)); }} return res; }});
  const saved = () => caches.match('/{app}/');
  const slow = new Promise((ok) => setTimeout(ok, 2500)).then(saved);
  e.respondWith(Promise.race([net.catch(saved), slow.then((r) => r || net)]).then((r) => r || net).catch(() => saved().then((r) => r || Response.error())));
}});
'''
    i = sw.index("self.addEventListener('push'") if "self.addEventListener('push'" in sw else len(sw)
    sw = head + '\n' + sw[i:]
    open(swf, 'w', encoding='utf-8').write(sw)
    print(app, 'modules', len(static), 'precache', len(pre_list), 'v', ver)
