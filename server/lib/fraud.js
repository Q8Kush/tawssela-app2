// «الدرع المالي» — the financial-integrity shield.
//
// One bank transfer and one receipt picture pay for one thing, once. Anyone (customer, store or courier) who tries to
// reuse a transfer number or a receipt, whose receipt the finance team finds fake, who is reported by a store for a fake
// transfer, or who keeps probing records that are not theirs, gets a ⛔ warning; the management is told at once. After
// a few strikes (owner setting, default 3 in 30 days) the account is blocked: it can only read its notifications and
// talk to the management. When a blocked person writes to support the management sees a ⛔ alert. Only the owner lifts
// a block. Nothing is ever deleted: every strike stays on the person's record.
import crypto from 'node:crypto';
import { q, getSetting } from '../db.js';
import { conflict, HttpError } from './http.js';
import { notify, publish } from './events.js';

export const FRAUD_AR = {
  dup_ref: 'رقم تحويل مستخدم قبل كده',
  dup_receipt: 'صورة إيصال مستخدمة قبل كده',
  fake_receipt: 'إيصال مزيف / تحويل غير صحيح (رفضته المالية)',
  store_report: 'بلاغ من المتجر: التحويل ما وصل أو الإيصال مزيف',
  probing: 'محاولات متكررة للوصول لبيانات أو عمليات لا تخصه',
};
const APP_ROLES = ['customer', 'merchant', 'courier'];
const int = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
export const fraudConfig = () => ({
  blockAfter: int(getSetting('fraud_block_after', 3), 3, 1, 20),
  windowDays: int(getSetting('fraud_window_days', 30), 30, 1, 365),
  probeLimit: int(getSetting('fraud_probe_limit', 25), 25, 5, 500),
  probeWindowMin: 10,
});

function managers() {
  return q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin' OR (u.role = 'staff' AND EXISTS (
    SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission IN ('finance.view','orders.view'))))`);
}
const who = (u) => { const r = q.get('SELECT name, phone, role FROM users WHERE id = ?', u.id ?? u); return r ? `${r.name} (${r.phone}) — ${{ customer: 'عميل', merchant: 'متجر', courier: 'مندوب' }[r.role] || r.role}` : `#${u.id ?? u}`; };

/** Record a strike. Returns { count, blocked }. Staff and unknown users are never struck (their actions are audited). */
export function strike(user, kind, detail = '', { reportedBy = null } = {}) {
  const uid = user?.id ?? user;
  if (!uid) return { count: 0, blocked: false };
  const u = q.get('SELECT id, role, fraud_blocked_at FROM users WHERE id = ?', uid);
  if (!u || !APP_ROLES.includes(u.role)) return { count: 0, blocked: false };
  const c = fraudConfig();
  q.run('INSERT INTO fraud_events(user_id, kind, detail, reported_by) VALUES (?,?,?,?)', uid, kind, String(detail).slice(0, 300), reportedBy);
  const count = q.get(`SELECT COUNT(*) AS n FROM fraud_events WHERE user_id = ? AND created_at > datetime('now', ?)
    AND created_at > COALESCE((SELECT fraud_reset_at FROM users WHERE id = ?), '')`, uid, `-${c.windowDays} days`, uid).n;
  const left = c.blockAfter - count;
  if (!u.fraud_blocked_at) {
    notify(uid, '⛔ تحذير: محاولة مالية مرفوضة', `${FRAUD_AR[kind] || kind}${detail ? ` (${String(detail).slice(0, 80)})` : ''}. استخدام إيصال أو رقم تحويل مكرر أو مزيف مخالفة جسيمة.${left > 0 ? ` بعد ${left} ${left === 1 ? 'محاولة' : 'محاولات'} تاني حسابك حيتوقف.` : ''}`, '#/');
  }
  for (const m of managers()) notify(m.id, `⛔ محاولة تلاعب مالي (${count}/${c.blockAfter})`, `${who(uid)}: ${FRAUD_AR[kind] || kind}${detail ? ` — ${String(detail).slice(0, 120)}` : ''}`, '#/fraud');
  publish('admin', 'badges', {});
  let blocked = !!u.fraud_blocked_at;
  if (!blocked && count >= c.blockAfter) { block(uid, `${count} محاولات خلال ${c.windowDays} يوم — آخرها: ${FRAUD_AR[kind] || kind}`); blocked = true; }
  return { count, blocked };
}

export function block(uid, reason) {
  const r = q.run("UPDATE users SET fraud_blocked_at = datetime('now'), fraud_block_reason = ? WHERE id = ? AND fraud_blocked_at IS NULL", reason, uid);
  if (!r.changes) return;
  const u = q.get('SELECT role FROM users WHERE id = ?', uid);
  if (u?.role === 'courier') {
    // off the road at once: no new offers. An order already with him stays visible to the management to reassign.
    import('./dispatch.js').then((d) => { try { d.closeShift?.({ id: uid }); } catch { /* busy with a delivery — eligibility already excludes him */ } }).catch(() => {});
    q.run('UPDATE courier_profiles SET online = 0 WHERE user_id = ?', uid);
  }
  notify(uid, '⛔ تم إيقاف حسابك', 'بسبب محاولات متكررة لاستخدام إيصالات أو أرقام تحويل مكررة أو مزيفة. تواصل مع الإدارة من «الدعم» لمراجعة حالتك.', '#/support');
  for (const m of managers()) notify(m.id, '⛔ تم حجب حساب تلقائياً', `${who(uid)} — ${reason}`, '#/fraud');
  import('./authlog.js').then((a) => a.alertOwner('حجب حساب بسبب محاولات تلاعب مالي', `${who(uid)} — ${reason}`)).catch(() => {});
  publish('admin', 'badges', {});
}

export function unblock(uid, by, note) {
  const r = q.run("UPDATE users SET fraud_blocked_at = NULL, fraud_block_reason = NULL, fraud_contact_alert_at = NULL, fraud_reset_at = datetime('now') WHERE id = ? AND fraud_blocked_at IS NOT NULL", uid);
  if (!r.changes) return false;
  q.run('INSERT INTO audit_logs(actor_id, actor_name, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)', by.id, by.name, 'fraud.unblocked', 'user', uid, JSON.stringify({ note }));
  // the record stays untouched; counting restarts from now so the next strike is a fresh warning, not an instant block
  notify(uid, '✅ تم فك إيقاف حسابك', 'راجعت الإدارة حالتك. أي محاولة جديدة لاستخدام إيصال أو رقم تحويل مكرر توقف الحساب تاني.', '#/');
  publish('admin', 'badges', {});
  return true;
}

/** A blocked person wrote to the management (support chat / ticket): flag it loudly, at most once an hour. */
export function blockedContact(uid, where = 'الدعم') {
  const u = q.get('SELECT id, fraud_blocked_at FROM users WHERE id = ?', uid);
  if (!u?.fraud_blocked_at) return;
  const r = q.run("UPDATE users SET fraud_contact_alert_at = datetime('now') WHERE id = ? AND (fraud_contact_alert_at IS NULL OR fraud_contact_alert_at < datetime('now','-1 hour'))", uid);
  if (!r.changes) return;
  for (const m of managers()) notify(m.id, '⛔ تواصل من حساب محجوب', `${who(uid)} كتب في ${where}. الحساب محجوب بسبب محاولات تلاعب مالي — راجع سجله قبل أي إجراء.`, '#/fraud');
}

// ---- Receipts: the same picture cannot pay twice ----
export function receiptHash(dataUrl) {
  const m = typeof dataUrl === 'string' && dataUrl.match(/^data:[a-z/+.-]+;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  return crypto.createHash('sha256').update(Buffer.from(m[1], 'base64')).digest('hex');
}
/** Is this picture already paying for something that still stands? (a receipt the finance team rejected frees it) */
export function receiptUsed(hash) {
  if (!hash) return false;
  return !!q.get(`SELECT 1 FROM receipt_hashes h WHERE h.hash = ? AND (
      (h.kind IN ('order','errand') AND EXISTS (SELECT 1 FROM orders o WHERE o.id = h.ref_id))
      OR (h.kind = 'statement_payment' AND EXISTS (SELECT 1 FROM statement_payments p WHERE p.id = h.ref_id AND p.status <> 'rejected'))
      OR (h.kind = 'fine' AND EXISTS (SELECT 1 FROM store_fines f WHERE f.id = h.ref_id AND f.status IN ('submitted','paid')))
      OR (h.kind = 'ad' AND EXISTS (SELECT 1 FROM ad_campaigns a WHERE a.id = h.ref_id AND a.status NOT IN ('rejected','cancelled')))
      OR (h.kind = 'deposit' AND EXISTS (SELECT 1 FROM store_deposits d WHERE d.id = h.ref_id AND d.status <> 'rejected'))
      OR (h.kind = 'refund' AND EXISTS (SELECT 1 FROM order_refunds r WHERE r.id = h.ref_id))
      OR (h.kind = 'wallet_topup' AND EXISTS (SELECT 1 FROM wallet_topups w WHERE w.id = h.ref_id AND w.status <> 'rejected'))
      OR (h.kind = 'reg_fee' AND EXISTS (SELECT 1 FROM stores s WHERE s.id = h.ref_id AND s.reg_fee_status IN ('submitted','paid')))
    ) LIMIT 1`, hash);
}
/** Check before saving: a reused picture is refused and counts as a strike. Returns the fingerprint to keep. */
export function checkReceipt(dataUrl, user) {
  // Operator switch for automated test suites that reuse one sample picture (never set in production).
  if (process.env.RECEIPT_DUP_CHECK === 'off') return null;
  const h = receiptHash(dataUrl);
  if (h && receiptUsed(h)) {
    throw Object.assign(conflict('⛔ صورة الإيصال دي اتستخدمت قبل كده لعملية تانية. كل إيصال يُستخدم مرة واحدة بس — محاولة استخدام إيصال مكرر أو مزيف بتوقف الحساب.'),
      user ? { strike: { user, kind: 'dup_receipt', detail: '' } } : {});
  }
  return h;
}
export function keepReceipt(hash, kind, refId, userId = null) {
  if (hash && refId) q.run('INSERT INTO receipt_hashes(hash, kind, ref_id, user_id) VALUES (?,?,?,?)', hash, kind, refId, userId);
}

// ---- Probing: many refusals in a short time on the app APIs ----
const probes = new Map(); // userId -> { n, since, struck }
export function noteRefusal(user, status, path) {
  if (!user || !APP_ROLES.includes(user.role) || ![403, 404].includes(status) || !/^\/api\/(customer|merchant|courier)\//.test(path)) return;
  const c = fraudConfig();
  const now = Date.now();
  let p = probes.get(user.id);
  if (!p || now - p.since > c.probeWindowMin * 60e3) { p = { n: 0, since: now, struck: false }; probes.set(user.id, p); }
  p.n++;
  if (p.n >= c.probeLimit && !p.struck) { p.struck = true; strike(user, 'probing', `${p.n} طلب مرفوض خلال ${c.probeWindowMin} دقائق — آخرها ${path}`); }
}

// ---- The gate: a blocked account can only read, sign out and talk to the management ----
const OPEN = [/^\/api\/me$/, /^\/api\/auth\/logout$/, /^\/api\/notifications/, /^\/api\/events$/, /^\/api\/chat/, /^\/api\/support/, /^\/api\/push\//, /^\/api\/public\//, /^\/api\/meta$/];
export function gate(user, method, path) {
  if (!user?.fraud_blocked_at || !APP_ROLES.includes(user.role)) return;
  if (OPEN.some((r) => r.test(path))) return;
  if (method === 'GET' && /^\/api\/(customer|merchant|courier)\/(me|store|statements|wallet|orders|dues)$/.test(path)) return; // can still see what it owes / is owed
  throw new HttpError(403, '⛔ حسابك موقوف بسبب محاولات متكررة لاستخدام إيصالات أو أرقام تحويل مكررة أو مزيفة. تواصل مع الإدارة من «الدعم» لمراجعة حالتك.', { code: 'FRAUD_BLOCKED' });
}

export function fraudBoard() {
  const c = fraudConfig();
  const people = q.all(`SELECT u.id, u.name, u.phone, u.role, u.fraud_blocked_at, u.fraud_block_reason, u.fraud_contact_alert_at,
      COUNT(f.id) AS total, SUM(CASE WHEN f.created_at > datetime('now', ?) THEN 1 ELSE 0 END) AS recent, MAX(f.created_at) AS last_at
    FROM users u JOIN fraud_events f ON f.user_id = u.id GROUP BY u.id ORDER BY u.fraud_blocked_at IS NULL, last_at DESC LIMIT 300`, `-${c.windowDays} days`);
  const events = q.all(`SELECT f.*, u.name, u.phone, u.role, r.name AS reported_by_name FROM fraud_events f JOIN users u ON u.id = f.user_id LEFT JOIN users r ON r.id = f.reported_by
    ORDER BY f.id DESC LIMIT 300`);
  return { config: c, kinds: FRAUD_AR, people, events: events.map((e) => ({ ...e, kindAr: FRAUD_AR[e.kind] || e.kind })) };
}
