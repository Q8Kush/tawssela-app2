// Addresses from the map: the street/neighbourhood under the pin (reverse geocoding), address search, and reading a
// location out of a Google Maps link the customer pastes. Google's Geocoding API is used when the owner adds a key
// (GOOGLE_MAPS_SERVER_KEY) — capped per day so it stays inside Google's free monthly allowance; otherwise the free
// OpenStreetMap service (Nominatim, max 1 request a second). Results are cached so the same spot is looked up once.
import { getSetting } from '../db.js';
import { bad } from './http.js';

const UA = 'ZOLFOOD/1.0 (delivery app; contact: smojahed7@gmail.com)';
const cache = new Map(); // key → { at, value }
const TTL = 7 * 86400e3;
const remember = (k, v) => { cache.set(k, { at: Date.now(), value: v }); if (cache.size > 5000) cache.delete(cache.keys().next().value); return v; };
const recall = (k) => { const c = cache.get(k); return c && Date.now() - c.at < TTL ? c.value : undefined; };

const googleKey = () => process.env.GOOGLE_MAPS_SERVER_KEY || '';
let gDay = '', gCount = 0;
/** Google requests allowed today (owner setting; default 300/day ≈ 9,000/month, under the 10,000 free a month). */
function googleAllowed() {
  if (!googleKey()) return false;
  const day = new Date().toISOString().slice(0, 10);
  if (day !== gDay) { gDay = day; gCount = 0; }
  if (gCount >= Number(getSetting('google_geocode_daily_cap', 300))) return false;
  gCount++;
  return true;
}

let lastOsm = 0;
async function osm(url) {
  const wait = lastOsm + 1100 - Date.now(); // Nominatim usage policy: at most one request a second
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOsm = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ar,en' }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`osm ${res.status}`);
  return res.json();
}
async function google(params) {
  const u = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  for (const [k, v] of Object.entries({ ...params, language: 'ar', region: 'sd', key: googleKey() })) u.searchParams.set(k, v);
  const res = await fetch(u, { signal: AbortSignal.timeout(6000) });
  const d = await res.json();
  if (d.status !== 'OK' && d.status !== 'ZERO_RESULTS') throw new Error(`google ${d.status}`);
  return d.results || [];
}

const clean = (parts) => [...new Set(parts.map((p) => String(p || '').trim()).filter((p) => p && !/^\d{4,}$/.test(p) && !/^السودان$|^Sudan$/i.test(p)))];
function fromOsm(a = {}) {
  const road = a.road || a.pedestrian || a.footway || '';
  const hood = a.neighbourhood || a.quarter || a.suburb || a.residential || a.hamlet || '';
  const city = a.city || a.town || a.village || a.county || a.state || '';
  return { line: clean([hood, road, a.house_number ? `منزل ${a.house_number}` : '']).join('، '), city, area: hood };
}
function fromGoogle(r) {
  const get = (t) => r.address_components?.find((c) => c.types.includes(t))?.long_name || '';
  const hood = get('neighborhood') || get('sublocality_level_1') || get('sublocality');
  const road = get('route');
  const city = get('locality') || get('administrative_area_level_2') || get('administrative_area_level_1');
  const line = clean([hood, road, get('street_number') ? `منزل ${get('street_number')}` : '']).join('، ');
  return { line: line || clean(String(r.formatted_address || '').split('،').slice(0, 2)).join('، '), city, area: hood };
}

/** What is at this point: { line: «الحي، الشارع», city, area, source }. Never throws (empty line on failure). */
export async function reverse(lat, lng) {
  lat = Number(lat); lng = Number(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw bad('إحداثيات غير صالحة');
  const k = `r:${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = recall(k); if (hit) return hit;
  try {
    if (googleAllowed()) {
      const [r] = await google({ latlng: `${lat},${lng}`, result_type: 'street_address|route|neighborhood|sublocality|premise' });
      if (r) return remember(k, { ...fromGoogle(r), source: 'google' });
    }
    const d = await osm(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=ar&lat=${lat}&lon=${lng}`);
    return remember(k, { ...fromOsm(d.address), source: 'osm' });
  } catch (e) {
    console.warn('[places] reverse', e.message);
    return { line: '', city: '', area: '', source: null };
  }
}

/** Search a place / street / neighbourhood near a city. */
export async function search(text, near) {
  const qtext = String(text || '').trim().slice(0, 100);
  if (qtext.length < 2) return [];
  const k = `s:${qtext}:${near ? `${near.lat.toFixed(2)},${near.lng.toFixed(2)}` : ''}`;
  const hit = recall(k); if (hit) return hit;
  try {
    if (googleAllowed()) {
      const rs = await google({ address: qtext, components: 'country:SD', ...(near ? { bounds: `${near.lat - 0.4},${near.lng - 0.4}|${near.lat + 0.4},${near.lng + 0.4}` } : {}) });
      return remember(k, rs.slice(0, 6).map((r) => ({ name: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng })));
    }
    const vb = near ? `&viewbox=${near.lng - 0.4},${near.lat + 0.4},${near.lng + 0.4},${near.lat - 0.4}` : '';
    const d = await osm(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=sd&accept-language=ar&q=${encodeURIComponent(qtext)}${vb}`);
    return remember(k, d.map((r) => ({ name: r.display_name.split('،').slice(0, 3).join('،'), lat: Number(r.lat), lng: Number(r.lon) })));
  } catch (e) {
    console.warn('[places] search', e.message);
    return [];
  }
}

/** Coordinates inside a Google Maps link (full or shortened maps.app.goo.gl). */
export function coordsInText(s) {
  const t = decodeURIComponent(String(s || ''));
  const pats = [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/, /[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/, /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/];
  for (const p of pats) { const m = t.match(p); if (m) { const lat = Number(m[1]), lng = Number(m[2]); if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }; } }
  return null;
}
export async function resolveLink(url) {
  const direct = coordsInText(url);
  if (direct) return direct;
  let u;
  try { u = new URL(String(url).trim()); } catch { throw bad('الرابط غير صالح'); }
  // Only Google Maps links are opened, over https, and every redirect must stay on Google (no other host is ever fetched).
  const GOOGLE = /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.(com|com\.sd|ae|com\.sa|com\.eg))$/;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('الصق رابط موقع من خرائط قوقل');
  if (!GOOGLE.test(u.hostname)) throw bad('الصق رابط موقع من خرائط قوقل');
  u.protocol = 'https:';
  let next = u.toString();
  for (let i = 0; i < 4; i++) { // short links redirect to the full map URL that carries the coordinates
    const res = await fetch(next, { redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6000) });
    const loc = res.headers.get('location');
    const found = coordsInText(loc || '') || coordsInText(next);
    if (found) return found;
    if (!loc) { const body = await res.text().catch(() => ''); const c = coordsInText(body.slice(0, 200000)); if (c) return c; break; }
    next = new URL(loc, next).toString();
    const nu = new URL(next);
    if (nu.protocol !== 'https:' || !GOOGLE.test(nu.hostname)) break;
  }
  throw bad('ما قدرنا نقرأ الموقع من الرابط — افتح الرابط وحدد المكان بالدبوس');
}
