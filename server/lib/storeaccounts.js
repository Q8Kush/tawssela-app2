// «حسابات المنشآت» — one account file per store (restaurant, pharmacy, supermarket): every statement, payment, invoice,
// receipt, fine, registration fee and paid campaign, in spreadsheet form, plus the receipt pictures.
import { q } from '../db.js';
import { citySql } from './auth.js';
import { getStatement, STATEMENT_STATUS_AR } from './statements.js';
import { storeDiscipline, FINE_STATUS_AR } from './discipline.js';
import { arNorm } from '../db.js';

const VERT_AR = { restaurant: 'مطعم', pharmacy: 'صيدلية', supermarket: 'سوبر ماركت' };
const PAY_STATUS_AR = { pending_verification: 'بانتظار التحقق', verified: 'تم الاستلام', rejected: 'مرفوضة' };
const REJECT_AR = { not_received: 'لم يتم استلام المبلغ', rejected: 'مرفوضة' };
const isPdf = (n) => /\.pdf$/i.test(String(n || ''));

/** The searchable list: every store with its money position at a glance. */
export function listStoreAccounts(user, { search = '', vertical = '' } = {}) {
  const cs = citySql(user, 's.city_id');
  const rows = q.all(`SELECT s.id, s.name, s.vertical, s.logo, s.approval_status, s.red_points, s.red_points_total, s.fine_hold, s.finance_hold, s.banned_at, c.name_ar AS city, u.phone,
      (SELECT COALESCE(SUM(st.closing_balance),0) FROM statements st WHERE st.party_type = 'store' AND st.party_id = s.id AND st.status NOT IN ('cancelled','pending_review')) AS billed,
      (SELECT COALESCE(SUM(p.amount),0) FROM statement_payments p JOIN statements st ON st.id = p.statement_id WHERE st.party_type = 'store' AND st.party_id = s.id AND p.status = 'verified' AND p.direction = 'to_platform') AS paid,
      (SELECT COALESCE(SUM(p.amount),0) FROM statement_payments p JOIN statements st ON st.id = p.statement_id WHERE st.party_type = 'store' AND st.party_id = s.id AND p.status = 'pending_verification') AS pending,
      (SELECT MAX(p.recorded_at) FROM statement_payments p JOIN statements st ON st.id = p.statement_id WHERE st.party_type = 'store' AND st.party_id = s.id) AS last_payment,
      (SELECT COUNT(*) FROM statements st WHERE st.party_type = 'store' AND st.party_id = s.id AND st.status NOT IN ('cancelled','pending_review')) AS statements
    FROM stores s JOIN cities c ON c.id = s.city_id JOIN users u ON u.id = s.owner_id
    WHERE ${cs.sql} ${vertical ? 'AND s.vertical = ?' : ''} ORDER BY s.name`, ...cs.params, ...(vertical ? [vertical] : []));
  const n = arNorm(search.trim());
  return rows.filter((r) => !n || arNorm(r.name).includes(n) || String(r.phone || '').includes(search.trim()) || String(r.id) === search.trim())
    .map((r) => ({ ...r, verticalAr: VERT_AR[r.vertical] || r.vertical, outstanding: Math.max(0, r.billed - r.paid) }));
}

/** Everything about one store's money. */
export function storeAccount(storeId) {
  const s = q.get(`SELECT s.*, c.name_ar AS city, u.name AS owner_name, u.phone AS owner_phone FROM stores s JOIN cities c ON c.id = s.city_id JOIN users u ON u.id = s.owner_id WHERE s.id = ?`, storeId);
  if (!s) return null;
  const statements = q.all("SELECT id FROM statements WHERE party_type = 'store' AND party_id = ? AND status != 'pending_review' ORDER BY id DESC", s.id).map((r) => getStatement(r.id))
    .map((x) => ({ id: x.id, cycle: x.cycle, period_start: x.period_start, period_end: x.period_end, created_at: x.created_at, orders_count: x.orders_count, orders_value: x.orders_value,
      delivery_fees: x.delivery_fees, tips: x.tips, ad_fees: x.ad_fees || 0, commissions: x.commissions, discounts: x.discounts, adjustments: x.adjustments_total,
      closing_balance: x.closing_balance, verified_paid: x.verified_paid, pending: x.pending_payments, remaining: x.remaining, status: x.status, statusAr: STATEMENT_STATUS_AR[x.status] || x.status }));
  const payments = q.all(`SELECT p.*, u.name AS recorded_by_name, v.name AS verified_by_name FROM statement_payments p JOIN statements st ON st.id = p.statement_id
      JOIN users u ON u.id = p.recorded_by LEFT JOIN users v ON v.id = p.verified_by WHERE st.party_type = 'store' AND st.party_id = ? ORDER BY p.id DESC`, s.id)
    .map((p) => ({ ...p, statusAr: p.status === 'rejected' ? (REJECT_AR[p.reject_kind] || 'مرفوضة') : PAY_STATUS_AR[p.status], directionAr: p.direction === 'to_platform' ? 'من المنشأة لزول فود' : 'من زول فود للمنشأة' }));
  const fines = q.all('SELECT * FROM store_fines WHERE store_id = ? ORDER BY id DESC', s.id).map((f) => ({ ...f, statusAr: FINE_STATUS_AR[f.status] }));
  const ads = q.all("SELECT id, kind, price, status, pay_ref, pay_receipt, COALESCE(submitted_at, starts_at) AS created_at, decided_at FROM ad_campaigns WHERE store_id = ? AND price > 0 ORDER BY id DESC", s.id);
  const regFee = s.reg_fee_status && s.reg_fee_status !== 'not_required' ? { status: s.reg_fee_status, amount: s.reg_fee_amount, ref: s.reg_fee_ref, receipt: s.reg_fee_receipt, submittedAt: s.reg_fee_submitted_at, verifiedAt: s.reg_fee_verified_at } : null;

  // The picture box: every receipt and invoice the store sent, newest first.
  const files = [];
  for (const p of payments) {
    if (p.receipt) files.push({ file: p.receipt, pdf: isPdf(p.receipt), kind: 'receipt', label: `إشعار دفع — كشف #${p.statement_id}`, amount: p.amount, reference: p.reference, at: p.recorded_at, status: p.statusAr });
    if (p.invoice) files.push({ file: p.invoice, pdf: isPdf(p.invoice), kind: 'invoice', label: `فاتورة — كشف #${p.statement_id}`, amount: p.amount, reference: p.reference, at: p.recorded_at, status: p.statusAr });
  }
  for (const f of fines) {
    if (f.receipt) files.push({ file: f.receipt, pdf: isPdf(f.receipt), kind: 'receipt', label: `إشعار دفع غرامة #${f.id}`, amount: f.amount, reference: f.reference, at: f.submitted_at, status: f.statusAr });
    if (f.invoice) files.push({ file: f.invoice, pdf: isPdf(f.invoice), kind: 'invoice', label: `فاتورة غرامة #${f.id}`, amount: f.amount, reference: f.reference, at: f.submitted_at, status: f.statusAr });
  }
  if (regFee?.receipt) files.push({ file: regFee.receipt, pdf: isPdf(regFee.receipt), kind: 'receipt', label: 'إيصال رسوم التسجيل', amount: regFee.amount, reference: regFee.ref, at: regFee.submittedAt, status: regFee.status });
  for (const a of ads) if (a.pay_receipt) files.push({ file: a.pay_receipt, pdf: isPdf(a.pay_receipt), kind: 'receipt', label: `إيصال حملة ترويج #${a.id}`, amount: a.price, reference: a.pay_ref, at: a.created_at, status: a.status });
  files.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const billed = statements.filter((x) => x.status !== 'cancelled').reduce((t, x) => t + x.closing_balance, 0);
  const paid = payments.filter((p) => p.status === 'verified' && p.direction === 'to_platform').reduce((t, p) => t + p.amount, 0);
  const paidOut = payments.filter((p) => p.status === 'verified' && p.direction === 'from_platform').reduce((t, p) => t + p.amount, 0);
  return {
    store: { id: s.id, name: s.name, vertical: s.vertical, verticalAr: VERT_AR[s.vertical], logo: s.logo, city: s.city, city_id: s.city_id, approval_status: s.approval_status, owner: s.owner_name, phone: s.owner_phone, created_at: s.created_at, bank_name: s.bank_name, bank_account_no: s.bank_account_no },
    summary: {
      billed, paid, paidOut, outstanding: Math.max(0, billed - paid + paidOut),
      pending: payments.filter((p) => p.status === 'pending_verification').reduce((t, p) => t + p.amount, 0),
      rejected: payments.filter((p) => p.status === 'rejected').length,
      finesPaid: fines.filter((f) => f.status === 'paid').reduce((t, f) => t + (f.amount || 0), 0),
      regFeePaid: regFee?.status === 'paid' ? regFee.amount || 0 : 0,
      adsPaid: ads.filter((a) => a.decided_at && ['scheduled', 'active', 'paused', 'expired', 'cancelled'].includes(a.status)).reduce((t, a) => t + a.price, 0),
      statements: statements.length, receipts: files.length,
    },
    statements, payments, fines, ads, regFee, files, discipline: storeDiscipline(s.id),
  };
}
