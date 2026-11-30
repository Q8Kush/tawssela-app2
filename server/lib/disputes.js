// Dispute cases — Omar mediates between the customer and the store (owner's choice: option 1, shuttle mediation;
// option 2, a joint room, is ready for the manager to open when needed).
//
//   customer complaint (chat or form) → Omar opens a case with the store (30-min deadline, reminder, then manager)
//   store: «نعترف بالخطأ» → chooses the remedy  |  «عندنا توضيح» / «نرفض الشكوى» → writes its explanation
//   remedy (owner's policy):  refund  — only when the order never arrived or was totally damaged (store transfers back
//                                         the full amount and writes the transfer reference)
//                             replace — the store prepares a replacement or the missing items, at its cost
//   customer confirms the remedy → case resolved + a personal 10% coupon from Tawseela (gift from the owners)
//   customer not convinced / remedy not received / store silent → the manager decides (or opens the joint room)
//   repeated proven faults (owner's option D): each counts as a 1-star rating; 2 in 30 days → written warning;
//   3+ → the manager is asked to decide on a temporary suspension (an AI never suspends a store).
import crypto from 'node:crypto';
import { q, tx } from '../db.js';
import { notify, publish } from './events.js';
import { openThread, addMsg, say, sys, setThread, reload, alertManagers } from './appchat.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';

const STORE_DEADLINE_MIN = 30;
const COUPON_PCT = 10;
const COUPON_DAYS = 30;
export const CASE_STATUS_AR = {
  awaiting_store: 'بانتظار رد المتجر', awaiting_store_note: 'بانتظار توضيح المتجر', awaiting_remedy: 'المتجر يختار الحل',
  remedy_in_progress: 'المتجر ينفّذ الحل', awaiting_refund_ref: 'بانتظار رقم تحويل الاسترداد', awaiting_customer: 'بانتظار رد العميل',
  awaiting_customer_confirm: 'بانتظار تأكيد العميل', awaiting_manager: 'عند المدير', resolved: 'محلولة', closed: 'مغلقة',
};
const REMEDY_AR = { refund: 'إرجاع المبلغ كاملاً للعميل', replace: 'تجهيز طلب بديل / إرسال الأصناف الناقصة' };
const ACTIVE = ['awaiting_store', 'awaiting_store_note', 'awaiting_remedy', 'remedy_in_progress', 'awaiting_refund_ref', 'awaiting_customer', 'awaiting_customer_confirm', 'awaiting_manager'];
const NOT_ARRIVED_OR_RUINED = /(تالف|تلفان|خربان|فاسد|مسكوب|اتكب|ما وصل|ماوصل|ما جاني|ماجاني|لم يصل|ما استلمت|مااستلمت|لم استلم|لم أستلم|ما ينفع|غير صالح|ما بتاكل|ما بنأكل|معفن|ريحته)/;
const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const plusMin = (m) => new Date(Date.now() + m * 60e3).toISOString().replace('T', ' ').slice(0, 19);

const get = (id) => q.get('SELECT * FROM dispute_cases WHERE id = ?', id);
function upd(c, fields, logLine) {
  const log = JSON.parse(c.log || '[]');
  if (logLine) log.push({ at: nowSql(), ...logLine });
  const f = { ...fields, log: JSON.stringify(log.slice(-60)), updated_at: nowSql() };
  const keys = Object.keys(f);
  q.run(`UPDATE dispute_cases SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => f[k]), c.id);
  publish('admin', 'chat', { caseId: c.id });
  return get(c.id);
}
const ctx = (c) => ({
  order: q.get('SELECT * FROM orders WHERE id = ?', c.order_id),
  store: q.get('SELECT * FROM stores WHERE id = ?', c.store_id),
  customer: q.get('SELECT * FROM users WHERE id = ?', c.customer_id),
  cThread: c.customer_thread_id ? reload(c.customer_thread_id) : null,
  sThread: c.store_thread_id ? reload(c.store_thread_id) : null,
});
const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const choice = (id, label) => ({ id, label });
// The store's support thread (re-opened if the owner closed it).
function storeThread(c) {
  let t = c.store_thread_id ? reload(c.store_thread_id) : null;
  if (!t || t.stage === 'closed') {
    const owner = q.get('SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', c.store_id);
    t = openThread(owner);
    q.run('UPDATE dispute_cases SET store_thread_id = ? WHERE id = ?', t.id, c.id);
  }
  return setThread(t, { stage: 'dept', dept: 'dispute', assignee: 'omar' });
}
function custThread(c) {
  let t = c.customer_thread_id ? reload(c.customer_thread_id) : null;
  if (!t || t.stage === 'closed') {
    t = openThread(q.get('SELECT * FROM users WHERE id = ?', c.customer_id), { orderId: c.order_id });
    q.run('UPDATE dispute_cases SET customer_thread_id = ? WHERE id = ?', t.id, c.id);
  }
  if (t.stage !== 'manager') t = setThread(t, { stage: 'dept', dept: 'complaint', assignee: 'omar' });
  return t;
}
const toCustomer = (c, body, meta) => say(custThread(c), 'omar', body, meta);
const toStore = (c, body, meta) => { const t = storeThread(c); say(t, 'omar', body, meta); const o = q.get('SELECT owner_id FROM stores WHERE id = ?', c.store_id); if (o) notify(o.owner_id, `⚖️ قضية شكوى على متجرك — ${c.code}`, 'افتح «تواصل مع الموظفين» للرد', '#/support'); };

function officeRecord(c, summary) {
  try {
    const id = createTask({ title: `قضية ${c.code}`, description: summary, assignee: 'omar', requestedBy: 'system', kind: 'dispute_case', refs: { case: c.code, orderId: c.order_id }, source: 'app_chat' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: 'omar', kind: 'text', body: summary });
    setTaskStatus(id, 'completed', { result: { summary } });
  } catch (e) { console.warn('[disputes] record', e.message); }
}

// ---------------- opening ----------------
/**
 * Open a mediation case for a customer complaint about an order (from the chat or the complaint form).
 * Returns the case, or null when there is nothing to mediate (no order/store, or a case already runs).
 */
export function openCase({ complaintId = null, orderId, customerId, claim, customerThreadId = null }) {
  const order = q.get('SELECT * FROM orders WHERE id = ? AND customer_id = ?', orderId, customerId);
  if (!order?.store_id) return null;
  const existing = q.get(`SELECT * FROM dispute_cases WHERE order_id = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`, order.id, ...ACTIVE);
  if (existing) return existing;
  const code = `DSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const eligible = order.status !== 'DELIVERED' || NOT_ARRIVED_OR_RUINED.test(String(claim || '').replace(/[أإآ]/g, 'ا')) ? 1 : 0;
  const id = Number(q.run(`INSERT INTO dispute_cases(code, complaint_id, order_id, customer_id, store_id, customer_thread_id, claim, refund_eligible, deadline_at, log)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, code, complaintId, order.id, customerId, order.store_id, customerThreadId, String(claim || '').slice(0, 1500), eligible, plusMin(STORE_DEADLINE_MIN),
    JSON.stringify([{ at: nowSql(), who: 'customer', what: 'claim', text: String(claim || '').slice(0, 400) }])).lastInsertRowid);
  let c = get(id);
  const { store } = ctx(c);
  const items = q.all('SELECT name, qty FROM order_items WHERE order_id = ?', order.id).map((i) => `${i.qty}× ${i.name}`).join('، ');
  toStore(c, `السلام عليكم، معاكم عمر من قسم الشكاوى وحل النزاعات ⚖️
وصلتنا شكوى من عميل على الطلب ${order.code} (${items || '—'}) بتاريخ ${order.created_at.slice(0, 16)}:
«${String(claim).slice(0, 400)}»

محتاجين ردكم خلال ${STORE_DEADLINE_MIN} دقيقة عشان نقفل الموضوع بسرعة وبرضا الطرفين. اختاروا:`, { choices: [choice(`case:admit:${id}`, '✅ نعترف بالخطأ'), choice(`case:explain:${id}`, '💬 عندنا توضيح'), choice(`case:reject:${id}`, '✋ نرفض الشكوى')] });
  toCustomer(c, `فتحت قضية رسمية برقم ${code} مع ${store.name} بخصوص الطلب ${order.code}، وطلبت ردهم خلال ${STORE_DEADLINE_MIN} دقيقة 📨
حأرجع ليك هنا أول ما يردوا. لو عندك أي تفاصيل إضافية اكتبها لي وأضيفها للقضية.`);
  officeRecord(c, `فتحت القضية ${code} بين العميل و${store.name} على الطلب ${order.code}${eligible ? ' (مؤهلة لاسترداد كامل: الطلب ما وصل أو تالف)' : ''}.`);
  return c;
}

// ---------------- store side ----------------
function storeChoice(c, act, user) {
  const { order, store } = ctx(c);
  if (act === 'admit') {
    if (c.status !== 'awaiting_store') return;
    const opts = [choice(`remedy:replace:${c.id}`, '🍽️ نجهز طلب بديل / الأصناف الناقصة')];
    if (c.refund_eligible) opts.unshift(choice(`remedy:refund:${c.id}`, '💸 نرجّع المبلغ كامل للعميل'));
    c = upd(c, { status: 'awaiting_remedy', store_response: 'admit', fault: 1 }, { who: 'store', what: 'admit' });
    toStore(c, `شكراً على الوضوح 🙏 اختاروا طريقة تعويض العميل:${c.refund_eligible ? `\n• إرجاع المبلغ كامل (${order.total} ج.س) — لأن الطلب ما وصل أو وصل تالف` : ''}\n• أو تجهيز طلب بديل / إرسال الأصناف الناقصة على حسابكم`, { choices: opts });
    toCustomer(c, `${store.name} اعترفوا بالخطأ وبيختاروا الآن طريقة تعويضك 👍 حأرجع ليك بالتفاصيل خلال دقائق.`);
    return;
  }
  if (act === 'explain' || act === 'reject') {
    if (c.status !== 'awaiting_store') return;
    upd(c, { status: 'awaiting_store_note', store_response: act }, { who: 'store', what: act });
    toStore(c, act === 'explain' ? 'تمام، اكتبوا توضيحكم في رسالة واحدة (ايش حصل بالضبط)، وأنا أنقله للعميل بأمانة.' : 'تمام، اكتبوا سبب رفض الشكوى في رسالة واحدة، وأنا أراجعه مع سجل الطلب وأنقله للعميل.');
  }
}
function storeRemedy(c, which) {
  if (c.status !== 'awaiting_remedy' || !REMEDY_AR[which]) return;
  if (which === 'refund' && !c.refund_eligible) return;
  const { order, store } = ctx(c);
  c = upd(c, { status: 'remedy_in_progress', remedy: which }, { who: 'store', what: `remedy:${which}` });
  if (which === 'refund') {
    toStore(c, `تمام ✅ حوّلوا ${order.total} ج.س للعميل على نفس الحساب أو التطبيق اللي حوّل منه، وبعد التحويل اضغطوا «تم التحويل» واكتبوا رقم العملية.`, { choices: [choice(`remedy:done:${c.id}`, '✅ تم التحويل')] });
    toCustomer(c, `${store.name} وافقوا يرجعوا ليك المبلغ كامل (${order.total} ج.س) على نفس الحساب اللي حوّلت منه 💸\nحأبلغك أول ما يأكدوا التحويل، وبعدها تأكد لي إنو وصلك.`);
  } else {
    toStore(c, 'تمام ✅ جهزوا الطلب البديل أو الأصناف الناقصة وأرسلوها للعميل على حسابكم، وبعد الإرسال اضغطوا «تم الإرسال».', { choices: [choice(`remedy:done:${c.id}`, '✅ تم الإرسال')] });
    toCustomer(c, `${store.name} حيجهزوا ليك طلب بديل / الأصناف الناقصة على حسابهم 🍽️\nحأبلغك أول ما يرسلوه، وبعدها تأكد لي إنو وصلك.`);
  }
}
function storeDone(c) {
  if (c.status !== 'remedy_in_progress') return;
  if (c.remedy === 'refund') { upd(c, { status: 'awaiting_refund_ref' }, { who: 'store', what: 'refund_sent' }); toStore(c, 'اكتبوا رقم عملية التحويل (المرجع) في رسالة.'); return; }
  askCustomerConfirm(upd(c, {}, { who: 'store', what: 'replacement_sent' }));
}
function askCustomerConfirm(c) {
  const { store } = ctx(c);
  c = upd(c, { status: 'awaiting_customer_confirm' });
  toCustomer(c, c.remedy === 'refund' ? `${store.name} أكدوا إنهم حوّلوا ليك المبلغ (رقم العملية: ${c.remedy_ref}). وصلك؟` : `${store.name} أكدوا إنهم أرسلوا ليك الطلب البديل / الأصناف الناقصة. وصلك؟`,
    { choices: [choice(`remedy:ok:${c.id}`, '✅ أيوه وصلني'), choice(`remedy:not:${c.id}`, '❌ ما وصلني')] });
  toStore(c, 'تمام، سألت العميل يأكد الاستلام، وحأبلغكم بالنتيجة.');
}

/** A free-text message from the store owner while one of its cases needs words. Returns true when consumed. */
export function storeText(user, thread, text) {
  const c = q.get(`SELECT d.* FROM dispute_cases d JOIN stores s ON s.id = d.store_id WHERE s.owner_id = ? AND d.status IN ('awaiting_store','awaiting_store_note','awaiting_refund_ref') ORDER BY d.id LIMIT 1`, user.id)
    || q.get('SELECT d.* FROM dispute_cases d JOIN stores s ON s.id = d.store_id WHERE s.owner_id = ? AND d.joint = 1 AND d.status = \'awaiting_manager\' ORDER BY d.id DESC LIMIT 1', user.id);
  if (!c) return false;
  const body = String(text).trim();
  if (c.joint && c.status === 'awaiting_manager') { mirror(c, 'store', body); return true; }
  if (c.status === 'awaiting_refund_ref') {
    upd(c, { remedy_ref: body.slice(0, 60) }, { who: 'store', what: 'refund_ref', text: body.slice(0, 60) });
    askCustomerConfirm(get(c.id));
    return true;
  }
  // awaiting_store with free text = an explanation; awaiting_store_note = the explanation asked for
  const { store } = ctx(c);
  const resp = c.status === 'awaiting_store' ? 'explain' : c.store_response;
  const cc = upd(c, { status: 'awaiting_customer', store_response: resp, store_note: body.slice(0, 1500) }, { who: 'store', what: 'note', text: body.slice(0, 400) });
  toStore(cc, 'وصلني ردكم ✅ نقلته للعميل، وحأبلغكم بموقفه.');
  toCustomer(cc, `رد ${store.name} على شكواك:\n«${body.slice(0, 700)}»\n\nهل الرد ده مقنع ليك؟`, { choices: [choice(`case:accept:${cc.id}`, '👍 مقتنع، اقفل الشكوى'), choice(`case:object:${cc.id}`, '👎 غير مقتنع')] });
  return true;
}

// ---------------- customer side ----------------
function customerChoice(c, act) {
  const { store } = ctx(c);
  if (act === 'accept' && c.status === 'awaiting_customer') {
    finish(upd(c, {}, { who: 'customer', what: 'accepted_explanation' }), { fault: false, outcome: 'العميل اقتنع بتوضيح المتجر' });
    toCustomer(get(c.id), 'تمام، قفلنا الشكوى 🌷 شكراً على صبرك، ولو حصلت أي مشكلة تاني إحنا هنا.');
    toStore(get(c.id), `العميل اقتنع بتوضيحكم وتم إقفال القضية ${c.code} ✅ شكراً على تعاونكم.`);
  } else if (act === 'object' && c.status === 'awaiting_customer') {
    toManager(upd(c, {}, { who: 'customer', what: 'objected' }), `العميل غير مقتنع برد ${store.name}`);
  } else if (act === 'ok' && c.status === 'awaiting_customer_confirm') {
    const coupon = issueCoupon(c);
    finish(upd(c, { coupon_code: coupon }, { who: 'customer', what: 'remedy_confirmed' }), { fault: true, outcome: `تم التعويض: ${REMEDY_AR[c.remedy]}` });
    toCustomer(get(c.id), `الحمد لله إنو المشكلة اتحلت 🌷 وكاعتذار وهدية مننا في توصيلة، ده كود خصم ${COUPON_PCT}٪ خاص بيك على طلبك الجاي:\n🎁 ${coupon}\n(صالح ${COUPON_DAYS} يوم، استخدمه في صفحة إتمام الطلب)`, { choices: [choice('resolved', '✅ تم حل مشكلتي')] });
    toStore(get(c.id), `العميل أكد استلام التعويض وتم إقفال القضية ${c.code} ✅ شكراً على سرعة التجاوب.`);
  } else if (act === 'not' && c.status === 'awaiting_customer_confirm') {
    toManager(upd(c, {}, { who: 'customer', what: 'remedy_not_received' }), `العميل يقول إن التعويض (${REMEDY_AR[c.remedy]}) ما وصله`);
  }
}

// ---------------- manager ----------------
function toManager(c, reason) {
  c = upd(c, { status: 'awaiting_manager' }, { who: 'omar', what: 'escalated', text: reason });
  const ct = custThread(c);
  setThread(ct, { stage: 'manager', escalated_at: nowSql(), escalation_reason: `قضية ${c.code}: ${reason}`, manager_alerted_at: nowSql(), unread_staff: 1 });
  sys(reload(ct.id), '🧑🏾‍💼 رفعت القضية للمدير عشان يقرر فيها، وحيرد عليك هنا قريباً. كل التفاصيل وصلته.');
  toStore(c, `القضية ${c.code} اتحولت للمدير للبت فيها، وممكن يتواصل معاكم هنا.`);
  alertManagers(reload(ct.id), `⚖️ قضية تحتاج قرارك — ${c.code}`, reason);
  officeRecord(c, `رفعت القضية ${c.code} للمدير: ${reason}`);
  return c;
}
/** Manager decisions from the admin panel. */
export function managerAction(staff, caseId, action) {
  let c = get(caseId);
  if (!c) return null;
  const { store } = ctx(c);
  if (['resolved', 'closed'].includes(c.status) && action !== 'unjoint') return c;
  if (action === 'customer_right') {
    const opts = [choice(`remedy:replace:${c.id}`, '🍽️ نجهز طلب بديل / الأصناف الناقصة')];
    if (c.refund_eligible) opts.unshift(choice(`remedy:refund:${c.id}`, '💸 نرجّع المبلغ كامل للعميل'));
    c = upd(c, { status: 'awaiting_remedy', fault: 1, decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'customer_right' });
    toStore(c, `بعد مراجعة القضية ${c.code}، قررت الإدارة إن العميل على حق. اختاروا طريقة التعويض:`, { choices: opts });
    toCustomer(c, `راجع المدير قضيتك وقرر إنك على حق ✅ ${store.name} حيختاروا الآن طريقة تعويضك، وحأبلغك بالتفاصيل.`);
  } else if (action === 'store_right') {
    finish(upd(c, { decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'store_right' }), { fault: false, outcome: 'قرار المدير: المتجر على حق' });
    toCustomer(get(c.id), 'راجع المدير القضية بالتفصيل مع سجل الطلب، وتبيّن إنو المتجر التزم بالطلب. قفلنا الشكوى، ولو عندك أي ملاحظة تاني اكتبها هنا 🙏');
    toStore(get(c.id), `قرار الإدارة في القضية ${c.code}: المتجر على حق ✅ تم الإقفال.`);
  } else if (action === 'joint') {
    c = upd(c, { joint: 1, status: 'awaiting_manager' }, { who: 'manager', what: 'joint_opened' });
    const msg = '👥 فتح المدير غرفة مشتركة: أي رسالة تكتبها هنا توصل للطرف التاني مباشرة (بدون أرقام هواتف)، والمدير وعمر متابعين. الرجاء الالتزام بالاحترام.';
    sys(custThread(c), msg); sys(storeThread(c), msg);
  } else if (action === 'unjoint') {
    c = upd(c, { joint: 0 }, { who: 'manager', what: 'joint_closed' });
    sys(custThread(c), '🔒 تم إغلاق الغرفة المشتركة.'); sys(storeThread(c), '🔒 تم إغلاق الغرفة المشتركة.');
  } else if (action === 'close') {
    finish(upd(c, { decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'closed' }), { fault: false, outcome: 'أقفلها المدير', status: 'closed' });
    toCustomer(get(c.id), `تم إقفال القضية ${c.code} من الإدارة.`);
    toStore(get(c.id), `تم إقفال القضية ${c.code} من الإدارة.`);
  }
  return get(caseId);
}
/** Joint room: a message from one side reaches the other, labelled; contacts are never shared. */
function mirror(c, from, body) {
  const { store, customer } = ctx(c);
  if (from === 'store') addMsg(custThread(c), 'system', `🏪 ${store.name}: ${body.slice(0, 1500)}`);
  else addMsg(storeThread(c), 'system', `👤 العميل ${first(customer.name)}: ${body.slice(0, 1500)}`);
  upd(c, {}, { who: from, what: 'joint_msg', text: body.slice(0, 300) });
}

// ---------------- closing, coupon, repeated faults ----------------
function issueCoupon(c) {
  const code = `SORRY${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  q.run(`INSERT INTO promo_codes(code, description, type, value, per_user_limit, usage_limit, user_id, ends_at, active)
    VALUES (?, ?, 'percent', ?, 1, 1, ?, ?, 1)`, code, `تعويض وهدية من توصيلة — القضية ${c.code}`, COUPON_PCT, c.customer_id, new Date(Date.now() + COUPON_DAYS * 864e5).toISOString());
  notify(c.customer_id, `🎁 هدية من توصيلة: خصم ${COUPON_PCT}٪`, `كودك الخاص: ${code} — صالح ${COUPON_DAYS} يوم`, '#/chat');
  return code;
}
function finish(c, { fault, outcome, status = 'resolved' }) {
  tx(() => {
    upd(c, { status, fault: fault ? 1 : 0, outcome, resolved_at: nowSql(), joint: 0 }, { who: 'omar', what: status, text: outcome });
    if (c.complaint_id) q.run("UPDATE complaints SET status = ?, resolution = ?, resolved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status NOT IN ('resolved','rejected')",
      fault ? 'resolved' : (status === 'closed' ? 'rejected' : 'resolved'), `${outcome} (القضية ${c.code})`, c.complaint_id);
  });
  const ct = c.customer_thread_id && reload(c.customer_thread_id);
  if (ct && ct.stage === 'manager') setThread(ct, { stage: 'dept', unread_staff: 0 });
  officeRecord(c, `أقفلت القضية ${c.code}: ${outcome}${c.coupon_code ? ` — كوبون ${COUPON_PCT}٪ للعميل` : ''}.`);
  if (fault) penalize(get(c.id));
}
function penalize(c) {
  const { store } = ctx(c);
  q.run('UPDATE stores SET rating_sum = rating_sum + 1, rating_count = rating_count + 1 WHERE id = ?', c.store_id); // counts as a 1-star review
  const n = q.get("SELECT COUNT(*) AS n FROM dispute_cases WHERE store_id = ? AND fault = 1 AND julianday(resolved_at) > julianday('now','-30 days')", c.store_id).n;
  if (n === 2) toStore(c, `⚠️ تنبيه: دي ثاني شكوى مثبتة على متجركم خلال 30 يوم. كل شكوى مثبتة بتنحسب كتقييم نجمة واحدة، وتكرارها ممكن يؤدي لإيقاف المتجر مؤقتاً. نتمنى مراجعة التحضير والتغليف 🙏`);
  if (n >= 3) {
    for (const o of q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) notify(o.id, `🚨 ${store.name}: ${n} شكاوى مثبتة خلال 30 يوم`, 'مقترح عمر: إيقاف مؤقت أو إنذار نهائي — القرار لك', '#/merchants');
    officeRecord(c, `${store.name} عليه ${n} شكاوى مثبتة خلال 30 يوم. اقترحت على المدير إيقاف مؤقت أو إنذار نهائي — القرار للمدير.`);
  }
}

// ---------------- routing from the chat ----------------
/** Handle a case choice from either side. Returns true when the choice belonged to a case. */
export function handleChoice(user, choiceId) {
  const m = /^(case|remedy):([a-z]+):(\d+)$/.exec(choiceId || '');
  if (!m) return false;
  const c = get(Number(m[3]));
  if (!c) return true;
  const isStore = !!q.get('SELECT 1 FROM stores WHERE id = ? AND owner_id = ?', c.store_id, user.id);
  const isCustomer = c.customer_id === user.id;
  const label = { admit: '✅ نعترف بالخطأ', explain: '💬 عندنا توضيح', reject: '✋ نرفض الشكوى', refund: '💸 نرجّع المبلغ كامل', replace: '🍽️ نجهز بديل / الناقص', done: '✅ تم', accept: '👍 مقتنع', object: '👎 غير مقتنع', ok: '✅ أيوه وصلني', not: '❌ ما وصلني' }[m[2]];
  if (isStore && m[1] === 'case' && ['admit', 'explain', 'reject'].includes(m[2])) { addMsg(storeThread(c), 'user', label); storeChoice(c, m[2], user); }
  else if (isStore && m[1] === 'remedy' && ['refund', 'replace'].includes(m[2])) { addMsg(storeThread(c), 'user', label); storeRemedy(c, m[2]); }
  else if (isStore && m[1] === 'remedy' && m[2] === 'done') { addMsg(storeThread(c), 'user', label); storeDone(c); }
  else if (isCustomer && ['accept', 'object', 'ok', 'not'].includes(m[2])) { addMsg(custThread(c), 'user', label); customerChoice(c, m[2]); }
  return true;
}
/** A free-text message from the customer while their case is open. Returns true when consumed. */
export function customerText(user, text, thread) {
  const c = q.get(`SELECT * FROM dispute_cases WHERE customer_id = ? AND customer_thread_id = ? AND status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, user.id, thread.id, ...ACTIVE);
  if (!c) return false;
  if (c.joint) { mirror(c, 'customer', text); return true; }
  if (c.status === 'awaiting_manager') return false; // the chat's manager flow takes it
  upd(c, {}, { who: 'customer', what: 'note', text: String(text).slice(0, 400) });
  toCustomer(c, `أضفت كلامك للقضية ${c.code} ✅ الحالة الآن: ${CASE_STATUS_AR[c.status]}. حأرجع ليك أول ما يحصل جديد.`);
  return true;
}
export const activeCaseForStoreOwner = (userId) => q.get(`SELECT d.id FROM dispute_cases d JOIN stores s ON s.id = d.store_id WHERE s.owner_id = ? AND d.status IN ('awaiting_store','awaiting_store_note','awaiting_refund_ref') LIMIT 1`, userId);

/** Deadlines (worker): silent store → reminder after 30 min → manager after 60; slow remedy → manager after 3 h. */
export function disputeSla() {
  for (const c of q.all("SELECT * FROM dispute_cases WHERE status IN ('awaiting_store','awaiting_store_note') AND deadline_at IS NOT NULL AND julianday(deadline_at) < julianday('now') LIMIT 20")) {
    if (!c.reminded_at) {
      upd(c, { reminded_at: nowSql(), deadline_at: plusMin(STORE_DEADLINE_MIN) }, { who: 'omar', what: 'reminded_store' });
      toStore(c, `⏰ تذكير: القضية ${c.code} لسه منتظرة ردكم. لو ما وصلنا رد خلال ${STORE_DEADLINE_MIN} دقيقة حتتحول للإدارة مباشرة.`);
    } else toManager(c, 'المتجر ما رد على القضية خلال المهلة رغم التذكير');
  }
  for (const c of q.all("SELECT * FROM dispute_cases WHERE status IN ('remedy_in_progress','awaiting_refund_ref','awaiting_remedy') AND (julianday('now') - julianday(updated_at)) * 24 >= 3 LIMIT 20")) toManager(c, 'المتجر ما نفّذ التعويض خلال 3 ساعات');
}

// ---------------- views ----------------
export function caseView(c) {
  if (!c) return null;
  const { order, store, customer } = ctx(c);
  return { id: c.id, code: c.code, status: c.status, statusAr: CASE_STATUS_AR[c.status] || c.status, order: { id: order.id, code: order.code, total: order.total, status: order.status }, store: { id: store.id, name: store.name },
    customer: { id: customer.id, name: customer.name }, claim: c.claim, storeResponse: c.store_response, storeNote: c.store_note, remedy: c.remedy, remedyAr: REMEDY_AR[c.remedy] || null, remedyRef: c.remedy_ref,
    refundEligible: !!c.refund_eligible, joint: !!c.joint, fault: !!c.fault, coupon: c.coupon_code, outcome: c.outcome, createdAt: c.created_at, log: JSON.parse(c.log || '[]'),
    storeFaults30d: q.get("SELECT COUNT(*) AS n FROM dispute_cases WHERE store_id = ? AND fault = 1 AND julianday(resolved_at) > julianday('now','-30 days')", c.store_id).n };
}
export const casesForThread = (threadId) => q.all('SELECT * FROM dispute_cases WHERE customer_thread_id = ? OR store_thread_id = ? ORDER BY id DESC LIMIT 5', threadId, threadId).map(caseView);
export const getCase = (id) => caseView(get(id));
export const openCasesCount = () => q.get(`SELECT COUNT(*) AS n FROM dispute_cases WHERE status IN (${ACTIVE.map(() => '?').join(',')})`, ...ACTIVE).n;
