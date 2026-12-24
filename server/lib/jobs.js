// Background operations: merchant-acceptance timeout, unassigned-order alerts, daily database backups.
import { refundsJob } from './refunds.js';
import { q, getSetting } from '../db.js';
import { cancelOrder } from './orders.js';
import { audit } from './auth.js';
import { notify, publish } from './events.js';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { createBackup, listBackups } from './backup.js';
import { sendOffsiteBackup } from './offsite.js';
import { runDispatch } from './dispatch.js';
import { weeklyStatementJob } from './statements.js';
import { dailyCloseJob } from './dailyclose.js';
import { adsHousekeeping } from './ads.js';
import { dailyOfficeReports } from './offices.js';

/** «مكاتبنا»: Ahmed's daily report per office after the working day (17:00 Khartoum). */
export function officeReportsJob() {
  const h = new Date(Date.now() + config.timezoneOffsetHours * 3600e3).getUTCHours();
  if (h < 17) return;
  dailyOfficeReports().catch((e) => console.error('[jobs] office reports:', e.message));
}

function notifyStaff(perm, title, body, link) {
  const staff = q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin'
    OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission = ?)))`, perm);
  for (const s of staff) notify(s.id, title, body, link);
}

/** Cancel orders the merchant did not accept in time. Returns the number cancelled. */
export function expireUnacceptedOrders() {
  const mins = Number(getSetting('merchant_accept_timeout_min', 8));
  // Orders the customer already paid by transfer (receipt attached) give the cashier longer to check the account.
  const paidMins = Number(getSetting('merchant_accept_timeout_paid_min', 20));
  if (!mins) return 0;
  const rows = q.all(`SELECT * FROM orders WHERE status = 'PLACED'
    AND julianday('now') - julianday(created_at) > (CASE WHEN payment_receipt IS NOT NULL THEN ? ELSE ? END) / 1440.0`, paidMins || mins, mins);
  let n = 0;
  for (const o of rows) {
    const m = o.payment_receipt ? (paidMins || mins) : mins;
    try {
      cancelOrder(o, { id: null, role: 'system' }, `لم يقبل المتجر الطلب خلال ${m} دقيقة — تم الإلغاء تلقائياً`);
      audit(null, 'order.auto_cancelled', 'order', o.id, { code: o.code, minutes: mins });
      notifyStaff('orders.view', `إلغاء تلقائي للطلب ${o.code}`, `المتجر لم يرد خلال ${mins} دقائق`, '#/orders?scope=all');
      n++;
    } catch { /* state changed concurrently — ignore */ }
  }
  return n;
}

/**
 * Keep the customer's wait short after a transfer: remind the store once, then ask operations staff to call it.
 * The order still auto-cancels at merchant_accept_timeout_paid_min if nobody confirms.
 */
export function chaseUnconfirmedPayments() {
  const remind = Number(getSetting('payment_check_remind_min', 3));
  const escalate = Number(getSetting('payment_check_escalate_min', 8));
  let n = 0;
  if (remind) {
    const rows = q.all(`SELECT o.id, o.code, o.store_id, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id
      WHERE o.status = 'PLACED' AND o.payment_method = 'direct_store' AND o.payment_status = 'pending' AND o.payment_receipt IS NOT NULL
      AND o.payment_reminded_at IS NULL AND julianday('now') - julianday(COALESCE(o.payment_receipt_at, o.created_at)) > ? / 1440.0`, remind);
    for (const o of rows) {
      if (!q.run("UPDATE orders SET payment_reminded_at = datetime('now') WHERE id = ? AND payment_reminded_at IS NULL", o.id).changes) continue;
      notify(o.owner_id, `⏰ العميل حوّل — الطلب ${o.code} ينتظرك`, 'راجع حسابك وأكّد وصول المبلغ عشان تبدأ التحضير. الطلب بيتلغى تلقائياً لو ما اتأكد.', '#/orders');
      publish(`store:${o.store_id}`, 'order', { id: o.id, store_id: o.store_id, remind: 'payment' });
      n++;
    }
  }
  if (escalate) {
    const rows = q.all(`SELECT o.id, o.code, s.name AS store_name, COALESCE(NULLIF(s.owner_contact, ''), u.phone) AS store_phone FROM orders o JOIN stores s ON s.id = o.store_id JOIN users u ON u.id = s.owner_id
      WHERE o.status = 'PLACED' AND o.payment_method = 'direct_store' AND o.payment_status = 'pending' AND o.payment_receipt IS NOT NULL
      AND o.payment_escalated_at IS NULL AND julianday('now') - julianday(COALESCE(o.payment_receipt_at, o.created_at)) > ? / 1440.0`, escalate);
    for (const o of rows) {
      if (!q.run("UPDATE orders SET payment_escalated_at = datetime('now') WHERE id = ? AND payment_escalated_at IS NULL", o.id).changes) continue;
      notifyStaff('orders.intervene', `📞 اتصل بالمتجر — الطلب ${o.code}`, `${o.store_name} لم يؤكد تحويل العميل خلال ${escalate} دقائق${o.store_phone ? ` · ${o.store_phone}` : ''}`, '#/orders');
      publish('admin', 'badges', {});
      n++;
    }
  }
  return n;
}

/** Alert operations staff once about accepted orders that no courier has taken. */
export function alertUnassignedOrders() {
  const mins = Number(getSetting('dispatch_alert_min', 10));
  if (!mins) return 0;
  const rows = q.all(`SELECT o.id, o.code, s.name AS store_name FROM orders o JOIN stores s ON s.id = o.store_id
    WHERE o.status IN ('PREPARING','READY_FOR_PICKUP') AND o.courier_id IS NULL AND o.dispatch_alerted = 0
    AND (o.status = 'READY_FOR_PICKUP' OR o.payment_method <> 'direct_store' OR o.payment_status = 'confirmed')
    AND julianday('now') - julianday(COALESCE(o.ready_at, o.accepted_at)) > ? / 1440.0`, mins);
  for (const o of rows) {
    q.run('UPDATE orders SET dispatch_alerted = 1 WHERE id = ?', o.id);
    notifyStaff('orders.intervene', `⚠️ الطلب ${o.code} بدون مندوب`, `${o.store_name} — لم يقبله أي مندوب خلال ${mins} دقائق`, '#/orders');
    publish('admin', 'badges', {});
  }
  return rows.length;
}

/**
 * Storage housekeeping (daily): payment receipts of finished orders are deleted after the retention period
 * (default 180 days) so the disk does not fill up, and the owner is warned when free space runs low.
 */
let lastHousekeeping = 0;
export function storageHousekeeping({ force = false } = {}) {
  if (!force && Date.now() - lastHousekeeping < 23 * 3600e3) return null;
  lastHousekeeping = Date.now();
  const days = Number(getSetting('receipt_retention_days', 180));
  let removed = 0;
  if (days > 0) {
    const rows = q.all(`SELECT id, payment_receipt FROM orders WHERE payment_receipt IS NOT NULL
      AND status IN ('DELIVERED','CANCELLED','REJECTED','DELIVERY_FAILED') AND needs_review = 0
      AND julianday('now') - julianday(COALESCE(delivered_at, updated_at, created_at)) > ?`, days);
    for (const r of rows) {
      fs.rmSync(path.join(config.privateUploads, r.payment_receipt), { force: true });
      q.run("UPDATE orders SET payment_receipt = NULL WHERE id = ?", r.id);
      removed++;
    }
  }
  let freePct = null;
  try {
    const st = fs.statfsSync(config.dataDir);
    freePct = Math.round((st.bavail / st.blocks) * 100);
    if (freePct < 15) notifyStaff('staff.manage', '⚠️ مساحة التخزين قاربت على الامتلاء', `المساحة الفاضية ${freePct}% فقط — راجع النسخ الاحتياطية والملفات`, '#/backups');
  } catch { /* statfs not available */ }
  if (removed) console.log(`[jobs] removed ${removed} old payment receipts (> ${days} days)`);
  return { removed, freePct };
}

/** Weekly encrypted copy emailed to the owner (runs only once a key exists; at most one attempt per hour). */
let offsiteTried = 0;
export function weeklyOffsite() {
  if (Date.now() - offsiteTried < 3600e3) return;
  offsiteTried = Date.now();
  sendOffsiteBackup().catch((e) => console.error('[jobs] off-site backup:', e.message));
}

export function dailyBackup() {
  const last = listBackups()[0];
  if (last && Date.now() - new Date(last.created_at).getTime() < 23.5 * 3600e3) return null;
  return createBackup();
}

export function startJobs() {
  const tick = () => {
    for (const fn of [expireUnacceptedOrders, chaseUnconfirmedPayments, alertUnassignedOrders, dailyBackup, weeklyStatementJob, dailyCloseJob, storageHousekeeping, weeklyOffsite, adsHousekeeping, refundsJob, officeReportsJob]) {
      try { fn(); } catch (e) { console.error(`[jobs] ${fn.name}:`, e.message); }
    }
  };
  setTimeout(tick, 5000);
  setInterval(() => { try { runDispatch(); } catch (e) { console.error('[jobs] dispatch:', e.message); } }, 10_000);
  return setInterval(tick, 60_000);
}
