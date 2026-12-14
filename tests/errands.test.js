// «وصّل لي»: trips between two places, paid to ZOL FOOD's account, confirmed by finance, courier paid 40%.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-errand-'));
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


let admin, pickupId;
test('trip quote: city tariff on the distance × size; needs two places in the same city', async () => {
  admin = (await H.provisionOwner(api)).token;
  setSetting('store_reg_bank', { name: 'فيصل الإسلامي — فوري', accountNo: '1234567890', accountName: 'زول فود' });
  const a = q.get('SELECT * FROM addresses WHERE id = ?', localAddr);
  const me = q.get("SELECT id FROM users WHERE phone = '0912000001'").id;
  pickupId = Number(q.run("INSERT INTO addresses(user_id, label, city_id, details, lat, lng) VALUES (?, 'المكتب', ?, 'شارع المطار', ?, ?)", me, a.city_id, a.lat + 0.03, a.lng + 0.02).lastInsertRowid);
  const small = (await ok(api('POST', '/api/customer/errands/quote', { token: local, body: { pickupAddressId: pickupId, addressId: localAddr, size: 'small' } }))).quote;
  const large = (await ok(api('POST', '/api/customer/errands/quote', { token: local, body: { pickupAddressId: pickupId, addressId: localAddr, size: 'large' } }))).quote;
  assert.ok(small.fee > 0 && small.distanceKm > 1);
  assert.ok(large.fee >= small.fee * 1.5 - 50);
  assert.equal(small.bank.accountNo, '1234567890');
  assert.equal((await api('POST', '/api/customer/errands/quote', { token: local, body: { pickupAddressId: localAddr, addressId: localAddr, size: 'small' } })).status, 400, 'same place');
});

test('booking → finance confirms → courier delivers → courier owed 40%, ZOL FOOD keeps 60%, no store statement', async () => {
  const body = { pickupAddressId: pickupId, addressId: localAddr, size: 'small', item: 'ظرف مستندات', pickupName: 'أحمد', pickupPhone: '+249 911 222 333', paymentRef: 'FWR123456', receiptDataUrl: PNG };
  const o = (await ok(api('POST', '/api/customer/errands', { token: local, body }))).order;
  assert.equal(o.kind, 'errand');
  assert.equal(o.status, 'PLACED');
  assert.equal(o.pickup_phone, '0911222333');
  assert.match(o.store.name, /استلام: المكتب/);
  assert.equal(o.total, o.delivery_fee);
  assert.equal((await api('POST', '/api/customer/errands', { token: local, body })).status, 409, 'same transfer twice');
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: admin }))).errands, 1);
  assert.ok(!(await ok(api('GET', '/api/admin/merchants', { token: admin }))).merchants?.some((m) => m.is_system), 'system store hidden from the store list');
  const c = (await ok(api('POST', `/api/admin/errands/${o.id}/decide`, { token: admin, body: { action: 'confirm' } }))).order;
  assert.equal(c.status, 'READY_FOR_PICKUP');
  assert.equal(c.payment_status, 'confirmed');
  assert.equal((await api('POST', `/api/admin/errands/${o.id}/decide`, { token: admin, body: { action: 'confirm' } })).status, 409);
  const courierId = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  q.run("UPDATE orders SET status = 'ON_THE_WAY', courier_id = ? WHERE id = ?", courierId, o.id);
  const d = (await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier, body: {} }))).order;
  assert.equal(d.status, 'DELIVERED');
  assert.equal(d.courier_share, Math.round(o.courier_fee * q.get('SELECT courier_share_pct FROM orders WHERE id = ?', o.id).courier_share_pct / 100), 'the share fixed for that distance when booked');
  assert.equal(d.courier_share + d.platform_delivery_share, o.courier_fee);
  const j = q.get("SELECT id FROM ledger_journals WHERE type = 'errand_delivered' AND ref_id = ?", o.id);
  assert.ok(j);
  const lines = Object.fromEntries(q.all('SELECT account, amount FROM ledger_lines WHERE journal_id = ?', j.id).map((l) => [l.account, l.amount]));
  assert.deepEqual(lines, { PLATFORM_BANK: o.courier_fee, PLATFORM_DELIVERY_SHARE: -d.platform_delivery_share, COURIER_PAYABLE: -d.courier_share });
  const end = new Date(Date.now() + 60e3).toISOString();
  D.runDailyClose({ start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار المشاوير' });
  const sys = q.get('SELECT id FROM stores WHERE is_system = 1');
  assert.equal(q.get("SELECT COUNT(*) AS n FROM statements WHERE party_type = 'store' AND party_id = ?", sys.id).n, 0, 'the errand store never gets a statement');
  assert.equal(q.get('SELECT courier_statement_id FROM orders WHERE id = ?', o.id).courier_statement_id > 0, true, 'courier earnings settled daily');
  const fin = await ok(api('GET', '/api/admin/fin/integrity', { token: admin }));
  assert.ok(fin.checks.filter((x) => ['order_booked', 'split', 'balanced'].includes(x.key)).every((x) => x.ok), JSON.stringify(fin.checks.filter((x) => !x.ok)));
});

test('finance rejects a transfer → trip cancelled, customer told why', async () => {
  const o = (await ok(api('POST', '/api/customer/errands', { token: local, body: { pickupAddressId: pickupId, addressId: localAddr, size: 'medium', item: 'مفتاح', paymentRef: 'FWR999999', receiptDataUrl: PNG } }))).order;
  const r = (await ok(api('POST', `/api/admin/errands/${o.id}/decide`, { token: admin, body: { action: 'reject', reason: 'المبلغ ما وصل' } }))).order;
  assert.equal(r.status, 'CANCELLED');
  assert.equal(r.payment_status, 'rejected');
  setSetting('errands_enabled', false);
  assert.equal((await api('POST', '/api/customer/errands/quote', { token: local, body: { pickupAddressId: pickupId, addressId: localAddr, size: 'small' } })).status, 400);
  setSetting('errands_enabled', true);
});
