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

/** Modal location picker (centre pin, 3D buildings for orientation). Resolves {lat,lng} or null. */
export function pickLocation({ lat, lng, title = 'حدد الموقع على الخريطة' }) {
  return new Promise((resolve) => {
    let result = null;
    const m = modal({
      title,
      body: html`<div class="map tall" id="pick-map"><div class="pin-center"><span>📍</span></div></div>
        <div class="row" style="margin-top:.75rem"><button class="btn btn-outline btn-sm" id="pick-gps">📡 استخدم موقعي الحالي</button><span class="small muted grow" id="pick-coords"></span></div>
        <p class="tiny muted" style="margin-top:.35rem">حرّك الخريطة حتى يكون الدبوس فوق المكان بالضبط. اضغط «3D» لرؤية المباني، وقرّب بإصبعين.</p>
        <div class="grid grid-2 hidden" id="pick-manual" style="margin-top:.75rem">
          <div class="field"><label>خط العرض</label><input class="input" dir="ltr" id="pick-lat" value="${lat}"></div>
          <div class="field"><label>خط الطول</label><input class="input" dir="ltr" id="pick-lng" value="${lng}"></div>
        </div>`,
      foot: html`<button class="btn btn-primary" id="pick-ok">تأكيد الموقع</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      wide: true,
      onClose: () => resolve(result),
    });
    const coordsEl = m.el.querySelector('#pick-coords');
    let current = { lat, lng };
    let mover = null; // (lat,lng) => move the map
    let ready = false;
    const setCoords = (c) => { current = c; coordsEl.textContent = `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`; };
    setCoords(current);
    const manual = (msg) => {
      const el = m.el.querySelector('#pick-map');
      if (el) el.innerHTML = `<div class="map-fallback">${esc(msg)}</div>`;
      m.el.querySelector('#pick-manual').classList.remove('hidden');
    };
    (async () => {
      const el = m.el.querySelector('#pick-map');
      const ml = await loadMapLibre();
      if (!el?.isConnected) return;
      if (ml) try {
        el.classList.add('map-gl');
        const map = newMap(ml, el, { center: [lng, lat], zoom: 16.5, pitch: 0, locate: false });
        map.on('move', () => { const c = map.getCenter(); setCoords({ lat: c.lat, lng: c.lng }); });
        mover = (c) => map.flyTo({ center: [c.lng, c.lat], zoom: 17.5, duration: 1000 });
        new ResizeObserver(() => map.resize()).observe(el);
        ready = true;
        return;
      } catch (e) { console.warn('[map] 3D picker failed, using the classic map', e); el.classList.remove('map-gl'); el.querySelectorAll('.maplibregl-canvas-container,.maplibregl-control-container').forEach((n) => n.remove()); }
      const L = await loadLeaflet();
      if (!L || !el.isConnected) return manual('تعذر تحميل الخريطة — أدخل الإحداثيات يدوياً');
      const map = L.map(el).setView([lat, lng], 16);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      map.on('move', () => { const c = map.getCenter(); setCoords({ lat: c.lat, lng: c.lng }); });
      mover = (c) => map.setView([c.lat, c.lng], 17);
      setTimeout(() => map.invalidateSize(), 150);
      ready = true;
    })();
    m.el.querySelector('#pick-gps').addEventListener('click', () => {
      if (!navigator.geolocation) return toast('المتصفح لا يدعم تحديد الموقع', 'error');
      navigator.geolocation.getCurrentPosition(
        (p) => { const c = { lat: p.coords.latitude, lng: p.coords.longitude }; setCoords(c); mover?.(c); },
        () => toast('تعذر الوصول إلى موقعك، تأكد من منح الإذن', 'error'),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
    m.el.querySelector('#pick-ok').addEventListener('click', () => {
      if (!ready) {
        const la = Number(m.el.querySelector('#pick-lat').value), ln = Number(m.el.querySelector('#pick-lng').value);
        if (!Number.isFinite(la) || !Number.isFinite(ln)) return toast('إحداثيات غير صالحة', 'error');
        current = { lat: la, lng: ln };
      }
      result = current;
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
