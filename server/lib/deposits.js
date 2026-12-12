// Store security deposit («التأمين»).
//
// The owner sets an amount (0 = off). A store that must keep it (new stores while it is on, or any store the owner
// marks) receives no orders until its deposit is in ZOL FOOD's account and confirmed. When a daily statement goes
// unpaid long enough to pause the store, the deposit settles it automatically, the store is told, and it tops the
// deposit up. The owner returns a deposit (by bank transfer) when a store leaves. Every movement is in the ledger.
import { q, tx, getSetting, setSetting } from '../db.js';
import { bad, conflict, notFound } from './http.js';
import { notify, publish } from './events.js';
import { depositBalance, postDepositReceived, postDepositReleased } from './ledger.js';
import { assertFreshRef } from './payref.js';
import { verifyPayment } from './statements.js';

const int = (v, d) => { const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : d; };
export const depositConfig = () => ({ amount: int(getSetting('store_deposit_amount', 0), 0), refundHours: int(getSetting('refund_hours', 24), 24) || 24 });
export function setDepositConfig({ amount, refundHours }) {
  setSetting('store_deposit_amount', amount);
  if (refundHours) setSetting('refund_hours', refundHours);
  return depositConfig();
}
export { depositBalance };

/** Is the store short of its required deposit? (then it receives no orders) */
export function depositShort(store) {
  const c = depositConfig();
  if (!store?.deposit_required || !c.amount) return 0;
  return Math.max(0, c.amount - depositBalance(store.id));
}

export function depositView(store) {
  const c = depositConfig();
  return {
    amount: c.amount, required: !!store.deposit_required, balance: depositBalance(store.id), short: depositShort(store),
    pending: q.get("SELECT COALESCE(SUM(amount),0) AS a FROM store_deposits WHERE store_id = ? AND kind = 'payment' AND status = 'pending'", store.id).a,
    history: q.all('SELECT id, kind, amount, status, reference, statement_id, note, created_at, decided_at FROM store_deposits WHERE store_id = ? ORDER BY id DESC LIMIT 50', store.id),
  };
}

/** The store transferred (part of) its deposit to ZOL FOOD's account: waits for the finance team to match it. */
export function submitDeposit(store, user, { amount, reference, receiptFile }) {
  if (!(amount > 0)) throw bad('اكتب مبلغ التأمين اللي حوّلته');
  assertFreshRef(reference, { by: user });
  const id = Number(q.run("INSERT INTO store_deposits(store_id, kind, amount, reference, receipt_file, created_by) VALUES (?, 'payment', ?, ?, ?, ?)", store.id, amount, reference.trim(), receiptFile, user.id).lastInsertRowid);
  publish('admin', 'badges', {});
  return q.get('SELECT * FROM store_deposits WHERE id = ?', id);
}

/** Finance: the deposit transfer is (or is not) in ZOL FOOD's account. */
export function decideDeposit(id, by, ok, note = '') {
  return tx(() => {
    const d = q.get("SELECT * FROM store_deposits WHERE id = ? AND kind = 'payment'", id);
    if (!d) throw notFound('دفعة التأمين غير موجودة');
    if (d.status !== 'pending') throw conflict('تم البت في هذه الدفعة مسبقاً');
    const store = q.get('SELECT * FROM stores WHERE id = ?', d.store_id);
    q.run("UPDATE store_deposits SET status = ?, decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ? AND status = 'pending'", ok ? 'verified' : 'rejected', by.id, note || '', id);
    if (ok) {
      postDepositReceived(d, store, by.id);
      notify(store.owner_id, '✅ وصل التأمين', `${d.amount.toLocaleString('en-US')} ج.س — رصيد التأمين الآن ${depositBalance(store.id).toLocaleString('en-US')} ج.س`, '#/statements');
    } else {
      notify(store.owner_id, '⚠️ تحويل التأمين ما وصل', `رقم العملية ${d.reference}${note ? ` — ${note}` : ''}. تأكدوا وأعيدوا الإرسال.`, '#/statements');
    }
    publish('admin', 'badges', {});
    return q.get('SELECT * FROM store_deposits WHERE id = ?', id);
  });
}

/**
 * Settle an overdue statement from the deposit (automatically when the store would be paused, or by the finance team).
 * Returns the amount taken (0 when there is nothing to take).
 */
export function applyDeposit(storeId, statementId, by = null) {
  return tx(() => {
    const S = q.get('SELECT * FROM statements WHERE id = ?', statementId);
    if (!S || S.party_type !== 'store' || S.party_id !== storeId || S.closing_balance <= 0) return 0;
    const paidOrPending = q.get("SELECT COALESCE(SUM(amount),0) AS a FROM statement_payments WHERE statement_id = ? AND status IN ('verified','pending_verification')", S.id).a;
    const open = S.closing_balance - paidOrPending;
    const take = Math.min(open, depositBalance(storeId));
    if (take <= 0) return 0;
    if (!['approved', 'partially_settled'].includes(S.status)) q.run("UPDATE statements SET status = 'approved', approved_at = COALESCE(approved_at, datetime('now')) WHERE id = ? AND status = 'awaiting_confirmation'", S.id);
    const actor = by || q.get("SELECT id FROM users WHERE role = 'super_admin' ORDER BY id LIMIT 1");
    const depId = Number(q.run("INSERT INTO store_deposits(store_id, kind, amount, status, statement_id, note, created_by, decided_at) VALUES (?, 'applied', ?, 'verified', ?, ?, ?, datetime('now'))", storeId, take, S.id, `سداد كشف #${S.id} من التأمين`, actor?.id ?? null).lastInsertRowid);
    const pay = Number(q.run("INSERT INTO statement_payments(statement_id, direction, amount, method, reference, note, recorded_by, via_deposit) VALUES (?, 'to_platform', ?, 'bank_transfer', ?, ?, ?, 1)", S.id, take, `DEPOSIT-${depId}`, 'سداد تلقائي من تأمين المتجر', actor.id).lastInsertRowid);
    verifyPayment(pay, { id: actor.id }, true);
    const store = q.get('SELECT owner_id FROM stores WHERE id = ?', storeId);
    const left = depositBalance(storeId);
    notify(store.owner_id, '🔐 سدّدنا كشفكم من التأمين', `خصمنا ${take.toLocaleString('en-US')} ج.س من التأمين لسداد كشف #${S.id} المتأخر. رصيد التأمين الآن ${left.toLocaleString('en-US')} ج.س — كمّلوه من «التسويات» عشان متجركم يفضل شغال.`, '#/statements');
    publish('admin', 'badges', {});
    return { take, paymentId: pay, depositId: depId };
  });
}

/** Owner: return (part of) a deposit to the store, after transferring it from ZOL FOOD's account. */
export function releaseDeposit(storeId, by, { amount, reference }) {
  return tx(() => {
    const store = q.get('SELECT * FROM stores WHERE id = ?', storeId);
    if (!store) throw notFound('المتجر غير موجود');
    if (!(amount > 0) || amount > depositBalance(storeId)) throw bad('المبلغ أكبر من رصيد التأمين');
    assertFreshRef(reference);
    const id = Number(q.run("INSERT INTO store_deposits(store_id, kind, amount, status, reference, note, created_by, decided_by, decided_at) VALUES (?, 'released', ?, 'verified', ?, 'إرجاع التأمين للمتجر', ?, ?, datetime('now'))", storeId, amount, reference.trim(), by.id, by.id).lastInsertRowid);
    postDepositReleased(q.get('SELECT * FROM store_deposits WHERE id = ?', id), store, by.id);
    notify(store.owner_id, '💸 رجّعنا ليكم التأمين', `${amount.toLocaleString('en-US')} ج.س — رقم العملية ${reference}`, '#/statements');
    return depositView(store);
  });
}
