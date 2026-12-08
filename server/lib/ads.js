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
import { postAdCampaignPaid } from './ledger.js';

export const PACKAGES = {
  silver: { ar: 'الباقة الفضية', icon: '🥉', placements: ['section_top'], perks: ['شارة «⭐ مميز» على متجرك', 'ظهور في أعلى قسمك'] },
  gold: { ar: 'الباقة الذهبية', icon: '🥈', placements: ['section_top', 'home_featured'], perks: ['كل مزايا الفضية', 'ظهور في صف «مميز في زول فود» بالصفحة الرئيسية'] },
  platinum: { ar: 'الباقة البلاتينية', icon: '🥇', placements: ['section_top', 'home_featured', 'banner'], perks: ['كل مزايا الذهبية', 'بانر إعلاني في واجهة التطبيق', 'إشعار ترويجي واحد لعملاء مدينتك'] },
};
export const PLACEMENTS = {
  banner: { ar: 'بانر أعلى الواجهة الرئيسية', icon: '🖼️' },
  banner_mid: { ar: 'بانر وسط الصفحة الرئيسية', icon: '🎞️' },
  home_featured: { ar: 'صف «مميز في زول فود»', icon: '⭐' },
  section_top: { ar: 'أعلى قسم متجرك', icon: '🔝' },
};
export const STATUS_AR = {
  submitted: 'بانتظار تأكيد الدفع', scheduled: 'مدفوع — يبدأ قريباً', active: 'نشط', paused: 'موقوف مؤقتاً',
  rejected: 'مرفوض', expired: 'منتهي', cancelled: 'ملغي',
};
export const KIND_AR = { package: 'باقة', slot: 'حجز مساحة', performance: 'ادفع على النتيجة' };
export const THEMES = ['orange', 'black', 'sudanese', 'fastfood', 'pharmacy', 'supermarket'];
const LIVE = ['submitted', 'scheduled', 'active', 'paused']; // statuses that hold capacity
const SHOWN = ['active'];

// Prices are set in US dollars and shown in pounds at the owner's reference exchange rate (the pound moves fast, so one
// number keeps every price current). Campaigns already booked keep the price they were sold at.
const DEFAULTS = {
  enabled: false, // paid packages + slots (owner turns on after setting prices)
  rate: 11000, // pounds per dollar (reference)
  round: 5000, // pound prices rounded to the nearest…
  usd: { packages: { silver: 5, gold: 12, platinum: 25 }, slots: { banner: 15, banner_mid: 13, home_featured: 9, section_top: 5 } }, // per week
  packages: { silver: 55000, gold: 130000, platinum: 275000 }, // derived from usd × rate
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
  if (c.v !== 2) { // pricing v2: dollar prices + reference rate, middle banner strip, 5 places at the top of each section
    c = { ...c, v: 2, performance: { ...(c.performance || {}), pct: Number(c.performance?.pct) && Number(c.performance.pct) !== 5 ? Number(c.performance.pct) : 7 }, slots: { ...(c.slots || {}), section_top: { ...(c.slots?.section_top || {}), capacity: Math.max(5, Number(c.slots?.section_top?.capacity) || 0) } } };
    setSetting('ads_config', c);
  }
  const rate = Number(c.rate) || DEFAULTS.rate, round = Number(c.round) || DEFAULTS.round;
  const usd = { packages: { ...DEFAULTS.usd.packages, ...(c.usd?.packages || {}) }, slots: { ...DEFAULTS.usd.slots, ...(c.usd?.slots || {}) } };
  return {
    ...DEFAULTS, ...c, rate, round, usd,
    packages: Object.fromEntries(Object.keys(DEFAULTS.packages).map((k) => [k, toSdg(usd.packages[k], rate, round)])),
    slots: Object.fromEntries(Object.keys(DEFAULTS.slots).map((k) => [k, { capacity: Number(c.slots?.[k]?.capacity) || DEFAULTS.slots[k].capacity, price: toSdg(usd.slots[k], rate, round) }])),
    performance: { ...DEFAULTS.performance, ...(c.performance || {}) },
    cityFactors: { ...(c.cityFactors || {}) },
    launch: { ...DEFAULTS.launch, ...(c.launch || {}) },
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
    ...cur, ...next, v: 2,
    usd: { packages: { ...cur.usd.packages, ...(next.usd?.packages || {}) }, slots: { ...cur.usd.slots, ...(next.usd?.slots || {}) } },
    slots: Object.fromEntries(Object.keys(cur.slots).map((k) => [k, { capacity: next.slots?.[k]?.capacity ?? cur.slots[k].capacity }])),
    performance: { ...cur.performance, ...(next.performance || {}) },
    launch: { ...cur.launch, ...(next.launch || {}) },
    cityFactors: next.cityFactors ? Object.fromEntries(Object.entries(next.cityFactors).filter(([, f]) => Number(f) > 0 && Number(f) !== 1).map(([k, f]) => [k, Number(f)])) : cur.cityFactors,
  };
  if (merged.enabled && !merged.launch.from) merged.launch.from = today(); // the launch month starts when promotions open
  if (next.launch?.restart) merged.launch.from = merged.enabled ? today() : null;
  delete merged.launch.restart;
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

/** Placements a campaign occupies. */
const placementsOf = (cmp) => (cmp.kind === 'package' ? PACKAGES[cmp.package].placements : cmp.kind === 'slot' ? [cmp.placement] : []);

/** Campaigns that overlap [from, to] in a city and hold capacity in a placement (section_top is per vertical). */
function holders(cityId, placement, from, to, vertical, excludeId = 0) {
  return q.all(`SELECT a.*, s.vertical FROM ad_campaigns a JOIN stores s ON s.id = a.store_id
    WHERE a.city_id = ? AND a.status IN (${LIVE.map(() => '?').join(',')}) AND a.kind IN ('package','slot') AND a.id <> ?
      AND a.starts_at <= ? AND a.ends_at >= ?`, cityId, ...LIVE, excludeId, to, from)
    .filter((a) => placementsOf(a).includes(placement) && (placement !== 'section_top' || a.vertical === vertical));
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
    out.push({ from, to, used: hs.length, capacity: cap, mine: mineAny,
      positions: Array.from({ length: cap }, (_, i) => ({ position: i + 1, free: !full && !mineAny && !taken.has(i + 1), mine: hs.some((h) => h.store_id === store.id && h.position === i + 1), price: weeklyPrice({ kind: 'slot', placement, position: i + 1 }, store.city_id, c) })) });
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
  const weeks = Math.round(Number(input.weeks) || 1);
  if (weeks < 1 || weeks > c.maxWeeks) throw bad(`المدة من أسبوع إلى ${c.maxWeeks} أسبوع`);
  const position = input.kind === 'slot' ? Math.round(Number(input.position) || 1) : null;
  if (input.kind === 'slot' && (position < 1 || position > c.slots[input.placement].capacity)) throw bad('مركز غير صحيح');
  const starts = input.startsAt || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(starts) || starts < today()) throw bad('تاريخ البداية لا يمكن أن يكون في الماضي');
  if (starts > addDays(today(), 120)) throw bad('الحجز متاح حتى 4 أشهر مقدماً');
  const cmp = { kind: input.kind, package: input.package || null, placement: input.placement || null, position, weeks, starts_at: starts, ends_at: addDays(starts, weeks * 7 - 1) };
  const week = weeklyPrice({ kind: cmp.kind, pkg: cmp.package, placement: cmp.placement, position }, store.city_id, c);
  return { ...cmp, weekPrice: week, price: week * weeks, needsBanner: cmp.kind === 'package' ? cmp.package === 'platinum' : ['banner', 'banner_mid'].includes(cmp.placement) };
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
export function assertRefUnused(ref, { exceptCampaign = 0 } = {}) {
  const r = String(ref || '').trim();
  if (!r) return;
  const used = q.get("SELECT 1 FROM ad_campaigns WHERE pay_ref = ? AND id <> ? AND status NOT IN ('rejected','cancelled')", r, exceptCampaign)
    || q.get("SELECT 1 FROM stores WHERE reg_fee_ref = ? AND reg_fee_status IN ('submitted','paid')", r)
    || q.get("SELECT 1 FROM orders WHERE payment_ref = ? AND status NOT IN ('CANCELLED','REJECTED')", r);
  if (used) throw conflict('رقم العملية مستخدم في دفعة سابقة — أرفق إيصال التحويل الخاص بهذا الطلب');
}

/** Merchant books a package or slot and sends the payment receipt. */
export function createPaidCampaign(store, input, { ref, receiptFile }) {
  if (store.approval_status !== 'approved') throw bad('متجرك لازم يكون معتمد قبل الترويج');
  return tx(() => {
    const qt = quoteCampaign(store, input);
    assertCapacity(store, qt);
    if (qt.needsBanner && String(input.bannerTitle || '').trim().length < 3) throw bad('اكتب عنوان البانر');
    if (qt.price > 0 && (!ref || !receiptFile)) throw bad('أرفق رقم عملية التحويل وصورة الإيصال');
    if (qt.needsBanner) assertCleanBannerText(input.bannerTitle, input.bannerSubtitle);
    if (qt.price > 0) assertRefUnused(ref);
    const id = Number(q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, package, placement, position, weeks, starts_at, ends_at, price, status,
        pay_ref, pay_receipt, submitted_at, banner_title, banner_subtitle, banner_theme, banner_image)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'submitted', ?,?, datetime('now'), ?,?,?,?)`,
    store.id, store.city_id, qt.kind, qt.package, qt.placement, qt.position, qt.weeks, qt.starts_at, qt.ends_at, qt.price,
    ref || null, receiptFile || null, qt.needsBanner ? String(input.bannerTitle).trim().slice(0, 40) : '', qt.needsBanner ? String(input.bannerSubtitle || '').trim().slice(0, 70) : '',
    THEMES.includes(input.bannerTheme) ? input.bannerTheme : 'orange', qt.needsBanner && input.bannerUseCover ? (store.cover || '') : '').lastInsertRowid);
    return getCampaign(id);
  });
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
  if (a.status !== 'submitted') throw conflict('لا يمكن إلغاء حملة بعد تأكيد دفعها — تواصل مع الإدارة');
  q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE id = ?", id);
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
    if (!LIVE.includes(a.status)) throw conflict('الحملة منتهية أصلاً');
    if (String(note).trim().length < 3) throw bad('اكتب سبب الإلغاء');
    q.run("UPDATE ad_campaigns SET status = 'cancelled', note = ? WHERE id = ?", note.trim(), id);
  } else throw bad('إجراء غير معروف');
  return getCampaign(id);
}

/** Daily lifecycle: start scheduled campaigns, expire finished ones, remind stores before the end, send platinum pushes. */
export function adsHousekeeping() {
  const d = today();
  const started = q.all("SELECT id FROM ad_campaigns WHERE status = 'scheduled' AND starts_at <= ?", d);
  if (started.length) q.run("UPDATE ad_campaigns SET status = 'active' WHERE status = 'scheduled' AND starts_at <= ?", d);
  for (const a of q.all("SELECT a.id, a.store_id, s.owner_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status IN ('active','paused','scheduled') AND a.ends_at < ?", d)) {
    q.run("UPDATE ad_campaigns SET status = 'expired' WHERE id = ?", a.id);
    notify(a.owner_id, 'انتهت حملة الترويج', 'شوف نتائج حملتك واحجز حملة جديدة من «روّج متجرك»', '#/promote');
  }
  for (const a of q.all("SELECT a.id, s.owner_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status = 'active' AND a.kind <> 'performance' AND a.ends_at = ? AND a.reminded_at IS NULL", addDays(d, 2))) {
    q.run("UPDATE ad_campaigns SET reminded_at = datetime('now') WHERE id = ?", a.id);
    notify(a.owner_id, 'حملتك تنتهي بعد يومين ⏳', 'جدّد من «روّج متجرك» عشان تحافظ على مكانك', '#/promote');
  }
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
    package: a.package, packageAr: a.package ? PACKAGES[a.package].ar : null, placement: a.placement, placementAr: a.placement ? PLACEMENTS[a.placement].ar : null, position: a.position,
    weeks: a.weeks, startsAt: a.starts_at, endsAt: a.kind === 'performance' ? null : a.ends_at, price: a.price, pct: a.pct,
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
  return { from: f, to: t, paidRevenue: paid.total, paidCampaigns: paid.n, performanceFees: perf.total, performanceOrders: perf.n, total: paid.total + perf.total, counts };
}
