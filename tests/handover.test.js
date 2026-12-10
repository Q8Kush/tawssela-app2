// Handover QR: once the courier has picked up, the customer (or the recipient, through the tracking link) gets a QR code
// and a 4-digit code; the courier cannot mark the order delivered until they scan it. Locks after 5 wrong tries.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-handover-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q, setSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let admin, server, base, customer, courier, courierId, burger, addressId;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
let ref = 900000;
const item = () => ({ productId: q.get("SELECT id FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id).id, qty: 1,
  optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ? AND p.name = 'كلاسيك برجر' AND o.name = 'ساندوتش فقط'", burger.id).id] });
async function onTheWay(extra = {}, status = 'ON_THE_WAY') {
  const o = (await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', paymentRef: `TRX${++ref}`, receiptDataUrl: PNG, ...extra } }))).order;
  q.run('UPDATE orders SET status = ?, courier_id = ?, payment_status = ? WHERE id = ?', status, courierId, 'confirmed', o.id);
  return o;
}
const deliver = (o, body = {}) => api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body });

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  q.run("UPDATE stores SET open_time = '00:00', close_time = '00:00'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  customer = await login('0912000001', 'customer');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
  courier = await login('0933000001', 'courier');
  courierId = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the code appears for the customer only after pickup, and never to the courier', async () => {
  const o = await onTheWay({}, 'PREPARING');
  assert.equal((await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover, undefined, 'hidden before pickup');
  q.run("UPDATE orders SET status = 'PICKED_UP' WHERE id = ?", o.id);
  const h = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover;
  assert.match(h.code, /^\d{4}$/);
  assert.equal(h.qr, `ZOL:${o.code}:${h.code}`);
  q.run("UPDATE orders SET status = 'ON_THE_WAY' WHERE id = ?", o.id);
  const act = await ok(api('GET', '/api/courier/active', { token: courier }));
  assert.equal(act.order.handoverRequired, true);
  assert.ok(!JSON.stringify(act).includes(h.qr) && !JSON.stringify(act).includes(`"${h.code}"`), 'the courier never receives the code');
});

test('no delivery without the code; wrong codes count down; the QR or the 4 digits both work', async () => {
  const o = q.get("SELECT * FROM orders WHERE status = 'ON_THE_WAY' ORDER BY id DESC LIMIT 1");
  const h = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover;
  assert.equal((await deliver(o)).status, 400, 'no code');
  const wrong = h.code === '0000' ? '1111' : '0000';
  const r = await deliver(o, { handover: wrong });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /باقي 4/);
  const other = await deliver(o, { handover: `ZOL:TW999999:${h.code}` });
  assert.equal(other.status, 400, 'a QR from another order');
  assert.match(other.data.error, /لطلب تاني/);
  const d = (await ok(deliver(o, { handover: h.qr, via: 'qr' }))).order;
  assert.equal(d.status, 'DELIVERED');
  assert.equal(q.get('SELECT handover_by FROM orders WHERE id = ?', o.id).handover_by, 'qr');
  assert.equal((await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover, undefined, 'gone after delivery');

  const o2 = await onTheWay();
  const c2 = (await ok(api('GET', `/api/customer/orders/${o2.id}`, { token: customer }))).order.handover.code;
  assert.equal((await ok(deliver(o2, { handover: c2, via: 'code' }))).order.status, 'DELIVERED');
});

test('a scanned code skips the far-from-address check (the scan proves the handover)', async () => {
  setSetting('deliver_max_km', 0.001);
  q.run("UPDATE courier_profiles SET lat = 0, lng = 0, location_at = datetime('now') WHERE user_id = ?", courierId);
  const o = await onTheWay();
  const c = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover.code;
  assert.equal((await ok(deliver(o, { handover: c }))).order.status, 'DELIVERED');
  assert.equal(q.get('SELECT needs_review FROM orders WHERE id = ?', o.id).needs_review, 0);
  setSetting('deliver_max_km', 10000);
});

test('five wrong tries lock the code; management can confirm the handover with a reason', async () => {
  const o = await onTheWay();
  const c = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover.code;
  const wrong = c === '1234' ? '4321' : '1234';
  for (let i = 0; i < 5; i++) assert.equal((await deliver(o, { handover: wrong })).status, 400);
  const locked = await deliver(o, { handover: c });
  assert.equal(locked.status, 409, 'even the right code once locked');
  assert.equal((await ok(api('GET', '/api/courier/active', { token: courier }))).order.handoverLocked, true);
  admin = (await H.provisionOwner(api)).token;
  assert.equal((await api('POST', `/api/admin/orders/${o.id}/force-deliver`, { token: admin, body: { reason: 'x' } })).status, 400, 'reason required');
  const d = (await ok(api('POST', `/api/admin/orders/${o.id}/force-deliver`, { token: admin, body: { reason: 'اتصلت بالعميل وأكد الاستلام' } }))).order;
  assert.equal(d.status, 'DELIVERED');
  const row = q.get('SELECT handover_by, needs_review FROM orders WHERE id = ?', o.id);
  assert.deepEqual([row.handover_by, row.needs_review], ['admin', 1]);
  assert.equal((await api('POST', `/api/admin/orders/${o.id}/force-deliver`, { token: admin, body: { reason: 'مرة تانية' } })).status, 409);
});

test('an order for someone else: the recipient sees the QR on the tracking link; the sender sees only the digits', async () => {
  const o = await onTheWay({ recipient: { name: 'خالتي', phone: '0911111111' } });
  const mine = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover;
  assert.equal(mine.forRecipient, true);
  const t = await ok(api('GET', `/api/track/${o.track_token}`));
  assert.deepEqual(t.handover, { code: mine.code, qr: mine.qr });
  assert.equal((await ok(deliver(o, { handover: t.handover.qr, via: 'qr' }))).order.status, 'DELIVERED');
  assert.equal((await ok(api('GET', `/api/track/${o.track_token}`))).handover, null);
});

test('the owner can switch the requirement off (then delivery works as before)', async () => {
  assert.equal((await ok(api('GET', '/api/admin/handover', { token: admin }))).required, true);
  await ok(api('POST', '/api/admin/handover', { token: admin, body: { required: false } }));
  const o = await onTheWay();
  assert.equal((await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }))).order.handover, undefined);
  assert.equal((await ok(deliver(o))).order.status, 'DELIVERED');
  await ok(api('POST', '/api/admin/handover', { token: admin, body: { required: true } }));
});
