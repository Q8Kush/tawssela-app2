// Authentication, registration (customer / merchant / courier), profile, notifications, uploads, real-time stream.
import crypto from 'node:crypto';
import { checkReceipt, keepReceipt } from '../lib/fraud.js';
import { applyReferral } from '../lib/loyalty.js';
import fs from 'node:fs';
import { q, tx, getSetting } from '../db.js';
import { bad, forbidden, HttpError, notFound, mimeFor } from '../lib/http.js';
import { v, parse, phone, password } from '../lib/validate.js';
import { hashPassword, verifyPassword, signToken, requireAuth, loadUser, hasPerm, canAccessCity, audit, createSession, revokeSessions, trackStream, closeUserStreams, sessionPolicy } from '../lib/auth.js';
import { err, needsRehash, burnPasswordCheck, limit, deviceLabel } from '../lib/security.js';
import { consumePhoneTicket } from './otp.js';
import { logAuth } from '../lib/authlog.js';
import { saveDataUrl, privatePath } from '../lib/files.js';
import { subscribe, publish, notify } from '../lib/events.js';
import { vapidKeys } from '../lib/push.js';
import { findReset, resetPublicInfo, recordResetDone, RESET_POLICY } from '../lib/pwreset.js';
import { regFeeConfig, priceRegistration, applyRegistrationFee } from '../lib/regfee.js';
import { assertRefUnused } from '../lib/ads.js';
import { sendText, toWhatsAppNumber, businessNumber, waConfigured } from '../lib/whatsapp.js';
import { deletionBlockers, deleteAccount } from '../lib/accountdelete.js';

// The owner (super_admin) never signs in here — only via /api/owner/login (email + password + MFA).
const PORTAL_ROLES = { customer: ['customer'], merchant: ['merchant'], courier: ['courier'], admin: ['staff'] };
import { REQUIRED_DOCS, VERTICAL_KEYS, AUDIENCE_KEYS, LOGO, templateCategories } from '../lib/verticals.js';
export { REQUIRED_DOCS };
export const DOC_TYPES = ['commercial_registration', 'health_license', 'pharmacy_permit', 'tax_id'];

const publicUser = (u) => ({ id: u.id, role: u.role, name: u.name, phone: u.role === 'super_admin' ? '' : u.phone, isOwner: u.role === 'super_admin', email: u.email, cityId: u.city_id, permissions: u.permissions || [], cityIds: u.cityIds || [], mustChangePassword: !!u.must_change_password, fraudBlocked: !!u.fraud_blocked_at, section: u.section || null, avatar: u.avatar || null, execDirector: !!u.execDirector, readOnly: !!u.readOnly, viewer: u.viewer || null, coveringFor: u.coveringFor || [], extraSections: u.extraSections || [] });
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

/** The app's device id, stored only as a one-way hash. */
const deviceHash = (d) => crypto.createHash('sha256').update(`courier-device:${d}`).digest('hex').slice(0, 40);
const deviceIdField = v.str({ min: 16, max: 80, pattern: /^[A-Za-z0-9_-]+$/, optional: true });
/**
 * A courier account works from one phone. The first sign-in ties the account to that phone; a sign-in from any other phone
 * is held until the admins approve the move (then the old phone is signed out, its live stream closed and its alerts stopped).
 */
function courierDevice(u, deviceId, { ip, ua }) {
  if (!deviceId) throw err(400, 'حدّث التطبيق (اقفله وافتحه من جديد) وبعدها سجّل دخولك', 'Please reopen the app to update it, then sign in.');
  const dv = deviceHash(deviceId);
  const p = q.get('SELECT device_id, pending_device_id FROM courier_profiles WHERE user_id = ?', u.id);
  if (!p) return null;
  if (!p.device_id) {
    q.run("UPDATE courier_profiles SET device_id = ?, device_bound_at = datetime('now'), pending_device_id = NULL, pending_device_at = NULL, pending_device_ua = NULL WHERE user_id = ?", dv, u.id);
    logAuth(u.id, 'device_bound', { ip, ua });
    return dv;
  }
  if (p.device_id === dv) return dv;
  if (p.pending_device_id !== dv) {
    q.run("UPDATE courier_profiles SET pending_device_id = ?, pending_device_at = datetime('now'), pending_device_ua = ? WHERE user_id = ?", dv, String(ua || '').slice(0, 200), u.id);
    logAuth(u.id, 'device_requested', { ip, ua });
    const shift = q.get('SELECT shift_id FROM courier_profiles WHERE user_id = ? AND shift_id IS NOT NULL', u.id);
    notifyAdmins('📱 مندوب يطلب الدخول من جهاز جديد', `${u.name} (${u.phone})${shift ? ' — ورديته مفتوحة في الجهاز القديم' : ''}. راجع الطلب ووافق أو ارفض`, `#/couriers?status=devices`);
    notify(u.id, '📱 محاولة دخول لحسابك من جهاز جديد', 'الإدارة بتراجع الطلب. لو ما إنت اللي حاولت، غيّر كلمة السر فوراً وكلّم الإدارة', '#/account');
  }
  throw err(403, 'الجهاز ده جديد على حسابك. حساب المندوب يشتغل في جهاز واحد بس، وطلبك وصل الإدارة — أول ما يوافقوا سجّل دخولك من هنا', 'This is a new phone for your account. Your request was sent to the admins; sign in again once they approve it.', { code: 'DEVICE_PENDING' });
}

/**
 * «مكاتبنا»: staff sign in from one computer only — the office computer — so attendance is measured in one place.
 * Any device that is not the approved one (the very first one too) waits for the management (the owner, or the
 * executive director for other staff) to approve it; approving a new one signs the old device out.
 */
function staffDevice(u, deviceId, { ip, ua }) {
  // on unless the owner turns it off (the automated tests run with STAFF_DEVICE_LOCK=off, except the device tests)
  if (getSetting('staff_device_lock', process.env.STAFF_DEVICE_LOCK !== 'off') === false) return null;
  if (!deviceId) throw err(400, 'حدّث الصفحة (اقفلها وافتحها) وبعدها سجّل دخولك', 'Please reload the page, then sign in.');
  const dv = crypto.createHash('sha256').update(`staff-device:${deviceId}`).digest('hex').slice(0, 40);
  if (u.staff_device === dv) return dv;
  const label = deviceLabel(String(ua || ''));
  if (!q.get("SELECT 1 FROM staff_device_requests WHERE user_id = ? AND device = ? AND status = 'pending'", u.id, dv)) {
    q.run('INSERT INTO staff_device_requests(user_id, device, label, ip) VALUES (?,?,?,?)', u.id, dv, label, ip || null);
    logAuth(u.id, 'device_requested', { ip, ua });
    const bosses = q.all("SELECT id FROM users WHERE status = 'active' AND (role = 'super_admin' OR (role = 'staff' AND exec_director = 1 AND ? = 0)) AND id != ?", u.exec_director ? 1 : 0, u.id);
    for (const b of bosses) notify(b.id, `💻 ${u.name} يطلب الدخول من ${u.staff_device ? 'جهاز جديد' : 'جهاز لأول مرة'}`, `${label}${ip ? ` · ${ip}` : ''} — وافق لو ده كمبيوتر المكتب`, `#/offices/staff/${u.id}`);
    publish('admin', 'badges', {});
  }
  throw err(403, u.staff_device
    ? 'الجهاز ده ما معتمد لحسابك. الدخول بيكون من كمبيوتر المكتب بس — طلبك وصل الإدارة، وأول ما يوافقوا سجّل دخولك من هنا.'
    : 'أول دخول لحسابك محتاج موافقة الإدارة على الجهاز (كمبيوتر المكتب). طلبك وصل — أول ما يوافقوا سجّل دخولك من هنا.',
  'This device is not approved for your account. Your request was sent to the management; sign in again once they approve it.', { code: 'DEVICE_PENDING' });
}

export function registerAuth(r) {
  r.post('/api/auth/login', ({ body, ip, ua }) => {
    const b = parse({ phone, password: v.str({ min: 1, max: 72, trim: false }), portal: v.oneOf(Object.keys(PORTAL_ROLES)), deviceId: deviceIdField }, body);
    // Per network too, so one device cannot try a common password across many phone numbers.
    limit(`login-ip:${ip}`, Number(process.env.AUTH_RATE_LIMIT) >= 1000 ? Number(process.env.AUTH_RATE_LIMIT) : 40, 15 * 60e3, 'محاولات دخول كثيرة من هذه الشبكة، حاول بعد 15 دقيقة', 'Too many sign-in attempts from this network. Try again in 15 minutes.');
    limit(`login-phone:${b.phone}`, 10, 15 * 60e3, 'محاولات دخول كثيرة لهذا الرقم، حاول بعد 15 دقيقة', 'Too many sign-in attempts for this number. Try again in 15 minutes.');
    const u = q.get('SELECT * FROM users WHERE phone = ?', b.phone);
    if (!u) burnPasswordCheck(b.password);
    if (!u || !verifyPassword(b.password, u.password_hash)) {
      if (u && ['staff', 'super_admin'].includes(u.role)) logAuth(u.id, 'login_failed', { ip, ua });
      throw err(401, 'رقم الهاتف أو كلمة المرور غير صحيحة', 'Incorrect phone number or password.');
    }
    if (!PORTAL_ROLES[b.portal].includes(u.role)) throw err(403, 'هذا الحساب غير مخصص لهذه البوابة', 'This account cannot sign in to this portal.');
    if (u.status !== 'active') throw err(403, 'تم إيقاف هذا الحساب، تواصل مع الإدارة', 'This account is suspended. Please contact support.');
    if (needsRehash(u.password_hash)) q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), u.id);
    if (u.role === 'staff') {
      // Only staff personally created or approved by the owner may enter the admin portal.
      if (!u.owner_approved_at || !q.get('SELECT 1 FROM owner_auth LIMIT 1')) {
        logAuth(u.id, 'login_blocked_unapproved', { ip, ua });
        throw err(403, 'هذا الحساب غير معتمد من المدير العام للدخول إلى لوحة الإدارة', 'This account is not approved by the owner for the admin portal.');
      }
      const device = staffDevice(u, b.deviceId, { ip, ua });
      const token = createSession(u, { ip, ua, device });
      logAuth(u.id, 'login_success', { ip, ua });
      return { token, user: publicUser(loadUser(token)), session: { idleMin: sessionPolicy().idleMin } };
    }
    const device = u.role === 'courier' ? courierDevice(u, b.deviceId, { ip, ua }) : null;
    const token = signToken(u, { device });
    return { token, user: publicUser(loadUser(token)) };
  });

  // Re-authentication for sensitive staff operations (password only; the owner uses /api/owner/reauth with MFA).
  r.post('/api/auth/reauth', requireAuth, ({ user, body, ip, ua }) => {
    if (user.role !== 'staff' || !user.session) throw forbidden();
    limit(`reauth:${user.id}`, 5, 15 * 60e3);
    const b = parse({ password: v.str({ min: 1, max: 72, trim: false }) }, body);
    const row = q.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(b.password, row.password_hash)) { logAuth(user.id, 'reauth_failed', { ip, ua }); throw err(401, 'كلمة المرور غير صحيحة', 'Incorrect password.'); }
    q.run("UPDATE sessions SET reauth_at = datetime('now') WHERE id = ?", user.session.id);
    logAuth(user.id, 'reauth', { ip, ua });
    return { ok: true };
  });

  r.post('/api/auth/logout', requireAuth, ({ user, ip, ua }) => {
    if (user.session) { q.run("UPDATE sessions SET revoked_at = datetime('now'), revoke_reason = 'logout' WHERE id = ?", user.session.id); logAuth(user.id, 'logout', { ip, ua }); }
    return { ok: true };
  });

  r.post('/api/auth/register', ({ body }) => {
    const b = parse({ name: v.str({ min: 2, max: 80 }), phone, password, email: v.str({ max: 120, optional: true, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }), cityId: v.int({ min: 1 }), phoneVerification: v.str({ max: 100, optional: true }), refCode: v.str({ max: 20, optional: true }) }, body);
    requireTerms(body);
    assertPhoneFree(b.phone);
    activeCity(b.cityId);
    if (b.email && q.get('SELECT 1 FROM users WHERE email = ?', b.email)) throw err(409, 'البريد الإلكتروني مستخدم مسبقاً', 'This email is already in use.');
    return tx(() => {
      consumePhoneTicket(b.phone, 'customer', b.phoneVerification);
      const res = q.run("INSERT INTO users(role, name, phone, email, password_hash, city_id, phone_verified_at) VALUES ('customer',?,?,?,?,?, datetime('now'))", b.name, b.phone, b.email || null, hashPassword(b.password), b.cityId);
      markTerms(Number(res.lastInsertRowid));
      if (b.refCode) applyReferral(Number(res.lastInsertRowid), b.refCode);
      const u = q.get('SELECT * FROM users WHERE id = ?', Number(res.lastInsertRowid));
      return { token: signToken(u), user: publicUser(u) };
    });
  });

  r.post('/api/auth/register-merchant', ({ body }) => {
    const b = parse({
      name: v.str({ min: 2, max: 80 }), phone, password,
      store: v.obj({
        name: v.str({ min: 2, max: 80 }), vertical: v.oneOf(VERTICAL_KEYS), audience: v.oneOf(AUDIENCE_KEYS, { optional: true }), cityId: v.int({ min: 1 }),
        address: v.str({ min: 3, max: 200 }), lat: v.num({ min: -90, max: 90 }), lng: v.num({ min: -180, max: 180 }),
        description: v.str({ max: 300, optional: true }), contact: v.str({ max: 60, optional: true }),
      }),
      documents: v.arr(docShape, { min: 1, max: 6 }),
      phoneVerification: v.str({ max: 100, optional: true }),
      // Registration fee (when the owner set one): optional coupon, and the transfer number + receipt if paid now.
      regCoupon: v.str({ max: 30, optional: true }), regFeeRef: v.str({ max: 40, optional: true }), regFeeReceipt: v.str({ max: 8_000_000, optional: true }),
    }, body);
    requireTerms(body);
    if (b.store.vertical === 'fashion' && !b.store.audience) throw bad('اختار نوع متجر الأزياء: رجالي، نسائي، أطفال، أزياء سودانية أو للجميع');
    assertPhoneFree(b.phone);
    activeCity(b.store.cityId);
    const fee = priceRegistration(b.regCoupon || null); // a wrong coupon is reported before anything is created
    const paidNow = fee.finalFee > 0 && String(b.regFeeRef || '').trim().length >= 4 && b.regFeeReceipt;
    if (paidNow) assertRefUnused(String(b.regFeeRef).trim());
    const feeHash = paidNow ? checkReceipt(b.regFeeReceipt, null) : null;
    const feeReceipt = paidNow ? saveDataUrl(b.regFeeReceipt, { visibility: 'private', field: 'regFeeReceipt' }).fileName : null;
    return tx(() => {
      consumePhoneTicket(b.phone, 'merchant', b.phoneVerification);
      const u = q.run("INSERT INTO users(role, name, phone, password_hash, city_id, phone_verified_at) VALUES ('merchant',?,?,?,?, datetime('now'))", b.name, b.phone, hashPassword(b.password), b.store.cityId);
      const uid = Number(u.lastInsertRowid);
      markTerms(uid);
      const logo = LOGO[b.store.vertical];
      const s = q.run(`INSERT INTO stores(owner_id, vertical, name, description, city_id, address, lat, lng, logo, owner_contact, approval_status)
        VALUES (?,?,?,?,?,?,?,?,?,?, 'pending')`, uid, b.store.vertical, b.store.name, b.store.description || '', b.store.cityId, b.store.address, b.store.lat, b.store.lng, logo, b.store.contact || b.phone);
      const storeId = Number(s.lastInsertRowid);
      if (b.store.vertical === 'fashion') q.run('UPDATE stores SET audience = ? WHERE id = ?', b.store.audience, storeId);
      // health & beauty and fashion stores start with ready-made sections (شورتات، تيشيرتات… / مكياج، عطور…)
      templateCategories(b.store.vertical, b.store.audience).forEach((name, i) => q.run('INSERT INTO categories(store_id, name, sort) VALUES (?,?,?)', storeId, name, i));
      if (Number(getSetting('store_deposit_amount', 0)) > 0) q.run('UPDATE stores SET deposit_required = 1 WHERE id = ?', storeId); // new stores keep the security deposit
      saveStoreDocuments(storeId, b.store.vertical, b.documents);
      const f = applyRegistrationFee(storeId, { code: b.regCoupon || null, ref: paidNow ? String(b.regFeeRef).trim() : null, receiptFile: feeReceipt });
      keepReceipt(feeHash, 'reg_fee', storeId, uid);
      audit({ id: uid, name: b.name }, 'merchant.applied', 'store', storeId, { vertical: b.store.vertical, regFee: { status: f.status, amount: f.finalFee, coupon: f.coupon } });
      notifyAdmins('طلب انضمام تاجر جديد', `${b.store.name} بانتظار المراجعة${f.status === 'submitted' ? ' — ومعه إيصال رسوم التسجيل' : f.status === 'pending_payment' ? ' — لم تُدفع رسوم التسجيل بعد' : ''}`, '#/merchants');
      const user = q.get('SELECT * FROM users WHERE id = ?', uid);
      return { token: signToken(user), user: publicUser(user) };
    });
  });

  r.post('/api/auth/register-courier', ({ body }) => {
    const b = parse({
      name: v.str({ min: 2, max: 80 }), phone, password, cityId: v.int({ min: 1 }),
      vehicleType: v.oneOf(['motorcycle', 'car', 'bicycle']), plate: v.str({ max: 20, optional: true }),
      idDoc: v.str({ max: 8_000_000 }), licenseDoc: v.str({ max: 8_000_000, optional: true }), photo: v.str({ max: 8_000_000 }),
      phoneVerification: v.str({ max: 100, optional: true }), deviceId: deviceIdField,
    }, body);
    if (b.vehicleType !== 'bicycle' && (!b.plate || !b.licenseDoc)) throw bad('رقم اللوحة ورخصة القيادة مطلوبان للدراجة النارية والسيارة');
    requireTerms(body);
    assertPhoneFree(b.phone);
    activeCity(b.cityId);
    return tx(() => {
      consumePhoneTicket(b.phone, 'courier', b.phoneVerification);
      const u = q.run("INSERT INTO users(role, name, phone, password_hash, city_id, phone_verified_at) VALUES ('courier',?,?,?,?, datetime('now'))", b.name, b.phone, hashPassword(b.password), b.cityId);
      const uid = Number(u.lastInsertRowid);
      markTerms(uid);
      const idDoc = saveDataUrl(b.idDoc, { visibility: 'private', field: 'idDoc' }).fileName;
      const lic = b.licenseDoc ? saveDataUrl(b.licenseDoc, { visibility: 'private', field: 'licenseDoc' }).fileName : null;
      const photo = saveDataUrl(b.photo, { visibility: 'private', field: 'photo' }).fileName;
      q.run('INSERT INTO courier_profiles(user_id, city_id, vehicle_type, plate, id_doc, license_doc, photo) VALUES (?,?,?,?,?,?,?)', uid, b.cityId, b.vehicleType, b.plate || '', idDoc, lic, photo);
      audit({ id: uid, name: b.name }, 'courier.applied', 'courier', uid, {});
      notifyAdmins('طلب انضمام مندوب جديد', `${b.name} بانتظار المراجعة`, '#/couriers');
      const user = q.get('SELECT * FROM users WHERE id = ?', uid);
      const device = b.deviceId ? courierDevice(user, b.deviceId, {}) : null; // the phone they applied from is their phone
      return { token: device ? signToken(user, { device }) : null, user: publicUser(user) };
    });
  });

  r.get('/api/me', requireAuth, ({ user }) => ({ user: publicUser(user) }));

  r.patch('/api/me', requireAuth, ({ user, body }) => {
    const b = parse({ name: v.str({ min: 2, max: 80 }), cityId: v.int({ min: 1, optional: true }) }, body);
    if (b.cityId) activeCity(b.cityId);
    q.run('UPDATE users SET name = ?, city_id = COALESCE(?, city_id) WHERE id = ?', b.name, b.cityId, user.id);
    return { user: publicUser({ ...user, name: b.name, city_id: b.cityId || user.city_id }) };
  });

  // Profile photo: any signed-in user can set or remove his own (kept private, at most 30 changes an hour).
  r.put('/api/me/avatar', requireAuth, ({ user, body }) => {
    limit(`avatar:${user.id}`, 30, 3600e3, 'غيّرت الصورة كثيراً، حاول بعد قليل');
    const b = parse({ dataUrl: v.str({ max: 4_000_000, optional: true }) }, body);
    if (b.dataUrl && !/^data:image\/(jpeg|png|webp);base64,/.test(b.dataUrl)) throw bad('الصورة لازم تكون JPG أو PNG');
    const avatar = b.dataUrl ? saveDataUrl(b.dataUrl, { visibility: 'private', field: 'avatar' }).fileName : null;
    q.run('UPDATE users SET avatar = ? WHERE id = ?', avatar, user.id);
    return { user: publicUser({ ...user, avatar }) };
  });

  // ---- Store registration fee: what applicants see, and coupon check ----
  r.get('/api/auth/store-registration', () => {
    const c = regFeeConfig();
    return { fee: c.fee, bank: c.fee > 0 ? c.bank : null };
  });
  r.post('/api/auth/store-registration/coupon', ({ body, ip }) => {
    limit(`regcoupon:${ip}`, 20, 15 * 60e3);
    const code = String(body?.code || '').slice(0, 30);
    if (!code.trim()) throw bad('اكتب كود التسجيل');
    return priceRegistration(code);
  });

  // ---- Forgot password: recovery through WhatsApp (Sarah, customer service). ----
  r.get('/api/auth/password-help', () => ({ whatsapp: waConfigured() ? businessNumber() : '', text: 'نسيت كلمة المرور' }));
  // POST (not GET) so the one-time token never appears in request logs.
  r.post('/api/auth/password-reset/check', ({ body, ip }) => {
    limit(`pwreset-check:${ip}`, 30, 15 * 60e3);
    const r0 = findReset(body?.token);
    if (!r0) throw err(400, 'رابط الاسترجاع غير صالح أو انتهت صلاحيته. اطلب رابطاً جديداً من واتساب زول فود.', 'This reset link is invalid or has expired. Request a new one on WhatsApp.', { code: 'RESET_INVALID' });
    return resetPublicInfo(r0);
  });
  r.post('/api/auth/password-reset', ({ body, ip, ua }) => {
    limit(`pwreset:${ip}`, 10, 15 * 60e3);
    const b = parse({ token: v.str({ min: 20, max: 100 }), password }, body);
    const r0 = findReset(b.token);
    if (!r0) throw err(400, 'رابط الاسترجاع غير صالح أو انتهت صلاحيته. اطلب رابطاً جديداً من واتساب زول فود.', 'This reset link is invalid or has expired. Request a new one on WhatsApp.', { code: 'RESET_INVALID' });
    const digits = b.password.replace(/\D/g, '');
    if (digits.length >= 8 && String(r0.phone).replace(/\D/g, '').includes(digits)) {
      q.run('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', r0.id);
      throw bad('لا تستخدم رقم هاتفك ككلمة مرور');
    }
    // Single use even under concurrent requests.
    const used = q.run("UPDATE password_resets SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL", r0.id).changes === 1;
    if (!used) throw err(400, 'تم استخدام هذا الرابط مسبقاً', 'This link has already been used.', { code: 'RESET_USED' });
    tx(() => {
      q.run('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?', hashPassword(b.password), r0.user_id);
      q.run("UPDATE password_resets SET invalidated_at = datetime('now') WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL", r0.user_id);
    });
    revokeSessions(r0.user_id, 'password_reset_whatsapp');
    logAuth(r0.user_id, 'password_reset_whatsapp', { ip, ua });
    audit({ id: r0.user_id, name: r0.name }, 'user.password_reset_self', 'user', r0.user_id, { via: 'whatsapp' });
    recordResetDone(r0);
    const wa = toWhatsAppNumber(r0.phone);
    if (wa) sendText(wa, '✅ تم تغيير كلمة مرور حسابك في زول فود، واتسجّل خروجك من كل الأجهزة.\nلو ما عملت ده إنت، اكتب لينا هنا فوراً: نسيت كلمة المرور').catch(() => {});
    return { ok: true, portal: r0.role, ttlMin: RESET_POLICY.ttlMin };
  });

  r.post('/api/me/password', requireAuth, ({ user, body }) => {
    if (user.role === 'super_admin') throw forbidden('غيّر كلمة مرور المالك من صفحة الأمان');
    const b = parse({ current: v.str({ min: 1, max: 72, trim: false }), next: password }, body);
    limit(`pwchange:${user.id}`, 5, 15 * 60e3);
    const row = q.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(b.current, row.password_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
    if (b.current === b.next) throw bad('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
    // Bump token_version so every other device is signed out; return a fresh token for this one.
    q.run('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?', hashPassword(b.next), user.id);
    if (user.session) revokeSessions(user.id, 'password_changed', { exceptId: user.session.id });
    audit(user, 'user.password_changed', 'user', user.id, {});
    const fresh = q.get('SELECT * FROM users WHERE id = ?', user.id);
    return { ok: true, ...(user.session ? {} : { token: signToken(fresh) }) };
  });

  // ---- «حذف حسابي» (customers, stores, couriers) ----
  r.get('/api/me/deletion', requireAuth, ({ user }) => ({ blockers: deletionBlockers(user) }));
  r.post('/api/me/delete', requireAuth, ({ user, body }) => {
    if (!['customer', 'merchant', 'courier'].includes(user.role)) throw forbidden('هذا الحساب لا يُحذف من هنا');
    const b = parse({ password: v.str({ min: 1, max: 72, trim: false }), confirm: v.str({ max: 20 }) }, body);
    limit(`acctdel:${user.id}`, 5, 15 * 60e3);
    if (b.confirm.trim() !== 'حذف') throw bad('اكتب كلمة «حذف» للتأكيد');
    const row = q.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(b.password, row.password_hash)) throw bad('كلمة المرور غير صحيحة');
    const blockers = deletionBlockers(user);
    if (blockers.length) throw new HttpError(409, blockers.join(' '));
    return deleteAccount(user);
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
    limit(`upload:${user.id}`, 120, 3600e3, 'رفعت صوراً كثيرة، حاول بعد قليل', 'Too many uploads. Try again later.');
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
    const receipt = q.get('SELECT o.customer_id, o.city_id, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.payment_receipt = ?', n);
    const feeRcpt = q.get('SELECT owner_id, city_id FROM stores WHERE reg_fee_receipt = ?', n);
    const adRcpt = q.get('SELECT s.owner_id, s.city_id FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.pay_receipt = ?', n);
    const payDoc = q.get("SELECT st.owner_id, st.city_id FROM statement_payments p JOIN statements s ON s.id = p.statement_id AND s.party_type = 'store' JOIN stores st ON st.id = s.party_id WHERE p.receipt = ? OR p.invoice = ?", n, n)
      || q.get('SELECT st.owner_id, st.city_id FROM store_fines f JOIN stores st ON st.id = f.store_id WHERE f.receipt = ? OR f.invoice = ?', n, n);
    const walletRcpt = q.get('SELECT user_id FROM wallet_topups WHERE receipt = ?', n);
    const avatarOf = q.get('SELECT id FROM users WHERE avatar = ?', n);
    // Staff see a file only with the matching permission AND when its city is inside their scope.
    const staff = (perm, row) => hasPerm(user, perm) && canAccessCity(user, row.city_id);
    const ok = (doc && (doc.owner_id === user.id || staff('merchants.view', doc)))
      || (cour && (cour.user_id === user.id || staff('couriers.view', cour)))
      || (rx && (rx.customer_id === user.id || rx.owner_id === user.id || staff('orders.view', rx)))
      || (receipt && (receipt.customer_id === user.id || receipt.owner_id === user.id || staff('orders.view', receipt)))
      || (feeRcpt && (feeRcpt.owner_id === user.id || staff('merchants.view', feeRcpt) || staff('finance.view', feeRcpt)))
      || (adRcpt && (adRcpt.owner_id === user.id || staff('content.view', adRcpt)))
      || (payDoc && (payDoc.owner_id === user.id || staff('finance.view', payDoc)))
      || (walletRcpt && (walletRcpt.user_id === user.id || hasPerm(user, 'finance.view')))
      || (avatarOf && (avatarOf.id === user.id || hasPerm(user, 'orders.view')))
      || rxDraft;
    if (!ok) throw forbidden('لا تملك صلاحية عرض هذا الملف');
    res.writeHead(200, { 'Content-Type': mimeFor(file), 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" });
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
      trackStream(user.id, null, res);
    }
    if (user.role === 'staff' || user.role === 'super_admin') { chans.push('admin'); trackStream(user.id, user.session?.id, res); }
    if (user.role === 'customer' && query.orderId) {
      const o = q.get('SELECT id FROM orders WHERE id = ? AND customer_id = ?', Number(query.orderId), user.id);
      if (o) chans.push(`order:${o.id}`);
    }
    subscribe(res, chans);
  });
}
