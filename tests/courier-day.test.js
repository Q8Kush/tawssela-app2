// A courier's day: close the shift → the settlement is requested → the finance team pays → the courier confirms → zero.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-ksettle-'));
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


test('closing the shift asks for the settlement; paying it brings the balance to zero; a new shift starts at zero', async () => {
  admin = (await H.provisionOwner(api)).token;
  const store = q.get('SELECT * FROM stores WHERE id = ?', burger.id);
  setSetting('handover_code_required', false);
  q.run('UPDATE courier_profiles SET shift_id = NULL WHERE user_id = ?', courierId);
  setSetting('deliver_max_km', 10000);
  await ok(api('POST', '/api/courier/shift/open', { token: courier, body: { lat: store.lat, lng: store.lng } }));
  assert.equal((await api('POST', '/api/courier/settlement/request', { token: courier, body: {} })).status, 400, 'not while the shift is open');
  const o = await onTheWay({ tip: 300 });
  await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body: {} }));
  const earned = (await ok(api('GET', '/api/courier/wallet', { token: courier }))).earnings;
  assert.ok(earned > 0);
  await ok(api('PUT', '/api/courier/payout', { token: courier, body: { method: 'bankak', account: '1234567', name: 'مندوب' } }));
  assert.equal((await api('PUT', '/api/courier/payout', { token: courier, body: { method: 'bankak', account: '9999999', name: 'مندوب' } })).status, 400, 'changing the account needs the password');
  const closed = await ok(api('POST', '/api/courier/shift/close', { token: courier, body: {} }));
  assert.equal(closed.statement.closing_balance, earned);
  assert.ok(closed.statement.requested_at);
  const board = await ok(api('GET', '/api/admin/payouts', { token: admin }));
  assert.equal(board.couriers[0].id, closed.statement.id);
  assert.equal(board.couriers[0].payoutAccount, '1234567');
  await ok(api('POST', `/api/admin/payouts/courier/${closed.statement.id}`, { token: admin, body: { reference: 'PAY-1' } }));
  assert.equal((await ok(api('GET', '/api/courier/wallet', { token: courier }))).earnings, 0);
  const ack = await ok(api('POST', `/api/courier/statements/${closed.statement.id}/ack`, { token: courier, body: { received: true } }));
  assert.ok(ack.statement.party_ack_at);
  await ok(api('POST', '/api/courier/shift/open', { token: courier, body: { lat: store.lat, lng: store.lng } }));
  const me = await ok(api('GET', '/api/courier/me', { token: courier }));
  assert.deepEqual([me.shift.deliveries, me.shift.earnings], [0, 0]);
  assert.equal((await api('POST', '/api/courier/shift/close', { token: courier, body: {} })).status, 200);
  assert.equal((await api('POST', '/api/courier/settlement/request', { token: courier, body: {} })).status, 400, 'nothing new to settle');
});
