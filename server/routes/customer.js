// Customer endpoints: addresses, quotes, orders, cancellation, ratings, prescriptions.
import { handoverPayload, handoverCode, handoverVisible, handoverRequired } from '../lib/handover.js';
import { q, tx, getSetting } from '../db.js';
import { bad, notFound, conflict } from '../lib/http.js';
import { v, parse, phone } from '../lib/validate.js';
import { requireRole, audit } from '../lib/auth.js';
import { saveDataUrl } from '../lib/files.js';
import { limit } from '../lib/security.js';
import * as loyalty from '../lib/loyalty.js';
import { once } from '../lib/idem.js';
import { storeCard } from './public.js';
import { assertFreshRef, normRef } from '../lib/payref.js';
import { checkReceipt, keepReceipt } from '../lib/fraud.js';
import { walletConfig, walletView, requestTopup } from '../lib/wallet.js';
import { refundForOrder, lastRefundAccount, setRefundAccount, customerRefundAnswer, REFUND_AR } from '../lib/refunds.js';
import { errandQuote, placeErrand, SIZES, errandConfig } from '../lib/errands.js';
import { quote, placeOrder, orderDetail, getOrder, cancelOrder, STATUS_AR, isSudanPhone, abroadCurrency } from '../lib/orders.js';

const guard = requireRole('customer');

const itemShape = v.obj({
  productId: v.int({ min: 1 }), qty: v.int({ min: 1, max: 99 }),
  optionIds: v.arr(v.int({ min: 1 }), { optional: true, max: 30 }),
  exclusions: v.str({ max: 200, optional: true }), note: v.str({ max: 200, optional: true }),
});
const cartShape = {
  storeId: v.int({ min: 1 }), items: v.arr(itemShape, { min: 1, max: 60 }), addressId: v.int({ min: 1 }),
  promoCode: v.str({ max: 30, optional: true }), tip: v.int({ min: 0, max: 100000, optional: true }),
  paymentMethod: v.oneOf(['direct_store']), payWith: v.oneOf(['transfer', 'wallet'], { optional: true }), paymentRef: v.str({ max: 40, optional: true }), receiptDataUrl: v.str({ max: 8_000_000, optional: true }),
  forOther: v.bool({ optional: true }), usePoints: v.bool({ optional: true }),
  recipient: v.obj({ name: v.str({ min: 2, max: 60 }), phone, note: v.str({ max: 200, optional: true }) }, { optional: true }),
  adCampaignId: v.int({ min: 1, optional: true }), notes: v.str({ max: 300, optional: true }), rxFile: v.str({ max: 40, optional: true, pattern: /^[a-f0-9]{24}\.(jpg|png|webp|pdf)$/ }), pharmacistNote: v.str({ max: 300, optional: true }),
};
const addressShape = {
  label: v.str({ min: 1, max: 40 }), cityId: v.int({ min: 1 }), details: v.str({ min: 3, max: 250 }),
  lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }),
};

function ownAddress(user, id) {
  const a = q.get('SELECT * FROM addresses WHERE id = ? AND user_id = ?', id, user.id);
  if (!a) throw notFound('العنوان غير موجود');
  return a;
}
function ownOrder(user, id) {
  const o = getOrder(Number(id));
  if (!o || o.customer_id !== user.id) throw notFound('الطلب غير موجود');
  return o;
}
const publicQuote = (qt) => ({
  lines: qt.lines, subtotal: qt.subtotal, deliveryFee: qt.deliveryFee, serviceFee: qt.serviceFee, tip: qt.tip, discount: qt.discount,
  promoCode: qt.promoCode, promoError: qt.promoError, total: qt.total, distanceKm: qt.distanceKm, etaMinutes: qt.etaMinutes,
  requiresRx: qt.requiresRx, busy: qt.busy, minOrder: qt.minOrder, freeDelivery: !!qt.store.free_delivery, abroad: qt.abroad, abroadFee: qt.abroadFee, fx: qt.fx, surge: qt.surge, pointsUsed: qt.pointsUsed, pointsDiscount: qt.pointsDiscount,
});

export function registerCustomer(r) {
  r.get('/api/customer/addresses', guard, ({ user }) => ({ addresses: q.all('SELECT * FROM addresses WHERE user_id = ? ORDER BY id DESC', user.id) }));
  r.post('/api/customer/addresses', guard, ({ user, body }) => {
    const b = parse(addressShape, body);
    if (!q.get('SELECT 1 FROM cities WHERE id = ?', b.cityId)) throw bad('المدينة غير موجودة');
    const res = q.run('INSERT INTO addresses(user_id, label, city_id, details, lat, lng) VALUES (?,?,?,?,?,?)', user.id, b.label, b.cityId, b.details, b.lat, b.lng);
    return { address: q.get('SELECT * FROM addresses WHERE id = ?', Number(res.lastInsertRowid)) };
  });
  r.put('/api/customer/addresses/:id', guard, ({ user, params, body }) => {
    ownAddress(user, Number(params.id));
    const b = parse(addressShape, body);
    q.run('UPDATE addresses SET label=?, city_id=?, details=?, lat=?, lng=? WHERE id=?', b.label, b.cityId, b.details, b.lat, b.lng, Number(params.id));
    return { address: q.get('SELECT * FROM addresses WHERE id = ?', Number(params.id)) };
  });
  r.delete('/api/customer/addresses/:id', guard, ({ user, params }) => {
    ownAddress(user, Number(params.id));
    q.run('DELETE FROM addresses WHERE id = ?', Number(params.id));
    return { ok: true };
  });

  r.post('/api/customer/quote', guard, ({ user, body }) => {
    const b = parse(cartShape, { ...body, paymentMethod: 'direct_store' });
    const a = ownAddress(user, b.addressId);
    return { quote: publicQuote(quote({ ...b, userId: user.id, address: a })) };
  });

  r.post('/api/customer/prescriptions', guard, ({ user, body }) => {
    const b = parse({ dataUrl: v.str({ max: 8_000_000 }) }, body);
    const f = saveDataUrl(b.dataUrl, { visibility: 'private', field: 'prescription' });
    audit(user, 'rx.uploaded', 'file', null, { file: f.fileName });
    return { fileName: f.fileName };
  });

  // ⭐ points, invite code, favourites
  r.get('/api/customer/loyalty', guard, ({ user }) => {
    const c = loyalty.loyaltyConfig();
    return { enabled: c.enabled, referralEnabled: c.referralEnabled, balance: loyalty.pointsBalance(user.id), pointValue: c.pointValue, minRedeem: c.minRedeem, earnPer1000: c.earnPer1000,
      welcomePoints: c.welcomePoints, inviterPoints: c.inviterPoints, history: loyalty.pointsHistory(user.id), refCode: c.referralEnabled ? loyalty.refCode(user.id) : null,
      invited: q.get('SELECT COUNT(*) AS n FROM users WHERE referred_by = ?', user.id).n };
  });
  r.get('/api/customer/favorites', guard, ({ user, query }) => {
    const ids = loyalty.favIds(user.id);
    const city = q.get('SELECT * FROM cities WHERE id = ?', Number(query.cityId) || user.city_id);
    const stores = ids.length && city ? q.all(`SELECT * FROM stores WHERE id IN (${ids.map(() => '?').join(',')}) AND approval_status = 'approved'`, ...ids).map((s) => storeCard(s, s.city_id === city.id ? city : q.get('SELECT * FROM cities WHERE id = ?', s.city_id))) : [];
    return { ids, stores };
  });
  r.post('/api/customer/favorites/:storeId', guard, ({ user, params, body }) => {
    const id = Number(params.storeId);
    if (!q.get("SELECT 1 FROM stores WHERE id = ? AND approval_status = 'approved'", id)) throw notFound('المتجر غير موجود');
    return { ids: loyalty.toggleFav(user.id, id, !!body?.on) };
  });

  // «وصّل لي»: a trip between two of the customer's saved places, paid to ZOL FOOD's account.
  const errandShape = {
    pickupAddressId: v.int({ min: 1 }), addressId: v.int({ min: 1 }), size: v.oneOf(Object.keys(SIZES)), item: v.str({ min: 2, max: 120 }),
    pickupName: v.str({ min: 2, max: 60, optional: true }), notes: v.str({ max: 300, optional: true }),
    recipient: v.obj({ name: v.str({ min: 2, max: 60 }), phone, note: v.str({ max: 200, optional: true }) }, { optional: true }),
  };
  errandShape.pickupPhone = (val, f) => (val === undefined || val === null || val === '' ? undefined : phone(val, f));
  const places = (user, b) => {
    const pickup = ownAddress(user, b.pickupAddressId), dropoff = ownAddress(user, b.addressId);
    if (pickup.city_id !== dropoff.city_id) throw bad('مكان الاستلام والتسليم لازم يكونوا في نفس المدينة');
    return { pickup, dropoff };
  };
  r.get('/api/customer/errands/config', guard, () => ({ ...errandConfig(), sizes: Object.entries(SIZES).map(([k, x]) => ({ key: k, ar: x.ar })) }));
  r.post('/api/customer/errands/quote', guard, ({ user, body }) => {
    const b = parse({ ...errandShape, item: v.str({ max: 120, optional: true }) }, body);
    const { pickup, dropoff } = places(user, b);
    return { quote: errandQuote({ pickup, dropoff, size: b.size, cityId: dropoff.city_id }) };
  });
  r.post('/api/customer/errands', guard, ({ user, body, req }) => once(req, user, 'errand', () => {
    limit(`errand:${user.id}`, 10, 3600e3, 'مشاوير كثيرة خلال ساعة، حاول لاحقاً');
    const b = parse({ ...errandShape, paymentRef: v.str({ min: 4, max: 40 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    if (b.recipient && !isSudanPhone(b.recipient.phone)) throw bad('رقم المستلم لازم يكون رقم سوداني');
    assertFreshRef(b.paymentRef, { by: user });
    const { pickup, dropoff } = places(user, b);
    const rh = checkReceipt(b.receiptDataUrl, user);
    const receipt = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receipt' });
    const o = placeErrand({ user, b: { ...b, paymentRef: b.paymentRef.trim(), pickupName: b.pickupName || user.name, pickupPhone: b.pickupPhone || user.phone }, pickup, dropoff, receipt: receipt.fileName });
    keepReceipt(rh, 'errand', o.id, user.id);
    audit(user, 'errand.placed', 'order', o.id, { code: o.code, fee: o.total });
    return { order: orderDetail(o.id) };
  }));

  r.post('/api/customer/orders', guard, ({ user, body, req }) => once(req, user, 'order', () => {
    limit(`order-place:${user.id}`, Number(process.env.ORDER_HOURLY_CAP || 15), 3600e3, 'طلبات كثيرة خلال ساعة، حاول لاحقاً');
    const b = parse(cartShape, body);
    const a = ownAddress(user, b.addressId);
    if (b.rxFile && !q.get("SELECT 1 FROM audit_logs WHERE action = 'rx.uploaded' AND actor_id = ? AND details LIKE ?", user.id, `%"${b.rxFile}"%`)) {
      throw bad('ملف الوصفة غير صالح');
    }
    // Bank transfer to the store: the order arrives with the transfer number and the receipt photo.
    const wallet = b.payWith === 'wallet';
    if (wallet && !walletConfig().enabled) throw conflict('الدفع من المحفظة غير متاح حالياً');
    const ref = wallet ? '' : String(b.paymentRef || '').trim();
    if (!wallet && ref.length < 4) throw bad('اكتب رقم عملية التحويل كما يظهر في إيصال بنكك');
    if (!wallet && !b.receiptDataUrl) throw bad('أرفق صورة إيصال التحويل');
    if (b.recipient && !isSudanPhone(b.recipient.phone)) throw bad('رقم المستلم لازم يكون رقم سوداني (يبدأ بـ 09 أو 01 أو ‎+249)');
    if (!b.recipient && !isSudanPhone(user.phone)) throw bad('رقمك من خارج السودان: اكتب اسم ورقم الشخص اللي بيستلم الطلب');
    const store = q.get('SELECT bank_account_no FROM stores WHERE id = ?', b.storeId);
    if (!store?.bank_account_no) throw bad('هذا المتجر لم يضف حسابه البنكي بعد، فلا يمكن الدفع له حالياً');
    // One transfer pays for one order: the same transaction number can't be used again at the same store.
    // One transfer pays for one order, once — at any store, by anyone, whatever happened to that order.
    if (wallet) {
      const order = placeOrder({ user, input: { ...b, paymentRef: null }, address: a, rxFile: b.rxFile });
      audit(user, 'order.paid_wallet', 'order', order.id, { code: order.code, total: order.total });
      return { order: orderDetail(order.id) };
    }
    if (normRef(ref).length < 4) throw bad('اكتب رقم عملية التحويل كما يظهر في إيصال بنكك');
    assertFreshRef(ref, { by: user });
    const rh = checkReceipt(b.receiptDataUrl, user);
    const receipt = saveDataUrl(b.receiptDataUrl, { visibility: 'private', field: 'receipt' });
    const order = placeOrder({ user, input: { ...b, paymentRef: ref }, address: a, rxFile: b.rxFile });
    keepReceipt(rh, 'order', order.id, user.id);
    q.run("UPDATE orders SET payment_receipt = ?, payment_receipt_at = datetime('now') WHERE id = ?", receipt.fileName, order.id);
    audit(user, 'order.receipt_uploaded', 'order', order.id, { code: order.code, at: 'checkout' });
    return { order: orderDetail(order.id) };
  }));

  // ---- «محفظتي»: top up by transfer to ZOL FOOD, pay orders from the balance (lib/wallet.js) ----
  r.get('/api/customer/wallet', guard, ({ user }) => walletView(user.id));
  r.post('/api/customer/wallet/topups', guard, ({ user, body, req }) => once(req, user, 'wallet-topup', () => {
    limit(`wallet-topup:${user.id}`, 6, 3600e3, 'طلبات شحن كثيرة خلال ساعة، حاول لاحقاً');
    const b = parse({ amount: v.int({ min: 1, max: 100_000_000 }), paymentRef: v.str({ min: 4, max: 40 }), receiptDataUrl: v.str({ max: 8_000_000 }) }, body);
    const t = requestTopup(user, b);
    audit(user, 'wallet.topup_requested', 'wallet_topup', t.id, { amount: t.amount, ref: t.pay_ref });
    return { topup: { id: t.id, amount: t.amount, status: t.status }, wallet: walletView(user.id) };
  }));

  r.get('/api/customer/orders', guard, ({ user }) => ({
    orders: q.all(`SELECT o.id, o.code, o.status, o.total, o.created_at, o.store_id, s.name AS store_name, s.logo, s.vertical,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count,
      (SELECT COUNT(*) FROM reviews r WHERE r.order_id = o.id) AS review_count
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 100`, user.id)
      .map((o) => ({ ...o, status_ar: STATUS_AR[o.status] })),
  }));

  r.post('/api/customer/orders/:id/refund-account', guard, ({ user, params, body }) => {
    limit(`refund-acc:${user.id}`, 20, 3600e3);
    const b = parse({ bank: v.oneOf(['بنكك', 'فوري']), accountNo: v.str({ min: 6, max: 30, pattern: /^[0-9 -]+$/ }), accountName: v.str({ min: 5, max: 80 }) }, body);
    const o = ownOrder(user, params.id);
    const r0 = setRefundAccount(o.id, user, { bank: b.bank, accountNo: b.accountNo.replace(/[ -]/g, ''), accountName: b.accountName.trim() });
    return { refund: { status: r0.status, statusAr: REFUND_AR[r0.status], dueAt: r0.due_at } };
  });
  r.post('/api/customer/orders/:id/refund-answer', guard, ({ user, params, body }) => {
    const b = parse({ received: v.bool(), note: v.str({ max: 300, optional: true }) }, body);
    const o = ownOrder(user, params.id);
    const r0 = customerRefundAnswer(o.id, user, b.received, b.note || '');
    return { refund: { status: r0.status, statusAr: REFUND_AR[r0.status] } };
  });
  r.get('/api/customer/orders/:id', guard, ({ user, params }) => {
    const o = ownOrder(user, params.id);
    const d = orderDetail(o.id);
    if (d.courier) { delete d.courier.photo; }
    d.fx = abroadCurrency(user.phone, d.total);
    delete d.handover_fails;
    const rf = refundForOrder(o.id); // a paid order that will not be delivered: the store returns the transfer
    if (rf) d.refund = { status: rf.status, statusAr: REFUND_AR[rf.status], amount: rf.amount, bank: rf.customer_bank, accountNo: rf.customer_account_no, accountName: rf.customer_account_name, dueAt: rf.due_at, storeRef: rf.store_ref, zolRef: rf.zol_ref, suggest: rf.customer_account_no ? null : lastRefundAccount(user.id) };
    // The handover code the courier scans; only the customer (and the recipient's tracking link) ever sees it.
    if (handoverRequired() && handoverVisible(o)) d.handover = { code: handoverCode(o), qr: handoverPayload(o), forRecipient: !!o.recipient_name, locked: (o.handover_fails || 0) >= 5 };
    // While the store checks a transfer, tell the customer how long it may take at most (then it auto-cancels).
    if (d.status === 'PLACED' && d.payment_method === 'direct_store' && d.payment_status !== 'confirmed' && d.payment_receipt) {
      const mins = Number(getSetting('merchant_accept_timeout_paid_min', 20)) || Number(getSetting('merchant_accept_timeout_min', 8));
      const from = Date.parse(`${(d.payment_receipt_at || d.created_at).replace(' ', 'T')}Z`);
      d.payment_wait = { since: new Date(from).toISOString(), deadline: new Date(from + mins * 60e3).toISOString(), minutes: mins, serverNow: new Date().toISOString() };
    }
    return { order: d };
  });

  r.post('/api/customer/orders/:id/cancel', guard, ({ user, params, body }) => {
    const o = ownOrder(user, params.id);
    const b = parse({ reason: v.str({ min: 2, max: 200 }) }, body);
    cancelOrder(o, { id: user.id, role: 'customer' }, b.reason);
    return { order: orderDetail(o.id) };
  });

  r.post('/api/customer/orders/:id/rate', guard, ({ user, params, body }) => {
    const o = ownOrder(user, params.id);
    if (o.status !== 'DELIVERED') throw conflict('يمكنك التقييم بعد استلام الطلب فقط');
    const b = parse({
      storeRating: v.int({ min: 1, max: 5 }), storeComment: v.str({ max: 300, optional: true }),
      courierRating: v.int({ min: 1, max: 5, optional: true }), courierComment: v.str({ max: 300, optional: true }),
    }, body);
    tx(() => {
      if (q.get("SELECT 1 FROM reviews WHERE order_id = ? AND target_type = 'store'", o.id)) throw conflict('تم تقييم هذا الطلب مسبقاً');
      q.run("INSERT INTO reviews(order_id, target_type, target_id, customer_id, rating, comment) VALUES (?, 'store', ?, ?, ?, ?)", o.id, o.store_id, user.id, b.storeRating, b.storeComment || '');
      q.run('UPDATE stores SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE id = ?', b.storeRating, o.store_id);
      if (b.courierRating && o.courier_id) {
        q.run("INSERT INTO reviews(order_id, target_type, target_id, customer_id, rating, comment) VALUES (?, 'courier', ?, ?, ?, ?)", o.id, o.courier_id, user.id, b.courierRating, b.courierComment || '');
        q.run('UPDATE courier_profiles SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ?', b.courierRating, o.courier_id);
      }
    });
    return { order: orderDetail(o.id) };
  });

  // Reorder: returns the cart lines still available, so the client can rebuild its cart.
  r.get('/api/customer/orders/:id/reorder', guard, ({ user, params }) => {
    const o = ownOrder(user, params.id);
    const items = q.all('SELECT i.*, p.in_stock, p.active, p.price FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ?', o.id);
    const available = items.filter((i) => i.active && i.in_stock);
    if (!available.length) throw bad('المنتجات في هذا الطلب لم تعد متوفرة');
    return {
      storeId: o.store_id,
      items: available.map((i) => ({ productId: i.product_id, qty: i.qty, name: i.name, optionIds: JSON.parse(i.modifiers).map((m) => m.id), modifiers: JSON.parse(i.modifiers), exclusions: i.exclusions, note: i.note })),
      skipped: items.length - available.length,
    };
  });

  r.get('/api/customer/orders/:id/receipt', guard, ({ user, params }) => {
    const o = ownOrder(user, params.id);
    if (o.status !== 'DELIVERED') throw conflict('الفاتورة متاحة بعد التوصيل');
    return { order: orderDetail(o.id) };
  });
}
