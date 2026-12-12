// «الإقفال اليومي» — the daily settlement cycle.
//
// Every day at the close hour (default 01:00 Khartoum) the business day [previous close, close) is closed:
//   • each store gets a daily statement (sent to the store at once): what it owes Tawseela for that day's orders;
//   • each courier gets a daily earnings statement, approved by the system (figures come straight from the ledger)
//     and listed in «الصرف اليومي» with his payout account, ready to transfer.
// Stores transfer and enter the transfer number in their app; Tawseela matches it against the bank account. A store that
// has not paid gets a reminder after the deadline and, if still unpaid, stops receiving new orders until it pays.
// Money is never moved automatically: every transfer is made by a person in the bank app and recorded here.
import { applyDeposit } from './deposits.js';
import { q, tx, getSetting } from '../db.js';
import { config } from '../config.js';
import { notify } from './events.js';
import { bad } from './http.js';
import { disciplineConfig, addRedPoint, finesToVerify } from './discipline.js';
import { generateStoreStatement, generateCourierStatement, sendStatement, autoApprove, getStatement, recordPayment, verifyPayment, financeStaff } from './statements.js';

const DAY = 86400e3;
const OFF = () => config.timezoneOffsetHours * 3600e3;
const int = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
export const dailyConfig = () => ({
  cycle: getSetting('settlement_cycle', 'daily') === 'weekly' ? 'weekly' : 'daily',
  closeHour: int(getSetting('daily_close_hour', 1), 1, 0, 23),
  remindAfterHours: int(getSetting('store_pay_deadline_hours', 6), 6, 0, 72), // the warning + first red point (owner: 6 hours after the close)
  holdAfterHours: int(getSetting('store_hold_after_hours', 24), 24, 0, 168), // 0 = never pause the store
});

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const localDay = (iso) => new Date(Date.parse(iso) + OFF()).toISOString().slice(0, 10);

/** Business day that ended at the most recent close (offset -1 = the one before). */
export function businessDay(now = new Date(), offset = 0, hour = dailyConfig().closeHour) {
  const l = new Date(now.getTime() + OFF());
  let end = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), hour) - OFF();
  if (end > now.getTime()) end -= DAY;
  end += offset * DAY;
  return { start: new Date(end - DAY).toISOString(), end: new Date(end).toISOString(), label: localDay(new Date(end - DAY).toISOString()) };
}

/** Close one business day. Idempotent per day (a settings key marks it done). Returns a summary or null. */
export function runDailyClose({ start, end, label }, by = null) {
  const key = `daily_close_${end}`;
  // The close runs synchronously (one Node thread), so a key still saying "running" can only be left by a crash/restart
  // mid-close: resume it — every step below is idempotent (a store/courier is never billed twice for the same orders).
  const claimed = q.run(`INSERT INTO settings(key, value) VALUES (?, '"running"') ON CONFLICT(key) DO NOTHING`, key);
  if (!claimed.changes && getSetting(key, null) !== 'running') return null; // already closed
  const summary = { day: label, start, end, stores: 0, storesDue: 0, couriers: 0, couriersDue: 0, errors: [] };
  try {
    const stores = q.all(`SELECT DISTINCT s.id FROM stores s WHERE EXISTS (SELECT 1 FROM orders o WHERE o.store_id = s.id AND o.kind <> 'errand' AND o.status = 'DELIVERED' AND o.statement_id IS NULL AND julianday(o.delivered_at) < julianday(?))
      OR EXISTS (SELECT 1 FROM adjustments a WHERE a.party_type = 'store' AND a.party_id = s.id AND a.statement_id IS NULL AND julianday(a.created_at) < julianday(?))`, end, end);
    for (const { id } of stores) {
      try {
        const st = generateStoreStatement(id, { periodStart: start, periodEnd: end, by, quiet: true, cycle: 'daily' });
        if (!st) continue;
        summary.stores++;
        if (st.closing_balance === 0) autoApprove(st.id);
        else if (st.closing_balance < 0) { // ZOL FOOD owes the store (its promotions/points discounts were larger than what the store owes)
          autoApprove(st.id); // the figures come straight from the ledger; the store can still dispute it while unpaid
          const owner = q.get('SELECT owner_id FROM stores WHERE id = ?', id)?.owner_id;
          if (owner) notify(owner, '💚 لكم مبلغ عند زول فود', `كشف يوم ${label}: زول فود عليها لكم ${fmt(-st.closing_balance)} ج.س (خصومات وعروض دفعتها زول فود). حتتحوّل لحسابكم المسجّل ويصلكم رقم العملية`, '#/statements');
          summary.storesOwed = (summary.storesOwed || 0) - st.closing_balance;
        } else { sendStatement(st.id, by); summary.storesDue += st.closing_balance; }
      } catch (e) { if (e.status !== 409) summary.errors.push(`store ${id}: ${e.message}`); }
    }
    const couriers = q.all(`SELECT DISTINCT p.user_id AS id FROM courier_profiles p WHERE EXISTS (SELECT 1 FROM orders o WHERE o.courier_id = p.user_id AND o.status = 'DELIVERED' AND o.courier_statement_id IS NULL AND o.settlement_id IS NULL AND julianday(o.delivered_at) < julianday(?))
      OR EXISTS (SELECT 1 FROM adjustments a WHERE a.party_type = 'courier' AND a.party_id = p.user_id AND a.statement_id IS NULL AND julianday(a.created_at) < julianday(?))`, end, end);
    for (const { id } of couriers) {
      try {
        const st = generateCourierStatement(id, { by, periodEnd: end, cycle: 'daily', quiet: true });
        autoApprove(st.id);
        summary.couriers++;
        if (st.closing_balance > 0) summary.couriersDue += st.closing_balance;
        notify(id, '🌙 إقفال اليوم', st.closing_balance > 0 ? `أرباحك ليوم ${label}: ${fmt(st.closing_balance)} ج.س — تُحوَّل لحسابك بعد الإقفال` : `كشف يوم ${label} جاهز`, '#/wallet');
      } catch (e) { summary.errors.push(`courier ${id}: ${e.message}`); }
    }
    for (const f of financeStaff()) {
      notify(f.id, `🌙 إقفال يوم ${label}`, `${summary.stores} متجر عليهم ${fmt(summary.storesDue)} ج.س · ${summary.couriers} مندوب لهم ${fmt(summary.couriersDue)} ج.س — «الصرف اليومي»`, '#/payouts');
    }
    q.run("UPDATE settings SET value = ? WHERE key = ?", JSON.stringify({ ...summary, at: new Date().toISOString() }), key);
    if (summary.errors.length) console.error('[daily-close]', summary.errors.join(' | '));
    return summary;
  } catch (e) {
    q.run('DELETE FROM settings WHERE key = ?', key); // let the next tick retry
    throw e;
  }
}

/** Scheduler tick: close the last business day once, then chase overdue store dues. */
export function dailyCloseJob(now = new Date()) {
  const c = dailyConfig();
  let closed = null;
  if (c.cycle === 'daily') closed = runDailyClose(businessDay(now, 0, c.closeHour));
  storeDuesJob(now);
  return closed;
}

/** Open store dues (daily statements, store owes, not fully covered by recorded payments). */
export function overdueStores(now = new Date()) {
  const rows = q.all(`SELECT * FROM statements WHERE party_type = 'store' AND cycle = 'daily' AND status IN ('awaiting_confirmation','approved','partially_settled') AND closing_balance > 0 ORDER BY created_at`);
  return rows.map((r) => getStatement(r.id)).filter((s) => s.remaining - s.pending_payments > 0)
    .map((s) => ({ ...s, hoursLate: Math.max(0, (now.getTime() - Date.parse(s.created_at.replace(' ', 'T') + 'Z')) / 3600e3) }));
}

/**
 * Overdue daily dues (owner's policy, see lib/discipline.js): a reminder with sound every 20 minutes until the store
 * enters its transfer number; 1 hour late → warning + red point; a full day late → new orders pause (+1 red point per
 * full day). The pause lifts as soon as nothing is overdue.
 */
export function storeDuesJob(now = new Date()) {
  const c = dailyConfig();
  const nagMs = disciplineConfig().nagMinutes * 60e3;
  const due = overdueStores(now);
  const holdIds = new Set();
  const ts = (x) => Date.parse(String(x).replace(' ', 'T') + 'Z');
  for (const s of due) {
    const store = q.get('SELECT id, name, owner_id, finance_hold FROM stores WHERE id = ?', s.party_id);
    if (!store) continue;
    const h = s.hoursLate;
    let held = c.holdAfterHours && h >= c.holdAfterHours;
    // Before pausing the store, its security deposit settles what it can (the store is told and tops it up).
    if (held) {
      const took = applyDeposit(store.id, s.id);
      if (took && took.take >= s.remaining - s.pending_payments) continue;
      if (took) Object.assign(s, getStatement(s.id));
    }
    const owed = fmt(s.remaining - s.pending_payments);
    if (c.remindAfterHours !== null && h >= c.remindAfterHours && !s.warned_at) {
      q.run("UPDATE statements SET warned_at = datetime('now'), reminded_at = COALESCE(reminded_at, datetime('now')), nagged_at = datetime('now') WHERE id = ?", s.id);
      notify(store.owner_id, '⚠️ تحذير: ادفع الآن وإلا يُوقف متجرك مؤقتاً', `تأخرتم ${c.remindAfterHours} ساعة عن سداد ${owed} ج.س (كشف #${s.id}) وسُجّلت نقطة حمراء.${c.holdAfterHours ? ` يتوقف استقبال الطلبات بعد ${c.holdAfterHours} ساعة من الإقفال.` : ''} حوّل وأدخل رقم العملية من «التسويات».`, '#/statements');
      addRedPoint(store.id, { statementId: s.id, kind: 'late' });
    } else if (now.getTime() - ts(s.nagged_at || s.created_at) >= nagMs) {
      q.run("UPDATE statements SET nagged_at = datetime('now') WHERE id = ?", s.id);
      const warned = h >= c.remindAfterHours;
      notify(store.owner_id, held ? '⛔ متجرك موقوف مؤقتاً — ادفع لإعادة التشغيل' : warned ? '⚠️ تحذير: ادفع الآن وإلا يُوقف متجرك مؤقتاً' : '🔔 تذكير: ادفع مستحقات اليوم',
        `المطلوب ${owed} ج.س (كشف #${s.id}). حوّل لحساب زول فود وأدخل رقم العملية من «التسويات»${!held && c.holdAfterHours ? ` — يتوقف المتجر بعد ${Math.max(0, Math.ceil(c.holdAfterHours - h))} ساعة` : ''}.`, '#/statements');
    }
    if (held) {
      holdIds.add(store.id);
      for (let d = 1; d <= Math.floor(h / 24); d++) addRedPoint(store.id, { statementId: s.id, kind: `late_d${d}` });
    }
  }
  for (const id of holdIds) {
    const st = q.get('SELECT id, name, owner_id, finance_hold FROM stores WHERE id = ?', id);
    if (st.finance_hold) continue;
    q.run("UPDATE stores SET finance_hold = 1, finance_hold_at = datetime('now') WHERE id = ?", id);
    notify(st.owner_id, '⛔ توقف استقبال الطلبات مؤقتاً', 'بسبب تأخر تحويل تسوية يومية. حوّل المبلغ وأدخل رقم العملية من «التسويات» ويعود المتجر فوراً.', '#/statements');
    for (const f of financeStaff()) notify(f.id, `⛔ أُوقف ${st.name} مؤقتاً`, 'تأخر تحويل التسوية اليومية', '#/payouts');
  }
  for (const st of q.all('SELECT id, name, owner_id FROM stores WHERE finance_hold = 1')) {
    if (holdIds.has(st.id)) continue;
    q.run('UPDATE stores SET finance_hold = 0, finance_hold_at = NULL WHERE id = ?', st.id);
    notify(st.owner_id, '✅ عاد متجركم لاستقبال الطلبات', 'شكراً لتحويل التسوية', '#/');
  }
  return { overdue: due.length, held: holdIds.size };
}

/** «الصرف اليومي» board: store transfers to match, overdue stores, couriers to pay. */
export function payoutBoard(now = new Date()) {
  const c = dailyConfig();
  const last = businessDay(now, 0, c.closeHour);
  const lastRun = getSetting(`daily_close_${last.end}`, null);
  const pendingStore = q.all(`SELECT p.*, s.party_id, st.name AS store, ou.phone AS store_phone FROM statement_payments p JOIN statements s ON s.id = p.statement_id JOIN stores st ON st.id = s.party_id JOIN users ou ON ou.id = st.owner_id
    WHERE p.status = 'pending_verification' AND s.party_type = 'store' ORDER BY p.recorded_at`);
  const overdue = overdueStores(now).map((s) => { const st = q.get('SELECT s.name, u.phone, s.finance_hold, s.fine_hold, s.red_points, s.red_points_total FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?', s.party_id); return { id: s.id, storeId: s.party_id, store: st?.name, phone: st?.phone, held: !!(st?.finance_hold || st?.fine_hold), points: st?.red_points || 0, pointsTotal: st?.red_points_total || 0, amount: s.remaining - s.pending_payments, day: s.cycle === 'daily' ? localDay(new Date(Date.parse(s.period_end) - DAY).toISOString()) : localDay(s.period_start), hoursLate: Math.floor(s.hoursLate), late: s.hoursLate >= c.remindAfterHours, pointAt: new Date(Date.parse(s.created_at.replace(' ', 'T') + 'Z') + c.remindAfterHours * 3600e3).toISOString(), holdAt: c.holdAfterHours ? new Date(Date.parse(s.created_at.replace(' ', 'T') + 'Z') + c.holdAfterHours * 3600e3).toISOString() : null }; });
  const couriers = q.all(`SELECT s.id FROM statements s WHERE s.party_type = 'courier' AND s.status IN ('approved','partially_settled') ORDER BY s.requested_at IS NULL, s.requested_at, s.id`).map((r) => getStatement(r.id))
    .filter((s) => s.remaining - s.pending_payments !== 0)
    .map((s) => { const u = q.get('SELECT u.name, u.phone, p.payout_method, p.payout_account, p.payout_name FROM users u JOIN courier_profiles p ON p.user_id = u.id WHERE u.id = ?', s.party_id);
      return { requestedAt: s.requested_at || null, ackIssue: s.party_ack_issue || null, id: s.id, courierId: s.party_id, name: u?.name, phone: u?.phone, payoutMethod: u?.payout_method || '', payoutAccount: u?.payout_account || '', payoutName: u?.payout_name || '', amount: s.remaining - s.pending_payments, direction: s.direction, orders: s.orders_count, day: localDay(new Date(Date.parse(s.period_end) - DAY).toISOString()) }; });
  // Stores ZOL FOOD owes (promotions / points it funded exceeded what the store owed that day): transfer to the store's account.
  const storesToPay = q.all(`SELECT s.id FROM statements s WHERE s.party_type = 'store' AND s.closing_balance < 0 AND s.status IN ('approved','partially_settled') ORDER BY s.id`).map((r) => getStatement(r.id))
    .filter((s) => Math.abs(s.remaining) - s.pending_payments > 0)
    .map((s) => { const st = q.get('SELECT s.name, s.bank_name, s.bank_account_no, s.bank_account_name, u.phone FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?', s.party_id);
      return { id: s.id, storeId: s.party_id, store: st?.name, phone: st?.phone, bankName: st?.bank_name || '', bankAccount: st?.bank_account_no || '', bankAccountName: st?.bank_account_name || '', amount: Math.abs(s.remaining) - s.pending_payments, orders: s.orders_count, day: localDay(new Date(Date.parse(s.period_end) - DAY).toISOString()) }; });
  const todayFrom = businessDay(now, 0, c.closeHour).end;
  const collected = q.get(`SELECT COALESCE(SUM(p.amount),0) AS s FROM statement_payments p JOIN statements s ON s.id = p.statement_id WHERE s.party_type = 'store' AND p.status = 'verified' AND p.direction = 'to_platform' AND julianday(p.verified_at) >= julianday(?)`, todayFrom).s;
  const paidOut = q.get(`SELECT COALESCE(SUM(p.amount),0) AS s FROM statement_payments p JOIN statements s ON s.id = p.statement_id WHERE s.party_type = 'courier' AND p.status = 'verified' AND p.direction = 'from_platform' AND julianday(p.verified_at) >= julianday(?)`, todayFrom).s;
  return {
    config: { ...c, ...disciplineConfig() }, fines: finesToVerify(),
    stopped: q.all('SELECT s.id, s.name, s.red_points, s.red_points_total, s.fine_hold, s.banned_at, f.id AS fine_id, f.status AS fine_status, f.amount AS fine_amount FROM stores s LEFT JOIN store_fines f ON f.id = (SELECT MAX(id) FROM store_fines WHERE store_id = s.id) WHERE s.fine_hold = 1 OR s.banned_at IS NOT NULL ORDER BY s.name'),
    lastClose: { ...last, done: !!lastRun, summary: lastRun && typeof lastRun === 'object' ? lastRun : null },
    nextClose: businessDay(new Date(now.getTime() + DAY), 0, c.closeHour).end,
    bank: (() => { const b = getSetting('store_reg_bank', null); return b?.accountNo ? b : null; })(),
    pendingStore, overdue, couriers, storesToPay,
    totals: { toStores: storesToPay.reduce((a, x) => a + x.amount, 0), toMatch: pendingStore.reduce((a, p) => a + p.amount, 0), overdue: overdue.reduce((a, o) => a + o.amount, 0), late: overdue.filter((o) => o.late).reduce((a, o) => a + o.amount, 0), toPay: couriers.filter((x) => x.amount > 0).reduce((a, x) => a + x.amount, 0), collectedSinceClose: collected, paidOutSinceClose: paidOut },
  };
}

/**
 * The courier closed the shift and asks for the day's settlement: everything delivered and not yet on a statement goes
 * on one statement now (approved at once — the figures come from the ledger), and the finance team is told to transfer.
 * Returns null when there is nothing new to settle. The 1 AM close still catches anything a courier did not request.
 */
export function requestCourierSettlement(courier) {
  return tx(() => {
    const p = q.get('SELECT shift_id, payout_method, payout_account, payout_name FROM courier_profiles WHERE user_id = ?', courier.id);
    if (!p) throw bad('حساب المندوب غير موجود');
    if (p.shift_id) throw bad('أقفل ورديتك أولاً، بعدها اطلب التسوية');
    const pending = q.get("SELECT COUNT(*) AS n FROM orders WHERE courier_id = ? AND status = 'DELIVERED' AND courier_statement_id IS NULL AND settlement_id IS NULL", courier.id).n
      + q.get("SELECT COUNT(*) AS n FROM adjustments WHERE party_type = 'courier' AND party_id = ? AND statement_id IS NULL", courier.id).n;
    if (!pending) return null;
    const st0 = generateCourierStatement(courier.id, { by: courier.id, cycle: 'daily', quiet: true });
    autoApprove(st0.id);
    q.run("UPDATE statements SET requested_at = datetime('now') WHERE id = ?", st0.id);
    const s = getStatement(st0.id);
    const amount = Math.abs(s.remaining);
    const acct = p.payout_account ? `${p.payout_method === 'bankak' ? 'بنكك' : p.payout_method === 'fawry' ? 'فوري' : p.payout_method === 'ocash' ? 'أوكاش' : 'حساب'} …${String(p.payout_account).slice(-4)}` : 'بدون حساب استلام ⚠️';
    for (const f of financeStaff()) notify(f.id, `🛵 ${courier.name} طلب تسوية اليوم`, `أقفل ورديته — ${s.direction === 'from_platform' ? `حوّل له ${fmt(amount)} ج.س` : `عليه ${fmt(amount)} ج.س`} (${s.orders_count} توصيلة) · ${acct}`, '#/payouts');
    notify(courier.id, '✅ طلبت تسوية اليوم', s.direction === 'from_platform' ? `أرباحك ${fmt(amount)} ج.س — الإدارة بتحوّلها لحسابك وتجيك رسالة برقم العملية` : `عليك ${fmt(amount)} ج.س للإدارة`, '#/wallet');
    return s;
  });
}

/** Tawseela transferred a courier's earnings: record + verify in one step (the person paying is the one confirming). */
/** ZOL FOOD transferred what it owes a store for a day (its promotions); booked at once and the store is told. */
export function payStore(statementId, by, { reference, method = 'bank_transfer' }) {
  return tx(() => {
    const s = getStatement(statementId);
    if (s.party_type !== 'store' || s.direction !== 'from_platform') throw bad('هذا الكشف ليس مبلغاً مستحقاً لمتجر');
    if (!['approved', 'partially_settled'].includes(s.status)) throw bad('الكشف معترض عليه أو غير معتمد — راجعه أولاً');
    const amount = Math.abs(s.remaining) - s.pending_payments;
    if (amount <= 0) throw bad('لا يوجد مبلغ متبقٍ لهذا المتجر');
    const p = recordPayment(statementId, by, { amount, method, reference, note: 'تحويل من زول فود للمتجر' });
    return verifyPayment(p.id, by, true);
  });
}

export function payCourier(statementId, by, { reference, method = 'bank_transfer' }) {
  return tx(() => {
    const s = getStatement(statementId);
    if (s.party_type !== 'courier') throw bad('هذا الكشف ليس لمندوب');
    const amount = Math.abs(s.remaining) - s.pending_payments;
    const p = recordPayment(statementId, by, { amount, method, reference, note: 'صرف يومي' });
    return verifyPayment(p.id, by, true);
  });
}
