// Store and courier approval decisions — one implementation used by the admin portal and by owner-approved AI proposals.
import { q } from '../db.js';
import { bad, notFound, conflict } from './http.js';
import { audit } from './auth.js';
import { notify, publish } from './events.js';
import { REQUIRED_DOCS } from '../routes/auth.js';
import { closeShift } from './dispatch.js';

const storeOr404 = (id) => {
  const s = q.get('SELECT * FROM stores WHERE id = ?', Number(id));
  if (!s) throw notFound('المتجر غير موجود');
  return s;
};

export function approveStore(actor, storeId) {
  const s = storeOr404(storeId);
  if (!['pending', 'rejected'].includes(s.approval_status)) throw conflict('المتجر ليس بانتظار الموافقة');
  const docs = q.all('SELECT doc_type, verify_status FROM store_documents WHERE store_id = ?', s.id);
  const missing = REQUIRED_DOCS[s.vertical].filter((t) => !docs.some((d) => d.doc_type === t && d.verify_status === 'verified'));
  if (missing.length) throw bad('يجب التحقق من جميع المستندات المطلوبة قبل الاعتماد', { missing });
  // Registration fee: approve only when paid, waived or not required.
  if (!['not_required', 'waived', 'paid'].includes(s.reg_fee_status || 'not_required')) {
    throw bad(s.reg_fee_status === 'submitted' ? 'أكّد استلام رسوم التسجيل أولاً (الإيصال بانتظار المراجعة)' : 'المنشأة لم تدفع رسوم التسجيل بعد', { regFeeStatus: s.reg_fee_status });
  }
  q.run("UPDATE stores SET approval_status = 'approved', rejection_reason = NULL WHERE id = ?", s.id);
  audit(actor, 'merchant.approved', 'store', s.id, {});
  notify(s.owner_id, 'تم اعتماد متجرك 🎉', 'متجرك الآن ظاهر للعملاء، ابدأ باستقبال الطلبات', '#/');
  publish('admin', 'badges', {});
  return storeOr404(s.id);
}

const STORE_RULES = {
  rejected: [['pending'], 'merchant.rejected', 'تم رفض طلب انضمام متجرك'],
  suspended: [['approved'], 'merchant.suspended', 'تم إيقاف متجرك مؤقتاً'],
  reactivated: [['suspended'], 'merchant.reactivated', 'تم إعادة تفعيل متجرك'],
};
export function decideStore(actor, storeId, kind, reason) {
  const [from, action, title] = STORE_RULES[kind];
  const to = kind === 'reactivated' ? 'approved' : kind;
  const s = storeOr404(storeId);
  if (!from.includes(s.approval_status)) throw conflict('لا يمكن تنفيذ هذا الإجراء في الحالة الحالية');
  q.run('UPDATE stores SET approval_status = ?, rejection_reason = ?, op_status = CASE WHEN ? = \'approved\' THEN op_status ELSE \'closed\' END WHERE id = ?', to, reason || null, to, s.id);
  audit(actor, action, 'store', s.id, { reason });
  notify(s.owner_id, title, reason || '', '#/');
  publish('admin', 'badges', {});
  return storeOr404(s.id);
}

const COURIER_RULES = {
  approved: [['pending', 'rejected'], 'courier.approved', 'تم تفعيل حسابك كمندوب 🎉', 'approved'],
  rejected: [['pending'], 'courier.rejected', 'يرجى إعادة رفع المستندات', 'rejected'],
  suspended: [['approved'], 'courier.suspended', 'تم إيقاف حسابك مؤقتاً', 'suspended'],
  reactivated: [['suspended'], 'courier.reactivated', 'تم إعادة تفعيل حسابك', 'approved'],
};
export function decideCourier(actor, userId, kind, reason) {
  const [from, action, title, to] = COURIER_RULES[kind];
  const c = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', Number(userId));
  if (!c) throw notFound('المندوب غير موجود');
  if (!from.includes(c.approval_status)) throw conflict('لا يمكن تنفيذ هذا الإجراء في الحالة الحالية');
  if (to !== 'approved' && c.shift_id) closeShift({ id: c.user_id }, { force: true });
  q.run('UPDATE courier_profiles SET approval_status = ?, rejection_reason = ?, online = CASE WHEN ? = \'approved\' THEN online ELSE 0 END WHERE user_id = ?', to, reason || null, to, c.user_id);
  audit(actor, action, 'courier', c.user_id, { reason });
  notify(c.user_id, title, reason || '', '#/');
  publish('admin', 'badges', {});
  return c.user_id;
}
