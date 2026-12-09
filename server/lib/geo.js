// Geospatial helpers and the delivery-fee formula.
import { config } from '../config.js';
import { getSetting } from '../db.js';

export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Road-distance approximation: straight line × 1.3 detour factor. */
export const roadKm = (a, b) => Math.round(haversineKm(a.lat, a.lng, b.lat, b.lng) * 1.3 * 10) / 10;

/** fee = base + per_km × km beyond the first 2 km, rounded up to the nearest 50. */
// Busy-time delivery pricing (owner settings): late night, peak meal hours, and a manual surge per city (rain,
// shortages, holidays). The highest applicable rate wins; the extra goes into the delivery fee, so the courier gets
// his 40% of it like the rest of the fee.
export const SURGE_DEFAULTS = {
  night: { on: false, from: '23:00', to: '06:00', pct: 20 },
  peaks: [{ on: false, from: '13:00', to: '15:30', pct: 15, label: 'وقت الغداء' }, { on: false, from: '19:30', to: '22:30', pct: 15, label: 'وقت العشاء' }],
  manual: {}, // cityId → { pct, until (ISO), reason }
};
export function surgeConfig() {
  const c = getSetting('surge_config', null) || {};
  return { night: { ...SURGE_DEFAULTS.night, ...(c.night || {}) }, peaks: SURGE_DEFAULTS.peaks.map((p, i) => ({ ...p, ...(c.peaks?.[i] || {}) })), manual: { ...(c.manual || {}) } };
}
/** The surge in force for a city right now: { pct, reason } or null. */
export function surgeNow(cityId, now = new Date()) {
  const c = surgeConfig(), hhmm = localHHMM(now), found = [];
  const m = c.manual[String(cityId)];
  if (m && Number(m.pct) > 0 && (!m.until || Date.parse(m.until) > now.getTime())) found.push({ pct: Number(m.pct), reason: m.reason || 'طلب عالي حالياً' });
  if (c.night.on && Number(c.night.pct) > 0 && withinHours(c.night.from, c.night.to, hhmm)) found.push({ pct: Number(c.night.pct), reason: 'توصيل وقت متأخر' });
  for (const p of c.peaks) if (p.on && Number(p.pct) > 0 && withinHours(p.from, p.to, hhmm)) found.push({ pct: Number(p.pct), reason: p.label || 'وقت ذروة' });
  return found.sort((a, b) => b.pct - a.pct)[0] || null;
}
export function deliveryFee(city, km, { surge = true } = {}) {
  const raw = city.base_fee + city.per_km * Math.max(0, km - 2);
  const s = surge && city.id ? surgeNow(city.id) : null;
  return Math.ceil((raw * (1 + (s ? s.pct / 100 : 0))) / 50) * 50;
}

/** ETA in minutes = prep + travel at ~25 km/h + 5 min handling. */
export const etaMinutes = (prep, km) => Math.round(prep + (km / 25) * 60 + 5);

/** Current local time "HH:MM" in the platform time zone. */
export function localHHMM(date = new Date()) {
  const d = new Date(date.getTime() + config.timezoneOffsetHours * 3600e3);
  return d.toISOString().slice(11, 16);
}

/** Opening hours check, supports ranges that cross midnight; open === close means 24h. */
export function withinHours(open, close, now = localHHMM()) {
  if (open === close) return true;
  return open < close ? now >= open && now < close : now >= open || now < close;
}

export function storeAvailability(store) {
  if (store.finance_hold || store.fine_hold || store.banned_at) return { open: false, reason: 'المتجر غير متاح مؤقتاً' }; // daily settlement overdue (reason not shown to customers)
  if (store.op_status === 'closed') return { open: false, reason: 'المتجر مغلق حالياً' };
  if (!withinHours(store.open_time, store.close_time)) return { open: false, reason: `خارج ساعات العمل (${store.open_time} - ${store.close_time})` };
  return { open: true, busy: store.op_status === 'busy' };
}
