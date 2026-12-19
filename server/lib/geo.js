// Geospatial helpers and the delivery-fee formula.
import { config } from '../config.js';
import { getSetting, q } from '../db.js';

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
// his share of it like the rest of the fee.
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
// Distance tiers (owner settings, approved Dec 2026): a fixed charge per distance band, then a price per extra km; the
// courier's share depends on the distance. Short trips (up to 5 km) pay him 60% since 2026-12-18 (owner): 40% left him
// almost nothing after fuel. mode 'distance' keeps
// the older per-city «base + per km» formula.
export const PRICING_DEFAULTS = {
  mode: 'tiers',
  tiers: [{ upTo: 3, fee: 10000 }, { upTo: 5, fee: 15000 }, { upTo: 8, fee: 22000 }, { upTo: 12, fee: 27000 }, { upTo: 15, fee: 32000 }],
  extraPerKm: 3000,
  shares: [{ upTo: 5, pct: 60 }, { upTo: 12, pct: 50 }, { upTo: null, pct: 60 }],
};
/** The courier's share as people read it: one percent when flat, or the distance shares (e.g. «60% لحد 5 كم، 50% من 5 لحد 12 كم، 60% فوق 12 كم»). */
export function courierShareInfo() {
  const flat = Number(getSetting('courier_delivery_share_pct', 40));
  const c = pricingConfig();
  if (c.mode !== 'tiers') return { tiered: false, pct: flat, text: `${flat}%` };
  const sh = [...c.shares].sort((a, b) => (a.upTo ?? 1e9) - (b.upTo ?? 1e9));
  const text = sh.map((x, i) => `${x.pct}% ${x.upTo == null ? `فوق ${sh[i - 1]?.upTo ?? 0} كم` : `${i ? `من ${sh[i - 1].upTo} ` : ''}لحد ${x.upTo} كم`}`).join('، ');
  return { tiered: true, pct: null, text };
}

export function pricingConfig() {
  const c = getSetting('delivery_pricing', null) || {};
  return { ...PRICING_DEFAULTS, ...c, tiers: (c.tiers?.length ? c.tiers : PRICING_DEFAULTS.tiers), shares: (c.shares?.length ? c.shares : PRICING_DEFAULTS.shares) };
}
/** The delivery charge for a distance under the tier table (before busy-time pricing). */
export function tierFee(km, cfg = pricingConfig()) {
  const t = [...cfg.tiers].sort((a, b) => a.upTo - b.upTo);
  for (const x of t) if (km <= x.upTo) return x.fee;
  const last = t[t.length - 1];
  return last.fee + cfg.extraPerKm * Math.ceil(km - last.upTo);
}
/** The courier's % of the delivery charge for a trip of `km` (tiers), or the single owner setting in 'distance' mode. */
export function courierPctFor(km) {
  const cfg = pricingConfig();
  if (cfg.mode !== 'tiers') return Number(getSetting('courier_delivery_share_pct', 40));
  const sh = [...cfg.shares].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  return Number((sh.find((x) => x.upTo == null || km <= x.upTo) || sh[sh.length - 1]).pct);
}
/** Words for the AI employees and help pages: the live price list. */
export function pricingText() {
  const cfg = pricingConfig();
  if (cfg.mode !== 'tiers') return null;
  const f = (n) => Number(n).toLocaleString('en-US');
  const t = [...cfg.tiers].sort((a, b) => a.upTo - b.upTo);
  return `${t.map((x, i) => `${i ? `أكثر من ${t[i - 1].upTo} حتى ${x.upTo}` : `حتى ${x.upTo}`} كم: ${f(x.fee)} ج.س`).join('، ')}، وأكثر من ${t[t.length - 1].upTo} كم: ${f(cfg.extraPerKm)} ج.س لكل كيلو زيادة`;
}
export function deliveryFee(city, km, { surge = true } = {}) {
  const cfg = pricingConfig();
  const raw = cfg.mode === 'tiers' ? tierFee(km, cfg) : city.base_fee + city.per_km * Math.max(0, km - 2);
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

export const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
/** Day of the week in Sudan (0 = Sunday). */
export const localDay = (date = new Date()) => new Date(date.getTime() + config.timezoneOffsetHours * 3600e3).getUTCDay();
const localDate = (date = new Date()) => new Date(date.getTime() + config.timezoneOffsetHours * 3600e3).toISOString().slice(0, 10);
/** Hours for a day: the weekly schedule when set, otherwise the store's everyday hours. null = closed that day. */
export function hoursOn(store, day) {
  let w = null; try { w = store.week_hours ? JSON.parse(store.week_hours) : null; } catch { w = null; }
  const d = w?.[String(day)];
  if (!d) return { from: store.open_time, to: store.close_time };
  return d.closed ? null : { from: d.from || store.open_time, to: d.to || store.close_time };
}
/** When the store next opens, as words («بكرة 9:00», «السبت 9:00»), or ''. */
export function nextOpening(store, now = new Date()) {
  const today = localDay(now), hhmm = localHHMM(now);
  const holiday = store.closed_until && store.closed_until >= localDate(now) ? store.closed_until : null;
  for (let i = 0; i < 8; i++) {
    const day = (today + i) % 7;
    if (holiday && localDate(new Date(now.getTime() + i * 864e5)) <= holiday) continue;
    const h = hoursOn(store, day);
    if (!h) continue;
    if (i === 0 && (h.from === h.to || hhmm >= h.from)) continue;
    return `${i === 0 ? 'اليوم' : i === 1 ? 'بكرة' : DAYS_AR[day]} ${h.from}`;
  }
  return '';
}
export function storeAvailability(store, now = new Date()) {
  if (store.finance_hold || store.fine_hold || store.banned_at) return { open: false, reason: 'المتجر غير متاح مؤقتاً' };
  if (store.owner_id && q.get('SELECT 1 FROM users WHERE id = ? AND fraud_blocked_at IS NOT NULL', store.owner_id)) return { open: false, reason: 'المتجر غير متاح مؤقتاً' }; // owner blocked by the financial shield
  if (store.deposit_required) { // must keep its security deposit (lib/deposits.js)
    const need = Number(getSetting('store_deposit_amount', 0)) || 0;
    const held = need ? -q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = 'STORE_DEPOSIT' AND party_type = 'store' AND party_id = ?", store.id).b : 0;
    if (need && held < need) return { open: false, reason: 'المتجر غير متاح مؤقتاً' };
  } // daily settlement overdue (reason not shown to customers)
  if (store.op_status === 'closed') return { open: false, reason: 'المتجر مغلق حالياً' };
  if (store.closed_until && store.closed_until >= localDate(now)) {
    const n = nextOpening(store, now);
    return { open: false, reason: `${store.closed_note || 'إجازة'} — مغلق${n ? `، يفتح ${n}` : ''}`, opensAt: n };
  }
  const hhmm = localHHMM(now), day = localDay(now);
  const h = hoursOn(store, day);
  // Late-night hours that started yesterday and run past midnight still count.
  const y = hoursOn(store, (day + 6) % 7);
  const lateFromYesterday = y && y.from > y.to && hhmm < y.to;
  const openToday = !!h && (h.from === h.to || (h.from < h.to ? hhmm >= h.from && hhmm < h.to : hhmm >= h.from));
  if (!lateFromYesterday && !openToday) {
    const n = nextOpening(store, now);
    return { open: false, reason: h ? `خارج ساعات العمل${n ? ` — يفتح ${n}` : ` (${h.from} - ${h.to})`}` : `مغلق اليوم${n ? ` — يفتح ${n}` : ''}`, opensAt: n };
  }
  return { open: true, busy: store.op_status === 'busy' };
}
