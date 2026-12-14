// WhatsApp support desk: instant answers from real data, grounded AI layer with safety checks, hand-offs, SLA.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-wa-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
process.env.AUTH_RATE_LIMIT = '10000';
process.env.NODE_ENV = 'test';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const W = await import('../server/lib/wasupport.js');
const L = await import('../server/ai/llm.js');
const { toWhatsAppNumber } = await import('../server/lib/whatsapp.js');

let server, base, admin, cust;
const flat = async (x) => { const v = await x; if (Array.isArray(v)) { const o = []; for (const y of v) o.push(...await flat(y)); return o; } return v ? [v] : []; };
const say = async (from, text) => (await flat(W.handleSupportMessage(from, text))).join('\n---\n');
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
  cust = toWhatsAppNumber('0912000001');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.GROQ_API_KEY; L.resetLlmState(); });

test('layer 1 — instant answers from real data, Sudanese phrasing, signed by the department', async () => {
  const t0 = Date.now();
  assert.match(await say(cust, 'السلام عليكم'), /سارة/);
  assert.match(await say(cust, 'وين طلبي'), /TW\d{6}/);
  const city = q.get('SELECT * FROM cities WHERE active = 1 ORDER BY sort, id LIMIT 1');
  const fee = await say(cust, `التوصيل بكم في ${city.name_ar}؟`);
  assert.match(fee, new RegExp(city.base_fee.toLocaleString('en-US')), 'real city fee');
  assert.match(await say(cust, 'بتوصلو وين؟'), new RegExp(city.name_ar));
  const store = q.get("SELECT * FROM stores WHERE approval_status = 'approved' ORDER BY id LIMIT 1");
  const open = await say(cust, `${store.name} فاتح؟`);
  assert.match(open, new RegExp(store.open_time));
  assert.match(await say(cust, 'كيف ادفع؟'), /رقم العملية/);
  assert.match(await say(cust, 'عايز اسجل متجر عندي مطعم'), /merchant\/#\/register[\s\S]*نورة/);
  assert.match(await say(cust, 'شكراً'), /العفو/);
  assert.ok(Date.now() - t0 < 1500, 'all instant');
  const layers = q.all("SELECT DISTINCT by_layer FROM wa_messages WHERE dir = 'out'").map((x) => x.by_layer);
  assert.deepEqual(layers, ['rules']);
});

test('complaints: described problem becomes a ticket immediately; order code is not a verification code; Omar signs', async () => {
  const order = q.get("SELECT o.code FROM orders o JOIN users u ON u.id = o.customer_id WHERE u.phone = '0912000001' ORDER BY o.id DESC LIMIT 1");
  const r = await say(cust, `الطلب ${order.code} وصل ناقص صنف والأكل بارد`);
  assert.match(r, /CMP-[\s\S]*عمر/);
  assert.ok(W.isSupportText(cust, `الطلب ${order.code}`));
  const c = q.get('SELECT c.*, o.code AS oc FROM complaints c LEFT JOIN orders o ON o.id = c.order_id ORDER BY c.id DESC LIMIT 1');
  assert.equal(c.oc, order.code);
  assert.match(await say(cust, `الطلب ${order.code} فيه مشكلة تانية`), /شكوى مفتوحة/, 'no duplicate complaint for the same order');
});

test('layer 2 — grounded AI answers unknown questions; unsafe answers are rejected; failures fall back to the menu', async () => {
  process.env.GROQ_API_KEY = 'test-groq';
  L.resetLlmState();
  let mode = 'ok';
  L.setLlmTransport(async (p, body, pth) => {
    if (pth === '/models') return { data: [{ id: 'llama-3.3-70b-versatile' }] };
    const facts = body.messages[0].content;
    assert.match(facts, /الحقائق/); assert.match(facts, /deliveryPrices|baseFee/); // the live delivery price list is in the facts
    if (mode === 'down') throw Object.assign(new Error('503'), { httpStatus: 503 });
    if (mode === 'unsafe') return { choices: [{ message: { content: '{"reply":"اتصل على 0912345678 أو ادخل www.evil.com","route":"none"}' } }] };
    if (mode === 'human') return { choices: [{ message: { content: '{"reply":"","route":"human"}' } }] };
    return { choices: [{ message: { content: '{"reply":"أيوه، الصيدليات عندنا بتوصل الأدوية للبيت عادي 👍","route":"none"}' } }] };
  });
  const stranger = '966500000777';
  const a = await say(stranger, 'ممكن توصلو لي دوا الضغط من الصيدلية للبيت؟');
  assert.match(a, /الصيدليات عندنا/); assert.match(a, /سارة/);
  assert.ok(q.get("SELECT 1 FROM wa_messages WHERE by_layer LIKE 'ai:%'"));
  mode = 'unsafe';
  const b = await say(stranger, 'سؤال غريب جداً عن حاجة ما في التطبيق');
  assert.doesNotMatch(b, /evil|0912345678/, 'unsafe AI text never reaches the customer');
  assert.match(b, /ما فهمت سؤالك/);
  mode = 'human';
  assert.match(await say(stranger, 'عندي حالة خاصة جداً محتاج أحد يساعدني فيها'), /SUP-/, 'handed straight to the department (no second ask)');
  mode = 'down';
  assert.match(await say(stranger, 'كلام ما ليهو علاقة بأي حاجة xyz'), /1️⃣|ما فهمت/);
});

test('hand-off to staff, transcript for the admin, SLA alert after 15 minutes', async () => {
  delete process.env.GROQ_API_KEY; L.resetLlmState(); // no AI available → the case waits for staff
  const s = '966500000999';
  await say(s, '6');
  assert.match(await say(s, 'عندي سؤال عن التوصيل لمدينة كسلا للشركات'), /SUP-/);
  const t = (await api('GET', '/api/admin/support-tickets', { token: admin })).data.tickets.find((x) => x.wa_phone === s);
  assert.ok(t.transcript.length >= 2, 'conversation shown to staff');
  q.run("UPDATE support_tickets SET created_at = datetime('now','-20 minutes') WHERE id = ?", t.id);
  assert.ok(W.slaCheck() >= 1);
  assert.ok(q.get("SELECT 1 FROM notifications WHERE title LIKE '⏰%رسالة واتساب بدون رد%'"));
  assert.equal(W.slaCheck(), 0, 'alerted once');
  assert.equal((await api('POST', `/api/admin/support-tickets/${t.id}`, { token: admin, body: { status: 'handled', note: 'تم' } })).status, 200);
  const st = W.deskStats();
  assert.ok(st.instant > 0 && st.inbound > 0);
});

test('layer 3 — the department resolves the case itself (no human); money requests are escalated; resolution reaches WhatsApp', async () => {
  process.env.GROQ_API_KEY = 'test-groq';
  L.resetLlmState();
  let reply = { reply: 'أنا سارة 🙂 التوصيل للشركات متاح بنفس رسوم المدينة، وتقدر تطلب من التطبيق مباشرة.', escalate: false, reason: '' };
  L.setLlmTransport(async (p, body, pth) => {
    if (pth === '/models') return { data: [{ id: 'llama-3.3-70b-versatile' }] };
    const sys = body.messages[0].content;
    if (/إنت موظف في تطبيق/.test(sys)) return { choices: [{ message: { content: JSON.stringify(typeof reply === 'function' ? reply(sys) : reply) } }] };
    return { choices: [{ message: { content: '{"reply":"","route":"human"}' } }] };
  });
  // «6» then a question → the employee answers, ticket closed automatically
  const a = '966500001111';
  await say(a, '6');
  const r1 = await say(a, 'هل في توصيل للشركات بالجملة؟ وكيف أتعامل معاكم؟');
  assert.match(r1, /أنا سارة/); assert.doesNotMatch(r1, /حيرد عليك/);
  const t1 = q.get('SELECT * FROM support_tickets WHERE wa_phone = ? ORDER BY id DESC LIMIT 1', a);
  assert.equal(t1.status, 'handled'); assert.match(t1.note, /آلياً/);
  // complaint: instant ack + Omar's own investigation in the same chat
  reply = (sys) => ({ reply: `أنا عمر من قسم حل النزاعات. راجعت سجل طلبك ${JSON.parse(sys.slice(sys.lastIndexOf('الحقائق:') + 'الحقائق:'.length)).complaint.order.code} وواضح إنه اتأخر، اعتذر ليك جداً.`, escalate: false, reason: '' });
  const order = q.get("SELECT o.code FROM orders o JOIN users u ON u.id = o.customer_id WHERE u.phone = '0912000001' AND o.code NOT IN (SELECT o2.code FROM complaints c JOIN orders o2 ON o2.id = c.order_id) ORDER BY o.id LIMIT 1");
  const r2 = await say(cust, `طلبي ${order.code} اتأخر شديد وما في زول رد عليا`);
  assert.match(r2, /CMP-[\s\S]*---[\s\S]*راجعت سجل طلبك/);
  const comp = q.get('SELECT * FROM complaints ORDER BY id DESC LIMIT 1');
  assert.equal(comp.status, 'investigating'); assert.equal(comp.wa_phone, cust);
  // money request → escalated to the owner, customer told it went for approval
  reply = { reply: 'أنا عمر، رفعت طلب الاسترداد للإدارة للموافقة وحيتم الرد عليك.', escalate: true, reason: 'العميل يطلب استرداد قيمة الطلب' };
  q.run("DELETE FROM notifications WHERE title LIKE '%واتساب%'");
  const b = '966500002222';
  await say(b, '6');
  const r3 = await say(b, 'عايز فلوسي ترجع كلها هسي');
  assert.match(r3, /رفعت طلب الاسترداد/); assert.match(r3, /SUP-/);
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%واتساب%للإدارة%'"), 'no desk employee → the owner');
  const tb = q.get('SELECT * FROM support_tickets WHERE wa_phone = ? ORDER BY id DESC LIMIT 1', b);
  assert.equal(tb.status, 'open', 'stays open for the owner');
  assert.equal(tb.human_level, 'management');
  // with a human employee on Omar's desk, the next escalation goes to him — and «الإدارة» from there goes to the owner
  const omarDesk = Number(q.run("INSERT INTO users(role, name, phone, password_hash, owner_approved_at, chat_desks) VALUES ('staff','عادل محمد','0911555444','x',datetime('now'),'[\"omar\",\"sarah\"]')").lastInsertRowid);
  const b2 = '966500002299';
  await say(b2, '6');
  const rd = await say(b2, 'عايز فلوسي ترجع كلها هسي');
  assert.match(rd, /مع عادل/);
  const tb2 = q.get('SELECT * FROM support_tickets WHERE wa_phone = ? ORDER BY id DESC LIMIT 1', b2);
  assert.equal(tb2.human_level, 'desk'); assert.equal(tb2.desk_staff_id, omarDesk);
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%محوّلة ليك%'", omarDesk));
  const rm = await say(b2, 'عايز اتكلم مع الادارة');
  assert.match(rm, /للإدارة مباشرة/);
  assert.equal(q.get('SELECT human_level FROM support_tickets WHERE id = ?', tb2.id).human_level, 'management');
  q.run("UPDATE users SET status = 'suspended' WHERE id = ?", omarDesk);
  // a reply promising money without escalation is never sent
  reply = { reply: 'أنا سارة، حيتم تعويضك بمبلغ 5000 جنيه أكيد.', escalate: false, reason: '' };
  const c2 = '966500003333';
  await say(c2, '6');
  const r4 = await say(c2, 'الخدمة كانت سيئة شديد وعايز حل');
  assert.doesNotMatch(r4, /تعويضك بمبلغ/);
  // when the complaint is resolved, the customer hears it on WhatsApp (inside the 24h window)
  assert.equal(W.whatsappComplaintUpdate(comp.id, 'تم التواصل مع المتجر والمندوب، وتم تحسين التوصيل.'), true);
  assert.ok(q.get("SELECT 1 FROM wa_messages WHERE wa_phone = ? AND by_layer = 'resolution'", cust));
  delete process.env.GROQ_API_KEY; L.resetLlmState();
});

test('caps and password', async () => {
  assert.match(await say(cust, 'نسيت كلمة المرور'), /reset\/#/);
  const spam = '966511111111';
  for (let i = 0; i < 12; i++) { await say(spam, '6'); await say(spam, `رسالة رقم ${i} للموظف`); }
  assert.ok(q.get('SELECT COUNT(*) AS n FROM support_tickets WHERE wa_phone = ?', spam).n <= 10);
});
