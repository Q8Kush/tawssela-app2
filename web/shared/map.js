// Maps via Leaflet + OpenStreetMap (no API key). Degrades to coordinate inputs if the CDN is unreachable.
import { html, modal, toast, esc } from './ui.js';

let loading = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (loading) return loading;
  loading = new Promise((resolve) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    const timer = setTimeout(() => resolve(null), 8000);
    s.onload = () => { clearTimeout(timer); resolve(window.L); };
    s.onerror = () => { clearTimeout(timer); resolve(null); };
    document.head.appendChild(s);
  });
  return loading;
}

const tiles = (L) => L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
const emojiIcon = (L, emoji, bg = '#0F0F11') => L.divIcon({
  className: '', iconSize: [38, 38], iconAnchor: [19, 19],
  html: `<div style="width:38px;height:38px;border-radius:50%;background:${/^#[0-9a-f]{3,8}$/i.test(bg) ? bg : '#0F0F11'};display:grid;place-items:center;font-size:20px;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,.3)">${esc(emoji)}</div>`,
});

/** Render a read-only map with markers [{lat,lng,emoji,bg,label}]. Returns { update(markers) }. */
export async function showMap(el, markers, { zoom = 14 } = {}) {
  const L = await loadLeaflet();
  const valid = markers.filter((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
  if (!L || !el.isConnected) {
    el.innerHTML = `<div class="map-fallback">🗺️<br>تعذر تحميل الخريطة<br><span class="small">${valid.map((m) => `${esc(m.label || '')}: ${m.lat.toFixed(4)}, ${m.lng.toFixed(4)}`).join('<br>')}</span></div>`;
    return { update() {} };
  }
  const map = L.map(el, { zoomControl: true, attributionControl: true });
  tiles(L).addTo(map);
  let layer = L.layerGroup().addTo(map);
  const draw = (ms) => {
    layer.clearLayers();
    const pts = ms.filter((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
    pts.forEach((m) => L.marker([m.lat, m.lng], { icon: emojiIcon(L, m.emoji || '📍', m.bg) }).addTo(layer).bindTooltip(esc(m.label || '')));
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts.map((m) => [m.lat, m.lng])), { padding: [40, 40] });
    else if (pts.length) map.setView([pts[0].lat, pts[0].lng], zoom);
  };
  draw(valid);
  setTimeout(() => map.invalidateSize(), 150);
  return { update: draw, map };
}

/** Modal location picker (center pin). Resolves {lat,lng} or null. */
export function pickLocation({ lat, lng, title = 'حدد الموقع على الخريطة' }) {
  return new Promise((resolve) => {
    let result = null;
    const m = modal({
      title,
      body: html`<div class="map tall" id="pick-map"><div class="pin-center">📍</div></div>
        <div class="row" style="margin-top:.75rem"><button class="btn btn-outline btn-sm" id="pick-gps">📡 استخدم موقعي الحالي</button><span class="small muted grow" id="pick-coords"></span></div>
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
    let map = null;
    const setCoords = (c) => { current = c; coordsEl.textContent = `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`; };
    setCoords(current);
    loadLeaflet().then((L) => {
      const el = m.el.querySelector('#pick-map');
      if (!L || !el?.isConnected) {
        el.innerHTML = '<div class="map-fallback">تعذر تحميل الخريطة — أدخل الإحداثيات يدوياً</div>';
        m.el.querySelector('#pick-manual').classList.remove('hidden');
        return;
      }
      map = L.map(el).setView([lat, lng], 15);
      tiles(L).addTo(map);
      map.on('move', () => { const c = map.getCenter(); setCoords({ lat: c.lat, lng: c.lng }); });
      setTimeout(() => map.invalidateSize(), 150);
    });
    m.el.querySelector('#pick-gps').addEventListener('click', () => {
      if (!navigator.geolocation) return toast('المتصفح لا يدعم تحديد الموقع', 'error');
      navigator.geolocation.getCurrentPosition(
        (p) => { const c = { lat: p.coords.latitude, lng: p.coords.longitude }; setCoords(c); map?.setView([c.lat, c.lng], 16); },
        () => toast('تعذر الوصول إلى موقعك، تأكد من منح الإذن', 'error'),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
    m.el.querySelector('#pick-ok').addEventListener('click', () => {
      if (!map) {
        const la = Number(m.el.querySelector('#pick-lat').value), ln = Number(m.el.querySelector('#pick-lng').value);
        if (!Number.isFinite(la) || !Number.isFinite(ln)) return toast('إحداثيات غير صالحة', 'error');
        current = { lat: la, lng: ln };
      }
      result = current;
      m.close();
    });
  });
}

export const directionsUrl = (lat, lng) => `https://www.openstreetmap.org/directions?route=%3B${lat}%2C${lng}#map=15/${lat}/${lng}`;
