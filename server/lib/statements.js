// Settlement statements: weekly per store, on demand per courier. Statements are never edited after creation;
// corrections are adjustments that flow into the next statement. Payments are recorded, then verified, and only
// verified payments are posted to the ledger.
import { q, tx, getSetting } from '../db.js';
import { bad, conflict, notFound, forbidden } from './http.js';
import { postStatementPayment } from './ledger.js';
import { notify } from './events.js';
import { assertFreshRef } from './payref.js';
import { config } from '../config.js';

export const STATEMENT_STATUS_AR = {
  pending_review: 'قيد المراجعة', awaiting_confirmation: 'بانتظار تأكيد المتجر', approved: 'معتمد', partially_settled: 'مسدّد جزئياً',
  settled: 'مسدّد', disputed: 'معترض عليه', cancelled: 'ملغي / معدّل',
};
const STORE_ACCOUNTS = "('STORE_RECEIVABLE','MERCHANT_PAYABLE')";
const ORDER_JOURNALS = "('order_delivered','order_delivered_direct','errand_delivered')";

/** Weekly period (Saturday 00:00 → next Saturday 00:00, platform local time) containing `date`, as UTC ISO strings. */
export function weekBounds(date = new Date(), offsetWeeks = 0) {
  const off = config.timezoneOffsetHours * 3600e3;
  const local = new Date(date.getTime() + off);
  const startDay = Number(getSetting('week_start_day', 6)); // 6 = Saturday
  const back = (local.getUTCDay() - startDay + 7) % 7;
  const startLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back + offsetWeeks * 7);
  return { start: new Date(startLocal - off).toISOString(), end: new Date(startLocal + 7 * 86400e3 - off).toISOString() };
}

const sumLines = (journalIds, accountsSql, partyType, partyId) => (journalIds.length
  ? q.get(`SELECT COALESCE(SUM(amount),0) AS s FROM ledger_lines WHERE journal_id IN (${journalIds.map(() => '?').join(',')}) AND account IN ${accountsSql} AND party_type = ? AND party_id = ?`, ...journalIds, partyType, partyId).s
  : 0);

/** Amount still open on a statement, in the statement's own sign (store: + store owes; courier: + Tawseela owes). */
export const remaining = (s) => (s.status === 'cancelled' ? 0 : Math.sign(s.closing_balance) * (Math.abs(s.closing_balance) - s.verified_paid));

/** Sum still open on earlier statements (shown as "previous outstanding"; each statement is paid on its own, so nothing is double counted). */
function openBalance(partyType, partyId) {
  return q.all("SELECT * FROM statements WHERE party_type = ? AND party_id = ? AND status NOT IN ('cancelled','settled')", partyType, partyId).reduce((a, x) => a + remaining(x), 0);
}
const hasStatements = (partyType, partyId) => !!q.get("SELECT 1 FROM statements WHERE party_type = ? AND party_id = ? AND status != 'cancelled'", partyType, partyId);

export function financeStaff() {
  return q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin'
    OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission = 'finance.view')))`);
}

/** Generate a store statement for a period. Orders are included once (statement_id lock). */
export function generateStoreStatement(storeId, { periodStart, periodEnd, by = null, quiet = false, cycle = 'weekly' }) {
  return tx(() => {
    const store = q.get('SELECT * FROM stores WHERE id = ?', storeId);
    if (!store) throw notFound('المتجر غير موجود');
    if (q.get("SELECT 1 FROM statements WHERE party_type = 'store' AND party_id = ? AND period_start = ? AND status != 'cancelled'", storeId, periodStart)) {
      throw conflict('يوجد كشف لهذه الفترة مسبقاً');
    }
    const orders = q.all(`SELECT * FROM orders WHERE store_id = ? AND kind <> 'errand' AND status = 'DELIVERED' AND statement_id IS NULL AND julianday(delivered_at) < julianday(?)`, storeId, periodEnd);
    const adjustments = q.all("SELECT * FROM adjustments WHERE party_type = 'store' AND party_id = ? AND statement_id IS NULL AND julianday(created_at) < julianday(?)", storeId, periodEnd);
    if (!orders.length && !adjustments.length) return null;
    const orderJournals = orders.length ? q.all(`SELECT id FROM ledger_journals WHERE ref_type = 'order' AND type IN ${ORDER_JOURNALS} AND ref_id IN (${orders.map(() => '?').join(',')})`, ...orders.map((o) => o.id)).map((j) => j.id) : [];
    const adjJournals = adjustments.map((a) => a.journal_id);
    const periodNet = sumLines([...orderJournals, ...adjJournals], STORE_ACCOUNTS, 'store', storeId);
    // Legacy (pre-statement) manual settlements are folded into the store's first statement.
    const legacy = hasStatements('store', storeId) ? 0 : q.get(`SELECT COALESCE(SUM(l.amount),0) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
          WHERE l.account IN ${STORE_ACCOUNTS} AND l.party_type = 'store' AND l.party_id = ? AND j.type NOT IN ('order_delivered','order_delivered_direct','adjustment','statement_payment')`, storeId).s;
    const previous = openBalance('store', storeId);
    const counts = q.get(`SELECT SUM(CASE WHEN status IN ('CANCELLED','REJECTED') THEN 1 ELSE 0 END) AS cancelled, SUM(CASE WHEN status = 'DELIVERY_FAILED' THEN 1 ELSE 0 END) AS failed
      FROM orders WHERE store_id = ? AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)`, storeId, periodStart, periodEnd);
    const sum = (f) => orders.reduce((a, o) => a + f(o), 0);
    const r = q.run(`INSERT INTO statements(party_type, party_id, segment, period_start, period_end, orders_count, orders_value, cancelled_count, failed_count, delivery_fees, service_fees,
        commissions, tips, discounts, subsidies, adjustments_total, previous_balance, period_net, closing_balance, details, created_by, ad_fees, cycle)
      VALUES ('store',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    storeId, store.vertical, periodStart, periodEnd, orders.length, sum((o) => o.subtotal), counts.cancelled || 0, counts.failed || 0,
    sum((o) => o.courier_fee), sum((o) => o.service_fee), sum((o) => o.commission_amount), sum((o) => o.tip), sum((o) => o.discount), sum((o) => o.courier_fee - o.delivery_fee),
    adjustments.reduce((a, x) => a + x.amount, 0), previous, periodNet + legacy, periodNet + legacy,
    JSON.stringify({ legacyBalance: legacy, orderIds: orders.map((o) => o.id), adjustmentIds: adjustments.map((a) => a.id), legacyOrders: orders.filter((o) => ['cod', 'bankak'].includes(o.payment_method)).length }), by, sum((o) => o.ad_fee || 0), cycle);
    const id = Number(r.lastInsertRowid);
    if (orders.length) q.run(`UPDATE orders SET statement_id = ? WHERE id IN (${orders.map(() => '?').join(',')}) AND statement_id IS NULL`, id, ...orders.map((o) => o.id));
    if (adjustments.length) q.run(`UPDATE adjustments SET statement_id = ? WHERE id IN (${adjustments.map(() => '?').join(',')})`, id, ...adjustments.map((a) => a.id));
    if (!quiet) for (const s of financeStaff()) notify(s.id, `كشف تسوية جديد: ${store.name}`, 'بانتظار المراجعة', '#/statements');
    return getStatement(id);
  });
}

/** Generate statements for every store with activity in the given week (default: the last completed week). */
export function generateWeeklyStoreStatements({ periodStart, periodEnd, by = null } = {}) {
  if (!periodStart) ({ start: periodStart, end: periodEnd } = weekBounds(new Date(), -1));
  const stores = q.all(`SELECT DISTINCT s.id FROM stores s WHERE EXISTS (SELECT 1 FROM orders o WHERE o.store_id = s.id AND o.kind <> 'errand' AND o.status = 'DELIVERED' AND o.statement_id IS NULL AND julianday(o.delivered_at) < julianday(?))
    OR EXISTS (SELECT 1 FROM adjustments a WHERE a.party_type = 'store' AND a.party_id = s.id AND a.statement_id IS NULL)`, periodEnd);
  const made = [];
  for (const s of stores) {
    try { const st = generateStoreStatement(s.id, { periodStart, periodEnd, by, quiet: true }); if (st) made.push(st); } catch (e) { if (e.status !== 409) throw e; }
  }
  // One summary notification for the whole batch (not one per store).
  if (made.length) {
    const total = made.reduce((a, x) => a + x.closing_balance, 0);
    for (const f of financeStaff()) notify(f.id, `📒 صدرت ${made.length} كشوف تسوية للمتاجر`, `إجمالي المستحق ${total.toLocaleString('en-US')} ج.س — بانتظار المراجعة والإرسال`, '#/statements');
  }
  return made;
}

/** Courier earnings statement for everything not yet included in a statement. */
export function generateCourierStatement(courierId, { by = null, periodEnd = null, cycle = 'weekly', quiet = false } = {}) {
  return tx(() => {
    const c = q.get('SELECT u.id, u.name FROM users u JOIN courier_profiles p ON p.user_id = u.id WHERE u.id = ?', courierId);
    if (!c) throw notFound('المندوب غير موجود');
    const cut = periodEnd || new Date(Date.now() + 1000).toISOString();
    const orders = q.all("SELECT * FROM orders WHERE courier_id = ? AND status = 'DELIVERED' AND courier_statement_id IS NULL AND settlement_id IS NULL AND julianday(delivered_at) < julianday(?) ORDER BY delivered_at", courierId, cut);
    const adjustments = q.all("SELECT * FROM adjustments WHERE party_type = 'courier' AND party_id = ? AND statement_id IS NULL AND julianday(created_at) < julianday(?)", courierId, cut);
    if (!orders.length && !adjustments.length) throw bad('لا توجد أرباح جديدة لإصدار كشف');
    const orderJournals = orders.length ? q.all(`SELECT id FROM ledger_journals WHERE ref_type = 'order' AND type IN ${ORDER_JOURNALS} AND ref_id IN (${orders.map(() => '?').join(',')})`, ...orders.map((o) => o.id)).map((j) => j.id) : [];
    const periodNet = -sumLines([...orderJournals, ...adjustments.map((a) => a.journal_id)], "('COURIER_PAYABLE')", 'courier', courierId);
    const previous = openBalance('courier', courierId);
    const start = orders[0]?.delivered_at || adjustments[0]?.created_at;
    const r = q.run(`INSERT INTO statements(party_type, party_id, period_start, period_end, orders_count, orders_value, delivery_fees, tips, adjustments_total, previous_balance, period_net, closing_balance, details, created_by, cycle)
      VALUES ('courier',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    courierId, start, periodEnd || new Date().toISOString(), orders.length, orders.reduce((a, o) => a + o.subtotal, 0), orders.reduce((a, o) => a + o.courier_fee, 0), orders.reduce((a, o) => a + o.tip, 0),
    adjustments.reduce((a, x) => a + x.amount, 0), previous, periodNet, periodNet, JSON.stringify({ orderIds: orders.map((o) => o.id), adjustmentIds: adjustments.map((a) => a.id) }), by, cycle);
    const id = Number(r.lastInsertRowid);
    if (orders.length) q.run(`UPDATE orders SET courier_statement_id = ? WHERE id IN (${orders.map(() => '?').join(',')})`, id, ...orders.map((o) => o.id));
    if (adjustments.length) q.run(`UPDATE adjustments SET statement_id = ? WHERE id IN (${adjustments.map(() => '?').join(',')})`, id, ...adjustments.map((a) => a.id));
    if (!quiet) notify(courierId, 'كشف أرباح جديد', `${orders.length} توصيلة — بانتظار اعتماد الإدارة`, '#/wallet');
    return getStatement(id);
  });
}

export function getStatement(id) {
  const s = q.get('SELECT * FROM statements WHERE id = ?', id);
  if (!s) throw notFound('الكشف غير موجود');
  s.details = JSON.parse(s.details);
  s.remaining = remaining(s);
  s.status_ar = STATEMENT_STATUS_AR[s.status];
  // store: + store owes Tawseela; courier: + Tawseela owes the courier (a negative courier balance means the courier owes).
  s.direction = s.party_type === 'store' ? (s.closing_balance > 0 ? 'to_platform' : 'from_platform') : (s.closing_balance >= 0 ? 'from_platform' : 'to_platform');
  s.payments = q.all('SELECT p.*, a.name AS recorded_by_name, b.name AS verified_by_name FROM statement_payments p JOIN users a ON a.id = p.recorded_by LEFT JOIN users b ON b.id = p.verified_by WHERE p.statement_id = ? ORDER BY p.id', id);
  s.pending_payments = s.payments.filter((p) => p.status === 'pending_verification').reduce((a, p) => a + p.amount, 0);
  return s;
}

export function statementLines(s) {
  const ids = s.details.orderIds || [];
  const orders = ids.length ? q.all(`SELECT id, code, status, subtotal, delivery_fee, courier_fee, service_fee, tip, discount, commission_amount, ad_fee, courier_share, platform_delivery_share, payment_method, delivered_at
    FROM orders WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY delivered_at`, ...ids) : [];
  const adj = (s.details.adjustmentIds || []).length ? q.all(`SELECT * FROM adjustments WHERE id IN (${s.details.adjustmentIds.map(() => '?').join(',')})`, ...s.details.adjustmentIds) : [];
  return { orders, adjustments: adj };
}

function setStatus(id, from, to, extra = {}) {
  const cols = Object.keys(extra);
  const r = q.run(`UPDATE statements SET status = ?${cols.map((c) => `, ${c} = ?`).join('')} WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`, to, ...cols.map((c) => extra[c]), id, ...from);
  if (!r.changes) throw conflict('لا يمكن تنفيذ الإجراء في حالة الكشف الحالية');
  return getStatement(id);
}
// Maryam (finance) keeps the store informed in its support conversation; loaded lazily (no import cycle).
function maryamSays(userId, body, escalate = null) {
  import('./appchat.js').then((m) => m.teamNote(userId, 'maryam', body, { dept: 'finance', escalate })).catch((e) => console.warn('[statements] maryam note', e.message));
}
const ownerOf = (s) => (s.party_type === 'store' ? q.get('SELECT owner_id FROM stores WHERE id = ?', s.party_id).owner_id : s.party_id);

/** Admin sends a reviewed store statement to the store for confirmation. */
export function sendStatement(id, by) {
  const s = getStatement(id);
  if (s.party_type !== 'store') throw bad('هذا الإجراء لكشوف المتاجر فقط');
  const r = setStatus(id, ['pending_review', 'disputed'], 'awaiting_confirmation', { sent_at: new Date().toISOString(), dispute_reason: null });
  notify(ownerOf(s), s.cycle === 'daily' ? '📒 كشف تسوية اليوم جاهز' : 'كشف التسوية الأسبوعي جاهز', s.cycle === 'daily' ? `المطلوب تحويله لزول فود: ${Math.max(0, s.closing_balance).toLocaleString('en-US')} ج.س — حوّل وأدخل رقم العملية من «التسويات»` : 'راجع الكشف وأكّده أو اعترض عليه', '#/statements');
  if (s.status === 'disputed') maryamSays(ownerOf(s), `راجعنا اعتراضكم على كشف التسوية #${id} وأعدنا إرسال الكشف بعد المراجعة ✅ افتحوا «التسويات» وراجعوه، ثم أكّدوه أو وضّحوا لو في ملاحظة تانية.`);
  void by;
  return r;
}

export function partyConfirm(id, user) {
  const s = getStatement(id);
  if (s.party_type !== 'store' || ownerOf(s) !== user.id) throw forbidden();
  const r = setStatus(id, ['awaiting_confirmation'], 'awaiting_confirmation', { party_confirmed_at: new Date().toISOString() });
  for (const f of financeStaff()) notify(f.id, 'أكّد المتجر كشف التسوية', `الكشف #${id}`, '#/statements');
  return r;
}

export function partyDispute(id, user, reason) {
  const s = getStatement(id);
  if (s.party_type !== 'store' || ownerOf(s) !== user.id) throw forbidden();
  if (s.dispute_count >= 1) throw conflict('اعترضتم على الكشف ده قبل كده وراجعته الإدارة — لو عندكم ملاحظة تانية كلّموا الدعم من «المحادثة»');
  // A daily statement can still be disputed after the system approved it, as long as nothing was paid against it.
  const from = s.cycle === 'daily' && !s.verified_paid && !s.pending_payments ? ['awaiting_confirmation', 'approved'] : ['awaiting_confirmation'];
  const r = setStatus(id, from, 'disputed', { dispute_reason: reason, dispute_count: s.dispute_count + 1 });
  for (const f of financeStaff()) notify(f.id, '⚠️ اعتراض على كشف تسوية', `الكشف #${id}: ${reason}`, '#/statements');
  maryamSays(user.id, `استلمت اعتراضكم على كشف التسوية #${id} (${s.period_start} ← ${s.period_end}) 📒\nسبب الاعتراض: «${reason}»\nبراجع كل بند في الكشف مع سجل الطلبات والقيود، ورفعت الاعتراض لإدارة المالية للبت فيه. حأبلغكم هنا بالنتيجة، والكشف موقوف لحين المراجعة.`,
    `اعتراض على كشف التسوية #${id} من ${q.get('SELECT name FROM stores WHERE id = ?', s.party_id)?.name || 'متجر'}: ${reason}`);
  return r;
}

/** Admin approval locks the statement. A store statement needs the store's confirmation unless an override reason is given. */
export function approveStatement(id, by, { overrideReason = null } = {}) {
  const s = getStatement(id);
  if (s.party_type === 'store' && !s.party_confirmed_at && !overrideReason) throw bad('المتجر لم يؤكد الكشف بعد — أدخل سبب الاعتماد بدون تأكيد');
  const from = s.party_type === 'store' ? ['awaiting_confirmation', 'pending_review'] : ['pending_review'];
  const to = s.closing_balance === 0 ? 'settled' : 'approved';
  const r = setStatus(id, from, to, { approved_at: new Date().toISOString(), approved_by: by.id, ...(overrideReason ? { dispute_reason: `اعتماد بدون تأكيد المتجر: ${overrideReason}` } : {}) });
  notify(ownerOf(s), 'تم اعتماد كشف التسوية', `الرصيد: ${Math.abs(s.closing_balance)} ج.س`, s.party_type === 'store' ? '#/statements' : '#/wallet');
  if (s.status === 'disputed' || overrideReason) maryamSays(ownerOf(s), `بخصوص كشف التسوية #${id}: اعتمدته الإدارة بعد المراجعة${overrideReason ? ` — السبب: «${overrideReason}»` : ''}. الرصيد النهائي ${Math.abs(s.closing_balance)} ج.س. لو عندكم أي استفسار اكتبوه هنا وأنا أوضح كل بند.`);
  return r;
}

/** Cancel an unapproved statement: its orders/adjustments are released to be included in a regenerated statement. The record is kept. */
export function cancelStatement(id, by, reason) {
  return tx(() => {
    const s = getStatement(id);
    if (['approved', 'partially_settled', 'settled'].includes(s.status)) throw conflict('لا يمكن إلغاء كشف معتمد — استخدم تسوية (adjustment) في الكشف التالي');
    if (s.payments.some((p) => p.status !== 'rejected')) throw conflict('يوجد دفعات مسجلة على هذا الكشف');
    const r = setStatus(id, ['pending_review', 'awaiting_confirmation', 'disputed'], 'cancelled', { cancelled_at: new Date().toISOString(), cancelled_by: by.id, cancel_reason: reason });
    if (s.party_type === 'store') q.run('UPDATE orders SET statement_id = NULL WHERE statement_id = ?', id);
    else q.run('UPDATE orders SET courier_statement_id = NULL WHERE courier_statement_id = ?', id);
    q.run('UPDATE adjustments SET statement_id = NULL WHERE statement_id = ?', id);
    if (s.status === 'disputed') maryamSays(ownerOf(s), `بخصوص اعتراضكم على كشف التسوية #${id}: ألغت الإدارة الكشف (${reason})، وحيصدر كشف جديد مصحح يشمل نفس الطلبات. حأبلغكم أول ما يجهز ✅`);
    return r;
  });
}

/** Record an actual payment (not yet verified, not yet in the ledger). */
export function recordPayment(id, by, { amount, method, reference, note }) {
  return tx(() => {
    const s = getStatement(id);
    if (!['approved', 'partially_settled'].includes(s.status)) throw conflict('يجب اعتماد الكشف قبل تسجيل الدفعات');
    const open = Math.abs(s.remaining) - s.pending_payments;
    if (amount > open) throw bad(`المبلغ يتجاوز المتبقي غير المسجّل (${open})`);
    // ZOL FOOD's money moves only through its one bank account: every payment is a bank transfer with its number.
    if (method !== 'bank_transfer') throw bad('كل مدفوعات زول فود تتم بتحويل عبر حساب زول فود البنكي فقط');
    if (!reference || String(reference).trim().length < 4) throw bad('رقم عملية التحويل مطلوب كما يظهر في تطبيق البنك');
    if (reference) assertFreshRef(reference, { by }); // one bank transfer settles one thing, anywhere in the platform (staff are never struck)
    try {
      const r = q.run('INSERT INTO statement_payments(statement_id, direction, amount, method, reference, note, recorded_by) VALUES (?,?,?,?,?,?,?)', id, s.direction, amount, method, reference || '', note || '', by.id);
      return q.get('SELECT * FROM statement_payments WHERE id = ?', Number(r.lastInsertRowid));
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw conflict('هذا المرجع مسجّل مسبقاً على هذا الكشف (منع التكرار)');
      throw e;
    }
  });
}

/** Verify (post to ledger) or reject a recorded payment. */
/** approve=true → verified and booked. Otherwise kind 'not_received' (the money is not in Tawseela's account) or 'rejected' (wrong amount, bad receipt…). */
export function verifyPayment(paymentId, by, approve, { kind = 'not_received', note = '' } = {}) {
  return tx(() => {
    const p = q.get('SELECT * FROM statement_payments WHERE id = ?', paymentId);
    if (!p) throw notFound('الدفعة غير موجودة');
    if (p.status !== 'pending_verification') throw conflict('تمت معالجة هذه الدفعة مسبقاً');
    const s = getStatement(p.statement_id);
    if (!approve) {
      const k = kind === 'rejected' ? 'rejected' : 'not_received';
      q.run("UPDATE statement_payments SET status = 'rejected', verified_by = ?, verified_at = datetime('now'), reject_kind = ?, reject_note = ? WHERE id = ? AND status = 'pending_verification'", by.id, k, note || '', p.id);
      if (p.direction === 'to_platform') {
        const amt = `${p.amount.toLocaleString('en-US')} ج.س`;
        if (k === 'not_received') notify(ownerOf(s), '⚠️ لم يتم استلام المبلغ', `التحويل برقم ${p.reference || '—'} (${amt}) لم يصل لحساب زول فود.${note ? ` ${note}` : ''} تأكدوا من التحويل وأعيدوا إرساله مع الإيصال من «التسويات».`, s.party_type === 'store' ? '#/statements' : '#/wallet');
        else notify(ownerOf(s), '✕ رُفضت الدفعة', `الدفعة برقم ${p.reference || '—'} (${amt}) مرفوضة${note ? `: ${note}` : ''}. صحّحوا البيانات وأعيدوا الإرسال من «التسويات».`, s.party_type === 'store' ? '#/statements' : '#/wallet');
      }
      return getStatement(s.id);
    }
    const journalId = postStatementPayment({ partyType: s.party_type, partyId: s.party_id, direction: p.direction, amount: p.amount, method: p.via_deposit ? 'deposit' : p.method, by: by.id, segment: s.segment, memo: `كشف #${s.id}${p.reference ? ` — ${p.reference}` : ''}` });
    const r = q.run("UPDATE statement_payments SET status = 'verified', verified_by = ?, verified_at = datetime('now'), journal_id = ? WHERE id = ? AND status = 'pending_verification'", by.id, journalId, p.id);
    if (!r.changes) throw conflict('تمت معالجة هذه الدفعة مسبقاً');
    const paid = s.verified_paid + p.amount;
    q.run('UPDATE statements SET verified_paid = ?, status = ? WHERE id = ?', paid, paid >= Math.abs(s.closing_balance) ? 'settled' : 'partially_settled', s.id);
    if (s.party_type === 'store' && p.direction === 'from_platform') notify(ownerOf(s), '💸 حوّلت لكم زول فود مستحقاتكم', `${p.amount.toLocaleString('en-US')} ج.س${p.reference ? ` — رقم العملية ${p.reference}` : ''}. تأكدوا من وصولها لحسابكم`, '#/statements');
    else if (s.party_type === 'store') notify(ownerOf(s), 'تم تأكيد دفعة التسوية', `${p.amount.toLocaleString('en-US')} ج.س${p.reference ? ` — ${p.reference}` : ''}`, '#/statements');
    else if (p.direction === 'from_platform') notify(ownerOf(s), '💸 تم تحويل أرباحك', `${p.amount.toLocaleString('en-US')} ج.س${p.reference ? ` — رقم العملية ${p.reference}` : ''}. تأكد إنها وصلت حسابك واضغط «استلمت» في «أرباحي».`, '#/wallet');
    else notify(ownerOf(s), 'تم استلام المبلغ منك', `${p.amount.toLocaleString('en-US')} ج.س${p.reference ? ` — ${p.reference}` : ''}`, '#/wallet');
    return getStatement(s.id);
  });
}

/** Weekly job: generate last week's store statements once the week has ended (only when the weekly cycle is selected). */
export function weeklyStatementJob() {
  if (getSetting('settlement_cycle', 'daily') !== 'weekly') return [];
  const { start, end } = weekBounds(new Date(), -1);
  const key = `statements_generated_${start}`;
  if (getSetting(key, false)) return [];
  const made = generateWeeklyStoreStatements({ periodStart: start, periodEnd: end });
  q.run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, 'true');
  return made;
}

/** System approval for daily-close statements: the figures come straight from the ledger, so no manual review step. */
export function autoApprove(id) {
  const s = getStatement(id);
  return setStatus(id, ['pending_review', 'awaiting_confirmation'], s.closing_balance === 0 ? 'settled' : 'approved', { approved_at: new Date().toISOString(), approved_by: null });
}

/**
 * The store transfers what it owes and enters the transfer number: in one step it confirms the statement, the statement
 * is approved, and the payment waits for Tawseela to match it against the bank account (nothing is booked until then).
 */
export function storePay(id, user, { amount, reference, receipt = null, invoice = null }) {
  return tx(() => {
    const s = getStatement(id);
    if (s.party_type !== 'store' || ownerOf(s) !== user.id) throw forbidden();
    if (s.direction !== 'to_platform') throw bad('هذا الكشف لا يتطلب تحويلاً منكم');
    if (!['awaiting_confirmation', 'approved', 'partially_settled'].includes(s.status)) throw conflict('لا يمكن الدفع على هذا الكشف في حالته الحالية');
    if (!reference || String(reference).trim().length < 4) throw bad('أدخل رقم عملية التحويل كما يظهر في تطبيق البنك');
    if (s.status === 'awaiting_confirmation') {
      setStatus(id, ['awaiting_confirmation'], s.closing_balance === 0 ? 'settled' : 'approved', { party_confirmed_at: new Date().toISOString(), approved_at: new Date().toISOString(), approved_by: null });
    }
    const open = Math.abs(getStatement(id).remaining) - getStatement(id).pending_payments;
    const amt = amount ? Number(amount) : open;
    if (!Number.isInteger(amt) || amt <= 0) throw bad('المبلغ غير صحيح');
    const p = recordPayment(id, { id: user.id }, { amount: amt, method: 'bank_transfer', reference: String(reference).trim(), note: 'سجّلها المتجر' });
    if (receipt || invoice) { q.run('UPDATE statement_payments SET receipt = ?, invoice = ? WHERE id = ?', receipt, invoice, p.id); p.receipt = receipt; p.invoice = invoice; }
    for (const f of financeStaff()) notify(f.id, `💸 ${q.get('SELECT name FROM stores WHERE id = ?', s.party_id)?.name || 'متجر'} حوّل ${amt.toLocaleString('en-US')} ج.س`, `رقم العملية ${p.reference} — طابقها مع حساب زول فود`, '#/payouts');
    return { statement: getStatement(id), payment: p };
  });
}
