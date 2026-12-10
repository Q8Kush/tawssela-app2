// Handover code: the customer (or, for an order sent to someone else, the person receiving it through the tracking
// link) shows a QR code — or reads out its 4 digits — and the courier scans it before the order can be marked
// delivered. The code is derived from the server secret and the order, so it is never stored in the orders table and
// cannot leak through any courier or store screen. Five wrong tries lock it until management steps in.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { q, getSetting } from '../db.js';
import { bad, conflict } from './http.js';

export const handoverRequired = () => getSetting('handover_code_required', true) !== false;
export const handoverCode = (o) => String(parseInt(crypto.createHmac('sha256', config.secret).update(`handover:${o.id}:${o.code}`).digest('hex').slice(0, 8), 16) % 10000).padStart(4, '0');
/** What the customer's / recipient's screen turns into a QR code. */
export const handoverPayload = (o) => `ZOL:${o.code}:${handoverCode(o)}`;
/** Shown from pickup until delivered. */
export const handoverVisible = (o) => ['PICKED_UP', 'ON_THE_WAY'].includes(o.status);

const MAX_TRIES = 5;
/** Check what the courier scanned or typed; throws with the tries left. */
export function checkHandover(o, scanned) {
  if (!handoverRequired()) return true;
  if ((o.handover_fails || 0) >= MAX_TRIES) throw conflict('تم قفل رمز الاستلام بعد محاولات خاطئة — تواصل مع الإدارة لتأكيد التسليم');
  const raw = String(scanned || '').trim();
  if (!raw) throw bad('امسح باركود العميل أو اكتب رمز الاستلام');
  const m = raw.match(/^ZOL:([A-Z0-9]+):(\d{4})$/i);
  const code = m ? m[2] : raw.replace(/\D/g, '');
  if (m && m[1].toUpperCase() !== String(o.code).toUpperCase()) throw bad('الباركود ده لطلب تاني — تأكد إنك عند العميل الصحيح');
  if (code === handoverCode(o)) return true;
  q.run('UPDATE orders SET handover_fails = COALESCE(handover_fails,0) + 1 WHERE id = ?', o.id);
  const left = MAX_TRIES - (o.handover_fails || 0) - 1;
  throw bad(left > 0 ? `رمز الاستلام غير صحيح — باقي ${left} محاولات` : 'تم قفل رمز الاستلام بعد محاولات خاطئة — تواصل مع الإدارة لتأكيد التسليم');
}
