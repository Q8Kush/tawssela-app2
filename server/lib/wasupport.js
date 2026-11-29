// WhatsApp customer support desk, handled by Sarah (customer service) in the AI office.
//
// A customer taps the WhatsApp button in the app («للاستفسار أو الشكوى تواصل معنا»), WhatsApp opens our business
// number, and Sarah answers with a short menu. Each choice goes to the right department:
//   1 order status → Sarah answers from the customer's own orders (matched by their WhatsApp number)
//   2 complaint    → a real complaint ticket (registered customers) → Sarah triages → Omar (disputes)
//   3 join         → registration links; recorded for Noura (stores) / Khalid (couriers)
//   4 promotions   → «روّج متجرك» guide; recorded for Lian (marketing)
//   5 password     → the secure WhatsApp reset flow (lib/pwreset.js)
//   6 other        → a support ticket the staff answer back on WhatsApp
// Routing is fixed rules (no AI model decides). Replies stay inside the customer-opened 24h window, so they are free.
import crypto from 'node:crypto';
import { q } from '../db.js';
import { notify, publish } from './events.js';
import { accountsForWhatsApp, handleResetRequest } from './pwreset.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';

const SESSION_MIN = 30;
const ORDER_RE = /\bTW\s?(\d{6})\b/i;
const STATUS_AR = {
  PLACED: 'بانتظار قبول المتجر', ACCEPTED: 'المتجر يجهّز طلبك', PREPARING: 'قيد التجهيز', READY: 'جاهز وبانتظار المندوب', PICKED_UP: 'مع المندوب',
  ON_THE_WAY: 'في الطريق إليك', DELIVERED: 'تم التوصيل', CANCELLED: 'ملغي', REJECTED: 'مرفوض من المتجر', DELIVERY_FAILED: 'تعذّر التوصيل',
};
export const DEPT_AR = { order: 'استفسار عن طلب', complaint: 'شكوى', join: 'الانضمام كشريك', ads: 'الإعلانات والترويج', account: 'الحساب وكلمة المرور', other: 'استفسار عام' };
const DEPT_EMP = { order: ['sarah', 'سارة (خدمة العملاء)'], complaint: ['omar', 'عمر (حل النزاعات)'], join: ['noura', 'نورة (انضمام المنشآت) وخالد (المناديب)'], ads: ['lian', 'ليان (التسويق)'], account: ['sarah', 'سارة (خدمة العملاء)'], other: ['sarah', 'سارة (خدمة العملاء)'] };

const publicUrl = () => process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:8080');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const norm = (t) => String(t || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();

export const MENU = (name) => `أهلاً${name ? ` ${name}` : ''} 👋 معاك سارة من خدمة عملاء توصيلة 🎧
اكتب رقم الخدمة:
1️⃣ استفسار عن طلب
2️⃣ شكوى
3️⃣ الانضمام كمتجر أو مندوب
4️⃣ الإعلانات وترويج المتاجر
5️⃣ نسيت كلمة المرور
6️⃣ استفسار آخر / التحدث مع موظف`;

/** Is the WhatsApp session of this number waiting for something (details of a complaint, a menu choice)? */
export function sessionOf(from) {
  const s = q.get('SELECT * FROM wa_sessions WHERE wa_phone = ?', from);
  if (!s) return null;
  if (Date.now() - Date.parse(`${s.updated_at.replace(' ', 'T')}Z`) > SESSION_MIN * 60e3) return null;
  return s;
}
const setSession = (from, state, dept = null) => q.run(`INSERT INTO wa_sessions(wa_phone, state, dept, updated_at) VALUES (?,?,?, datetime('now'))
  ON CONFLICT(wa_phone) DO UPDATE SET state = excluded.state, dept = excluded.dept, updated_at = excluded.updated_at`, from, state, dept);
const clearSession = (from) => q.run('DELETE FROM wa_sessions WHERE wa_phone = ?', from);

/** The message is clearly not a verification code reply (so the OTP handler must not treat its digits as a code). */
export const isSupportText = (from, text) => !!sessionOf(from)?.state?.startsWith('await') || ORDER_RE.test(String(text || ''));

function pickDept(text) {
  const t = norm(text);
  const n = /^\s*([1-6])\s*$/.exec(t)?.[1];
  if (n) return ['order', 'complaint', 'join', 'ads', 'account', 'other'][Number(n) - 1];
  if (/شكو|شكي|مشكل|زعلان|تأخر|اتأخر|ناقص|غلط|سيئ|رديء|استرداد|ترجيع/.test(t)) return 'complaint';
  if (/طلبي|الطلب|طلب رقم|وين الطلب|حالة الطلب|اوردر|أوردر/.test(t)) return 'order';
  if (/انضم|تسجيل متجر|سجل متجر|مندوب|سائق|شريك/.test(t)) return 'join';
  if (/اعلان|إعلان|ترويج|تميز|باقة|بانر/.test(t)) return 'ads';
  if (/موظف|بشري|اكلم|أكلم|اتصل|تواصل/.test(t)) return 'other';
  return null;
}

/** Sarah's record of each routed conversation in the AI office (completed task, visible to the owner). */
function record(dept, summary, refs) {
  try {
    const id = createTask({ title: `واتساب: ${DEPT_AR[dept]}`, description: summary, assignee: 'sarah', requestedBy: 'system', kind: 'whatsapp_support', refs, source: 'whatsapp' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: 'sarah', kind: 'text', body: summary });
    setTaskStatus(id, 'completed', { result: { summary } });
    return id;
  } catch (e) { console.error('[wasupport] office record failed', e.message); return null; }
}

function staffNotify(title, body, link) {
  const staff = q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin' OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission = 'orders.view')))`);
  for (const s of staff) notify(s.id, title, body, link);
  publish('admin', 'badges', {});
}

function openTicket(from, dept, body, user) {
  const today = q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE wa_phone = ? AND julianday(created_at) > julianday('now','-1 day')", from).n;
  if (today >= 10) return null;
  const code = `SUP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const id = Number(q.run('INSERT INTO support_tickets(code, wa_phone, user_id, dept, body, assignee) VALUES (?,?,?,?,?,?)', code, from, user?.id || null, dept, String(body).slice(0, 1500), DEPT_EMP[dept][0]).lastInsertRowid);
  staffNotify(`💬 رسالة واتساب: ${DEPT_AR[dept]}`, `${code} — ${String(body).slice(0, 90)}`, '#/complaints?tab=whatsapp');
  return { id, code };
}

/**
 * Handle one WhatsApp text from `from` (digits with country code). Returns Sarah's reply (or null for no reply).
 * Never throws.
 */
export function handleSupportMessage(from, text) {
  try {
    const masked = `…${String(from).slice(-4)}`;
    const accounts = accountsForWhatsApp(from).filter((u) => u.status === 'active');
    const cust = accounts.find((u) => u.role === 'customer');
    const name = firstName((cust || accounts[0])?.name);
    const s = sessionOf(from);
    const body = String(text || '').trim();

    // Waiting for the details of a complaint / question → open the ticket.
    if (s?.state === 'await_details' && body) {
      clearSession(from);
      if (s.dept === 'complaint' && cust) {
        const m = ORDER_RE.exec(body);
        const order = m ? q.get('SELECT * FROM orders WHERE code = ? AND customer_id = ?', `TW${m[1]}`, cust.id) : null;
        if (order && q.get("SELECT code FROM complaints WHERE order_id = ? AND status IN ('open','investigating','waiting_info')", order.id)) {
          return `عندك شكوى مفتوحة على الطلب ${order.code} — فريقنا شغال عليها وحنرد عليك في التطبيق (صفحة الشكاوى).`;
        }
        const code = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        q.run('INSERT INTO complaints(code, order_id, customer_id, store_id, courier_id, category, subject, body) VALUES (?,?,?,?,?,?,?,?)',
          code, order?.id || null, cust.id, order?.store_id || null, order?.courier_id || null, 'other', order ? `شكوى عبر واتساب — الطلب ${order.code}` : 'شكوى عبر واتساب', body.slice(0, 2000));
        publish('admin', 'badges', {});
        record('complaint', `استلمت شكوى من ${masked} عبر واتساب (${code}${order ? ` — الطلب ${order.code}` : ''}). سجّلتها في الشكاوى وحوّلتها لعمر (حل النزاعات) بعد التصنيف.`, { phone: masked, complaint: code });
        return `تم تسجيل شكواك برقم ${code} ✅\nحوّلتها لقسم حل النزاعات، وحيتواصلوا معاك في التطبيق (صفحة الشكاوى) أو هنا.\nشكراً لصبرك 🙏`;
      }
      const t = openTicket(from, s.dept, body, cust || accounts[0]);
      if (!t) return 'استلمنا رسائلك اليوم، وفريقنا حيرد عليك قريباً.';
      record(s.dept, `رسالة واتساب من ${masked} (${DEPT_AR[s.dept]}) سجّلتها برقم ${t.code} وحوّلتها لـ ${DEPT_EMP[s.dept][1]}، والإدارة حترد عليه في واتساب.`, { phone: masked, ticket: t.code });
      return `تم تسجيل طلبك برقم ${t.code} ✅\nحوّلته لـ ${DEPT_EMP[s.dept][1].split(' (')[0]} في القسم المختص، وموظف حيرد عليك هنا في واتساب في أقرب وقت.`;
    }

    const dept = pickDept(body);
    if (!dept) {
      setSession(from, 'menu');
      return MENU(name);
    }
    if (dept === 'account') { clearSession(from); return handleResetRequest(from); }
    if (dept === 'order') {
      clearSession(from);
      if (!cust) return 'الرقم ده ما مسجّل بحساب عميل. افتح التطبيق ← «طلباتي» عشان تتابع طلبك لحظة بلحظة، أو أرسل لينا من رقمك المسجّل.\nلو عندك مشكلة في طلب اكتب 2.';
      const orders = q.all('SELECT o.code, o.status, s.name AS store FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 3', cust.id);
      record('order', `${masked} سأل عن طلباته عبر واتساب، ورديت عليه بحالة آخر ${orders.length} طلب من السجل.`, { phone: masked });
      if (!orders.length) return `أهلاً ${name}، ما عندك طلبات لسه. اطلب من التطبيق وتابع طلبك لحظة بلحظة 🛵`;
      return `أهلاً ${name}، دي حالة آخر طلباتك:\n${orders.map((o) => `• ${o.code} — ${o.store}: ${STATUS_AR[o.status] || o.status}`).join('\n')}\n\nللتفاصيل والتتبع: التطبيق ← «طلباتي».\nلو في مشكلة اكتب 2.`;
    }
    if (dept === 'join') {
      clearSession(from);
      record('join', `${masked} سأل عن الانضمام عبر واتساب — أرسلت روابط تسجيل المتجر والمندوب (متابعة نورة وخالد).`, { phone: masked });
      return `يسعدنا انضمامك لتوصيلة 🤝\n🏪 تسجيل متجر (مطعم، صيدلية، سوبر ماركت): ${publicUrl()}/merchant/#/register\n🛵 التسجيل كمندوب: ${publicUrl()}/courier/#/register\nبعد التسجيل فريقنا بيراجع المستندات خلال 24 ساعة.`;
    }
    if (dept === 'ads') {
      clearSession(from);
      record('ads', `${masked} سأل عن الإعلانات والترويج عبر واتساب — أرسلت دليل «روّج متجرك» (متابعة ليان).`, { phone: masked });
      return `📣 ترويج متجرك في توصيلة:\n• باقات أسبوعية (فضية، ذهبية، بلاتينية)\n• حجز مساحات إعلانية في الصفحة الرئيسية\n• «ادفع على النتيجة»: تدفع بس عن الطلبات اللي جات من الإعلان\nكل ده من بوابة التاجر ← «روّج متجرك»: ${publicUrl()}/merchant/#/promote\nلو عندك سؤال تاني اكتب 6.`;
    }
    // complaint / other → ask for the details in one message
    setSession(from, 'await_details', dept);
    if (dept === 'complaint') {
      return cust ? 'آسفين على الإزعاج 🙏 اكتب تفاصيل الشكوى في رسالة واحدة، ورقم الطلب (يبدأ بـ TW) لو موجود.'
        : 'آسفين على الإزعاج 🙏 اكتب تفاصيل المشكلة في رسالة واحدة (ورقم الطلب لو موجود)، وحنسجلها ونرد عليك هنا.';
    }
    return 'اكتب رسالتك في رسالة واحدة، وحوصلها للقسم المختص وموظف حيرد عليك هنا 👍';
  } catch (e) {
    console.error('[wasupport] failed', e.message);
    return null;
  }
}

// ---------------- Admin ----------------
export const TICKET_STATUS_AR = { open: 'جديدة', handled: 'تم الرد', closed: 'مغلقة' };
export function listTickets(status = 'open') {
  const rows = q.all(`SELECT t.*, u.name AS user_name FROM support_tickets t LEFT JOIN users u ON u.id = t.user_id ${status === 'all' ? '' : 'WHERE t.status = ?'} ORDER BY t.id DESC LIMIT 200`, ...(status === 'all' ? [] : [status]));
  return rows.map((t) => ({ ...t, dept_ar: DEPT_AR[t.dept], status_ar: TICKET_STATUS_AR[t.status], assignee_ar: DEPT_EMP[t.dept]?.[1] }));
}
