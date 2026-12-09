// Favourites, «زول» points and «invite a friend».
// Points: earned on delivered orders (per 1,000 SDG of items), spent at checkout as a discount ZOL FOOD pays for
// (booked as a platform-funded discount, like promo codes), capped at the delivery fee so an order never runs at a
// loss for the platform. Points on an order that is cancelled, rejected or not delivered come back automatically:
// the balance is «earned − points on live/delivered orders».
// Invite: every customer has a code; a new customer who signs up with it gets welcome points, and the inviter earns
// points when that friend's first order is delivered. All values are owner settings; the programme is off until the
// owner switches it on.
import crypto from 'node:crypto';
import { q, getSetting } from '../db.js';
import { bad } from './http.js';
import { notify } from './events.js';

export const LOYALTY_DEFAULTS = { enabled: false, earnPer1000: 1, pointValue: 25, minRedeem: 100, referralEnabled: false, welcomePoints: 100, inviterPoints: 200 };
export const loyaltyConfig = () => ({ ...LOYALTY_DEFAULTS, ...(getSetting('loyalty_config', null) || {}) });

const VOID = "('CANCELLED','REJECTED','DELIVERY_FAILED')";
/** Points the customer can spend now. */
export function pointsBalance(userId) {
  const earned = q.get('SELECT COALESCE(SUM(points),0) AS n FROM loyalty_points WHERE user_id = ?', userId).n;
  const used = q.get(`SELECT COALESCE(SUM(points_used),0) AS n FROM orders WHERE customer_id = ? AND status NOT IN ${VOID}`, userId).n;
  return Math.max(0, earned - used);
}
export function pointsHistory(userId) {
  const earned = q.all('SELECT points, reason, order_id, created_at FROM loyalty_points WHERE user_id = ? ORDER BY id DESC LIMIT 50', userId);
  const spent = q.all(`SELECT -points_used AS points, 'استخدام في طلب ' || code AS reason, id AS order_id, created_at FROM orders WHERE customer_id = ? AND points_used > 0 AND status NOT IN ${VOID} ORDER BY id DESC LIMIT 50`, userId);
  return [...earned, ...spent].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 50);
}
export function addPoints(userId, points, reason, orderId = null) {
  if (!(points > 0)) return;
  q.run('INSERT INTO loyalty_points(user_id, points, reason, order_id) VALUES (?,?,?,?)', userId, Math.round(points), reason, orderId);
}

/** Discount from points at checkout: { points, amount } (0 when not asked, off, or too few points). */
export function redeemFor(userId, wanted, deliveryFee) {
  const c = loyaltyConfig();
  if (!wanted || !c.enabled || !userId) return { points: 0, amount: 0 };
  const bal = pointsBalance(userId);
  if (bal < c.minRedeem) return { points: 0, amount: 0 };
  const maxPts = Math.floor(deliveryFee / c.pointValue);
  const pts = Math.min(bal, maxPts);
  return pts > 0 ? { points: pts, amount: pts * c.pointValue } : { points: 0, amount: 0 };
}

/** Delivered order: points for the customer; the inviter's reward on the friend's first delivered order. */
export function onDelivered(o) {
  const c = loyaltyConfig();
  if (o.kind === 'errand') return;
  if (c.enabled && o.subtotal > 0) {
    const pts = Math.floor(o.subtotal / 1000) * c.earnPer1000;
    if (pts > 0 && !q.get("SELECT 1 FROM loyalty_points WHERE order_id = ? AND reason LIKE 'طلب %'", o.id)) {
      addPoints(o.customer_id, pts, `طلب ${o.code}`, o.id);
      notify(o.customer_id, `⭐ كسبت ${pts} نقطة`, `رصيدك الآن ${pointsBalance(o.customer_id)} نقطة — استخدمها خصم في طلبك الجاي`, '#/account');
    }
  }
  if (c.referralEnabled) {
    const u = q.get('SELECT referred_by, name FROM users WHERE id = ?', o.customer_id);
    const first = q.get("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status = 'DELIVERED'", o.customer_id).n === 1;
    if (u?.referred_by && first && !q.get("SELECT 1 FROM loyalty_points WHERE user_id = ? AND order_id = ? AND reason LIKE 'دعوة%'", u.referred_by, o.id)) {
      addPoints(u.referred_by, c.inviterPoints, `دعوة ${u.name.split(' ')[0]} — أول طلب`, o.id);
      notify(u.referred_by, `🎁 صاحبك ${u.name.split(' ')[0]} طلب أول طلب`, `كسبت ${c.inviterPoints} نقطة — شكراً إنك نشرت زول فود`, '#/account');
    }
  }
}

/** The customer's invite code (made on first use). */
export function refCode(userId) {
  const u = q.get('SELECT ref_code FROM users WHERE id = ?', userId);
  if (u?.ref_code) return u.ref_code;
  let code;
  do code = 'ZOL' + crypto.randomBytes(3).toString('hex').toUpperCase(); while (q.get('SELECT 1 FROM users WHERE ref_code = ?', code));
  q.run('UPDATE users SET ref_code = ? WHERE id = ?', code, userId);
  return code;
}

/** New customer signed up with a friend's code: link them and give the welcome points. */
export function applyReferral(newUserId, code) {
  const c = loyaltyConfig();
  if (!code || !c.referralEnabled) return false;
  const inviter = q.get("SELECT id FROM users WHERE ref_code = ? COLLATE NOCASE AND role = 'customer' AND id <> ?", String(code).trim(), newUserId);
  if (!inviter) throw bad('كود الدعوة غير صحيح');
  q.run('UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL', inviter.id, newUserId);
  addPoints(newUserId, c.welcomePoints, 'هدية الانضمام بكود دعوة');
  return true;
}

// ---- favourites ----
export const favIds = (userId) => q.all('SELECT store_id FROM favorites WHERE user_id = ?', userId).map((r) => r.store_id);
export function toggleFav(userId, storeId, on) {
  if (on) q.run('INSERT OR IGNORE INTO favorites(user_id, store_id) VALUES (?, ?)', userId, storeId);
  else q.run('DELETE FROM favorites WHERE user_id = ? AND store_id = ?', userId, storeId);
  return favIds(userId);
}
