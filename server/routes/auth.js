// Authentication, registration (customer / merchant / courier), profile, notifications, uploads, real-time stream.
import fs from 'node:fs';
import { q, tx } from '../db.js';
import { bad, forbidden, HttpError, notFound, mimeFor } from '../lib/http.js';
import { v, parse, phone, password } from '../lib/validate.js';
import { hashPassword, verifyPassword, signToken, requireAuth, loadUser, hasPerm, audit } from '../lib/auth.js';
import { saveDataUrl, privatePath } from '../lib/files.js';
import { subscribe, publish, notify } from '../lib/events.js';
import { vapidKeys } from '../lib/push.js';

const PORTAL_ROLES = { customer: ['customer'], merchant: ['merchant'], courier: ['courier'], admin: ['staff', 'super_admin'] };
export const REQUIRED_DOCS = {
  restaurant: ['commercial_registration', 'health_license'],
  supermarket: ['commercial_registration', 'health_license'],
  pharmacy: ['commercial_registration', 'health_license', 'pharmacy_permit'],
};
export const DOC_TYPES = ['commercial_registration', 'health_license', 'pharmacy_permit', 'tax_id'];

const publicUser = (u) => ({ id: u.id, role: u.role, name: u.name, phone: u.phone, email: u.email, cityId: u.city_id, permissions: u.permissions || [], cityIds: u.cityIds || [], mustChangePassword: !!u.must_change_password });
function requireTerms(body) {
  if (body?.acceptTerms !== true) throw bad('يجب الموافقة على الشروط والأحكام وسياسة الخصوصية');
}
const markTerms = (uid) => q.run("UPDATE users SET terms_accepted_at = datetime('now') WHERE id = ?", uid);

function assertPhoneFree(p) {
  if (q.get('SELECT 1 FROM users WHERE phone = ?', p)) throw new HttpError(409, 'رقم الهاتف مسجل مسبقاً');
}
function activeCity(id) {
  const c = q.get('SELECT * FROM cities WHERE id = ?', id);
  if (!c) throw bad('المدينة غير موجودة');
  return c;
}

const docShape = v.obj({ type: v.oneOf(DOC_TYPES), dataUrl: v.str({ max: 8_000_000 }), name: v.str({ max: 120, optional: true }) });

export function saveStoreDocuments(storeId, vertical, docs, { partial = false } = {}) {
  const types = docs.map((d) => d.type);
  if (partial) types.push(...q.all('SELECT doc_type FROM store_documents WHERE store_id = ?', storeId).map((x) => x.doc_type));
  for (const t of REQUIRED_DOCS[vertical]) if (!types.includes(t)) throw bad(`المستند المطلوب مفقود: ${t}`);
  for (const d of docs) {
    const f = saveDataUrl(d.dataUrl, { visibility: 'private', field: d.type });
    q.run('DELETE FROM store_documents WHERE store_id = ? AND doc_type = ?', storeId, d.type);
    q.run('INSERT INTO store_documents(store_id, doc_type, file_name, mime, original_name) VALUES (?,?,?,?,?)', storeId, d.type, f.fileName, f.mime, d.name || d.type);
  }
}

export function notifyAdmins(title, body, link) {
  for (const a of q.all("SELECT id FROM users WHERE role IN ('super_admin','staff') AND status = 'active'")) notify(a.id, title, body, link);
  publish('admin', 'badges', {});
}

export function registerAuth(r) {
  r.post('/api/auth/login', ({ body }) => {
    const b = parse({ phone, password: v.str({ min: 1, max: 72, trim: false }), portal: v.oneOf(Object.keys(PORTAL_ROLES)) }, body);
    const u = q.get('SELECT * FROM users WHERE phone = ?', b.phone);
    if (!u || !verifyPassword(b.password, u.password_hash)) throw new HttpError(401, 'رقم الهاتف أو كلمة المرور غير صحيحة');
    if (!PORTAL_ROLES[b.portal].includes(u.role)) throw forbidden('هذا الحساب غير مخصص لهذه البوابة');
    if (u.status !== 'active') throw forbidden('تم إيقاف هذا الحساب، تواصل مع الإدارة');
    const full = loadUser(signToken(u));
    return { token: signToken(u), user: publicUser(full) };
  });

  r.post('/api/auth/register', ({ body }) => {
    const b = parse({ name: v.str({ min: 2, max: 80 }), phone, password, email: v.str({ max: 120, optional: true, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }), cityId: v.int({ min: 1 }) }, body);
    requireTerms(body);
    assertPhoneFree(b.phone);
    activeCity(b.cityId);
    const res = q.run("INSERT INTO users(role, name, phone, email, password_hash, city_id) VALUES ('customer',?,?,?,?,?)", b.name, b.phone, b.email || null, hashPassword(b.password), b.cityId);
    markTerms(Number(res.lastInsertRowid));
    const u = q.get('SELECT * FROM users WHERE id = ?', Number(res.lastInsertRowid));
    return { token: signToken(u), user: publicUser(u) };
  });

  r.post('/api/auth/register-merchant', ({ body }) => {
    const b = parse({
      name: v.str({ min: 2, max: 80 }), phone, password,
      store: v.obj({
        name: v.str({ min: 2, max: 80 }), vertical: v.oneOf(['restaurant', 'pharmacy', 'supermarket']), cityId: v.int({ min: 1 }),
        address: v.str({ min: 3, max: 200 }), lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }),
        description: v.str({ max: 300, optional: true }), contact: v.str({ max: 60, optional: true }),
      }),
      documents: v.arr(docShape, { min: 1, max: 6 }),
    }, body);
    requireTerms(body);
    assertPhoneFree(b.phone);
    activeCity(b.store.cityId);
    return tx(() => {
      const u = q.run("INSERT INTO users(role, name, phone, password_hash, city_id) VALUES ('merchant',?,?,?,?)", b.name, b.phone, hashPassword(b.password), b.store.cityId);
      const uid = Number(u.lastInsertRowid);
      markTerms(uid);
      const logo = { restaurant: '🍽️', pharmacy: '💊', supermarket: '🛒' }[b.store.vertical];
      const s = q.run(`INSERT INTO stores(owner_id, vertical, name, description, city_id, address, lat, lng, logo, owner_contact, approval_status)
        VALUES (?,?,?,?,?,?,?,?,?,?, 'pending')`, uid, b.store.vertical, b.store.name, b.store.description || '', b.store.cityId, b.store.address, b.store.lat, b.store.lng, logo, b.store.contact || b.phone);
      const storeId = Number(s.lastInsertRowid);
      saveStoreDocuments(storeId, b.store.vertical, b.documents);
      audit({ id: uid, name: b.name }, 'merchant.applied', 'store', storeId, { vertical: b.store.vertical });
      notifyAdmins('طلب انضمام تاجر جديد', `${b.store.name} بانتظار المراجعة`, '#/merchants');
      const user = q.get('SELECT * FROM users WHERE id = ?', uid);
      return { token: signToken(user), user: publicUser(user) };
    });
  });

  r.post('/api/auth/register-courier', ({ body }) => {
    const b = parse({
      name: v.str({ min: 2, max: 80 }), phone, password, cityId: v.int({ min: 1 }),
      vehicleType: v.oneOf(['motorcycle', 'car', 'bicycle']), plate: v.str({ max: 20, optional: true }),
      idDoc: v.str({ max: 8_000_000 }), licenseDoc: v.str({ max: 8_000_000, optional: true }), photo: v.str({ max: 8_000_000 }),
    }, body);
    if (b.vehicleType !== 'bicycle' && (!b.plate || !b.licenseDoc)) throw bad('رقم اللوحة ورخصة القيادة مطلوبان للدراجة النارية والسيارة');
    requireTerms(body);
    assertPhoneFree(b.phone);
    activeCity(b.cityId);
    return tx(() => {
      const u = q.run("INSERT INTO users(role, name, phone, password_hash, city_id) VALUES ('courier',?,?,?,?)", b.name, b.phone, hashPassword(b.password), b.cityId);
      const uid = Number(u.lastInsertRowid);
      markTerms(uid);
      const idDoc = saveDataUrl(b.idDoc, { visibility: 'private', field: 'idDoc' }).fileName;
      const lic = b.licenseDoc ? saveDataUrl(b.licenseDoc, { visibility: 'private', field: 'licenseDoc' }).fileName : null;
      const photo = saveDataUrl(b.photo, { visibility: 'private', field: 'photo' }).fileName;
      q.run('INSERT INTO courier_profiles(user_id, city_id, vehicle_type, plate, id_doc, license_doc, photo) VALUES (?,?,?,?,?,?,?)', uid, b.cityId, b.vehicleType, b.plate || '', idDoc, lic, photo);
      audit({ id: uid, name: b.name }, 'courier.applied', 'courier', uid, {});
      notifyAdmins('طلب انضمام مندوب جديد', `${b.name} بانتظار المراجعة`, '#/couriers');
      const user = q.get('SELECT * FROM users WHERE id = ?', uid);
      return { token: signToken(user), user: publicUser(user) };
    });
  });

  r.get('/api/me', requireAuth, ({ user }) => ({ user: publicUser(user) }));

  r.patch('/api/me', requireAuth, ({ user, body }) => {
    const b = parse({ name: v.str({ min: 2, max: 80 }), cityId: v.int({ min: 1, optional: true }) }, body);
    if (b.cityId) activeCity(b.cityId);
    q.run('UPDATE users SET name = ?, city_id = COALESCE(?, city_id) WHERE id = ?', b.name, b.cityId, user.id);
    return { user: publicUser(loadUser(signToken(user))) };
  });

  r.post('/api/me/password', requireAuth, ({ user, body }) => {
    const b = parse({ current: v.str({ min: 1, max: 72, trim: false }), next: password }, body);
    const row = q.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(b.current, row.password_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
    if (b.current === b.next) throw bad('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
    q.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(b.next), user.id);
    audit(user, 'user.password_changed', 'user', user.id, {});
    return { ok: true };
  });

  r.get('/api/notifications', requireAuth, ({ user }) => ({
    notifications: q.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50', user.id),
    unread: q.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', user.id).n,
  }));
  r.post('/api/notifications/read', requireAuth, ({ user }) => {
    q.run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', user.id);
    return { ok: true };
  });

  // Public images (products, banners, logos) — merchants and staff only.
  r.post('/api/uploads', requireAuth, ({ user, body }) => {
    if (!['merchant', 'staff', 'super_admin'].includes(user.role)) throw forbidden();
    const b = parse({ dataUrl: v.str({ max: 8_000_000 }) }, body);
    return saveDataUrl(b.dataUrl, { visibility: 'public', field: 'image' });
  });

  // Private files (KYC documents, prescriptions) — streamed only to authorized viewers.
  r.get('/api/files/:name', requireAuth, ({ user, params, res }) => {
    const file = privatePath(params.name);
    if (!file || !fs.existsSync(file)) throw notFound('الملف غير موجود');
    const n = params.name;
    const doc = q.get('SELECT s.owner_id, s.city_id FROM store_documents d JOIN stores s ON s.id = d.store_id WHERE d.file_name = ?', n);
    const cour = q.get('SELECT user_id, city_id FROM courier_profiles WHERE id_doc = ? OR license_doc = ? OR photo = ?', n, n, n);
    const rx = q.get('SELECT o.customer_id, o.city_id, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.rx_file = ?', n);
    const rxDraft = q.get("SELECT 1 FROM audit_logs WHERE action = 'rx.uploaded' AND actor_id = ? AND details LIKE ?", user.id, `%${n}%`);
    const ok = (doc && (doc.owner_id === user.id || hasPerm(user, 'merchants.view')))
      || (cour && (cour.user_id === user.id || hasPerm(user, 'couriers.view')))
      || (rx && (rx.customer_id === user.id || rx.owner_id === user.id || hasPerm(user, 'orders.view')))
      || rxDraft;
    if (!ok) throw forbidden('لا تملك صلاحية عرض هذا الملف');
    res.writeHead(200, { 'Content-Type': mimeFor(file), 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });

  // Web Push subscriptions (notifications while the app is closed).
  r.get('/api/push/key', () => ({ publicKey: vapidKeys().publicKey }));
  r.post('/api/push/subscribe', requireAuth, ({ user, body }) => {
    const b = parse({ endpoint: v.str({ min: 10, max: 1000, pattern: /^https:\/\// }), keys: v.obj({ p256dh: v.str({ min: 20, max: 200 }), auth: v.str({ min: 8, max: 100 }) }) }, body);
    q.run(`INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES (?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`, user.id, b.endpoint, b.keys.p256dh, b.keys.auth);
    return { ok: true };
  });
  r.post('/api/push/unsubscribe', requireAuth, ({ user, body }) => {
    const b = parse({ endpoint: v.str({ min: 10, max: 1000 }) }, body);
    q.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', b.endpoint, user.id);
    return { ok: true };
  });

  // Server-Sent Events. Token via query because EventSource cannot set headers.
  r.get('/api/events', ({ query, res }) => {
    const user = loadUser(query.token);
    if (!user) throw new HttpError(401, 'يرجى تسجيل الدخول');
    const chans = [`user:${user.id}`];
    if (user.role === 'merchant') {
      const s = q.get('SELECT id FROM stores WHERE owner_id = ?', user.id);
      if (s) chans.push(`store:${s.id}`);
    }
    if (user.role === 'courier') {
      const c = q.get("SELECT city_id FROM courier_profiles WHERE user_id = ? AND approval_status = 'approved'", user.id);
      if (c) chans.push(`couriers:${c.city_id}`);
    }
    if (user.role === 'staff' || user.role === 'super_admin') chans.push('admin');
    if (user.role === 'customer' && query.orderId) {
      const o = q.get('SELECT id FROM orders WHERE id = ? AND customer_id = ?', Number(query.orderId), user.id);
      if (o) chans.push(`order:${o.id}`);
    }
    subscribe(res, chans);
  });
}
