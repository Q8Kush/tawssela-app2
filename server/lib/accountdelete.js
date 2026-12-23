// «حذف حسابي» — customers, stores and couriers can delete their own account.
//
// What happens: personal data is erased or anonymised (name, phone, email, addresses, documents, prescriptions, exact
// locations, push/notification data), the person is signed out everywhere and the phone number becomes free to
// register again. Financial records (orders, ledger, statements, payments) are KEPT, without the personal details,
// because stores, couriers and the accounts depend on them (stated in the privacy policy).
// Not allowed while something is still open: an active order, an open dispute, an unsettled balance or statement.
import { walletBalance } from './wallet.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { q, tx } from '../db.js';
import { config } from '../config.js';
import { hashPassword } from './security.js';
import { revokeSessions } from './auth.js';
import { ACTIVE } from './orders.js';
import { storeBalance, courierPosition } from './ledger.js';

const OPEN_STATEMENTS = ['pending_review', 'awaiting_confirmation', 'disputed', 'approved', 'partially_settled'];
const OPEN_CASES = "status NOT IN ('resolved','closed')";
const inList = (a) => a.map(() => '?').join(',');
const FILE = /^[a-f0-9]{24}\.(jpg|jpeg|png|webp|pdf)$/;
const dropFile = (f) => { if (f && FILE.test(String(f))) for (const dir of [config.privateUploads, config.publicUploads]) fs.rmSync(path.join(dir, String(f)), { force: true }); };

/** What still blocks deleting this account (empty list = can delete). Each item is a sentence for the person. */
export function deletionBlockers(user) {
  const out = [];
  if (user.role === 'customer') {
    const n = q.get(`SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status IN (${inList(ACTIVE)})`, user.id, ...ACTIVE).n;
    if (n) out.push(`عندك ${n} طلب لم يكتمل بعد — انتظر التوصيل أو ألغِ الطلب أولاً.`);
    if (q.get(`SELECT 1 FROM dispute_cases d JOIN orders o ON o.id = d.order_id WHERE o.customer_id = ? AND d.${OPEN_CASES} LIMIT 1`, user.id)) out.push('عندك شكوى أو قضية مفتوحة — انتظر إقفالها أولاً.');
    const w = walletBalance(user.id);
    if (w > 0) out.push(`في محفظتك ${w.toLocaleString('en-US')} ج.س — اصرفها في طلبات، أو تواصل مع الدعم قبل حذف الحساب.`);
    if (q.get("SELECT 1 FROM wallet_topups WHERE user_id = ? AND status = 'pending' LIMIT 1", user.id)) out.push('عندك شحن محفظة قيد المراجعة — انتظر تأكيده أولاً.');
  } else if (user.role === 'merchant') {
    for (const s of q.all('SELECT * FROM stores WHERE owner_id = ?', user.id)) {
      const n = q.get(`SELECT COUNT(*) AS n FROM orders WHERE store_id = ? AND status IN (${inList(ACTIVE)})`, s.id, ...ACTIVE).n;
      if (n) out.push(`لمتجر «${s.name}» ${n} طلب لم يكتمل بعد.`);
      if (q.get(`SELECT 1 FROM statements WHERE party_type = 'store' AND party_id = ? AND status IN (${inList(OPEN_STATEMENTS)}) LIMIT 1`, s.id, ...OPEN_STATEMENTS)) out.push(`لمتجر «${s.name}» كشف تسوية لم يُسدَّد بعد.`);
      const bal = storeBalance(s.id);
      if (bal !== 0) out.push(`رصيد متجر «${s.name}» ليس صفراً (${Math.abs(bal)} ج.س) — تتم التسوية أولاً.`);
      if (q.get(`SELECT 1 FROM dispute_cases WHERE store_id = ? AND ${OPEN_CASES} LIMIT 1`, s.id)) out.push(`على متجر «${s.name}» قضية مفتوحة.`);
    }
  } else if (user.role === 'courier') {
    const n = q.get(`SELECT COUNT(*) AS n FROM orders WHERE courier_id = ? AND status IN (${inList(ACTIVE)})`, user.id, ...ACTIVE).n;
    if (n) out.push(`عندك ${n} مهمة توصيل لم تكتمل.`);
    if (q.get(`SELECT 1 FROM statements WHERE party_type = 'courier' AND party_id = ? AND status IN (${inList(OPEN_STATEMENTS)}) LIMIT 1`, user.id, ...OPEN_STATEMENTS)) out.push('عندك كشف أرباح لم يُسدَّد بعد.');
    const pos = courierPosition(user.id);
    if (pos.net) out.push(`حسابك المالي ليس صفراً (${Math.abs(pos.net)} ج.س) — تتم التسوية أولاً.`);
    if (q.get(`SELECT 1 FROM dispute_cases d JOIN orders o ON o.id = d.order_id WHERE o.courier_id = ? AND d.${OPEN_CASES} LIMIT 1`, user.id)) out.push('عندك قضية مفتوحة.');
  } else out.push('هذا النوع من الحسابات لا يُحذف من هنا.');
  return out;
}

/** Erase/anonymise the account. Call only after the password was checked and deletionBlockers() is empty. */
export function deleteAccount(user) {
  const files = [];
  tx(() => {
    const tag = `deleted-${user.id}-${crypto.randomBytes(4).toString('hex')}`;
    q.run(`UPDATE users SET name = 'حساب محذوف', phone = ?, email = NULL, avatar = NULL, password_hash = ?, status = 'suspended', deleted_at = datetime('now'),
           token_version = token_version + 1, phone_verified_at = NULL WHERE id = ?`, tag, hashPassword(crypto.randomBytes(24).toString('hex')), user.id);
    q.run('DELETE FROM addresses WHERE user_id = ?', user.id);
    q.run('DELETE FROM push_subscriptions WHERE user_id = ?', user.id);
    q.run('DELETE FROM notifications WHERE user_id = ?', user.id);
    q.run('DELETE FROM phone_otps WHERE phone = ?', user.phone);
    q.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
    q.run("UPDATE chat_threads SET stage = 'closed', closed_at = COALESCE(closed_at, datetime('now')), pending = 0 WHERE user_id = ?", user.id);
    if (user.role === 'customer') {
      for (const o of q.all('SELECT rx_file FROM orders WHERE customer_id = ? AND rx_file IS NOT NULL', user.id)) files.push(o.rx_file);
      // keep the order as a financial record; drop the home address, notes, prescription and exact location (~1 km kept for zone statistics)
      q.run(`UPDATE orders SET address_label = 'محذوف', address_details = '', notes = '', rx_file = NULL, lat = ROUND(lat, 2), lng = ROUND(lng, 2) WHERE customer_id = ?`, user.id);
    }
    if (user.role === 'merchant') {
      for (const s of q.all('SELECT id FROM stores WHERE owner_id = ?', user.id)) {
        for (const d of q.all('SELECT file_name FROM store_documents WHERE store_id = ?', s.id)) files.push(d.file_name);
        q.run('DELETE FROM store_documents WHERE store_id = ?', s.id);
        q.run(`UPDATE stores SET approval_status = 'suspended', op_status = 'closed', bank_name = '', bank_account_no = '', bank_account_name = '', payment_info = '' WHERE id = ?`, s.id);
        q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE store_id = ? AND status IN ('submitted','scheduled','active','paused')", s.id);
      }
    }
    if (user.role === 'courier') {
      const p = q.get('SELECT id_doc, license_doc, photo FROM courier_profiles WHERE user_id = ?', user.id);
      if (p) files.push(p.id_doc, p.license_doc, p.photo);
      q.run(`UPDATE courier_profiles SET id_doc = NULL, license_doc = NULL, photo = NULL, approval_status = 'suspended', online = 0, shift_id = NULL, lat = NULL, lng = NULL, location_at = NULL WHERE user_id = ?`, user.id);
    }
    q.run("INSERT INTO audit_logs (actor_id, actor_name, action, entity, entity_id, details) VALUES (?, 'حساب محذوف', 'user.self_deleted', 'user', ?, ?)", user.id, user.id, JSON.stringify({ role: user.role }));
  });
  revokeSessions(user.id, 'account_deleted');
  for (const f of files) dropFile(f);
  return { ok: true };
}
