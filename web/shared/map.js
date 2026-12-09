// Maps: modern vector maps (MapLibre GL + OpenFreeMap — free, no API key, no usage limits) with 3D buildings,
// tilt/rotate, smooth zoom and Arabic labels. Falls back to the classic Leaflet/OSM raster map when WebGL or the
// CDN is unavailable, and to coordinates when nothing loads. Turn-by-turn navigation opens Google Maps (free URLs).
import { html, modal, toast, esc } from './ui.js';

const ML_VER = '5.24.0';
// Our own copies first (installed at build time), the public CDN only as a fallback.
const ML = [
  { js: '/vendor/maplibre-gl.js', css: '/vendor/maplibre-gl.css', rtl: '/vendor/mapbox-gl-rtl-text.js' },
  { js: `https://unpkg.com/maplibre-gl@${ML_VER}/dist/maplibre-gl.js`, css: `https://unpkg.com/maplibre-gl@${ML_VER}/dist/maplibre-gl.css`, rtl: 'https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js' },
];
const LF = [
  { js: '/vendor/leaflet/leaflet.js', css: '/vendor/leaflet/leaflet.css' },
  { js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' },
];
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const KHARTOUM = [32.5599, 15.5007];

// ---------------- loaders ----------------
function loadScript(src, css) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = src;
    const timer = setTimeout(() => { s.remove(); resolve(false); }, 12000);
    s.onload = () => {
      clearTimeout(timer);
      if (css && !document.querySelector(`link[href="${css}"]`)) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = css; document.head.appendChild(l); }
      resolve(true);
    };
    s.onerror = () => { clearTimeout(timer); s.remove(); resolve(false); };
    document.head.appendChild(s);
  });
}
/** Try each source in order until one loads and defines the global. */
async function loadFirst(sources, globalName) {
  for (const src of sources) {
    if (window[globalName]) return src;
    if ((await loadScript(src.js, src.css)) && window[globalName]) return src;
  }
  return window[globalName] ? sources[0] : null;
}
function webglOk() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}
let mlLoading = null;
export function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (!webglOk()) return Promise.resolve(null);
  mlLoading ||= loadFirst(ML, 'maplibregl').then((src) => {
    const ml = src ? window.maplibregl : null;
    if (ml) { try { ml.setRTLTextPlugin(src.rtl, true)?.catch?.(() => {}); } catch { /* already set */ } } // Arabic shaping
    return ml;
  });
  return mlLoading;
}
let lfLoading = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  lfLoading ||= loadFirst(LF, 'L').then((src) => (src ? window.L : null));
  return lfLoading;
}

// ---------------- styling ----------------
/** Arabic first everywhere a name is shown (falls back to the local, then the default name). */
function arabicLabels(map) {
  const name = ['coalesce', ['get', 'name:ar'], ['get', 'name:nonlatin'], ['get', 'name'], ['get', 'name_en']];
  for (const layer of map.getStyle().layers || []) {
    if (layer.type !== 'symbol') continue;
    const tf = map.getLayoutProperty(layer.id, 'text-field');
    if (!tf || /"ref"/.test(JSON.stringify(tf))) continue; // keep road numbers
    try { map.setLayoutProperty(layer.id, 'text-field', name); } catch { /* layer without text */ }
  }
  // warmer, Google-like 3D buildings
  if (map.getLayer('building-3d')) {
    try {
      map.setPaintProperty('building-3d', 'fill-extrusion-color', ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 0], 0, '#efe9e1', 20, '#e4ddd3', 60, '#d6cfc5']);
      map.setPaintProperty('building-3d', 'fill-extrusion-opacity', 0.9);
    } catch { /* style changed */ }
  }
}
const brandHex = () => (getComputedStyle(document.documentElement).getPropertyValue('--orange').trim() || '#881337');
function markerEl(emoji, bg = '#0F0F11', label = '') {
  if (bg === 'brand') bg = brandHex();
  const el = document.createElement('div');
  el.className = 'tw-marker';
  el.style.setProperty('--bg', /^#[0-9a-f]{3,8}$/i.test(bg) ? bg : '#0F0F11');
  el.textContent = emoji || '📍';
  if (label) el.title = label;
  return el;
}
/** A small control: 3D ⇄ 2D (tilt + rotate) and «my location». */
class ViewControl {
  constructor(opts = {}) { this.opts = opts; }
  onAdd(map) {
    this.map = map;
    const box = document.createElement('div');
    box.className = 'maplibregl-ctrl maplibregl-ctrl-group tw-ctrl';
    const b3 = document.createElement('button');
    b3.type = 'button'; b3.className = 'tw-3d'; b3.title = 'عرض ثلاثي الأبعاد';
    const sync = () => { b3.textContent = map.getPitch() > 5 ? '2D' : '3D'; };
    b3.addEventListener('click', () => {
      const flat = map.getPitch() > 5;
      map.easeTo({ pitch: flat ? 0 : 60, bearing: flat ? 0 : -20, zoom: flat ? map.getZoom() : Math.max(map.getZoom(), 16), duration: 900 });
    });
    map.on('pitchend', sync); sync();
    box.appendChild(b3);
    if (this.opts.locate !== false && navigator.geolocation) {
      const bl = document.createElement('button');
      bl.type = 'button'; bl.className = 'tw-loc'; bl.title = 'موقعي'; bl.textContent = '◎';
      bl.addEventListener('click', () => navigator.geolocation.getCurrentPosition(
        (p) => { const c = [p.coords.longitude, p.coords.latitude]; map.flyTo({ center: c, zoom: 17, duration: 1200 }); this.opts.onLocate?.(c); },
        () => toast('تعذر الوصول إلى موقعك، تأكد من منح الإذن', 'error'),
        { enableHighAccuracy: true, timeout: 10000 },
      ));
      box.appendChild(bl);
    }
    this.box = box;
    return box;
  }
  onRemove() { this.box?.remove(); }
}
function newMap(ml, el, { center, zoom, pitch = 0, bearing = 0, interactive = true, onLocate, locate } = {}) {
  const map = new ml.Map({
    container: el, style: STYLE, center, zoom, pitch, bearing, maxPitch: 75,
    attributionControl: { compact: true }, cooperativeGestures: false, interactive,
  });
  map.addControl(new ml.NavigationControl({ visualizePitch: true, showZoom: true, showCompass: true }), 'top-left');
  map.addControl(new ViewControl({ onLocate, locate }), 'top-left');
  map.on('style.load', () => arabicLabels(map));
  map.on('error', (e) => { if (/Failed to fetch|AJAX|NetworkError/i.test(String(e?.error?.message || ''))) console.warn('[map]', e.error.message); });
  return map;
}
const routeLine = (pts) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map((m) => [m.lng, m.lat]) } });

// ---------------- public API ----------------
/**
 * Read-only map with markers [{lat,lng,emoji,bg,label}] — 3D buildings, tilt/rotate, Arabic labels.
 * Returns { update(markers), map }. Markers move smoothly on update; the camera re-fits only when the set changes.
 */
export async function showMap(el, markers, opts = {}) {
  try { return await glShowMap(el, markers, opts); } catch (e) {
    console.warn('[map] 3D map failed, using the classic map', e);
    if (!el?.isConnected) return { update() {} };
    el.innerHTML = ''; el.classList.remove('map-gl');
    try { return await leafletShowMap(el, markers, { zoom: opts.zoom || 15 }); } catch { return { update() {} }; }
  }
}
async function glShowMap(el, markers, { zoom = 15, pitch = 45 } = {}) {
  const valid = (ms) => ms.filter((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
  const pts0 = valid(markers);
  const ml = await loadMapLibre();
  if (!el.isConnected) return { update() {} };
  if (!ml) return leafletShowMap(el, markers, { zoom });
  el.classList.add('map-gl');
  const map = newMap(ml, el, { center: pts0[0] ? [pts0[0].lng, pts0[0].lat] : KHARTOUM, zoom, pitch, bearing: pitch ? -15 : 0, locate: false });
  const handles = [];
  let lastKey = '';
  const fit = (pts) => {
    if (pts.length > 1) {
      const b = new ml.LngLatBounds();
      pts.forEach((m) => b.extend([m.lng, m.lat]));
      map.fitBounds(b, { padding: 60, maxZoom: 16.5, pitch, bearing: pitch ? -15 : 0, duration: 800 });
    } else if (pts.length) map.easeTo({ center: [pts[0].lng, pts[0].lat], zoom, duration: 600 });
  };
  const draw = (ms) => {
    const pts = valid(ms);
    while (handles.length > pts.length) handles.pop().remove();
    pts.forEach((m, i) => {
      if (handles[i]) { handles[i].setLngLat([m.lng, m.lat]); const e = handles[i].getElement(); if (e.textContent !== (m.emoji || '📍')) e.textContent = m.emoji || '📍'; }
      else {
        const mk = new ml.Marker({ element: markerEl(m.emoji, m.bg, m.label), anchor: 'center' }).setLngLat([m.lng, m.lat]);
        if (m.label) mk.setPopup(new ml.Popup({ offset: 22, closeButton: false }).setText(String(m.label)));
        mk.addTo(map); handles[i] = mk;
      }
    });
    const src = map.getSource && map.getSource('tw-route');
    if (src) src.setData(routeLine(pts.length > 1 ? pts : []));
    const key = pts.map((m) => m.emoji).join('|');
    if (key !== lastKey) { lastKey = key; fit(pts); }
  };
  map.on('load', () => {
    map.addSource('tw-route', { type: 'geojson', data: routeLine([]) });
    map.addLayer({ id: 'tw-route', type: 'line', source: 'tw-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': brandHex(), 'line-width': 4, 'line-opacity': 0.85, 'line-dasharray': [1.5, 1.5] } });
    draw(markers);
  });
  draw(markers);
  new ResizeObserver(() => map.resize()).observe(el);
  return { update: draw, map };
}

// ---------------- Google Maps (when the owner adds a browser key; free monthly allowance) ----------------
let keyP = null;
const mapsKey = () => (keyP ||= fetch('/api/meta').then((r) => r.json()).then((m) => m.googleMapsKey || '').catch(() => ''));
let gLoading = null;
function loadGoogle(key) {
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  gLoading ||= new Promise((resolve) => {
    const cb = `__twg${Date.now()}`;
    const t = setTimeout(() => resolve(null), 12000);
    window[cb] = () => { clearTimeout(t); resolve(window.google?.maps || null); };
    const sc = document.createElement('script');
    sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&language=ar&region=SD&callback=${cb}&loading=async`;
    sc.async = true;
    sc.onerror = () => { clearTimeout(t); resolve(null); };
    document.head.appendChild(sc);
  });
  return gLoading;
}

/** What is under the pin, as words («الحي، الشارع»). */
export async function addressAt(lat, lng) {
  try { const r = await fetch(`/api/geo/reverse?lat=${lat}&lng=${lng}`); return r.ok ? await r.json() : null; } catch { return null; }
}

/**
 * Modal location picker: centre pin on Google Maps (with the owner's key) or the free vector map, place search,
 * «paste a Google Maps link», current location, and the street/neighbourhood under the pin filled in automatically.
 * Resolves { lat, lng, address, city } or null.
 */
export function pickLocation({ lat, lng, title = 'حدد الموقع على الخريطة', cityId = null }) {
  return new Promise((resolve) => {
    let result = null;
    const m = modal({
      title,
      body: html`<div class="pick-search"><input class="input" id="pick-q" placeholder="🔍 ابحث عن حي، شارع، أو مكان معروف" autocomplete="off"><div class="pick-results" id="pick-res" hidden></div></div>
        <div class="map tall" id="pick-map" style="margin-top:.6rem"><div class="pin-center"><span>📍</span></div></div>
        <div class="pick-addr" id="pick-addr">📍 <span>جاري تحديد العنوان…</span></div>
        <div class="row wrap" style="margin-top:.6rem;gap:.4rem"><button class="btn btn-outline btn-sm" id="pick-gps">📡 موقعي الحالي</button><button class="btn btn-outline btn-sm" id="pick-link">🔗 لصق رابط من قوقل ماب</button></div>
        <div class="row hidden" id="pick-linkrow" style="margin-top:.5rem;gap:.4rem"><input class="input grow" id="pick-url" dir="ltr" placeholder="https://maps.app.goo.gl/…"><button class="btn btn-primary btn-sm" id="pick-go">تم</button></div>
        <p class="tiny muted" style="margin-top:.4rem">حرّك الخريطة لحد ما الدبوس يكون فوق البيت بالضبط. العنوان بيتكتب تلقائياً، وإنت بس تضيف رقم العمارة أو لونها.</p>
        <div class="grid grid-2 hidden" id="pick-manual" style="margin-top:.75rem">
          <div class="field"><label>خط العرض</label><input class="input" dir="ltr" id="pick-lat" value="${lat}"></div>
          <div class="field"><label>خط الطول</label><input class="input" dir="ltr" id="pick-lng" value="${lng}"></div>
        </div>`,
      foot: html`<button class="btn btn-primary" id="pick-ok">تأكيد الموقع</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      wide: true,
      onClose: () => resolve(result),
    });
    const $m = (s) => m.el.querySelector(s);
    const addrEl = $m('#pick-addr span');
    let current = { lat, lng }, addr = { line: '', city: '' };
    let mover = null, ready = false, timer = null, seq = 0;
    const lookup = () => {
      clearTimeout(timer);
      addrEl.textContent = 'جاري تحديد العنوان…';
      timer = setTimeout(async () => {
        const my = ++seq, c = { ...current };
        const r = await addressAt(c.lat, c.lng);
        if (my !== seq || !m.el.isConnected) return;
        addr = r || { line: '', city: '' };
        addrEl.textContent = addr.line ? `${addr.line}${addr.city ? `، ${addr.city}` : ''}` : 'ما لقينا اسم للمكان ده — اكتب الحي والشارع في التفاصيل';
      }, 700);
    };
    const setCoords = (c, look = true) => { current = { lat: c.lat, lng: c.lng }; if (look) lookup(); };
    const go = (c) => { setCoords(c); mover?.(c); $m('#pick-lat').value = c.lat; $m('#pick-lng').value = c.lng; };
    const manual = (msg) => {
      const el = $m('#pick-map');
      if (el) el.innerHTML = `<div class="map-fallback">${esc(msg)}</div>`;
      $m('#pick-manual').classList.remove('hidden');
    };
    lookup();
    (async () => {
      const el = $m('#pick-map');
      const key = await mapsKey();
      const gm = key ? await loadGoogle(key) : null;
      if (!el?.isConnected) return;
      if (gm) try {
        el.classList.add('map-google');
        const holder = document.createElement('div'); holder.style.cssText = 'position:absolute;inset:0'; el.prepend(holder);
        const map = new gm.Map(holder, { center: { lat, lng }, zoom: 17, mapTypeId: 'roadmap', gestureHandling: 'greedy', clickableIcons: false, streetViewControl: false, fullscreenControl: false,
          mapTypeControl: true, mapTypeControlOptions: { mapTypeIds: ['roadmap', 'hybrid'], position: gm.ControlPosition.TOP_LEFT } });
        map.addListener('idle', () => { const c = map.getCenter(); if (Math.abs(c.lat() - current.lat) > 1e-6 || Math.abs(c.lng() - current.lng) > 1e-6) setCoords({ lat: c.lat(), lng: c.lng() }); });
        mover = (c) => { map.panTo(c); map.setZoom(18); };
        ready = true;
        return;
      } catch (e) { console.warn('[map] google picker failed', e); el.classList.remove('map-google'); }
      const ml = await loadMapLibre();
      if (!el.isConnected) return;
      if (ml) try {
        el.classList.add('map-gl');
        const map = newMap(ml, el, { center: [lng, lat], zoom: 16.5, pitch: 0, locate: false });
        map.on('moveend', () => { const c = map.getCenter(); setCoords({ lat: c.lat, lng: c.lng }); });
        mover = (c) => map.flyTo({ center: [c.lng, c.lat], zoom: 17.5, duration: 1000 });
        new ResizeObserver(() => map.resize()).observe(el);
        ready = true;
        return;
      } catch (e) { console.warn('[map] 3D picker failed, using the classic map', e); el.classList.remove('map-gl'); el.querySelectorAll('.maplibregl-canvas-container,.maplibregl-control-container').forEach((n) => n.remove()); }
      const L = await loadLeaflet();
      if (!L || !el.isConnected) return manual('تعذر تحميل الخريطة — أدخل الإحداثيات يدوياً');
      const map = L.map(el).setView([lat, lng], 16);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      map.on('moveend', () => { const c = map.getCenter(); setCoords({ lat: c.lat, lng: c.lng }); });
      mover = (c) => map.setView([c.lat, c.lng], 17);
      setTimeout(() => map.invalidateSize(), 150);
      ready = true;
    })();
    // place search
    const res = $m('#pick-res');
    let sTimer = null;
    $m('#pick-q').addEventListener('input', (e) => {
      clearTimeout(sTimer);
      const t = e.target.value.trim();
      if (t.length < 2) { res.hidden = true; return; }
      sTimer = setTimeout(async () => {
        try {
          const r = await (await fetch(`/api/geo/search?q=${encodeURIComponent(t)}${cityId ? `&cityId=${cityId}` : ''}`)).json();
          res.innerHTML = r.results?.length ? r.results.map((x, i) => `<button type="button" data-i="${i}">📍 ${esc(x.name)}</button>`).join('') : '<div class="tiny muted" style="padding:.5rem">ما في نتائج — جرّب اسم الحي أو حرّك الخريطة</div>';
          res.hidden = false;
          res.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => { const x = r.results[Number(b.dataset.i)]; res.hidden = true; $m('#pick-q').value = x.name; go({ lat: x.lat, lng: x.lng }); }));
        } catch { res.hidden = true; }
      }, 450);
    });
    // Google Maps link
    $m('#pick-link').addEventListener('click', async () => {
      $m('#pick-linkrow').classList.remove('hidden');
      try { const t = await navigator.clipboard?.readText?.(); if (t && /google|goo\.gl|^-?\d+\.\d+\s*,/.test(t)) $m('#pick-url').value = t; } catch { /* no clipboard permission */ }
      $m('#pick-url').focus();
    });
    $m('#pick-go').addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const r = await fetch('/api/geo/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: $m('#pick-url').value }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'الرابط غير صالح');
        go(d); $m('#pick-linkrow').classList.add('hidden'); toast('تم تحديد الموقع من الرابط ✓', 'success');
      } catch (er) { toast(er.message, 'error'); } finally { btn.disabled = false; }
    });
    $m('#pick-gps').addEventListener('click', () => {
      if (!navigator.geolocation) return toast('المتصفح لا يدعم تحديد الموقع', 'error');
      navigator.geolocation.getCurrentPosition(
        (p) => go({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => toast('تعذر الوصول إلى موقعك، تأكد من منح الإذن', 'error'),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
    $m('#pick-ok').addEventListener('click', () => {
      if (!ready) {
        const la = Number($m('#pick-lat').value), ln = Number($m('#pick-lng').value);
        if (!Number.isFinite(la) || !Number.isFinite(ln)) return toast('إحداثيات غير صالحة', 'error');
        current = { lat: la, lng: ln };
      }
      result = { ...current, address: addr.line || '', city: addr.city || '' };
      m.close();
    });
  });
}

// ---------------- classic fallback (no WebGL) ----------------
async function leafletShowMap(el, markers, { zoom }) {
  const L = await loadLeaflet();
  const valid = markers.filter((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
  if (!L || !el.isConnected) {
    el.innerHTML = `<div class="map-fallback">🗺️<br>تعذر تحميل الخريطة<br><span class="small">${valid.map((m) => `${esc(m.label || '')}: ${m.lat.toFixed(4)}, ${m.lng.toFixed(4)}`).join('<br>')}</span></div>`;
    return { update() {} };
  }
  const map = L.map(el, { zoomControl: true, attributionControl: true });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const icon = (emoji, bg) => L.divIcon({ className: '', iconSize: [38, 38], iconAnchor: [19, 19], html: markerEl(emoji, bg).outerHTML });
  const draw = (ms) => {
    layer.clearLayers();
    const pts = ms.filter((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
    pts.forEach((m) => L.marker([m.lat, m.lng], { icon: icon(m.emoji || '📍', m.bg) }).addTo(layer).bindTooltip(esc(m.label || '')));
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts.map((m) => [m.lat, m.lng])), { padding: [40, 40] });
    else if (pts.length) map.setView([pts[0].lat, pts[0].lng], zoom);
  };
  draw(valid);
  setTimeout(() => map.invalidateSize(), 150);
  return { update: draw, map };
}

// ---------------- navigation (opens the Google Maps app / site — free, no key) ----------------
export const directionsUrl = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${Number(lat)},${Number(lng)}&travelmode=driving`;
export const placeUrl = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lng)}`;
