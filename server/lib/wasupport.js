// WhatsApp customer support desk — Sarah (customer service) and the team, in three layers that work together:
//
//  1) Instant answers (rules, < 1 s, never wrong): understand Sudanese/Arabic phrasing and answer from the app's
//     real data — order status, delivery fees per city, covered cities, is a store open now, how to pay / order /
//     cancel, joining, promotions, password reset. Same answer every time; no AI involved.
//  2) Smart answers (fast AI, only when the rules do not recognise the question): one quick model call that may
//     answer ONLY from a facts sheet built from the database (cities, fees, stores open now, this customer's orders,
//     policies). Output is checked (length, no foreign links/phones). If the AI is unsure, slow or unavailable,
//     the customer gets a clear menu and a human — never a guess.
//  3) Hand-off: complaints become real complaint tickets (Sarah triages → Omar), other cases become support
//     tickets for the staff; each department introduces itself in the chat; a ticket unanswered for 15 minutes
//     alerts the owner (worker SLA check).
// Replies stay inside the customer-opened 24-hour window, so they are free. Every message in/out is logged for
// the staff transcript and for conversation context.
import { relevantAnswers, confidentAnswer, STYLE } from '../ai/trainingbank.js';
import { callName } from '../ai/names.js';
import { publicHandbook } from '../ai/knowledge.js';
import crypto from 'node:crypto';
import { DESK_TITLE, firstName as deskFirst, pickDeskFor, cityOfUser, owners } from './desks.js';
import { q } from '../db.js';
import { notify, publish } from './events.js';
import { accountsForWhatsApp, handleResetRequest } from './pwreset.js';
import { storeAvailability, pricingText } from './geo.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';
import { chat, llmEnabled, parseJsonReply } from '../ai/llm.js';
import { sendText } from './whatsapp.js';

const SESSION_MIN = 30;
const ORDER_RE = /\bTW\s?(\d{6})\b/i;
export const STATUS_AR = {
  PLACED: 'بانتظار قبول المتجر', ACCEPTED: 'المتجر قبل طلبك', PREPARING: 'قيد التجهيز', READY: 'جاهز وبانتظار المندوب', PICKED_UP: 'مع المندوب',
  ON_THE_WAY: 'في الطريق إليك 🛵', DELIVERED: 'تم التوصيل ✅', CANCELLED: 'ملغي', REJECTED: 'مرفوض من المتجر', DELIVERY_FAILED: 'تعذّر التوصيل',
};
export { DEPT_EMP };
export const DEPT_AR = { order: 'استفسار عن طلب', complaint: 'شكوى', join: 'الانضمام كشريك', ads: 'الإعلانات والترويج', account: 'الحساب وكلمة المرور', other: 'استفسار عام' };
const DEPT_EMP = { order: ['sarah', 'سارة (خدمة العملاء)'], complaint: ['omar', 'عمر (حل النزاعات)'], join: ['noura', 'نورة (انضمام المنشآت) وخالد (المناديب)'], ads: ['lian', 'ليان (التسويق)'], account: ['sarah', 'سارة (خدمة العملاء)'], other: ['sarah', 'سارة (خدمة العملاء)'] };
const SIGN = { sarah: '— سارة، خدمة العملاء 🎧', omar: '— عمر، قسم حل النزاعات ⚖️', noura: '— نورة، انضمام الشركاء 🏪', lian: '— ليان، التسويق 📣', maryam: '— مريم، المالية 💰' };

const publicUrl = () => process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:8080');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
// how this sender is called: a store by its store name, everyone else by first name
const nameOf = (cust, accounts) => (cust ? firstName(cust.name) : callName(accounts?.[0]));
const money = (n) => `${Number(n || 0).toLocaleString('en-US')} ج.س`;
/** Arabic normaliser for matching: hamza/alef forms, ta marbuta, alef maqsura, diacritics, tatweel, Arabic digits. */
export const norm = (t) => String(t || '')
  .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).toLowerCase().trim();

export const MENU = (name) => `أهلاً${name ? ` ${name}` : ''} 👋 معاك سارة من خدمة عملاء زول فود 🎧
اسألني أي سؤال مباشرة (مثلاً: «وين طلبي؟» أو «كم التوصيل في أم درمان؟»)، أو اكتب رقم الخدمة:
1️⃣ استفسار عن طلب
2️⃣ شكوى
3️⃣ الانضمام كمتجر أو مندوب
4️⃣ الإعلانات وترويج المتاجر
5️⃣ نسيت كلمة المرور
6️⃣ التحدث مع موظف`;

// ---------------- conversation state + log ----------------
export function sessionOf(from) {
  const s = q.get('SELECT * FROM wa_sessions WHERE wa_phone = ?', from);
  if (!s) return null;
  if (Date.now() - Date.parse(`${s.updated_at.replace(' ', 'T')}Z`) > SESSION_MIN * 60e3) return null;
  return s;
}
const setSession = (from, state, dept = null) => q.run(`INSERT INTO wa_sessions(wa_phone, state, dept, updated_at) VALUES (?,?,?, datetime('now'))
  ON CONFLICT(wa_phone) DO UPDATE SET state = excluded.state, dept = excluded.dept, updated_at = excluded.updated_at`, from, state, dept);
const clearSession = (from) => q.run('DELETE FROM wa_sessions WHERE wa_phone = ?', from);
const logMsg = (from, dir, body, by = null) => q.run('INSERT INTO wa_messages(wa_phone, dir, body, by_layer) VALUES (?,?,?,?)', from, dir, String(body || '').slice(0, 2000), by);
const recentLog = (from, n = 6) => q.all('SELECT dir, body FROM wa_messages WHERE wa_phone = ? AND julianday(created_at) > julianday(\'now\',\'-1 day\') ORDER BY id DESC LIMIT ?', from, n).reverse();

/** The message is clearly not a verification code reply (so the OTP handler must not treat its digits as a code). */
export const isSupportText = (from, text) => !!sessionOf(from)?.state?.startsWith('await') || ORDER_RE.test(String(text || ''));

// ---------------- data helpers (real data only) ----------------
const activeCities = () => q.all('SELECT * FROM cities WHERE active = 1 ORDER BY sort, id');
const soonCities = () => q.all('SELECT name_ar FROM cities WHERE active = 0 ORDER BY sort, id LIMIT 8').map((c) => c.name_ar);
// Questions the canned answers get wrong (they catch a keyword but miss the point): the AI employee answers them.
const AI_FIRST = /(بقشيش|اكراميه|إكرامية|تيب|وصفه|روشته|دوا|دواء|مغترب|السعوديه|جده|الامارات|دبي|قطر|الخليج|عمان|مكافا|نقاط|وصل لي|وصّل لي|اوراق|مستند|تامين|تأمين|بالدولار|بالريال|عملتي|احجز|بكره|مجدول|روبوت|برنامج|مخفيه)/;
/** A question about how things work, or about a complaint already made — never a new complaint by itself. */
export const isQuestionNotComplaint = (text) => /(^|\s)(لو|اذا|إذا|افرض) |اعمل شنو|بعمل شنو|اسوي شنو|نعمل شنو|الحل شنو|قدمت شكو|شكوتي|شكواي|الشكوى (حقتي|بتاعتي)|ما في زول رد|ما حد رد|بتعملو شنو|بتعملوا شنو|كيف بتحلو/.test(norm(text));
/** Layer 1: the instant answer that fits this message, or null to let the AI employee answer. */
export function smartIntent(body) {
  const t = norm(body);
  const c = cityIn(body);
  if (c && /(شغال|متوفر|متاح|موجود|بتوصل|توصلو|الخدمه|وصلتو|فتحتو)/.test(t) && !NEG.test(t)) return 'cities';
  // about a complaint already made, or how complaints work — not a new complaint
  if (llmEnabled() && /(قدمت شكو|شكوتي|شكواي|الشكوى حقتي|الشكوى بتاعتي|بتعملو شنو|بتعملوا شنو|كيف بتحلو|كيف بتحلوا)/.test(t)) return null;
  // «لسه ما وصل» is a question about where the order is
  if (llmEnabled() && /لسه ما (وصل|جا|جاني)/.test(t) && !/(بارد|ناقص|غلط|خربان|سيئ)/.test(t)) return null;
  const i = detectIntent(body) || (storeIn(body) ? 'open' : null) || (c && /(توصيل|رسوم|(^|\s)كم(\s|$)|بكم)/.test(t) ? 'fee' : null);
  // «فلوسي بترجع؟» is a question about the refund policy, not a complaint: the AI employee answers or routes it
  if (i === 'complaint' && llmEnabled() && !STRONG_NEG.test(t)) return null;
  if (i && llmEnabled() && !['complaint', 'account', 'menu', 'greet', 'thanks', 'order', 'cancel'].includes(i) && AI_FIRST.test(t)) return null;
  return i;
}

function cityIn(text) {
  const t = norm(text);
  return q.all('SELECT * FROM cities ORDER BY sort, id').find((c) => t.includes(norm(c.name_ar)) || t.includes(String(c.name_en || '').toLowerCase()));
}
export function storeIn(text, cityId = null) {
  const t = norm(text);
  const rows = q.all(`SELECT * FROM stores WHERE approval_status = 'approved' ${cityId ? 'AND city_id = ?' : ''}`, ...(cityId ? [cityId] : []));
  // longest name first, ignore very short names to avoid false matches
  return rows.filter((s) => norm(s.name).length >= 3).sort((a, b) => b.name.length - a.name.length).find((s) => t.includes(norm(s.name)));
}
const feeLine = (c) => `• ${c.name_ar}: من ${money(c.base_fee)} (أول 2 كم)، ثم ${money(c.per_km)} لكل كم إضافي — الحد الأدنى للطلب ${money(c.min_order)}`;
function storeCard(s) {
  const a = storeAvailability(s);
  const city = q.get('SELECT name_ar FROM cities WHERE id = ?', s.city_id)?.name_ar || '';
  return `🏪 ${s.name} — ${city}\n${a.open ? (a.busy ? '🟡 فاتح الآن (ضغط طلبات عالي)' : '🟢 فاتح الآن') : `🔴 ${a.reason}`}\n🕒 ساعات العمل: ${s.open_time} - ${s.close_time}\n⏱️ التجهيز حوالي ${s.prep_minutes || 20} دقيقة\nاطلب من هنا: ${publicUrl()}/customer/#/store/${s.id}`;
}

// ---------------- layer 1: instant intents ----------------
const has = (t, re) => re.test(t);
const NEG = /(شكو|شكي|مشكل|زعلان|زهجان|اتاخر|تاخر|متاخر|ناقص|غلط|خطا|سيئ|ردي|بارد|خربان|ما وصل|ماوصل|لم يصل|استرجاع|استرداد|ترجيع|فلوسي|احتيال|نصب|حرامي|مزعج|وقح|تعامل سي)/;
const STRONG_NEG = /(شكو|شكي|زعلان|زهجان|اتاخر|تاخر|متاخر|ناقص|سيئ|ردي|بارد|خربان|ما وصل|ماوصل|لم يصل|ما استلمت|احتيال|نصب|حرامي|مزعج|وقح|تعامل سي|شتم|اساء)/;
export function detectIntent(raw) {
  const t = norm(raw);
  const n = /^\s*([1-6])\s*[.)-]?\s*$/.exec(t)?.[1];
  if (n) return ['order', 'complaint', 'join', 'ads', 'account', 'human'][Number(n) - 1];
  if (/^(0|منيو|القائمه|قائمه|ابدا|من جديد|رجوع)$/.test(t)) return 'menu';
  if (has(t, /(شكرا|مشكور|تسلم|يديك العافيه|ربنا يخليك|جزاك الله|ممتاز|تمام شكرا)/) && t.length < 40) return 'thanks';
  if (has(t, /(نسيت (كلمه|الباس|كلمة)|كلمه السر|كلمه المرور|الباسورد|باسوورد|password)/)) return 'account';
  if (has(t, NEG)) return 'complaint';
  if (has(t, /(موظف|بشري|زول حقيقي|انسان|اكلم|اتكلم مع|ادارة|الاداره|مسؤول|مدير)/)) return 'human';
  if (has(t, /(الغي|الغاء|كنسل|cancel)/)) return 'cancel';
  if (has(t, /(طلبي|اوردري|اوردر|الطلب حقي|طلب رقم|حاله الطلب|وين الطلب|وين طلبي|طلبي وين|متين يصل|متين بيصل|بيصل متين|tw\s?\d{6})/)) return 'order';
  if (has(t, /(رسوم التوصيل|سعر التوصيل|حق التوصيل|التوصيل بكم|التوصيل كم|كم التوصيل|تكلفه التوصيل|الترحيل|قروش التوصيل|بكم التوصيل)/)) return 'fee';
  if (has(t, /((بتوصلو|توصلو|بتوصلوا|توصلوا|شغالين|متوفرين|موجودين) ?(وين|لوين|في وين|في ياتو)|المدن|مدن|مناطق التوصيل|بتغطو|التغطيه|وين متوفرين|ياتو مدن)/)) return 'cities';
  if (has(t, /(كيف ادفع|طريقه الدفع|طرق الدفع|الدفع كيف|بنكك|تحويل|كاش|نقدا|فوري|ادفع)/)) return 'payment';
  if (has(t, /(كيف اطلب|طريقه الطلب|اطلب كيف|عايز اطلب|داير اطلب|ابغي اطلب|كيف استخدم|التطبيق كيف)/)) return 'howto';
  if (has(t, /(انضم|تنضم|ينضم|سجل متجر|تسجيل متجر|افتح متجر|عندي مطعم|عندي صيدليه|عندي سوبر|اشتغل مندوب|اشتغل معاكم|اشتغل سواق|اشتغل توصيل|مندوب توصيل|وظيفه)/)) return 'join';
  if (has(t, /(اعلان|ترويج|اروج|تميز|مميز|باقه|بانر)/)) return 'ads';
  if (has(t, /(فاتح|مفتوح|شغال|قافل|مقفول|مغلق|ساعات العمل|بيفتح|بيقفل|الدوام)/)) return 'open';
  if (has(t, /^(السلام|سلام|مرحب|هلا|اهلا|صباح|مساء|كيفك|كيف الحال|ازيك|ازيكم|الو|هاي|hi|hello)/)) return 'greet';
  return null;
}

// ---------------- tickets + office records ----------------
function record(dept, summary, refs, assignee = 'sarah') {
  if (refs?.phone === '…exam') return null; // the employees' exam leaves no office records
  try {
    const id = createTask({ title: `واتساب: ${DEPT_AR[dept] || dept}`, description: summary, assignee, requestedBy: 'system', kind: 'whatsapp_support', refs, source: 'whatsapp' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: assignee, kind: 'text', body: summary });
    setTaskStatus(id, 'completed', { result: { summary } });
    return id;
  } catch (e) { console.error('[wasupport] office record failed', e.message); return null; }
}
function openTicket(from, dept, body, user) {
  const today = q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE wa_phone = ? AND julianday(created_at) > julianday('now','-1 day')", from).n;
  if (today >= 10) return null;
  const code = `SUP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const id = Number(q.run('INSERT INTO support_tickets(code, wa_phone, user_id, dept, body, assignee) VALUES (?,?,?,?,?,?)', code, from, user?.id || null, dept, String(body).slice(0, 1500), DEPT_EMP[dept][0]).lastInsertRowid);
  publish('admin', 'badges', {});
  return { id, code, user };
}
/**
 * The case needs a human: to the human employee of the same speciality (desk), or — with none, or when the person asks
 * for the management again — to the general manager. Returns the human's first name and title (null = management).
 */
export function ticketToHuman(ticketId, reason = '', { management = false } = {}) {
  const t = q.get('SELECT * FROM support_tickets WHERE id = ?', ticketId);
  if (!t) return null;
  const emp = t.assignee || DEPT_EMP[t.dept]?.[0] || 'sarah';
  const u = t.user_id ? q.get('SELECT id, role FROM users WHERE id = ?', t.user_id) : null;
  const desk = management ? null : pickDeskFor(emp, cityOfUser(u?.id, u?.role));
  q.run("UPDATE support_tickets SET status = 'open', human_level = ?, desk_staff_id = COALESCE(?, desk_staff_id), sla_alerted_at = NULL, note = COALESCE(?, note) WHERE id = ?",
    desk ? 'desk' : 'management', desk?.id || null, reason ? String(reason).slice(0, 300) : null, t.id);
  const title = `💬 واتساب ${t.code}: ${DEPT_AR[t.dept]}${desk ? ' — محوّلة ليك' : ' — للإدارة'}`;
  for (const s of desk ? [desk] : owners()) notify(s.id, title, String(reason || t.body).slice(0, 120), '#/complaints?tab=whatsapp');
  publish('admin', 'badges', {});
  return desk ? { name: deskFirst(desk.name), title: DESK_TITLE[emp] || 'الموظف المختص' } : null;
}
const toWhom = (h) => (h ? `${h.name} من ${h.title}` : 'الإدارة');
function createComplaint(from, cust, body) {
  const m = ORDER_RE.exec(body);
  const order = m ? q.get('SELECT * FROM orders WHERE code = ? AND customer_id = ?', `TW${m[1]}`, cust.id) : null;
  if (order) {
    const open = q.get("SELECT code FROM complaints WHERE order_id = ? AND status IN ('open','investigating','waiting_info')", order.id);
    if (open) return `عندك شكوى مفتوحة على الطلب ${order.code} (${open.code}) — فريقنا شغال عليها وحنرد عليك في التطبيق (صفحة الشكاوى) أو هنا.\n${SIGN.omar}`;
  }
  const code = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const cid = Number(q.run('INSERT INTO complaints(code, order_id, customer_id, store_id, courier_id, category, subject, body, wa_phone) VALUES (?,?,?,?,?,?,?,?,?)',
    code, order?.id || null, cust.id, order?.store_id || null, order?.courier_id || null, 'other', order ? `شكوى عبر واتساب — الطلب ${order.code}` : 'شكوى عبر واتساب', String(body).slice(0, 2000), from).lastInsertRowid);
  publish('admin', 'badges', {});
  record('complaint', `استلمت شكوى من …${String(from).slice(-4)} عبر واتساب (${code}${order ? ` — الطلب ${order.code}` : ''}) وسجّلتها، وحوّلتها لعمر للتحقيق.`, { complaint: code }, 'sarah');
  const ack = `تم تسجيل شكواك برقم ${code} ✅\nأنا عمر من قسم حل النزاعات، بفتح سجل الطلب الآن وأرد عليك بعد ثواني.\n${SIGN.omar}`;
  // Omar investigates right away and answers in the same chat (no human needed unless money/compensation is involved).
  const follow = resolveByEmployee(from, 'complaint', body, cust, [cust], { complaintId: cid, code, order }).then((r) => r?.text || null);
  return [ack, follow];
}

// ---------------- layer 2: grounded AI ----------------
export function factsFor(from, cust, text) {
  const city = cityIn(text) || (cust ? q.get('SELECT c.* FROM addresses a JOIN cities c ON c.id = a.city_id WHERE a.user_id = ? ORDER BY a.id DESC LIMIT 1', cust.id) : null) || activeCities()[0];
  const stores = city ? q.all("SELECT * FROM stores WHERE approval_status = 'approved' AND city_id = ? ORDER BY (rating_sum * 1.0 / MAX(rating_count, 1)) DESC LIMIT 25", city.id).map((s) => {
    const a = storeAvailability(s); return { name: s.name, type: { restaurant: 'مطعم', pharmacy: 'صيدلية', supermarket: 'سوبر ماركت' }[s.vertical] || s.vertical, open: a.open, hours: `${s.open_time}-${s.close_time}` };
  }) : [];
  return {
    platform: 'زول فود — تطبيق توصيل في السودان (مطاعم، صيدليات، سوبر ماركت). الطلب من التطبيق فقط.',
    appLink: `${publicUrl()}/customer/`,
    cities: activeCities().map((c) => (pricingText() ? { name: c.name_ar, minOrder: c.min_order } : { name: c.name_ar, baseFee: c.base_fee, perKmAfter2: c.per_km, minOrder: c.min_order })),
    deliveryPrices: pricingText() || undefined,
    comingSoon: soonCities(),
    cityInQuestion: city?.name_ar || null, storesInThatCity: stores,
    askedCityStatus: (() => { const c = cityIn(text); return c ? `${c.name_ar}: ${c.active ? 'متاحة — زول فود شغالة فيها' : 'غير متاحة حالياً — زول فود لسه ما وصلتها'}` : null; })(),
    policies: publicHandbook(), // how payment, waiting, cancellation, complaints, stores, couriers and accounts work (live numbers)
    approvedAnswers: relevantAnswers(text, { aud: cust ? 'customer' : null }), // the management's approved answers to similar questions
    customer: cust ? { name: firstName(cust.name), lastOrders: q.all('SELECT o.code, o.status, s.name AS store FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 3', cust.id).map((o) => ({ code: o.code, store: o.store, status: STATUS_AR[o.status] || o.status })) } : null,
  };
}
const AI_SYSTEM = (facts) => `إنتي سارة، موظفة خدمة عملاء تطبيق «زول فود» على واتساب. ردّي بالعربي بلهجة سودانية مهذبة وواضحة، باختصار (حتى 5 أسطر).
قواعد صارمة:
- جاوبي فقط من «الحقائق» أدناه. أي رقم أو اسم أو حالة لازم يكون موجود فيها حرفياً. ممنوع تخمين أو وعود أو أرقام من عندك.
- الرياض والعمارات والمنشية وبري والطائف والصحافة وجبرة أحياء في الخرطوم (مش مدن برا السودان).
- المدن المتاحة هي اللي في cities بس. أي مدينة ما فيها = زول فود لسه ما وصلتها (شوف askedCityStatus) — ممنوع تقولي إنها متاحة.
- لو السؤال ما عنده إجابة في الحقائق، أو محتاج تدخل بشري (استرداد فلوس، مشكلة حساب، تعويض)، اختاري route المناسب وما تجاوبي من عندك.
- ممنوع روابط غير رابط التطبيق في الحقائق، وممنوع أرقام هواتف.
- ما تطلبي من العميل كلمة مرور أو رمز تحقق أبداً.
${STYLE}
أعيدي JSON فقط بالشكل: {"reply":"...","route":"none|complaint|order|join|ads|account|human"}
route=complaint بس لو العميل بيوصف مشكلة حصلت ليه هسي في طلب (ناقص، متأخر، غلط، ما وصل). سؤال «لو حصل كذا أعمل شنو؟» أو سؤال عن شكوى قدّمها قبل كده = جاوبي من الحقائق (policies, approvedAnswers) ومش شكوى.
human لو محتاج موظف أو ما متأكدة، none لو جاوبتي من الحقائق.
الحقائق:
${JSON.stringify(facts)}`;

/** A promise to pay this person (only the management decides that) — not a policy explained in the facts. */
export const promisesMoney = (t) => /(حنعو[ّ]?ضك|بنعو[ّ]?ضك|نعو[ّ]?ضك|سيتم تعويضك|حيتم تعويضك|حنرج[ّ]?ع ليك|بنرج[ّ]?ع ليك|حنحو[ّ]?ل ليك|بنحو[ّ]?ل ليك|حنديك (خصم|كوبون|تعويض|رصيد)|حنضيف ليك رصيد|حتستلم تعويض|مضمون ترجع|سيتم إرجاع المبلغ لك|سيتم ارجاع المبلغ لك)/.test(String(t || ''));
export function safeAiReply(text, facts) {
  let t = String(text || '').trim();
  if (!t || t.length > 900) return null;
  const allowed = facts.appLink;
  if (/(https?:\/\/|www\.)/i.test(t.replace(new RegExp(allowed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ''))) return null;
  // phone numbers are never sent (dates, times and amounts are not phone numbers)
  const noDates = t.replace(/\d{4}-\d{1,2}-\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2})?)?/g, ' ').replace(/\d{1,2}:\d{2}/g, ' ').replace(/\d{1,3}(,\d{3})+/g, ' ');
  if (/(\+?\d[\d\s-]{8,}\d)/.test(noDates)) return null;
  if (/(كلمه المرور|كلمة المرور|رمز التحقق|الباسورد).{0,15}(ارسل|أرسل|اكتب|ابعث)/.test(t)) return null;
  // every TW order code in the answer must be one of this customer's orders
  for (const m of t.matchAll(/TW\d{6}/g)) if (!facts.customer?.lastOrders?.some((o) => o.code === m[0])) return null;
  return t;
}
export async function aiAnswer(from, cust, text) {
  if (!llmEnabled()) return null;
  const facts = factsFor(from, cust, text);
  const history = recentLog(from, 6).map((m) => ({ role: m.dir === 'in' ? 'user' : 'assistant', content: m.body.slice(0, 400) }));
  try {
    const r = await chat({ employee: 'sarah', messages: [{ role: 'system', content: AI_SYSTEM(facts) }, ...history.slice(0, -1), { role: 'user', content: String(text).slice(0, 800) }], fast: true, timeoutMs: 9000, maxTokens: 700, json: true });
    const out = parseJsonReply(r.message?.content);
    if (!out) return null;
    const route = ['none', 'complaint', 'order', 'join', 'ads', 'account', 'human'].includes(out.route) ? out.route : 'human';
    return { route, reply: route === 'none' ? safeAiReply(out.reply, facts) : null, provider: r.provider };
  } catch { return null; }
}

// ---------------- layer 3: the department resolves the case itself ----------------
const ROLE = {
  sarah: 'سارة، خدمة العملاء: تجاوبي على الاستفسارات العامة وحالة الطلبات وطريقة الاستخدام.',
  omar: 'عمر، قسم حل النزاعات: تحقق في الشكوى من سجل الطلب (الأوقات، الحالات، الدفع، المندوب)، اشرح للعميل بوضوح ما يظهر في السجل وما سيحدث بعدها. اعتذر بلطف عن أي تقصير ظاهر في السجل.',
  noura: 'نورة، انضمام الشركاء: تجاوبي على أسئلة تسجيل المتاجر وحالة طلب الانضمام والمستندات الناقصة ورسوم التسجيل.',
  lian: 'ليان، التسويق: تجاوبي على أسئلة الإعلانات والترويج وحالة حملات المتجر.',
};
function deptFacts(dept, accounts, extra) {
  const f = {};
  const ids = accounts.map((a) => a.id);
  if (extra?.order) {
    const o = extra.order;
    f.complaint = { code: extra.code, order: { code: o.code, status: STATUS_AR[o.status] || o.status, placedAt: o.created_at, acceptedAt: o.accepted_at, readyAt: o.ready_at, deliveredAt: o.delivered_at, total: o.total, paymentStatus: o.payment_status },
      events: q.all('SELECT to_status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id', o.id).map((e) => ({ status: STATUS_AR[e.to_status] || e.to_status, note: e.note, at: e.created_at })) };
  } else if (extra?.code) f.complaint = { code: extra.code, order: null };
  if (dept === 'join' && ids.length) {
    f.myStores = q.all(`SELECT s.id, s.name, s.approval_status, s.reg_fee_status, s.reg_fee_amount, s.rejection_reason FROM stores s WHERE s.owner_id IN (${ids.map(() => '?').join(',')})`, ...ids)
      .map((s) => ({ name: s.name, status: { pending: 'قيد المراجعة', approved: 'معتمد', rejected: 'مرفوض', suspended: 'موقوف' }[s.approval_status] || s.approval_status, registrationFee: s.reg_fee_status, feeAmount: s.reg_fee_amount, rejectionReason: s.rejection_reason,
        missingDocs: q.all("SELECT doc_type FROM store_documents WHERE store_id = ? AND verify_status IN ('rejected','pending')", s.id).map((d) => d.doc_type) }));
    f.myCourierApplication = q.get(`SELECT approval_status, rejection_reason FROM courier_profiles WHERE user_id IN (${ids.map(() => '?').join(',')})`, ...ids) || null;
  }
  if (dept === 'ads' && ids.length) {
    f.myCampaigns = q.all(`SELECT a.kind, a.package, a.placement, a.status, a.starts_at, a.ends_at, a.impressions, a.clicks FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE s.owner_id IN (${ids.map(() => '?').join(',')}) ORDER BY a.id DESC LIMIT 5`, ...ids);
  }
  return f;
}
/**
 * The responsible AI employee answers the case end-to-end from verified data. Returns { text, escalate, reason }
 * or null when no AI provider is available (then the case waits for staff). Money decisions are never promised.
 */
export async function resolveByEmployee(from, dept, body, cust, accounts, extra = {}) {
  const dry = !!extra.dry; // the employees' exam (lib/aiexam.js): same prompt and checks, nothing recorded or sent
  if (!llmEnabled()) return null;
  const emp = DEPT_EMP[dept]?.[0] || 'sarah';
  const facts = { ...factsFor(from, cust, body), ...deptFacts(dept, accounts.filter(Boolean), extra), person: { callName: nameOf(cust, accounts.filter(Boolean)) || null } };
  const sys = `${ROLE[emp] || ROLE.sarah}
إنت موظف في تطبيق «زول فود» وبترد على عميل في واتساب بنفسك وفوراً — ما في موظف بشري حيرد بعدك، فحل المشكلة بالكامل في ردك.
اكتب بالعربي بلهجة سودانية مهذبة، رسالة واحدة واضحة (حتى 7 أسطر)، وابدأ بتقديم نفسك باسمك.
قواعد صارمة:
- استخدم فقط «الحقائق» أدناه. أي رقم أو حالة أو وقت لازم يكون موجود فيها. ممنوع التخمين.
- ممنوع الوعد باسترداد فلوس أو تعويض أو خصم أو إلغاء حساب — دي قرارات الإدارة. لو العميل طالب بيها أو الحالة تستاهلها: escalate=true، وفي ردك قول إنك رفعت الطلب للإدارة للموافقة وحيتم الرد عليه.
- لو المعلومة المطلوبة ما موجودة في الحقائق: escalate=true وقول للعميل إنك حولت سؤاله للإدارة.
- ممنوع روابط غير رابط التطبيق الموجود في الحقائق، وممنوع أرقام هواتف، وممنوع طلب كلمة مرور أو رمز تحقق.
${STYLE}
أعد JSON فقط: {"reply":"...","escalate":false,"reason":""}
الحقائق:
${JSON.stringify(facts)}`;
  const history = recentLog(from, 6).map((m) => ({ role: m.dir === 'in' ? 'user' : 'assistant', content: m.body.slice(0, 400) }));
  try {
    const r = await chat({ employee: emp, messages: [{ role: 'system', content: sys }, ...history.slice(0, -1), { role: 'user', content: String(body).slice(0, 1200) }], fast: true, timeoutMs: 11000, maxTokens: 800, json: true });
    const out = parseJsonReply(r.message?.content);
    if (!out) throw new Error('رد غير مفهوم من النموذج');
    const allowedCodes = [...(facts.customer?.lastOrders || []).map((o) => o.code), facts.complaint?.order?.code].filter(Boolean);
    const reply = safeAiReply(out.reply, { ...facts, customer: { lastOrders: allowedCodes.map((code) => ({ code })) } });
    if (!reply) { if (extra.diag) extra.diag.why = `الرد اترفض في الفحص: ${String(out.reply || '').slice(0, 200)}`; return null; }
    // Never promise money: a reply mentioning refunds/compensation together with a commitment is dropped unless escalated.
    if (!out.escalate && promisesMoney(reply)) { if (extra.diag) extra.diag.why = 'وعد بفلوس بدون الإدارة'; return null; }
    const text = `${reply}\n${SIGN[emp] || SIGN.sarah}`;
    if (dry) return { text, escalate: !!out.escalate, reason: out.reason || '', emp, reply };
    record(dept, `${EMP_NAME[emp]} ردّ بنفسه على …${String(from).slice(-4)} عبر واتساب${out.escalate ? ` ورفع الحالة للإدارة (${String(out.reason || '').slice(0, 120)})` : ' وأغلق الحالة'}:\n${reply}`, { phone: `…${String(from).slice(-4)}`, ...(extra.code ? { complaint: extra.code } : {}) }, emp);
    if (extra.complaintId) q.run("UPDATE complaints SET status = CASE WHEN status = 'open' THEN 'investigating' ELSE status END, updated_at = datetime('now') WHERE id = ?", extra.complaintId);
    if (out.escalate && extra.complaintId) {
      for (const o of owners()) notify(o.id, `⚠️ ${EMP_NAME[emp]} رفع حالة واتساب للإدارة`, `${String(out.reason || DEPT_AR[dept]).slice(0, 120)}`, extra.complaintId ? '#/complaints' : '#/complaints?tab=whatsapp');
    }
    return { text, escalate: !!out.escalate, reason: out.reason || '', emp };
  } catch (e) { if (extra.diag) extra.diag.why = `خطأ: ${e.message}`; return null; }
}
const EMP_NAME = { sarah: 'سارة', omar: 'عمر', noura: 'نورة', lian: 'ليان', maryam: 'مريم' };

/** A case for a department: the employee answers at once; a staff ticket exists only if the case needs a human. */
function handoff(from, dept, body, cust, accounts) {
  const t = openTicket(from, dept, body, cust || accounts[0]);
  if (!t) return 'استلمنا رسائلك اليوم، وفريقنا شغال عليها.';
  return resolveByEmployee(from, dept, body, cust, accounts).then((r) => {
    if (r && !r.escalate) { q.run("UPDATE support_tickets SET status = 'handled', note = ?, handled_at = datetime('now') WHERE id = ?", `ردّ ${EMP_NAME[r.emp]} آلياً وحلّ الحالة`, t.id); publish('admin', 'badges', {}); return r.text; }
    if (r && r.escalate) { const h = ticketToHuman(t.id, `رفعها ${EMP_NAME[r.emp]}: ${String(r.reason).slice(0, 200)}`); return `${r.text}\n(رقم المتابعة: ${t.code} — مع ${toWhom(h)})`; }
    const h = ticketToHuman(t.id, `ما قدر ${EMP_NAME[DEPT_EMP[dept][0]] || 'الموظف'} يرد آلياً`);
    return `تم تسجيل طلبك برقم ${t.code} ✅ وحوّلته لـ ${h ? toWhom(h) : DEPT_EMP[dept][1].split(' (')[0]}، وحيرد عليك هنا في أقرب وقت.\n${SIGN.sarah}`;
  });
}

/** When a complaint that came from WhatsApp is resolved, tell the customer there (free only inside the 24 h window). */
export function whatsappComplaintUpdate(complaintId, text) {
  try {
    const c = q.get('SELECT code, wa_phone FROM complaints WHERE id = ?', complaintId);
    if (!c?.wa_phone) return false;
    if (!q.get("SELECT 1 FROM wa_messages WHERE wa_phone = ? AND dir = 'in' AND julianday(created_at) > julianday('now','-23 hours')", c.wa_phone)) return false; // outside the free window: in-app notice only
    const msg = `بخصوص شكواك ${c.code}:\n${String(text).slice(0, 700)}\n${SIGN.omar}`;
    logMsg(c.wa_phone, 'out', msg, 'resolution');
    sendText(c.wa_phone, msg).catch(() => {});
    return true;
  } catch { return false; }
}

// ---------------- the desk ----------------
export function instant(intent, from, cust, accounts, text) {
  const name = nameOf(cust, accounts);
  const masked = `…${String(from).slice(-4)}`;
  switch (intent) {
    case 'menu': case 'greet': setSession(from, 'menu'); return MENU(name);
    case 'thanks': return `العفو${name ? ` يا ${name}` : ''} 🌷 نحن في الخدمة دايماً. لو احتجت أي حاجة اكتب لينا هنا.\n${SIGN.sarah}`;
    case 'account': clearSession(from); return handleResetRequest(from);
    case 'order': {
      clearSession(from);
      if (!cust) return `الرقم ده ما مسجّل بحساب عميل. تابع طلبك من التطبيق ← «طلباتي»: ${publicUrl()}/customer/#/orders\nلو عندك مشكلة في طلب اكتب 2.\n${SIGN.sarah}`;
      const m = ORDER_RE.exec(text);
      const orders = m ? q.all('SELECT o.*, s.name AS store FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? AND o.code = ?', cust.id, `TW${m[1]}`)
        : q.all('SELECT o.*, s.name AS store FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 3', cust.id);
      record('order', `${masked} سأل عن طلباته، ورديت بحالة ${orders.length} طلب من السجل.`, { phone: masked });
      if (!orders.length) return m ? `ما لقيت الطلب TW${m[1]} في حسابك. تأكد من الرقم أو شوف «طلباتي» في التطبيق.\n${SIGN.sarah}` : `أهلاً ${name}، ما عندك طلبات لسه. اطلب من التطبيق وتابع طلبك لحظة بلحظة 🛵\n${SIGN.sarah}`;
      return `أهلاً ${name}، حالة ${orders.length > 1 ? 'آخر طلباتك' : 'طلبك'}:\n${orders.map((o) => `• ${o.code} — ${o.store}: ${STATUS_AR[o.status] || o.status}`).join('\n')}\n\nللتتبع على الخريطة: التطبيق ← «طلباتي». لو في مشكلة اكتب 2.\n${SIGN.sarah}`;
    }
    case 'fee': {
      const c = cityIn(text);
      if (c && !c.active) return `زول فود لسه ما وصلت ${c.name_ar} 🙏 قريباً إن شاء الله.\nالمدن المتاحة الآن: ${activeCities().map((x) => x.name_ar).join('، ')}.\n${SIGN.sarah}`;
      const list = c ? [c] : activeCities();
      const table = pricingText();
      if (table) return `💰 رسوم التوصيل حسب المسافة من المتجر لعنوانك:\n${table.split('، ').map((x) => `• ${x}`).join('\n')}\n${c ? `الحد الأدنى للطلب في ${c.name_ar}: ${money(c.min_order)}.\n` : ''}الرسوم الدقيقة تظهر لك في التطبيق قبل تأكيد الطلب، وما في رسوم خدمة إضافية.\n${SIGN.sarah}`;
      return `💰 رسوم التوصيل حسب المسافة:\n${list.map(feeLine).join('\n')}\nالرسوم الدقيقة تظهر لك في التطبيق قبل تأكيد الطلب، وما في رسوم خدمة إضافية.\n${SIGN.sarah}`;
    }
    case 'cities': {
      const asked = cityIn(text);
      if (asked) return asked.active ? `أيوه 🎉 زول فود متاحة في ${asked.name_ar}. اطلب من التطبيق: ${publicUrl()}/customer/\n${SIGN.sarah}` : `زول فود لسه ما وصلت ${asked.name_ar} 🙏 وإن شاء الله قريباً.\nالمدن المتاحة الآن: ${activeCities().map((x) => x.name_ar).join('، ')}.\n${SIGN.sarah}`;
      const soon = soonCities();
      return `📍 زول فود متاحة الآن في: ${activeCities().map((x) => x.name_ar).join('، ')}.${soon.length ? `\nقريباً: ${soon.join('، ')}.` : ''}\n${SIGN.sarah}`;
    }
    case 'payment': return `💳 طريقة الدفع:\nبعد ما تختار طلبك، التطبيق بيعرض ليك حساب المتجر البنكي. حوّل المبلغ كامل (الأصناف + التوصيل)، اكتب رقم العملية وارفع صورة الإيصال، والمتجر بيأكد ويبدأ التجهيز (عادة خلال 3 إلى 5 دقائق).\nلو المتجر ما أكّد في الوقت، الطلب بيتلغى تلقائياً والمتجر ملزم يرجّع ليك المبلغ.\nالدفع عند الاستلام (كاش) غير متاح حالياً، وما في رسوم خدمة إضافية على العميل.\n${SIGN.sarah}`;
    case 'howto': return `🛵 الطلب من زول فود في 4 خطوات:\n1. افتح التطبيق: ${publicUrl()}/customer/\n2. اختار المطعم أو الصيدلية أو السوبر ماركت\n3. أضف الأصناف للسلة وحدد عنوانك\n4. حوّل المبلغ لحساب المتجر وارفع الإيصال — وتابع طلبك لحظة بلحظة\n${SIGN.sarah}`;
    case 'cancel': return `تقدر تلغي الطلب من التطبيق ← «طلباتي» ← الطلب ← «إلغاء» قبل ما المتجر يقبله.\nلو المتجر قبل الطلب وعايز تلغي، اكتب 6 وموظف حيساعدك فوراً.\n${SIGN.sarah}`;
    case 'join':
      clearSession(from);
      record('join', `${masked} سأل عن الانضمام — أرسلت روابط تسجيل المتجر والمندوب.`, { phone: masked }, 'noura');
      return `يسعدنا انضمامك لزول فود 🤝\n🏪 تسجيل متجر (مطعم، صيدلية، سوبر ماركت): ${publicUrl()}/merchant/#/register\n🛵 التسجيل كمندوب: ${publicUrl()}/courier/#/register\nبعد التسجيل بنراجع المستندات خلال 24 ساعة.\n${SIGN.noura}`;
    case 'ads':
      clearSession(from);
      record('ads', `${masked} سأل عن الإعلانات والترويج — أرسلت دليل «روّج متجرك».`, { phone: masked }, 'lian');
      return `📣 ترويج متجرك في زول فود:\n• باقات أسبوعية (فضية، ذهبية، بلاتينية)\n• حجز مساحات إعلانية في الصفحة الرئيسية\n• «ادفع على النتيجة»: تدفع بس عن الطلبات اللي جات من الإعلان\nمن بوابة التاجر ← «روّج متجرك»: ${publicUrl()}/merchant/#/promote\n${SIGN.lian}`;
    case 'open': {
      const s = storeIn(text);
      if (s) return `${storeCard(s)}\n${SIGN.sarah}`;
      setSession(from, 'await_store');
      return `اكتب لي اسم المتجر أو المطعم أو الصيدلية، وأقول ليك هل فاتح الآن وساعات عمله 🙂\n${SIGN.sarah}`;
    }
    case 'complaint':
      if (cust && text.length > 25) { clearSession(from); return createComplaint(from, cust, text); } // already described the problem
      setSession(from, 'await_details', 'complaint');
      return cust ? `آسفين جداً على الإزعاج 🙏 اكتب تفاصيل المشكلة في رسالة واحدة، ورقم الطلب (يبدأ بـ TW) لو موجود، وأنا أحوّلها فوراً لقسم حل النزاعات.\n${SIGN.sarah}`
        : `آسفين على الإزعاج 🙏 اكتب تفاصيل المشكلة في رسالة واحدة (ورقم الطلب لو موجود)، وعمر من قسم حل النزاعات حيرد عليك فوراً.\n${SIGN.sarah}`;
    case 'human': {
      // already with a human employee → up to the management at once
      const open = q.get("SELECT * FROM support_tickets WHERE wa_phone = ? AND status = 'open' AND human_level = 'desk' AND julianday(created_at) > julianday('now','-3 days') ORDER BY id DESC LIMIT 1", from);
      if (open) { ticketToHuman(open.id, 'طلب التحدث مع الإدارة', { management: true }); return `حوّلت طلبك ${open.code} للإدارة مباشرة ✅ وحيرد عليك هنا في أقرب وقت.\n${SIGN.sarah}`; }
      // «6» is answered by the AI employee first; asking in words for the management / a human goes to a human at once
      setSession(from, 'await_details', /(اداره|ادارة|مدير|مسؤول|بشري|انسان|زول حقيقي)/.test(norm(text || '')) ? 'human' : 'other');
      return `أكيد 👍 اكتب سؤالك أو مشكلتك بالتفصيل في رسالة واحدة، والموظف المختص حيرد عليك هنا.\n${SIGN.sarah}`;
    }
    default: return null;
  }
}

/**
 * Handle one WhatsApp text from `from` (digits with country code). Returns Sarah's reply: a string for instant
 * answers, or a Promise<string> when the smart (AI) layer is consulted. Never throws / never rejects.
 */
export function handleSupportMessage(from, text) {
  const body = String(text || '').trim();
  try {
    logMsg(from, 'in', body);
    const accounts = accountsForWhatsApp(from).filter((u) => u.status === 'active');
    const cust = accounts.find((u) => u.role === 'customer');
    const s = sessionOf(from);
    // reply can be a string, a promise, or a list of them (sent in order); each is logged when it is ready
    const logOne = (r, layer) => Promise.resolve(r).then((t) => { if (t) logMsg(from, 'out', t, layer); return t; });
    const done = (reply, layer) => {
      if (Array.isArray(reply)) return reply.map((r) => (typeof r === 'string' ? (logMsg(from, 'out', r, layer), r) : logOne(r, layer)));
      if (reply && typeof reply.then === 'function') return logOne(reply, layer);
      if (reply) logMsg(from, 'out', reply, layer);
      return reply;
    };

    // Waiting for something specific
    if (s?.state === 'await_store' && body) {
      const st = storeIn(body);
      clearSession(from);
      if (st) return done(`${storeCard(st)}\n${SIGN.sarah}`, 'rules');
    }
    if (s?.state === 'await_details' && body && !/^\s*[1-6]\s*$/.test(norm(body))) {
      clearSession(from);
      if (s.dept === 'complaint' && cust) return done(createComplaint(from, cust, body), 'employee');
      if (s.dept === 'human') {
        const t = openTicket(from, 'other', body, cust || accounts[0]);
        if (!t) return done('استلمنا رسائلك اليوم، وفريقنا شغال عليها.', 'employee');
        const h = ticketToHuman(t.id, 'طلب التحدث مع موظف');
        return done(`تم تسجيل طلبك برقم ${t.code} ✅ وحوّلته لـ ${toWhom(h)}، وحيرد عليك هنا في أقرب وقت.\n${SIGN.sarah}`, 'employee');
      }
      // a plain question typed after «6» may be one the instant layer knows
      const known = s.dept === 'other' && detectIntent(body);
      if (known === 'complaint') return done(cust ? createComplaint(from, cust, body) : handoff(from, 'complaint', body, cust, accounts), 'employee');
      if (['order', 'fee', 'cities', 'payment', 'howto', 'cancel', 'open', 'join', 'ads', 'account'].includes(known)) return done(instant(known, from, cust, accounts, body), 'rules');
      return done(handoff(from, s.dept, body, cust, accounts), 'employee');
    }

    // Layer 1: instant, rule-based answers from real data
    const intent = smartIntent(body);
    if (intent) return done(instant(intent, from, cust, accounts, body), 'rules');

    // Layer 2: smart answer (fast AI, grounded in facts), with a safe fallback
    const name = nameOf(cust, accounts);
    return aiAnswer(from, cust, body).then((a) => {
      if (a?.reply) return done(`${a.reply}\n${SIGN.sarah}`, `ai:${a.provider}`);
      if (a && a.route === 'complaint' && isQuestionNotComplaint(body)) return done(handoff(from, /شكو/.test(norm(body)) ? 'complaint' : 'other', body, cust, accounts), 'ai-route:question');
      if (a && a.route === 'complaint' && cust) return done(createComplaint(from, cust, body), 'ai-route:complaint');
      if (a && ['human', 'complaint'].includes(a.route)) return done(handoff(from, a.route === 'complaint' ? 'complaint' : 'other', body, cust, accounts), `ai-route:${a.route}`);
      if (a && a.route !== 'none') { const r = instant(a.route, from, cust, accounts, body); if (r) return done(r, `ai-route:${a.route}`); }
      // the AI was busy or slow: an approved answer that clearly fits is sent rather than the menu
      const sure = !a ? confidentAnswer(body, { aud: cust ? 'customer' : null }) : null;
      if (sure) return done(`${name ? `أهلاً ${name}، ` : ''}${sure}\n${SIGN.sarah}`, 'bank');
      setSession(from, 'menu');
      return done(`ما فهمت سؤالك تماماً${name ? ` يا ${name}` : ''} 🙏\n${MENU('').split('\n').slice(2).join('\n')}`, 'fallback');
    }).catch(() => done(MENU(name), 'fallback'));
  } catch (e) {
    console.error('[wasupport] failed', e.message);
    return null;
  }
}

// ---------------- SLA: tickets nobody answered ----------------
/** Tickets open for 15+ minutes alert the owner once (called by the AI worker every minute). Returns how many. */
export function slaCheck() {
  const late = q.all("SELECT * FROM support_tickets WHERE status = 'open' AND sla_alerted_at IS NULL AND (julianday('now') - julianday(created_at)) * 1440 >= 15 LIMIT 20");
  if (!late.length) return 0;
  for (const t of late) {
    q.run("UPDATE support_tickets SET sla_alerted_at = datetime('now') WHERE id = ?", t.id);
    if (t.human_level === 'desk' && t.desk_staff_id) notify(t.desk_staff_id, `⏰ رسالة واتساب ${t.code} بانتظار ردك منذ 15 دقيقة`, String(t.body).slice(0, 100), '#/complaints?tab=whatsapp');
  }
  for (const o of owners()) notify(o.id, `⏰ ${late.length} رسالة واتساب بدون رد منذ 15 دقيقة`, `${late.map((t) => t.code).join('، ')} — افتح «رسائل واتساب» للرد`, '#/complaints?tab=whatsapp');
  record('other', `نبّهت المدير العام: ${late.length} رسالة واتساب بدون رد منذ 15 دقيقة (${late.map((t) => t.code).join('، ')}).`, { tickets: late.map((t) => t.code) }, 'ahmed');
  return late.length;
}

// ---------------- Admin ----------------
export const TICKET_STATUS_AR = { open: 'جديدة', handled: 'تم الرد', closed: 'مغلقة' };
export const ticketSees = (staff, t) => staff.role === 'super_admin' || (t && t.desk_staff_id === staff.id);
export function listTickets(status = 'open', viewer = null) {
  const where = [], p = [];
  if (status !== 'all') { where.push('t.status = ?'); p.push(status); }
  if (viewer && viewer.role !== 'super_admin') { where.push('t.desk_staff_id = ?'); p.push(viewer.id); }
  const rows = q.all(`SELECT t.*, u.name AS user_name, d.name AS desk_name FROM support_tickets t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN users d ON d.id = t.desk_staff_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.id DESC LIMIT 200`, ...p);
  return rows.map((t) => ({ ...t, dept_ar: DEPT_AR[t.dept], status_ar: TICKET_STATUS_AR[t.status], assignee_ar: DEPT_EMP[t.dept]?.[1],
    with_ar: t.human_level === 'desk' ? `${t.desk_name} (${DESK_TITLE[t.assignee] || 'الموظف المختص'})` : t.human_level === 'management' ? 'الإدارة' : null,
    transcript: q.all("SELECT dir, body, by_layer, created_at FROM wa_messages WHERE wa_phone = ? AND julianday(created_at) BETWEEN julianday(?) - 0.05 AND julianday(?) + 0.02 ORDER BY id LIMIT 12", t.wa_phone, t.created_at, t.created_at) }));
}
/** Support desk numbers for the AI office (answered instantly / by AI / handed off). */
export function deskStats(days = 7) {
  const r = q.all(`SELECT by_layer, COUNT(*) AS n FROM wa_messages WHERE dir = 'out' AND julianday(created_at) > julianday('now', ?) GROUP BY by_layer`, `-${days} days`);
  const sum = (f) => r.filter((x) => f(x.by_layer || '')).reduce((a, x) => a + x.n, 0);
  return { instant: sum((l) => l === 'rules'), ai: sum((l) => l.startsWith('ai:')), routedByAi: sum((l) => l.startsWith('ai-route')), fallback: sum((l) => l === 'fallback'),
    inbound: q.get(`SELECT COUNT(*) AS n FROM wa_messages WHERE dir = 'in' AND julianday(created_at) > julianday('now', ?)`, `-${days} days`).n,
    openTickets: q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'").n };
}
