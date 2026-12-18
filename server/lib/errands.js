// «وصّل لي»: the courier carries something ready from one place to another (documents, a parcel, keys, a meal from
// home…). No store is involved, so the customer pays the trip to ZOL FOOD's own account; finance confirms the transfer,
// the trip goes to the nearest courier, and the courier's share is settled with his daily earnings.
// An errand is an order (kind = 'errand') on a hidden per-city system store, so dispatch, courier screens, chat,
// complaints and tracking all work unchanged; the pickup point lives on the order itself.
import crypto from 'node:crypto';
import { q, tx, getSetting } from '../db.js';
import { bad, conflict, notFound } from './http.js';
import { roadKm, deliveryFee, surgeNow, courierPctFor } from './geo.js';
import { publishOrder, notify } from './events.js';
import { postJournal } from './ledger.js';
import { dispatchOrder } from './dispatch.js';
import { regFeeConfig } from './regfee.js';
import { financeStaff } from './statements.js';
import { STATUS, transition, getOrder } from './orders.js';

export const SIZES = { small: { ar: 'صغير — ظرف، مفاتيح، كيس', factor: 1 }, medium: { ar: 'متوسط — كرتونة أو شنطة', factor: 1.2 }, large: { ar: 'كبير — يحتاج مساحة', factor: 1.5 } };

/** Owner settings: on/off, minimum trip price. */
export const errandConfig = () => ({ enabled: getSetting('errands_enabled', true) !== false, minFee: Number(getSetting('errands_min_fee', 0)) || 0 });

/** ZOL FOOD's account the customer transfers to (the same account stores pay their registration fee into). */
export const platformBank = () => regFeeConfig().bank;

/** The hidden store errands hang on, one per city (created on first use). */
export function errandStore(cityId) {
  const s = q.get('SELECT * FROM stores WHERE city_id = ? AND is_system = 1', cityId);
  if (s) return s;
  const owner = q.get("SELECT id FROM users WHERE role = 'super_admin' ORDER BY id LIMIT 1") || q.get("SELECT id FROM users WHERE role IN ('admin','super_admin') ORDER BY id LIMIT 1");
  const city = q.get('SELECT * FROM cities WHERE id = ?', cityId);
  if (!owner || !city) throw notFound('المدينة غير متاحة');
  const r = q.run(`INSERT INTO stores(owner_id, city_id, name, vertical, logo, lat, lng, address, approval_status, is_system)
    VALUES (?, ?, 'مشاوير زول فود', 'supermarket', '📦', ?, ?, 'خدمة وصّل لي', 'suspended', 1)`, owner.id, cityId, city.lat, city.lng);
  return q.get('SELECT * FROM stores WHERE id = ?', Number(r.lastInsertRowid));
}

/** Price of a trip: the city's delivery tariff on the pickup→drop-off distance (busy-time pricing included) × size. */
export function errandQuote({ pickup, dropoff, size, cityId }) {
  const c = errandConfig();
  if (!c.enabled) throw bad('خدمة «وصّل لي» متوقفة مؤقتاً');
  const city = q.get('SELECT * FROM cities WHERE id = ? AND active = 1', cityId);
  if (!city) throw bad('الخدمة غير متاحة في هذه المدينة حالياً');
  const s = SIZES[size];
  if (!s) throw bad('اختار حجم الغرض');
  const km = roadKm(pickup, dropoff);
  if (km > Number(getSetting('errands_max_km', 40))) throw bad(`المسافة ${km} كم أبعد من نطاق «وصّل لي» في ${city.name_ar}`);
  if (km < 0.1) throw bad('مكان الاستلام والتسليم نفس المكان');
  const fee = Math.max(c.minFee, Math.ceil((deliveryFee(city, km) * s.factor) / 50) * 50);
  return { distanceKm: km, fee, total: fee, size, sizeAr: s.ar, surge: surgeNow(city.id), bank: platformBank(), etaMinutes: Math.round(15 + km * 3) };
}

/** Book a trip; waits for finance to confirm the transfer before any courier is asked. */
export function placeErrand({ user, b, pickup, dropoff, receipt }) {
  return tx(() => {
    const qt = errandQuote({ pickup, dropoff, size: b.size, cityId: dropoff.city_id });
    if (!qt.bank) throw conflict('حساب زول فود البنكي لم يُضبط بعد — تواصل مع الدعم');
    const store = errandStore(dropoff.city_id);
    let code; do code = 'ZM' + crypto.randomInt(100000, 999999); while (q.get('SELECT 1 FROM orders WHERE code = ?', code));
    const rc = b.recipient;
    const r = q.run(`INSERT INTO orders(code, customer_id, store_id, city_id, address_label, address_details, lat, lng, status, payment_method, payment_ref, payment_status,
      subtotal, delivery_fee, courier_fee, service_fee, discount, tip, total, commission_pct, commission_amount, distance_km, notes, vertical, kind,
      pickup_label, pickup_details, pickup_lat, pickup_lng, pickup_name, pickup_phone, errand_item, errand_size, payment_receipt, payment_receipt_at, track_token, recipient_name, recipient_phone, gift_note,
      pay_bank_name, pay_account_no, pay_account_name, surge_pct, surge_reason)
      VALUES (?,?,?,?,?,?,?,?,?, 'platform_bank', ?, 'pending', 0, ?, ?, 0, 0, 0, ?, 0, 0, ?, ?, 'supermarket', 'errand', ?,?,?,?,?,?,?,?,?, datetime('now'),?,?,?,?,?,?,?,?,?)`,
    code, user.id, store.id, dropoff.city_id, dropoff.label, dropoff.details, dropoff.lat, dropoff.lng, STATUS.PLACED, b.paymentRef,
    qt.fee, qt.fee, qt.total, qt.distanceKm, b.notes || '',
    pickup.label, pickup.details, pickup.lat, pickup.lng, b.pickupName, b.pickupPhone, b.item, b.size, receipt, crypto.randomBytes(12).toString('base64url'),
    rc?.name || null, rc?.phone || null, rc?.note || null, qt.bank.name || null, qt.bank.accountNo, qt.bank.accountName || null, qt.surge?.pct || 0, qt.surge?.reason || null);
    const id = Number(r.lastInsertRowid);
    q.run('UPDATE orders SET courier_share_pct = ? WHERE id = ?', courierPctFor(qt.distanceKm), id);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', id, null, STATUS.PLACED, user.id, 'customer', 'مشوار وصّل لي');
    const o = getOrder(id);
    publishOrder(o);
    for (const f of financeStaff()) notify(f.id, `📦 مشوار جديد ${code} — ${qt.fee.toLocaleString('en-US')} ج.س`, `تحويل رقم ${b.paymentRef} — طابقه مع حساب زول فود وأكّد`, '#/errands');
    return o;
  });
}

/** Finance confirms (→ courier search) or rejects (→ cancelled) the customer's transfer. */
export function decideErrand(order, staff, approve, reason = '') {
  if (!order || order.kind !== 'errand') throw notFound('المشوار غير موجود');
  if (order.status !== STATUS.PLACED || order.payment_status !== 'pending') throw conflict('تم البت في هذا المشوار مسبقاً');
  if (approve) {
    const o = transition({ orderId: order.id, from: [STATUS.PLACED], to: STATUS.READY_FOR_PICKUP, actor: { id: staff.id, role: 'admin' }, note: 'تأكيد التحويل', set: { payment_status: 'confirmed', accepted_at: new Date().toISOString() } });
    notify(o.customer_id, 'تم تأكيد الدفع ✅', `مشوارك ${o.code} — بنبحث ليك عن أقرب مندوب`, `#/order/${o.id}`);
    dispatchOrder(o.id);
    return getOrder(o.id);
  }
  const o = transition({ orderId: order.id, from: [STATUS.PLACED], to: STATUS.CANCELLED, actor: { id: staff.id, role: 'admin' }, note: reason || 'التحويل غير مطابق', set: { payment_status: 'rejected', cancel_reason: reason || 'التحويل غير مطابق' } });
  notify(o.customer_id, 'تعذّر تأكيد التحويل', `${reason || 'التحويل غير مطابق'} — تواصل معنا من الدردشة لو حوّلت فعلاً`, `#/order/${o.id}`);
  return o;
}

/** Delivered trip: the fee is already in ZOL FOOD's bank; the courier is owed his share. */
export function postErrandDelivered(o) {
  return postJournal({
    type: 'errand_delivered', refType: 'order', refId: o.id, memo: `مشوار ${o.code}`, segment: null,
    lines: [
      { account: 'PLATFORM_BANK', amount: o.courier_fee + o.tip },
      { account: 'PLATFORM_DELIVERY_SHARE', amount: -o.platform_delivery_share },
      { account: 'COURIER_PAYABLE', partyType: 'courier', partyId: o.courier_id, amount: -(o.courier_share + o.tip) },
    ],
  });
}
