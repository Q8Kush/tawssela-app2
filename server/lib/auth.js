// Password hashing (scrypt), signed tokens (HMAC-SHA256), RBAC guards.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { q } from '../db.js';
import { HttpError, forbidden } from './http.js';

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

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

const b64 = (s) => Buffer.from(s).toString('base64url');
export function signToken(user) {
  const payload = b64(JSON.stringify({ uid: user.id, role: user.role, exp: Date.now() + config.tokenTtlHours * 3600e3 }));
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

/** Load the authenticated user (with permissions/cities for staff). */
export function loadUser(token) {
  const t = verifyToken(token);
  if (!t) return null;
  const u = q.get('SELECT id, role, name, phone, email, status, city_id, must_change_password FROM users WHERE id = ?', t.uid);
  if (!u || u.status !== 'active') return null;
  u.permissions = u.role === 'super_admin' ? [...PERMISSIONS]
    : u.role === 'staff' ? q.all('SELECT permission FROM staff_permissions WHERE user_id = ?', u.id).map((r) => r.permission) : [];
  u.cityIds = u.role === 'staff' ? q.all('SELECT city_id FROM staff_cities WHERE user_id = ?', u.id).map((r) => r.city_id) : [];
  return u;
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
  if (!ctx.user.permissions.includes(perm)) throw forbidden(`هذا الإجراء يتطلب الصلاحية: ${perm}`);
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

export function audit(actor, action, entity, entityId, details = {}) {
  q.run('INSERT INTO audit_logs(actor_id, actor_name, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)',
    actor?.id ?? null, actor?.name ?? 'system', action, entity, entityId ?? null, JSON.stringify(details));
}
