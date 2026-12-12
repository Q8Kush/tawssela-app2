// Customer refunds («الاسترداد»).
//
// The customer pays the store directly. When a paid order will not be delivered (the store rejects it, it is cancelled),
// a refund opens: the customer gives the account to refund to; the store has a deadline (owner setting, default 24 h)
// to transfer the full amount back and upload the bank receipt; the customer confirms it arrived. A store that let the
// money in can never answer "it did not arrive". When the deadline passes, the store gets a red point and the finance
// team can refund the customer from ZOL FOOD's account: the store then owes that amount in its next daily statement
// (and its security deposit settles it if it does not pay). Every step is recorded and both sides are told.
import { q, tx } from '../db.js';
import { bad, conflict, forbidden, notFound } from './http.js';
import { notify, publish } from './events.js';
import { postAdjustment, postRefundOnBehalf } from './ledger.js';
import { assertFreshRef } from './payref.js';
import { depositConfig } from './deposits.js';
import { addRedPoint } from './discipline.js';

export const REFUND_AR = {
  awaiting_account: 'بانتظار حساب العميل', due: 'على المتجر إرجاع المبلغ', sent: 'المتجر حوّل — بانتظار تأكيد العميل', confirmed: 'وصل المبلغ للعميل ✓',
  customer_not_received: 'العميل يقول ما وصله', store_not_received: 'المتجر يقول التحويل ما وصله أصلاً', paid_by_zol: 'رجّعته زول فود نيابة عن المتجر', closed: 'مغلق',
};
const get = (id) => q.get('SELECT * FROM order_refunds WHERE id = ?', id);
const touch = (id, set) => {
  const cols = Object.keys(set);
  q.run(`UPDATE order_refunds SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...cols.map((c) => set[c]), id);
  publish('admin', 'badges', {});
  return get(id);
};
const owner = (storeId) => q.get('SELECT owner_id, name FROM stores WHERE id = ?', storeId);
const managers = () => q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin' OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission IN ('finance.view','orders.view'))))`);
const money = (n) => `${Number(n).toLocaleString('en-US')} ج.س`;

/** Open a refund for a paid order that will not be delivered (idempotent). */
export function openRefund(order) {
  if (order.payment_method !== 'direct_store' || !order.payment_receipt) return null;
  const ex = q.get('SELECT * FROM order_refunds WHERE order_id = ?', order.id);
  if (ex) return ex;
  // the account the customer used for an earlier refund is suggested again
  const prev = q.get("SELECT customer_bank, customer_account_no, customer_account_name FROM order_refunds WHERE customer_id = ? AND customer_account_no IS NOT NULL ORDER BY id DESC LIMIT 1", order.customer_id);
  const id = Number(q.run('INSERT INTO order_refunds(order_id, store_id, customer_id, amount) VALUES (?,?,?,?)', order.id, order.store_id, order.customer_id, order.total).lastInsertRowid);
  notify(order.customer_id, '💸 استرداد مبلغ طلبك', `الطلب ${order.code} ما حيتوصل. أدخل رقم حسابك (بنكك أو فوري) في صفحة الطلب عشان المتجر يرجّع ليك ${money(order.total)}.${prev ? ' (حساب استردادك السابق جاهز — أكّده بس)' : ''}`, `#/order/${order.id}`);
  publish('admin', 'badges', {});
  return get(id);
}

export function refundForOrder(orderId) { return q.get('SELECT * FROM order_refunds WHERE order_id = ?', orderId); }
export function lastRefundAccount(customerId) {
  return q.get("SELECT customer_bank AS bank, customer_account_no AS accountNo, customer_account_name AS accountName FROM order_refunds WHERE customer_id = ? AND customer_account_no IS NOT NULL ORDER BY id DESC LIMIT 1", customerId) || null;
}

/** The customer gives the account to refund to: the store's deadline starts now. */
export function setRefundAccount(orderId, user, { bank, accountNo, accountName }) {
  const r = refundForOrder(orderId);
  if (!r || r.customer_id !== user.id) throw notFound('لا يوجد استرداد لهذا الطلب');
  if (!['awaiting_account', 'due'].includes(r.status)) throw conflict('الاسترداد في مرحلة لا يمكن فيها تغيير الحساب');
  const hours = depositConfig().refundHours;
  const out = touch(r.id, { customer_bank: bank, customer_account_no: accountNo, customer_account_name: accountName, account_at: new Date().toISOString().replace('T', ' ').slice(0, 19), status: 'due', due_at: q.get("SELECT datetime('now', ?) AS d", `+${hours} hours`).d });
  const s = owner(r.store_id); const o = q.get('SELECT code FROM orders WHERE id = ?', orderId);
  notify(s.owner_id, `💸 لازم ترجعوا ${money(r.amount)} للعميل`, `الطلب ${o.code}: حوّلوا المبلغ كامل لـ ${bank} ${accountNo} (${accountName}) خلال ${hours} ساعة، وارفعوا الإيصال من «الطلبات ← الاسترداد». التأخير = نقطة حمراء وتسدّده زول فود وتخصمه منكم.`, '#/statements');
  return out;
}

/** The store returned the money: transfer number + bank receipt (one transfer pays once, like every other payment). */
export function storeRefundSent(refundId, store, user, { reference, receiptFile }) {
  return tx(() => {
    const r = get(refundId);
    if (!r || r.store_id !== store.id) throw notFound('الاسترداد غير موجود');
    if (!['due', 'customer_not_received'].includes(r.status)) throw conflict(r.status === 'awaiting_account' ? 'العميل لسه ما أدخل حسابه' : 'تمت معالجة هذا الاسترداد');
    assertFreshRef(reference, { by: user });
    const out = touch(r.id, { status: 'sent', store_ref: reference.trim(), store_receipt: receiptFile, sent_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
    notify(r.customer_id, '💸 المتجر رجّع ليك المبلغ', `${money(r.amount)} — رقم العملية ${reference}. اتأكد من حسابك واضغط «وصلني» في صفحة الطلب.`, `#/order/${r.order_id}`);
    return out;
  });
}

/** The store says the customer's transfer never reached it — only possible if it never confirmed the money arrived. */
export function storeRefundNotReceived(refundId, store, note) {
  const r = get(refundId);
  if (!r || r.store_id !== store.id) throw notFound('الاسترداد غير موجود');
  const o = q.get('SELECT code, payment_status FROM orders WHERE id = ?', r.order_id);
  if (o.payment_status === 'confirmed') throw forbidden('أكّدتم وصول المبلغ لحسابكم قبل قبول الطلب — لازم ترجعوه للعميل');
  if (!['awaiting_account', 'due'].includes(r.status)) throw conflict('تمت معالجة هذا الاسترداد');
  const out = touch(r.id, { status: 'store_not_received', note: String(note).slice(0, 300) });
  notify(r.customer_id, 'المتجر يقول التحويل ما وصله', `الطلب ${o.code}: المتجر أفاد إن المبلغ ما وصل حسابه. لو متأكد إنك حوّلت، قدّم شكوى من صفحة الطلب ومعاك إيصالك وحنراجع.`, `#/order/${r.order_id}`);
  for (const m of managers()) notify(m.id, '⚠️ استرداد: المتجر يقول ما وصله', `${owner(r.store_id).name} — الطلب ${o.code} — ${money(r.amount)}`, '#/payouts');
  return out;
}

/** The customer confirms the refund arrived — or reports it did not. */
export function customerRefundAnswer(orderId, user, received, note = '') {
  const r = refundForOrder(orderId);
  if (!r || r.customer_id !== user.id) throw notFound('لا يوجد استرداد لهذا الطلب');
  if (!['sent', 'paid_by_zol'].includes(r.status) || (r.status === 'paid_by_zol' && received)) {
    if (r.status === 'paid_by_zol' && received) return touch(r.id, { note: 'العميل أكّد الاستلام' });
    throw conflict('ما في تحويل استرداد بانتظار تأكيدك');
  }
  if (received) {
    const out = touch(r.id, { status: 'confirmed' });
    notify(owner(r.store_id).owner_id, '✅ العميل أكّد وصول الاسترداد', `${money(r.amount)} — رقم العملية ${r.store_ref}`, '#/statements');
    return out;
  }
  if (String(note).trim().length < 3) throw bad('اكتب ملاحظة قصيرة عن المشكلة');
  const out = touch(r.id, { status: 'customer_not_received', note: String(note).slice(0, 300) });
  const o = q.get('SELECT code FROM orders WHERE id = ?', orderId);
  notify(owner(r.store_id).owner_id, '⚠️ العميل يقول الاسترداد ما وصله', `الطلب ${o.code} — رقم العملية ${r.store_ref}: «${note}». راجعوا التحويل.`, '#/statements');
  for (const m of managers()) notify(m.id, '⚠️ استرداد ما وصل العميل', `${owner(r.store_id).name} — الطلب ${o.code} — ${money(r.amount)} — رقم العملية ${r.store_ref}`, '#/payouts');
  return out;
}

/** Finance: ZOL FOOD refunded the customer from its account; the store owes it in its next statement. */
export function zolRefunds(refundId, by, { reference }) {
  return tx(() => {
    const r = get(refundId);
    if (!r) throw notFound('الاسترداد غير موجود');
    if (!['due', 'customer_not_received', 'store_not_received'].includes(r.status)) throw conflict('هذا الاسترداد لا يحتاج تدخل زول فود');
    if (!r.customer_account_no) throw conflict('العميل لسه ما أدخل حساب الاسترداد');
    assertFreshRef(reference);
    const o = q.get('SELECT code, vertical FROM orders WHERE id = ?', r.order_id);
    const s = owner(r.store_id);
    const adj = postAdjustment({ partyType: 'store', partyId: r.store_id, orderId: r.order_id, amount: r.amount, reason: `استرداد للعميل نيابة عن المتجر — الطلب ${o.code} — ${reference}`, by: by.id, segment: o.vertical || null });
    const out = touch(r.id, { status: 'paid_by_zol', zol_ref: reference.trim(), zol_paid_at: new Date().toISOString().replace('T', ' ').slice(0, 19), zol_by: by.id, adjustment_id: adj });
    postRefundOnBehalf(out, by.id);
    notify(r.customer_id, '💸 زول فود رجّعت ليك المبلغ', `${money(r.amount)} — رقم العملية ${reference}. اتأكد من حسابك.`, `#/order/${r.order_id}`);
    notify(s.owner_id, '⚠️ زول فود رجّعت مبلغ العميل نيابة عنكم', `الطلب ${o.code} — ${money(r.amount)} أُضيفت على كشفكم القادم.`, '#/statements');
    return out;
  });
}

/** Hourly: a store past its deadline gets one warning, a red point, and the case shows on the finance desk. */
export function refundsJob() {
  for (const r of q.all("SELECT * FROM order_refunds WHERE status = 'due' AND due_at < datetime('now') AND overdue_notified_at IS NULL")) {
    touch(r.id, { overdue_notified_at: q.get("SELECT datetime('now') AS d").d });
    const s = owner(r.store_id); const o = q.get('SELECT code FROM orders WHERE id = ?', r.order_id);
    notify(s.owner_id, '⛔ تأخرتم في إرجاع مبلغ العميل', `الطلب ${o.code} — ${money(r.amount)}. سُجّلت نقطة حمراء، وزول فود ممكن ترجعه للعميل وتخصمه منكم مع الكشف.`, '#/statements');
    addRedPoint(r.store_id, { kind: 'refund_late', note: `استرداد الطلب ${o.code}` });
    for (const m of managers()) notify(m.id, '⛔ استرداد متأخر', `${s.name} — الطلب ${o.code} — ${money(r.amount)}`, '#/payouts');
  }
}

export function refundsBoard() {
  return q.all(`SELECT r.*, o.code, s.name AS store, u.name AS customer, u.phone AS customer_phone,
      CASE WHEN r.status = 'due' AND r.due_at < datetime('now') THEN 1 ELSE 0 END AS overdue
    FROM order_refunds r JOIN orders o ON o.id = r.order_id JOIN stores s ON s.id = r.store_id JOIN users u ON u.id = r.customer_id
    WHERE r.status IN ('due','customer_not_received','store_not_received') OR (r.status = 'awaiting_account' AND r.created_at < datetime('now','-1 day'))
    ORDER BY overdue DESC, r.id`).map((r) => ({ ...r, statusAr: REFUND_AR[r.status] }));
}
