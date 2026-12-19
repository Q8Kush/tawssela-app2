// Courier endpoints: availability, dispatch requests, active delivery workflow, wallet.
import { policyNumbers } from '../ai/knowledge.js';
import { q } from '../db.js';
import { bad, forbidden, notFound } from '../lib/http.js';
import { err } from '../lib/security.js';
import { checkHandover, handoverRequired } from '../lib/handover.js';
import { v, parse } from '../lib/validate.js';
import { requireRole, audit, verifyPassword } from '../lib/auth.js';
import { saveDataUrl } from '../lib/files.js';
import { roadKm, haversineKm } from '../lib/geo.js';
import { publish } from '../lib/events.js';
import { courierPosition, courierEarnings } from '../lib/ledger.js';
import { getOrder, orderDetail, courierArrived, courierPickup, courierDepart, courierDeliver, courierFail, courierCodLocked, STATUS_AR } from '../lib/orders.js';
import { openShift, closeShift, respondOffer, courierEligibility, shiftSummary, gpsMaxAgeSec } from '../lib/dispatch.js';
import { getStatement } from '../lib/statements.js';
import { requestCourierSettlement } from '../lib/dailyclose.js';
import { limit } from '../lib/security.js';
import { getSetting } from '../db.js';
import { notifyAdmins } from './auth.js';

const guard = requireRole('courier');
const ACTIVE_COURIER = ['PREPARING', 'READY_FOR_PICKUP', 'PICKED_UP', 'ON_THE_WAY'];

function profile(user) {
  const p = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', user.id);
  if (!p) throw notFound('ملف المندوب غير موجود');
  return p;
}
function approved(user) {
  const p = profile(user);
  if (p.approval_status !== 'approved') throw forbidden('حسابك غير مفعل بعد');
  return p;
}
const sharePct = () => Number(getSetting('courier_delivery_share_pct', 40));
/** Courier's earning for an order: approved share of the delivery charge + tip (legacy orders: full fee + tip). */
const payout = (o) => ((o.payment_method === 'direct_store' || o.kind === 'errand') ? (o.courier_share ?? Math.round((o.courier_fee * (o.courier_share_pct ?? sharePct())) / 100)) + o.tip : o.courier_fee + o.tip);

export function registerCourier(r) {
  r.get('/api/courier/me', guard, ({ user }) => {
    const p = profile(user);
    const city = q.get('SELECT id, name_ar, cod_cap FROM cities WHERE id = ?', p.city_id);
    const lock = courierCodLocked(user.id, p.city_id);
    const today = q.get("SELECT COUNT(*) AS trips, COALESCE(SUM(COALESCE(courier_share, courier_fee) + tip),0) AS earned FROM orders WHERE courier_id = ? AND status = 'DELIVERED' AND date(delivered_at) = date('now')", user.id);
    const shift = p.shift_id ? q.get('SELECT * FROM courier_shifts WHERE id = ?', p.shift_id) : null;
    return {
      profile: { ...p, rating: p.rating_count ? Math.round((p.rating_sum / p.rating_count) * 10) / 10 : null },
      city, position: courierPosition(user.id), earnings: courierEarnings(user.id), codLocked: lock.locked && lock.cashHeld > 0, codCap: lock.cap, today,
      shift: shift ? { ...shift, ...shiftSummary(user.id, shift.started_at) } : null,
      eligibility: courierEligibility(user.id), gpsMaxAgeSec: gpsMaxAgeSec(), sharePct: sharePct(), shareText: policyNumbers().courierShare,
    };
  });

  // ---- Shifts ----
  r.post('/api/courier/shift/open', guard, ({ user, body }) => {
    approved(user);
    const b = parse({ lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }) }, body);
    const s = openShift(user, b);
    audit(user, 'courier.shift_opened', 'shift', s.id, {});
    return { shift: s };
  });
  // Closing the shift also asks for the day's settlement (unless settle: false): the finance team is notified to transfer.
  r.post('/api/courier/shift/close', guard, ({ user, body }) => {
    const b = parse({ settle: v.bool({ optional: true }) }, body || {});
    const s = closeShift(user);
    audit(user, 'courier.shift_closed', 'shift', s.id, { deliveries: s.deliveries, earnings: s.earnings });
    const statement = b.settle === false ? null : requestCourierSettlement(user);
    if (statement) { audit(user, 'courier.settlement_requested', 'statement', statement.id, { amount: statement.closing_balance }); publish('admin', 'badges', {}); }
    return { shift: s, statement };
  });
  r.post('/api/courier/settlement/request', guard, ({ user }) => {
    limit(`settle-req:${user.id}`, 10, 3600e3);
    const statement = requestCourierSettlement(user);
    if (!statement) throw bad('ما في أرباح جديدة للتسوية');
    audit(user, 'courier.settlement_requested', 'statement', statement.id, { amount: statement.closing_balance });
    publish('admin', 'badges', {});
    return { statement };
  });
  // After the transfer: the courier confirms it arrived, or says it did not (the finance team is alerted).
  r.post('/api/courier/statements/:id/ack', guard, ({ user, params, body }) => {
    const b = parse({ received: v.bool(), note: v.str({ max: 300, optional: true }) }, body);
    const s = q.get("SELECT * FROM statements WHERE id = ? AND party_type = 'courier' AND party_id = ?", Number(params.id), user.id);
    if (!s) throw notFound('الكشف غير موجود');
    if (!q.get("SELECT 1 FROM statement_payments WHERE statement_id = ? AND status = 'verified'", s.id)) throw bad('لسه ما في تحويل مسجّل على الكشف ده');
    if (b.received) {
      q.run("UPDATE statements SET party_ack_at = datetime('now'), party_ack_issue = NULL WHERE id = ?", s.id);
      audit(user, 'courier.payout_received', 'statement', s.id, {});
    } else {
      if (!b.note || b.note.trim().length < 3) throw bad('اكتب شنو المشكلة (مثلاً: المبلغ ما وصل أو ناقص)');
      q.run('UPDATE statements SET party_ack_at = NULL, party_ack_issue = ? WHERE id = ?', b.note.trim(), s.id);
      audit(user, 'courier.payout_not_received', 'statement', s.id, { note: b.note.trim() });
      notifyAdmins(`⚠️ ${user.name}: التحويل ما وصله`, `كشف #${s.id}: ${b.note.trim()}`, '#/payouts');
    }
    return { statement: getStatement(s.id) };
  });
  r.get('/api/courier/shifts', guard, ({ user }) => ({ shifts: q.all('SELECT * FROM courier_shifts WHERE courier_id = ? ORDER BY id DESC LIMIT 60', user.id) }));
  // Backwards-compatible toggle used by older app versions.
  r.post('/api/courier/online', guard, ({ user, body }) => {
    const b = parse({ online: v.bool(), lat: v.num({ optional: true }), lng: v.num({ optional: true }) }, body);
    const p = approved(user);
    if (b.online) { if (!p.shift_id) openShift(user, { lat: b.lat ?? p.lat, lng: b.lng ?? p.lng }); } else if (p.shift_id) closeShift(user);
    return { online: b.online };
  });

  r.post('/api/courier/location', guard, ({ user, body }) => {
    approved(user);
    const b = parse({ lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }) }, body);
    q.run("UPDATE courier_profiles SET lat = ?, lng = ?, location_at = datetime('now') WHERE user_id = ?", b.lat, b.lng, user.id);
    const active = q.get(`SELECT id, customer_id FROM orders WHERE courier_id = ? AND status IN ('PICKED_UP','ON_THE_WAY','PREPARING','READY_FOR_PICKUP')`, user.id);
    if (active) publish(`user:${active.customer_id}`, 'courier_location', { orderId: active.id, lat: b.lat, lng: b.lng });
    return { ok: true };
  });

  // ---- Offers (sent by the dispatch engine to one eligible courier at a time) ----
  const offerView = (f) => {
    const o = q.get(`SELECT o.*, s.name AS store_name, s.address AS store_address, s.logo, s.lat AS store_lat, s.lng AS store_lng FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = ?`, f.order_id);
    return {
      id: f.id, orderId: o.id, code: o.code, expiresAt: f.expires_at, secondsLeft: Math.max(0, Math.round(q.get("SELECT (julianday(?) - julianday('now')) * 86400 AS s", f.expires_at).s)),
      ...(o.kind === 'errand'
        ? { store_name: `📦 مشوار: ${o.errand_item}`, store_address: `${o.pickup_label} — ${o.pickup_details}`, logo: '📦', errand: true }
        : { store_name: o.store_name, store_address: o.store_address, logo: o.logo }),
      vertical: o.vertical, address_label: o.address_label, toStoreKm: f.distance_km, tripKm: o.distance_km,
      payout: payout(o), share: payout(o) - (o.tip || 0), tip: o.tip || 0, deliveryFee: o.courier_fee, sharePct: o.courier_share_pct ?? sharePct(), payment: o.kind === 'errand' ? 'مدفوع مسبقاً لزول فود — لا تحصيل' : 'العميل يدفع للمتجر مباشرة — لا تحصيل',
    };
  };
  r.get('/api/courier/offers', guard, ({ user }) => {
    approved(user);
    return { offers: q.all("SELECT * FROM delivery_offers WHERE courier_id = ? AND status = 'offered' AND expires_at > datetime('now')", user.id).map(offerView), eligibility: courierEligibility(user.id) };
  });
  r.post('/api/courier/offers/:id/accept', guard, ({ user, params }) => {
    approved(user);
    const r2 = respondOffer(Number(params.id), user, true);
    return { order: orderDetail(r2.order.id) };
  });
  r.post('/api/courier/offers/:id/reject', guard, ({ user, params }) => {
    approved(user);
    respondOffer(Number(params.id), user, false);
    return { ok: true };
  });

  r.get('/api/courier/active', guard, ({ user }) => {
    approved(user);
    const o = q.get(`SELECT id FROM orders WHERE courier_id = ? AND status IN (${ACTIVE_COURIER.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, user.id, ...ACTIVE_COURIER);
    if (!o) return { order: null };
    const d = orderDetail(o.id);
    return { order: { ...d, payout: payout(d), cashToCollect: ['cod'].includes(d.payment_method) ? d.total : 0, handoverRequired: handoverRequired(), handoverLocked: (d.handover_fails || 0) >= 5 } };
  });

  const step = (fn) => ({ user, params }) => {
    approved(user);
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    fn(o, user);
    return { order: orderDetail(o.id) };
  };
  r.post('/api/courier/orders/:id/arrived', guard, step(courierArrived));
  r.post('/api/courier/orders/:id/pickup', guard, step(courierPickup));
  r.post('/api/courier/orders/:id/depart', guard, step(courierDepart));
  // Handing over: a photo at the door (asked for on orders sent to someone else) goes to the sender as proof.
  r.post('/api/courier/orders/:id/deliver', guard, ({ user, params, body }) => {
    approved(user);
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    const b = parse({ photo: v.str({ max: 8_000_000, optional: true }), farReason: v.str({ min: 3, max: 200, optional: true }), handover: v.str({ max: 80, optional: true }), via: v.oneOf(['qr', 'code'], { optional: true }) }, body || {});
    if (!['PICKED_UP', 'ON_THE_WAY'].includes(o.status) || o.courier_id !== user.id) courierDeliver(o, user); // the usual «not yours / not yet» answers
    checkHandover(o, b.handover); // the customer's QR code (or its 4 digits) is the proof of handover
    const confirmed = handoverRequired();
    // Handing over far from the drop-off (by the courier's last fresh GPS fix) needs a reason, which management sees.
    const me = q.get('SELECT lat, lng, location_at FROM courier_profiles WHERE user_id = ?', user.id);
    const fresh = me?.lat != null && me.location_at && Date.now() - Date.parse(String(me.location_at).replace(' ', 'T') + 'Z') < 3 * 60e3;
    const offKm = fresh && o.lat != null ? Math.round(haversineKm(me.lat, me.lng, o.lat, o.lng) * 10) / 10 : null;
    const limitKm = Number(getSetting('deliver_max_km', 1)) || 1;
    if (!confirmed && offKm !== null && offKm > limitKm && !b.farReason) throw err(409, `موقعك بعيد ${offKm} كم عن عنوان التسليم — لو سلّمت الطلب في مكان تاني اكتب السبب`, `You are ${offKm} km from the drop-off — give a reason if you handed it over elsewhere`, { code: 'FAR_FROM_DROPOFF', km: offKm });
    const photo = b.photo ? saveDataUrl(b.photo, { visibility: 'public', field: 'proof' }).url : null;
    courierDeliver(o, user, photo);
    q.run('UPDATE orders SET handover_by = ? WHERE id = ?', confirmed ? (b.via || 'code') : null, o.id);
    if (offKm !== null) q.run('UPDATE orders SET delivered_off_km = ?, delivered_off_reason = ?, needs_review = CASE WHEN ? THEN 1 ELSE needs_review END WHERE id = ?', offKm, offKm > limitKm ? b.farReason || null : null, offKm > limitKm && !confirmed ? 1 : 0, o.id);
    if (offKm !== null && offKm > limitKm) audit(user, 'order.delivered_far', 'order', o.id, { km: offKm, reason: b.farReason });
    return { order: orderDetail(o.id) };
  });
  r.post('/api/courier/orders/:id/fail', guard, ({ user, params, body }) => {
    approved(user);
    const b = parse({ reason: v.str({ min: 3, max: 300 }) }, body);
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    courierFail(o, user, b.reason);
    return { order: orderDetail(o.id) };
  });

  // Where Tawseela sends the courier's daily earnings.
  const PAYOUT_METHODS = { bankak: 'بنكك (بنك الخرطوم)', fawry: 'فوري (بنك فيصل)', ocash: 'أوكاش (أم درمان الوطني)', other: 'حساب بنكي آخر' };
  r.get('/api/courier/payout', guard, ({ user }) => {
    const p = q.get('SELECT payout_method, payout_account, payout_name FROM courier_profiles WHERE user_id = ?', user.id) || {};
    return { method: p.payout_method || '', account: p.payout_account || '', name: p.payout_name || '', methods: PAYOUT_METHODS };
  });
  r.put('/api/courier/payout', guard, ({ user, body }) => {
    const b = parse({ method: v.oneOf(Object.keys(PAYOUT_METHODS)), account: v.str({ min: 4, max: 34 }), name: v.str({ min: 3, max: 60 }), password: v.str({ max: 200, optional: true }) }, body);
    const account = b.account.replace(/[\s-]/g, '');
    if (!/^[0-9]{4,30}$/.test(account)) throw bad('رقم الحساب أرقام فقط');
    // Changing an existing account moves where the money goes: it needs the password and the administration is told.
    const cur = q.get('SELECT p.payout_account, u.password_hash FROM courier_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = ?', user.id);
    const changing = cur?.payout_account && cur.payout_account !== account;
    if (changing) {
      limit(`payout-change:${user.id}`, 5, 3600e3);
      if (!b.password || !verifyPassword(b.password, cur.password_hash)) throw bad('اكتب كلمة المرور لتغيير حساب استلام الأرباح');
    }
    q.run('UPDATE courier_profiles SET payout_method = ?, payout_account = ?, payout_name = ? WHERE user_id = ?', b.method, account, b.name.trim(), user.id);
    audit(user, 'courier.payout_account', 'user', user.id, { method: b.method, last4: account.slice(-4), changed: !!changing });
    if (changing) notifyAdmins(`🏦 ${user.name} غيّر حساب استلام الأرباح`, `من …${String(cur.payout_account).slice(-4)} إلى …${account.slice(-4)} — تأكد قبل التحويل الجاي`, '#/payouts');
    return { method: b.method, account, name: b.name.trim(), methods: PAYOUT_METHODS };
  });
  r.get('/api/courier/wallet', guard, ({ user }) => {
    const p = profile(user);
    const trips = q.all(`SELECT o.id, o.code, o.payment_method, o.total, o.courier_fee, o.courier_share, o.tip, o.delivered_at, o.settlement_id, o.courier_statement_id, s.name AS store_name
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.courier_id = ? AND o.status = 'DELIVERED' ORDER BY o.id DESC LIMIT 100`, user.id).map((t) => ({ ...t, earning: payout(t) }));
    const settlements = q.all('SELECT st.*, u.name AS settled_by_name FROM settlements st JOIN users u ON u.id = st.settled_by WHERE st.courier_id = ? ORDER BY st.id DESC LIMIT 50', user.id);
    const statements = q.all("SELECT id FROM statements WHERE party_type = 'courier' AND party_id = ? ORDER BY id DESC LIMIT 30", user.id).map((x) => getStatement(x.id));
    const lock = courierCodLocked(user.id, p.city_id);
    const unstated = q.get("SELECT COUNT(*) AS n FROM orders WHERE courier_id = ? AND status = 'DELIVERED' AND courier_statement_id IS NULL AND settlement_id IS NULL", user.id).n;
    return { position: courierPosition(user.id), earnings: courierEarnings(user.id), codCap: lock.cap, codLocked: lock.locked && lock.cashHeld > 0, trips, settlements, statements, unstated, sharePct: sharePct(), shareText: policyNumbers().courierShare };
  });

  r.post('/api/courier/resubmit', guard, ({ user, body }) => {
    const p = profile(user);
    if (p.approval_status !== 'rejected') throw bad('لا يمكن إعادة الإرسال في الحالة الحالية');
    const b = parse({
      vehicleType: v.oneOf(['motorcycle', 'car', 'bicycle']), plate: v.str({ max: 20, optional: true }),
      idDoc: v.str({ max: 8_000_000, optional: true }), licenseDoc: v.str({ max: 8_000_000, optional: true }), photo: v.str({ max: 8_000_000, optional: true }),
    }, body);
    const save = (d, f) => (d ? saveDataUrl(d, { visibility: 'private', field: f }).fileName : null);
    const lic = save(b.licenseDoc, 'licenseDoc') || p.license_doc;
    if (b.vehicleType !== 'bicycle' && (!b.plate || !lic)) throw bad('رقم اللوحة ورخصة القيادة مطلوبان');
    q.run(`UPDATE courier_profiles SET vehicle_type = ?, plate = ?, id_doc = COALESCE(?, id_doc), license_doc = ?, photo = COALESCE(?, photo),
      approval_status = 'pending', rejection_reason = NULL WHERE user_id = ?`, b.vehicleType, b.plate || '', save(b.idDoc, 'idDoc'), lic, save(b.photo, 'photo'), user.id);
    audit(user, 'courier.resubmitted', 'courier', user.id, {});
    notifyAdmins('مندوب أعاد رفع المستندات', `${user.name} بانتظار المراجعة`, '#/couriers');
    return { ok: true };
  });
}
