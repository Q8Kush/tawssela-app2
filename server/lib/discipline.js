// «الالتزام بالسداد» — the owner's payment-discipline policy for stores (Dec 2026).
//
// After the daily close (01:00) a store that owes Tawseela must transfer the same day:
//   • every 20 minutes (setting dues_nag_minutes) it gets a reminder with a sound in the store app, until it enters the
//     transfer number (that stops the clock while Tawseela checks the transfer);
//   • 1 hour late (store_pay_deadline_hours): a warning — pay or the store is paused — and one red point;
//   • a full day late (store_hold_after_hours): new orders stop until it pays, plus one more red point per full day;
//   • 5 red points (red_points_fine_at): the store is stopped until it pays a fine the management sets; once the fine is
//     confirmed the current points go back to 0 (the lifetime count stays);
//   • more than 15 red points in its record (red_points_ban_over): the store is removed from the app for good
//     (hidden from customers, sign-in kept only so it can settle what it owes). Only the owner can reinstate it.
// Records are never deleted: points, fines and statements stay for the books.
import { assertFreshRef } from './payref.js';
import { q, tx, getSetting } from '../db.js';
import { notify } from './events.js';
import { bad, notFound } from './http.js';
import { financeStaff } from './statements.js';
import { postFinePaid } from './ledger.js';

const int = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const fmt = (n) => new Intl.NumberFormat('en-US').format(Math.round(n || 0));

export const disciplineConfig = () => ({
  nagMinutes: int(getSetting('dues_nag_minutes', 20), 20, 5, 240),
  fineAt: int(getSetting('red_points_fine_at', 5), 5, 1, 50),
  banOver: int(getSetting('red_points_ban_over', 15), 15, 1, 500),
});

export const POINT_KIND_AR = (kind) => (kind === 'late' ? 'تأخر السداد أكثر من ساعة بعد الإقفال'
  : /^late_d(\d+)$/.test(kind) ? `استمرار التأخر — اليوم ${kind.slice(6)}` : kind === 'manual' ? 'نقطة من الإدارة' : kind === 'refund_late' ? 'تأخر إرجاع مبلغ عميل بعد المهلة' : kind);
export const FINE_STATUS_AR = { awaiting_amount: 'بانتظار تحديد المبلغ من الإدارة', due: 'مستحقة الدفع', submitted: 'تم الدفع — بانتظار التأكيد', paid: 'مدفوعة', waived: 'أُعفي منها' };

const getStore = (id) => q.get('SELECT * FROM stores WHERE id = ?', id);
const openFine = (storeId) => q.get("SELECT * FROM store_fines WHERE store_id = ? AND status IN ('awaiting_amount','due','submitted') ORDER BY id DESC LIMIT 1", storeId);
const payTo = () => { const b = getSetting('store_reg_bank', null); return b?.accountNo ? b : null; };
const owners = () => q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");

/** Add one red point (once per statement and kind) and apply the 5-point fine and the >15-point removal. */
export function addRedPoint(storeId, { statementId = null, kind = 'late', note = '' } = {}) {
  const c = disciplineConfig();
  return tx(() => {
    const r = q.run('INSERT OR IGNORE INTO store_red_points(store_id, statement_id, kind, note) VALUES (?,?,?,?)', storeId, statementId, kind, note);
    if (!r.changes) return null;
    q.run('UPDATE stores SET red_points = red_points + 1, red_points_total = red_points_total + 1 WHERE id = ?', storeId);
    const s = getStore(storeId);
    notify(s.owner_id, `🔴 نقطة حمراء — ${s.red_points} من ${c.fineAt}`, `${POINT_KIND_AR(kind)}${statementId ? ` (كشف #${statementId})` : ''}. عند ${c.fineAt} نقاط يتوقف المتجر حتى دفع غرامة، وأكثر من ${c.banOver} نقطة في سجلك يعني الإيقاف النهائي.`, '#/statements');
    if (s.red_points_total > c.banOver && !s.banned_at) { banStore(s); return { banned: true }; }
    if (s.red_points >= c.fineAt && !openFine(s.id)) {
      const f = q.run('INSERT INTO store_fines(store_id, points) VALUES (?,?)', s.id, s.red_points);
      q.run('UPDATE stores SET fine_hold = 1 WHERE id = ?', s.id);
      notify(s.owner_id, '⛔ تم إيقاف متجركم حتى دفع غرامة', `وصلتم إلى ${s.red_points} نقاط حمراء بسبب تأخر السداد. ستحدد الإدارة مبلغ الغرامة وتصلكم رسالة، وبعد دفعها يعود المتجر وتُصفَّر النقاط.`, '#/statements');
      for (const f2 of financeStaff()) notify(f2.id, `⛔ ${s.name}: ${s.red_points} نقاط حمراء`, 'أُوقف المتجر تلقائياً — حدّد مبلغ الغرامة من ملف المتجر', '#/merchants');
      return { fineId: Number(f.lastInsertRowid) };
    }
    return { points: s.red_points };
  });
}

function banStore(s) {
  q.run("UPDATE stores SET banned_at = datetime('now'), approval_status = 'suspended', op_status = 'closed', rejection_reason = ? WHERE id = ?",
    `إيقاف نهائي تلقائي: تجاوز ${disciplineConfig().banOver} نقطة حمراء بسبب تأخر السداد`, s.id);
  notify(s.owner_id, '🚫 تم إيقاف المنشأة نهائياً', `تجاوز سجلكم ${disciplineConfig().banOver} نقطة حمراء بسبب تكرار تأخر السداد، فتم إيقاف المنشأة وإزالتها من التطبيق. ما زال بإمكانكم سداد المستحقات من «التسويات».`, '#/statements');
  for (const f of [...owners(), ...financeStaff()]) notify(f.id, `🚫 إيقاف نهائي: ${s.name}`, `تجاوز ${disciplineConfig().banOver} نقطة حمراء — أُزيل من التطبيق تلقائياً`, '#/merchants');
}

/** Management sets (or changes) the fine amount; the store is told where to pay. */
export function setFineAmount(storeId, amount, by, note = '') {
  const f = openFine(storeId);
  if (!f) throw bad('لا توجد غرامة مفتوحة لهذا المتجر');
  if (f.status === 'submitted') throw bad('المتجر أرسل رقم عملية الدفع — راجعه أولاً');
  q.run("UPDATE store_fines SET amount = ?, status = 'due', note = ?, set_by = ?, set_at = datetime('now') WHERE id = ?", amount, note, by.id, f.id);
  const s = getStore(storeId), bank = payTo();
  notify(s.owner_id, `💳 غرامة التأخير: ${fmt(amount)} ج.س`, `حوّل المبلغ${bank ? ` إلى ${bank.name} — ${bank.accountNo} (${bank.accountName})` : ' إلى حساب زول فود'} ثم أدخل رقم العملية من «التسويات». بعد التأكيد يعود المتجر وتُصفَّر النقاط.`, '#/statements');
  return fineView(f.id);
}

/** The store paid the fine and enters the transfer number. */
export function submitFine(storeId, reference, { receipt = null, invoice = null, by = null } = {}) {
  const f = openFine(storeId);
  if (!f || f.status !== 'due') throw bad(f?.status === 'awaiting_amount' ? 'لم تحدد الإدارة مبلغ الغرامة بعد' : 'لا توجد غرامة مستحقة الدفع');
  assertFreshRef(reference, { exceptFine: f.id, by });
  q.run("UPDATE store_fines SET status = 'submitted', reference = ?, receipt = ?, invoice = ?, submitted_at = datetime('now') WHERE id = ?", reference, receipt, invoice, f.id);
  const s = getStore(storeId);
  for (const u of financeStaff()) notify(u.id, `💳 ${s.name} دفع غرامة ${fmt(f.amount)} ج.س`, `رقم العملية ${reference} — طابقه مع كشف الحساب`, '#/payouts');
  return fineView(f.id);
}

function clearPoints(storeId) {
  q.run("UPDATE store_red_points SET cleared_at = datetime('now') WHERE store_id = ? AND cleared_at IS NULL", storeId);
  q.run('UPDATE stores SET red_points = 0, fine_hold = 0 WHERE id = ?', storeId);
}

/** Tawseela confirms (or rejects) the fine transfer. Confirmed → revenue booked, points back to 0, store back. */
export function decideFine(fineId, ok, by, note = '', kind = 'not_received') {
  const f = q.get('SELECT * FROM store_fines WHERE id = ?', fineId);
  if (!f) throw notFound('الغرامة غير موجودة');
  if (f.status !== 'submitted') throw bad('لا يوجد دفع بانتظار التأكيد لهذه الغرامة');
  const s = getStore(f.store_id);
  return tx(() => {
    if (ok) {
      q.run("UPDATE store_fines SET status = 'paid', decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", by.id, note || f.note, f.id);
      const j = postFinePaid({ ...f, status: 'paid' }, s, by.id);
      if (j) q.run('UPDATE store_fines SET journal_id = ? WHERE id = ?', j, f.id);
      clearPoints(s.id);
      notify(s.owner_id, '✅ تم تأكيد دفع الغرامة', 'عاد متجركم للعمل وتم تصفير النقاط الحمراء. نرجو الالتزام بالسداد اليومي.', '#/');
    } else {
      q.run("UPDATE store_fines SET status = 'due', decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", by.id, note, f.id);
      notify(s.owner_id, kind === 'rejected' ? '✕ رُفض دفع الغرامة' : '⚠️ لم يتم استلام مبلغ الغرامة', `${note || (kind === 'rejected' ? 'بيانات الدفع غير صحيحة.' : 'لم نجد التحويل في حساب زول فود.')} صحّح وأعد الإرسال مع الإيصال من «التسويات».`, '#/statements');
    }
    return fineView(f.id);
  });
}

/** Owner only: waive the open fine (points back to 0, no revenue booked). */
export function waiveFine(storeId, by, note = '') {
  const f = openFine(storeId);
  if (!f) throw bad('لا توجد غرامة مفتوحة');
  q.run("UPDATE store_fines SET status = 'waived', decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", by.id, note, f.id);
  clearPoints(storeId);
  notify(getStore(storeId).owner_id, '✅ أُعفيتم من الغرامة', 'عاد متجركم للعمل وتم تصفير النقاط الحمراء.', '#/');
  return fineView(f.id);
}

/** Owner only: bring back a store removed for red points — a fresh record (lifetime count back to 0). */
export function reinstateStore(storeId, by) {
  const s = getStore(storeId);
  if (!s) throw notFound('المتجر غير موجود');
  if (!s.banned_at) throw bad('هذا المتجر غير موقوف نهائياً');
  tx(() => {
    clearPoints(s.id);
    q.run("UPDATE stores SET banned_at = NULL, approval_status = 'approved', rejection_reason = NULL, red_points_total = 0 WHERE id = ?", s.id);
    q.run("UPDATE store_fines SET status = 'waived', decided_by = ?, decided_at = datetime('now'), note = 'إعادة تفعيل من المدير العام' WHERE store_id = ? AND status IN ('awaiting_amount','due','submitted')", by.id, s.id);
  });
  notify(s.owner_id, '✅ تمت إعادة تفعيل المنشأة', 'أعاد المدير العام تفعيل منشأتكم بسجل جديد. نرجو الالتزام بالسداد اليومي.', '#/');
  return storeDiscipline(s.id);
}

const fineView = (id) => { const f = q.get('SELECT * FROM store_fines WHERE id = ?', id); return f && { ...f, statusAr: FINE_STATUS_AR[f.status] }; };

/** Everything the store page and the admin store file show about a store's payment record. */
export function storeDiscipline(storeId) {
  const s = getStore(storeId);
  if (!s) return null;
  const c = disciplineConfig();
  const fine = openFine(storeId) || q.get('SELECT * FROM store_fines WHERE store_id = ? ORDER BY id DESC LIMIT 1', storeId);
  return {
    points: s.red_points, total: s.red_points_total, fineAt: c.fineAt, banOver: c.banOver, nagMinutes: c.nagMinutes,
    warnHours: int(getSetting('store_pay_deadline_hours', 6), 6, 0, 72), holdHours: int(getSetting('store_hold_after_hours', 24), 24, 0, 168),
    fineHold: !!s.fine_hold, banned: !!s.banned_at, bannedAt: s.banned_at,
    fine: fine ? { ...fine, statusAr: FINE_STATUS_AR[fine.status], open: ['awaiting_amount', 'due', 'submitted'].includes(fine.status) } : null,
    history: q.all('SELECT id, statement_id, kind, note, created_at, cleared_at FROM store_red_points WHERE store_id = ? ORDER BY id DESC LIMIT 40', storeId).map((p) => ({ ...p, kindAr: POINT_KIND_AR(p.kind) })),
    fines: q.all('SELECT id, points, amount, status, reference, created_at, decided_at FROM store_fines WHERE store_id = ? ORDER BY id DESC LIMIT 10', storeId).map((f) => ({ ...f, statusAr: FINE_STATUS_AR[f.status] })),
    payTo: payTo(),
  };
}

/** Fines waiting for Tawseela to match the transfer («الصرف اليومي»). */
export const finesToVerify = () => q.all("SELECT f.*, s.name AS store FROM store_fines f JOIN stores s ON s.id = f.store_id WHERE f.status = 'submitted' ORDER BY f.submitted_at");
