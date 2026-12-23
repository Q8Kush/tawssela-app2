// One bank transfer pays for one thing, once: an order, an errand, a promotion, a registration fee or a sponsor deal.
// Transfer numbers are compared in their canonical form (see normRef), across every store and every customer.
import { q, normRef } from '../db.js';
import { conflict } from './http.js';

export { normRef };
/** Is this transfer number already used anywhere? `except*` leaves out the record being paid. */
export function refUsed(ref, { exceptOrder = 0, exceptCampaign = 0, exceptStore = 0, exceptSponsor = 0, exceptPayment = 0, exceptFine = 0 } = {}) {
  const n = normRef(ref);
  if (!n) return false;
  return !!(q.get('SELECT 1 FROM orders WHERE ref_norm(payment_ref) = ? AND id <> ? LIMIT 1', n, exceptOrder)
    || q.get("SELECT 1 FROM ad_campaigns WHERE ref_norm(pay_ref) = ? AND id <> ? AND status NOT IN ('rejected','cancelled') LIMIT 1", n, exceptCampaign)
    || q.get("SELECT 1 FROM stores WHERE ref_norm(reg_fee_ref) = ? AND id <> ? AND reg_fee_status IN ('submitted','paid') LIMIT 1", n, exceptStore)
    || q.get('SELECT 1 FROM sponsor_ads WHERE ref_norm(pay_ref) = ? AND id <> ? LIMIT 1', n, exceptSponsor)
    // settlement transfers (stores paying their day, ZOL FOOD paying couriers) and fine payments
    || q.get("SELECT 1 FROM statement_payments WHERE ref_norm(reference) = ? AND id <> ? AND status <> 'rejected' LIMIT 1", n, exceptPayment)
    || q.get("SELECT 1 FROM store_fines WHERE ref_norm(reference) = ? AND id <> ? AND status IN ('submitted','paid') LIMIT 1", n, exceptFine)
    // security deposits (paid in or returned) and customer refunds (by the store or by ZOL FOOD)
    || q.get("SELECT 1 FROM store_deposits WHERE ref_norm(reference) = ? AND status <> 'rejected' LIMIT 1", n)
    || q.get('SELECT 1 FROM order_refunds WHERE ref_norm(store_ref) = ? OR ref_norm(zol_ref) = ? LIMIT 1', n, n)
    // customer wallet top-ups (a rejected one frees its number)
    || q.get("SELECT 1 FROM wallet_topups WHERE ref_norm(pay_ref) = ? AND status <> 'rejected' LIMIT 1", n)
    // older direct settlements
    || q.get('SELECT 1 FROM settlements WHERE ref_norm(reference) = ? LIMIT 1', n)
    || q.get('SELECT 1 FROM merchant_settlements WHERE ref_norm(reference) = ? LIMIT 1', n));
}
/**
 * Refuse a transfer number already used. With `by` (the person submitting it) the attempt is a strike on their record
 * (lib/fraud.js) — taken by the request handler after the transaction rolls back, so the strike itself is never lost.
 */
export function assertFreshRef(ref, opts = {}, msg = '⛔ رقم العملية ده مستخدم قبل كده — كل تحويل يُستخدم مرة واحدة بس. محاولة استخدام رقم مكرر أو مزيف مخالفة بتوقف الحساب') {
  if (refUsed(ref, opts)) throw Object.assign(conflict(msg), opts.by ? { strike: { user: opts.by, kind: 'dup_ref', detail: `رقم العملية ${String(ref).slice(0, 40)}` } } : {});
}
