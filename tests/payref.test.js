// A bank transfer number pays for one thing, once: across stores, customers, spellings and cancelled orders.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-payref-'));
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


test('a transfer number is used once, anywhere, however it is typed', async () => {
  setSetting('fraud_block_after', 20); // this test makes many duplicate attempts on purpose (blocking is covered in fraud.test.js)
  const other = await login('0912000002', 'customer');
  const mine = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0];
  const otherAddr = (await ok(api('POST', '/api/customer/addresses', { token: other, body: { label: 'البيت', cityId: burger.city_id, details: 'بيت تجريبي', lat: mine.lat, lng: mine.lng } }))).address.id;
  const place = (token, storeId, addr, paymentRef) => api('POST', '/api/customer/orders', { token, body: { storeId, addressId: addr, items: [item()], paymentMethod: 'direct_store', paymentRef, receiptDataUrl: PNG } });
  const pizza = q.get("SELECT id FROM stores WHERE name = 'بيتزا النيل'").id;
  const o = (await ok(place(customer, burger.id, addressId, 'FWR-55 66 77'))).order;
  for (const [tok, store, addr, r, why] of [[customer, burger.id, addressId, 'FWR556677', 'same store'], [customer, pizza, addressId, 'FWR556677', 'another store'],
    [other, pizza, otherAddr, 'fwr556677', 'another customer, small letters'], [customer, pizza, addressId, ' FWR 556-677 ', 'spaces and dashes'],
    [customer, pizza, addressId, 'FWR٥٥٦٦٧٧', 'Arabic digits']]) {
    const r1 = await place(tok, store, addr, r);
    assert.equal(r1.status, 409, why);
  }
  await ok(api('POST', `/api/customer/orders/${o.id}/cancel`, { token: customer, body: { reason: 'غيرت رأيي' } }));
  assert.equal((await place(customer, burger.id, addressId, 'FWR556677')).status, 409, 'still used after the order was cancelled');
  assert.equal((await place(customer, burger.id, addressId, '- - 1 -')).status, 400, 'too short once cleaned');
  await ok(place(customer, burger.id, addressId, 'FWR556678'));
});
