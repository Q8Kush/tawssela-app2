// In-app support chat: reception → department AI employee → manager; real data only; never a money promise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-chat-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY;
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const C = await import('../server/lib/appchat.js');
const L = await import('../server/ai/llm.js');

openDb();
seed({ demo: true });
const user = (role) => q.get("SELECT * FROM users WHERE role = ? AND status = 'active' ORDER BY id LIMIT 1", role);
const settle = async () => { for (let i = 0; i < 50 && C._test.queues.size; i++) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 20)); };
const msgs = (u) => C.myThread(u).messages;
const reset = (u) => q.run("UPDATE chat_threads SET stage = 'closed' WHERE user_id = ?", u.id);

let reply = null; // what the fake model answers
const prompts = [];
function fakeModel() {
  process.env.GROQ_API_KEY = 'test-groq';
  L.resetLlmState();
  L.setLlmTransport(async (p, body, pth) => {
    if (pth === '/models') return { data: [{ id: 'llama-3.3-70b-versatile' }] };
    prompts.push(body.messages[0].content);
    if (reply === 'down') throw Object.assign(new Error('groq 503'), { httpStatus: 503 });
    return { choices: [{ message: { content: JSON.stringify(typeof reply === 'function' ? reply(body) : reply) } }], usage: { prompt_tokens: 100, completion_tokens: 40 } };
  });
}

test('opening the chat greets with the departments for the person\'s role', () => {
  const m = C.myThread(user('merchant')) || C.threadView(C.openThread(user('merchant')));
  const t = C.openThread(user('merchant'));
  const first = C.threadView(t).messages[0];
  assert.equal(first.key, 'sarah');
  assert.ok(first.meta.choices.some((c) => c.id === 'dept:finance'), 'merchant sees the finance department');
  assert.ok(C.openThread(user('courier')) && C.threadView(C.openThread(user('courier'))).messages[0].meta.choices.some((c) => c.id === 'dept:delivery'));
  assert.ok(m);
});

test('without AI: a complaint about an order is routed to Omar, filed as a real complaint, and a case is opened with the store', async () => {
  const cust = user('customer');
  reset(cust);
  const order = q.get('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 1', cust.id);
  C.sendFromUser(cust, { text: `عندي شكوى الطلب ${order.code} اتأخر كتير والأكل جا بارد` });
  await settle();
  const t = C.myThread(cust);
  assert.equal(t.dept, 'complaint');
  assert.ok(t.complaint?.code?.startsWith('CMP-'), 'a real complaint was filed');
  assert.equal(q.get('SELECT order_id FROM complaints WHERE id = ?', t.complaint.id).order_id, order.id, 'linked to the order');
  assert.ok(q.get("SELECT 1 FROM dispute_cases WHERE complaint_id = ? AND status = 'awaiting_store'", t.complaint.id), 'Omar opened a case with the store');
  assert.ok(t.messages.some((m) => /تم تحويلك إلى/.test(m.body)));
  assert.match(t.messages.at(-1).body, /فتحت قضية رسمية/);
});

test('without AI: a complaint with no order goes straight to the manager', async () => {
  const cust = q.get("SELECT * FROM users u WHERE role = 'customer' AND status = 'active' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = u.id) LIMIT 1");
  if (!cust) return;
  C.sendFromUser(cust, { text: 'عندي شكوى على تعامل المندوب معاي امبارح' });
  await settle();
  const t = C.myThread(cust);
  assert.equal(t.stage, 'manager', 'no AI → straight to the manager, never left waiting');
  assert.ok(C.listThreads({ stage: 'manager' }).some((x) => x.id === t.id));
  assert.ok(C.managerWaiting() >= 1);
});

test('the manager answers in the same chat; can hand back to a department or close', async () => {
  const owner = q.get("SELECT * FROM users WHERE role = 'super_admin' LIMIT 1") || { id: 1 };
  const cust = user('customer');
  const t = C.myThread(cust);
  C.staffReply(owner, t.id, 'أهلاً، راجعت طلبك وحنتواصل مع المتجر.');
  assert.equal(C.myThread(cust).messages.at(-1).sender, 'staff');
  assert.equal(C.myThread(cust).messages.at(-1).name, 'المدير');
  C.staffAction(owner, t.id, 'handback', 'order');
  assert.equal(C.myThread(cust).stage, 'dept');
  C.staffAction(owner, t.id, 'close');
  assert.equal(C.reload(t.id).stage, 'closed', 'archived');
  const fresh = C.myThread(cust);
  assert.notEqual(fresh.id, t.id, 'the person sees a fresh conversation at once');
  assert.equal(fresh.stage, 'reception');
  assert.match(fresh.messages[0].body, /أغلقت الإدارة محادثتك السابقة/);
  C.sendFromUser(cust, { text: 'سلام' });
  assert.equal(C.reload(t.id).messages, undefined);
  assert.ok(!q.get("SELECT 1 FROM chat_messages WHERE thread_id = ? AND body = 'سلام'", t.id), 'never written into the archived conversation');
  assert.ok(C.listThreads({ stage: 'closed' }).some((x) => x.id === t.id), 'the management still sees it');
  // only the management can bring it back
  C.staffAction(owner, t.id, 'reopen');
  assert.equal(C.reload(t.id).stage, 'manager');
  assert.equal(C.myThread(cust).id, t.id, 'the reopened conversation is shown again');
});

test('with AI: reception routes by meaning, the department employee answers from real data', async () => {
  fakeModel();
  const m = user('merchant');
  reset(m);
  reply = { reply: 'رصيد متجرك الحالي حسب السجل موضح في الكشف الأخير، والكشف الجديد يصدر نهاية الأسبوع.', escalate: false, transfer: '', resolved: false };
  C.sendFromUser(m, { text: 'كم رصيدي وأي كشف التسوية القادم؟' });
  await settle();
  const t = C.myThread(m);
  assert.equal(t.dept, 'finance', 'money question → finance');
  assert.equal(t.with.name, 'مريم');
  assert.equal(t.messages.at(-1).key, 'maryam');
  assert.match(prompts.at(-1), /"balance"/, 'the employee sees the store\'s real balance');
  assert.equal(t.stage, 'dept');
});

test('with AI: a money promise is never shown — the case goes to the manager instead', async () => {
  const cust = user('customer');
  reset(cust);
  C.sendFromUser(cust, { choice: 'dept:payment' });
  reply = { reply: 'أكيد حنرجع ليك فلوسك كاملة خلال ساعة.', escalate: false, transfer: '', resolved: false };
  C.sendFromUser(cust, { text: 'اتخصم مني المبلغ مرتين' });
  await settle();
  const t = C.myThread(cust);
  assert.ok(!t.messages.some((x) => /حنرجع ليك فلوسك/.test(x.body)), 'the promise was dropped');
  assert.equal(t.stage, 'manager');
});

test('with AI: the employee can transfer to another department; asking for the manager escalates at once', async () => {
  const c = user('courier');
  reset(c);
  C.sendFromUser(c, { choice: 'dept:delivery' });
  let n = 0;
  reply = () => (++n === 1 ? { reply: 'ده سؤال مالي، بحوّلك لمريم.', transfer: 'finance' } : { reply: 'أرباحك المستحقة حسب السجل ظاهرة في صفحة أرباحي.', transfer: '' });
  C.sendFromUser(c, { text: 'ليه أرباحي ما نزلت؟' });
  await settle();
  let t = C.myThread(c);
  assert.equal(t.dept, 'finance');
  assert.equal(t.messages.at(-1).key, 'maryam');
  C.sendFromUser(c, { choice: 'manager' });
  t = C.myThread(c);
  assert.equal(t.stage, 'manager');
});

test('with AI down twice the case is escalated; resolved chats can be rated', async () => {
  const cust = user('customer');
  reset(cust);
  C.sendFromUser(cust, { choice: 'dept:other' });
  reply = 'down';
  C.sendFromUser(cust, { text: 'عندي سؤال عن الحساب البنكي للمتجر' });
  await settle();
  C.sendFromUser(cust, { text: 'لسه منتظر' });
  await settle();
  assert.equal(C.myThread(cust).stage, 'manager');
  reply = { reply: 'تمام', resolved: true };
  reset(cust);
  C.sendFromUser(cust, { text: 'شكراً' });
  const before = C.myThread(cust).id;
  C.sendFromUser(cust, { choice: 'resolved' });
  assert.equal(C.reload(before).stage, 'closed');
  const fresh = C.myThread(cust);
  assert.notEqual(fresh.id, before);
  assert.deepEqual(fresh.messages[0].meta.choices.map((x) => x.id).slice(0, 2), [`rate:5:${before}`, `rate:4:${before}`], 'rating for the archived one is offered in the new one');
  C.rateThread(cust, before, 5);
  assert.equal(q.get('SELECT rating FROM chat_threads WHERE id = ?', before).rating, 5);
});

test('human desks: the AI employee hands over to the human of the same speciality; «الإدارة» from there goes to the owner', async () => {
  const owner = q.get("SELECT * FROM users WHERE role = 'super_admin' LIMIT 1");
  const custs = q.all("SELECT * FROM users WHERE role = 'customer' AND status = 'active' ORDER BY id DESC LIMIT 3");
  let cust = custs[0];
  reset(cust);
  // no human desk yet → the management (the owner)
  let t = C.myThread(cust) || C.openThread(cust);
  C.sendFromUser(cust, { choice: 'manager' });
  t = C.reload(t.id);
  assert.equal(t.stage, 'manager');
  assert.equal(t.human_level, 'management', 'no desk employee → straight to the management');
  cust = custs[1]; reset(cust);
  // a customer-service employee takes Sarah's desk
  const emp = Number(q.run("INSERT INTO users(role, name, phone, password_hash, owner_approved_at, chat_desks) VALUES ('staff','هبة أحمد','0911777888','x',datetime('now'),'[\"sarah\"]')").lastInsertRowid);
  const other = Number(q.run("INSERT INTO users(role, name, phone, password_hash, owner_approved_at, chat_desks) VALUES ('staff','عادل','0911777889','x',datetime('now'),'[\"omar\"]')").lastInsertRowid);
  t = C.openThread(cust);
  C.sendFromUser(cust, { choice: 'manager' });
  t = C.reload(t.id);
  assert.equal(t.human_level, 'desk');
  assert.equal(t.desk_staff_id, emp, 'Sarah\'s conversation → the customer-service human');
  let v = C.myThread(cust);
  assert.equal(v.with.name, 'هبة');
  assert.ok(v.atDesk);
  assert.match(v.messages.at(-1).body, /تم تحويل محادثتك إلى هبة/);
  // only her (and the owner) see it
  const heba = { id: emp, role: 'staff' }, adel = { id: other, role: 'staff' };
  assert.ok(C.listThreads({ stage: 'manager', viewer: heba }).some((x) => x.id === t.id));
  assert.ok(!C.listThreads({ stage: 'manager', viewer: adel }).some((x) => x.id === t.id), 'another desk does not see it');
  assert.ok(C.staffSees(owner, t) && C.staffSees(heba, t) && !C.staffSees(adel, t));
  assert.equal(C.managerWaiting(heba), 1);
  // she answers under her own name and department
  C.staffReply({ id: emp, role: 'staff', name: 'هبة أحمد' }, t.id, 'أهلاً، معاك هبة — شنو المشكلة؟');
  v = C.myThread(cust);
  assert.equal(v.messages.at(-1).name, 'هبة');
  assert.equal(v.messages.at(-1).title, 'خدمة العملاء');
  // the person asks for the management again → the owner
  C.sendFromUser(cust, { choice: 'manager' });
  t = C.reload(t.id);
  assert.equal(t.human_level, 'management');
  assert.match(C.myThread(cust).messages.at(-1).body, /للإدارة مباشرة/);
  // or she raises it herself
  cust = custs[2]; reset(cust);
  t = C.openThread(cust);
  C.sendFromUser(cust, { choice: 'manager' });
  C.staffAction({ id: emp, role: 'staff', name: 'هبة أحمد' }, t.id, 'to_management');
  assert.equal(C.reload(t.id).human_level, 'management');
  q.run('UPDATE users SET status = ? WHERE id IN (?,?)', 'suspended', emp, other);
});
