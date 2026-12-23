// Merchant partner endpoints: store ops, order queue, catalog CRUD, analytics, document resubmission.
import { q, tx } from '../db.js';
import { bad, notFound, forbidden, conflict } from '../lib/http.js';
import { v, parse, parsePartial, imageRef, fail } from '../lib/validate.js';
import { requireRole, audit, verifyPassword } from '../lib/auth.js';
import { limit } from '../lib/security.js';
import { regFeeConfig, feeShape, applyCouponLater, submitFeeReceipt } from '../lib/regfee.js';
import { saveDataUrl } from '../lib/files.js';
import * as ads from '../lib/ads.js';
import { orderDetail, getOrder, merchantAccept, merchantReject, merchantReady, merchantConfirmPayment, STATUS_AR, ACTIVE } from '../lib/orders.js';
import { getStatement, statementLines, partyConfirm, partyDispute, storePay } from '../lib/statements.js';
import { dailyConfig, businessDay, overdueStores } from '../lib/dailyclose.js';
import { storeDiscipline, submitFine } from '../lib/discipline.js';
import { getSetting } from '../db.js';
import { saveStoreDocuments, notifyAdmins, DOC_TYPES } from './auth.js';
import { storeBalance } from '../lib/ledger.js';
import { publish } from '../lib/events.js';
import { config } from '../config.js';
import { checkReceipt, keepReceipt, strike } from '../lib/fraud.js';
import { depositView, submitDeposit } from '../lib/deposits.js';
import { refundForOrder, storeRefundSent, storeRefundNotReceived, REFUND_AR } from '../lib/refunds.js';

const guard = requireRole('merchant');
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function myStore(user) {
  const s = q.get('SELECT * FROM stores WHERE owner_id = ?', user.id);
  if (!s) throw notFound('لا يوجد متجر مرتبط بهذا الحساب');
  return s;
}
function approvedStore(user) {
  const s = myStore(user);
  if (s.approval_status !== 'approved') throw forbidden('متجرك غير مفعل بعد');
  return s;
}
function myOrder(store, id) {
  const o = getOrder(Number(id));
  if (!o || o.store_id !== store.id) throw notFound('الطلب غير موجود');
  return o;
}
function myProduct(store, id) {
  const p = q.get('SELECT * FROM products WHERE id = ? AND store_id = ?', Number(id), store.id);
  if (!p) throw notFound('المنتج غير موجود');
  return p;
}
function myCategory(store, id) {
  const c = q.get('SELECT * FROM categories WHERE id = ? AND store_id = ?', Number(id), store.id);
  if (!c) throw notFound('التصنيف غير موجود');
  return c;
}

const storeShape = {
  name: v.str({ min: 2, max: 80 }), description: v.str({ max: 300, optional: true }), address: v.str({ min: 3, max: 200 }),
  logo: imageRef(), cover: imageRef(), tags: v.str({ max: 200, optional: true }),
  op_status: v.oneOf(['open', 'busy', 'closed']), open_time: v.str({ pattern: HHMM }), close_time: v.str({ pattern: HHMM }),
  prep_minutes: v.int({ min: 5, max: 120 }), min_order: v.int({ min: 0, max: 1_000_000 }), free_delivery: v.bool(),
  promo_text: v.str({ max: 60, optional: true }), owner_contact: v.str({ max: 60, optional: true }), payment_info: v.str({ max: 300, optional: true }),
  lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }),
  audience: v.oneOf(['men', 'women', 'kids', 'local', 'all']), // fashion stores only (checked below)
  week_hours: (val, f) => { // { "0": { closed: true } | { from: "09:00", to: "23:00" }, … } or null = same hours every day
    if (val === null || val === '' || val === undefined) return null;
    if (typeof val !== 'object' || Array.isArray(val)) fail(f, 'جدول الأيام غير صالح');
    const out = {};
    for (const [k, d] of Object.entries(val)) {
      if (!/^[0-6]$/.test(k) || !d || typeof d !== 'object') fail(f, 'جدول الأيام غير صالح');
      if (d.closed) out[k] = { closed: true };
      else { if (!HHMM.test(d.from || '') || !HHMM.test(d.to || '')) fail(f, 'اكتب وقت الفتح والإغلاق لكل يوم'); out[k] = { from: d.from, to: d.to }; }
    }
    return Object.keys(out).length ? JSON.stringify(out) : null;
  },
  closed_until: (val, f) => { if (val === null || val === '' || val === undefined) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(val))) fail(f, 'تاريخ غير صالح'); return String(val); },
  closed_note: v.str({ max: 60, optional: true }),
};
const productShape = {
  category_id: v.int({ min: 1, optional: true }), name: v.str({ min: 2, max: 100 }), description: v.str({ max: 400, optional: true }),
  price: v.int({ min: 0, max: 10_000_000 }), image: imageRef(), unit_label: v.str({ max: 40, optional: true }),
  stock_qty: v.int({ min: 0, max: 1_000_000, optional: true }), in_stock: v.bool(), featured: v.bool({ optional: true }),
  requires_rx: v.bool({ optional: true }), active: v.bool({ optional: true }), sort: v.int({ min: 0, max: 10000, optional: true }),
};
const groupsShape = v.arr(v.obj({
  name: v.str({ min: 1, max: 60 }), min_select: v.int({ min: 0, max: 20 }), max_select: v.int({ min: 1, max: 20 }),
  options: v.arr(v.obj({ name: v.str({ min: 1, max: 60 }), price_delta: v.int({ min: 0, max: 1_000_000 }), active: v.bool({ optional: true }) }), { min: 1, max: 30 }),
}), { max: 10 });

const b2i = (b) => (b === null || b === undefined ? null : b ? 1 : 0);

export function saveProduct(store, b, id = null) {
  if (b.category_id) myCategory(store, b.category_id);
  const vals = [b.category_id ?? null, b.name, b.description || '', b.price, b.image || '', b.unit_label || '', b.stock_qty ?? null,
    b.stock_qty === 0 ? 0 : b2i(b.in_stock), b2i(b.featured) ?? 0, b2i(b.requires_rx) ?? 0, b2i(b.active) ?? 1, b.sort ?? 0];
  if (id) {
    q.run(`UPDATE products SET category_id=?, name=?, description=?, price=?, image=?, unit_label=?, stock_qty=?, in_stock=?, featured=?, requires_rx=?, active=?, sort=? WHERE id=?`, ...vals, id);
    return id;
  }
  return Number(q.run(`INSERT INTO products(category_id, name, description, price, image, unit_label, stock_qty, in_stock, featured, requires_rx, active, sort, store_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...vals, store.id).lastInsertRowid);
}

export function replaceModifiers(productId, groups) {
  tx(() => {
    q.run('DELETE FROM modifier_groups WHERE product_id = ?', productId);
    groups.forEach((g, gi) => {
      if (g.min_select > g.max_select) throw bad(`"${g.name}": الحد الأدنى أكبر من الحد الأقصى`);
      if (g.min_select > g.options.length) throw bad(`"${g.name}": عدد الخيارات أقل من الحد الأدنى`);
      const gid = Number(q.run('INSERT INTO modifier_groups(product_id, name, min_select, max_select, sort) VALUES (?,?,?,?,?)', productId, g.name, g.min_select, g.max_select, gi).lastInsertRowid);
      for (const o of g.options) q.run('INSERT INTO modifier_options(group_id, name, price_delta, active) VALUES (?,?,?,?)', gid, o.name, o.price_delta, o.active === false ? 0 : 1);
    });
  });
}

export function catalogOf(storeId) {
  const categories = q.all('SELECT * FROM categories WHERE store_id = ? ORDER BY sort, id', storeId);
  const products = q.all('SELECT * FROM products WHERE store_id = ? ORDER BY sort, id', storeId);
  const groups = q.all('SELECT g.* FROM modifier_groups g JOIN products p ON p.id = g.product_id WHERE p.store_id = ? ORDER BY g.sort', storeId);
  const opts = q.all('SELECT o.* FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ?', storeId);
  for (const p of products) p.modifierGroups = groups.filter((g) => g.product_id === p.id).map((g) => ({ ...g, options: opts.filter((o) => o.group_id === g.id) }));
  return { categories, products };
}

export function registerMerchant(r) {
  r.get('/api/merchant/store', guard, ({ user }) => {
    const s = myStore(user);
    return {
      store: s,
      city: q.get('SELECT id, name_ar, commission_pct, min_order FROM cities WHERE id = ?', s.city_id),
      documents: q.all('SELECT id, doc_type, file_name, mime, original_name, verify_status, note, uploaded_at FROM store_documents WHERE store_id = ?', s.id),
      balance: storeBalance(s.id),
      regFee: { ...feeShape(s), bank: regFeeConfig().bank },
    };
  });

  r.patch('/api/merchant/store', guard, ({ user, body }) => {
    const s = myStore(user);
    const b = parsePartial(storeShape, body);
    if (s.approval_status === 'suspended' && b.op_status && b.op_status !== 'closed') throw forbidden('المتجر موقوف من الإدارة');
    if ('free_delivery' in b) b.free_delivery = b.free_delivery ? 1 : 0;
    if ('audience' in b && s.vertical !== 'fashion') delete b.audience;
    // The checkout note must not carry an account number: the account customers pay into changes only through
    // «حساب الاستلام» (password + the admins are told), so a stolen session cannot redirect customers' money here.
    for (const f of ['payment_info', 'promo_text', 'description']) {
      if (!b[f]) continue;
      const digits = String(b[f]).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[\s.-]/g, '');
      if (/\d{6,}/.test(digits)) throw bad('ما ينفع تكتب رقم حساب أو رقم طويل هنا — حساب استلام الدفع يتعدّل من «حساب الاستلام» بكلمة السر');
    }
    if ('payment_info' in b && (b.payment_info || '') !== (s.payment_info || '')) notifyAdmins('متجر عدّل ملاحظة الدفع للعميل', `${s.name}: «${b.payment_info || '—'}»`, '#/merchants');
    const cols = Object.keys(b);
    if (!cols.length) return { store: s };
    q.run(`UPDATE stores SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => b[c]), s.id);
    if (b.op_status) publish('admin', 'store', { id: s.id, op_status: b.op_status });
    return { store: q.get('SELECT * FROM stores WHERE id = ?', s.id) };
  });

  // Registration fee for a store still waiting for approval: apply a coupon, or send the transfer receipt.
  r.post('/api/merchant/registration-fee/coupon', guard, ({ user, body }) => {
    limit(`regfee-coupon:${user.id}`, 10, 3600e3);
    const b = parse({ code: v.str({ min: 2, max: 30 }) }, body);
    const s = myStore(user);
    const r0 = applyCouponLater(s, b.code);
    audit(user, 'store.reg_coupon_applied', 'store', s.id, r0);
    if (r0.status === 'waived') notifyAdmins('منشأة استخدمت كود تسجيل مجاني', `${s.name}: ${r0.coupon}`, '#/merchants');
    return { regFee: { ...feeShape(myStore(user)), bank: regFeeConfig().bank } };
  });
  r.post('/api/merchant/registration-fee', guard, ({ user, body }) => {
    limit(`regfee-receipt:${user.id}`, 10, 3600e3);
    const b = parse({ ref: v.str({ min: 4, max: 40 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    const s = myStore(user);
    if (!['pending_payment', 'rejected'].includes(s.reg_fee_status)) throw bad('لا توجد رسوم تسجيل مطلوبة حالياً');
    ads.assertRefUnused(b.ref, { by: user });
    const rh = checkReceipt(b.receiptDataUrl, user);
    const f = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receiptDataUrl' });
    submitFeeReceipt(s, b.ref.trim(), f.fileName);
    keepReceipt(rh, 'reg_fee', s.id, user.id);
    audit(user, 'store.reg_fee_submitted', 'store', s.id, { ref: b.ref.trim(), amount: s.reg_fee_amount });
    notifyAdmins('إيصال رسوم تسجيل بانتظار التأكيد', `${s.name}: ${s.reg_fee_amount} ج.س — رقم العملية ${b.ref.trim()}`, '#/merchants');
    return { regFee: { ...feeShape(myStore(user)), bank: regFeeConfig().bank } };
  });

  // ---- Promote your store («روّج متجرك»): packages, booked slots, pay-on-results ----
  r.get('/api/merchant/promote', guard, ({ user }) => {
    const s = myStore(user);
    const c = ads.adsConfig();
    const price = (x) => ads.weeklyPrice(x, s.city_id, c);
    const full = (x) => ads.weeklyPrice(x, s.city_id, c, true);
    return {
      launch: ads.launchOffer(c),
      enabled: c.enabled, maxWeeks: c.maxWeeks, today: ads.today(), bank: ads.adsBank(), approved: s.approval_status === 'approved', cover: s.cover || '', logo: s.logo, storeName: s.name,
      words: ads.wordsFor(s.vertical), vertical: s.vertical,
      packages: Object.entries(ads.PACKAGES).map(([k, p]) => ({ key: k, ...p, perks: p.perks.map((x) => ads.localize(x, s.vertical)), weekPrice: price({ kind: 'package', pkg: k }), fullPrice: full({ kind: 'package', pkg: k }) })),
      placements: Object.entries(ads.PLACEMENTS).map(([k, p]) => ({ key: k, ...p, ar: ads.localize(p.ar, s.vertical), capacity: c.slots[k].capacity, fromPrice: price({ kind: 'slot', placement: k, position: c.slots[k].capacity }), topPrice: price({ kind: 'slot', placement: k, position: 1 }) })),
      performance: { enabled: c.performance.enabled, pct: c.performance.pct, active: ads.storeCampaigns(s.id).find((a) => a.kind === 'performance' && ['active', 'submitted', 'paused'].includes(a.status)) || null },
      themes: ads.wordsFor(s.vertical).themes, campaigns: ads.storeCampaigns(s.id).map((a) => ({ ...a, placementAr: a.placementAr && ads.localize(a.placementAr, s.vertical), packageAr: a.kind === 'badge' ? `🛡️ ${ads.wordsFor(s.vertical).badge}` : a.packageAr })),
      // Monthly subscriptions (price locked, auto-renewal invoice) and the verified badge.
      subscription: { off: c.subscription, plans: ads.MONTH_PLANS, packages: Object.keys(ads.PACKAGES).map((k) => ({ key: k, prices: Object.fromEntries(ads.MONTH_PLANS.map((m) => [m, ads.subscriptionPrice({ kind: 'package', pkg: k }, m, s.city_id, c)])) })) },
      badge: { until: ads.badgeUntil(s.id), gift: !!q.get("SELECT 1 FROM ad_campaigns WHERE store_id = ? AND kind = 'badge' AND gift_of IS NOT NULL AND status IN ('active','scheduled')", s.id), prices: Object.fromEntries(ads.MONTH_PLANS.map((m) => [m, ads.subscriptionPrice({ kind: 'badge' }, m, s.city_id, c)])), monthly: c.badgeMonth, verified: ads.isVerified(s.id), since: ads.verifiedSince(s.id),
        ratingOk: !s.rating_count || s.rating_sum / s.rating_count >= 3.5 },
      seasons: c.seasons.filter((x) => x.on && x.to >= ads.today()), payday: c.payday,
    };
  });
  r.get('/api/merchant/promote/availability', guard, ({ user, query }) => {
    if (!ads.PLACEMENTS[query.placement]) throw bad('اختر المساحة');
    return ads.availability(myStore(user), query.placement, 8);
  });
  const promoShape = {
    kind: v.oneOf(['package', 'slot', 'badge']), months: v.int({ min: 1, max: 6, optional: true }), autoRenew: v.bool({ optional: true }), package: v.oneOf(['silver', 'gold', 'platinum'], { optional: true }), placement: v.oneOf(['banner', 'banner_mid', 'home_featured', 'section_top'], { optional: true }),
    position: v.int({ min: 1, max: 20, optional: true }), weeks: v.int({ min: 1, max: 52, optional: true }), startsAt: v.str({ max: 10, optional: true, pattern: /^(\d{4}-\d{2}-\d{2})?$/ }),
    bannerTitle: v.str({ max: 40, optional: true }), bannerSubtitle: v.str({ max: 70, optional: true }), bannerTheme: v.str({ max: 20, optional: true }), bannerUseCover: v.bool({ optional: true }),
  };
  r.post('/api/merchant/promote/quote', guard, ({ user, body }) => ads.quoteCampaign(myStore(user), parse(promoShape, body)));
  r.post('/api/merchant/promote', guard, ({ user, body }) => {
    limit(`promote:${user.id}`, 20, 3600e3);
    const b = parse({ ...promoShape, ref: v.str({ max: 40, optional: true }), receiptDataUrl: v.str({ max: 8_000_000, optional: true }) }, body);
    const s = myStore(user);
    const qt = ads.quoteCampaign(s, b); // validate before saving the receipt
    if (qt.price > 0 && (String(b.ref || '').trim().length < 4 || !b.receiptDataUrl)) throw bad('اكتب رقم عملية التحويل وأرفق صورة الإيصال');
    if (qt.price > 0) ads.assertRefUnused(String(b.ref).trim(), { by: user });
    const rh = qt.price > 0 ? checkReceipt(b.receiptDataUrl, user) : null;
    const receipt = qt.price > 0 ? saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receiptDataUrl' }).fileName : null;
    const a = ads.createPaidCampaign(s, b, { ref: qt.price > 0 ? String(b.ref).trim() : null, receiptFile: receipt });
    keepReceipt(rh, 'ad', a.id, user.id);
    audit(user, 'ads.submitted', 'ad_campaign', a.id, { kind: a.kind, package: a.package, placement: a.placement, position: a.position, weeks: a.weeks, price: a.price, ref: a.ref });
    notifyAdmins(a.kind === 'badge' ? 'طلب شارة «متجر موثّق» 🛡️' : 'طلب ترويج بانتظار التأكيد 📣', `${s.name}: ${a.packageAr || a.placementAr}${a.months ? ` — اشتراك ${a.months} شهر` : ''} — ${a.price.toLocaleString('en-US')} ج.س`, '#/ads');
    publish('admin', 'badges', {});
    return { campaign: a };
  });
  r.post('/api/merchant/promote/performance', guard, ({ user, body }) => {
    const b = parse({ on: v.bool() }, body);
    const s = myStore(user);
    const a = ads.setPerformance(s, b.on);
    audit(user, b.on ? 'ads.performance_on' : 'ads.performance_off', 'ad_campaign', a.id, { pct: a.pct });
    if (b.on && a.status === 'submitted') { notifyAdmins('متجر طلب «ادفع على النتيجة»', s.name, '#/ads'); publish('admin', 'badges', {}); }
    return { campaign: a };
  });
  r.post('/api/merchant/promote/:id/pay', guard, ({ user, params, body }) => {
    limit(`promote:${user.id}`, 20, 3600e3);
    const b = parse({ ref: v.str({ min: 4, max: 40 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    const s = myStore(user);
    const a0 = q.get("SELECT id FROM ad_campaigns WHERE id = ? AND store_id = ? AND status = 'renewal_due'", Number(params.id), s.id);
    if (!a0) throw conflict('لا توجد فاتورة تجديد بانتظار الدفع');
    ads.assertRefUnused(b.ref.trim(), { exceptCampaign: a0.id, by: user });
    const rh = checkReceipt(b.receiptDataUrl, user);
    const receipt = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receiptDataUrl' }).fileName;
    const a = ads.payRenewal(s, a0.id, { ref: b.ref.trim(), receiptFile: receipt });
    keepReceipt(rh, 'ad', a.id, user.id);
    audit(user, 'ads.renewal_paid', 'ad_campaign', a.id, { price: a.price, ref: a.ref });
    notifyAdmins('دفع تجديد اشتراك 🔁', `${s.name}: ${a.packageAr || a.placementAr} — ${a.price.toLocaleString('en-US')} ج.س`, '#/ads');
    publish('admin', 'badges', {});
    return { campaign: a };
  });
  r.post('/api/merchant/promote/:id/autorenew', guard, ({ user, params, body }) => {
    const b = parse({ on: v.bool() }, body);
    const a = ads.setAutoRenew(myStore(user), Number(params.id), b.on);
    audit(user, b.on ? 'ads.autorenew_on' : 'ads.autorenew_off', 'ad_campaign', a.id, {});
    return { campaign: a };
  });
  r.post('/api/merchant/promote/:id/cancel', guard, ({ user, params }) => {
    const a = ads.cancelByMerchant(myStore(user), Number(params.id));
    audit(user, 'ads.cancelled_by_store', 'ad_campaign', a.id, {});
    publish('admin', 'badges', {});
    return { campaign: a };
  });

  // Bank account customers transfer to (shown at checkout). Changing it needs the account password and alerts the
  // administration, because a hijacked account changing it would divert customers' money.
  r.post('/api/merchant/store/bank', guard, ({ user, body }) => {
    const s = myStore(user);
    limit(`store-bank:${user.id}`, 5, 3600e3);
    const b = parse({
      bankName: v.str({ min: 2, max: 40 }),
      accountNo: v.str({ min: 4, max: 30, pattern: /^[0-9 -]+$/ }),
      accountName: v.str({ min: 5, max: 80 }),
      password: v.str({ min: 1, max: 72, trim: false }),
    }, body);
    const row = q.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(b.password, row.password_hash)) throw bad('كلمة المرور غير صحيحة');
    if (b.accountName.trim().split(/\s+/).length < 2) throw bad('اكتب اسم صاحب الحساب كاملاً كما يظهر في البنك');
    const accountNo = b.accountNo.replace(/[\s-]/g, '');
    const before = { bank: s.bank_name, no: s.bank_account_no, name: s.bank_account_name };
    q.run('UPDATE stores SET bank_name = ?, bank_account_no = ?, bank_account_name = ? WHERE id = ?', b.bankName.trim(), accountNo, b.accountName.trim(), s.id);
    audit(user, 'store.bank_changed', 'store', s.id, { before: { ...before, no: before.no ? `…${before.no.slice(-4)}` : '' }, after: { bank: b.bankName, no: `…${accountNo.slice(-4)}`, name: b.accountName } });
    notifyAdmins(before.no ? 'متجر غيّر حساب استلام الدفع' : 'متجر أضاف حساب استلام الدفع', `${s.name}: ${b.bankName} …${accountNo.slice(-4)} باسم ${b.accountName}`, '#/merchants');
    return { store: q.get('SELECT * FROM stores WHERE id = ?', s.id) };
  });

  r.post('/api/merchant/documents', guard, ({ user, body }) => {
    const s = myStore(user);
    if (!['pending', 'rejected'].includes(s.approval_status)) throw bad('لا يمكن تعديل المستندات بعد اعتماد المتجر، تواصل مع الإدارة');
    const b = parse({ documents: v.arr(v.obj({ type: v.oneOf(DOC_TYPES), dataUrl: v.str({ max: 8_000_000 }), name: v.str({ max: 120, optional: true }) }), { min: 1, max: 6 }) }, body);
    tx(() => {
      saveStoreDocuments(s.id, s.vertical, b.documents, { partial: true });
      q.run("UPDATE stores SET approval_status = 'pending', rejection_reason = NULL WHERE id = ?", s.id);
    });
    audit(user, 'merchant.resubmitted', 'store', s.id, {});
    notifyAdmins('تاجر أعاد رفع المستندات', `${s.name} بانتظار المراجعة`, '#/merchants');
    return { ok: true };
  });

  // ---- Orders ----
  r.get('/api/merchant/orders', guard, ({ user, query }) => {
    const s = myStore(user);
    const active = query.scope !== 'history';
    const rows = q.all(`SELECT o.*, u.name AS customer_name, u.phone AS customer_phone, c.name AS courier_name, c.phone AS courier_phone
      FROM orders o JOIN users u ON u.id = o.customer_id LEFT JOIN users c ON c.id = o.courier_id
      WHERE o.store_id = ? AND o.status ${active ? 'IN' : 'NOT IN'} (${ACTIVE.map(() => '?').join(',')}) ORDER BY o.id DESC LIMIT 200`, s.id, ...ACTIVE);
    const items = rows.length ? q.all(`SELECT * FROM order_items WHERE order_id IN (${rows.map(() => '?').join(',')})`, ...rows.map((o) => o.id)) : [];
    return { orders: rows.map((o) => ({ ...o, status_ar: STATUS_AR[o.status], items: items.filter((i) => i.order_id === o.id).map((i) => ({ ...i, modifiers: JSON.parse(i.modifiers) })) })) };
  });
  r.get('/api/merchant/orders/:id', guard, ({ user, params }) => {
    const s = myStore(user);
    return { order: orderDetail(myOrder(s, params.id).id) };
  });
  r.post('/api/merchant/orders/:id/accept', guard, ({ user, params, body }) => {
    const s = approvedStore(user);
    const b = parse({ prepMinutes: v.int({ min: 5, max: 120 }), paymentConfirmed: v.bool({ optional: true }) }, body);
    return { order: merchantAccept(myOrder(s, params.id), user, b.prepMinutes, { paymentConfirmed: !!b.paymentConfirmed }) };
  });
  r.post('/api/merchant/orders/:id/reject', guard, ({ user, params, body }) => {
    const s = approvedStore(user);
    const b = parse({ reason: v.str({ min: 2, max: 200 }), fakeReceipt: v.bool({ optional: true }) }, body);
    const o = merchantReject(myOrder(s, params.id), user, b.fakeReceipt ? `⛔ التحويل ما وصل حساب المتجر / الإيصال غير صحيح — ${b.reason}` : b.reason);
    // The store says the transfer never arrived or the receipt is fake: a strike on the customer's record (the management
    // sees who reported it, so a store cannot quietly punish a customer).
    if (b.fakeReceipt) { const rf = refundForOrder(o.id); if (rf) storeRefundNotReceived(rf.id, s, 'المتجر رفض الطلب: التحويل ما وصل حسابه'); }
    if (b.fakeReceipt) strike(o.customer_id, 'store_report', `${s.name} — الطلب ${o.code} — رقم العملية ${o.payment_ref || '—'}`, { reportedBy: user.id });
    return { order: o };
  });
  r.post('/api/merchant/orders/:id/payment-received', guard, ({ user, params }) => {
    const s = approvedStore(user);
    return { order: merchantConfirmPayment(myOrder(s, params.id), user) };
  });
  r.post('/api/merchant/orders/:id/ready', guard, ({ user, params }) => {
    const s = approvedStore(user);
    return { order: merchantReady(myOrder(s, params.id), user) };
  });

  // ---- Catalog ----
  r.get('/api/merchant/catalog', guard, ({ user }) => catalogOf(myStore(user).id));

  r.post('/api/merchant/categories', guard, ({ user, body }) => {
    const s = myStore(user);
    const b = parse({ name: v.str({ min: 1, max: 60 }), sort: v.int({ min: 0, max: 1000, optional: true }) }, body);
    const id = Number(q.run('INSERT INTO categories(store_id, name, sort) VALUES (?,?,?)', s.id, b.name, b.sort ?? 0).lastInsertRowid);
    return { category: q.get('SELECT * FROM categories WHERE id = ?', id) };
  });
  r.put('/api/merchant/categories/:id', guard, ({ user, params, body }) => {
    const s = myStore(user);
    const c = myCategory(s, params.id);
    const b = parse({ name: v.str({ min: 1, max: 60 }), sort: v.int({ min: 0, max: 1000, optional: true }) }, body);
    q.run('UPDATE categories SET name = ?, sort = COALESCE(?, sort) WHERE id = ?', b.name, b.sort, c.id);
    return { category: q.get('SELECT * FROM categories WHERE id = ?', c.id) };
  });
  r.delete('/api/merchant/categories/:id', guard, ({ user, params }) => {
    const s = myStore(user);
    const c = myCategory(s, params.id);
    q.run('DELETE FROM categories WHERE id = ?', c.id);
    return { ok: true };
  });

  r.post('/api/merchant/products', guard, ({ user, body }) => {
    const s = myStore(user);
    const b = parse(productShape, body);
    const id = saveProduct(s, b);
    if (body.modifierGroups) replaceModifiers(id, groupsShape(body.modifierGroups, 'modifierGroups'));
    return { product: q.get('SELECT * FROM products WHERE id = ?', id) };
  });
  r.put('/api/merchant/products/:id', guard, ({ user, params, body }) => {
    const s = myStore(user);
    const p = myProduct(s, params.id);
    const b = parse(productShape, body);
    saveProduct(s, b, p.id);
    if (body.modifierGroups) replaceModifiers(p.id, groupsShape(body.modifierGroups, 'modifierGroups'));
    return { product: q.get('SELECT * FROM products WHERE id = ?', p.id) };
  });
  r.post('/api/merchant/products/:id/stock', guard, ({ user, params, body }) => {
    const s = myStore(user);
    const p = myProduct(s, params.id);
    const b = parse({ in_stock: v.bool(), stock_qty: v.int({ min: 0, max: 1_000_000, optional: true }) }, body);
    const qty = 'stock_qty' in body ? b.stock_qty : p.stock_qty;
    const inStock = b.in_stock && qty !== 0 ? 1 : 0;
    q.run('UPDATE products SET in_stock = ?, stock_qty = ? WHERE id = ?', inStock, qty, p.id);
    return { product: q.get('SELECT * FROM products WHERE id = ?', p.id) };
  });
  r.delete('/api/merchant/products/:id', guard, ({ user, params }) => {
    const s = myStore(user);
    const p = myProduct(s, params.id);
    // Products referenced by past orders are archived (soft delete) to keep receipts intact.
    if (q.get('SELECT 1 FROM order_items WHERE product_id = ?', p.id)) q.run('UPDATE products SET active = 0 WHERE id = ?', p.id);
    else q.run('DELETE FROM products WHERE id = ?', p.id);
    return { ok: true };
  });

  // ---- Weekly settlement statements ----
  const myStatement = (user, id) => {
    const s = myStore(user);
    const st = getStatement(Number(id));
    if (st.party_type !== 'store' || st.party_id !== s.id) throw notFound('الكشف غير موجود');
    return st;
  };
  r.get('/api/merchant/statements', guard, ({ user }) => {
    const s = myStore(user);
    const c = dailyConfig();
    const bank = getSetting('store_reg_bank', null);
    return {
      statements: q.all("SELECT id FROM statements WHERE party_type = 'store' AND party_id = ? AND status != 'pending_review' ORDER BY id DESC LIMIT 60", s.id).map((x) => getStatement(x.id)),
      cycle: c.cycle, closeHour: c.closeHour, remindAfterHours: c.remindAfterHours, holdAfterHours: c.holdAfterHours, nextClose: businessDay(new Date(Date.now() + 86400e3), 0, c.closeHour).end,
      payTo: bank?.accountNo ? bank : null, financeHold: !!q.get('SELECT finance_hold FROM stores WHERE id = ?', s.id)?.finance_hold,
      discipline: storeDiscipline(s.id),
    };
  });
  // ---------- Security deposit («التأمين») ----------
  r.get('/api/merchant/deposit', guard, ({ user }) => {
    const s = myStore(user);
    const bank = getSetting('store_reg_bank', null);
    return { deposit: depositView(s), payTo: bank?.accountNo ? bank : null };
  });
  r.post('/api/merchant/deposit', guard, ({ user, body }) => {
    limit(`deposit:${user.id}`, 10, 3600e3);
    const b = parse({ amount: v.int({ min: 1, max: 100_000_000 }), reference: v.str({ min: 4, max: 60 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    const s = myStore(user);
    const rh = checkReceipt(b.receiptDataUrl, user);
    const f = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receiptDataUrl' });
    const d = submitDeposit(s, user, { amount: b.amount, reference: b.reference, receiptFile: f.fileName });
    keepReceipt(rh, 'deposit', d.id, user.id);
    notifyAdmins('🔐 تحويل تأمين بانتظار التأكيد', `${s.name}: ${b.amount.toLocaleString('en-US')} ج.س — رقم العملية ${b.reference.trim()}`, '#/payouts');
    return { deposit: depositView(myStore(user)) };
  });
  // ---------- Customer refunds («الاسترداد») ----------
  r.get('/api/merchant/refunds', guard, ({ user }) => {
    const s = myStore(user);
    return {
      statusAr: REFUND_AR,
      refunds: q.all(`SELECT r.id, r.order_id, r.amount, r.status, r.customer_bank, r.customer_account_no, r.customer_account_name, r.due_at, r.store_ref, r.sent_at, r.zol_ref, r.note, r.created_at,
          o.code, o.payment_status, CASE WHEN r.status = 'due' AND r.due_at < datetime('now') THEN 1 ELSE 0 END AS overdue
        FROM order_refunds r JOIN orders o ON o.id = r.order_id WHERE r.store_id = ? ORDER BY CASE WHEN r.status IN ('due','customer_not_received','awaiting_account') THEN 0 ELSE 1 END, r.id DESC LIMIT 100`, s.id),
    };
  });
  r.post('/api/merchant/refunds/:id/sent', guard, ({ user, params, body }) => {
    limit(`refund-sent:${user.id}`, 20, 3600e3);
    const b = parse({ reference: v.str({ min: 4, max: 60 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    const s = myStore(user);
    const rh = checkReceipt(b.receiptDataUrl, user);
    const f = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receiptDataUrl' });
    const out = storeRefundSent(Number(params.id), s, user, { reference: b.reference, receiptFile: f.fileName });
    keepReceipt(rh, 'refund', out.id, user.id);
    return { refund: out };
  });
  r.post('/api/merchant/refunds/:id/not-received', guard, ({ user, params, body }) => {
    const b = parse({ note: v.str({ min: 3, max: 300 }) }, body);
    return { refund: storeRefundNotReceived(Number(params.id), myStore(user), b.note) };
  });
  // Light poll for the store app: is anything overdue right now (drives the 20-minute sound), and the red-point record.
  r.get('/api/merchant/dues', guard, ({ user }) => {
    const s = myStore(user);
    const c = dailyConfig();
    const at = (st, h) => new Date(Date.parse(st.created_at.replace(' ', 'T') + 'Z') + h * 3600e3).toISOString();
    const due = overdueStores().filter((x) => x.party_id === s.id).map((x) => ({ id: x.id, amount: x.remaining - x.pending_payments, hoursLate: Math.round(x.hoursLate * 10) / 10,
      closedAt: at(x, 0), pointAt: at(x, c.remindAfterHours), holdAt: c.holdAfterHours ? at(x, c.holdAfterHours) : null, pointGiven: !!x.warned_at }));
    const d = storeDiscipline(s.id);
    return { serverNow: new Date().toISOString(), overdue: due, warnAfterHours: c.remindAfterHours, holdAfterHours: c.holdAfterHours, financeHold: !!s.finance_hold,
      points: d.points, total: d.total, fineAt: d.fineAt, banOver: d.banOver, nagMinutes: d.nagMinutes, fineHold: d.fineHold, banned: d.banned, fine: d.fine?.open ? d.fine : null };
  });
  r.post('/api/merchant/fine/pay', guard, ({ user, body }) => {
    const s = myStore(user);
    const b = parse({ reference: v.str({ min: 4, max: 60 }), receiptDataUrl: v.str({ max: 8_000_000, optional: true }), invoiceDataUrl: v.str({ max: 8_000_000, optional: true }) }, body);
    if (!b.receiptDataUrl) throw bad('أرفق صورة إشعار الدفع (إيصال التحويل من تطبيق البنك)');
    const rh = checkReceipt(b.receiptDataUrl, user);
    const receipt = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'إشعار الدفع' }).fileName;
    const invoice = b.invoiceDataUrl ? saveDataUrl(b.invoiceDataUrl, { visibility: 'private', field: 'الفاتورة' }).fileName : null;
    const f = submitFine(s.id, b.reference, { receipt, invoice, by: user });
    keepReceipt(rh, 'fine', f.id, user.id);
    audit(user, 'store.fine_submitted', 'store', s.id, { fine: f.id, reference: b.reference });
    return { fine: f, discipline: storeDiscipline(s.id) };
  });
  // The store transferred its dues and enters the bank transfer number (Tawseela then matches it).
  r.post('/api/merchant/statements/:id/pay', guard, ({ user, params, body }) => {
    myStatement(user, params.id);
    limit(`store-pay:${user.id}`, 30, 3600e3);
    const b = parse({ reference: v.str({ min: 4, max: 60 }), amount: v.int({ min: 1, max: 100_000_000, optional: true }),
      receiptDataUrl: v.str({ max: 8_000_000, optional: true }), invoiceDataUrl: v.str({ max: 8_000_000, optional: true }) }, body);
    if (!b.receiptDataUrl) throw bad('أرفق صورة إشعار الدفع (إيصال التحويل من تطبيق البنك)');
    if (!b.invoiceDataUrl) throw bad('أرفق الفاتورة (صورة أو PDF)');
    const rh = checkReceipt(b.receiptDataUrl, user);
    const receipt = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'إشعار الدفع' }).fileName;
    const invoice = saveDataUrl(b.invoiceDataUrl, { visibility: 'private', field: 'الفاتورة' }).fileName;
    const out = storePay(Number(params.id), user, { reference: b.reference, amount: b.amount, receipt, invoice });
    keepReceipt(rh, 'statement_payment', out.payment.id, user.id);
    audit(user, 'statement.store_paid', 'statement', out.statement.id, { amount: out.payment.amount, reference: out.payment.reference });
    return out;
  });
  r.get('/api/merchant/statements/:id', guard, ({ user, params }) => {
    const st = myStatement(user, params.id);
    if (st.status === 'pending_review') throw notFound('الكشف غير موجود');
    return { statement: st, ...statementLines(st) };
  });
  r.post('/api/merchant/statements/:id/confirm', guard, ({ user, params }) => {
    myStatement(user, params.id);
    const st = partyConfirm(Number(params.id), user);
    audit(user, 'statement.store_confirmed', 'statement', st.id, {});
    return { statement: st };
  });
  r.post('/api/merchant/statements/:id/dispute', guard, ({ user, params, body }) => {
    myStatement(user, params.id);
    const b = parse({ reason: v.str({ min: 5, max: 500 }) }, body);
    const st = partyDispute(Number(params.id), user, b.reason);
    audit(user, 'statement.disputed', 'statement', st.id, { reason: b.reason });
    return { statement: st };
  });

  r.get('/api/merchant/settlements', guard, ({ user }) => {
    const s = myStore(user);
    return { balance: storeBalance(s.id), settlements: q.all('SELECT id, amount, method, reference, note, balance_after, created_at FROM merchant_settlements WHERE store_id = ? ORDER BY id DESC LIMIT 100', s.id) };
  });

  // ---- Analytics ----
  r.get('/api/merchant/analytics', guard, ({ user }) => {
    const s = myStore(user);
    const tz = `+${config.timezoneOffsetHours} hours`; // days are Khartoum days, not UTC days
    const day = (offset) => q.get(`SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal),0) AS revenue, COALESCE(SUM(subtotal - commission_amount - ad_fee - (courier_fee - delivery_fee)),0) AS net
      FROM orders WHERE store_id = ? AND status = 'DELIVERED' AND date(created_at, ?) = date('now', ?, ?)`, s.id, tz, tz, `-${offset} day`);
    const series = Array.from({ length: 7 }, (_, i) => ({ date: q.get("SELECT date('now', ?, ?) AS d", tz, `-${6 - i} day`).d, ...day(6 - i) }));
    const totals = q.get(`SELECT
      SUM(CASE WHEN status='DELIVERED' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN status='REJECTED' THEN 1 ELSE 0 END) AS rejected,
      SUM(CASE WHEN status='CANCELLED' THEN 1 ELSE 0 END) AS cancelled,
      COUNT(*) AS total FROM orders WHERE store_id = ? AND created_at >= datetime('now','-7 day')`, s.id);
    const top = q.all(`SELECT i.name, SUM(i.qty) AS qty, SUM(i.line_total) AS revenue FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.store_id = ? AND o.status = 'DELIVERED' AND o.created_at >= datetime('now','-30 day') GROUP BY i.name ORDER BY qty DESC LIMIT 5`, s.id);
    return { today: day(0), week: series, totals, top, rating: s.rating_count ? Math.round((s.rating_sum / s.rating_count) * 10) / 10 : null, ratingCount: s.rating_count };
  });
}
