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
const say = async (from, text) => String(await W.handleSupportMessage(from, text));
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
    assert.match(facts, /الحقائق/); assert.match(facts, /baseFee/);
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
  assert.match(await say(stranger, 'عندي حالة خاصة جداً محتاج أحد يساعدني فيها'), /رسالة واحدة/);
  assert.match(await say(stranger, 'التفاصيل: محتاج فاتورة رسمية لشركتنا'), /SUP-/);
  mode = 'down';
  assert.match(await say(stranger, 'كلام ما ليهو علاقة بأي حاجة xyz'), /1️⃣|ما فهمت/);
});

test('hand-off to staff, transcript for the admin, SLA alert after 15 minutes', async () => {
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

test('caps and password', async () => {
  assert.match(await say(cust, 'نسيت كلمة المرور'), /reset\/#/);
  const spam = '966511111111';
  for (let i = 0; i < 12; i++) { await say(spam, '6'); await say(spam, `رسالة رقم ${i} للموظف`); }
  assert.ok(q.get('SELECT COUNT(*) AS n FROM support_tickets WHERE wa_phone = ?', spam).n <= 10);
});
