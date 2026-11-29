// WhatsApp support desk (Sarah): menu, routing to departments, complaint tickets, support tickets, OTP not confused.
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
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const W = await import('../server/lib/wasupport.js');
const { toWhatsAppNumber } = await import('../server/lib/whatsapp.js');

let server, base, admin, cust;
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
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('menu, order status, join/ads guides, recorded in the AI office', () => {
  const m = W.handleSupportMessage(cust, 'السلام عليكم');
  assert.match(m, /1️⃣/); assert.match(m, /سارة/);
  const o = W.handleSupportMessage(cust, '1');
  assert.match(o, /TW\d{6}/, 'shows the customer own orders');
  assert.match(W.handleSupportMessage(cust, '3'), /merchant\/#\/register/);
  assert.match(W.handleSupportMessage(cust, '4'), /روّج متجرك/);
  assert.ok(q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE assignee = 'sarah' AND title LIKE 'واتساب:%'").n >= 3);
});

test('complaint from a registered customer becomes a real complaint for triage → Omar', () => {
  const order = q.get("SELECT o.code FROM orders o JOIN users u ON u.id = o.customer_id WHERE u.phone = '0912000001' ORDER BY o.id DESC LIMIT 1");
  assert.match(W.handleSupportMessage(cust, '2'), /تفاصيل الشكوى/);
  const r = W.handleSupportMessage(cust, `الطلب ${order.code} وصل ناقص صنف`);
  assert.match(r, /CMP-/);
  const c = q.get("SELECT c.*, o.code AS oc FROM complaints c LEFT JOIN orders o ON o.id = c.order_id ORDER BY c.id DESC LIMIT 1");
  assert.equal(c.oc, order.code, 'order code in the message was NOT taken as a verification code');
  assert.equal(c.status, 'open');
});

test('unregistered number: "other" opens a support ticket for staff; admin sees it and marks it answered', async () => {
  const stranger = '966500000999';
  W.handleSupportMessage(stranger, 'مرحبا');
  assert.match(W.handleSupportMessage(stranger, '6'), /رسالة واحدة/);
  assert.match(W.handleSupportMessage(stranger, 'عندي سؤال عن التوصيل لمدينة كسلا'), /SUP-/);
  const t = await api('GET', '/api/admin/support-tickets', { token: admin });
  assert.equal(t.status, 200);
  const tk = t.data.tickets.find((x) => x.wa_phone === stranger);
  assert.ok(tk && tk.dept === 'other');
  assert.ok((await api('GET', '/api/admin/badges', { token: admin })).data.support >= 1);
  assert.equal((await api('POST', `/api/admin/support-tickets/${tk.id}`, { token: admin, body: { status: 'handled', note: 'رديت عليه' } })).status, 200);
  assert.equal(q.get('SELECT status FROM support_tickets WHERE id = ?', tk.id).status, 'handled');
});

test('keywords route directly; password goes to the secure reset; too many tickets are capped', () => {
  assert.match(W.handleSupportMessage(cust, 'عندي شكوى'), /تفاصيل/);
  W.handleSupportMessage(cust, 'المندوب اتأخر ساعة');
  assert.match(W.handleSupportMessage(cust, '5'), /reset\/#/);
  const spam = '966511111111';
  for (let i = 0; i < 12; i++) { W.handleSupportMessage(spam, '6'); W.handleSupportMessage(spam, `رسالة ${i}`); }
  assert.ok(q.get('SELECT COUNT(*) AS n FROM support_tickets WHERE wa_phone = ?', spam).n <= 10);
});

test('meta exposes the business WhatsApp number for the footer button when configured', async () => {
  const m = (await api('GET', '/api/meta')).data;
  assert.equal(typeof m.whatsapp, 'string');
});
