// «اطلب لأهلك»: orders sent from abroad to someone in Sudan — recipient, abroad service fee, public tracking, handover photo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-abroad-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q, setSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let server, base, abroad, local, courier, burger, addressId, localAddr;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
let ref = 500000;
const item = () => ({ productId: q.get("SELECT id FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id).id, qty: 2,
  optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ? AND p.name = 'كلاسيك برجر' AND o.name = 'ساندوتش فقط'", burger.id).id] });
const order = (token, extra) => api('POST', '/api/customer/orders', { token, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', paymentRef: `TRX${++ref}`, receiptDataUrl: PNG, ...extra } });

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  // couriers in these flows hand over without moving their GPS to the address
  setSetting('deliver_max_km', 10000);
  setSetting('handover_code_required', false); // the handover QR has its own test file
  q.run("UPDATE stores SET open_time = '00:00', close_time = '00:00'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  const me = q.get("SELECT * FROM users WHERE phone = '0912000001'");
  const id = Number(q.run("INSERT INTO users(role, name, phone, password_hash, city_id) VALUES ('customer', 'عثمان المغترب', '+966501234567', ?, ?)", me.password_hash, burger.city_id).lastInsertRowid);
  addressId = Number(q.run("INSERT INTO addresses(user_id, label, city_id, details, lat, lng) SELECT ?, 'بيت الوالدة', city_id, details, lat, lng FROM addresses WHERE user_id = ? LIMIT 1", id, me.id).lastInsertRowid);
  abroad = await login('+966501234567', 'customer');
  local = await login('0912000001', 'customer');
  localAddr = (await ok(api('GET', '/api/customer/addresses', { token: local }))).addresses[0].id;
  courier = await login('0933000001', 'courier');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('phone numbers: one spelling however typed (Sudanese local, abroad international)', async () => {
  const { canonicalPhone } = await import('../server/lib/validate.js');
  assert.equal(canonicalPhone('+249 912 000 001'), '0912000001');
  assert.equal(canonicalPhone('00249912000001'), '0912000001');
  assert.equal(canonicalPhone('00966501234567'), '+966501234567');
  assert.equal(canonicalPhone('0501234567'), null, 'a Saudi local number needs its country code');
  await ok(api('POST', '/api/auth/login', { body: { phone: '00966 50 123 4567', password: 'Demo@1234', portal: 'customer', deviceId: 'test-phone-000000001' } }));
  await ok(api('POST', '/api/auth/login', { body: { phone: '+249912000001', password: 'Demo@1234', portal: 'customer', deviceId: 'test-phone-000000001' } }));
});

test('a customer abroad must name a recipient in Sudan, and pays the abroad service fee (5% of the items)', async () => {
  assert.equal((await order(abroad)).status, 400, 'no recipient');
  assert.equal((await order(abroad, { recipient: { name: 'آمنة', phone: '+971501234567' } })).status, 400, 'recipient must be in Sudan');
  const qt = (await ok(api('POST', '/api/customer/quote', { token: abroad, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', forOther: true } }))).quote;
  assert.equal(qt.abroad, true);
  assert.equal(qt.abroadFee, Math.round(qt.subtotal * 0.05 / 100) * 100);
  assert.deepEqual([qt.fx.code, qt.fx.label], ['SAR', 'ر.س']);
  assert.equal(qt.fx.amount, Math.round((qt.total / 11000) * 3.75 * 10) / 10 >= 100 ? Math.round((qt.total / 11000) * 3.75) : Math.round((qt.total / 11000) * 3.75 * 10) / 10, 'pegged to the reference dollar rate');
  const o = (await ok(order(abroad, { recipient: { name: 'الحاجة آمنة', phone: '0912345678', note: 'كل سنة وإنتي طيبة' } }))).order;
  assert.equal(o.recipient_name, 'الحاجة آمنة');
  assert.equal(o.abroad, 1);
  assert.equal(o.service_fee, qt.serviceFee);
  assert.equal(o.total, o.subtotal + o.delivery_fee + o.service_fee - o.discount);
  assert.match(o.track_token, /^[A-Za-z0-9_-]{16}$/);
});

test('a customer in Sudan ordering for someone else pays no abroad fee; the owner can change the percentage', async () => {
  const o = (await ok(api('POST', '/api/customer/orders', { token: local, body: { storeId: burger.id, addressId: localAddr, items: [item()], paymentMethod: 'direct_store', paymentRef: `TRX${++ref}`, receiptDataUrl: PNG, recipient: { name: 'صاحبي', phone: '0911111111' } } }))).order;
  assert.equal(o.abroad, 0);
  assert.equal(o.abroad_fee, 0);
  setSetting('abroad_fee_pct', 0);
  const qt = (await ok(api('POST', '/api/customer/quote', { token: abroad, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', forOther: true } }))).quote;
  assert.equal(qt.abroadFee, 0);
  setSetting('abroad_fee_pct', 5);
});

test('public tracking link: status and items without prices or phone numbers; handover photo after delivery', async () => {
  const o = q.get("SELECT * FROM orders WHERE abroad = 1 ORDER BY id DESC LIMIT 1");
  assert.equal((await api('GET', '/api/track/not-a-real-token-123')).status, 404);
  let t = await ok(api('GET', `/api/track/${o.track_token}`));
  assert.equal(t.recipient, 'الحاجة آمنة');
  assert.equal(t.sender, 'عثمان');
  assert.equal(t.giftNote, 'كل سنة وإنتي طيبة');
  const json = JSON.stringify(t);
  assert.ok(!json.includes('0912345678') && !json.includes('+966') && !/"total"|"subtotal"|price/.test(json), 'no phones or prices');
  const courierId = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  q.run("UPDATE orders SET status = 'ON_THE_WAY', courier_id = ?, payment_status = 'confirmed' WHERE id = ?", courierId, o.id);
  const d = (await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body: { photo: PNG } }))).order;
  assert.equal(d.status, 'DELIVERED');
  assert.match(d.proof_photo, /^\/uploads\//);
  t = await ok(api('GET', `/api/track/${o.track_token}`));
  assert.equal(t.status, 'DELIVERED');
  assert.equal(t.proofPhoto, d.proof_photo);
  assert.equal((await fetch(base + d.proof_photo)).status, 200);
});

test('busy-time pricing: the highest rule raises the delivery fee, is shown to the customer and kept on the order', async () => {
  const body = { storeId: burger.id, addressId: localAddr, items: [item()], paymentMethod: 'direct_store' };
  const base0 = (await ok(api('POST', '/api/customer/quote', { token: local, body }))).quote;
  assert.equal(base0.surge, null);
  const admin = (await H.provisionOwner(api)).token;
  const all = { on: true, from: '00:00', to: '00:00' }; // equal times = all day (keeps the test independent of the clock)
  await ok(api('PUT', '/api/admin/surge', { token: admin, body: { night: { ...all, pct: 20 }, peaks: [{ ...all, on: false, pct: 15, label: 'وقت الغداء' }, { ...all, on: false, pct: 15, label: 'وقت العشاء' }], manual: [{ cityId: burger.city_id, pct: 50, hours: 2, reason: 'مطر' }] } }));
  assert.equal((await ok(api('GET', '/api/admin/surge', { token: admin }))).cities.find((c) => c.id === burger.city_id).now.pct, 50);
  const qt = (await ok(api('POST', '/api/customer/quote', { token: local, body }))).quote;
  assert.deepEqual(qt.surge, { pct: 50, reason: 'مطر' }, 'highest rule wins');
  assert.ok(qt.deliveryFee >= base0.deliveryFee * 1.5 - 50 && qt.deliveryFee <= base0.deliveryFee * 1.5 + 50);
  const home = await ok(api('GET', `/api/home?cityId=${burger.city_id}`));
  assert.equal(home.surge.pct, 50);
  const o = (await ok(api('POST', '/api/customer/orders', { token: local, body: { ...body, paymentRef: `TRX${++ref}`, receiptDataUrl: PNG } }))).order;
  assert.equal(o.surge_pct, 50);
  assert.equal(o.courier_fee, qt.deliveryFee, 'the extra is part of the delivery fee (courier 40% / platform 60%)');
  await ok(api('PUT', '/api/admin/surge', { token: admin, body: { night: { ...all, on: false, pct: 20 }, peaks: [{ ...all, on: false, pct: 15, label: 'وقت الغداء' }, { ...all, on: false, pct: 15, label: 'وقت العشاء' }], manual: [{ cityId: burger.city_id, pct: 0, hours: 1 }] } }));
  assert.equal((await ok(api('POST', '/api/customer/quote', { token: local, body }))).quote.surge, null);
});

test('locations from Google Maps links and coordinates', async () => {
  const { coordsInText } = await import('../server/lib/places.js');
  assert.deepEqual(coordsInText('https://www.google.com/maps/place/x/@15.5021,32.5601,17z/data=!3d15.50221!4d32.56008'), { lat: 15.50221, lng: 32.56008 });
  assert.deepEqual(coordsInText('https://maps.google.com/?q=15.6,32.53'), { lat: 15.6, lng: 32.53 });
  assert.deepEqual(coordsInText('15.50221, 32.56008'), { lat: 15.50221, lng: 32.56008 });
  assert.equal(coordsInText('hello'), null);
  assert.deepEqual(await ok(api('POST', '/api/geo/link', { body: { url: 'https://www.google.com/maps/@15.6,32.53,15z' } })), { lat: 15.6, lng: 32.53 });
  assert.equal((await api('POST', '/api/geo/link', { body: { url: 'https://evil.example.com/x' } })).status, 400);
  assert.equal((await api('GET', '/api/geo/reverse?lat=999&lng=1')).status, 400);
});
