// ⭐ points, invite a friend, favourites.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-loyal-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q, setSetting } = await import('../server/db.js');
const D = await import('../server/lib/dailyclose.js');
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


let admin;
const deliver = async (orderId) => {
  const courierId = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  q.run("UPDATE orders SET status = 'ON_THE_WAY', courier_id = ?, payment_status = 'confirmed' WHERE id = ?", courierId, orderId);
  return (await ok(api('POST', `/api/courier/orders/${orderId}/deliver`, { token: courier, body: {} }))).order;
};
const place = (token, addr, extra = {}) => api('POST', '/api/customer/orders', { token, body: { storeId: burger.id, addressId: addr, items: [item()], paymentMethod: 'direct_store', paymentRef: `TRX${++ref}`, receiptDataUrl: PNG, ...extra } });

test('programme is off by default: no points, no invite code', async () => {
  const L = await ok(api('GET', '/api/customer/loyalty', { token: local }));
  assert.equal(L.enabled, false);
  assert.equal(L.refCode, null);
  const o = (await ok(place(local, localAddr))).order;
  await deliver(o.id);
  assert.equal((await ok(api('GET', '/api/customer/loyalty', { token: local }))).balance, 0);
});

test('points: earned on delivery, spent as a discount capped at the delivery fee, returned when the order is cancelled', async () => {
  admin = (await H.provisionOwner(api)).token;
  await ok(api('PUT', '/api/admin/loyalty', { token: admin, body: { enabled: true, earnPer1000: 1, pointValue: 25, minRedeem: 10, referralEnabled: true, welcomePoints: 100, inviterPoints: 200 } }));
  const o = (await ok(place(local, localAddr))).order;
  const d = await deliver(o.id);
  const earned = Math.floor(d.subtotal / 1000);
  let L = await ok(api('GET', '/api/customer/loyalty', { token: local }));
  assert.equal(L.balance, earned);
  q.run("INSERT INTO loyalty_points(user_id, points, reason) SELECT id, 500, 'اختبار' FROM users WHERE phone = '0912000001'");
  const qt = (await ok(api('POST', '/api/customer/quote', { token: local, body: { storeId: burger.id, addressId: localAddr, items: [item()], paymentMethod: 'direct_store', usePoints: true } }))).quote;
  assert.ok(qt.pointsDiscount > 0 && qt.pointsDiscount <= qt.deliveryFee, 'capped at the delivery fee');
  assert.equal(qt.pointsDiscount, qt.pointsUsed * 25);
  const p = (await ok(place(local, localAddr, { usePoints: true }))).order;
  assert.equal(p.points_used, qt.pointsUsed);
  assert.equal(p.discount, qt.pointsDiscount);
  L = await ok(api('GET', '/api/customer/loyalty', { token: local }));
  assert.equal(L.balance, earned + 500 - qt.pointsUsed);
  await ok(api('POST', `/api/customer/orders/${p.id}/cancel`, { token: local, body: { reason: 'غيرت رأيي' } }));
  assert.equal((await ok(api('GET', '/api/customer/loyalty', { token: local }))).balance, earned + 500, 'points back after cancelling');
});

test('invite a friend: welcome points on sign-up, inviter rewarded on the friend’s first delivered order', async () => {
  const L = await ok(api('GET', '/api/customer/loyalty', { token: local }));
  assert.match(L.refCode, /^ZOL[0-9A-F]{6}$/);
  const me = q.get("SELECT * FROM users WHERE phone = '0912000001'");
  const friendId = Number(q.run("INSERT INTO users(role, name, phone, password_hash, city_id) VALUES ('customer', 'صاحبي الجديد', '0911777666', ?, ?)", me.password_hash, me.city_id).lastInsertRowid);
  const { applyReferral } = await import('../server/lib/loyalty.js');
  assert.throws(() => applyReferral(friendId, 'ZOLXXXXXX'));
  applyReferral(friendId, L.refCode.toLowerCase());
  const friend = await login('0911777666', 'customer');
  assert.equal((await ok(api('GET', '/api/customer/loyalty', { token: friend }))).balance, 100);
  const fa = Number(q.run('INSERT INTO addresses(user_id, label, city_id, details, lat, lng) SELECT ?, label, city_id, details, lat, lng FROM addresses WHERE id = ?', friendId, localAddr).lastInsertRowid);
  const before = (await ok(api('GET', '/api/customer/loyalty', { token: local }))).balance;
  const o = (await ok(place(friend, fa))).order;
  await deliver(o.id);
  assert.equal((await ok(api('GET', '/api/customer/loyalty', { token: local }))).balance, before + 200);
  assert.equal((await ok(api('GET', '/api/customer/loyalty', { token: local }))).invited, 1);
});

test('favourites: add, list as store cards, remove', async () => {
  let r = await ok(api('POST', `/api/customer/favorites/${burger.id}`, { token: local, body: { on: true } }));
  assert.deepEqual(r.ids, [burger.id]);
  const f = await ok(api('GET', `/api/customer/favorites?cityId=${burger.city_id}`, { token: local }));
  assert.equal(f.stores[0].id, burger.id);
  r = await ok(api('POST', `/api/customer/favorites/${burger.id}`, { token: local, body: { on: false } }));
  assert.deepEqual(r.ids, []);
  assert.equal((await api('POST', '/api/customer/favorites/999999', { token: local, body: { on: true } })).status, 404);
});

test('weak network: the same order sent twice with one Idempotency-Key is created once', async () => {
  const body = { storeId: burger.id, addressId: localAddr, items: [item()], paymentMethod: 'direct_store', paymentRef: `TRX${++ref}`, receiptDataUrl: PNG };
  const send = () => fetch(`${base}/api/customer/orders`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${local}`, 'Idempotency-Key': 'retry-key-123456' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  const a = await send(), b = await send();
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.data.order.id, b.data.order.id);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM orders WHERE payment_ref = ?', body.paymentRef).n, 1);
});

test('weekly hours and holiday closure: closed day and holiday shown to customers with the next opening', async () => {
  const g = await import('../server/lib/geo.js');
  const mer = await login('0922000001', 'merchant');
  const mine = q.get("SELECT s.* FROM stores s JOIN users u ON u.id = s.owner_id WHERE u.phone = '0922000001'");
  const today = g.localDay();
  assert.equal((await api('PATCH', '/api/merchant/store', { token: mer, body: { week_hours: { 9: { closed: true } } } })).status, 400);
  assert.equal((await api('PATCH', '/api/merchant/store', { token: mer, body: { week_hours: { [today]: { from: '9am', to: '5' } } } })).status, 400);
  await ok(api('PATCH', '/api/merchant/store', { token: mer, body: { week_hours: { [today]: { closed: true } } } }));
  let card = (await ok(api('GET', `/api/stores/${mine.id}`))).store;
  assert.equal(card.open, false);
  assert.match(card.closedReason, /مغلق اليوم — يفتح بكرة/);
  assert.equal(card.week[today].hours, null);
  await ok(api('PATCH', '/api/merchant/store', { token: mer, body: { week_hours: null, closed_until: '2099-01-01', closed_note: 'إجازة العيد' } }));
  card = (await ok(api('GET', `/api/stores/${mine.id}`))).store;
  assert.match(card.closedReason, /إجازة العيد/);
  await ok(api('PATCH', '/api/merchant/store', { token: mer, body: { closed_until: null } }));
  assert.equal((await ok(api('GET', `/api/stores/${mine.id}`))).store.open, true);
});

test('handover far from the address needs a reason (seen by management); one transfer number pays one order', async () => {
  setSetting('deliver_max_km', 1);
  const o = (await ok(place(local, localAddr))).order;
  const courierId = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  q.run("UPDATE orders SET status = 'ON_THE_WAY', courier_id = ?, payment_status = 'confirmed' WHERE id = ?", courierId, o.id);
  q.run("UPDATE courier_profiles SET lat = ?, lng = ?, location_at = datetime('now') WHERE user_id = ?", o.lat + 0.05, o.lng, courierId);
  const far = await api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body: {} });
  assert.equal(far.status, 409);
  assert.equal(far.data.details.code, 'FAR_FROM_DROPOFF');
  const d = (await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body: { farReason: 'استلم في بوابة الحي' } }))).order;
  assert.equal(d.status, 'DELIVERED');
  assert.ok(d.delivered_off_km > 1);
  assert.equal(d.delivered_off_reason, 'استلم في بوابة الحي');
  setSetting('deliver_max_km', 10000);
  const body = { storeId: burger.id, addressId: localAddr, items: [item()], paymentMethod: 'direct_store', paymentRef: 'SAMEREF77', receiptDataUrl: PNG };
  await ok(api('POST', '/api/customer/orders', { token: local, body }));
  assert.equal((await api('POST', '/api/customer/orders', { token: local, body })).status, 409);
});
