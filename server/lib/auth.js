// Signed tokens (HMAC-SHA256) for app users, server-side sessions for admins, RBAC guards. Hashing lives in security.js.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { q } from '../db.js';
import { HttpError, forbidden } from './http.js';
import { randomToken, sha256, err } from './security.js';
import { applyCover } from './offices.js';

export const PERMISSIONS = [
  'cities.view', 'cities.manage',
  'merchants.view', 'merchants.approve',
  'couriers.view', 'couriers.approve',
  'finance.view', 'finance.settle',
  'orders.view', 'orders.intervene',
  'content.view', 'content.manage', // banners, promo codes, catalog moderation, platform settings
  'staff.manage', // super admin only — never assignable
];
export const ASSIGNABLE_PERMISSIONS = PERMISSIONS.filter((p) => p !== 'staff.manage');

export { hashPassword, verifyPassword } from './security.js';

const b64 = (s) => Buffer.from(s).toString('base64url');
const ADMIN_ROLES = ['staff', 'super_admin'];

/** Stateless signed token for customers, merchants and couriers (invalidated by bumping users.token_version). */
export function signToken(user, { device = null } = {}) {
  if (ADMIN_ROLES.includes(user.role)) throw new Error('admin accounts use server-side sessions');
  if (user.role === 'courier' && !device) device = q.get('SELECT device_id FROM courier_profiles WHERE user_id = ?', user.id)?.device_id || null;
  const payload = b64(JSON.stringify({ uid: user.id, role: user.role, tv: user.token_version || 0, ...(device ? { dv: device } : {}), exp: Date.now() + config.tokenTtlHours * 3600e3 }));
  const sig = crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

// ---------------- Admin sessions (server-side, revocable, idle + absolute expiry) ----------------
export const sessionPolicy = () => ({
  idleMin: Number(process.env.ADMIN_IDLE_MIN || 30),
  absoluteHours: Number(process.env.ADMIN_SESSION_HOURS || 12),
  reauthMin: Number(process.env.REAUTH_WINDOW_MIN || 10),
});
const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
export function createSession(user, { ip = null, ua = null, kind = 'admin', device = null } = {}) {
  const token = `sess_${randomToken(32)}`;
  const now = new Date();
  q.run('INSERT INTO sessions(token_hash, user_id, kind, ip, user_agent, expires_at, reauth_at, created_at, last_seen_at, device) VALUES (?,?,?,?,?,?,?,?,?,?)',
    sha256(token), user.id, kind, ip, ua, sqlTime(new Date(now.getTime() + sessionPolicy().absoluteHours * 3600e3)), sqlTime(now), sqlTime(now), sqlTime(now), device);
  return token;
}
/** «شوف بعينه»: a short read-only session on a staff member's account for the owner / executive director (30 minutes). */
export function createViewSession(target, viewer, { ip = null, ua = null } = {}) {
  const token = `sess_${randomToken(32)}`;
  const now = new Date();
  q.run("INSERT INTO sessions(token_hash, user_id, kind, ip, user_agent, expires_at, reauth_at, created_at, last_seen_at, viewer_id) VALUES (?,?, 'viewas', ?,?,?, NULL, ?,?,?)",
    sha256(token), target.id, ip, ua, sqlTime(new Date(now.getTime() + 30 * 60e3)), sqlTime(now), sqlTime(now), viewer.id);
  return token;
}
export function revokeSessions(userId, reason, { exceptId = null } = {}) {
  const r = q.run("UPDATE sessions SET revoked_at = datetime('now'), revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL AND id IS NOT ?", reason, userId, exceptId);
  closeUserStreams(userId, exceptId);
  return r.changes;
}
function loadSession(token) {
  const s = q.get('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
  if (!s || s.revoked_at) return null;
  const now = Date.now();
  const t = (x) => Date.parse(`${x.replace(' ', 'T')}Z`);
  if (t(s.expires_at) <= now) return null;
  if (now - t(s.last_seen_at) > sessionPolicy().idleMin * 60e3) {
    q.run("UPDATE sessions SET revoked_at = datetime('now'), revoke_reason = 'idle_timeout' WHERE id = ?", s.id);
    return null;
  }
  if (now - t(s.last_seen_at) > 30e3) q.run("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?", s.id);
  return s;
}
/** Close live SSE streams that belong to a user's (other) sessions. */
const streamRegistry = new Map(); // userId -> Set<{sessionId, res}>
export function trackStream(userId, sessionId, res) {
  if (!streamRegistry.has(userId)) streamRegistry.set(userId, new Set());
  const e = { sessionId, res };
  streamRegistry.get(userId).add(e);
  res.on('close', () => streamRegistry.get(userId)?.delete(e));
}
export function closeUserStreams(userId, exceptSessionId = null) {
  for (const e of streamRegistry.get(userId) || []) if (e.sessionId !== exceptSessionId) e.res.end();
}

/** Load the authenticated user (with permissions/cities for staff). */
export function loadUser(token) {
  if (!token || typeof token !== 'string') return null;
  let uid, session = null, tv = 0, dv = null;
  if (token.startsWith('sess_')) {
    session = loadSession(token);
    if (!session) return null;
    uid = session.user_id;
  } else {
    const t = verifyToken(token);
    if (!t) return null;
    uid = t.uid;
    tv = t.tv || 0;
    dv = t.dv || null;
  }
  const u = q.get('SELECT id, role, name, phone, email, status, city_id, must_change_password, token_version, owner_approved_at, fraud_blocked_at, chat_desks, admin_section, avatar, office_id, exec_director, staff_device FROM users WHERE id = ?', uid);
  if (!u || u.status !== 'active') return null;
  // Admin roles are only ever accepted through a server-side session; customer/merchant/courier never through one.
  if (ADMIN_ROLES.includes(u.role) !== !!session) return null;
  if (!session && (u.token_version || 0) !== tv) return null;
  // Couriers work from one phone only: a token minted for any other phone stops working once the admins move the account.
  if (u.role === 'courier') {
    const bound = q.get('SELECT device_id FROM courier_profiles WHERE user_id = ?', u.id)?.device_id || null;
    if (!dv) return null; // signed in before devices were tied to accounts: sign in again once
    if (dv !== bound) throw new HttpError(401, 'حسابك اتنقل لجهاز تاني بموافقة الإدارة، فاتقفل هنا. حساب المندوب يشتغل في جهاز واحد بس', { code: 'OTHER_DEVICE' });
  }
  if (u.role === 'super_admin' && !q.get('SELECT 1 FROM owner_auth WHERE user_id = ?', u.id)) return null;
  // Staff sessions die immediately if the owner's approval is missing or withdrawn.
  if (u.role === 'staff' && !u.owner_approved_at) return null;
  // Staff work from the one approved computer: a session opened on another device (or before a device change) is dead.
  if (u.role === 'staff' && session && session.kind !== 'viewas' && (session.device || null) !== (u.staff_device || null)) return null;
  u.session = session ? { id: session.id, reauthAt: session.reauth_at } : null;
  // «شوف بعينه»: the owner / executive director looking at a staff member's screen — reading only, never acting.
  if (session?.kind === 'viewas') {
    if (u.role !== 'staff') return null;
    const v = q.get("SELECT id, name, role, status, exec_director FROM users WHERE id = ?", session.viewer_id);
    if (!v || v.status !== 'active' || !(v.role === 'super_admin' || v.exec_director)) return null;
    u.readOnly = true; u.viewer = { id: v.id, name: v.name };
    u.session.reauthAt = null; // never counts as a fresh sign-in
  }
  u.execDirector = u.role === 'staff' && !!u.exec_director;
  u.permissions = u.role === 'super_admin' ? [...PERMISSIONS]
    : u.role === 'staff' ? q.all('SELECT permission FROM staff_permissions WHERE user_id = ?', u.id).map((r) => r.permission) : [];
  u.cityIds = u.role === 'staff' ? q.all('SELECT city_id FROM staff_cities WHERE user_id = ?', u.id).map((r) => r.city_id) : [];
  // A staff member who takes over AI employees' conversations sees «محادثات الدعم» (only the conversations handed to them).
  u.section = u.role === 'staff' ? u.admin_section || null : null;
  u.chatDesks = u.role === 'staff' ? (() => { try { return JSON.parse(u.chat_desks || '[]'); } catch { return []; } })() : [];
  if (u.chatDesks.length) u.permissions.push('chats.desk');
  return applyCover(u); // a stand-in also does the work of colleagues on leave today
}

export const requireAuth = (ctx) => {
  if (!ctx.user) throw new HttpError(401, 'يرجى تسجيل الدخول');
};
export const requireRole = (...roles) => (ctx) => {
  requireAuth(ctx);
  if (!roles.includes(ctx.user.role)) throw forbidden();
};
export const requirePerm = (perm) => (ctx) => {
  requireAuth(ctx);
  if (!['staff', 'super_admin'].includes(ctx.user.role)) throw forbidden();
  const any = Array.isArray(perm) ? perm : [perm]; // a list means any one of them
  if (!any.some((p) => ctx.user.permissions.includes(p))) throw forbidden(`هذا الإجراء يتطلب الصلاحية: ${any.join(' أو ')}`);
};
/** Require that an admin re-entered their credentials recently before a sensitive operation. */
export const requireFreshAuth = (ctx) => {
  requireAuth(ctx);
  const s = ctx.user.session;
  if (!s) throw forbidden();
  const at = s.reauthAt ? Date.parse(`${s.reauthAt.replace(' ', 'T')}Z`) : 0;
  if (Date.now() - at > sessionPolicy().reauthMin * 60e3) {
    throw err(403, 'هذا إجراء حساس: يرجى تأكيد هويتك مجدداً', 'Sensitive action: please confirm your identity again.', { code: 'REAUTH_REQUIRED' });
  }
};
export const hasPerm = (user, perm) => !!user && user.permissions?.includes(perm);

/** City scoping for staff: empty list = all cities. */
export function canAccessCity(user, cityId) {
  if (user.role === 'super_admin' || !user.cityIds.length) return true;
  return user.cityIds.includes(Number(cityId));
}
export function assertCity(user, cityId) {
  if (!canAccessCity(user, cityId)) throw forbidden('هذه المدينة خارج نطاق صلاحياتك');
}
/** SQL fragment restricting a column to the staff member's cities. */
export function citySql(user, column) {
  if (user.role === 'super_admin' || !user.cityIds.length) return { sql: '1=1', params: [] };
  return { sql: `${column} IN (${user.cityIds.map(() => '?').join(',')})`, params: user.cityIds };
}

// Money actions taken by staff always reach the owner («لازم يرجع للمدير في كل الأحوال»).
const OWNER_WATCH = /^(statement\.(approved|cancelled|sent|payment_)|payout\.|finance\.|store\.fine_|merchant\.reg_fee_|errand\.(confirm|reject|config)|ads\.(approve|reject|pause|resume)|sponsor\.|settings\.|promo\.|loyalty\.|surge\.|daily_close\.|city\.updated|merchant\.updated|deposit\.|refund\.)/;
const WATCH_AR = { 'deposit.verified': 'أكّد وصول تأمين متجر', 'deposit.rejected': 'رفض تحويل تأمين', 'deposit.released': 'رجّع تأمين متجر', 'refund.paid_by_zol': 'رجّع مبلغ عميل من حساب زول فود', 'finance.reconcile': 'طابق كشف البنك', 'finance.reconcile_confirm': 'أكّد تحويلات من مطابقة كشف البنك', 'statement.approved': 'اعتمد كشف تسوية', 'statement.cancelled': 'ألغى كشف تسوية', 'statement.sent': 'أرسل كشف تسوية', 'statement.payment_recorded': 'سجّل دفعة على كشف', 'statement.payment_verified': 'أكّد وصول دفعة',
  'statement.payment_not_received': 'سجّل «المبلغ ما وصل»', 'statement.payment_rejected': 'رفض دفعة', 'statement.payment_fake': 'رفض دفعة كمزيفة', 'payout.courier': 'حوّل أرباح مندوب', 'payout.store': 'حوّل مستحقات متجر', 'finance.settled': 'نفّذ تسوية مندوب',
  'finance.adjustment_requested': 'طلب تعديل مالي', 'store.fine_paid': 'أكّد دفع غرامة', 'store.fine_rejected': 'رفض دفع غرامة', 'merchant.reg_fee_confirm': 'أكّد رسوم تسجيل', 'merchant.reg_fee_reject': 'رفض إيصال رسوم تسجيل',
  'promo.created': 'أنشأ كود خصم', 'promo.updated': 'عدّل كود خصم', 'promo.deleted': 'حذف كود خصم', 'loyalty.config': 'عدّل برنامج النقاط', 'surge.updated': 'عدّل أسعار الذروة',
  'daily_close.manual': 'أقفل اليوم يدوياً', 'daily_close.config': 'عدّل إعدادات الإقفال', 'city.updated': 'عدّل بيانات مدينة', 'merchant.updated': 'عدّل بيانات متجر', 'errand.config': 'عدّل إعدادات المشاوير',
  'errand.confirm': 'أكّد تحويل مشوار', 'errand.reject': 'رفض تحويل مشوار', 'ads.approve': 'فعّل حملة ترويج مدفوعة', 'ads.reject': 'رفض حملة ترويج' };
export function audit(actor, action, entity, entityId, details = {}) {
  q.run('INSERT INTO audit_logs(actor_id, actor_name, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)',
    actor?.id ?? null, actor?.name ?? 'system', action, entity, entityId ?? null, JSON.stringify(details));
  if (actor?.role === 'staff' && OWNER_WATCH.test(action)) {
    const own = q.get("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
    const amt = details.amount ?? details.price ?? details.fee;
    if (own) import('./events.js').then((ev) => ev.notify(own.id, `👁 ${actor.name}: ${WATCH_AR[action] || action}`, [amt ? `${Number(amt).toLocaleString('en-US')} ج.س` : '', details.reference || details.ref ? `رقم العملية ${details.reference || details.ref}` : '', entity && entityId ? `${entity} #${entityId}` : ''].filter(Boolean).join(' — '), '#/audit')).catch(() => {});
  }
}
