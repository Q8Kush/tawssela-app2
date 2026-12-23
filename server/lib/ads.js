// Store promotion ("روّج متجرك"): three ways for a store to be seen more, combined in one system.
//
// 1) Packages (fixed weekly price):
//    silver   → "⭐ مميز" badge + top of its section (restaurants / pharmacies / supermarkets)
//    gold     → silver + the "مميز في زول فود" row on the home page
//    platinum → gold + a banner in the home slider + one promotional notification to the city's customers
// 2) Slots (booked by week, limited per city, position 1 costs more than position 5):
//    banner (home slider) · home_featured (home featured row) · section_top (top of the store's section)
// 3) Performance ("ادفع على النتيجة"): free placement in the "مقترح لك" row and a boost in listings; the store pays a
//    percentage of the items value ONLY for delivered orders that came from the ad — added to its weekly statement.
//
// Paid campaigns are paid by bank transfer to Tawseela (transfer number + receipt) and go live only after an
// administrator confirms the payment and the banner content. Activation/expiry run on the Khartoum calendar.
// Every placement is clearly labelled for customers ("مميز" / "إعلان").
import { q, tx, getSetting, setSetting } from '../db.js';
import { config } from '../config.js';
import { bad, conflict, notFound } from './http.js';
import { notify } from './events.js';
import { postAdCampaignPaid, postJournal } from './ledger.js';
import { refUsed, assertFreshRef } from './payref.js';

export const PACKAGES = {
  silver: { ar: 'الباقة الفضية', icon: '🥉', placements: ['section_top'], perks: ['شارة «⭐ مميز» على متجرك', 'ظهور في أعلى قسمك'] },
  gold: { ar: 'الباقة الذهبية', icon: '🥈', placements: ['section_top', 'home_featured'], perks: ['كل مزايا الفضية', 'ظهور في صف «مميز في زول فود» بالصفحة الرئيسية'] },
  platinum: { ar: 'الباقة البلاتينية', icon: '🥇', placements: ['section_top', 'home_featured', 'banner'], perks: ['كل مزايا الذهبية', 'بانر إعلاني في واجهة التطبيق', 'إشعار ترويجي واحد لعملاء مدينتك', '🛡️ شارة «متجر موثّق» هدية لمدة شهر — مع الاشتراك الشهري فقط (ما مشمولة في الأسبوعي)'] },
};
// Every place is per section (owner, Dec 2026): restaurants, pharmacies and supermarkets each have their own page with
// their own 5 top banners, 5 middle banners and featured row — a store books the places of its own section.
export const PER_VERTICAL = ['banner', 'banner_mid', 'home_featured', 'section_top'];
export const PLACEMENTS = {
  banner: { ar: 'بانر أعلى صفحة قسمك', icon: '🖼️' },
  banner_mid: { ar: 'بانر وسط صفحة قسمك', icon: '🎞️' },
  home_featured: { ar: 'صف «مميز» في قسمك', icon: '⭐' },
  section_top: { ar: 'أعلى قسم متجرك', icon: '🔝' },
};
export const STATUS_AR = {
  submitted: 'بانتظار تأكيد الدفع', renewal_due: 'فاتورة تجديد — بانتظار الدفع', scheduled: 'مدفوع — يبدأ قريباً', active: 'نشط', paused: 'موقوف مؤقتاً',
  rejected: 'مرفوض', expired: 'منتهي', cancelled: 'ملغي',
};
/** Each kind of store sees promotions in its own words (a pharmacy is never offered «fast food» banners). */
export const WORDS = {
  restaurant: { store: 'مطعمك', storeOf: 'المطعم', section: 'قسم المطاعم', badge: 'مطعم موثّق', themes: ['orange', 'black', 'sudanese', 'fastfood'], titleEx: 'خصم 20% على كل الوجبات', subEx: 'لفترة محدودة — اطلب الآن', items: 'الوجبات' },
  pharmacy: { store: 'صيدليتك', storeOf: 'الصيدلية', section: 'قسم الصيدليات', badge: 'صيدلية موثّقة', themes: ['pharmacy', 'orange', 'black'], titleEx: 'أدويتك توصلك لحد البيت', subEx: 'صيدلي مرخّص — اطلب الآن', items: 'الأدوية والمنتجات' },
  beauty: { store: 'متجرك', storeOf: 'المتجر', section: 'قسم صحة وجمال', badge: 'متجر موثّق', themes: ['orange', 'black'], titleEx: 'خصم 15% على العطور والمكياج', subEx: 'منتجات أصلية — توصيل لحد البيت', items: 'المنتجات' },
  fashion: { store: 'متجرك', storeOf: 'المتجر', section: 'قسم الأزياء', badge: 'متجر موثّق', themes: ['orange', 'black'], titleEx: 'تشكيلة العيد وصلت', subEx: 'مقاسات وألوان كتيرة — اطلب الآن', items: 'المنتجات' },
  supermarket: { store: 'متجرك', storeOf: 'المتجر', section: 'قسم السوبر ماركت', badge: 'سوبر ماركت موثّق', themes: ['supermarket', 'orange', 'black'], titleEx: 'عروض الأسبوع على المواد الغذائية', subEx: 'خضار وفواكه طازجة — اطلب الآن', items: 'المنتجات' },
};
export const wordsFor = (vertical) => WORDS[vertical] || WORDS.supermarket;
/** Package perks / placement names in the store's own words. */
export const localize = (text, vertical) => { const w = wordsFor(vertical); return String(text).replace('أعلى قسمك', `أعلى ${w.section}`).replace('قسم متجرك', w.section).replace('«متجر موثّق»', `«${w.badge}»`).replace('على متجرك', `على ${w.store}`).replace('مدينتك', 'مدينتك'); };

export const KIND_AR = { package: 'باقة', slot: 'حجز مساحة', performance: 'ادفع على النتيجة', badge: 'شارة متجر موثّق' };
export const MONTH_PLANS = [1, 3, 6]; // monthly subscriptions: 1, 3 or 6 months (30 days each)
export const THEMES = ['orange', 'black', 'sudanese', 'fastfood', 'pharmacy', 'supermarket'];
const LIVE = ['submitted', 'renewal_due', 'scheduled', 'active', 'paused']; // statuses that hold capacity
const SHOWN = ['active'];

// Prices are set by the owner directly in Sudanese pounds (sdg). Older configs priced in dollars × a reference rate are
// converted once (v3); a dollar price sent to the API is still accepted and converted at the saved rate.
// (History: prices were set in US dollars and shown in pounds at the owner's reference exchange rate — the pound moves fast, so one
// number keeps every price current). Campaigns already booked keep the price they were sold at.
const DEFAULTS = {
  enabled: false, // paid packages + slots (owner turns on after setting prices)
  rate: 11000, // pounds per dollar (reference)
  round: 5000, // pound prices rounded to the nearest…
  usd: { packages: { silver: 5, gold: 12, platinum: 25 }, slots: { banner: 15, banner_mid: 13, home_featured: 9, section_top: 5 }, badge: 3 }, // per week (badge: per month)
  // Monthly subscriptions: cheaper than week-by-week, more off for 3 / 6 months; the price is locked (no season uplift).
  subscription: { monthOff: 10, m3Off: 15, m6Off: 20, renewDays: 5, graceDays: 3 },
  // Seasons: weekly bookings cost more in busy periods (the highest rule that touches the week applies).
  seasons: [
    { id: 'ramadan27', name: 'رمضان', from: '2027-02-08', to: '2027-03-09', pct: 30, on: true },
    { id: 'fitr27', name: 'عيد الفطر', from: '2027-03-10', to: '2027-03-14', pct: 50, on: true },
    { id: 'adha27', name: 'عيد الأضحى', from: '2027-05-15', to: '2027-05-20', pct: 50, on: true },
  ],
  payday: { on: true, days: 7, pct: 20 }, // the first days of every month (salaries)
  packages: { silver: 55000, gold: 130000, platinum: 275000 }, // derived from sdg
  sdg: { packages: { silver: 55000, gold: 130000, platinum: 275000 }, slots: { banner: 165000, banner_mid: 145000, home_featured: 100000, section_top: 55000 }, badge: 35000 },
  slots: { banner: { capacity: 5, price: 165000 }, banner_mid: { capacity: 5, price: 145000 }, home_featured: { capacity: 6, price: 100000 }, section_top: { capacity: 5, price: 55000 } },
  launch: { pct: 50, days: 30, from: null }, // launch discount: starts the day paid promotions are first switched on
  positionStep: 15, // each lower position is 15% cheaper (floor 50%)
  cityFactors: {}, // { [cityId]: 1.5 } — prices × factor in that city
  maxWeeks: 12,
  performance: { enabled: false, pct: 7, autoApprove: true, homeMax: 8 },
};

export const today = () => new Date(Date.now() + config.timezoneOffsetHours * 3600e3).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Pounds for a dollar price at the reference rate, rounded to an easy number. */
export const toSdg = (usd, rate, round) => { const r = Math.max(100, Number(round) || 5000); return Math.max(r, Math.round((Number(usd) * Number(rate)) / r) * r); };
export function adsConfig() {
  let c = getSetting('ads_config', null) || {};
  if (!(Number(c.v) >= 2)) { // pricing v2: dollar prices + reference rate, middle banner strip, 5 places at the top of each section
    c = { ...c, v: 2, performance: { ...(c.performance || {}), pct: Number(c.performance?.pct) && Number(c.performance.pct) !== 5 ? Number(c.performance.pct) : 7 }, slots: { ...(c.slots || {}), section_top: { ...(c.slots?.section_top || {}), capacity: Math.max(5, Number(c.slots?.section_top?.capacity) || 0) } } };
    setSetting('ads_config', c);
  }
  const rate = Number(c.rate) || DEFAULTS.rate, round = Number(c.round) || DEFAULTS.round;
  const usd = { packages: { ...DEFAULTS.usd.packages, ...(c.usd?.packages || {}) }, slots: { ...DEFAULTS.usd.slots, ...(c.usd?.slots || {}) }, badge: Number(c.usd?.badge) > 0 ? Number(c.usd.badge) : DEFAULTS.usd.badge };
  if (c.v === 2) { // pricing v3: the owner types pound prices; keep today's prices exactly as they are
    c = { ...c, v: 3, sdg: {
      packages: Object.fromEntries(Object.keys(DEFAULTS.packages).map((k) => [k, toSdg(usd.packages[k], rate, round)])),
      slots: Object.fromEntries(Object.keys(DEFAULTS.slots).map((k) => [k, toSdg(usd.slots[k], rate, round)])), badge: toSdg(usd.badge, rate, round) } };
    setSetting('ads_config', c);
  }
  const sdg = { packages: { ...DEFAULTS.sdg.packages, ...(c.sdg?.packages || {}) }, slots: { ...DEFAULTS.sdg.slots, ...(c.sdg?.slots || {}) }, badge: Number(c.sdg?.badge) > 0 ? Number(c.sdg.badge) : DEFAULTS.sdg.badge };
  return {
    ...DEFAULTS, ...c, rate, round, usd, sdg,
    packages: { ...sdg.packages },
    slots: Object.fromEntries(Object.keys(DEFAULTS.slots).map((k) => [k, { capacity: Number(c.slots?.[k]?.capacity) || DEFAULTS.slots[k].capacity, price: sdg.slots[k] }])),
    performance: { ...DEFAULTS.performance, ...(c.performance || {}) },
    cityFactors: { ...(c.cityFactors || {}) },
    launch: { ...DEFAULTS.launch, ...(c.launch || {}) },
    subscription: { ...DEFAULTS.subscription, ...(c.subscription || {}) },
    seasons: Array.isArray(c.seasons) ? c.seasons : DEFAULTS.seasons,
    payday: { ...DEFAULTS.payday, ...(c.payday || {}) },
    badgeMonth: sdg.badge,
  };
}
/** The launch discount, if it applies today: { pct, until } (until = last discounted day). */
export function launchOffer(c = adsConfig()) {
  const l = c.launch;
  if (!c.enabled || !l?.from || !(Number(l.pct) > 0) || !(Number(l.days) > 0)) return null;
  const until = addDays(l.from, Number(l.days) - 1);
  return today() <= until ? { pct: Number(l.pct), until } : null;
}
/** Drop null/undefined (fields the owner did not send) so they never overwrite saved values. */
const clean = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, clean(x)])) : o);
export function setAdsConfig(next0) {
  const next = clean(next0);
  const cur = adsConfig();
  const merged = {
    ...cur, ...next,
    v: 3,
    usd: { packages: { ...cur.usd.packages, ...(next.usd?.packages || {}) }, slots: { ...cur.usd.slots, ...(next.usd?.slots || {}) }, badge: next.usd?.badge ?? cur.usd.badge },
    sdg: (() => { // pound prices typed by the owner; a dollar price (API) is converted at the saved rate
      const r = Number(next.rate) || cur.rate, rd = Number(next.round) || cur.round, conv = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, x]) => [k, toSdg(x, r, rd)]));
      return { packages: { ...cur.sdg.packages, ...conv(next.usd?.packages), ...(next.sdg?.packages || {}) }, slots: { ...cur.sdg.slots, ...conv(next.usd?.slots), ...(next.sdg?.slots || {}) },
        badge: next.sdg?.badge ?? (next.usd?.badge ? toSdg(next.usd.badge, r, rd) : cur.sdg.badge) };
    })(),
    subscription: { ...cur.subscription, ...(next.subscription || {}) },
    payday: { ...cur.payday, ...(next.payday || {}) },
    seasons: Array.isArray(next0?.seasons) ? next0.seasons.map((x, i) => ({ id: String(x.id || `s${Date.now()}${i}`).slice(0, 30), name: String(x.name || '').trim().slice(0, 30), from: x.from, to: x.to, pct: Math.max(0, Math.min(200, Number(x.pct) || 0)), on: x.on !== false }))
      .filter((x) => x.name && /^\d{4}-\d{2}-\d{2}$/.test(x.from) && /^\d{4}-\d{2}-\d{2}$/.test(x.to) && x.from <= x.to) : cur.seasons,
    slots: Object.fromEntries(Object.keys(cur.slots).map((k) => [k, { capacity: next.slots?.[k]?.capacity ?? cur.slots[k].capacity }])),
    performance: { ...cur.performance, ...(next.performance || {}) },
    launch: { ...cur.launch, ...(next.launch || {}) },
    cityFactors: next.cityFactors ? Object.fromEntries(Object.entries(next.cityFactors).filter(([, f]) => Number(f) > 0 && Number(f) !== 1).map(([k, f]) => [k, Number(f)])) : cur.cityFactors,
  };
  if (merged.enabled && !merged.launch.from) merged.launch.from = today(); // the launch month starts when promotions open
  if (next.launch?.restart) merged.launch.from = merged.enabled ? today() : null;
  delete merged.launch.restart;
  delete merged.badgeMonth;
  setSetting('ads_config', merged);
  return adsConfig();
}
/** Tawseela's bank account for promotion payments (the same account as registration fees). */
export const adsBank = () => { const b = getSetting('store_reg_bank', null); return b?.accountNo ? b : null; };

const cityFactor = (c, cityId) => Number(c.cityFactors[cityId] || 1);
const posFactor = (c, position) => Math.max(0.5, 1 - (Math.max(1, position) - 1) * (c.positionStep / 100));
const round100 = (n) => Math.round(n / 100) * 100;

/** Weekly price after city factor and position; the launch discount applies unless full = true. */
export function weeklyPrice({ kind, pkg, placement, position = 1 }, cityId, c = adsConfig(), full = false) {
  const off = full ? null : launchOffer(c);
  const k = off ? 1 - off.pct / 100 : 1;
  if (kind === 'package') return round100(c.packages[pkg] * cityFactor(c, cityId) * k);
  if (kind === 'slot') return round100(c.slots[placement].price * posFactor(c, position) * cityFactor(c, cityId) * k);
  return 0;
}

/** The season rule for one day: the highest of the owner's seasons and the payday days, or null. */
export function seasonOn(day, c = adsConfig()) {
  let best = null;
  for (const x of c.seasons) if (x.on && x.from <= day && day <= x.to && Number(x.pct) > 0 && (!best || x.pct > best.pct)) best = { name: x.name, pct: Number(x.pct) };
  const p = c.payday;
  if (p?.on && Number(p.pct) > 0 && Number(day.slice(8, 10)) <= Number(p.days) && (!best || p.pct > best.pct)) best = { name: 'أول الشهر (المرتبات)', pct: Number(p.pct) };
  return best;
}
/** The season for a booked week (the highest rule touching any of its 7 days). */
export function seasonOfWeek(from, c = adsConfig()) {
  let best = null;
  for (let i = 0; i < 7; i++) { const x = seasonOn(addDays(from, i), c); if (x && (!best || x.pct > best.pct)) best = x; }
  return best;
}
const seasonal = (price, season) => (season ? round100(price * (1 + season.pct / 100)) : price);
/** Discount for a subscription length (1 month is already cheaper than 4 separate weeks). */
export const subscriptionOff = (months, c = adsConfig(), badge = false) => (months >= 6 ? c.subscription.m6Off : months >= 3 ? c.subscription.m3Off : badge ? 0 : c.subscription.monthOff);
/** Price of a monthly subscription (package or verified badge) for N months, launch discount included unless full. */
export function subscriptionPrice({ kind, pkg }, months, cityId, c = adsConfig(), full = false) {
  const off = full ? null : launchOffer(c);
  const k = (off ? 1 - off.pct / 100 : 1) * (1 - subscriptionOff(months, c, kind === 'badge') / 100);
  const monthly = kind === 'badge' ? c.badgeMonth : c.packages[pkg] * 4 * cityFactor(c, cityId);
  return round100(monthly * months * k);
}

/** Placements a campaign occupies. */
const placementsOf = (cmp) => (cmp.kind === 'package' ? PACKAGES[cmp.package].placements : cmp.kind === 'slot' ? [cmp.placement] : []);

/** Campaigns that overlap [from, to] in a city and hold capacity in a placement (section_top is per vertical). */
function holders(cityId, placement, from, to, vertical, excludeId = 0) {
  return q.all(`SELECT a.*, s.vertical FROM ad_campaigns a JOIN stores s ON s.id = a.store_id
    WHERE a.city_id = ? AND a.status IN (${LIVE.map(() => '?').join(',')}) AND a.kind IN ('package','slot') AND a.id <> ?
      AND a.starts_at <= ? AND (a.ends_at >= ? OR (a.auto_renew = 1 AND a.months > 0 AND a.status IN ('scheduled','active','paused')
        AND date(a.ends_at, '+' || (a.months * 30) || ' days') >= ? AND NOT EXISTS (SELECT 1 FROM ad_campaigns r WHERE r.renewal_of = a.id AND r.status NOT IN ('cancelled','rejected'))))`, cityId, ...LIVE, excludeId, to, from, from)
    .filter((a) => placementsOf(a).includes(placement) && (!PER_VERTICAL.includes(placement) || a.vertical === vertical));
}

/** Week-by-week availability for a placement (slots booking calendar). */
export function availability(store, placement, weeks = 8) {
  const c = adsConfig();
  const cap = c.slots[placement].capacity;
  const start = today();
  const out = [];
  for (let w = 0; w < weeks; w++) {
    const from = addDays(start, w * 7), to = addDays(from, 6);
    const hs = holders(store.city_id, placement, from, to, store.vertical);
    const taken = new Set(hs.filter((h) => h.kind === 'slot').map((h) => h.position));
    const full = hs.length >= cap;
    const mineAny = hs.some((h) => h.store_id === store.id); // the store already holds this placement this week (slot or package)
    const season = seasonOfWeek(from, c);
    out.push({ from, to, used: hs.length, capacity: cap, mine: mineAny, season,
      positions: Array.from({ length: cap }, (_, i) => ({ position: i + 1, free: !full && !mineAny && !taken.has(i + 1), mine: hs.some((h) => h.store_id === store.id && h.position === i + 1), price: seasonal(weeklyPrice({ kind: 'slot', placement, position: i + 1 }, store.city_id, c), season) })) });
  }
  return { placement, capacity: cap, weeks: out };
}

function assertCapacity(store, cmp) {
  const c = adsConfig();
  for (const p of placementsOf(cmp)) {
    const hs = holders(store.city_id, p, cmp.starts_at, cmp.ends_at, store.vertical);
    if (hs.length >= c.slots[p].capacity) throw conflict(`${PLACEMENTS[p].ar}: المساحات محجوزة بالكامل في هذه الفترة — جرّب تاريخاً آخر`);
    if (cmp.kind === 'slot' && hs.some((h) => h.kind === 'slot' && h.position === cmp.position)) throw conflict(`المركز ${cmp.position} محجوز في هذه الفترة — اختر مركزاً آخر`);
    if (hs.some((h) => h.store_id === store.id)) throw conflict('عندك حملة في نفس المكان والفترة');
  }
}

/** Price a request without saving (shown to the merchant before paying). */
export function quoteCampaign(store, input) {
  const c = adsConfig();
  if (!c.enabled) throw bad('الباقات وحجز المساحات غير متاحة حالياً');
  if (input.kind === 'package' && !PACKAGES[input.package]) throw bad('اختر باقة');
  if (input.kind === 'slot' && !PLACEMENTS[input.placement]) throw bad('اختر المساحة');
  if (!['package', 'slot', 'badge'].includes(input.kind)) throw bad('نوع غير معروف');
  const months = input.kind === 'badge' ? Number(input.months) || 1 : input.kind === 'package' ? Number(input.months) || 0 : 0;
  if (months && !MONTH_PLANS.includes(months)) throw bad('الاشتراك 1 أو 3 أو 6 شهور');
  const weeks = months ? months * 4 : Math.round(Number(input.weeks) || 1);
  if (!months && (weeks < 1 || weeks > c.maxWeeks)) throw bad(`المدة من أسبوع إلى ${c.maxWeeks} أسبوع`);
  const position = input.kind === 'slot' ? Math.round(Number(input.position) || 1) : null;
  if (input.kind === 'slot' && (position < 1 || position > c.slots[input.placement].capacity)) throw bad('مركز غير صحيح');
  const starts = input.startsAt || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(starts) || starts < today()) throw bad('تاريخ البداية لا يمكن أن يكون في الماضي');
  if (starts > addDays(today(), 120)) throw bad('الحجز متاح حتى 4 أشهر مقدماً');
  const cmp = { kind: input.kind, package: input.kind === 'package' ? input.package : null, placement: input.kind === 'slot' ? input.placement : null, position, weeks, months,
    auto_renew: months ? (input.autoRenew === false ? 0 : 1) : 0, starts_at: starts, ends_at: addDays(starts, months ? months * 30 - 1 : weeks * 7 - 1) };
  const needsBanner = cmp.kind === 'package' ? cmp.package === 'platinum' : ['banner', 'banner_mid'].includes(cmp.placement);
  if (months) { // subscription: locked monthly price, no season uplift
    const price = subscriptionPrice({ kind: cmp.kind, pkg: cmp.package }, months, store.city_id, c);
    return { ...cmp, monthPrice: Math.round(price / months / 100) * 100, fullPrice: subscriptionPrice({ kind: cmp.kind, pkg: cmp.package }, months, store.city_id, c, true), off: subscriptionOff(months, c, cmp.kind === 'badge'), price, seasons: [], needsBanner };
  }
  const week = weeklyPrice({ kind: cmp.kind, pkg: cmp.package, placement: cmp.placement, position }, store.city_id, c);
  const perWeek = Array.from({ length: weeks }, (_, i) => { const from = addDays(starts, i * 7); const season = seasonOfWeek(from, c); return { from, season, price: seasonal(week, season) }; });
  const seasons = perWeek.filter((w) => w.season).map((w) => ({ from: w.from, ...w.season }));
  return { ...cmp, weekPrice: week, price: perWeek.reduce((t, w) => t + w.price, 0), seasons, needsBanner };
}

/** Banner text: no links, phone numbers or e-mails (orders must go through the app; also blocks phishing). */
export function assertCleanBannerText(...texts) {
  for (const t of texts) {
    const x = String(t || '');
    if (/(https?:|www\.|\.com|\.net|\.sd\b|@|wa\.me|t\.me)/i.test(x)) throw bad('نص البانر لا يقبل روابط أو بريد إلكتروني');
    if (/(\+?\d[\d\s-]{7,}\d)|([٠-٩][٠-٩\s-]{7,}[٠-٩])/.test(x)) throw bad('نص البانر لا يقبل أرقام هواتف — العملاء يطلبون من التطبيق مباشرة');
  }
}
/** A transfer number already used for another payment (promotion, registration fee or order) is refused. */
export function assertRefUnused(ref, { exceptCampaign = 0, by = null } = {}) {
  assertFreshRef(ref, { exceptCampaign, by });
}

/** Merchant books a package or slot and sends the payment receipt. */
export function createPaidCampaign(store, input, { ref, receiptFile }) {
  if (store.approval_status !== 'approved') throw bad('متجرك لازم يكون معتمد قبل الترويج');
  return tx(() => {
    const qt = quoteCampaign(store, input);
    if (qt.kind === 'badge') {
      assertNoBadge(store, qt);
      if (store.rating_count >= 5 && store.rating_sum / store.rating_count < 3.5) throw bad('التوثيق يحتاج تقييم 3.5 ⭐ أو أكثر — حسّن خدمتك وارجع اطلبه');
    }
    else assertCapacity(store, qt);
    if (qt.needsBanner && String(input.bannerTitle || '').trim().length < 3) throw bad('اكتب عنوان البانر');
    if (qt.price > 0 && (!ref || !receiptFile)) throw bad('أرفق رقم عملية التحويل وصورة الإيصال');
    if (qt.needsBanner) assertCleanBannerText(input.bannerTitle, input.bannerSubtitle);
    if (qt.price > 0) assertRefUnused(ref);
    const id = Number(q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, package, placement, position, weeks, months, auto_renew, starts_at, ends_at, price, status,
        pay_ref, pay_receipt, submitted_at, banner_title, banner_subtitle, banner_theme, banner_image)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'submitted', ?,?, datetime('now'), ?,?,?,?)`,
    store.id, store.city_id, qt.kind, qt.package, qt.placement, qt.position, qt.weeks, qt.months, qt.auto_renew, qt.starts_at, qt.ends_at, qt.price,
    ref || null, receiptFile || null, qt.needsBanner ? String(input.bannerTitle).trim().slice(0, 40) : '', qt.needsBanner ? String(input.bannerSubtitle || '').trim().slice(0, 70) : '',
    THEMES.includes(input.bannerTheme) ? input.bannerTheme : 'orange', qt.needsBanner && input.bannerUseCover ? (store.cover || '') : '').lastInsertRowid);
    return getCampaign(id);
  });
}

/** Last day of the store's current badge (gift or paid), so a subscription can start right after it. */
export const badgeUntil = (storeId) => q.get(`SELECT MAX(ends_at) AS d FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND status IN ('submitted','renewal_due','scheduled','active','paused') AND ends_at >= ?`, storeId, today())?.d || null;
function assertNoBadge(store, cmp) {
  if (q.get(`SELECT 1 FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND status IN (${LIVE.map(() => '?').join(',')}) AND starts_at <= ? AND ends_at >= ?`, store.id, ...LIVE, cmp.ends_at, cmp.starts_at)) {
    throw conflict('متجرك عنده شارة توثيق (أو طلب توثيق) في نفس الفترة');
  }
}

/** Merchant pays a renewal invoice (transfer number + receipt) — it then waits for the admin like any payment. */
export function payRenewal(store, id, { ref, receiptFile }) {
  const a = q.get('SELECT * FROM ad_campaigns WHERE id = ? AND store_id = ?', id, store.id);
  if (!a) throw notFound('الفاتورة غير موجودة');
  if (a.status !== 'renewal_due') throw conflict('لا توجد فاتورة تجديد بانتظار الدفع');
  if (!ref || !receiptFile) throw bad('أرفق رقم عملية التحويل وصورة الإيصال');
  assertRefUnused(ref, { exceptCampaign: a.id });
  q.run("UPDATE ad_campaigns SET status = 'submitted', pay_ref = ?, pay_receipt = ?, submitted_at = datetime('now') WHERE id = ?", ref, receiptFile, a.id);
  return getCampaign(a.id);
}
/** Merchant switches automatic renewal of a subscription on or off (off also drops an unpaid renewal invoice). */
export function setAutoRenew(store, id, on) {
  const a = q.get('SELECT * FROM ad_campaigns WHERE id = ? AND store_id = ?', id, store.id);
  if (!a || !(a.months > 0)) throw notFound('الاشتراك غير موجود');
  q.run('UPDATE ad_campaigns SET auto_renew = ? WHERE id = ?', on ? 1 : 0, a.id);
  if (!on) q.run("UPDATE ad_campaigns SET status = 'cancelled', note = 'ألغى المتجر التجديد التلقائي' WHERE renewal_of = ? AND status = 'renewal_due'", a.id);
  return getCampaign(a.id);
}

/** Merchant turns pay-on-results on (or off). */
export function setPerformance(store, on) {
  const c = adsConfig();
  const cur = q.get("SELECT * FROM ad_campaigns WHERE store_id = ? AND kind = 'performance' AND status IN ('submitted','active','paused') ORDER BY id DESC LIMIT 1", store.id);
  if (!on) {
    if (!cur) throw conflict('خدمة «ادفع على النتيجة» غير مفعلة عندك');
    q.run("UPDATE ad_campaigns SET status = 'cancelled', ends_at = ? WHERE id = ?", today(), cur.id);
    return getCampaign(cur.id);
  }
  if (!c.performance.enabled) throw bad('خدمة «ادفع على النتيجة» غير متاحة حالياً');
  if (store.approval_status !== 'approved') throw bad('متجرك لازم يكون معتمد قبل الترويج');
  if (cur) throw conflict('الخدمة مفعلة عندك مسبقاً');
  const status = c.performance.autoApprove ? 'active' : 'submitted';
  const id = Number(q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, weeks, starts_at, ends_at, price, pct, status, submitted_at)
    VALUES (?,?, 'performance', 0, ?, '9999-12-31', 0, ?, ?, datetime('now'))`, store.id, store.city_id, today(), c.performance.pct, status).lastInsertRowid);
  return getCampaign(id);
}

/** Merchant cancels a campaign that has not been approved yet. */
export function cancelByMerchant(store, id) {
  const a = q.get('SELECT * FROM ad_campaigns WHERE id = ? AND store_id = ?', id, store.id);
  if (!a) throw notFound('الحملة غير موجودة');
  if (a.kind === 'performance') return setPerformance(store, false);
  if (!['submitted', 'renewal_due'].includes(a.status)) throw conflict('لا يمكن إلغاء حملة بعد تأكيد دفعها — تواصل مع الإدارة');
  q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE id = ?", id);
  if (a.renewal_of) q.run('UPDATE ad_campaigns SET auto_renew = 0 WHERE id = ?', a.renewal_of);
  return getCampaign(id);
}

/** Administrator decision: approve (payment arrived + content OK), reject (reason), free (owner: no payment), pause, resume, cancel. */
export function decideCampaign(id, action, actorId, note = '') {
  const a = q.get('SELECT * FROM ad_campaigns WHERE id = ?', id);
  if (!a) throw notFound('الحملة غير موجودة');
  const startStatus = () => (a.starts_at <= today() ? 'active' : 'scheduled');
  if (action === 'approve' || action === 'free') {
    if (a.status !== 'submitted') throw conflict('الحملة ليست بانتظار التأكيد');
    if (a.kind !== 'performance' && a.ends_at < today()) throw conflict('انتهت فترة الحملة قبل تأكيدها — اطلب من المتجر حجزاً جديداً');
    tx(() => {
      q.run("UPDATE ad_campaigns SET status = ?, decided_at = datetime('now'), decided_by = ?, note = ?, price = CASE WHEN ? = 'free' THEN 0 ELSE price END WHERE id = ?",
        startStatus(), actorId, note || (action === 'free' ? 'تفعيل مجاني من الإدارة' : null), action, id);
      if (action === 'approve') postAdCampaignPaid(q.get('SELECT * FROM ad_campaigns WHERE id = ?', id), actorId); // paid campaign → ad revenue in the ledger
      if (a.kind === 'package' && a.package === 'platinum' && a.months > 0) giftBadge(a, actorId); // the badge comes only with the monthly platinum subscription, never the weekly one
    });
  } else if (action === 'reject') {
    if (a.status !== 'submitted') throw conflict('الحملة ليست بانتظار التأكيد');
    if (String(note).trim().length < 3) throw bad('اكتب سبب الرفض');
    q.run("UPDATE ad_campaigns SET status = 'rejected', decided_at = datetime('now'), decided_by = ?, note = ? WHERE id = ?", actorId, note.trim(), id);
  } else if (action === 'pause') {
    if (!['active', 'scheduled'].includes(a.status)) throw conflict('الحملة غير نشطة');
    q.run("UPDATE ad_campaigns SET status = 'paused', note = ? WHERE id = ?", note || a.note, id);
  } else if (action === 'resume') {
    if (a.status !== 'paused') throw conflict('الحملة ليست موقوفة');
    q.run('UPDATE ad_campaigns SET status = ? WHERE id = ?', a.ends_at < today() ? 'expired' : startStatus(), id);
  } else if (action === 'cancel') {
    if (a.status === 'renewal_due' && String(note).trim().length >= 3) { q.run("UPDATE ad_campaigns SET status = 'cancelled', note = ? WHERE id = ?", note.trim(), id); verifiedCache = null; return getCampaign(id); }
    if (!LIVE.includes(a.status)) throw conflict('الحملة منتهية أصلاً');
    if (String(note).trim().length < 3) throw bad('اكتب سبب الإلغاء');
    q.run("UPDATE ad_campaigns SET status = 'cancelled', note = ? WHERE id = ?", note.trim(), id);
  } else throw bad('إجراء غير معروف');
  verifiedCache = null;
  return getCampaign(id);
}

/** The MONTHLY platinum subscription includes the verified badge free for one month (30 days from the campaign start);
 *  platinum bought by the week has no badge. Skipped when the store
 *  already has a badge (paid or gift) covering that start. After the month the store subscribes to the badge itself. */
export const GIFT_DAYS = 30;
function giftBadge(a, actorId) {
  const ends = addDays(a.starts_at, GIFT_DAYS - 1);
  if (q.get(`SELECT 1 FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND status IN (${LIVE.map(() => '?').join(',')}) AND starts_at <= ? AND ends_at >= ?`, a.store_id, ...LIVE, a.starts_at, a.starts_at)) return null;
  const id = Number(q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, weeks, months, auto_renew, gift_of, starts_at, ends_at, price, status, submitted_at, decided_at, decided_by, note)
    VALUES (?,?, 'badge', 4, 1, 0, ?, ?, ?, 0, ?, datetime('now'), datetime('now'), ?, 'هدية مع الباقة البلاتينية')`,
  a.store_id, a.city_id, a.id, a.starts_at, ends, a.starts_at <= today() ? 'active' : 'scheduled', actorId).lastInsertRowid);
  verifiedCache = null;
  return id;
}

/** Daily lifecycle: start scheduled campaigns, expire finished ones, remind stores before the end, send platinum pushes. */
export function adsHousekeeping() {
  const d = today();
  const started = q.all("SELECT id FROM ad_campaigns WHERE status = 'scheduled' AND starts_at <= ?", d);
  if (started.length) q.run("UPDATE ad_campaigns SET status = 'active' WHERE status = 'scheduled' AND starts_at <= ?", d);
  // Subscriptions: a renewal invoice a few days before the end (the place stays reserved for the store), and unpaid
  // invoices are dropped after a short grace period so the place goes back to other stores.
  const sc = adsConfig().subscription;
  for (const a of q.all(`SELECT a.*, s.owner_id, s.city_id AS scity, s.approval_status FROM ad_campaigns a JOIN stores s ON s.id = a.store_id
      WHERE a.months > 0 AND a.auto_renew = 1 AND a.status IN ('scheduled','active','paused') AND a.ends_at <= ?
        AND NOT EXISTS (SELECT 1 FROM ad_campaigns r WHERE r.renewal_of = a.id)`, addDays(d, Number(sc.renewDays) || 5))) {
    if (a.approval_status !== 'approved') continue;
    const price = subscriptionPrice({ kind: a.kind, pkg: a.package }, a.months, a.scity);
    const starts = addDays(a.ends_at, 1);
    q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, package, placement, position, weeks, months, auto_renew, renewal_of, starts_at, ends_at, price, status, submitted_at,
        banner_title, banner_subtitle, banner_theme, banner_image) VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?, 'renewal_due', datetime('now'), ?,?,?,?)`,
    a.store_id, a.city_id, a.kind, a.package, a.placement, a.position, a.weeks, a.months, a.id, starts, addDays(starts, a.months * 30 - 1), price,
    a.banner_title, a.banner_subtitle, a.banner_theme, a.banner_image);
    notify(a.owner_id, a.kind === 'badge' ? 'تجديد شارة «متجر موثّق» 🛡️' : 'فاتورة تجديد اشتراكك 🔁', `${price.toLocaleString('en-US')} ج.س — ادفع قبل ${a.ends_at} عشان تحافظ على ${a.kind === 'badge' ? 'الشارة' : 'مكانك'}`, '#/promote');
  }
  for (const a of q.all(`SELECT a.id, a.renewal_of, a.kind, s.owner_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status = 'renewal_due' AND a.starts_at < ?`, addDays(d, -(Number(sc.graceDays) || 3) + 1))) {
    q.run("UPDATE ad_campaigns SET status = 'cancelled', note = 'انتهت مهلة دفع التجديد' WHERE id = ?", a.id);
    notify(a.owner_id, 'انتهت مهلة التجديد', a.kind === 'badge' ? 'شارة «متجر موثّق» اتوقفت — تقدر تطلبها من جديد من «روّج متجرك»' : 'مكانك الإعلاني رجع متاح للمتاجر التانية — تقدر تشترك من جديد', '#/promote');
  }
  for (const a of q.all("SELECT a.id, a.store_id, a.kind, a.gift_of, a.auto_renew, s.owner_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status IN ('active','paused','scheduled') AND a.ends_at < ?", d)) {
    q.run("UPDATE ad_campaigns SET status = 'expired' WHERE id = ?", a.id);
    const continues = q.get("SELECT 1 FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND status IN ('scheduled','active') AND starts_at <= ? AND ends_at >= ?", a.store_id, d, d);
    if (a.kind === 'badge' && continues) continue; // the store already subscribed to the badge after the gift month
    if (a.kind === 'badge') notify(a.owner_id, 'انتهت شارة «متجر موثّق» 🛡️', a.gift_of ? 'شهر الهدية مع الباقة البلاتينية انتهى — اشترك في التوثيق عشان الشارة ترجع جنب اسم متجرك' : 'اشترك من جديد عشان الشارة ترجع جنب اسم متجرك', '#/promote?tab=verified');
    else notify(a.owner_id, 'انتهت حملة الترويج', 'شوف نتائج حملتك واحجز حملة جديدة من «روّج متجرك»', '#/promote');
  }
  for (const a of q.all("SELECT a.id, a.store_id, a.kind, a.gift_of, s.owner_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status = 'active' AND a.kind <> 'performance' AND a.ends_at = ? AND a.reminded_at IS NULL", addDays(d, 2))) {
    q.run("UPDATE ad_campaigns SET reminded_at = datetime('now') WHERE id = ?", a.id);
    if (a.kind === 'badge' && a.gift_of) {
      if (!q.get("SELECT 1 FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND id <> ? AND status IN ('submitted','scheduled','active')", a.store_id, a.id)) {
        notify(a.owner_id, 'هدية التوثيق تنتهي بعد يومين 🛡️', 'اشترك في شارة «متجر موثّق» من «روّج متجرك» عشان الشارة ما تختفي من جنب اسم متجرك', '#/promote?tab=verified');
      }
    } else notify(a.owner_id, 'حملتك تنتهي بعد يومين ⏳', 'جدّد من «روّج متجرك» عشان تحافظ على مكانك', '#/promote');
  }
  verifiedCache = null;
  // A store that is suspended / no longer approved loses its live placements until reinstated.
  q.run(`UPDATE ad_campaigns SET status = 'paused', note = 'أُوقفت تلقائياً: المتجر غير معتمد حالياً'
    WHERE status IN ('active','scheduled') AND store_id IN (SELECT id FROM stores WHERE approval_status <> 'approved')`);
  // Platinum: one promotional notification to the city's customers, at most one per city per day.
  for (const a of q.all(`SELECT a.*, s.name AS store_name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id
      WHERE a.status = 'active' AND a.kind = 'package' AND a.package = 'platinum' AND a.push_sent_at IS NULL ORDER BY a.id`)) {
    if (q.get("SELECT 1 FROM ad_campaigns WHERE city_id = ? AND date(push_sent_at, '+' || ? || ' hours') = ?", a.city_id, config.timezoneOffsetHours, d)) continue;
    q.run("UPDATE ad_campaigns SET push_sent_at = datetime('now') WHERE id = ?", a.id);
    const users = q.all(`SELECT DISTINCT u.id FROM users u JOIN addresses ad ON ad.user_id = u.id WHERE u.role = 'customer' AND u.status = 'active' AND ad.city_id = ? LIMIT 5000`, a.city_id);
    for (const u of users) notify(u.id, `🔥 ${a.store_name}`, a.banner_title || 'عرض مميز في زول فود', `#/store/${a.store_id}`);
    q.run('UPDATE ad_campaigns SET push_count = ? WHERE id = ?', users.length, a.id);
  }
  return { started: started.length };
}

// ---------------- Verified badge («متجر موثّق») ----------------
let verifiedCache = null;
/** Stores with a live verified badge (cached briefly: it is read for every store card). */
export function verifiedStoreIds() {
  const d = today();
  if (verifiedCache && verifiedCache.day === d && Date.now() - verifiedCache.at < 30e3) return verifiedCache.ids;
  const ids = new Set(q.all("SELECT store_id FROM ad_campaigns WHERE kind = 'badge' AND status = 'active' AND starts_at <= ? AND ends_at >= ?", d, d).map((r) => r.store_id));
  verifiedCache = { day: d, at: Date.now(), ids };
  return ids;
}
export const isVerified = (storeId) => verifiedStoreIds().has(storeId);
/** When the store's badge started (for «موثّق منذ»). */
export const verifiedSince = (storeId) => q.get("SELECT MIN(starts_at) AS d FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND status IN ('active','expired')", storeId)?.d || null;

// ---------------- Sponsors (advertisers that are not stores: telecoms, banks, wallets…) ----------------
export const SPONSOR_PLACEMENTS = ['banner', 'banner_mid'];
const sponsorShape = (x) => ({ ...x, cityName: x.city_id ? q.get('SELECT name_ar FROM cities WHERE id = ?', x.city_id)?.name_ar : 'كل المدن', live: x.status === 'active' && x.starts_at <= today() && x.ends_at >= today(),
  ctr: x.impressions ? Math.round((x.clicks / x.impressions) * 1000) / 10 : 0 });
export const listSponsors = () => q.all('SELECT * FROM sponsor_ads ORDER BY id DESC LIMIT 200').map(sponsorShape);
export const getSponsor = (id) => { const x = q.get('SELECT * FROM sponsor_ads WHERE id = ?', id); return x ? sponsorShape(x) : null; };
function bookSponsorRevenue(x, by) {
  if (!(x.amount > 0) || !x.paid_at) return;
  postJournal({ type: 'ad_campaign', refType: 'sponsor_ad', refId: x.id, memo: `رعاية / إعلان — ${x.advertiser}${x.pay_ref ? ` — ${x.pay_ref}` : ''}`, by, segment: null, cityId: x.city_id ?? null,
    at: String(x.paid_at).replace('T', ' ').slice(0, 19), lines: [{ account: 'PLATFORM_BANK', amount: x.amount }, { account: 'AD_REVENUE', amount: -x.amount }] });
}
export function saveSponsor(input, by, id = null) {
  const cur = id ? q.get('SELECT * FROM sponsor_ads WHERE id = ?', id) : null;
  if (id && !cur) throw notFound('الإعلان غير موجود');
  const x = { ...(cur || {}), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
  if (!SPONSOR_PLACEMENTS.includes(x.placement)) throw bad('اختر مكان الإعلان');
  if (!x.advertiser || String(x.advertiser).trim().length < 2) throw bad('اكتب اسم المعلن');
  if (!x.title || String(x.title).trim().length < 2) throw bad('اكتب عنوان الإعلان');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.starts_at || '') || !/^\d{4}-\d{2}-\d{2}$/.test(x.ends_at || '') || x.ends_at < x.starts_at) throw bad('تواريخ الإعلان غير صحيحة');
  if (x.link && !/^https:\/\/[^\s]+$/i.test(x.link)) throw bad('الرابط لازم يبدأ بـ https://');
  if (x.pay_ref && x.pay_ref !== cur?.pay_ref) assertRefUnused(x.pay_ref);
  const paidAt = cur?.paid_at || (x.amount > 0 && x.pay_ref ? new Date().toISOString() : null);
  const cols = [x.advertiser.trim(), String(x.contact || '').trim(), x.city_id || null, x.placement, x.title.trim(), String(x.subtitle || '').trim(), x.image || '', x.link || '',
    THEMES.includes(x.theme) ? x.theme : 'black', x.starts_at, x.ends_at, Math.max(0, Math.round(Number(x.amount) || 0)), x.pay_ref || null, paidAt, x.status || 'active', x.note || null];
  return tx(() => {
    let sid = id;
    if (id) {
      if (cur.paid_at && Number(x.amount) !== cur.amount) throw conflict('المبلغ اتسجّل في الحسابات — عدّله بقيد تسوية من الحسابات');
      q.run(`UPDATE sponsor_ads SET advertiser=?, contact=?, city_id=?, placement=?, title=?, subtitle=?, image=?, link=?, theme=?, starts_at=?, ends_at=?, amount=?, pay_ref=?, paid_at=?, status=?, note=? WHERE id = ?`, ...cols, id);
    } else {
      sid = Number(q.run(`INSERT INTO sponsor_ads(advertiser, contact, city_id, placement, title, subtitle, image, link, theme, starts_at, ends_at, amount, pay_ref, paid_at, status, note, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...cols, by).lastInsertRowid);
    }
    bookSponsorRevenue(q.get('SELECT * FROM sponsor_ads WHERE id = ?', sid), by);
    return getSponsor(sid);
  });
}
/** Live sponsor banners for a city (all-cities ones included). */
export const citySponsors = (cityId) => q.all("SELECT * FROM sponsor_ads WHERE status = 'active' AND (city_id IS NULL OR city_id = ?) AND starts_at <= ? AND ends_at >= ? ORDER BY id", cityId, today(), today());
export function trackSponsors(impressions = [], click = null, viewer = 'anon') {
  const ids = [...new Set(impressions.map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 20).filter((id) => firstIn(`sv:${viewer}:${id}`, 3600e3));
  if (ids.length) q.run(`UPDATE sponsor_ads SET impressions = impressions + 1 WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  const cid = Number(click);
  if (Number.isInteger(cid) && cid > 0 && firstIn(`sc:${viewer}:${cid}`, 60e3)) q.run('UPDATE sponsor_ads SET clicks = clicks + 1 WHERE id = ?', cid);
}

// ---------------- Customer side ----------------

/** Active promotions in a city, ready for the home page and listings. */
export function cityPromotions(cityId) {
  const rows = q.all(`SELECT a.*, s.vertical, s.name AS store_name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id
    WHERE a.city_id = ? AND a.status IN (${SHOWN.map(() => '?').join(',')}) AND a.starts_at <= ? AND a.ends_at >= ? AND s.approval_status = 'approved'`, cityId, ...SHOWN, today(), today());
  const order = (a, b) => (a.position ?? 99) - (b.position ?? 99) || a.id - b.id;
  const by = (p) => rows.filter((a) => placementsOf(a).includes(p)).sort(order);
  const c = adsConfig();
  const perf = rows.filter((a) => a.kind === 'performance');
  // rotate the performance row fairly: shuffle, then cap
  for (let i = perf.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [perf[i], perf[j]] = [perf[j], perf[i]]; }
  return { banner: by('banner'), banner_mid: by('banner_mid'), home_featured: by('home_featured'), section_top: by('section_top'), performance: perf.slice(0, c.performance.homeMax), allPerformance: perf };
}

/** Label for a store card. */
export const adLabel = (a) => (a.kind === 'performance' ? 'إعلان' : '⭐ مميز');

/**
 * Validate the campaign a customer's order is attributed to: the campaign belongs to that store, is live (or just
 * ended), and THIS customer tapped it in the last 24h (recorded server-side). Without a recorded tap nothing is
 * charged — so nobody can push fees onto a store by sending a campaign number with an order.
 */
export function attributeOrder(storeId, campaignId, subtotal, userId) {
  if (!campaignId || !userId) return { campaignId: null, fee: 0 };
  if (!q.get("SELECT 1 FROM ad_clicks WHERE user_id = ? AND campaign_id = ? AND julianday(created_at) > julianday('now','-1 day')", userId, campaignId)) return { campaignId: null, fee: 0 };
  const a = q.get(`SELECT * FROM ad_campaigns WHERE id = ? AND store_id = ? AND status IN ('active','expired','paused','cancelled') AND starts_at <= ? AND ends_at >= ?`,
    campaignId, storeId, today(), addDays(today(), -1));
  if (!a) return { campaignId: null, fee: 0 };
  return { campaignId: a.id, fee: a.kind === 'performance' ? Math.round((subtotal * (a.pct || 0)) / 100) : 0 };
}

/** Count views and taps (batched from the customer app). One view per viewer per campaign per hour; one tap per minute. */
const seen = new Map();
function firstIn(key, ms) {
  const now = Date.now(), last = seen.get(key) || 0;
  if (now - last < ms) return false;
  seen.set(key, now);
  if (seen.size > 50000) for (const [k, t] of seen) { if (now - t > 3600e3) seen.delete(k); if (seen.size < 40000) break; }
  return true;
}
export function track({ impressions = [], click = null }, { viewer = 'anon', userId = null } = {}) {
  const ids = [...new Set(impressions.map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 40).filter((id) => firstIn(`v:${viewer}:${id}`, 3600e3));
  if (ids.length) q.run(`UPDATE ad_campaigns SET impressions = impressions + 1 WHERE id IN (${ids.map(() => '?').join(',')}) AND status = 'active'`, ...ids);
  const cid = Number(click);
  if (Number.isInteger(cid) && cid > 0 && q.get("SELECT 1 FROM ad_campaigns WHERE id = ? AND status = 'active'", cid)) {
    if (firstIn(`c:${viewer}:${cid}`, 60e3)) q.run('UPDATE ad_campaigns SET clicks = clicks + 1 WHERE id = ?', cid);
    if (userId) q.run('INSERT INTO ad_clicks(campaign_id, user_id) VALUES (?,?)', cid, userId);
  }
}

// ---------------- Reading ----------------
export function campaignStats(id) {
  return q.get("SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal),0) AS value, COALESCE(SUM(ad_fee),0) AS fees FROM orders WHERE ad_campaign_id = ? AND status = 'DELIVERED'", id);
}
export function shape(a) {
  const st = campaignStats(a.id);
  return {
    id: a.id, storeId: a.store_id, storeName: a.store_name, cityId: a.city_id, kind: a.kind, kindAr: KIND_AR[a.kind],
    package: a.package, packageAr: a.package ? PACKAGES[a.package].ar : a.kind === 'badge' ? '🛡️ متجر موثّق' : null, placement: a.placement, placementAr: a.placement ? PLACEMENTS[a.placement].ar : null, position: a.position,
    weeks: a.weeks, months: a.months || 0, giftOf: a.gift_of || null, autoRenew: !!a.auto_renew, renewalOf: a.renewal_of || null, startsAt: a.starts_at, endsAt: a.kind === 'performance' ? null : a.ends_at, price: a.price, pct: a.pct,
    status: a.status, statusAr: STATUS_AR[a.status], ref: a.pay_ref, receipt: a.pay_receipt, submittedAt: a.submitted_at, decidedAt: a.decided_at, note: a.note,
    banner: a.banner_title ? { title: a.banner_title, subtitle: a.banner_subtitle, theme: a.banner_theme, image: a.banner_image } : null,
    impressions: a.impressions, clicks: a.clicks, ctr: a.impressions ? Math.round((a.clicks / a.impressions) * 1000) / 10 : 0,
    orders: st.orders, ordersValue: st.value, fees: st.fees, pushCount: a.push_count,
  };
}
export function getCampaign(id) {
  const a = q.get('SELECT a.*, s.name AS store_name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.id = ?', id);
  return a ? shape(a) : null;
}
export const storeCampaigns = (storeId) => q.all('SELECT a.*, s.name AS store_name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.store_id = ? ORDER BY a.id DESC LIMIT 50', storeId).map(shape);

/** Revenue and activity summary (admin page + AI). */
export function adsSummary(from = null, to = null) {
  const f = from || addDays(today(), -29), t = to || today();
  const paid = q.get("SELECT COALESCE(SUM(price),0) AS total, COUNT(*) AS n FROM ad_campaigns WHERE kind <> 'performance' AND status IN ('scheduled','active','paused','expired') AND date(decided_at) BETWEEN ? AND ?", f, t);
  const perf = q.get("SELECT COALESCE(SUM(ad_fee),0) AS total, COUNT(*) AS n FROM orders WHERE ad_fee > 0 AND status = 'DELIVERED' AND date(delivered_at) BETWEEN ? AND ?", f, t);
  const counts = Object.fromEntries(q.all('SELECT status, COUNT(*) AS n FROM ad_campaigns GROUP BY status').map((x) => [x.status, x.n]));
  const sp = q.get("SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n FROM sponsor_ads WHERE amount > 0 AND paid_at IS NOT NULL AND date(paid_at) BETWEEN ? AND ?", f, t);
  const subs = q.get(`SELECT COUNT(*) AS n FROM ad_campaigns WHERE months > 0 AND kind = 'package' AND status IN ('active','scheduled') AND ends_at >= ?`, today()).n;
  const badges = q.get(`SELECT COUNT(*) AS n FROM ad_campaigns WHERE kind = 'badge' AND status = 'active' AND ends_at >= ?`, today()).n;
  return { from: f, to: t, paidRevenue: paid.total, paidCampaigns: paid.n, performanceFees: perf.total, performanceOrders: perf.n, sponsorRevenue: sp.total, sponsorDeals: sp.n,
    activeSubscriptions: subs, verifiedStores: badges, total: paid.total + perf.total + sp.total, counts };
}
