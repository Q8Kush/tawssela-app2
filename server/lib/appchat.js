// In-app support chat ("تواصل مع الموظفين") for customers, stores and couriers — the same team as WhatsApp:
//   reception (Sarah) → understands the request → transfers to the responsible department, whose AI employee talks
//   with the person and solves the case from verified data → anything an AI may not decide (money, compensation,
//   account action) or cannot solve goes to a human at once — the human employee of that speciality, or the management.
// Rules: answers come only from the database (facts) — never guesses or money promises; replies are checked before
// they are shown; if AI is unavailable the case goes straight to the manager instead of leaving the person waiting.
import crypto from 'node:crypto';
import { q } from '../db.js';
import { notify, publish } from './events.js';
import { chat, llmEnabled, parseJsonReply } from '../ai/llm.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';
import { detectIntent, smartIntent, instant, storeIn, factsFor, safeAiReply, promisesMoney, STATUS_AR, norm } from './wasupport.js';
import { storeBalance, courierPosition, courierEarnings } from './ledger.js';
import { storeAvailability } from './geo.js';
import { publicHandbook } from '../ai/knowledge.js';
import { relevantAnswers, STYLE } from '../ai/trainingbank.js';
import { callName } from '../ai/names.js';
import { HttpError } from './http.js';
import { openCase, handleChoice, partyText, kindOf } from './disputes.js';

// ---------------- team + departments ----------------
export const EMP = {
  sarah: { name: 'سارة', title: 'خدمة العملاء', avatar: '🎧' },
  omar: { name: 'عمر', title: 'قسم الشكاوى وحل النزاعات', avatar: '⚖️' },
  maryam: { name: 'مريم', title: 'القسم المالي', avatar: '💰' },
  noura: { name: 'نورة', title: 'علاقات وانضمام المتاجر', avatar: '🏪' },
  khalid: { name: 'خالد', title: 'عمليات المناديب', avatar: '🛵' },
  lian: { name: 'ليان', title: 'التسويق والإعلانات', avatar: '📣' },
};
const D = (key, label, emp, hint) => ({ key, label, emp, hint });
export const DEPTS = {
  customer: [
    D('order', '🧾 استفسار عن طلب', 'sarah', 'حالة الطلب، التأخير، الإلغاء، التعديل'),
    D('complaint', '⚠️ شكوى', 'omar', 'مشكلة في طلب، متجر، أو مندوب'),
    D('payment', '💳 الدفع والمبالغ', 'maryam', 'تحويل، إيصال، مبلغ مخصوم، استرداد'),
    D('account', '👤 حسابي', 'sarah', 'بيانات الحساب، العناوين، تسجيل الدخول'),
    D('other', '💬 استفسار عام', 'sarah', 'أي سؤال آخر'),
  ],
  merchant: [
    D('store_ops', '🏪 المتجر والطلبات', 'noura', 'الطلبات، الحالة، ساعات العمل، القائمة'),
    D('finance', '💰 الحسابات والتسويات', 'maryam', 'الرصيد، الكشوفات اليومية، الدفعات'),
    D('dispute', '⚖️ نزاع أو شكوى', 'omar', 'خلاف مع عميل أو مندوب، شكوى على المتجر'),
    D('ads', '📣 الإعلانات والترويج', 'lian', 'الباقات، المساحات، الحملات'),
    D('docs', '📄 التسجيل والمستندات', 'noura', 'الاعتماد، المستندات، رسوم التسجيل'),
    D('other', '💬 استفسار عام', 'sarah', 'أي سؤال آخر'),
  ],
  courier: [
    D('delivery', '🛵 التوصيل والمهام', 'khalid', 'المهمة الحالية، العروض، العناوين، الوردية'),
    D('finance', '💰 الأرباح والتسويات', 'maryam', 'أرباحي، الكاش، الكشوفات، الدفعات'),
    D('dispute', '⚖️ نزاع أو شكوى', 'omar', 'خلاف مع عميل أو متجر'),
    D('account', '👤 حسابي والمستندات', 'khalid', 'الاعتماد، المستندات، بيانات المركبة'),
    D('other', '💬 استفسار عام', 'sarah', 'أي سؤال آخر'),
  ],
};
export const STAGE_AR = { reception: 'الاستقبال', dept: 'لدى القسم المختص', manager: 'لدى المدير', closed: 'مغلقة' };
const deptOf = (role, key) => DEPTS[role]?.find((d) => d.key === key) || null;
export const deptLabel = (role, key) => deptOf(role, key)?.label.replace(/^\S+\s/, '') || '';
const ROLE_AR = { customer: 'عميل', merchant: 'متجر', courier: 'مندوب' };

// ---------------- storage ----------------
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const MANAGER = { key: 'manager', name: 'المدير', avatar: '🧑🏾‍💼', title: 'الإدارة' };
export function addMsg(t, sender, body, { key = null, name = null, meta = null } = {}) {
  const id = Number(q.run('INSERT INTO chat_messages(thread_id, sender, sender_key, sender_name, body, meta) VALUES (?,?,?,?,?,?)',
    t.id, sender, key, name, String(body).slice(0, 3000), meta ? JSON.stringify(meta) : null).lastInsertRowid);
  q.run(`UPDATE chat_threads SET last_msg_at = datetime('now'), unread_user = unread_user + ?, unread_staff = unread_staff + ? WHERE id = ?`,
    sender === 'user' ? 0 : 1, sender === 'user' && t.stage === 'manager' ? 1 : 0, t.id);
  ping(t);
  return id;
}
const ping = (t) => { publish(`user:${t.user_id}`, 'chat', { threadId: t.id }); publish('admin', 'chat', { threadId: t.id }); };
export const reload = (id) => q.get('SELECT * FROM chat_threads WHERE id = ?', id);
export const setThread = (t, fields) => {
  const keys = Object.keys(fields);
  q.run(`UPDATE chat_threads SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => fields[k]), t.id);
  return reload(t.id);
};
export const say = (t, emp, body, meta) => addMsg(t, 'ai', body, { key: emp, name: EMP[emp]?.name || 'سارة', meta });
export const sys = (t, body, meta) => addMsg(t, 'system', body, { meta });
const stripSign = (s) => String(s || '').split('\n').filter((l) => !/^\s*—\s/.test(l)).join('\n').trim();

function menuFor(t, name) {
  return { text: `أهلاً${name ? ` ${name}` : ''} 👋 معاك سارة من خدمة ${t.role === 'customer' ? 'العملاء' : 'الشركاء'} في زول فود.\nاكتب سؤالك أو مشكلتك مباشرة، أو اختار القسم وأنا أحوّلك للموظف المختص.`,
    meta: { choices: DEPTS[t.role].map((d) => ({ id: `dept:${d.key}`, label: d.label })) } };
}

function roleOf(user) { return ['customer', 'merchant', 'courier'].includes(user.role) ? user.role : null; }
export function openThread(user, { orderId = null, greet = null } = {}) {
  const role = roleOf(user);
  if (!role) return null;
  let t = q.get("SELECT * FROM chat_threads WHERE user_id = ? AND stage != 'closed' ORDER BY (stage = 'manager') DESC, last_msg_at DESC, id DESC LIMIT 1", user.id);
  if (t && orderId && t.order_id !== orderId) {
    t = setThread(t, { order_id: orderId });
    const o = q.get('SELECT code FROM orders WHERE id = ?', orderId);
    if (o) sys(t, `🧾 المحادثة الآن بخصوص الطلب ${o.code}`);
  }
  if (t) return t;
  const code = `CHT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const id = Number(q.run('INSERT INTO chat_threads(code, user_id, role, order_id) VALUES (?,?,?,?)', code, user.id, role, orderId || null).lastInsertRowid);
  t = reload(id);
  const m = greet ? { text: greet.text, meta: greet.meta || { choices: DEPTS[role].map((d) => ({ id: `dept:${d.key}`, label: d.label })) } } : menuFor(t, callName(user));
  if (orderId && !greet) {
    const o = q.get('SELECT code FROM orders WHERE id = ?', orderId);
    if (o) m.text += `\n\n(المحادثة بخصوص الطلب ${o.code})`;
  }
  say(t, 'sarah', m.text, m.meta);
  return t;
}

// ---------------- facts (real data only) ----------------
function orderFacts(id, userId, field = 'customer_id') {
  const o = q.get(`SELECT o.*, s.name AS store FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = ? AND o.${field} = ?`, id, userId);
  if (!o) return null;
  return { code: o.code, store: o.store, status: STATUS_AR[o.status] || o.status, total: o.total, deliveryFee: o.delivery_fee, payment: o.payment_method, paymentStatus: o.payment_status,
    placedAt: o.created_at, acceptedAt: o.accepted_at, readyAt: o.ready_at, deliveredAt: o.delivered_at, cancelReason: o.cancel_reason || null,
    timeline: q.all('SELECT to_status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id', o.id).map((e) => ({ status: STATUS_AR[e.to_status] || e.to_status, note: e.note, at: e.created_at })) };
}
function factsFor2(t, user, text) {
  const base = { platform: 'زول فود — تطبيق توصيل في السودان (مطاعم، صيدليات، سوبر ماركت).', now: now(), person: { name: user.name, callName: callName(user), type: ROLE_AR[t.role] }, policies: publicHandbook(), approvedAnswers: relevantAnswers(text, { aud: t.role }) };
  const m = /\bTW\s?(\d{6})\b/i.exec(String(text));
  if (t.role === 'customer') {
    const f = { ...base, ...factsFor(`app:${user.id}`, user, text) };
    delete f.customer;
    f.myOrders = q.all('SELECT id FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 5', user.id).map((o) => orderFacts(o.id, user.id));
    const sel = m ? q.get('SELECT id FROM orders WHERE code = ? AND customer_id = ?', `TW${m[1]}`, user.id)?.id : t.order_id;
    if (sel) f.orderInQuestion = orderFacts(sel, user.id);
    f.myComplaints = q.all('SELECT code, subject, status, resolution, created_at FROM complaints WHERE customer_id = ? ORDER BY id DESC LIMIT 3', user.id);
    return f;
  }
  if (t.role === 'merchant') {
    const s = q.get('SELECT * FROM stores WHERE owner_id = ? ORDER BY id LIMIT 1', user.id);
    if (!s) return base;
    const a = storeAvailability(s);
    const today = q.all("SELECT status, COUNT(*) AS n FROM orders WHERE store_id = ? AND date(created_at, '+2 hours') = date('now', '+2 hours') GROUP BY status", s.id);
    return { ...base,
      store: { name: s.name, approval: s.approval_status, rejectionReason: s.rejection_reason, openNow: a.open, closedReason: a.open ? null : a.reason, hours: `${s.open_time}-${s.close_time}`, opStatus: s.op_status,
        registrationFee: { status: s.reg_fee_status, amount: s.reg_fee_amount }, commissionPct: s.commission_pct },
      todayOrders: Object.fromEntries(today.map((x) => [STATUS_AR[x.status] || x.status, x.n])),
      recentOrders: q.all('SELECT o.code, o.status, o.total, o.created_at FROM orders o WHERE o.store_id = ? ORDER BY o.id DESC LIMIT 6', s.id).map((o) => ({ ...o, status: STATUS_AR[o.status] || o.status })),
      orderInQuestion: m ? (q.get('SELECT id FROM orders WHERE code = ? AND store_id = ?', `TW${m[1]}`, s.id) ? orderFacts(q.get('SELECT id FROM orders WHERE code = ?', `TW${m[1]}`).id, s.id, 'store_id') : 'ليس من طلبات متجرك') : undefined,
      balance: { amount: storeBalance(s.id), meaning: 'موجب = على المتجر لزول فود، سالب = لزول فود على المتجر للمتجر' },
      statements: q.all("SELECT period_start, period_end, status, orders_count, period_net, closing_balance, verified_paid FROM statements WHERE party_type = 'store' AND party_id = ? ORDER BY id DESC LIMIT 4", s.id),
      payments: q.all('SELECT amount, method, reference, created_at FROM merchant_settlements WHERE store_id = ? ORDER BY id DESC LIMIT 3', s.id),
      documents: q.all('SELECT doc_type, verify_status, note FROM store_documents WHERE store_id = ?', s.id),
      campaigns: q.all('SELECT kind, package, placement, status, starts_at, ends_at, impressions, clicks FROM ad_campaigns WHERE store_id = ? ORDER BY id DESC LIMIT 4', s.id),
    };
  }
  const p = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', user.id) || {};
  const pos = courierPosition(user.id);
  return { ...base,
    courier: { approval: p.approval_status, rejectionReason: p.rejection_reason, vehicle: p.vehicle_type, inShift: !!p.shift_id, online: !!p.online },
    activeOrder: (() => { const o = q.get("SELECT id FROM orders WHERE courier_id = ? AND status IN ('ASSIGNED','PICKED_UP','ARRIVED') ORDER BY id DESC LIMIT 1", user.id); return o ? orderFacts(o.id, user.id, 'courier_id') : null; })(),
    recentTrips: q.all("SELECT code, status, courier_fee, tip, delivered_at FROM orders WHERE courier_id = ? ORDER BY id DESC LIMIT 6", user.id).map((o) => ({ ...o, status: STATUS_AR[o.status] || o.status })),
    money: { earningsOwedToYou: courierEarnings(user.id), cashYouHold: pos.cashHeld, net: pos.net, meaning: 'net موجب = على المندوب للمنصة، سالب = للمندوب على المنصة' },
    statements: q.all("SELECT period_start, period_end, status, orders_count, period_net, closing_balance, verified_paid FROM statements WHERE party_type = 'courier' AND party_id = ? ORDER BY id DESC LIMIT 4", user.id),
    settlements: q.all('SELECT amount, direction, method, created_at FROM settlements WHERE courier_id = ? ORDER BY id DESC LIMIT 3', user.id),
  };
}
const safeCols = (fn) => { try { return fn(); } catch (e) { console.warn('[appchat] facts', e.message); return null; } };

// ---------------- office records + manager alerts ----------------
function record(t, emp, summary) {
  try {
    const id = createTask({ title: `محادثة ${t.code}: ${deptLabel(t.role, t.dept) || 'استقبال'}`, description: summary, assignee: emp, requestedBy: 'system', kind: 'app_chat', refs: { chat: t.code }, source: 'app_chat' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: emp, kind: 'text', body: summary });
    setTaskStatus(id, 'completed', { result: { summary } });
  } catch (e) { console.warn('[appchat] record', e.message); }
}
// ---------------- human desks: every AI employee can have human counterparts ----------------
// A conversation that needs a human goes first to the human employee of the same speciality (the one the owner gave
// that AI employee's «desk», e.g. a customer-service employee for Sarah, a disputes employee for Omar), least busy
// first and within their cities. With no such employee — or when the person asks for the management while already
// with one — it goes to the management (the general manager).
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'الموظف';
const desksOf = (u) => { try { return JSON.parse(u?.chat_desks || '[]'); } catch { return []; } };
function cityOfThread(t) {
  if (t.role === 'courier') return q.get('SELECT city_id FROM courier_profiles WHERE user_id = ?', t.user_id)?.city_id || null;
  if (t.role === 'merchant') return q.get('SELECT city_id FROM stores WHERE owner_id = ? ORDER BY id LIMIT 1', t.user_id)?.city_id || null;
  return q.get('SELECT city_id FROM users WHERE id = ?', t.user_id)?.city_id || null;
}
export function pickDesk(t, emp = t.assignee || 'sarah') {
  const city = cityOfThread(t);
  const rows = q.all(`SELECT u.id, u.name, u.chat_desks,
      (SELECT COUNT(*) FROM chat_threads c WHERE c.desk_staff_id = u.id AND c.stage = 'manager' AND c.human_level = 'desk') AS load,
      (SELECT GROUP_CONCAT(city_id) FROM staff_cities sc WHERE sc.user_id = u.id) AS cities
    FROM users u WHERE u.role = 'staff' AND u.status = 'active' AND u.deleted_at IS NULL AND u.owner_approved_at IS NOT NULL AND u.chat_desks LIKE ?`, `%"${emp}"%`)
    .filter((u) => desksOf(u).includes(emp) && (!u.cities || !city || String(u.cities).split(',').map(Number).includes(Number(city))));
  rows.sort((a, b) => a.load - b.load || a.id - b.id);
  return rows[0] || null;
}
export const deskStaff = (t) => (t?.desk_staff_id ? q.get('SELECT id, name FROM users WHERE id = ?', t.desk_staff_id) : null);
const owners = () => q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
export function alertManagers(t, title, body) {
  const desk = t.human_level === 'desk' ? deskStaff(t) : null;
  for (const s of desk ? [desk] : owners()) notify(s.id, title, body, `#/chats/${t.id}`);
  publish('admin', 'badges', {});
}
/** Hand the conversation to a human: the specialist human employee (desk), or the management. */
export function escalate(t, reason, emp = null, { management = false } = {}) {
  const from = emp || t.assignee || 'sarah';
  const desk = management ? null : pickDesk(t, from);
  t = setThread(t, { stage: 'manager', escalated_at: now(), escalation_reason: String(reason || '').slice(0, 300), manager_alerted_at: now(), pending: 0, unread_staff: 1,
    human_level: desk ? 'desk' : 'management', ...(desk ? { desk_staff_id: desk.id } : {}) });
  if (desk) {
    sys(t, `🙋🏾 تم تحويل محادثتك إلى ${firstName(desk.name)} — ${EMP[from]?.title || 'الموظف المختص'}، وحيرد عليك هنا في أقرب وقت. ما محتاج تعيد كتابة المشكلة — كل التفاصيل وصلت.`);
    alertManagers(t, `🙋🏾 محادثة محوّلة ليك — ${ROLE_AR[t.role]}`, `${t.code}: ${String(reason || '').slice(0, 120)}`);
  } else {
    sys(t, '🧑🏾‍💼 تم تحويل محادثتك للإدارة مباشرة، وحيرد عليك هنا في أقرب وقت. ما محتاج تعيد كتابة المشكلة — كل التفاصيل وصلت.');
    alertManagers(t, `🧑🏾‍💼 محادثة تحتاج الإدارة — ${ROLE_AR[t.role]}`, `${t.code}: ${String(reason || '').slice(0, 120)}`);
  }
  if (emp) record(t, emp, `رفعت المحادثة ${t.code} ${desk ? `للموظف ${desk.name}` : 'للإدارة'}: ${String(reason || '').slice(0, 200)}`);
  return t;
}

// ---------------- complaints (customers) ----------------
function ensureComplaint(t, user, text) {
  if (t.role !== 'customer' || t.complaint_id) return t;
  const m = /\bTW\s?(\d{6})\b/i.exec(String(text));
  const order = (m && q.get('SELECT * FROM orders WHERE code = ? AND customer_id = ?', `TW${m[1]}`, user.id)) || (t.order_id && q.get('SELECT * FROM orders WHERE id = ? AND customer_id = ?', t.order_id, user.id)) || null;
  if (order) {
    const open = q.get("SELECT id FROM complaints WHERE order_id = ? AND status IN ('open','investigating','waiting_info')", order.id);
    if (open) return setThread(t, { complaint_id: open.id, order_id: order.id });
  }
  const code = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const cid = Number(q.run('INSERT INTO complaints(code, order_id, customer_id, store_id, courier_id, category, subject, body) VALUES (?,?,?,?,?,?,?,?)',
    code, order?.id || null, user.id, order?.store_id || null, order?.courier_id || null, 'other', order ? `شكوى من المحادثة — الطلب ${order.code}` : 'شكوى من المحادثة', String(text).slice(0, 2000)).lastInsertRowid);
  publish('admin', 'badges', {});
  sys(t, `📝 تم تسجيل شكواك برقم ${code}${order ? ` على الطلب ${order.code}` : ''}. تقدر تتابعها من «شكاواي».`);
  return setThread(t, { complaint_id: cid, order_id: order?.id || t.order_id });
}

// ---------------- the AI employee ----------------
const ROLE_PROMPT = {
  sarah: 'إنتي سارة من خدمة العملاء: تجاوبي على الاستفسارات العامة وحالة الطلبات وطريقة استخدام التطبيق.',
  omar: 'إنت عمر من قسم الشكاوى وحل النزاعات: افهم المشكلة كويس واسأل عن التفاصيل الناقصة (رقم الطلب، ايش حصل بالضبط)، وراجع سجل الطلب في الحقائق (الأوقات والحالات والدفع)، واشرح بوضوح ما يظهر في السجل وما الخطوة الجاية. اعتذر بلطف عن أي تقصير ظاهر.',
  maryam: 'إنتي مريم من القسم المالي: اشرحي الأرصدة والكشوفات والدفعات والتحويلات من الحقائق فقط، بالأرقام كما هي.',
  noura: 'إنتي نورة من علاقات المتاجر: ساعدي المتجر في التشغيل (الطلبات، الحالة، ساعات العمل، القائمة) والتسجيل والمستندات ورسوم التسجيل.',
  khalid: 'إنت خالد من عمليات المناديب: ساعد المندوب في المهام والعروض والوردية والاعتماد والمستندات.',
  lian: 'إنتي ليان من التسويق: اشرحي باقات الإعلان والمساحات والحملات وحالتها وأدائها.',
};

export async function employeeReply(t, user, emp, text, diag = null) {
  if (!llmEnabled()) return null;
  const facts = safeCols(() => factsFor2(t, user, text)) || {};
  const others = DEPTS[t.role].filter((d) => d.emp !== emp || d.key !== t.dept).map((d) => `${d.key}=${d.label.replace(/^\S+\s/, '')}`).join('، ');
  const prompt = `${ROLE_PROMPT[emp] || ROLE_PROMPT.sarah}
إنت موظف في تطبيق «زول فود» وبتتكلم مع ${ROLE_AR[t.role]} داخل محادثة الدعم في التطبيق. القسم الحالي: ${deptLabel(t.role, t.dept) || 'الاستقبال'}.
اكتب بالعربي بلهجة سودانية مهذبة ومختصرة (حتى 6 أسطر). لا تكرر تقديم نفسك في كل رسالة. كمّل المحادثة بشكل طبيعي واسأل سؤال واحد واضح لو محتاج معلومة.
قواعد صارمة:
- استخدم فقط «الحقائق» أدناه. أي رقم أو مبلغ أو حالة أو وقت لازم يكون موجود فيها. ممنوع التخمين أو الاختراع.
- ممنوع تعد بفلوس أو تعويض أو خصم أو استرداد أو إلغاء غرامة أو إيقاف حساب — دي قرارات المدير. لو الشخص طالب بيها أو الحالة تستاهلها أو ما قدرت تحل المشكلة من الحقائق: escalate=true مع السبب، وقول إنك رفعت المحادثة للمدير.
- لو السؤال من اختصاص قسم تاني (${others}) حطّ transfer باسم القسم.
- لو المشكلة اتحلّت والشخص راضي: resolved=true.
- ممنوع روابط أو أرقام هواتف، وممنوع تطلب كلمة مرور أو رمز تحقق.
${STYLE}
- المحادثة دي بتدعم الصوت: ردودك بتتقرأ بصوت لما الشخص يشغّل «🔊 الردود بالصوت» أو يضغط 🔊 جنب أي رد، وفي زر «🎙️ محادثة صوتية» يتكلم فيه وإنت ترد بالصوت، وزر 🎤 يتكلم بدل الكتابة. ممنوع أبداً تقول إن المحادثة نصية بس أو إنه ما في صوت. لو طلب رد بالصوت: قول ليه إن ردودك حتتقرأ بالصوت من هسي، وكمّل خدمته عادي بجمل قصيرة وواضحة للسماع.
أعد JSON فقط: {"reply":"...","escalate":false,"reason":"","transfer":"","resolved":false}
الحقائق:
${JSON.stringify(facts).slice(0, 12000)}`;
  const history = q.all("SELECT sender, sender_name, body FROM chat_messages WHERE thread_id = ? AND sender != 'system' ORDER BY id DESC LIMIT 12", t.id).reverse()
    .map((m) => ({ role: m.sender === 'user' ? 'user' : 'assistant', content: m.body.slice(0, 600) }));
  if (history.length && history[history.length - 1].role === 'user') history.pop();
  try {
    const r = await chat({ employee: emp, messages: [{ role: 'system', content: prompt }, ...history, { role: 'user', content: String(text).slice(0, 1500) }], fast: true, timeoutMs: 14_000, maxTokens: 900, json: true });
    const out = parseJsonReply(r.message?.content);
    if (!out) throw new Error('رد غير مفهوم من النموذج');
    const codes = JSON.stringify(facts).match(/TW\d{6}/g) || [];
    const reply = safeAiReply(stripSign(out.reply), { appLink: 'https://tawseela.invalid', customer: { lastOrders: codes.map((code) => ({ code })) } });
    if (!reply) { if (diag) diag.why = `الرد اترفض في الفحص (رقم/رابط/رمز طلب): ${String(out.reply || '').slice(0, 200)}`; return null; }
    if (!out.escalate && promisesMoney(reply)) return { reply: null, escalate: true, reason: 'طلب يتعلق بمبلغ أو تعويض يحتاج قرار المدير' };
    const transfer = deptOf(t.role, String(out.transfer || '').trim()) ? String(out.transfer).trim() : '';
    return { reply, escalate: !!out.escalate, reason: String(out.reason || '').slice(0, 300), transfer: transfer !== t.dept ? transfer : '', resolved: !!out.resolved };
  } catch (e) { if (diag) diag.why = `خطأ: ${e.message}`; return null; }
}

// ---------------- reception: understand + route ----------------
const ROLE_ROUTES = {
  merchant: [[/(تسوي|كشف|رصيد|مستحق|دفع|حوال|عمول|فلوس|مبلغ)/, 'finance'], [/(اعلان|إعلان|ترويج|باق|بنر|مساح)/, 'ads'], [/(مستند|ترخيص|سجل تجاري|رسوم التسجيل|اعتماد|موافق)/, 'docs'], [/(شكو|نزاع|مشكل مع|مندوب|زبون|عميل)/, 'dispute'], [/(طلب|قائمه|منتج|مغلق|ساعات|فتح)/, 'store_ops']],
  courier: [[/(ارباح|أرباح|تسوي|كشف|كاش|فلوس|مستحق|دفع|محفظ)/, 'finance'], [/(شكو|نزاع|مشكل مع|زبون|عميل|متجر)/, 'dispute'], [/(مستند|رخص|اعتماد|حساب|مركب|لوح)/, 'account'], [/(مهم|عرض|عنوان|وردي|توصيل|طلب)/, 'delivery']],
  customer: [[/(دفع|حوال|تحويل|ايصال|إيصال|مخصوم|اترد|استرد|استرجاع|فلوس)/, 'payment']],
};
const INTENT_DEPT = { complaint: 'complaint', order: 'order', cancel: 'order', account: 'account', payment: 'payment', human: 'other' };
const FAQ = ['fee', 'cities', 'payment', 'howto', 'cancel', 'join', 'ads', 'open'];
const NUM_DEPT = { 1: 'order', 2: 'complaint', 5: 'account', 6: 'other' };

function classify(t, text) {
  const n = norm(text);
  if (t.role === 'customer' && NUM_DEPT[n]) return { dept: NUM_DEPT[n] };
  const intent = t.role === 'customer' ? smartIntent(text) : detectIntent(text);
  if (t.role === 'customer') {
    if (intent === 'complaint') return { dept: 'complaint' };
    if (FAQ.includes(intent) && intent !== 'payment') return { faq: intent };
    for (const [re, d] of ROLE_ROUTES.customer) if (re.test(n)) return { dept: d };
    if (intent && INTENT_DEPT[intent]) return { dept: INTENT_DEPT[intent] };
    if (storeIn(text)) return { faq: 'open' };
    return null;
  }
  if (intent === 'complaint') return { dept: 'dispute' };
  for (const [re, d] of ROLE_ROUTES[t.role]) if (re.test(n)) return { dept: d };
  return null;
}

/** Move the case to a department and let its employee talk at once. */
async function transfer(t, user, dept, text, { announce = true } = {}) {
  const d = deptOf(t.role, dept);
  if (!d) return t;
  const changed = t.dept !== dept || t.stage !== 'dept';
  t = setThread(t, { stage: 'dept', dept, assignee: d.emp });
  if (announce && changed) sys(t, `↪️ تم تحويلك إلى ${deptLabel(t.role, dept)} — ${EMP[d.emp].avatar} ${EMP[d.emp].name} (${EMP[d.emp].title}) معاك الآن.`);
  if (dept === 'complaint') t = ensureComplaint(t, user, text);
  if (changed) record(t, 'sarah', `حوّلت ${ROLE_AR[t.role]} (${t.code}) إلى ${deptLabel(t.role, dept)} — ${EMP[d.emp].name}: ${String(text).slice(0, 160)}`);
  return deptTurn(t, user, text);
}

const ROLE_PARTY = { customer: 'customer', merchant: 'store', courier: 'courier' };
const COURIER_WORDS = /(مندوب|المندوب|الدليفري|دليفري|السواق|سائق|الموصل|الكابتن)/;
const STORE_WORDS = /(مطعم|المطعم|المتجر|متجر|الصيدليه|صيدليه|السوبر|المحل|الاكل|الطعام|الوجبه|ناقص|بارد)/;
const CUSTOMER_WORDS = /(عميل|العميل|الزبون|زبون|الزول|صاحب الطلب)/;
const PAID_WORDS = /(حولت|حوّلت|دفعت|حولنا|التحويل|ايصال|إيصال|رقم العمليه|خصم من حسابي|اتخصم|ما اتاكد|ما اتأكد|ما اكدو|ما أكدو|لسه معلق)/;
/** The order the person is talking about: a TW code in the text, a given id, or the conversation's order. */
function orderFor(t, user, text, id = null) {
  const col = { customer: 'o.customer_id = ?', courier: 'o.courier_id = ?', merchant: 'o.store_id IN (SELECT id FROM stores WHERE owner_id = ?)' }[t.role];
  const m = /\bTW\s?(\d{6})\b/i.exec(String(text || ''));
  if (id) return q.get(`SELECT o.* FROM orders o WHERE o.id = ? AND ${col}`, id, user.id);
  if (m) return q.get(`SELECT o.* FROM orders o WHERE o.code = ? AND ${col}`, `TW${m[1]}`, user.id);
  return t.order_id ? q.get(`SELECT o.* FROM orders o WHERE o.id = ? AND ${col}`, t.order_id, user.id) : null;
}
const claimOf = (t, text) => q.all("SELECT body FROM chat_messages WHERE thread_id = ? AND sender = 'user' ORDER BY id DESC LIMIT 3", t.id).reverse().map((x) => x.body)
  .filter((b) => b.length > 3 && !/^[⚠️🧾💳👤💬🏪🛵⚖️📣📄💰]/u.test(b)).join(' — ') || text;

/** One turn of the department employee. */
async function deptTurn(t, user, text, depth = 0) {
  if (t.dept === 'complaint' && !t.complaint_id) t = ensureComplaint(t, user, text); // picked «شكوى» first, described it now
  if (t.dept === 'complaint' && t.role === 'customer' && t.complaint_id) {
    // a complaint about an order → Omar opens a mediation case with the right party at once
    let cmp = q.get('SELECT * FROM complaints WHERE id = ?', t.complaint_id);
    const ord = !cmp.order_id && orderFor(t, user, text);
    if (ord) { q.run('UPDATE complaints SET order_id = ?, store_id = ?, courier_id = ? WHERE id = ?', ord.id, ord.store_id, ord.courier_id, cmp.id); t = setThread(t, { order_id: ord.id }); cmp = q.get('SELECT * FROM complaints WHERE id = ?', cmp.id); }
    if (cmp.order_id && !q.get('SELECT 1 FROM dispute_cases WHERE complaint_id = ?', cmp.id)) {
      const claim = claimOf(t, text) || cmp.body;
      const o = q.get('SELECT * FROM orders WHERE id = ?', cmp.order_id);
      const kind = o.courier_id && COURIER_WORDS.test(norm(claim)) && !STORE_WORDS.test(norm(claim)) ? 'customer_courier' : 'customer_store';
      if (openCase({ complaintId: cmp.id, orderId: cmp.order_id, customerId: user.id, kind, claim, customerThreadId: t.id })) return setThread(t, { fails: 0 });
    }
  }
  // customer: «I paid but the store did not confirm» → Maryam asks the store to check its bank account
  if (t.dept === 'payment' && t.role === 'customer' && PAID_WORDS.test(norm(text))) {
    const o = orderFor(t, user, text);
    if (o && o.payment_method === 'direct_store' && o.payment_status !== 'confirmed' && !['CANCELLED', 'REJECTED'].includes(o.status)
      && openCase({ orderId: o.id, customerId: user.id, kind: 'customer_store_payment', claim: claimOf(t, text), customerThreadId: t.id })) return setThread(t, { fails: 0 });
  }
  // store / courier dispute about an order → the right mediator opens a case with the other party
  if (t.dept === 'dispute' && (t.role === 'merchant' || t.role === 'courier')) {
    const o = orderFor(t, user, text);
    if (o) {
      const me = ROLE_PARTY[t.role], n = norm(text);
      const options = ['customer', 'store', 'courier'].filter((r) => r !== me && (r !== 'courier' || o.courier_id));
      const hits = options.filter((r) => ({ customer: CUSTOMER_WORDS, store: STORE_WORDS, courier: COURIER_WORDS })[r].test(n));
      if (hits.length === 1) {
        if (openCase({ orderId: o.id, complainantUserId: user.id, kind: kindOf(me, hits[0]), claim: claimOf(t, text), customerThreadId: t.id })) return setThread(t, { fails: 0, order_id: o.id });
      } else {
        t = setThread(t, { order_id: o.id });
        say(t, t.assignee, `الشكوى على الطلب ${o.code} — ضد منو بالضبط؟`, { choices: options.map((r) => ({ id: `against:${r}:${o.id}`, label: { customer: '👤 على العميل', store: '🏪 على المتجر', courier: '🛵 على المندوب' }[r] })) });
        return t;
      }
    }
  }
  const emp = t.assignee;
  const r = await employeeReply(t, user, emp, text);
  if (!r) {
    t = setThread(t, { fails: t.fails + 1 });
    if (!llmEnabled() || t.fails >= 2) return escalate(t, `تعذّر على ${EMP[emp]?.name || 'الموظف'} الرد آلياً — ${String(text).slice(0, 150)}`, emp);
    say(t, emp, 'عشان أساعدك صاح، اكتب لي التفاصيل في رسالة واحدة (رقم الطلب لو موجود، وايش حصل بالضبط) 🙏');
    return t;
  }
  if (r.transfer && depth < 1) {
    if (r.reply) say(t, emp, r.reply);
    return transfer(t, user, r.transfer, text).then((x) => x);
  }
  if (r.reply) say(t, emp, r.reply, r.resolved ? { choices: [{ id: 'resolved', label: '✅ تم حل مشكلتي' }, { id: 'more', label: 'عندي سؤال تاني' }] } : null);
  if (r.escalate) return escalate(t, r.reason || `طلب يحتاج قرار المدير — ${String(text).slice(0, 150)}`, emp);
  if (t.complaint_id) q.run("UPDATE complaints SET status = CASE WHEN status = 'open' THEN 'investigating' ELSE status END, updated_at = datetime('now') WHERE id = ?", t.complaint_id);
  return setThread(t, { fails: 0 });
}

async function receptionTurn(t, user, text) {
  const c = classify(t, text);
  if (c?.dept) return transfer(t, user, c.dept, text);
  if (c?.faq && t.role === 'customer') {
    const a = stripSign(instant(c.faq, `app:${user.id}`, user, [user], text) || '').replace(/اكتب 2/g, 'اختار «شكوى»').replace(/اكتب 6[^.\n]*/g, 'اختار القسم المختص من الأزرار');
    if (a) { say(t, 'sarah', a, { choices: [{ id: 'resolved', label: '✅ تمام، شكراً' }, ...DEPTS.customer.slice(0, 3).map((d) => ({ id: `dept:${d.key}`, label: d.label }))] }); return t; }
  }
  // Not recognised: Sarah (AI) answers from facts or tells us the department.
  if (llmEnabled()) {
    const r = await employeeReply({ ...t, dept: null }, user, 'sarah', text);
    if (r?.transfer) return transfer(t, user, r.transfer, text);
    if (r?.escalate) { if (r.reply) say(t, 'sarah', r.reply); return escalate(t, r.reason || String(text).slice(0, 150), 'sarah'); }
    if (r?.reply) { say(t, 'sarah', r.reply, { choices: DEPTS[t.role].map((d) => ({ id: `dept:${d.key}`, label: d.label })) }); return t; }
  }
  const m = menuFor(t, '');
  say(t, 'sarah', 'عشان أوصلك للموظف المختص بسرعة، اختار القسم المناسب لطلبك 👇', m.meta);
  return t;
}

// ---------------- public API ----------------
const queues = new Map(); // one turn at a time per thread
function enqueue(threadId, fn) {
  const prev = queues.get(threadId) || Promise.resolve();
  const next = prev.then(fn, fn).catch((e) => console.error('[appchat] turn failed', e)).finally(() => { if (queues.get(threadId) === next) queues.delete(threadId); });
  queues.set(threadId, next);
  return next;
}
const tooMany = (userId) => q.get("SELECT COUNT(*) AS n FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id WHERE t.user_id = ? AND m.sender = 'user' AND julianday(m.created_at) > julianday('now','-1 minute')", userId).n >= 10
  || q.get("SELECT COUNT(*) AS n FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id WHERE t.user_id = ? AND m.sender = 'user' AND julianday(m.created_at) > julianday('now','-1 day')", userId).n >= 200;

/**
 * The person sends a message or taps a choice. Stores it at once and lets the team answer in the background.
 * Returns the thread (the answer arrives through the 'chat' event / polling).
 */
export function sendFromUser(user, { text = '', choice = '', orderId = null } = {}) {
  let t = openThread(user, { orderId });
  if (!t) throw new HttpError(403, 'المحادثة متاحة للعملاء والمتاجر والمناديب');
  if (tooMany(user.id)) throw new HttpError(429, 'رسائل كثيرة في وقت قصير — انتظر دقيقة ثم أكمل');
  const body = String(text || '').trim().slice(0, 1500);
  if (!body && !choice) return t;

  if (/^(case|remedy):/.test(choice || '')) { handleChoice(user, choice); return reload(t.id); }
  const against = /^against:(customer|store|courier):(\d+)$/.exec(choice || '');
  if (against) {
    const target = against[1], ord = orderFor(t, user, '', Number(against[2]));
    addMsg(t, 'user', `${{ customer: '👤 على العميل', store: '🏪 على المتجر', courier: '🛵 على المندوب' }[target]}`);
    if (!ord) { say(t, t.assignee, 'ما لقيت الطلب ده في حسابك 🙏 اكتب رقم الطلب (يبدأ بـ TW).'); return reload(t.id); }
    const claim = q.all("SELECT body FROM chat_messages WHERE thread_id = ? AND sender = 'user' ORDER BY id DESC LIMIT 4", t.id).reverse().map((x) => x.body).filter((b) => b.length > 8 && !/^[⚠️🧾💳👤💬🏪🛵⚖️📣📄💰]/u.test(b)).join(' — ');
    const c = openCase({ orderId: ord.id, complainantUserId: user.id, kind: kindOf(ROLE_PARTY[t.role], target), claim: claim || 'شكوى بدون تفاصيل', customerThreadId: t.id });
    if (!c) say(t, t.assignee, `الطلب ${ord.code} ما فيه ${target === 'courier' ? 'مندوب' : 'طرف'} نقدر نفتح معاه قضية. اكتب لي التفاصيل وأنا أحولها للمدير.`);
    return reload(t.id);
  }
  if (choice === 'resolved') {
    addMsg(t, 'user', '✅ تم حل مشكلتي');
    if (q.get("SELECT 1 FROM dispute_cases WHERE (customer_thread_id = ? OR store_thread_id = ?) AND status NOT IN ('resolved','closed')", t.id, t.id)) {
      say(t, t.assignee, 'في قضية لسه مفتوحة في المحادثة دي — حأقفلها أول ما تنتهي إجراءاتها 🙏');
      return reload(t.id);
    }
    archiveThread(t, '✅ أُغلقت محادثتك السابقة — سعدنا بخدمتك 🌷', { rate: true });
    return reload(t.id);
  }
  if (choice === 'manager') {
    addMsg(t, 'user', '🧑🏾‍💼 أريد التحدث مع الإدارة');
    if (t.stage === 'manager' && t.human_level !== 'desk') { sys(t, 'محادثتك عند الإدارة الآن، وحيرد عليك هنا.'); return t; }
    // already with the human employee of the department → up to the management; otherwise to that human employee
    if (t.stage === 'manager') return escalate(t, `${ROLE_AR[t.role]} طلب التحدث مع الإدارة بعد ${firstName(deskStaff(t)?.name)}${t.dept ? ` (${deptLabel(t.role, t.dept)})` : ''}`, null, { management: true });
    return escalate(t, `${ROLE_AR[t.role]} طلب التحدث مع الإدارة${t.dept ? ` (${deptLabel(t.role, t.dept)})` : ''}`, t.assignee);
  }
  if (choice === 'more') { addMsg(t, 'user', 'عندي سؤال تاني'); say(t, t.assignee, 'اتفضل، اكتب سؤالك 🙂'); return t; }
  const dchoice = /^dept:([a-z_]+)$/.exec(choice || '');
  if (dchoice && deptOf(t.role, dchoice[1])) {
    const d = deptOf(t.role, dchoice[1]);
    addMsg(t, 'user', d.label);
    t = setThread(t, { stage: 'dept', dept: d.key, assignee: d.emp, pending: 0 });
    sys(t, `↪️ تم تحويلك إلى ${deptLabel(t.role, d.key)} — ${EMP[d.emp].avatar} ${EMP[d.emp].name} (${EMP[d.emp].title}) معاك الآن.`);
    say(t, d.emp, `أهلاً، معاك ${EMP[d.emp].name} من ${EMP[d.emp].title}. ${d.key === 'complaint' || d.key === 'dispute' ? 'آسفين على أي إزعاج 🙏 احكي لي المشكلة بالتفصيل، ورقم الطلب (يبدأ بـ TW) لو موجود.' : `كيف أقدر أساعدك؟ (${d.hint})`}`);
    return t;
  }
  if (!body) return t;
  addMsg(t, 'user', body);
  // An open dispute case takes the words it is waiting for (store explanation / transfer reference / customer notes).
  if (partyText(user, t, body)) return reload(t.id);
  if (t.stage === 'manager') {
    // a human handles it: remind the managers if nobody answered for 5 minutes
    if (!t.manager_alerted_at || Date.now() - Date.parse(`${t.manager_alerted_at.replace(' ', 'T')}Z`) > 5 * 60e3) {
      setThread(t, { manager_alerted_at: now() });
      alertManagers(t, `💬 رسالة جديدة في محادثة ${t.human_level === 'desk' ? 'محوّلة ليك' : 'عند الإدارة'} — ${ROLE_AR[t.role]}`, `${t.code}: ${body.slice(0, 120)}`);
    }
    return t;
  }
  t = setThread(t, { pending: 1 });
  ping(t);
  enqueue(t.id, async () => {
    let cur = reload(t.id);
    try { cur = cur.stage === 'dept' ? await deptTurn(cur, user, body) : await receptionTurn(cur, user, body); }
    finally { const f = reload(t.id); if (f) { setThread(f, { pending: 0 }); ping(f); } }
  });
  return reload(t.id);
}

export function rateThread(user, threadId, stars) {
  const t = q.get('SELECT * FROM chat_threads WHERE id = ? AND user_id = ?', threadId, user.id);
  if (!t) return null;
  const n = Math.max(1, Math.min(5, stars));
  q.run('UPDATE chat_threads SET rating = ? WHERE id = ?', n, t.id);
  const cur = openThread(user);
  if (cur) say(cur, 'sarah', `شكراً على تقييمك ${'⭐'.repeat(n)} 🌷 كيف أقدر أساعدك؟`, { choices: DEPTS[cur.role].map((d) => ({ id: `dept:${d.key}`, label: d.label })) });
  return cur;
}

const msgView = (m) => { const meta = m.meta ? JSON.parse(m.meta) : null; return { id: m.id, sender: m.sender, key: m.sender_key, name: m.sender_name, body: m.body, at: m.created_at, meta,
  avatar: m.sender === 'ai' ? EMP[m.sender_key]?.avatar : m.sender === 'staff' ? (meta?.desk ? '🙋🏾' : MANAGER.avatar) : null,
  title: m.sender === 'ai' ? EMP[m.sender_key]?.title : m.sender === 'staff' ? (meta?.title || MANAGER.title) : null }; };
const withWhom = (t) => {
  if (t.stage !== 'manager') return EMP[t.assignee] || EMP.sarah;
  const d = t.human_level === 'desk' ? deskStaff(t) : null;
  return d ? { name: firstName(d.name), title: EMP[t.assignee]?.title || 'الموظف المختص', avatar: '🙋🏾' } : MANAGER;
};
export function threadView(t, { forStaff = false, after = 0 } = {}) {
  if (!t) return null;
  const emp = withWhom(t);
  const user = q.get('SELECT id, name, phone, role FROM users WHERE id = ?', t.user_id);
  return {
    id: t.id, code: t.code, role: t.role, roleAr: ROLE_AR[t.role], stage: t.stage, stageAr: t.stage === 'manager' ? (t.human_level === 'desk' ? 'لدى الموظف المختص' : 'لدى الإدارة') : STAGE_AR[t.stage], dept: t.dept, deptAr: deptLabel(t.role, t.dept),
    atDesk: t.stage === 'manager' && t.human_level === 'desk',
    with: { name: emp.name, title: emp.title, avatar: emp.avatar }, pending: !!t.pending, rating: t.rating, createdAt: t.created_at, lastAt: t.last_msg_at,
    order: t.order_id ? q.get('SELECT id, code, status FROM orders WHERE id = ?', t.order_id) : null,
    complaint: t.complaint_id ? q.get('SELECT id, code, status FROM complaints WHERE id = ?', t.complaint_id) : null,
    escalationReason: forStaff ? t.escalation_reason : undefined, unreadStaff: forStaff ? t.unread_staff : undefined,
    level: forStaff ? t.human_level || null : undefined, desk: forStaff ? deskStaff(t) : undefined, aiEmployee: forStaff ? EMP[t.assignee]?.name : undefined,
    user: forStaff ? user : undefined,
    store: forStaff && t.role === 'merchant' ? q.get('SELECT id, name FROM stores WHERE owner_id = ? LIMIT 1', t.user_id) : undefined,
    depts: forStaff ? DEPTS[t.role].map((d) => ({ key: d.key, label: d.label, emp: EMP[d.emp].name })) : DEPTS[t.role].map((d) => ({ id: `dept:${d.key}`, label: d.label })),
    messages: q.all('SELECT * FROM chat_messages WHERE thread_id = ? AND id > ? ORDER BY id LIMIT 300', t.id, after).map(msgView),
  };
}
export function myThread(user, { after = 0 } = {}) {
  // archived conversations are never shown to the person again — only the management sees them
  const t = q.get("SELECT * FROM chat_threads WHERE user_id = ? AND stage != 'closed' ORDER BY (stage = 'manager') DESC, last_msg_at DESC, id DESC LIMIT 1", user.id);
  if (t && t.unread_user) q.run('UPDATE chat_threads SET unread_user = 0 WHERE id = ?', t.id);
  return threadView(t, { after });
}
export const unreadFor = (userId) => q.get("SELECT COALESCE(SUM(unread_user),0) AS n FROM chat_threads WHERE user_id = ? AND stage != 'closed'", userId).n;

// ---------------- archiving: a closed conversation is never continued ----------------
const rateChoices = (threadId) => [5, 4, 3, 2, 1].map((n) => ({ id: `rate:${n}:${threadId}`, label: '⭐'.repeat(n) }));
/**
 * Close (archive) a conversation for its owner and start a fresh one at once, carrying a short summary of how the
 * previous one ended. The archived one is visible to the management only; a new message never goes back to it.
 */
export function archiveThread(t, summary, { rate = false } = {}) {
  t = reload(t.id);
  if (!t || t.stage === 'closed') return null;
  q.run("UPDATE chat_threads SET stage = 'closed', closed_at = datetime('now'), pending = 0, unread_staff = 0, unread_user = 0 WHERE id = ?", t.id);
  addMsg(t, 'system', '🗄️ أُغلقت هذه المحادثة وأُرشفت.');
  ping(t);
  const u = q.get('SELECT * FROM users WHERE id = ?', t.user_id);
  const others = q.get("SELECT id FROM chat_threads WHERE user_id = ? AND stage != 'closed' LIMIT 1", u.id);
  if (others) { // already has an open conversation: just tell it
    sys(reload(others.id), `${summary}`);
    return reload(others.id);
  }
  const text = `${summary}\n\n${rate ? 'قيّم خدمتنا في المحادثة السابقة ⭐ أو اكتب طلبك الجديد مباشرة.' : 'دي محادثة جديدة — لو عندك أي طلب تاني اكتب لي هنا، أو اختار القسم 👇'}`;
  const fresh = openThread(u, { greet: { text, meta: { choices: rate ? rateChoices(t.id) : DEPTS[t.role].map((d) => ({ id: `dept:${d.key}`, label: d.label })) } } });
  ping(fresh);
  return fresh;
}
/** Management only: bring an archived conversation back (the person's empty fresh one is archived instead). */
export function reopenThread(staff, id, note = '🔓 أعادت الإدارة فتح هذه المحادثة.') {
  let t = reload(id);
  if (!t || t.stage !== 'closed') return t;
  for (const f of q.all("SELECT * FROM chat_threads WHERE user_id = ? AND stage != 'closed' AND id != ?", t.user_id, t.id)) {
    const hasUser = q.get("SELECT 1 FROM chat_messages WHERE thread_id = ? AND sender = 'user' LIMIT 1", f.id);
    if (!hasUser) q.run("UPDATE chat_threads SET stage = 'closed', closed_at = datetime('now') WHERE id = ?", f.id);
  }
  t = setThread(t, { stage: 'manager', closed_at: null, staff_id: staff?.id || t.staff_id, unread_staff: 0 });
  sys(t, note);
  notify(t.user_id, '🔓 الإدارة أعادت فتح محادثتك', 'افتح «تواصل مع الموظفين»', t.role === 'customer' ? '#/chat' : '#/support');
  return reload(t.id);
}

/**
 * A team member writes to a person in their support conversation (opened if needed), e.g. Maryam about a disputed
 * statement. With `escalate`, the conversation is also put in front of the manager.
 */
export function teamNote(userId, emp, body, { dept = 'finance', escalate = null, choices = null } = {}) {
  const u = q.get('SELECT * FROM users WHERE id = ?', userId);
  if (!u || !roleOf(u)) return null;
  let t = openThread(u);
  if (t.stage !== 'manager') t = setThread(t, { stage: 'dept', dept, assignee: emp });
  say(t, emp, body, choices ? { choices } : null);
  notify(u.id, `💬 رسالة من ${EMP[emp]?.name || 'فريق زول فود'}`, String(body).slice(0, 100), u.role === 'customer' ? '#/chat' : '#/support');
  if (escalate) {
    const desk = pickDesk(t, emp);
    t = setThread(reload(t.id), { stage: 'manager', escalated_at: now(), escalation_reason: String(escalate).slice(0, 300), manager_alerted_at: now(), unread_staff: 1,
      human_level: desk ? 'desk' : 'management', ...(desk ? { desk_staff_id: desk.id } : {}) });
    alertManagers(t, `🧑🏾‍💼 ${String(escalate).slice(0, 60)}`, `${ROLE_AR[t.role]}: ${u.name}`);
  }
  return t;
}

// ---------------- staff (manager) side ----------------
/** A staff member (not the owner) sees only the conversations handed to their desk. */
export const staffSees = (staff, t) => staff.role === 'super_admin' || (t && t.desk_staff_id === staff.id);
export function listThreads({ stage = 'manager', role = '', viewer = null } = {}) {
  const where = [], p = [];
  if (viewer && viewer.role !== 'super_admin') { where.push('t.desk_staff_id = ?'); p.push(viewer.id); }
  if (stage === 'open') where.push("t.stage != 'closed'"); else if (stage && stage !== 'all') { where.push('t.stage = ?'); p.push(stage); }
  if (role) { where.push('t.role = ?'); p.push(role); }
  return q.all(`SELECT t.*, u.name AS user_name, u.phone AS user_phone, (SELECT body FROM chat_messages m WHERE m.thread_id = t.id ORDER BY id DESC LIMIT 1) AS last_body
    FROM chat_threads t JOIN users u ON u.id = t.user_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.last_msg_at DESC LIMIT 200`, ...p)
    .map((t) => ({ id: t.id, code: t.code, role: t.role, roleAr: ROLE_AR[t.role], stage: t.stage, stageAr: t.stage === 'manager' ? (t.human_level === 'desk' ? 'لدى الموظف المختص' : 'لدى الإدارة') : STAGE_AR[t.stage], level: t.human_level, deptAr: deptLabel(t.role, t.dept), assignee: withWhom(t).name,
      userName: t.user_name, userPhone: t.user_phone, last: String(t.last_body || '').slice(0, 120), lastAt: t.last_msg_at, unread: t.unread_staff, reason: t.escalation_reason, rating: t.rating }));
}
export const chatCounts = (viewer = null) => (viewer && viewer.role !== 'super_admin'
  ? Object.fromEntries(q.all('SELECT stage, COUNT(*) AS n FROM chat_threads WHERE desk_staff_id = ? GROUP BY stage', viewer.id).map((x) => [x.stage, x.n]))
  : Object.fromEntries(q.all('SELECT stage, COUNT(*) AS n FROM chat_threads GROUP BY stage').map((x) => [x.stage, x.n])));
export const managerWaiting = (viewer = null) => (viewer && viewer.role !== 'super_admin'
  ? q.get("SELECT COUNT(*) AS n FROM chat_threads WHERE stage = 'manager' AND desk_staff_id = ? AND human_level = 'desk'", viewer.id).n
  : q.get("SELECT COUNT(*) AS n FROM chat_threads WHERE stage = 'manager'").n);

export function staffThread(id) {
  const t = reload(id);
  if (t?.unread_staff) q.run('UPDATE chat_threads SET unread_staff = 0 WHERE id = ?', t.id);
  return threadView(t, { forStaff: true });
}
export function staffReply(staff, id, text) {
  let t = reload(id);
  if (!t) return null;
  const isDesk = staff.role !== 'super_admin';
  if (t.stage !== 'manager') t = setThread(t, { stage: 'manager', escalated_at: t.escalated_at || now(), escalation_reason: t.escalation_reason || (isDesk ? 'تدخّل الموظف المختص' : 'تدخّل الإدارة'), human_level: isDesk ? 'desk' : 'management', ...(isDesk ? { desk_staff_id: staff.id } : {}) });
  const title = isDesk ? EMP[t.assignee]?.title || 'الموظف المختص' : MANAGER.title;
  addMsg(t, 'staff', String(text).trim().slice(0, 2000), { key: `u${staff.id}`, name: isDesk ? firstName(staff.name) : 'المدير', meta: isDesk ? { desk: true, title } : null });
  t = setThread(t, { staff_id: staff.id, unread_staff: 0, manager_alerted_at: now() });
  notify(t.user_id, `💬 رد من ${isDesk ? firstName(staff.name) : 'الإدارة'} على محادثتك`, String(text).slice(0, 120), t.role === 'customer' ? '#/chat' : '#/support');
  return threadView(t, { forStaff: true });
}
/** Manager hands the case back to a department's AI employee, or closes it. */
export function staffAction(staff, id, action, dept = '') {
  let t = reload(id);
  if (!t) return null;
  if (action === 'close') {
    archiveThread(t, `✅ أغلقت الإدارة محادثتك السابقة (${t.code}).`, { rate: true });
    t = reload(t.id);
  } else if (action === 'reopen') {
    t = reopenThread(staff, t.id);
  } else if (action === 'to_management') {
    if (t.stage === 'closed') return threadView(t, { forStaff: true });
    t = escalate(t, `${firstName(staff.name)} رفع المحادثة للإدارة`, null, { management: true });
  } else if (action === 'handback') {
    if (t.stage === 'closed') return threadView(t, { forStaff: true });
    const d = deptOf(t.role, dept) || deptOf(t.role, t.dept) || DEPTS[t.role][0];
    t = setThread(t, { stage: 'dept', dept: d.key, assignee: d.emp, fails: 0, unread_staff: 0 });
    sys(t, `↪️ رجّع المدير محادثتك إلى ${deptLabel(t.role, d.key)} — ${EMP[d.emp].avatar} ${EMP[d.emp].name} معاك.`);
  }
  return threadView(t, { forStaff: true });
}

/** Cases at the manager for 15+ minutes with no staff reply alert the owner once more (worker, every 20 s). */
export function chatSla() {
  const late = q.all("SELECT * FROM chat_threads WHERE stage = 'manager' AND unread_staff > 0 AND (julianday('now') - julianday(manager_alerted_at)) * 1440 >= 15 LIMIT 20");
  for (const t of late) {
    q.run("UPDATE chat_threads SET manager_alerted_at = datetime('now') WHERE id = ?", t.id);
    const desk = t.human_level === 'desk' ? deskStaff(t) : null;
    if (desk) notify(desk.id, `⏰ محادثة ${t.code} بانتظار ردك منذ 15 دقيقة`, String(t.escalation_reason || '').slice(0, 120), `#/chats/${t.id}`);
    // the management always hears about a person left waiting — with the name of the employee it waits for
    for (const o of owners()) notify(o.id, `⏰ محادثة ${t.code} بانتظار ${desk ? `رد ${firstName(desk.name)}` : 'ردك'} منذ 15 دقيقة`, String(t.escalation_reason || '').slice(0, 120), `#/chats/${t.id}`);
  }
  return late.length;
}
export const _test = { classify, queues };
