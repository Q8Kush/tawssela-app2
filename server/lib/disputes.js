// Dispute cases — one mediation engine for every pair of parties on an order (owner's choice: option 1, an AI
// employee mediates between the two sides; option 2, a joint room, is ready for the manager when needed).
//
//   complaint → the mediator opens a case with the other side (deadline, reminder, then the manager)
//   the other side: «admit» / «explain» / «reject» (labels per case type)
//     admit → the case type's remedy:  customer ↔ store: full refund (only if the order never arrived or was totally
//             damaged, with the transfer reference) or a replacement / the missing items at the store's cost;
//             payment cases: the store confirms the transfer reached it;  people cases: a written apology + commitment
//     explain / reject → the explanation is relayed faithfully; the complainant accepts (closed) or objects (manager)
//   the complainant confirms → resolved; a customer who was right gets a personal 10% coupon from Tawseela
//   repeated proven faults (option D): 2 in 30 days → written warning; 3+ → the owner decides (an AI never suspends)
import crypto from 'node:crypto';
import { q, tx } from '../db.js';
import { notify, publish } from './events.js';
import { openThread, addMsg, say, sys, setThread, reload, alertManagers, archiveThread, reopenThread } from './appchat.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';

const COUPON_PCT = 10;
const COUPON_DAYS = 30;
const ROLE_AR = { customer: 'العميل', store: 'المتجر', courier: 'المندوب' };
const ROLE_ICON = { customer: '👤', store: '🏪', courier: '🛵' };
const STD = { admit: '✅ نعترف بالخطأ', explain: '💬 عندنا توضيح', reject: '✋ نرفض الشكوى' };
const PERSON = { admit: '✅ أعترف بالخطأ', explain: '💬 عندي توضيح', reject: '✋ أرفض الشكوى' };
/** Case types: who complains, who answers, who mediates, how long they have, and what «admit» leads to. */
export const KINDS = {
  customer_store: { complainant: 'customer', respondent: 'store', mediator: 'omar', minutes: 30, admit: 'remedy', coupon: true, labels: STD, title: 'شكوى عميل على متجر' },
  customer_store_payment: { complainant: 'customer', respondent: 'store', mediator: 'maryam', minutes: 30, admit: 'confirm_payment', coupon: false, fault: false,
    labels: { admit: '✅ المبلغ وصلنا', explain: '💬 عندنا توضيح', reject: '❌ المبلغ ما وصلنا' }, title: 'نزاع دفع بين عميل ومتجر' },
  customer_courier: { complainant: 'customer', respondent: 'courier', mediator: 'omar', minutes: 60, admit: 'apology', coupon: true, labels: PERSON, title: 'شكوى عميل على مندوب' },
  store_courier: { complainant: 'store', respondent: 'courier', mediator: 'khalid', minutes: 60, admit: 'apology', coupon: false, labels: PERSON, title: 'شكوى متجر على مندوب' },
  courier_store: { complainant: 'courier', respondent: 'store', mediator: 'noura', minutes: 30, admit: 'apology', coupon: false, labels: STD, title: 'شكوى مندوب على متجر' },
  store_customer: { complainant: 'store', respondent: 'customer', mediator: 'sarah', minutes: 120, admit: 'apology', coupon: false, labels: PERSON, title: 'شكوى متجر على عميل' },
  courier_customer: { complainant: 'courier', respondent: 'customer', mediator: 'khalid', minutes: 120, admit: 'apology', coupon: false, labels: PERSON, title: 'شكوى مندوب على عميل' },
};
export const kindOf = (complainant, respondent, payment = false) => (payment && complainant === 'customer' && respondent === 'store' ? 'customer_store_payment' : `${complainant}_${respondent}`);
const MED = { omar: '⚖️ عمر من قسم الشكاوى وحل النزاعات', maryam: '💰 مريم من القسم المالي', khalid: '🛵 خالد من عمليات المناديب', noura: '🏪 نورة من علاقات المتاجر', sarah: '🎧 سارة من خدمة العملاء' };

export const CASE_STATUS_AR = {
  awaiting_store: 'بانتظار رد الطرف الآخر', awaiting_store_note: 'بانتظار توضيح الطرف الآخر', awaiting_remedy: 'اختيار التعويض',
  remedy_in_progress: 'تنفيذ التعويض', awaiting_refund_ref: 'بانتظار رقم تحويل الاسترداد', awaiting_apology: 'بانتظار الاعتذار',
  awaiting_customer: 'بانتظار رد صاحب الشكوى', awaiting_customer_confirm: 'بانتظار تأكيد صاحب الشكوى', awaiting_manager: 'عند المدير', resolved: 'محلولة', closed: 'مغلقة',
};
const REMEDY_AR = { refund: 'إرجاع المبلغ كاملاً للعميل', replace: 'تجهيز طلب بديل / إرسال الأصناف الناقصة', apology: 'اعتذار مكتوب والتزام بعدم التكرار', payment_confirmed: 'المتجر أكد استلام المبلغ' };
const ACTIVE = ['awaiting_store', 'awaiting_store_note', 'awaiting_remedy', 'remedy_in_progress', 'awaiting_refund_ref', 'awaiting_apology', 'awaiting_customer', 'awaiting_customer_confirm', 'awaiting_manager'];
const RESPONDENT_TEXT = ['awaiting_store', 'awaiting_store_note', 'awaiting_refund_ref', 'awaiting_apology'];
const NOT_ARRIVED_OR_RUINED = /(تالف|تلفان|خربان|فاسد|مسكوب|اتكب|ما وصل|ماوصل|ما جاني|ماجاني|لم يصل|ما استلمت|مااستلمت|لم استلم|ما ينفع|غير صالح|ما بتاكل|معفن|ريحته)/;
const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const plusMin = (m) => new Date(Date.now() + m * 60e3).toISOString().replace('T', ' ').slice(0, 19);
const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const choice = (id, label) => ({ id, label });
const dur = (m) => (m >= 60 ? `${m / 60} ساعة` : `${m} دقيقة`);

const get = (id) => q.get('SELECT * FROM dispute_cases WHERE id = ?', id);
const K = (c) => KINDS[c.kind] || KINDS.customer_store;
function upd(c, fields, logLine) {
  const log = JSON.parse(c.log || '[]');
  if (logLine) log.push({ at: nowSql(), ...logLine });
  const f = { ...fields, log: JSON.stringify(log.slice(-60)), updated_at: nowSql() };
  const keys = Object.keys(f);
  q.run(`UPDATE dispute_cases SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => f[k]), c.id);
  publish('admin', 'chat', { caseId: c.id });
  return get(c.id);
}
const orderOf = (c) => q.get('SELECT * FROM orders WHERE id = ?', c.order_id);
/** The user behind a party of the case's order. */
function partyUser(c, role) {
  const o = orderOf(c);
  if (role === 'customer') return q.get('SELECT * FROM users WHERE id = ?', o.customer_id);
  if (role === 'store') return q.get('SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', o.store_id);
  return o.courier_id ? q.get('SELECT * FROM users WHERE id = ?', o.courier_id) : null;
}
function partyName(c, role) {
  const o = orderOf(c);
  if (role === 'store') return q.get('SELECT name FROM stores WHERE id = ?', o.store_id).name;
  return `${ROLE_AR[role]} ${first(partyUser(c, role)?.name)}`;
}
// Conversation threads: customer_thread_id = the complainant's, store_thread_id = the respondent's.
function sideThread(c, side) {
  const role = side === 'complainant' ? K(c).complainant : K(c).respondent;
  const col = side === 'complainant' ? 'customer_thread_id' : 'store_thread_id';
  c = get(c.id);
  let t = c[col] ? reload(c[col]) : null;
  const u = partyUser(c, role);
  if (!t || t.stage === 'closed' || t.user_id !== u.id) {
    t = openThread(u, { orderId: c.order_id });
    q.run(`UPDATE dispute_cases SET ${col} = ? WHERE id = ?`, t.id, c.id);
  }
  const dept = role === 'customer' ? (c.kind === 'customer_store_payment' ? 'payment' : side === 'complainant' ? 'complaint' : 'other') : 'dispute';
  if (t.stage !== 'manager') t = setThread(t, { stage: 'dept', dept, assignee: K(c).mediator });
  return t;
}
function toSide(c, side, body, meta) {
  const t = sideThread(c, side);
  say(t, K(c).mediator, body, meta);
  if (side === 'respondent') notify(t.user_id, `⚖️ ${K(c).title} — ${c.code}`, 'افتح «تواصل مع الموظفين» للرد', t.role === 'customer' ? '#/chat' : '#/support');
}
const toComplainant = (c, body, meta) => toSide(c, 'complainant', body, meta);
const toRespondent = (c, body, meta) => toSide(c, 'respondent', body, meta);

function officeRecord(c, summary) {
  try {
    const id = createTask({ title: `قضية ${c.code} — ${K(c).title}`, description: summary, assignee: K(c).mediator, requestedBy: 'system', kind: 'dispute_case', refs: { case: c.code, orderId: c.order_id }, source: 'app_chat' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: K(c).mediator, kind: 'text', body: summary });
    setTaskStatus(id, 'completed', { result: { summary } });
  } catch (e) { console.warn('[disputes] record', e.message); }
}

// ---------------- opening ----------------
/**
 * Open a mediation case on an order. Returns the case, or null when there is nothing to mediate
 * (the other party does not exist on this order, or the order does not belong to the complainant).
 */
export function openCase({ complaintId = null, orderId, customerId = null, complainantUserId = null, kind = 'customer_store', claim, customerThreadId = null }) {
  const k = KINDS[kind];
  const order = q.get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!k || !order?.store_id) return null;
  const probe = { order_id: order.id, kind };
  if (partyUser(probe, k.complainant)?.id !== (complainantUserId || customerId)) return null;
  if (!partyUser(probe, k.respondent)) return null;
  const existing = q.get(`SELECT * FROM dispute_cases WHERE order_id = ? AND kind = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`, order.id, kind, ...ACTIVE);
  if (existing) return existing;
  const code = `DSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const eligible = kind === 'customer_store' && (order.status !== 'DELIVERED' || NOT_ARRIVED_OR_RUINED.test(String(claim || '').replace(/[أإآ]/g, 'ا'))) ? 1 : 0;
  const id = Number(q.run(`INSERT INTO dispute_cases(code, kind, complaint_id, order_id, customer_id, store_id, customer_thread_id, claim, refund_eligible, deadline_at, log)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, code, kind, complaintId, order.id, order.customer_id, order.store_id, customerThreadId, String(claim || '').slice(0, 1500), eligible, plusMin(k.minutes),
    JSON.stringify([{ at: nowSql(), who: k.complainant, what: 'claim', text: String(claim || '').slice(0, 400) }])).lastInsertRowid);
  const c = get(id);
  const items = q.all('SELECT name, qty FROM order_items WHERE order_id = ?', order.id).map((i) => `${i.qty}× ${i.name}`).join('، ');
  const L = k.labels;
  const opener = kind === 'customer_store_payment'
    ? `السلام عليكم، معاكم ${MED.maryam}\nالعميل بيقول إنو حوّل قيمة الطلب ${order.code} (${order.total} ج.س)${order.payment_ref ? `، رقم العملية: ${order.payment_ref}` : ''}، والدفع لسه ما اتأكد في التطبيق:\n«${String(claim).slice(0, 300)}»\n\nراجعوا حسابكم البنكي من فضلكم وردوا خلال ${dur(k.minutes)}:`
    : `السلام عليكم، معاك ${MED[k.mediator]}.\nوصلتنا ${k.respondent === 'customer' ? 'ملاحظة' : 'شكوى'} من ${ROLE_AR[k.complainant]} بخصوص الطلب ${order.code} (${items || '—'}):\n«${String(claim).slice(0, 400)}»\n\nمحتاجين ردك خلال ${dur(k.minutes)} عشان نقفل الموضوع بعدل ورضا الطرفين. اختار:`;
  toRespondent(c, opener, { choices: [choice(`case:admit:${id}`, L.admit), choice(`case:explain:${id}`, L.explain), choice(`case:reject:${id}`, L.reject)] });
  toComplainant(c, `فتحت قضية رسمية برقم ${code} مع ${partyName(c, k.respondent)} بخصوص الطلب ${order.code}، وطلبت ردهم خلال ${dur(k.minutes)} 📨\nحأرجع ليك هنا أول ما يردوا. لو عندك أي تفاصيل إضافية اكتبها لي وأضيفها للقضية.`);
  officeRecord(c, `فتحت القضية ${code} (${k.title}) على الطلب ${order.code}${eligible ? ' — مؤهلة لاسترداد كامل: الطلب ما وصل أو تالف' : ''}.`);
  return get(id);
}

// ---------------- respondent ----------------
function respondentChoice(c, act) {
  const k = K(c), order = orderOf(c), name = partyName(c, k.respondent);
  if (c.status !== 'awaiting_store') return;
  if (act === 'admit') {
    if (k.admit === 'confirm_payment') {
      finish(upd(c, { store_response: 'admit', remedy: 'payment_confirmed' }, { who: k.respondent, what: 'admit' }), { fault: false, outcome: 'المتجر أكد وصول المبلغ' });
      toRespondent(c, `شكراً 🙏 من فضلكم أكّدوا الدفع على الطلب ${order.code} من صفحة «الطلبات المباشرة» عشان يبدأ التجهيز فوراً.`);
      toComplainant(c, `${name} أكدوا إنو المبلغ وصلهم ✅ حيأكدوا الدفع في التطبيق ويكملوا طلبك. شكراً على صبرك 🌷`, { choices: [choice('resolved', '✅ تم حل مشكلتي')] });
      return;
    }
    if (k.admit === 'apology') {
      upd(c, { status: 'awaiting_apology', store_response: 'admit', fault: 1, remedy: 'apology' }, { who: k.respondent, what: 'admit' });
      toRespondent(c, `شكراً على الوضوح 🙏 اكتب اعتذارك لـ${ROLE_AR[k.complainant]} والتزامك بعدم تكرار الموقف في رسالة واحدة، وأنا أوصلها.`);
      return;
    }
    const opts = [choice(`remedy:replace:${c.id}`, '🍽️ نجهز طلب بديل / الأصناف الناقصة')];
    if (c.refund_eligible) opts.unshift(choice(`remedy:refund:${c.id}`, '💸 نرجّع المبلغ كامل للعميل'));
    upd(c, { status: 'awaiting_remedy', store_response: 'admit', fault: 1 }, { who: k.respondent, what: 'admit' });
    toRespondent(c, `شكراً على الوضوح 🙏 اختاروا طريقة تعويض العميل:${c.refund_eligible ? `\n• إرجاع المبلغ كامل (${order.total} ج.س) — لأن الطلب ما وصل أو وصل تالف` : ''}\n• أو تجهيز طلب بديل / إرسال الأصناف الناقصة على حسابكم`, { choices: opts });
    toComplainant(c, `${name} اعترفوا بالخطأ وبيختاروا الآن طريقة تعويضك 👍 حأرجع ليك بالتفاصيل خلال دقائق.`);
    return;
  }
  if (act === 'explain' || act === 'reject') {
    upd(c, { status: 'awaiting_store_note', store_response: act }, { who: k.respondent, what: act });
    toRespondent(c, act === 'explain' ? 'تمام، اكتب توضيحك في رسالة واحدة (ايش حصل بالضبط)، وأنا أنقله بأمانة.' : 'تمام، اكتب سبب الرفض في رسالة واحدة، وأنا أراجعه مع سجل الطلب وأنقله.');
  }
}
function respondentRemedy(c, which) {
  if (c.status !== 'awaiting_remedy' || !['refund', 'replace'].includes(which)) return;
  if (which === 'refund' && !c.refund_eligible) return;
  const order = orderOf(c), name = partyName(c, 'store');
  c = upd(c, { status: 'remedy_in_progress', remedy: which }, { who: 'store', what: `remedy:${which}` });
  if (which === 'refund') {
    toRespondent(c, `تمام ✅ حوّلوا ${order.total} ج.س للعميل على نفس الحساب أو التطبيق اللي حوّل منه، وبعد التحويل اضغطوا «تم التحويل» واكتبوا رقم العملية.`, { choices: [choice(`remedy:done:${c.id}`, '✅ تم التحويل')] });
    toComplainant(c, `${name} وافقوا يرجعوا ليك المبلغ كامل (${order.total} ج.س) على نفس الحساب اللي حوّلت منه 💸\nحأبلغك أول ما يأكدوا التحويل، وبعدها تأكد لي إنو وصلك.`);
  } else {
    toRespondent(c, 'تمام ✅ جهزوا الطلب البديل أو الأصناف الناقصة وأرسلوها للعميل على حسابكم، وبعد الإرسال اضغطوا «تم الإرسال».', { choices: [choice(`remedy:done:${c.id}`, '✅ تم الإرسال')] });
    toComplainant(c, `${name} حيجهزوا ليك طلب بديل / الأصناف الناقصة على حسابهم 🍽️\nحأبلغك أول ما يرسلوه، وبعدها تأكد لي إنو وصلك.`);
  }
}
function respondentDone(c) {
  if (c.status !== 'remedy_in_progress') return;
  if (c.remedy === 'refund') { upd(c, { status: 'awaiting_refund_ref' }, { who: 'store', what: 'refund_sent' }); toRespondent(c, 'اكتبوا رقم عملية التحويل (المرجع) في رسالة.'); return; }
  askConfirm(upd(c, {}, { who: 'store', what: 'replacement_sent' }));
}
function askConfirm(c) {
  const k = K(c), name = partyName(c, k.respondent);
  c = upd(c, { status: 'awaiting_customer_confirm' });
  const ask = c.remedy === 'refund' ? `${name} أكدوا إنهم حوّلوا ليك المبلغ (رقم العملية: ${c.remedy_ref}). وصلك؟`
    : c.remedy === 'replace' ? `${name} أكدوا إنهم أرسلوا ليك الطلب البديل / الأصناف الناقصة. وصلك؟`
      : `اعتذار ${name}:\n«${String(c.store_note || '').slice(0, 700)}»\n\nهل الاعتذار ده كافي ونقفل الموضوع؟`;
  const yes = c.remedy === 'apology' ? '✅ كافي، اقفل الموضوع' : '✅ أيوه وصلني', no = c.remedy === 'apology' ? '❌ غير كافي' : '❌ ما وصلني';
  toComplainant(c, ask, { choices: [choice(`remedy:ok:${c.id}`, yes), choice(`remedy:not:${c.id}`, no)] });
  toRespondent(c, c.remedy === 'apology' ? 'وصلت رسالتك ونقلتها ✅ حأبلغك بالنتيجة.' : `تمام، سألت ${ROLE_AR[k.complainant]} يأكد الاستلام، وحأبلغكم بالنتيجة.`);
}

// ---------------- complainant ----------------
function complainantChoice(c, act) {
  const k = K(c), name = partyName(c, k.respondent);
  if (act === 'accept' && c.status === 'awaiting_customer') {
    finish(upd(c, {}, { who: k.complainant, what: 'accepted_explanation' }), { fault: false, outcome: `${ROLE_AR[k.complainant]} اقتنع بالتوضيح` });
    toComplainant(c, 'تمام، قفلنا الموضوع 🌷 شكراً على صبرك، ولو حصلت أي مشكلة تاني إحنا هنا.', { choices: [choice('resolved', '✅ تم حل مشكلتي')] });
    toRespondent(c, `تم إقفال القضية ${c.code} بعد قبول توضيحك ✅ شكراً على تعاونك.`);
  } else if (act === 'object' && c.status === 'awaiting_customer') {
    toManager(upd(c, {}, { who: k.complainant, what: 'objected' }), `${ROLE_AR[k.complainant]} غير مقتنع برد ${name}`);
  } else if (act === 'ok' && c.status === 'awaiting_customer_confirm') {
    const coupon = k.coupon && k.complainant === 'customer' ? issueCoupon(c) : null;
    finish(upd(c, { coupon_code: coupon }, { who: k.complainant, what: 'remedy_confirmed' }), { fault: true, outcome: `تم الحل: ${REMEDY_AR[c.remedy] || ''}` });
    toComplainant(c, coupon
      ? `الحمد لله إنو المشكلة اتحلت 🌷 وكاعتذار وهدية مننا في زول فود، ده كود خصم ${COUPON_PCT}٪ خاص بيك على طلبك الجاي:\n🎁 ${coupon}\n(صالح ${COUPON_DAYS} يوم، استخدمه في صفحة إتمام الطلب)`
      : 'الحمد لله إنو الموضوع اتحل 🌷 شكراً على صبرك، ولو حصل أي شيء تاني إحنا هنا.', { choices: [choice('resolved', '✅ تم حل مشكلتي')] });
    toRespondent(c, `تم إقفال القضية ${c.code} ✅ شكراً على التجاوب.`);
  } else if (act === 'not' && c.status === 'awaiting_customer_confirm') {
    toManager(upd(c, {}, { who: k.complainant, what: 'remedy_not_received' }), c.remedy === 'apology' ? `${ROLE_AR[k.complainant]} شايف إنو الاعتذار غير كافي` : `العميل يقول إن التعويض (${REMEDY_AR[c.remedy]}) ما وصله`);
  }
}

// ---------------- manager ----------------
function toManager(c, reason) {
  const k = K(c);
  c = upd(c, { status: 'awaiting_manager' }, { who: k.mediator, what: 'escalated', text: reason });
  const ct = sideThread(c, 'complainant');
  setThread(ct, { stage: 'manager', escalated_at: nowSql(), escalation_reason: `قضية ${c.code} (${k.title}): ${reason}`, manager_alerted_at: nowSql(), unread_staff: 1 });
  sys(reload(ct.id), '🧑🏾‍💼 رفعت القضية للمدير عشان يقرر فيها، وحيرد عليك هنا قريباً. كل التفاصيل وصلته.');
  toRespondent(c, `القضية ${c.code} اتحولت للمدير للبت فيها، وممكن يتواصل معاك هنا.`);
  alertManagers(reload(ct.id), `⚖️ قضية تحتاج قرارك — ${c.code}`, `${k.title}: ${reason}`);
  officeRecord(c, `رفعت القضية ${c.code} للمدير: ${reason}`);
  return c;
}
/** Manager decisions from the admin panel. */
export function managerAction(staff, caseId, action) {
  let c = get(caseId);
  if (!c) return null;
  const k = K(c);
  if (action === 'reopen') {
    if (!['resolved', 'closed'].includes(c.status)) return caseView(c);
    c = upd(c, { status: 'awaiting_manager', resolved_at: null, outcome: null, joint: 0 }, { who: 'manager', what: 'reopened' });
    for (const col of ['customer_thread_id', 'store_thread_id']) if (c[col]) reopenThread(staff, c[col], `🔓 أعادت الإدارة فتح القضية ${c.code} للمراجعة.`);
    if (c.complaint_id) q.run("UPDATE complaints SET status = 'investigating', resolved_at = NULL, updated_at = datetime('now') WHERE id = ?", c.complaint_id);
    officeRecord(c, `المدير أعاد فتح القضية ${c.code}.`);
    return caseView(get(caseId));
  }
  if (['resolved', 'closed'].includes(c.status) && action !== 'unjoint') return caseView(c);
  if (action === 'customer_right') {
    if (k.admit === 'remedy') {
      const opts = [choice(`remedy:replace:${c.id}`, '🍽️ نجهز طلب بديل / الأصناف الناقصة')];
      if (c.refund_eligible) opts.unshift(choice(`remedy:refund:${c.id}`, '💸 نرجّع المبلغ كامل للعميل'));
      c = upd(c, { status: 'awaiting_remedy', fault: 1, decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'customer_right' });
      toRespondent(c, `بعد مراجعة القضية ${c.code}، قررت الإدارة إن العميل على حق. اختاروا طريقة التعويض:`, { choices: opts });
      toComplainant(c, `راجع المدير قضيتك وقرر إنك على حق ✅ ${partyName(c, k.respondent)} حيختاروا الآن طريقة تعويضك، وحأبلغك بالتفاصيل.`);
    } else {
      const coupon = k.coupon && k.complainant === 'customer' ? issueCoupon(c) : null;
      finish(upd(c, { decided_by: staff.id, joint: 0, coupon_code: coupon }, { who: 'manager', what: 'customer_right' }), { fault: k.fault !== false, outcome: `قرار المدير: ${ROLE_AR[k.complainant]} على حق` });
      toComplainant(c, `راجع المدير القضية وقرر إنك على حق ✅ تم تسجيل المخالفة على ${partyName(c, k.respondent)} واتخاذ اللازم.${coupon ? `\nوكاعتذار وهدية مننا، كود خصم ${COUPON_PCT}٪ خاص بيك: 🎁 ${coupon} (صالح ${COUPON_DAYS} يوم)` : ''}`);
      toRespondent(c, `قرار الإدارة في القضية ${c.code}: الشكوى في محلها، وتم تسجيل المخالفة. نرجو عدم تكرار الموقف 🙏`);
    }
  } else if (action === 'store_right') {
    finish(upd(c, { decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'store_right' }), { fault: false, outcome: `قرار المدير: ${ROLE_AR[k.respondent]} على حق` });
    toComplainant(c, 'راجع المدير القضية بالتفصيل مع سجل الطلب، وتبيّن إنو الطرف التاني التزم بما عليه. قفلنا الموضوع، ولو عندك أي ملاحظة تاني اكتبها هنا 🙏');
    toRespondent(c, `قرار الإدارة في القضية ${c.code}: موقفك سليم ✅ تم الإقفال.`);
  } else if (action === 'joint') {
    c = upd(c, { joint: 1, status: 'awaiting_manager' }, { who: 'manager', what: 'joint_opened' });
    const msg = '👥 فتح المدير غرفة مشتركة: أي رسالة تكتبها هنا توصل للطرف التاني مباشرة (بدون أرقام هواتف)، والمدير متابع. الرجاء الالتزام بالاحترام.';
    sys(sideThread(c, 'complainant'), msg); sys(sideThread(c, 'respondent'), msg);
  } else if (action === 'unjoint') {
    c = upd(c, { joint: 0 }, { who: 'manager', what: 'joint_closed' });
    sys(sideThread(c, 'complainant'), '🔒 تم إغلاق الغرفة المشتركة.'); sys(sideThread(c, 'respondent'), '🔒 تم إغلاق الغرفة المشتركة.');
  } else if (action === 'close') {
    finish(upd(c, { decided_by: staff.id, joint: 0 }, { who: 'manager', what: 'closed' }), { fault: false, outcome: 'أقفلها المدير', status: 'closed' });
    toComplainant(c, `تم إقفال القضية ${c.code} من الإدارة.`);
    toRespondent(c, `تم إقفال القضية ${c.code} من الإدارة.`);
  }
  return caseView(get(caseId));
}
/** Joint room: a message from one side reaches the other, labelled; contacts are never shared. */
function mirror(c, fromSide, body) {
  const k = K(c);
  const role = fromSide === 'complainant' ? k.complainant : k.respondent;
  addMsg(sideThread(c, fromSide === 'complainant' ? 'respondent' : 'complainant'), 'system', `${ROLE_ICON[role]} ${partyName(c, role)}: ${body.slice(0, 1500)}`);
  upd(c, {}, { who: role, what: 'joint_msg', text: body.slice(0, 300) });
}

// ---------------- closing, coupon, repeated faults ----------------
function issueCoupon(c) {
  const code = `SORRY${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  q.run(`INSERT INTO promo_codes(code, description, type, value, per_user_limit, usage_limit, user_id, ends_at, active)
    VALUES (?, ?, 'percent', ?, 1, 1, ?, ?, 1)`, code, `تعويض وهدية من زول فود — القضية ${c.code}`, COUPON_PCT, c.customer_id, new Date(Date.now() + COUPON_DAYS * 864e5).toISOString());
  notify(c.customer_id, `🎁 هدية من زول فود: خصم ${COUPON_PCT}٪`, `كودك الخاص: ${code} — صالح ${COUPON_DAYS} يوم`, '#/chat');
  return code;
}
function finish(c, { fault, outcome, status = 'resolved' }) {
  const k = K(c);
  if (k.fault === false) fault = false;
  tx(() => {
    upd(c, { status, fault: fault ? 1 : 0, outcome, resolved_at: nowSql(), joint: 0 }, { who: k.mediator, what: status, text: outcome });
    if (c.complaint_id) q.run("UPDATE complaints SET status = ?, resolution = ?, resolved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status NOT IN ('resolved','rejected')",
      status === 'closed' && !fault ? 'rejected' : 'resolved', `${outcome} (القضية ${c.code})`, c.complaint_id);
  });
  for (const col of ['customer_thread_id', 'store_thread_id']) { const t = c[col] && reload(c[col]); if (t && t.stage === 'manager') setThread(t, { stage: 'dept', unread_staff: 0 }); }
  officeRecord(c, `أقفلت القضية ${c.code}: ${outcome}${c.coupon_code ? ` — كوبون ${COUPON_PCT}٪ للعميل` : ''}.`);
  if (fault) penalize(get(c.id));
  // once the closing messages of this step are written, both sides' conversations are archived and fresh ones start
  setImmediate(() => { try { archiveCase(c.id); } catch (e) { console.error('[disputes] archive', e); } });
}
/** Archive both sides' conversations of a finished case (unless another open case still lives in one of them). */
export function archiveCase(caseId) {
  const c = get(caseId);
  if (!c || !['resolved', 'closed'].includes(c.status)) return;
  const k = K(c);
  for (const [col, side] of [['customer_thread_id', 'complainant'], ['store_thread_id', 'respondent']]) {
    const t = c[col] && reload(c[col]);
    if (!t || t.stage === 'closed') continue;
    const busy = q.get(`SELECT 1 FROM dispute_cases WHERE id != ? AND (customer_thread_id = ? OR store_thread_id = ?) AND status IN (${ACTIVE.map(() => '?').join(',')})`, c.id, t.id, t.id, ...ACTIVE);
    if (busy) continue;
    const coupon = side === 'complainant' && c.coupon_code ? `\n🎁 كود الخصم الخاص بيك: ${c.coupon_code} (${COUPON_PCT}٪ — صالح ${COUPON_DAYS} يوم)` : '';
    archiveThread(t, `✅ أُغلقت القضية ${c.code} (${k.title}) — ${c.outcome || 'تم الإقفال'}.${coupon}`, { rate: side === 'complainant' });
  }
}
/** Proven faults within 30 days for the respondent of this case (store, courier or customer). */
function faultsOf(c) {
  const k = K(c), o = orderOf(c);
  const kinds = Object.entries(KINDS).filter(([, v]) => v.respondent === k.respondent).map(([key]) => key);
  const col = { store: 'd.store_id = ?', customer: 'd.customer_id = ?', courier: 'o.courier_id = ?' }[k.respondent];
  const val = { store: o.store_id, customer: o.customer_id, courier: o.courier_id }[k.respondent];
  return q.get(`SELECT COUNT(*) AS n FROM dispute_cases d JOIN orders o ON o.id = d.order_id WHERE ${col} AND d.kind IN (${kinds.map(() => '?').join(',')}) AND d.fault = 1 AND julianday(d.resolved_at) > julianday('now','-30 days')`, val, ...kinds).n;
}
function penalize(c) {
  const k = K(c), o = orderOf(c), name = partyName(c, k.respondent);
  if (k.respondent === 'store') q.run('UPDATE stores SET rating_sum = rating_sum + 1, rating_count = rating_count + 1 WHERE id = ?', o.store_id); // counts as a 1-star review
  if (k.respondent === 'courier' && o.courier_id) q.run('UPDATE courier_profiles SET rating_sum = rating_sum + 1, rating_count = rating_count + 1 WHERE user_id = ?', o.courier_id);
  const n = faultsOf(c);
  const consequence = { store: 'إيقاف المتجر مؤقتاً', courier: 'إيقاف حساب المندوب مؤقتاً', customer: 'تقييد الحساب' }[k.respondent];
  if (n === 2) toRespondent(c, `⚠️ تنبيه: دي ثاني شكوى مثبتة عليك خلال 30 يوم.${k.respondent !== 'customer' ? ' كل شكوى مثبتة بتنحسب كتقييم نجمة واحدة،' : ''} وتكرارها ممكن يؤدي إلى ${consequence}. نتمنى الانتباه 🙏`);
  if (n >= 3) {
    for (const u of q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) notify(u.id, `🚨 ${name}: ${n} شكاوى مثبتة خلال 30 يوم`, `مقترح الفريق: ${consequence} أو إنذار نهائي — القرار لك`, { store: '#/merchants', courier: '#/couriers', customer: '#/customers' }[k.respondent]);
    officeRecord(c, `${name} عليه ${n} شكاوى مثبتة خلال 30 يوم. اقترحت على المدير ${consequence} أو إنذار نهائي — القرار للمدير.`);
  }
}

// ---------------- routing from the chat ----------------
const sideOf = (c, user) => {
  const k = K(c);
  if (partyUser(c, k.respondent)?.id === user.id) return 'respondent';
  if (partyUser(c, k.complainant)?.id === user.id) return 'complainant';
  return null;
};
/** Handle a case choice from either side. Returns true when the choice belonged to a case. */
export function handleChoice(user, choiceId) {
  const m = /^(case|remedy):([a-z]+):(\d+)$/.exec(choiceId || '');
  if (!m) return false;
  const c = get(Number(m[3]));
  if (!c) return true;
  const side = sideOf(c, user);
  if (!side) return true;
  if (['resolved', 'closed'].includes(c.status)) { // an archived case never comes back from the parties' side
    const t = openThread(user);
    if (t) sys(t, `القضية ${c.code} مقفولة ومؤرشفة. لو عندك مشكلة جديدة اكتبها هنا وتبدأ قضية جديدة.`);
    return true;
  }
  const label = { ...K(c).labels, refund: '💸 نرجّع المبلغ كامل', replace: '🍽️ نجهز بديل / الناقص', done: '✅ تم', accept: '👍 مقتنع', object: '👎 غير مقتنع', ok: '✅ تمام', not: '❌ لا' }[m[2]];
  const echo = () => addMsg(sideThread(c, side), 'user', label || m[2]);
  if (side === 'respondent' && m[1] === 'case' && ['admit', 'explain', 'reject'].includes(m[2])) { echo(); respondentChoice(get(c.id), m[2]); }
  else if (side === 'respondent' && m[1] === 'remedy' && ['refund', 'replace'].includes(m[2])) { echo(); respondentRemedy(get(c.id), m[2]); }
  else if (side === 'respondent' && m[1] === 'remedy' && m[2] === 'done') { echo(); respondentDone(get(c.id)); }
  else if (side === 'complainant' && ['accept', 'object', 'ok', 'not'].includes(m[2])) { echo(); complainantChoice(get(c.id), m[2]); }
  return true;
}
/**
 * Free text written in a conversation that belongs to an open case. Returns true when the case consumed it:
 * the respondent's explanation / apology / transfer reference, the complainant's extra details, or the joint room.
 */
export function partyText(user, thread, text) {
  const body = String(text).trim();
  const cases = q.all(`SELECT * FROM dispute_cases WHERE (customer_thread_id = ? OR store_thread_id = ?) AND status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY id`, thread.id, thread.id, ...ACTIVE);
  for (const c of cases) {
    const side = sideOf(c, user);
    if (c.joint && c.status === 'awaiting_manager' && side) { mirror(c, side, body); return true; }
    if (side !== 'respondent' || !RESPONDENT_TEXT.includes(c.status) || c.store_thread_id !== thread.id) continue;
    const k = K(c);
    if (c.status === 'awaiting_refund_ref') {
      askConfirm(upd(c, { remedy_ref: body.slice(0, 60) }, { who: k.respondent, what: 'refund_ref', text: body.slice(0, 60) }));
      return true;
    }
    if (c.status === 'awaiting_apology') {
      askConfirm(upd(c, { store_note: body.slice(0, 1500) }, { who: k.respondent, what: 'apology', text: body.slice(0, 400) }));
      return true;
    }
    const resp = c.status === 'awaiting_store' ? 'explain' : c.store_response;
    const cc = upd(c, { status: 'awaiting_customer', store_response: resp, store_note: body.slice(0, 1500) }, { who: k.respondent, what: 'note', text: body.slice(0, 400) });
    toRespondent(cc, 'وصلني ردك ✅ نقلته للطرف التاني، وحأبلغك بموقفه.');
    toComplainant(cc, `رد ${partyName(c, k.respondent)}:\n«${body.slice(0, 700)}»\n\nهل الرد ده مقنع ليك؟`, { choices: [choice(`case:accept:${c.id}`, '👍 مقتنع، اقفل الموضوع'), choice(`case:object:${c.id}`, '👎 غير مقتنع')] });
    return true;
  }
  const mine = cases.find((c) => sideOf(c, user) === 'complainant' && c.customer_thread_id === thread.id && c.status !== 'awaiting_manager');
  if (mine) {
    upd(mine, {}, { who: K(mine).complainant, what: 'note', text: body.slice(0, 400) });
    toComplainant(mine, `أضفت كلامك للقضية ${mine.code} ✅ الحالة الآن: ${CASE_STATUS_AR[mine.status]}. حأرجع ليك أول ما يحصل جديد.`);
    return true;
  }
  return false;
}

/** Deadlines (worker): silent respondent → reminder → manager; a remedy not carried out in 3 h → manager. */
export function disputeSla() {
  for (const c of q.all("SELECT * FROM dispute_cases WHERE status IN ('awaiting_store','awaiting_store_note','awaiting_apology') AND deadline_at IS NOT NULL AND julianday(deadline_at) < julianday('now') LIMIT 20")) {
    if (!c.reminded_at) {
      const cc = upd(c, { reminded_at: nowSql(), deadline_at: plusMin(K(c).minutes) }, { who: K(c).mediator, what: 'reminded_store' });
      toRespondent(cc, `⏰ تذكير: القضية ${c.code} لسه منتظرة ردك. لو ما وصلنا رد حتتحول للإدارة مباشرة.`);
    } else toManager(c, `${ROLE_AR[K(c).respondent]} ما رد على القضية خلال المهلة رغم التذكير`);
  }
  for (const c of q.all("SELECT * FROM dispute_cases WHERE status IN ('remedy_in_progress','awaiting_refund_ref','awaiting_remedy') AND (julianday('now') - julianday(updated_at)) * 24 >= 3 LIMIT 20")) toManager(c, 'التعويض ما اتنفّذ خلال 3 ساعات');
}

// ---------------- views ----------------
export function caseView(c) {
  if (!c) return null;
  const k = K(c), order = orderOf(c);
  return { id: c.id, code: c.code, kind: c.kind, kindAr: k.title, complainant: { role: k.complainant, roleAr: ROLE_AR[k.complainant], name: partyName(c, k.complainant) }, respondent: { role: k.respondent, roleAr: ROLE_AR[k.respondent], name: partyName(c, k.respondent) },
    mediator: k.mediator, status: c.status, statusAr: CASE_STATUS_AR[c.status] || c.status, order: { id: order.id, code: order.code, total: order.total, status: order.status },
    store: { id: c.store_id, name: partyName(c, 'store') }, customer: { id: c.customer_id, name: partyUser(c, 'customer')?.name },
    claim: c.claim, storeResponse: c.store_response, storeNote: c.store_note, remedy: c.remedy, remedyAr: REMEDY_AR[c.remedy] || null, remedyRef: c.remedy_ref,
    refundEligible: !!c.refund_eligible, remedyMode: k.admit, joint: !!c.joint, fault: !!c.fault, coupon: c.coupon_code, outcome: c.outcome, createdAt: c.created_at, log: JSON.parse(c.log || '[]'),
    respondentFaults30d: faultsOf(c), storeFaults30d: faultsOf(c) };
}
export const casesForThread = (threadId) => q.all('SELECT * FROM dispute_cases WHERE customer_thread_id = ? OR store_thread_id = ? ORDER BY id DESC LIMIT 5', threadId, threadId).map(caseView);
export const getCase = (id) => caseView(get(id));
export const openCasesCount = () => q.get(`SELECT COUNT(*) AS n FROM dispute_cases WHERE status IN (${ACTIVE.map(() => '?').join(',')})`, ...ACTIVE).n;
