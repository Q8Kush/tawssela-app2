// Geospatial helpers and the delivery-fee formula.
import { config } from '../config.js';

export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Road-distance approximation: straight line × 1.3 detour factor. */
export const roadKm = (a, b) => Math.round(haversineKm(a.lat, a.lng, b.lat, b.lng) * 1.3 * 10) / 10;

/** fee = base + per_km × km beyond the first 2 km, rounded up to the nearest 50. */
export function deliveryFee(city, km) {
  const raw = city.base_fee + city.per_km * Math.max(0, km - 2);
  return Math.ceil(raw / 50) * 50;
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
