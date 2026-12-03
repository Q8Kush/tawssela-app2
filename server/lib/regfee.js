// Store registration fee and registration coupons.
//
// • The owner sets the fee amount (0 = free) and Tawseela's bank account for it, from the admin settings.
// • A store applying sees the fee in its registration form, can enter a coupon (e.g. one month of free registration;
//   the owner controls each coupon's start/end dates, discount and number of uses), and pays by bank transfer with
//   the transfer number + receipt photo — at registration or later from its pending page.
// • An administrator confirms the receipt against Tawseela's account. A store is approved only when its fee is paid,
//   waived (100% coupon or owner decision) or was not required.
// Stores that registered before the fee existed are "not_required".
import { q, tx, getSetting, setSetting } from '../db.js';
import { config } from '../config.js';
import { bad, conflict, notFound } from './http.js';
import { postRegFeePaid } from './ledger.js';

export const FEE_STATUS_AR = {
  not_required: 'بدون رسوم', waived: 'معفاة', pending_payment: 'بانتظار الدفع', submitted: 'إيصال بانتظار التأكيد', paid: 'مدفوعة', rejected: 'الإيصال مرفوض',
};
export const FEE_CLEARED = ['not_required', 'waived', 'paid'];

const today = () => new Date(Date.now() + config.timezoneOffsetHours * 3600e3).toISOString().slice(0, 10);
export const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');

export function regFeeConfig() {
  const bank = getSetting('store_reg_bank', null);
  return { fee: Number(getSetting('store_reg_fee', 0)) || 0, bank: bank?.accountNo ? bank : null };
}
export function setRegFeeConfig({ fee, bankName, accountNo, accountName }) {
  setSetting('store_reg_fee', fee);
  if (accountNo !== undefined) setSetting('store_reg_bank', accountNo ? { name: bankName, accountNo: String(accountNo).replace(/[\s-]/g, ''), accountName } : null);
  return regFeeConfig();
}

/** Why a coupon cannot be used right now (Arabic), or null when it is valid. */
function couponProblem(c) {
  if (!c) return 'كود التسجيل غير صحيح';
  if (!c.active) return 'كود التسجيل موقوف';
  const d = today();
  if (c.starts_at && d < c.starts_at) return `كود التسجيل يبدأ من ${c.starts_at}`;
  if (c.ends_at && d > c.ends_at) return 'انتهت صلاحية كود التسجيل';
  if (c.max_uses && c.used_count >= c.max_uses) return 'كود التسجيل استُخدم بالكامل';
  return null;
}

/** Price the registration for a code (or none). Throws only for a bad code when one was given. */
export function priceRegistration(code) {
  const { fee } = regFeeConfig();
  const c = code ? q.get('SELECT * FROM reg_coupons WHERE code = ?', normCode(code)) : null;
  if (code) { const p = couponProblem(c); if (p) throw bad(p); }
  const discountPct = c ? c.discount_pct : 0;
  const finalFee = Math.max(0, Math.round(fee * (100 - discountPct) / 100));
  return { baseFee: fee, discountPct, finalFee, coupon: c ? c.code : null, couponEndsAt: c?.ends_at || null };
}

/** Use a coupon once (inside the caller's transaction); re-checks limits so two stores cannot overuse it. */
function consumeCoupon(code) {
  if (!code) return;
  const r = q.run(`UPDATE reg_coupons SET used_count = used_count + 1 WHERE code = ? AND active = 1
    AND (max_uses IS NULL OR used_count < max_uses)`, code);
  if (r.changes !== 1) throw conflict('كود التسجيل لم يعد متاحاً');
}

/** Record the fee decision on a new store (called while registering). */
export function applyRegistrationFee(storeId, { code, ref, receiptFile }) {
  const p = priceRegistration(code);
  consumeCoupon(p.coupon);
  let status;
  if (p.finalFee === 0) status = p.baseFee > 0 ? 'waived' : 'not_required';
  else status = ref && receiptFile ? 'submitted' : 'pending_payment';
  q.run(`UPDATE stores SET reg_fee_status = ?, reg_fee_base = ?, reg_fee_amount = ?, reg_coupon = ?, reg_fee_ref = ?, reg_fee_receipt = ?,
    reg_fee_submitted_at = CASE WHEN ? = 'submitted' THEN datetime('now') ELSE NULL END WHERE id = ?`,
  status, p.baseFee, p.finalFee, p.coupon, status === 'submitted' ? ref : null, status === 'submitted' ? receiptFile : null, status, storeId);
  return { ...p, status };
}

/** A pending store applies a coupon later (from its pending page). */
export function applyCouponLater(store, code) {
  if (!['pending_payment', 'rejected'].includes(store.reg_fee_status)) throw conflict('لا يمكن تغيير رسوم التسجيل الآن');
  return tx(() => {
    const p = priceRegistration(code);
    if (p.finalFee >= (store.reg_fee_amount ?? p.baseFee)) throw bad('الكود لا يقلّل رسوم التسجيل الحالية');
    consumeCoupon(p.coupon);
    const status = p.finalFee === 0 ? 'waived' : 'pending_payment';
    q.run('UPDATE stores SET reg_fee_status = ?, reg_fee_base = ?, reg_fee_amount = ?, reg_coupon = ? WHERE id = ?', status, p.baseFee, p.finalFee, p.coupon, store.id);
    return { ...p, status };
  });
}

/** A pending store sends the transfer number + receipt for its registration fee. */
export function submitFeeReceipt(store, ref, receiptFile) {
  if (!['pending_payment', 'rejected'].includes(store.reg_fee_status)) throw conflict('لا توجد رسوم تسجيل مطلوبة حالياً');
  q.run(`UPDATE stores SET reg_fee_status = 'submitted', reg_fee_ref = ?, reg_fee_receipt = ?, reg_fee_submitted_at = datetime('now'), reg_fee_note = NULL WHERE id = ?`, ref, receiptFile, store.id);
}

/** Administrator decision on the fee: confirm the transfer arrived, reject the receipt, or waive the fee. */
export function decideFee(storeId, action, actorId, note = '') {
  const s = q.get('SELECT * FROM stores WHERE id = ?', storeId);
  if (!s) throw notFound('المنشأة غير موجودة');
  if (action === 'confirm') {
    if (s.reg_fee_status !== 'submitted') throw conflict('لا يوجد إيصال بانتظار التأكيد');
    tx(() => {
      q.run("UPDATE stores SET reg_fee_status = 'paid', reg_fee_verified_at = datetime('now'), reg_fee_verified_by = ?, reg_fee_note = ? WHERE id = ?", actorId, note || null, s.id);
      postRegFeePaid(q.get('SELECT * FROM stores WHERE id = ?', s.id), actorId); // revenue enters the ledger the moment the money is confirmed
    });
  } else if (action === 'reject') {
    if (s.reg_fee_status !== 'submitted') throw conflict('لا يوجد إيصال بانتظار التأكيد');
    if (String(note).trim().length < 3) throw bad('اكتب سبب رفض الإيصال');
    q.run("UPDATE stores SET reg_fee_status = 'rejected', reg_fee_note = ? WHERE id = ?", note.trim(), s.id);
  } else if (action === 'waive') {
    if (FEE_CLEARED.includes(s.reg_fee_status)) throw conflict('الرسوم مسدّدة أو غير مطلوبة أصلاً');
    q.run("UPDATE stores SET reg_fee_status = 'waived', reg_fee_amount = 0, reg_fee_verified_at = datetime('now'), reg_fee_verified_by = ?, reg_fee_note = ? WHERE id = ?", actorId, note || 'إعفاء من الإدارة', s.id);
  } else throw bad('إجراء غير معروف');
  return q.get('SELECT * FROM stores WHERE id = ?', s.id);
}

export const feeShape = (s) => ({
  status: s.reg_fee_status, statusAr: FEE_STATUS_AR[s.reg_fee_status] || s.reg_fee_status, cleared: FEE_CLEARED.includes(s.reg_fee_status),
  base: s.reg_fee_base, amount: s.reg_fee_amount, coupon: s.reg_coupon, ref: s.reg_fee_ref, receipt: s.reg_fee_receipt,
  submittedAt: s.reg_fee_submitted_at, verifiedAt: s.reg_fee_verified_at, note: s.reg_fee_note,
});

// ---- Coupons (owner) ----
export const listCoupons = () => q.all('SELECT * FROM reg_coupons ORDER BY id DESC LIMIT 200').map((c) => ({ ...c, problem: couponProblem(c), today: today() }));
export function createCoupon(input, actorId) {
  const code = normCode(input.code);
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw bad('الكود: حروف إنجليزية وأرقام فقط (3 إلى 30)');
  if (input.endsAt && input.startsAt && input.endsAt < input.startsAt) throw bad('تاريخ النهاية قبل تاريخ البداية');
  if (q.get('SELECT 1 FROM reg_coupons WHERE code = ?', code)) throw conflict('الكود موجود مسبقاً');
  const id = Number(q.run('INSERT INTO reg_coupons(code, discount_pct, starts_at, ends_at, max_uses, note, created_by) VALUES (?,?,?,?,?,?,?)',
    code, input.discountPct ?? 100, input.startsAt || null, input.endsAt || null, input.maxUses || null, input.note || '', actorId).lastInsertRowid);
  return q.get('SELECT * FROM reg_coupons WHERE id = ?', id);
}
export function updateCoupon(id, input) {
  const c = q.get('SELECT * FROM reg_coupons WHERE id = ?', id);
  if (!c) throw notFound('الكود غير موجود');
  const next = {
    active: input.active === undefined ? c.active : (input.active ? 1 : 0),
    discount_pct: input.discountPct ?? c.discount_pct,
    starts_at: input.startsAt === undefined ? c.starts_at : (input.startsAt || null),
    ends_at: input.endsAt === undefined ? c.ends_at : (input.endsAt || null),
    max_uses: input.maxUses === undefined ? c.max_uses : (input.maxUses || null),
    note: input.note ?? c.note,
  };
  if (next.ends_at && next.starts_at && next.ends_at < next.starts_at) throw bad('تاريخ النهاية قبل تاريخ البداية');
  q.run('UPDATE reg_coupons SET active = ?, discount_pct = ?, starts_at = ?, ends_at = ?, max_uses = ?, note = ? WHERE id = ?',
    next.active, next.discount_pct, next.starts_at, next.ends_at, next.max_uses, next.note, id);
  return q.get('SELECT * FROM reg_coupons WHERE id = ?', id);
}
