// Courier dispatch: shifts, eligibility, and one-at-a-time delivery offers with a response deadline.
// Eligibility (all required): same city · open shift · fresh GPS · no active delivery · no pending offer ·
// approved and not suspended · not already offered this order.
import { q, tx, getSetting } from '../db.js';
import { bad, conflict, forbidden, notFound } from './http.js';
import { roadKm } from './geo.js';
import { publishOrder, publish, notify } from './events.js';

export const ACTIVE_DELIVERY = ['PREPARING', 'READY_FOR_PICKUP', 'PICKED_UP', 'ON_THE_WAY'];
export const offerTimeoutSec = () => Number(getSetting('offer_timeout_sec', 60));
export const gpsMaxAgeSec = () => Number(getSetting('gps_max_age_sec', 180));

const event = (orderId, status, note, actorId = null, role = 'system') =>
  q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', orderId, status, status, actorId, role, note);

const activeDeliverySql = `SELECT 1 FROM orders o WHERE o.courier_id = c.user_id AND o.status IN (${ACTIVE_DELIVERY.map((s) => `'${s}'`).join(',')})`;

/** Explain why a courier is (not) eligible right now. */
export function courierEligibility(courierId, cityId = null) {
  const c = q.get(`SELECT c.*, u.status AS user_status, (julianday('now') - julianday(c.location_at)) * 86400 AS gps_age,
    EXISTS(${activeDeliverySql}) AS busy FROM courier_profiles c JOIN users u ON u.id = c.user_id WHERE c.user_id = ?`, courierId);
  if (!c) return { ok: false, reasons: ['المندوب غير موجود'] };
  const reasons = [];
  if (c.approval_status !== 'approved') reasons.push('الحساب غير معتمد أو موقوف');
  if (c.user_status !== 'active') reasons.push('الحساب موقوف');
  if (!c.shift_id) reasons.push('لا توجد وردية مفتوحة');
  if (c.gps_age === null || c.lat === null) reasons.push('موقع GPS غير متاح');
  else if (c.gps_age > gpsMaxAgeSec()) reasons.push('موقع GPS قديم');
  if (c.busy) reasons.push('لديه توصيل نشط');
  if (cityId && c.city_id !== Number(cityId)) reasons.push('خارج مدينة الطلب');
  return { ok: !reasons.length, reasons, gpsAgeSec: c.gps_age === null ? null : Math.round(c.gps_age), shiftId: c.shift_id };
}

/** Couriers eligible for an order, nearest to the store first. */
export function eligibleCouriers(order) {
  const store = order.kind === 'errand' ? { lat: order.pickup_lat, lng: order.pickup_lng } : q.get('SELECT lat, lng FROM stores WHERE id = ?', order.store_id);
  return q.all(`SELECT c.user_id, c.lat, c.lng, u.name FROM courier_profiles c JOIN users u ON u.id = c.user_id
    WHERE c.city_id = ? AND c.approval_status = 'approved' AND u.status = 'active' AND u.fraud_blocked_at IS NULL AND c.shift_id IS NOT NULL
      AND c.lat IS NOT NULL AND c.location_at IS NOT NULL AND (julianday('now') - julianday(c.location_at)) * 86400 <= ?
      AND NOT EXISTS (${activeDeliverySql})
      AND NOT EXISTS (SELECT 1 FROM delivery_offers f WHERE f.courier_id = c.user_id AND f.status = 'offered')
      AND NOT EXISTS (SELECT 1 FROM delivery_offers f WHERE f.courier_id = c.user_id AND f.order_id = ?)`, order.city_id, gpsMaxAgeSec(), order.id)
    .map((c) => ({ ...c, km: roadKm(c, store) }))
    .sort((a, b) => a.km - b.km);
}

/** An order can be offered to couriers once the store accepted it and confirmed the payment (or when it is ready). */
export const dispatchable = (o) => o.status === 'READY_FOR_PICKUP' || (o.status === 'PREPARING' && (o.payment_method !== 'direct_store' || o.payment_status === 'confirmed'));

/** Offer an accepted, paid order to the nearest eligible courier. Returns the offer, or null if nobody is eligible. */
export function dispatchOrder(orderId) {
  return tx(() => {
    const order = q.get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order || !dispatchable(order) || order.courier_id) return null;
    const open = q.get("SELECT * FROM delivery_offers WHERE order_id = ? AND status = 'offered'", orderId);
    if (open) return open;
    const [c] = eligibleCouriers(order);
    if (!c) {
      if (order.courier_status) { q.run('UPDATE orders SET courier_status = NULL WHERE id = ?', orderId); publishOrder(q.get('SELECT * FROM orders WHERE id = ?', orderId)); }
      return null;
    }
    const secs = offerTimeoutSec();
    const r = q.run("INSERT INTO delivery_offers(order_id, courier_id, distance_km, expires_at) VALUES (?,?,?, datetime('now', ?))", orderId, c.user_id, c.km, `+${secs} seconds`);
    q.run("UPDATE orders SET courier_status = 'COURIER_OFFERED', updated_at = datetime('now') WHERE id = ?", orderId);
    event(orderId, order.status, `تم إرسال عرض التوصيل إلى ${c.name}`);
    const offer = q.get('SELECT * FROM delivery_offers WHERE id = ?', Number(r.lastInsertRowid));
    notify(c.user_id, '🛵 طلب توصيل جديد', `الطلب ${order.code} — لديك ${secs} ثانية للرد`, '#/');
    publish(`user:${c.user_id}`, 'offer', { id: offer.id, orderId, expiresAt: offer.expires_at });
    publishOrder(q.get('SELECT * FROM orders WHERE id = ?', orderId));
    return offer;
  });
}

/** Withdraw any open offer for an order (cancellation, manual assignment). */
export function withdrawOffers(orderId) {
  const open = q.all("SELECT * FROM delivery_offers WHERE order_id = ? AND status = 'offered'", orderId);
  for (const o of open) {
    q.run("UPDATE delivery_offers SET status = 'withdrawn', responded_at = datetime('now') WHERE id = ?", o.id);
    publish(`user:${o.courier_id}`, 'offer', { id: o.id, orderId, withdrawn: true });
  }
  return open.length;
}

/** Courier accepts or rejects an offer. */
export function respondOffer(offerId, courier, accept) {
  return tx(() => {
    const offer = q.get('SELECT * FROM delivery_offers WHERE id = ? AND courier_id = ?', offerId, courier.id);
    if (!offer) throw notFound('العرض غير موجود');
    if (offer.status !== 'offered') throw conflict('هذا العرض لم يعد متاحاً');
    const expired = q.get("SELECT datetime('now') > ? AS x", offer.expires_at).x;
    if (expired) {
      q.run("UPDATE delivery_offers SET status = 'expired', responded_at = datetime('now') WHERE id = ?", offer.id);
      q.run("UPDATE orders SET courier_status = NULL WHERE id = ? AND courier_id IS NULL", offer.order_id);
      dispatchOrder(offer.order_id);
      throw conflict('انتهت مهلة الرد على العرض');
    }
    const order = q.get('SELECT * FROM orders WHERE id = ?', offer.order_id);
    if (!accept) {
      q.run("UPDATE delivery_offers SET status = 'rejected', responded_at = datetime('now') WHERE id = ?", offer.id);
      q.run("UPDATE orders SET courier_status = NULL WHERE id = ? AND courier_id IS NULL", order.id);
      event(order.id, order.status, `اعتذر ${courier.name} عن العرض`, courier.id, 'courier');
      dispatchOrder(order.id);
      return { offer: q.get('SELECT * FROM delivery_offers WHERE id = ?', offer.id), order: null };
    }
    const elig = courierEligibility(courier.id, order.city_id);
    const blocking = elig.reasons.filter((r) => r !== 'موقع GPS قديم');
    if (blocking.length) throw forbidden(`لا يمكنك قبول العرض: ${blocking.join('، ')}`);
    const r = q.run("UPDATE orders SET courier_id = ?, courier_status = 'COURIER_ACCEPTED', updated_at = datetime('now') WHERE id = ? AND courier_id IS NULL AND status IN ('PREPARING','READY_FOR_PICKUP')", courier.id, order.id);
    if (!r.changes) {
      q.run("UPDATE delivery_offers SET status = 'withdrawn', responded_at = datetime('now') WHERE id = ?", offer.id);
      throw conflict('لم يعد الطلب متاحاً');
    }
    q.run("UPDATE delivery_offers SET status = 'accepted', responded_at = datetime('now') WHERE id = ?", offer.id);
    event(order.id, order.status, `قبل المندوب ${courier.name} الطلب`, courier.id, 'courier');
    const o = q.get('SELECT * FROM orders WHERE id = ?', order.id);
    publishOrder(o);
    notify(o.customer_id, 'المندوب في الطريق للمتجر', `${courier.name} قبل توصيل طلبك ${o.code}`, `#/order/${o.id}`);
    const store = q.get('SELECT owner_id FROM stores WHERE id = ?', o.store_id);
    notify(store.owner_id, `مندوب للطلب ${o.code}`, `${courier.name} في الطريق لاستلام الطلب`, '#/orders');
    return { offer: q.get('SELECT * FROM delivery_offers WHERE id = ?', offer.id), order: o };
  });
}

/** Expire overdue offers and retry dispatch for ready orders still waiting for a courier. */
export function runDispatch() {
  const overdue = q.all("SELECT * FROM delivery_offers WHERE status = 'offered' AND expires_at < datetime('now')");
  for (const o of overdue) {
    q.run("UPDATE delivery_offers SET status = 'expired', responded_at = datetime('now') WHERE id = ? AND status = 'offered'", o.id);
    q.run("UPDATE orders SET courier_status = NULL WHERE id = ? AND courier_id IS NULL", o.order_id);
    publish(`user:${o.courier_id}`, 'offer', { id: o.id, orderId: o.order_id, expired: true });
  }
  const waiting = q.all("SELECT id FROM orders WHERE courier_id IS NULL AND (status = 'READY_FOR_PICKUP' OR (status = 'PREPARING' AND (payment_method <> 'direct_store' OR payment_status = 'confirmed')))");
  let sent = 0;
  for (const w of waiting) if (dispatchOrder(w.id)) sent++;
  return { expired: overdue.length, sent };
}

// ---------------- Shifts ----------------
export function openShift(courier, { lat, lng }) {
  return tx(() => {
    const p = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', courier.id);
    if (!p || p.approval_status !== 'approved') throw forbidden('حسابك غير مفعل');
    if (p.shift_id) throw conflict('لديك وردية مفتوحة بالفعل');
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw bad('يجب تفعيل الموقع (GPS) لبدء الوردية');
    // Millisecond start: a delivery finished the same second the previous shift closed must not count in this one.
    const r = q.run("INSERT INTO courier_shifts(courier_id, city_id, started_at) VALUES (?,?, strftime('%Y-%m-%d %H:%M:%f','now'))", courier.id, p.city_id);
    const shiftId = Number(r.lastInsertRowid);
    q.run("UPDATE courier_profiles SET shift_id = ?, online = 1, lat = ?, lng = ?, location_at = datetime('now') WHERE user_id = ?", shiftId, lat, lng, courier.id);
    publish('admin', 'courier', { id: courier.id, online: true });
    return q.get('SELECT * FROM courier_shifts WHERE id = ?', shiftId);
  });
}

/** Earnings & deliveries completed by a courier inside a time window (both payment models). */
export function shiftSummary(courierId, startedAt, endedAt = null) {
  return q.get(`SELECT COUNT(*) AS deliveries, COALESCE(SUM(COALESCE(courier_share, courier_fee) + tip), 0) AS earnings FROM orders
    WHERE courier_id = ? AND status = 'DELIVERED' AND julianday(delivered_at) > julianday(?) AND (? IS NULL OR julianday(delivered_at) <= julianday(?))`,
  courierId, startedAt, endedAt, endedAt);
}

export function closeShift(courier, { force = false } = {}) {
  return tx(() => {
    const p = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', courier.id);
    if (!p?.shift_id) throw conflict('لا توجد وردية مفتوحة');
    const active = q.get(`SELECT code FROM orders WHERE courier_id = ? AND status IN (${ACTIVE_DELIVERY.map(() => '?').join(',')})`, courier.id, ...ACTIVE_DELIVERY);
    if (active && !force) throw conflict(`لا يمكن إغلاق الوردية أثناء توصيل نشط (الطلب ${active.code})`);
    for (const o of q.all("SELECT * FROM delivery_offers WHERE courier_id = ? AND status = 'offered'", courier.id)) {
      q.run("UPDATE delivery_offers SET status = 'withdrawn', responded_at = datetime('now') WHERE id = ?", o.id);
      q.run('UPDATE orders SET courier_status = NULL WHERE id = ? AND courier_id IS NULL', o.order_id);
    }
    const shift = q.get('SELECT * FROM courier_shifts WHERE id = ?', p.shift_id);
    q.run("UPDATE courier_shifts SET ended_at = strftime('%Y-%m-%d %H:%M:%f','now') WHERE id = ?", shift.id);
    const sum = shiftSummary(courier.id, shift.started_at, q.get('SELECT ended_at FROM courier_shifts WHERE id = ?', shift.id).ended_at);
    q.run('UPDATE courier_shifts SET deliveries = ?, earnings = ? WHERE id = ?', sum.deliveries, sum.earnings, shift.id);
    q.run('UPDATE courier_profiles SET shift_id = NULL, online = 0 WHERE user_id = ?', courier.id);
    publish('admin', 'courier', { id: courier.id, online: false });
    return q.get('SELECT * FROM courier_shifts WHERE id = ?', shift.id);
  });
}
