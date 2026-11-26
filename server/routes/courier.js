// Courier endpoints: availability, dispatch requests, active delivery workflow, wallet.
import { q } from '../db.js';
import { bad, forbidden, notFound } from '../lib/http.js';
import { v, parse } from '../lib/validate.js';
import { requireRole, audit } from '../lib/auth.js';
import { saveDataUrl } from '../lib/files.js';
import { roadKm } from '../lib/geo.js';
import { publish } from '../lib/events.js';
import { courierPosition } from '../lib/ledger.js';
import { getOrder, orderDetail, courierAccept, courierArrived, courierPickup, courierDepart, courierDeliver, courierCodLocked, DISPATCHABLE, STATUS_AR } from '../lib/orders.js';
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
const payout = (o) => o.courier_fee + o.tip;

export function registerCourier(r) {
  r.get('/api/courier/me', guard, ({ user }) => {
    const p = profile(user);
    const city = q.get('SELECT id, name_ar, cod_cap FROM cities WHERE id = ?', p.city_id);
    const lock = courierCodLocked(user.id, p.city_id);
    const today = q.get("SELECT COUNT(*) AS trips, COALESCE(SUM(courier_fee + tip),0) AS earned FROM orders WHERE courier_id = ? AND status = 'DELIVERED' AND date(delivered_at) = date('now')", user.id);
    return {
      profile: { ...p, rating: p.rating_count ? Math.round((p.rating_sum / p.rating_count) * 10) / 10 : null },
      city, position: courierPosition(user.id), codLocked: lock.locked, codCap: lock.cap, today,
    };
  });

  r.post('/api/courier/online', guard, ({ user, body }) => {
    const p = approved(user);
    const b = parse({ online: v.bool() }, body);
    q.run('UPDATE courier_profiles SET online = ? WHERE user_id = ?', b.online ? 1 : 0, p.user_id);
    publish('admin', 'courier', { id: user.id, online: b.online });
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

  r.get('/api/courier/requests', guard, ({ user }) => {
    const p = approved(user);
    if (!p.online) return { requests: [], offline: true };
    const lock = courierCodLocked(user.id, p.city_id);
    const rows = q.all(`SELECT o.*, s.name AS store_name, s.lat AS store_lat, s.lng AS store_lng, s.address AS store_address, s.logo
      FROM orders o JOIN stores s ON s.id = o.store_id
      WHERE o.city_id = ? AND o.courier_id IS NULL AND o.status IN (${DISPATCHABLE.map(() => '?').join(',')}) ORDER BY o.id LIMIT 30`, p.city_id, ...DISPATCHABLE);
    const here = p.lat !== null ? { lat: p.lat, lng: p.lng } : null;
    return {
      codLocked: lock.locked,
      requests: rows.map((o) => ({
        id: o.id, code: o.code, status: o.status, status_ar: STATUS_AR[o.status], store_name: o.store_name, store_address: o.store_address, logo: o.logo,
        address_label: o.address_label, payment_method: o.payment_method, cashToCollect: o.payment_method === 'cod' ? o.total : 0,
        payout: payout(o), tripKm: o.distance_km, toStoreKm: here ? roadKm(here, { lat: o.store_lat, lng: o.store_lng }) : null,
        blocked: o.payment_method === 'cod' && lock.locked, created_at: o.created_at,
      })),
    };
  });

  r.post('/api/courier/requests/:id/accept', guard, ({ user, params }) => {
    courierAccept(Number(params.id), user);
    return { order: orderDetail(Number(params.id)) };
  });

  r.get('/api/courier/active', guard, ({ user }) => {
    approved(user);
    const o = q.get(`SELECT id FROM orders WHERE courier_id = ? AND status IN (${ACTIVE_COURIER.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, user.id, ...ACTIVE_COURIER);
    if (!o) return { order: null };
    const d = orderDetail(o.id);
    return { order: { ...d, payout: payout(d), cashToCollect: d.payment_method === 'cod' ? d.total : 0 } };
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
  r.post('/api/courier/orders/:id/deliver', guard, step(courierDeliver));

  r.get('/api/courier/wallet', guard, ({ user }) => {
    const p = profile(user);
    const trips = q.all(`SELECT o.id, o.code, o.payment_method, o.total, o.courier_fee, o.tip, o.delivered_at, o.settlement_id, s.name AS store_name
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.courier_id = ? AND o.status = 'DELIVERED' ORDER BY o.id DESC LIMIT 100`, user.id);
    const settlements = q.all('SELECT st.*, u.name AS settled_by_name FROM settlements st JOIN users u ON u.id = st.settled_by WHERE st.courier_id = ? ORDER BY st.id DESC LIMIT 50', user.id);
    const lock = courierCodLocked(user.id, p.city_id);
    return { position: courierPosition(user.id), codCap: lock.cap, codLocked: lock.locked, trips, settlements };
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
