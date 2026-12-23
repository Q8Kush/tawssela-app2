// Order engine: pricing/quotes, promo validation, placement, and an atomic state machine.
import { openRefund } from './refunds.js';
import { handoverCode, handoverRequired } from './handover.js';
import { attributeOrder } from './ads.js';
import crypto from 'node:crypto';
import { q, tx, getSetting } from '../db.js';
import { bad, conflict, notFound, forbidden } from './http.js';
import { roadKm, deliveryFee, storeAvailability, etaMinutes, surgeNow, courierPctFor } from './geo.js';
import { publishOrder, notify } from './events.js';
import { postOrderDelivered, postOrderDeliveredDirect, splitDelivery, courierPosition } from './ledger.js';
import { holdForOrder, releaseHold } from './wallet.js';
import { dispatchOrder, withdrawOffers } from './dispatch.js';
import { postErrandDelivered } from './errands.js';
import { redeemFor, onDelivered } from './loyalty.js';

export const STATUS = {
  PLACED: 'PLACED',
  PREPARING: 'PREPARING',          // store accepted
  READY_FOR_PICKUP: 'READY_FOR_PICKUP',
  PICKED_UP: 'PICKED_UP',
  ON_THE_WAY: 'ON_THE_WAY',
  DELIVERED: 'DELIVERED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  DELIVERY_FAILED: 'DELIVERY_FAILED',
};
// Courier sub-status while the order is READY_FOR_PICKUP: offered → accepted → arrived. RIDER_ASSIGNED is legacy.
export const COURIER_STATUS = { OFFERED: 'COURIER_OFFERED', ACCEPTED: 'COURIER_ACCEPTED', RIDER_ASSIGNED: 'RIDER_ASSIGNED', ARRIVED_AT_STORE: 'ARRIVED_AT_STORE' };
export const TERMINAL = [STATUS.DELIVERED, STATUS.REJECTED, STATUS.CANCELLED, STATUS.DELIVERY_FAILED];
export const ACTIVE = Object.values(STATUS).filter((s) => !TERMINAL.includes(s));
export const DISPATCHABLE = [STATUS.READY_FOR_PICKUP];
export const PAYMENT_METHODS = ['direct_store'];

export const STATUS_AR = {
  PLACED: 'بانتظار قبول المتجر', PREPARING: 'قيد التحضير', READY_FOR_PICKUP: 'جاهز للاستلام', PICKED_UP: 'تم الاستلام من المتجر',
  ON_THE_WAY: 'في الطريق إليك', DELIVERED: 'تم التوصيل', REJECTED: 'رفضه المتجر', CANCELLED: 'ملغي', DELIVERY_FAILED: 'تعذّر التوصيل',
};
export const CANCEL_STAGE_AR = {
  before_acceptance: 'قبل قبول المتجر', after_acceptance: 'أثناء التحضير (بعد القبول)', waiting_courier: 'جاهز وبانتظار مندوب',
  after_courier_assignment: 'بعد تعيين المندوب', after_pickup: 'بعد الاستلام من المتجر',
};

/** Validate a promo code against the cart context. Returns { promo, discount }. */
export function validatePromo(code, { userId, cityId, vertical, subtotal, deliveryFee: fee }) {
  const promo = q.get('SELECT * FROM promo_codes WHERE code = ? COLLATE NOCASE', String(code).trim());
  if (!promo || !promo.active) throw bad('كود الخصم غير صحيح أو غير مفعل');
  if (promo.user_id && promo.user_id !== userId) throw bad('هذا الكود خاص بعميل آخر');
  const now = new Date().toISOString();
  if (promo.starts_at && now < promo.starts_at) throw bad('كود الخصم لم يبدأ بعد');
  if (promo.ends_at && now > promo.ends_at) throw bad('انتهت صلاحية كود الخصم');
  if (promo.city_id && promo.city_id !== cityId) throw bad('كود الخصم غير متاح في هذه المدينة');
  if (promo.vertical && promo.vertical !== vertical) throw bad('كود الخصم غير صالح لهذا النوع من المتاجر');
  if (subtotal < promo.min_subtotal) throw bad(`الحد الأدنى لاستخدام الكود ${promo.min_subtotal} ج.س`);
  if (promo.usage_limit !== null && promo.used_count >= promo.usage_limit) throw bad('تم استنفاد عدد مرات استخدام الكود');
  if (userId) {
    const used = q.get("SELECT COUNT(*) AS n FROM orders WHERE customer_id=? AND promo_code=? COLLATE NOCASE AND status NOT IN ('CANCELLED','REJECTED')", userId, promo.code).n;
    if (used >= promo.per_user_limit) throw bad('لقد استخدمت هذا الكود من قبل');
  }
  let discount = 0;
  if (promo.type === 'percent') discount = Math.floor((subtotal * promo.value) / 100);
  else if (promo.type === 'fixed') discount = promo.value;
  else discount = fee;
  if (promo.max_discount !== null && promo.type !== 'free_delivery') discount = Math.min(discount, promo.max_discount);
  discount = Math.min(discount, subtotal + fee);
  return { promo, discount };
}

/**
 * Price a cart. Throws 400 with an Arabic reason on any business-rule violation.
 * @param {{ userId:number, storeId:number, items:{productId:number, qty:number, optionIds:number[], exclusions?:string, note?:string}[], address:{lat:number,lng:number,city_id:number}, promoCode?:string|null, tip?:number, paymentMethod?:string, strictPromo?:boolean }} input
 */
export function quote(input) {
  const store = q.get('SELECT * FROM stores WHERE id = ?', input.storeId);
  if (!store || store.approval_status !== 'approved') throw notFound('المتجر غير متاح');
  const city = q.get('SELECT * FROM cities WHERE id = ?', store.city_id);
  if (!city.active) throw bad('الخدمة غير متاحة حالياً في هذه المدينة');
  const avail = storeAvailability(store);
  if (!avail.open) throw bad(avail.reason);
  if (input.address.city_id !== store.city_id) throw bad('عنوان التوصيل في مدينة مختلفة عن مدينة المتجر');
  if (!input.items.length) throw bad('السلة فارغة');

  const lines = [];
  const issues = [];
  let requiresRx = false;
  for (const it of input.items) {
    const p = q.get('SELECT * FROM products WHERE id = ? AND store_id = ?', it.productId, store.id);
    if (!p || !p.active) { issues.push({ productId: it.productId, reason: 'المنتج لم يعد متوفراً' }); continue; }
    if (!p.in_stock) { issues.push({ productId: p.id, reason: `${p.name}: نفدت الكمية` }); continue; }
    const reserved = lines.filter((l) => l.productId === p.id).reduce((s, l) => s + l.qty, 0);
    if (p.stock_qty !== null && p.stock_qty < it.qty + reserved) { issues.push({ productId: p.id, reason: `${p.name}: الكمية المتوفرة ${p.stock_qty} فقط` }); continue; }
    if (p.requires_rx) requiresRx = true;
    // Modifiers
    const groups = q.all('SELECT * FROM modifier_groups WHERE product_id = ? ORDER BY sort', p.id);
    const chosen = [];
    let delta = 0;
    const optionIds = [...new Set(it.optionIds || [])];
    for (const g of groups) {
      const opts = q.all('SELECT * FROM modifier_options WHERE group_id = ? AND active = 1', g.id);
      const picked = opts.filter((o) => optionIds.includes(o.id));
      if (picked.length < g.min_select) throw bad(`${p.name}: يرجى اختيار ${g.name}`);
      if (picked.length > g.max_select) throw bad(`${p.name}: الحد الأقصى في "${g.name}" هو ${g.max_select}`);
      for (const o of picked) { chosen.push({ id: o.id, group: g.name, name: o.name, price: o.price_delta }); delta += o.price_delta; }
    }
    const known = new Set(chosen.map((c) => c.id));
    if (optionIds.some((id) => !known.has(id))) throw bad(`${p.name}: خيار إضافة غير صالح`);
    const unit = p.price + delta;
    lines.push({ productId: p.id, name: p.name, unitPrice: unit, qty: it.qty, modifiers: chosen, exclusions: it.exclusions || '', note: it.note || '', lineTotal: unit * it.qty });
  }
  if (issues.length) { const e = bad(issues[0].reason, { issues }); throw e; }

  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const minOrder = Math.max(city.min_order, store.min_order);
  if (subtotal < minOrder) throw bad(`الحد الأدنى للطلب ${minOrder} ج.س`);

  const distanceKm = roadKm(store, input.address);
  const maxKm = getSetting('max_delivery_km', 25);
  if (distanceKm > maxKm) throw bad(`العنوان خارج نطاق التوصيل (${distanceKm} كم، الحد ${maxKm} كم)`);
  const surge = surgeNow(city.id);
  const courierFee = deliveryFee(city, distanceKm);
  const fee = store.free_delivery ? 0 : courierFee;
  const sender = input.userId ? q.get('SELECT phone FROM users WHERE id = ?', input.userId) : null;
  const abroad = !!((input.recipient || input.forOther) && sender && !isSudanPhone(sender.phone));
  const abroadServiceFee = abroad ? abroadFee(subtotal) : 0;
  const serviceFee = getSetting('service_fee', 0) + abroadServiceFee;
  const tip = Math.max(0, Math.floor(input.tip || 0));

  let discount = 0, promoCode = null, promoError = null;
  if (input.promoCode) {
    try {
      const r = validatePromo(input.promoCode, { userId: input.userId, cityId: city.id, vertical: store.vertical, subtotal, deliveryFee: fee });
      discount = r.discount; promoCode = r.promo.code;
    } catch (e) {
      if (input.strictPromo) throw e;
      promoError = e.message;
    }
  }
  const pts = redeemFor(input.userId, input.usePoints, Math.max(0, fee - discount)); // «زول» points → discount paid by ZOL FOOD, at most the delivery fee
  discount += pts.amount;
  const commissionPct = store.commission_pct ?? city.commission_pct;
  const commission = Math.round((subtotal * commissionPct) / 100);
  const total = subtotal + fee + serviceFee + tip - discount;
  return {
    store, city, lines, requiresRx, subtotal, deliveryFee: fee, courierFee, serviceFee, tip, discount, promoCode, promoError, pointsUsed: pts.points, pointsDiscount: pts.amount,
    surge, abroad, abroadFee: abroadServiceFee, fx: sender ? abroadCurrency(sender.phone, total) : null, commissionPct, commission, total, distanceKm, etaMinutes: etaMinutes(store.prep_minutes, distanceKm), busy: !!avail.busy, minOrder,
  };
}

const newCode = () => 'TW' + crypto.randomInt(100000, 999999);

/** A Sudanese number (09…/01…, +249/00249/249…) — anything else is a customer ordering from abroad. */
export const isSudanPhone = (p) => { const d = String(p || '').replace(/[\s-]/g, ''); return /^0[19]\d{8}$/.test(d) || /^(\+|00)?249\d{9}$/.test(d); };
// Approximate price in the currency of a customer abroad, from the owner's reference dollar rate (Gulf currencies are
// pegged to the dollar; other countries see dollars).
const FX = [['966', 'SAR', 'ر.س', 3.75], ['971', 'AED', 'د.إ', 3.6725], ['974', 'QAR', 'ر.ق', 3.64], ['965', 'KWD', 'د.ك', 0.307], ['968', 'OMR', 'ر.ع', 0.3845], ['973', 'BHD', 'د.ب', 0.376]];
export function abroadCurrency(phone, sdg) {
  if (isSudanPhone(phone)) return null;
  const usd = Number(getSetting('fx_usd_sdg', 11000)) || 0;
  if (!(usd > 0)) return null;
  const d = String(phone || '').replace(/[\s-]/g, '').replace(/^(\+|00)/, '');
  const [, code, label, perUsd] = FX.find(([cc]) => d.startsWith(cc)) || [null, 'USD', '$', 1];
  const v = (Number(sdg) / usd) * perUsd;
  return { code, label, amount: v >= 100 ? Math.round(v) : Math.round(v * 10) / 10 };
}
/** Service fee on orders sent by a customer abroad to someone in Sudan (owner setting, default 5% of the items). */
export const abroadFee = (subtotal) => { const pct = Number(getSetting('abroad_fee_pct', 5)) || 0; return pct > 0 ? Math.round((subtotal * pct) / 100 / 100) * 100 : 0; };

export function placeOrder({ user, input, address, rxFile }) {
  return tx(() => {
    const qt = quote({ ...input, userId: user.id, address, strictPromo: true });
    if (qt.requiresRx && !rxFile) throw bad('هذا الطلب يحتوي على أدوية تتطلب وصفة طبية، يرجى إرفاق صورة الوصفة');
    if (!PAYMENT_METHODS.includes(input.paymentMethod)) throw bad('طريقة الدفع غير مدعومة — الدفع يتم مباشرة للمتجر');
    let code = newCode();
    while (q.get('SELECT 1 FROM orders WHERE code = ?', code)) code = newCode();
    const r = q.run(`INSERT INTO orders(code, customer_id, store_id, city_id, address_label, address_details, lat, lng, status, payment_method, payment_ref,
      subtotal, delivery_fee, courier_fee, service_fee, discount, tip, total, commission_pct, commission_amount, promo_code, distance_km, notes, rx_file, pharmacist_note, vertical, payment_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, ?)`,
    code, user.id, qt.store.id, qt.city.id, address.label, address.details, address.lat, address.lng, STATUS.PLACED, input.paymentMethod, input.paymentRef || null,
    qt.subtotal, qt.deliveryFee, qt.courierFee, qt.serviceFee, qt.discount, qt.tip, qt.total, qt.commissionPct, qt.commission, qt.promoCode, qt.distanceKm,
    input.notes || '', rxFile || null, input.pharmacistNote || '', qt.store.vertical, input.payWith === 'wallet' ? 'confirmed' : 'pending');
    const orderId = Number(r.lastInsertRowid);
    // Paid from the wallet: the total is reserved now, so the store sees a paid order with nothing to check.
    if (input.payWith === 'wallet') {
      q.run("UPDATE orders SET paid_by = 'wallet', payment_confirmed_at = datetime('now') WHERE id = ?", orderId);
      holdForOrder(getOrder(orderId), user.id);
    }
    const rc = input.recipient;
    q.run('UPDATE orders SET courier_share_pct = ? WHERE id = ?', courierPctFor(qt.distanceKm), orderId);
    if (qt.surge) q.run('UPDATE orders SET surge_pct = ?, surge_reason = ? WHERE id = ?', qt.surge.pct, qt.surge.reason, orderId);
    if (qt.pointsUsed) q.run('UPDATE orders SET points_used = ? WHERE id = ?', qt.pointsUsed, orderId);
    q.run('UPDATE orders SET track_token = ?, recipient_name = ?, recipient_phone = ?, gift_note = ?, abroad = ?, abroad_fee = ? WHERE id = ?',
      crypto.randomBytes(12).toString('base64url'), rc?.name || null, rc?.phone || null, rc?.note || null, qt.abroad ? 1 : 0, qt.abroadFee, orderId);
    // Keep the account the customer was shown, even if the store changes its bank details later.
    q.run('UPDATE orders SET pay_bank_name = ?, pay_account_no = ?, pay_account_name = ? WHERE id = ?', qt.store.bank_name || null, qt.store.bank_account_no || null, qt.store.bank_account_name || null, orderId);
    // Order that came from a promotion (the customer tapped the ad): pay-on-results fee owed by the store on delivery.
    const ad = attributeOrder(qt.store.id, input.adCampaignId, qt.subtotal, user.id);
    if (ad.campaignId) q.run('UPDATE orders SET ad_campaign_id = ?, ad_fee = ? WHERE id = ?', ad.campaignId, ad.fee, orderId);
    for (const l of qt.lines) {
      q.run('INSERT INTO order_items(order_id, product_id, name, unit_price, qty, modifiers, exclusions, note, line_total) VALUES (?,?,?,?,?,?,?,?,?)',
        orderId, l.productId, l.name, l.unitPrice, l.qty, JSON.stringify(l.modifiers), l.exclusions, l.note, l.lineTotal);
      const s = q.run('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty IS NOT NULL AND stock_qty >= ?', l.qty, l.productId, l.qty);
      const p = q.get('SELECT stock_qty FROM products WHERE id = ?', l.productId);
      if (p.stock_qty !== null && s.changes === 0) throw conflict('تغيرت الكمية المتوفرة، يرجى تحديث السلة');
      if (p.stock_qty === 0) q.run('UPDATE products SET in_stock = 0 WHERE id = ?', l.productId);
    }
    if (qt.promoCode) q.run('UPDATE promo_codes SET used_count = used_count + 1 WHERE code = ?', qt.promoCode);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', orderId, null, STATUS.PLACED, user.id, 'customer', '');
    const order = getOrder(orderId);
    publishOrder(order);
    notify(qt.store.owner_id, `طلب جديد ${code}`, `${qt.lines.length} صنف — ${qt.total} ج.س${order.paid_by === 'wallet' ? ' — مدفوع من محفظة زول فود (ما في تحويل تراجعه)' : ''}`, `#/orders`);
    return order;
  });
}

export const getOrder = (id) => q.get('SELECT * FROM orders WHERE id = ?', id);

export function orderDetail(id) {
  const o = getOrder(id);
  if (!o) throw notFound('الطلب غير موجود');
  o.items = q.all('SELECT * FROM order_items WHERE order_id = ?', id).map((i) => ({ ...i, modifiers: JSON.parse(i.modifiers) }));
  o.events = q.all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', id);
  o.store = q.get('SELECT id, name, vertical, logo, cover, lat, lng, address, owner_contact, city_id FROM stores WHERE id = ?', o.store_id);
  // A «وصّل لي» trip: the «store» the courier goes to is the pickup point.
  if (o.kind === 'errand') o.store = { ...o.store, name: `📦 استلام: ${o.pickup_label || 'نقطة الاستلام'}`, lat: o.pickup_lat, lng: o.pickup_lng, address: o.pickup_details, owner_contact: o.pickup_phone, pickup_name: o.pickup_name };
  o.customer = q.get('SELECT id, name, phone FROM users WHERE id = ?', o.customer_id);
  o.courier = o.courier_id ? q.get(`SELECT u.id, u.name, u.phone, c.vehicle_type, c.plate, c.lat, c.lng, c.location_at, c.photo,
    CASE WHEN c.rating_count > 0 THEN ROUND(1.0 * c.rating_sum / c.rating_count, 1) END AS rating FROM users u JOIN courier_profiles c ON c.user_id = u.id WHERE u.id = ?`, o.courier_id) : null;
  o.reviews = q.all('SELECT target_type, rating, comment FROM reviews WHERE order_id = ?', id);
  o.status_ar = STATUS_AR[o.status];
  return o;
}

/**
 * Atomic compare-and-set transition. Only succeeds if the row is still in one of `from`.
 * @param {{ orderId:number, from:string[], to:string, actor:{id:number|null, role:string}, note?:string, set?:Record<string, any>, where?:string, whereParams?:any[] }} t
 */
export function transition({ orderId, from, to, actor, note = '', set = {}, where = '', whereParams = [] }) {
  return tx(() => {
    const before = getOrder(orderId);
    if (!before) throw notFound('الطلب غير موجود');
    const cols = Object.keys(set);
    const sql = `UPDATE orders SET status = ?, updated_at = datetime('now')${cols.map((c) => `, ${c} = ?`).join('')}
      WHERE id = ? AND status IN (${from.map(() => '?').join(',')}) ${where}`;
    const r = q.run(sql, to, ...cols.map((c) => set[c]), orderId, ...from, ...whereParams);
    if (r.changes === 0) throw conflict(`لا يمكن تنفيذ الإجراء، حالة الطلب الحالية: ${STATUS_AR[before.status] || before.status}`);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', orderId, before.status, to, actor.id, actor.role, note);
    const after = getOrder(orderId);
    publishOrder(after);
    return after;
  });
}

/** Return stock and promo usage when an order is voided. */
function releaseOrder(order) {
  for (const it of q.all('SELECT product_id, qty FROM order_items WHERE order_id = ?', order.id)) {
    q.run('UPDATE products SET stock_qty = stock_qty + ?, in_stock = 1 WHERE id = ? AND stock_qty IS NOT NULL', it.qty, it.product_id);
  }
  if (order.promo_code) q.run('UPDATE promo_codes SET used_count = MAX(0, used_count - 1) WHERE code = ?', order.promo_code);
  releaseHold(order, null, STATUS_AR[order.status] || order.status); // paid from the wallet: the amount goes straight back
}

const refundNote = (o) => (o.paid_by === 'wallet' ? ' — المبلغ رجع لمحفظتك في زول فود' : o.payment_method === 'bankak' ? ' — سيتم استرداد مبلغ التحويل خلال 24 ساعة'
  : o.payment_method === 'direct_store' && o.payment_receipt ? ' — لو حوّلت المبلغ، المتجر ملزم بإرجاعه لك. لو ما رجع، قدّم شكوى من صفحة الطلب وحنتابعها معاك' : '');
/** A voided order the customer had already paid for by transfer needs a human to make sure the money goes back. */
function flagPaidVoid(o, why) {
  if (o.payment_method !== 'direct_store' || !o.payment_receipt) return;
  q.run('UPDATE orders SET needs_review = 1 WHERE id = ?', o.id);
  q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', o.id, o.status, o.status, null, 'system', `${why} — العميل أرفق إيصال تحويل: يجب التأكد من إرجاع المبلغ له`);
  openRefund(o); // the store returns the transfer within the deadline, with proof (lib/refunds.js)
}

export function merchantAccept(order, user, prepMinutes, { paymentConfirmed = false } = {}) {
  return tx(() => acceptInTx(order, user, prepMinutes, paymentConfirmed));
}
function acceptInTx(order, user, prepMinutes, paymentConfirmed) {
  // The store starts preparing only after it checked that the customer's transfer really arrived.
  if (order.payment_method === 'direct_store' && order.payment_status !== 'confirmed') {
    if (!paymentConfirmed) throw conflict('راجع إيصال التحويل وأكّد وصول المبلغ لحسابك قبل قبول الطلب');
    if (order.status !== STATUS.PLACED) throw conflict('لا يمكن قبول الطلب في حالته الحالية');
    merchantConfirmPayment(order, user);
  }
  const o = transition({ orderId: order.id, from: [STATUS.PLACED], to: STATUS.PREPARING, actor: { id: user.id, role: 'merchant' }, note: `وقت التحضير ${prepMinutes} دقيقة`, set: { prep_minutes: prepMinutes, accepted_at: new Date().toISOString() } });
  notify(o.customer_id, 'تم قبول طلبك', `المتجر أكّد وصول المبلغ ويحضّر طلبك ${o.code} — حوالي ${prepMinutes} دقيقة`, `#/order/${o.id}`);
  dispatchOrder(o.id); // offer to the nearest eligible courier so they reach the store while it prepares
  return getOrder(o.id);
}

export function merchantReject(order, user, reason) {
  return tx(() => {
    const o = transition({ orderId: order.id, from: [STATUS.PLACED], to: STATUS.REJECTED, actor: { id: user.id, role: 'merchant' }, note: reason, set: { reject_reason: reason } });
    releaseOrder(o);
    flagPaidVoid(o, 'رفض المتجر طلباً مدفوعاً');
    notify(o.customer_id, 'عذراً، تم رفض طلبك', `${reason}${refundNote(o)}`, `#/order/${o.id}`);
    return o;
  });
}

export function merchantReady(order, user) {
  const o = transition({ orderId: order.id, from: [STATUS.PREPARING], to: STATUS.READY_FOR_PICKUP, actor: { id: user.id, role: 'merchant' }, set: { ready_at: new Date().toISOString() } });
  if (o.courier_id) notify(o.courier_id, 'الطلب جاهز للاستلام', `الطلب ${o.code} جاهز في المتجر`, `#/active`);
  else dispatchOrder(o.id); // offer to the nearest eligible courier
  return getOrder(o.id);
}

/** Store confirms it received the customer's payment (direct-to-store model). */
export function merchantConfirmPayment(order, user) {
  if (order.payment_method !== 'direct_store') throw bad('هذا الطلب بنظام دفع قديم');
  if (['REJECTED', 'CANCELLED'].includes(order.status)) throw conflict('الطلب ملغي');
  const r = q.run("UPDATE orders SET payment_status = 'confirmed', payment_confirmed_at = datetime('now') WHERE id = ? AND payment_status = 'pending'", order.id);
  if (!r.changes) throw conflict('تم تأكيد الدفع مسبقاً');
  q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', order.id, order.status, order.status, user.id, 'merchant', 'أكّد المتجر استلام الدفع من العميل');
  const o = getOrder(order.id);
  publishOrder(o);
  return o;
}

/** Is a courier blocked from new cash orders because uncollected cash exceeds the city COD cap? */
export function courierCodLocked(courierId, cityId) {
  const cap = q.get('SELECT cod_cap FROM cities WHERE id = ?', cityId)?.cod_cap ?? 0;
  const pos = courierPosition(courierId);
  return { locked: pos.cashHeld >= cap, cap, ...pos };
}

function assertCourierOwns(order, courier) {
  if (!order) throw notFound('الطلب غير موجود');
  if (order.courier_id !== courier.id) throw forbidden('هذا الطلب ليس مسنداً إليك');
}

export function courierArrived(order, courier) {
  assertCourierOwns(order, courier);
  return tx(() => {
    const r = q.run("UPDATE orders SET courier_status = 'ARRIVED_AT_STORE', updated_at = datetime('now') WHERE id = ? AND courier_id = ? AND courier_status IN ('RIDER_ASSIGNED','COURIER_ACCEPTED') AND status IN ('PREPARING','READY_FOR_PICKUP')", order.id, courier.id);
    if (!r.changes) throw conflict('لا يمكن تأكيد الوصول في هذه المرحلة');
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', order.id, order.status, order.status, courier.id, 'courier', 'وصل المندوب إلى المتجر');
    const o = getOrder(order.id);
    publishOrder(o);
    return o;
  });
}

export function courierPickup(order, courier) {
  assertCourierOwns(order, courier);
  if (order.courier_status !== COURIER_STATUS.ARRIVED_AT_STORE) throw conflict('يرجى تأكيد الوصول إلى المتجر أولاً');
  if (order.status !== STATUS.READY_FOR_PICKUP) throw conflict('الطلب لم يجهز بعد من المتجر');
  return transition({ orderId: order.id, from: [STATUS.READY_FOR_PICKUP], to: STATUS.PICKED_UP, actor: { id: courier.id, role: 'courier' }, where: 'AND courier_id = ?', whereParams: [courier.id] });
}

export function courierDepart(order, courier) {
  assertCourierOwns(order, courier);
  const o = transition({ orderId: order.id, from: [STATUS.PICKED_UP], to: STATUS.ON_THE_WAY, actor: { id: courier.id, role: 'courier' }, where: 'AND courier_id = ?', whereParams: [courier.id] });
  const hc = handoverRequired() ? ` — رمز الاستلام ${handoverCode(o)}: اعرض الباركود للمندوب عند الوصول` : '';
  notify(o.customer_id, 'طلبك في الطريق', (o.recipient_name ? `المندوب في طريقه لـ ${o.recipient_name} بالطلب ${o.code} — أرسل لهم رابط التتبع فيه باركود الاستلام` : `المندوب في طريقه إليك بالطلب ${o.code}`) + hc, `#/order/${o.id}`);
  return o;
}

export function courierDeliver(order, courier, proofPhoto = null) {
  assertCourierOwns(order, courier);
  return tx(() => {
    if (proofPhoto) q.run('UPDATE orders SET proof_photo = ? WHERE id = ?', proofPhoto, order.id);
    const direct = order.payment_method === 'direct_store' || order.kind === 'errand';
    const split = splitDelivery(order.courier_fee, order.courier_share_pct ?? Number(getSetting('courier_delivery_share_pct', 40)));
    const o = transition({
      orderId: order.id, from: [STATUS.ON_THE_WAY], to: STATUS.DELIVERED, actor: { id: courier.id, role: 'courier' }, where: 'AND courier_id = ?', whereParams: [courier.id],
      set: { delivered_at: new Date().toISOString(), ...(direct ? { courier_share: split.courier, platform_delivery_share: split.platform } : {}) },
    });
    if (o.kind === 'errand') postErrandDelivered(o); else if (direct) postOrderDeliveredDirect(o); else postOrderDelivered(o);
    onDelivered(o);
    notify(o.customer_id, o.recipient_name ? `تم تسليم طلبك لـ ${o.recipient_name} 🎁` : 'تم توصيل طلبك 🎉', o.recipient_name ? (o.proof_photo || proofPhoto ? 'صورة التسليم وصلت — شوفها في تفاصيل الطلب' : 'بالهناء والشفاء لأهلك!') : 'بالهناء والشفاء! قيّم تجربتك', `#/order/${o.id}`);
    return o;
  });
}

/** Cancellation policy: customer only before store acceptance; staff (orders.intervene) any time before delivery. */
export function cancelOrder(order, actor, reason) {
  const allowed = actor.role === 'customer' ? [STATUS.PLACED] : [STATUS.PLACED, STATUS.PREPARING, STATUS.READY_FOR_PICKUP, STATUS.PICKED_UP, STATUS.ON_THE_WAY];
  if (actor.role === 'customer' && order.status !== STATUS.PLACED) throw conflict('لا يمكن إلغاء الطلب بعد قبوله من المتجر، تواصل مع الدعم');
  const stage = order.status === STATUS.PLACED ? 'before_acceptance' : order.status === STATUS.PREPARING ? 'after_acceptance'
    : [STATUS.PICKED_UP, STATUS.ON_THE_WAY].includes(order.status) ? 'after_pickup' : order.courier_id ? 'after_courier_assignment' : 'waiting_courier';
  return tx(() => {
    // No automatic charge to any party: cancellations after acceptance are flagged for financial review.
    const o = transition({ orderId: order.id, from: allowed, to: STATUS.CANCELLED, actor, note: `${CANCEL_STAGE_AR[stage]} — ${reason}`, set: { cancel_reason: reason, cancelled_by: actor.role, cancel_stage: stage, needs_review: stage === 'before_acceptance' ? 0 : 1 } });
    withdrawOffers(o.id);
    releaseOrder(o);
    flagPaidVoid(o, actor.role === 'customer' ? 'العميل ألغى طلباً حوّل مبلغه' : 'أُلغي طلب مدفوع');
    const store = q.get('SELECT owner_id FROM stores WHERE id = ?', o.store_id);
    notify(store.owner_id, `تم إلغاء الطلب ${o.code}`, `${reason}${o.payment_method === 'direct_store' && o.payment_receipt ? ' — العميل كان حوّل المبلغ: لو وصلكم، أرجعوه له' : ''}`, '#/orders');
    if (actor.role !== 'customer') notify(o.customer_id, 'تم إلغاء طلبك', `${reason}${refundNote(o)}`, `#/order/${o.id}`);
    if (o.courier_id) notify(o.courier_id, `تم إلغاء الطلب ${o.code}`, reason, '#/');
    return o;
  });
}

/** Admin reassignment: set a new courier (or null → back to dispatch pool). Not allowed after pickup. */
export function reassignOrder(order, actor, courierId) {
  return tx(() => {
    if (![STATUS.PLACED, STATUS.PREPARING, STATUS.READY_FOR_PICKUP].includes(order.status)) throw conflict('لا يمكن إعادة التعيين بعد استلام الطلب من المتجر');
    if (courierId) {
      const c = q.get("SELECT * FROM courier_profiles WHERE user_id = ? AND approval_status = 'approved'", courierId);
      if (!c) throw bad('المندوب غير موجود أو غير مفعل');
      if (c.city_id !== order.city_id) throw bad('المندوب في مدينة مختلفة');
    }
    const previous = order.courier_id;
    withdrawOffers(order.id);
    q.run("UPDATE orders SET courier_id = ?, courier_status = ?, updated_at = datetime('now') WHERE id = ?", courierId || null, courierId ? COURIER_STATUS.ACCEPTED : null, order.id);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', order.id, order.status, order.status, actor.id, actor.role, courierId ? `إعادة تعيين للمندوب #${courierId}` : 'إعادة الطلب إلى قائمة التوزيع');
    const o = getOrder(order.id);
    publishOrder(o);
    if (previous && previous !== courierId) notify(previous, `تم سحب الطلب ${o.code} منك`, 'قامت الإدارة بإعادة تعيين الطلب', '#/');
    if (courierId) notify(courierId, `تم إسناد الطلب ${o.code} إليك`, 'من قبل الإدارة', '#/active');
    else if (o.status === STATUS.READY_FOR_PICKUP) dispatchOrder(o.id);
    return getOrder(o.id);
  });
}

/** Courier reports a failed delivery (customer unreachable, wrong address…). No automatic financial consequence. */
export function courierFail(order, courier, reason) {
  assertCourierOwns(order, courier);
  return tx(() => {
    const o = transition({ orderId: order.id, from: [STATUS.PICKED_UP, STATUS.ON_THE_WAY], to: STATUS.DELIVERY_FAILED, actor: { id: courier.id, role: 'courier' }, note: reason,
      set: { failure_reason: reason, needs_review: 1 }, where: 'AND courier_id = ?', whereParams: [courier.id] });
    notify(o.customer_id, 'تعذّر توصيل طلبك', reason, `#/order/${o.id}`);
    const store = q.get('SELECT owner_id FROM stores WHERE id = ?', o.store_id);
    notify(store.owner_id, `تعذّر توصيل الطلب ${o.code}`, reason, '#/history');
    for (const s of q.all("SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin' OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission = 'orders.intervene')))")) {
      notify(s.id, `⚠️ فشل توصيل ${o.code}`, reason, '#/orders?scope=all');
    }
    return o;
  });
}
