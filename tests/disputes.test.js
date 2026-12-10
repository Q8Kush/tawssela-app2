// Omar mediates customer ↔ store: full cycle, refund policy, 10% gift coupon, deadlines, manager, joint room, repeat faults.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-dsp-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY;
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const C = await import('../server/lib/appchat.js');
const D = await import('../server/lib/disputes.js');
const { validatePromo } = await import('../server/lib/orders.js');

openDb();
seed({ demo: true });
const owner = q.get("SELECT * FROM users WHERE role = 'super_admin' LIMIT 1") || { id: 1 };
const deliveredOrder = () => q.get("SELECT o.* FROM orders o WHERE o.status = 'DELIVERED' AND NOT EXISTS (SELECT 1 FROM dispute_cases d WHERE d.order_id = o.id) ORDER BY o.id DESC LIMIT 1");
const people = (o) => ({ cust: q.get('SELECT * FROM users WHERE id = ?', o.customer_id), merch: q.get('SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', o.store_id) });
const custMsgs = (c) => C.threadView(C.reload(D.getCase(c.id) && q.get('SELECT customer_thread_id FROM dispute_cases WHERE id = ?', c.id).customer_thread_id)).messages;
const storeMsgs = (c) => C.threadView(C.reload(q.get('SELECT store_thread_id FROM dispute_cases WHERE id = ?', c.id).store_thread_id)).messages;
const lastChoices = (msgs) => [...msgs].reverse().find((m) => m.meta?.choices)?.meta.choices.map((x) => x.id) || [];
const settle = async () => { for (let i = 0; i < 50 && C._test.queues.size; i++) await new Promise((r) => setTimeout(r, 20)); };

test('chat complaint about an order → Omar opens a case with the store; store admits → replacement → customer confirms → 10% gift coupon', async () => {
  const o = deliveredOrder();
  const { cust, merch } = people(o);
  C.sendFromUser(cust, { choice: 'dept:complaint', orderId: o.id });
  C.sendFromUser(cust, { text: `الطلب ${o.code} وصل ناقص صنف والأكل بارد` });
  await settle();
  let c = q.get('SELECT * FROM dispute_cases WHERE order_id = ?', o.id);
  assert.ok(c, 'case opened');
  assert.equal(c.status, 'awaiting_store');
  assert.equal(c.refund_eligible, 0, 'delivered and not ruined → no refund option');
  assert.ok(c.complaint_id, 'linked to a real complaint');
  assert.match(custMsgs(c).at(-1).body, /فتحت قضية رسمية/);
  assert.deepEqual(lastChoices(storeMsgs(c)), [`case:admit:${c.id}`, `case:explain:${c.id}`, `case:reject:${c.id}`]);

  C.sendFromUser(merch, { choice: `case:admit:${c.id}` });
  assert.deepEqual(lastChoices(storeMsgs(c)), [`remedy:replace:${c.id}`], 'refund not offered for a delivered, non-ruined order');
  C.sendFromUser(merch, { choice: `remedy:refund:${c.id}` }); // not allowed → ignored
  assert.equal(D.getCase(c.id).status, 'awaiting_remedy');
  C.sendFromUser(merch, { choice: `remedy:replace:${c.id}` });
  C.sendFromUser(merch, { choice: `remedy:done:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'awaiting_customer_confirm');
  assert.deepEqual(lastChoices(custMsgs(c)), [`remedy:ok:${c.id}`, `remedy:not:${c.id}`]);

  C.sendFromUser(cust, { choice: `remedy:ok:${c.id}` });
  const k = D.getCase(c.id);
  assert.equal(k.status, 'resolved');
  assert.ok(k.fault);
  assert.match(k.coupon, /^SORRY/);
  const promo = q.get('SELECT * FROM promo_codes WHERE code = ?', k.coupon);
  assert.equal(promo.value, 10); assert.equal(promo.type, 'percent'); assert.equal(promo.user_id, cust.id);
  assert.ok(custMsgs(c).some((m) => m.body.includes(k.coupon)), 'customer got the coupon in the chat');
  assert.equal(q.get('SELECT status FROM complaints WHERE id = ?', c.complaint_id).status, 'resolved');
  // the coupon works only for this customer
  const ctx = { cityId: q.get('SELECT city_id FROM stores WHERE id = ?', o.store_id).city_id, vertical: 'restaurant', subtotal: 10000, deliveryFee: 1000 };
  assert.equal(validatePromo(k.coupon, { ...ctx, userId: cust.id }).discount, 1000);
  assert.throws(() => validatePromo(k.coupon, { ...ctx, userId: cust.id + 999 }), /خاص بعميل آخر/);
});

test('ruined / not delivered → full refund allowed; the store writes the transfer reference; customer says not received → manager', () => {
  const o = deliveredOrder();
  const { cust, merch } = people(o);
  const c = D.openCase({ orderId: o.id, customerId: cust.id, claim: 'الأكل وصل تالف تماماً ومسكوب' });
  assert.equal(c.refund_eligible, 1);
  C.sendFromUser(merch, { choice: `case:admit:${c.id}` });
  assert.deepEqual(lastChoices(storeMsgs(c)), [`remedy:refund:${c.id}`, `remedy:replace:${c.id}`]);
  C.sendFromUser(merch, { choice: `remedy:refund:${c.id}` });
  C.sendFromUser(merch, { choice: `remedy:done:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'awaiting_refund_ref');
  C.sendFromUser(merch, { text: 'TRX-778899' });
  assert.equal(D.getCase(c.id).remedyRef, 'TRX-778899');
  assert.match(custMsgs(c).at(-1).body, /TRX-778899/);
  C.sendFromUser(cust, { choice: `remedy:not:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'awaiting_manager');
  assert.equal(C.reload(q.get('SELECT customer_thread_id FROM dispute_cases WHERE id = ?', c.id).customer_thread_id).stage, 'manager');
});

test('store explains → customer not convinced → manager rules for the store; the joint room relays messages both ways', () => {
  const o = deliveredOrder();
  const { cust, merch } = people(o);
  const c = D.openCase({ orderId: o.id, customerId: cust.id, claim: 'الطلب اتأخر' });
  C.sendFromUser(merch, { choice: `case:explain:${c.id}` });
  C.sendFromUser(merch, { text: 'الطلب اتجهز في 10 دقايق والتأخير كان من زحمة الطريق' });
  assert.equal(D.getCase(c.id).status, 'awaiting_customer');
  assert.match(custMsgs(c).at(-1).body, /زحمة الطريق/);
  C.sendFromUser(cust, { choice: `case:object:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'awaiting_manager');
  D.managerAction(owner, c.id, 'joint');
  C.sendFromUser(cust, { text: 'انتظرت ساعة كاملة' });
  assert.ok(storeMsgs(c).some((m) => /انتظرت ساعة كاملة/.test(m.body)), 'customer → store');
  C.sendFromUser(merch, { text: 'نعتذر جداً' });
  assert.ok(custMsgs(c).some((m) => /نعتذر جداً/.test(m.body)), 'store → customer');
  assert.ok(!custMsgs(c).some((m) => m.body.includes(merch.phone)), 'no phone numbers shared');
  D.managerAction(owner, c.id, 'store_right');
  const k = D.getCase(c.id);
  assert.equal(k.status, 'resolved'); assert.equal(k.fault, false); assert.equal(k.coupon, null);
});

test('silent store: reminder after the deadline, then the manager; repeated proven faults warn the store and alert the owner', () => {
  const o = deliveredOrder();
  const { cust, merch } = people(o);
  const c = D.openCase({ orderId: o.id, customerId: cust.id, claim: 'ناقص صنف' });
  q.run("UPDATE dispute_cases SET deadline_at = datetime('now','-1 minute') WHERE id = ?", c.id);
  D.disputeSla();
  assert.ok(storeMsgs(c).at(-1).body.includes('تذكير'));
  q.run("UPDATE dispute_cases SET deadline_at = datetime('now','-1 minute') WHERE id = ?", c.id);
  D.disputeSla();
  assert.equal(D.getCase(c.id).status, 'awaiting_manager');
  D.managerAction(owner, c.id, 'customer_right');
  C.sendFromUser(merch, { choice: `remedy:replace:${c.id}` });
  C.sendFromUser(merch, { choice: `remedy:done:${c.id}` });
  C.sendFromUser(cust, { choice: `remedy:ok:${c.id}` });
  // another proven fault on the same store within 30 days
  const faults = () => q.get("SELECT COUNT(*) AS n FROM dispute_cases WHERE store_id = ? AND fault = 1", o.store_id).n;
  while (faults() < 2) {
    const o2 = q.get("SELECT * FROM orders o WHERE store_id = ? AND status = 'DELIVERED' AND NOT EXISTS (SELECT 1 FROM dispute_cases d WHERE d.order_id = o.id) LIMIT 1", o.store_id);
    const p2 = people(o2);
    const c2 = D.openCase({ orderId: o2.id, customerId: p2.cust.id, claim: 'ناقص' });
    C.sendFromUser(merch, { choice: `case:admit:${c2.id}` });
    C.sendFromUser(merch, { choice: `remedy:replace:${c2.id}` });
    C.sendFromUser(merch, { choice: `remedy:done:${c2.id}` });
    C.sendFromUser(p2.cust, { choice: `remedy:ok:${c2.id}` });
  }
  const all = q.all('SELECT body FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id WHERE t.user_id = ?', merch.id).map((m) => m.body);
  assert.ok(all.some((b) => /تنبيه: دي ثاني شكوى مثبتة/.test(b)), 'second proven fault in 30 days → written warning');
  assert.ok(q.get('SELECT rating_count FROM stores WHERE id = ?', o.store_id).rating_count > 0, 'each proven fault counts as a 1-star rating');
});

test('the complaint form also opens the case', async () => {
  const { registerComplaints } = await import('../server/routes/complaints.js');
  const routes = [];
  registerComplaints({ post: (p, ...h) => routes.push(['POST', p, h]), get: (p, ...h) => routes.push(['GET', p, h]) });
  const [, , h] = routes.find(([m, p]) => m === 'POST' && p === '/api/customer/orders/:id/complaint');
  const o = deliveredOrder();
  const { cust } = people(o);
  h.at(-1)({ user: cust, params: { id: o.id }, body: { category: 'quality', subject: 'الأكل بارد', body: 'وصل بارد جداً' } });
  const c = q.get('SELECT * FROM dispute_cases WHERE order_id = ?', o.id);
  assert.ok(c && c.status === 'awaiting_store');
  assert.match(custMsgs(c).at(-1).body, /فتحت قضية رسمية/);
});

// ---------------- every pair of parties ----------------
const withCourier = () => q.get("SELECT o.* FROM orders o WHERE o.status = 'DELIVERED' AND o.courier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dispute_cases d WHERE d.order_id = o.id) ORDER BY o.id DESC LIMIT 1");
const courierOf = (o) => q.get('SELECT * FROM users WHERE id = ?', o.courier_id);

test('customer → courier: the complaint mentions the courier; the courier apologizes; customer accepts → fault on the courier + coupon', async () => {
  const o = withCourier();
  const { cust } = people(o);
  const cour = courierOf(o);
  C.sendFromUser(cust, { choice: 'dept:complaint', orderId: o.id });
  C.sendFromUser(cust, { text: `المندوب في الطلب ${o.code} اتكلم معاي بطريقة سيئة` });
  await settle();
  const c = q.get("SELECT * FROM dispute_cases WHERE order_id = ? AND kind = 'customer_courier'", o.id);
  assert.ok(c, 'case opened against the courier');
  assert.deepEqual(lastChoices(storeMsgs(c)), [`case:admit:${c.id}`, `case:explain:${c.id}`, `case:reject:${c.id}`]);
  assert.equal(C.reload(c.store_thread_id).user_id, cour.id, 'the courier got the case');
  C.sendFromUser(cour, { choice: `case:admit:${c.id}` });
  C.sendFromUser(cour, { text: 'أعتذر جداً كان يوم صعب، وما حيتكرر' });
  assert.match(custMsgs(c).at(-1).body, /أعتذر جداً/);
  C.sendFromUser(cust, { choice: `remedy:ok:${c.id}` });
  const k = D.getCase(c.id);
  assert.equal(k.status, 'resolved'); assert.ok(k.fault); assert.match(k.coupon, /^SORRY/);
  assert.ok(q.get('SELECT rating_count FROM courier_profiles WHERE user_id = ?', cour.id).rating_count > 0);
});

test('store → courier from the store chat (the target is understood from the words)', async () => {
  const o = withCourier();
  const { merch } = people(o);
  const cour = courierOf(o);
  C.sendFromUser(merch, { choice: 'dept:dispute', orderId: o.id });
  C.sendFromUser(merch, { text: `المندوب في الطلب ${o.code} اتأخر ساعة في الاستلام وكان متعصب` });
  await settle();
  const c = q.get("SELECT * FROM dispute_cases WHERE order_id = ? AND kind = 'store_courier'", o.id);
  assert.ok(c);
  assert.equal(C.reload(c.store_thread_id).user_id, cour.id);
  C.sendFromUser(cour, { choice: `case:explain:${c.id}` });
  C.sendFromUser(cour, { text: 'كان في حادث في الطريق' });
  assert.equal(D.getCase(c.id).status, 'awaiting_customer');
  C.sendFromUser(merch, { choice: `case:accept:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'resolved');
  assert.equal(D.getCase(c.id).fault, false);
});

test('courier → ? when the target is unclear the courier is asked; courier → customer; manager rules for the courier', async () => {
  const o = withCourier();
  const { cust } = people(o);
  const cour = courierOf(o);
  C.sendFromUser(cour, { choice: 'dept:dispute', orderId: o.id });
  C.sendFromUser(cour, { text: `في مشكلة في الطلب ${o.code} انتظرت كتير` });
  await settle();
  const t = C.myThread(cour);
  assert.deepEqual(t.messages.at(-1).meta.choices.map((x) => x.id), [`against:customer:${o.id}`, `against:store:${o.id}`]);
  C.sendFromUser(cour, { choice: `against:customer:${o.id}` });
  const c = q.get("SELECT * FROM dispute_cases WHERE order_id = ? AND kind = 'courier_customer'", o.id);
  assert.ok(c);
  assert.equal(C.reload(c.store_thread_id).user_id, cust.id, 'the customer is asked politely');
  C.sendFromUser(cust, { choice: `case:reject:${c.id}` });
  C.sendFromUser(cust, { text: 'كنت في الصلاة ورديت بعد 10 دقايق' });
  C.sendFromUser(cour, { choice: `case:object:${c.id}` });
  assert.equal(D.getCase(c.id).status, 'awaiting_manager');
  D.managerAction(owner, c.id, 'customer_right');
  const k = D.getCase(c.id);
  assert.equal(k.status, 'resolved'); assert.ok(k.fault); assert.equal(k.coupon, null, 'no coupon when the complainant is not a customer');
});

test('payment dispute: «I transferred but it is not confirmed» → Maryam asks the store; store confirms the money arrived', async () => {
  const o = q.get("SELECT * FROM orders WHERE payment_method = 'direct_store' AND status NOT IN ('CANCELLED','REJECTED') AND NOT EXISTS (SELECT 1 FROM dispute_cases d WHERE d.order_id = orders.id) ORDER BY id DESC LIMIT 1");
  q.run("UPDATE orders SET payment_status = 'pending' WHERE id = ?", o.id);
  const { cust, merch } = people(o);
  C.sendFromUser(cust, { choice: 'dept:payment', orderId: o.id });
  C.sendFromUser(cust, { text: 'حولت المبلغ من ساعة والمتجر ما أكد الدفع' });
  await settle();
  const c = q.get("SELECT * FROM dispute_cases WHERE order_id = ? AND kind = 'customer_store_payment'", o.id);
  assert.ok(c);
  assert.match(storeMsgs(c).find((m) => m.key === 'maryam').body, /راجعوا حسابكم البنكي/);
  C.sendFromUser(merch, { choice: `case:admit:${c.id}` });
  const k = D.getCase(c.id);
  assert.equal(k.status, 'resolved'); assert.equal(k.fault, false, 'not a fault, just a late confirmation');
  assert.match(custMsgs(c).at(-1).body, /المبلغ وصلهم/);
});

test('statement dispute: Maryam acknowledges in the store chat, the manager sees it, and she reports the outcome', async () => {
  const S = await import('../server/lib/statements.js');
  const st = q.get("SELECT * FROM statements WHERE party_type = 'store' ORDER BY id DESC LIMIT 1");
  if (!st) return;
  q.run("UPDATE statements SET status = 'awaiting_confirmation' WHERE id = ?", st.id);
  const owner2 = q.get('SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', st.party_id);
  S.partyDispute(st.id, owner2, 'العمولة محسوبة على طلب ملغي');
  await new Promise((r) => setTimeout(r, 50));
  const t = C.myThread(owner2);
  assert.match(t.messages.at(-1).body, /استلمت اعتراضكم على كشف التسوية/);
  assert.equal(t.stage, 'manager');
  S.cancelStatement(st.id, owner, 'تصحيح العمولة');
  await new Promise((r) => setTimeout(r, 50));
  assert.match(C.myThread(owner2).messages.at(-1).body, /حيصدر كشف جديد مصحح/);
});

test('a closed case archives both sides\' conversations; fresh ones start with the outcome; only the management can reopen', async () => {
  const o = deliveredOrder();
  const { cust, merch } = people(o);
  q.run("UPDATE chat_threads SET stage = 'closed' WHERE user_id IN (?, ?)", cust.id, merch.id);
  const c = D.openCase({ orderId: o.id, customerId: cust.id, claim: 'ناقص صنف' });
  const ct = q.get('SELECT customer_thread_id AS a, store_thread_id AS b FROM dispute_cases WHERE id = ?', c.id);
  C.sendFromUser(merch, { choice: `case:admit:${c.id}` });
  C.sendFromUser(merch, { choice: `remedy:replace:${c.id}` });
  C.sendFromUser(merch, { choice: `remedy:done:${c.id}` });
  C.sendFromUser(cust, { choice: `remedy:ok:${c.id}` });
  await new Promise((r) => setImmediate(r));
  assert.equal(C.reload(ct.a).stage, 'closed'); assert.equal(C.reload(ct.b).stage, 'closed');
  const k = D.getCase(c.id);
  const fc = C.myThread(cust), fm = C.myThread(merch);
  assert.ok(fc.id !== ct.a && fm.id !== ct.b, 'both sides see new conversations');
  assert.ok(fc.messages[0].body.includes(k.code) && fc.messages[0].body.includes(k.coupon), 'the outcome and the coupon are carried over');
  assert.ok(!fm.messages[0].body.includes('SORRY'), 'the store does not see the coupon');
  // writing again never touches the archived case
  C.sendFromUser(cust, { choice: `remedy:not:${c.id}` });
  C.sendFromUser(merch, { text: 'رسالة بعد الإقفال' });
  assert.equal(D.getCase(c.id).status, 'resolved');
  assert.ok(!q.get("SELECT 1 FROM chat_messages WHERE thread_id = ? AND body = 'رسالة بعد الإقفال'", ct.b));
  // the management may reopen it
  D.managerAction(owner, c.id, 'reopen');
  assert.equal(D.getCase(c.id).status, 'awaiting_manager');
  assert.notEqual(C.reload(ct.a).stage, 'closed');
  assert.equal(C.myThread(cust).id, ct.a);
});
