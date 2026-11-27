// Background operations: merchant-acceptance timeout, unassigned-order alerts, daily database backups.
import { q, getSetting } from '../db.js';
import { cancelOrder } from './orders.js';
import { audit } from './auth.js';
import { notify, publish } from './events.js';
import { createBackup, listBackups } from './backup.js';
import { runDispatch } from './dispatch.js';
import { weeklyStatementJob } from './statements.js';

function notifyStaff(perm, title, body, link) {
  const staff = q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin'
    OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission = ?)))`, perm);
  for (const s of staff) notify(s.id, title, body, link);
}

/** Cancel orders the merchant did not accept in time. Returns the number cancelled. */
export function expireUnacceptedOrders() {
  const mins = Number(getSetting('merchant_accept_timeout_min', 8));
  if (!mins) return 0;
  const rows = q.all("SELECT * FROM orders WHERE status = 'PLACED' AND julianday('now') - julianday(created_at) > ? / 1440.0", mins);
  let n = 0;
  for (const o of rows) {
    try {
      cancelOrder(o, { id: null, role: 'system' }, `لم يقبل المتجر الطلب خلال ${mins} دقائق — تم الإلغاء تلقائياً`);
      audit(null, 'order.auto_cancelled', 'order', o.id, { code: o.code, minutes: mins });
      notifyStaff('orders.view', `إلغاء تلقائي للطلب ${o.code}`, `المتجر لم يرد خلال ${mins} دقائق`, '#/orders?scope=all');
      n++;
    } catch { /* state changed concurrently — ignore */ }
  }
  return n;
}

/** Alert operations staff once about accepted orders that no courier has taken. */
export function alertUnassignedOrders() {
  const mins = Number(getSetting('dispatch_alert_min', 10));
  if (!mins) return 0;
  const rows = q.all(`SELECT o.id, o.code, s.name AS store_name FROM orders o JOIN stores s ON s.id = o.store_id
    WHERE o.status = 'READY_FOR_PICKUP' AND o.courier_id IS NULL AND o.dispatch_alerted = 0
    AND julianday('now') - julianday(COALESCE(o.ready_at, o.accepted_at)) > ? / 1440.0`, mins);
  for (const o of rows) {
    q.run('UPDATE orders SET dispatch_alerted = 1 WHERE id = ?', o.id);
    notifyStaff('orders.intervene', `⚠️ الطلب ${o.code} بدون مندوب`, `${o.store_name} — لم يقبله أي مندوب خلال ${mins} دقائق`, '#/orders');
    publish('admin', 'badges', {});
  }
  return rows.length;
}

export function dailyBackup() {
  const last = listBackups()[0];
  if (last && Date.now() - new Date(last.created_at).getTime() < 23.5 * 3600e3) return null;
  return createBackup();
}

export function startJobs() {
  const tick = () => {
    for (const fn of [expireUnacceptedOrders, alertUnassignedOrders, dailyBackup, weeklyStatementJob]) {
      try { fn(); } catch (e) { console.error(`[jobs] ${fn.name}:`, e.message); }
    }
  };
  setTimeout(tick, 5000);
  setInterval(() => { try { runDispatch(); } catch (e) { console.error('[jobs] dispatch:', e.message); } }, 10_000);
  return setInterval(tick, 60_000);
}
