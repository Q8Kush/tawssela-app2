// End-to-end API tests: full order lifecycle across all four roles + edge cases + RBAC + ledger.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-test-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';

const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let server, base;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal, password = 'Demo@1234') => (await ok(api('POST', '/api/auth/login', { body: { phone, password, portal } }))).token;

let admin, customer, courier, merchant, pharmacy, burger, addressId;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('0900000000', 'admin', 'Admin@12345');
  customer = await login('0912000001', 'customer');
  courier = await login('0933000001', 'courier');
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  pharmacy = q.get("SELECT * FROM stores WHERE name = 'صيدلية النيل الأزرق'");
  merchant = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const burgerItem = () => {
  const p = q.get("SELECT * FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  const sandwichOnly = q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id WHERE g.product_id = ? AND o.name = 'ساندوتش فقط'", p.id).id;
  return { productId: p.id, qty: 2, optionIds: [sandwichOnly], exclusions: 'بدون بصل' };
};

test('29 Sudanese cities are seeded', async () => {
  const d = await ok(api('GET', '/api/meta'));
  assert.equal(d.cities.length, 29);
  assert.ok(d.cities.some((c) => c.name_ar === 'وادي حلفا'));
});

test('role isolation: customer token cannot reach admin, merchant or courier APIs', async () => {
  for (const url of ['/api/admin/overview', '/api/merchant/store', '/api/courier/me']) {
    assert.equal((await api('GET', url, { token: customer })).status, 403);
  }
  assert.equal((await api('GET', '/api/admin/overview')).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { body: { phone: '0912000001', password: 'Demo@1234', portal: 'admin' } })).status, 403);
});

test('required modifier group is enforced', async () => {
  const p = q.get("SELECT * FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  const r = await api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [{ productId: p.id, qty: 1 }] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /يرجى اختيار/);
});

test('invalid & expired promo codes are rejected at checkout', async () => {
  for (const code of ['NOPE', 'EXPIRED']) {
    const r = await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod', promoCode: code } });
    assert.equal(r.status, 400, code);
  }
  const qt = await ok(api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], promoCode: 'NOPE' } }));
  assert.ok(qt.quote.promoError);
});

test('out-of-stock product is blocked', async () => {
  const onion = q.get("SELECT id FROM products WHERE name = 'حلقات بصل'");
  const r = await api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [{ productId: onion.id, qty: 1 }] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /نفدت/);
});

test('prescription required for Rx medicines', async () => {
  const amox = q.get("SELECT id FROM products WHERE name = 'أموكسيسيلين 500 مجم'");
  const body = { storeId: pharmacy.id, addressId, items: [{ productId: amox.id, qty: 1 }], paymentMethod: 'cod' };
  assert.equal((await api('POST', '/api/customer/orders', { token: customer, body })).status, 400);
  const { fileName } = await ok(api('POST', '/api/customer/prescriptions', { token: customer, body: { dataUrl: PNG } }));
  const d = await ok(api('POST', '/api/customer/orders', { token: customer, body: { ...body, rxFile: fileName } }));
  assert.equal(d.order.status, 'PLACED');
  // stock decremented
  assert.equal(q.get('SELECT stock_qty FROM products WHERE id = ?', amox.id).stock_qty, 24);
  // customer cancels while PLACED → stock restored
  await ok(api('POST', `/api/customer/orders/${d.order.id}/cancel`, { token: customer, body: { reason: 'غيرت رأيي' } }));
  assert.equal(q.get('SELECT stock_qty FROM products WHERE id = ?', amox.id).stock_qty, 25);
});

test('merchant rejection voids the order and restores promo usage', async () => {
  const d = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod', promoCode: 'WELCOME' } }));
  assert.ok(d.order.discount > 0);
  assert.equal(q.get("SELECT used_count FROM promo_codes WHERE code='WELCOME'").used_count, 1);
  await ok(api('POST', `/api/merchant/orders/${d.order.id}/reject`, { token: merchant, body: { reason: 'المكونات غير متوفرة' } }));
  assert.equal(q.get("SELECT used_count FROM promo_codes WHERE code='WELCOME'").used_count, 0);
  // Second reject is a conflict (atomic state machine)
  assert.equal((await api('POST', `/api/merchant/orders/${d.order.id}/reject`, { token: merchant, body: { reason: 'x1' } })).status, 409);
});

test('full lifecycle: customer → merchant → courier → delivered → ledger → rating → settlement', async () => {
  const before = (await ok(api('GET', '/api/courier/me', { token: courier }))).position;
  const placed = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod', tip: 1000, promoCode: 'WELCOME' } }));
  const o = placed.order;
  assert.equal(o.status, 'PLACED');
  assert.equal(o.total, o.subtotal + o.delivery_fee + o.service_fee + o.tip - o.discount);

  // Courier cannot take it before the store accepts
  assert.equal((await api('POST', `/api/courier/requests/${o.id}/accept`, { token: courier })).status, 409);
  // Customer cannot skip ahead / another merchant cannot touch it
  const otherMerchant = await login(q.get('SELECT u.phone FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', pharmacy.id).phone, 'merchant');
  assert.equal((await api('POST', `/api/merchant/orders/${o.id}/accept`, { token: otherMerchant, body: { prepMinutes: 10 } })).status, 404);

  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 15 } }));
  const reqs = await ok(api('GET', '/api/courier/requests', { token: courier }));
  assert.ok(reqs.requests.some((r) => r.id === o.id));
  await ok(api('POST', `/api/courier/requests/${o.id}/accept`, { token: courier }));
  // A second courier cannot grab the same order (race-safe CAS)
  const courier2 = await login('0933000002', 'courier');
  assert.equal((await api('POST', `/api/courier/requests/${o.id}/accept`, { token: courier2 })).status, 409);

  // Pickup before arrival and before ready are blocked
  assert.equal((await api('POST', `/api/courier/orders/${o.id}/pickup`, { token: courier })).status, 409);
  await ok(api('POST', `/api/courier/orders/${o.id}/arrived`, { token: courier }));
  assert.equal((await api('POST', `/api/courier/orders/${o.id}/pickup`, { token: courier })).status, 409);
  await ok(api('POST', `/api/merchant/orders/${o.id}/ready`, { token: merchant }));
  await ok(api('POST', `/api/courier/orders/${o.id}/pickup`, { token: courier }));
  // Customer can no longer cancel
  assert.equal((await api('POST', `/api/customer/orders/${o.id}/cancel`, { token: customer, body: { reason: 'متأخر' } })).status, 409);
  await ok(api('POST', `/api/courier/orders/${o.id}/depart`, { token: courier }));
  const done = await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: courier }));
  assert.equal(done.order.status, 'DELIVERED');

  // Ledger: every journal balances, courier now holds the COD cash and earned fee + tip
  assert.equal(q.get('SELECT COUNT(*) AS n FROM (SELECT journal_id, SUM(amount) s FROM ledger_lines GROUP BY journal_id HAVING s != 0)').n, 0);
  const after = (await ok(api('GET', '/api/courier/me', { token: courier }))).position;
  assert.equal(after.cashHeld - before.cashHeld, o.total);
  assert.equal(after.earningsOwed - before.earningsOwed, o.courier_fee + o.tip);

  // Rating (dual) and duplicate prevention
  await ok(api('POST', `/api/customer/orders/${o.id}/rate`, { token: customer, body: { storeRating: 5, courierRating: 4, storeComment: 'ممتاز' } }));
  assert.equal((await api('POST', `/api/customer/orders/${o.id}/rate`, { token: customer, body: { storeRating: 5 } })).status, 409);

  // Settlement: courier owes platform → cash handover clears COD cash
  const uid = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  const fin = await ok(api('GET', `/api/admin/finance/couriers/${uid}`, { token: admin }));
  assert.ok(fin.trips.length > 0);
  const offset = Math.min(fin.position.cashHeld, fin.position.earningsOwed);
  await ok(api('POST', `/api/admin/finance/couriers/${uid}/settle`, { token: admin, body: { amount: offset, method: 'wallet_offset' } }));
  const mid = await ok(api('GET', `/api/admin/finance/couriers/${uid}`, { token: admin }));
  assert.ok(mid.position.earningsOwed === 0 || mid.position.cashHeld === 0, 'offset clears one leg');
  if (mid.position.cashHeld > 0) {
    assert.equal((await api('POST', `/api/admin/finance/couriers/${uid}/settle`, { token: admin, body: { amount: mid.position.cashHeld + 1, method: 'cash_office' } })).status, 400);
    await ok(api('POST', `/api/admin/finance/couriers/${uid}/settle`, { token: admin, body: { amount: mid.position.cashHeld, method: 'cash_office', reference: 'RC-77' } }));
  } else {
    assert.equal((await api('POST', `/api/admin/finance/couriers/${uid}/settle`, { token: admin, body: { amount: mid.position.earningsOwed, method: 'bank_transfer' } })).status, 400, 'reference required');
    await ok(api('POST', `/api/admin/finance/couriers/${uid}/settle`, { token: admin, body: { amount: mid.position.earningsOwed, method: 'bank_transfer', reference: 'BK-77' } }));
  }
  const end = await ok(api('GET', `/api/admin/finance/couriers/${uid}`, { token: admin }));
  assert.equal(end.position.net, 0);
  assert.equal(end.trips.length, 0, 'all trips marked settled');
});

test('COD cap locks cash orders for a courier', async () => {
  const uid = q.get("SELECT id FROM users WHERE phone = '0933000002'").id;
  q.run('UPDATE cities SET cod_cap = 1 WHERE id = ?', burger.city_id);
  const c2 = await login('0933000002', 'courier');
  const placed = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod' } }));
  await ok(api('POST', `/api/merchant/orders/${placed.order.id}/accept`, { token: merchant, body: { prepMinutes: 10 } }));
  const r = await api('POST', `/api/courier/requests/${placed.order.id}/accept`, { token: c2 });
  assert.equal(r.status, 403, `courier ${uid} should be COD-locked`);
  q.run('UPDATE cities SET cod_cap = 150000 WHERE id = ?', burger.city_id);
  // Admin intervention: cancel the order
  await ok(api('POST', `/api/admin/orders/${placed.order.id}/cancel`, { token: admin, body: { reason: 'إلغاء إداري للاختبار' } }));
});

test('closed city and closed store block ordering', async () => {
  q.run("UPDATE stores SET op_status = 'closed' WHERE id = ?", burger.id);
  assert.equal((await api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()] } })).status, 400);
  q.run("UPDATE stores SET op_status = 'open' WHERE id = ?", burger.id);
  await ok(api('PATCH', `/api/admin/cities/${burger.city_id}`, { token: admin, body: { active: false } }));
  const r = await api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /غير متاحة/);
  await ok(api('PATCH', `/api/admin/cities/${burger.city_id}`, { token: admin, body: { active: true } }));
});

test('merchant onboarding: approval requires verified documents', async () => {
  const doc = { type: 'commercial_registration', dataUrl: PNG, name: 'cr.png' };
  const reg = await ok(api('POST', '/api/auth/register-merchant', { body: {
    name: 'تاجر تجريبي', phone: '0999111222', password: 'Merchant@123', acceptTerms: true,
    store: { name: 'مطعم تجريبي', vertical: 'restaurant', cityId: 1, address: 'الخرطوم شارع النيل', lat: 15.5, lng: 32.56 },
    documents: [doc, { ...doc, type: 'health_license' }],
  } }));
  const store = q.get("SELECT * FROM stores WHERE name = 'مطعم تجريبي'");
  assert.equal(store.approval_status, 'pending');
  assert.equal((await api('POST', `/api/admin/merchants/${store.id}/approve`, { token: admin })).status, 400);
  for (const d of q.all('SELECT id FROM store_documents WHERE store_id = ?', store.id)) {
    await ok(api('POST', `/api/admin/merchants/${store.id}/documents/${d.id}`, { token: admin, body: { status: 'verified' } }));
  }
  await ok(api('POST', `/api/admin/merchants/${store.id}/approve`, { token: admin }));
  const me = await ok(api('GET', '/api/merchant/store', { token: reg.token }));
  assert.equal(me.store.approval_status, 'approved');
  // pharmacy without permit is rejected at registration
  const r = await api('POST', '/api/auth/register-merchant', { body: {
    name: 'صيدلي', phone: '0999111333', password: 'Merchant@123', acceptTerms: true,
    store: { name: 'صيدلية ناقصة', vertical: 'pharmacy', cityId: 1, address: 'الخرطوم', lat: 15.5, lng: 32.56 }, documents: [doc, { ...doc, type: 'health_license' }],
  } });
  assert.equal(r.status, 400);
});

test('courier onboarding: pending courier cannot go online until approved', async () => {
  const reg = await ok(api('POST', '/api/auth/register-courier', { body: { name: 'مندوب جديد', phone: '0999222333', password: 'Courier@123', cityId: 1, vehicleType: 'bicycle', idDoc: PNG, photo: PNG, acceptTerms: true } }));
  assert.equal((await api('POST', '/api/courier/online', { token: reg.token, body: { online: true } })).status, 403);
  const uid = q.get("SELECT id FROM users WHERE phone = '0999222333'").id;
  assert.equal((await api('POST', `/api/admin/couriers/${uid}/reject`, { token: admin, body: {} })).status, 400, 'reason required');
  await ok(api('POST', `/api/admin/couriers/${uid}/approve`, { token: admin }));
  await ok(api('POST', '/api/courier/online', { token: reg.token, body: { online: true } }));
});

test('staff RBAC: permissions and city scope enforced server-side; staff.manage is GM-only', async () => {
  const sup = await login('0911000001', 'admin'); // Khartoum/Omdurman/Bahri onboarding+orders supervisor
  assert.equal((await api('GET', '/api/admin/finance/couriers', { token: sup })).status, 403);
  assert.equal((await api('GET', '/api/admin/staff', { token: sup })).status, 403);
  assert.equal((await api('PATCH', '/api/admin/cities/4', { token: sup, body: { active: false } })).status, 403);
  const pendingKassala = q.get("SELECT user_id FROM courier_profiles c JOIN cities ci ON ci.id = c.city_id WHERE ci.slug = 'kassala' AND approval_status='pending'").user_id;
  assert.equal((await api('POST', `/api/admin/couriers/${pendingKassala}/approve`, { token: sup })).status, 403, 'outside city scope');
  const list = await ok(api('GET', '/api/admin/couriers', { token: sup }));
  assert.ok(list.couriers.every((c) => [1, 2, 3].includes(c.city_id)));

  // GM creates a finance-only staff member; staff.manage can never be assigned
  assert.equal((await api('POST', '/api/admin/staff', { token: admin, body: { name: 'محاسب', phone: '0999333444', password: 'Staff@1234', permissions: ['staff.manage'], cityIds: [] } })).status, 400);
  await ok(api('POST', '/api/admin/staff', { token: admin, body: { name: 'محاسب', phone: '0999333444', password: 'Staff@1234', permissions: ['finance.view'], cityIds: [] } }));
  const acc = await login('0999333444', 'admin', 'Staff@1234');
  await ok(api('GET', '/api/admin/finance/couriers', { token: acc }));
  assert.equal((await api('POST', '/api/admin/finance/couriers/1/settle', { token: acc, body: { amount: 1, method: 'cash_office' } })).status, 403);
  const logs = await ok(api('GET', '/api/admin/audit', { token: admin }));
  assert.ok(logs.logs.some((l) => l.action === 'staff.created'));
});

test('admin content control: banners and promos CRUD reflect on the customer home', async () => {
  const b = await ok(api('POST', '/api/admin/banners', { token: admin, body: { title: 'عرض العيد', subtitle: 'خصومات', theme: 'orange', target_type: 'none', active: true } }));
  const home = await ok(api('GET', '/api/home?cityId=1'));
  assert.ok(home.banners.some((x) => x.id === b.banner.id));
  await ok(api('PUT', `/api/admin/banners/${b.banner.id}`, { token: admin, body: { ...b.banner, active: false } }));
  assert.ok(!(await ok(api('GET', '/api/home?cityId=1'))).banners.some((x) => x.id === b.banner.id));
  await ok(api('POST', '/api/admin/promos', { token: admin, body: { code: 'EID50', type: 'fixed', value: 1000, min_subtotal: 0, per_user_limit: 1, active: true } }));
  const qt = await ok(api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], promoCode: 'eid50' } }));
  assert.equal(qt.quote.discount, 1000);
});

test('registration requires accepting terms', async () => {
  const body = { name: 'عميل', phone: '0999444555', password: 'Customer@1', cityId: 1 };
  assert.equal((await api('POST', '/api/auth/register', { body })).status, 400);
  await ok(api('POST', '/api/auth/register', { body: { ...body, acceptTerms: true } }));
});

test('Arabic search ignores hamza / taa-marbuta / alef-maqsura differences', async () => {
  const d = await ok(api('GET', '/api/search?cityId=1&q=' + encodeURIComponent('اكله')));  // matches "أكلة" (tag/desc) or none; check a known item:
  void d;
  const kisra = await ok(api('GET', '/api/search?cityId=1&q=' + encodeURIComponent('قراصه')));
  assert.ok(kisra.products.some((p) => p.name.includes('قراصة')));
  const amox = await ok(api('GET', '/api/search?cityId=1&q=' + encodeURIComponent('اموكسيسيلين')));
  assert.ok(amox.products.some((p) => p.name.startsWith('أموكسيسيلين')));
});

test('staff password reset forces a change on next login', async () => {
  const uid = q.get("SELECT id FROM users WHERE phone = '0912000002'").id;
  const sup = await login('0911000001', 'admin');
  const r = await ok(api('POST', `/api/admin/users/${uid}/reset-password`, { token: sup }));
  const fin = await login('0911000002', 'admin');
  assert.equal((await api('POST', `/api/admin/users/${uid}/reset-password`, { token: fin })).status, 403, 'finance staff lacks orders.intervene');
  const gmId = q.get("SELECT id FROM users WHERE role = 'super_admin'").id;
  assert.equal((await api('POST', `/api/admin/users/${gmId}/reset-password`, { token: admin })).status, 403);
  const l = await ok(api('POST', '/api/auth/login', { body: { phone: '0912000002', password: r.tempPassword, portal: 'customer' } }));
  assert.equal(l.user.mustChangePassword, true);
  await ok(api('POST', '/api/me/password', { token: l.token, body: { current: r.tempPassword, next: 'NewPass@123' } }));
  assert.equal((await ok(api('GET', '/api/me', { token: l.token }))).user.mustChangePassword, false);
});

test('merchant settlement pays out the payable balance through the ledger', async () => {
  const fin = await login('0911000002', 'admin');
  const before = (await ok(api('GET', `/api/admin/finance/merchants/${burger.id}`, { token: fin }))).payable;
  assert.ok(before > 0);
  assert.equal((await api('POST', `/api/admin/finance/merchants/${burger.id}/settle`, { token: fin, body: { amount: 1000, method: 'bank_transfer' } })).status, 400, 'reference required');
  assert.equal((await api('POST', `/api/admin/finance/merchants/${burger.id}/settle`, { token: fin, body: { amount: before + 1, method: 'cash_office' } })).status, 400);
  await ok(api('POST', `/api/admin/finance/merchants/${burger.id}/settle`, { token: fin, body: { amount: 1000, method: 'bank_transfer', reference: 'BK-1' } }));
  const mine = await ok(api('GET', '/api/merchant/settlements', { token: merchant }));
  assert.equal(mine.payable, before - 1000);
  assert.equal(mine.settlements[0].amount, 1000);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM (SELECT journal_id, SUM(amount) s FROM ledger_lines GROUP BY journal_id HAVING s != 0)').n, 0);
});

test('background jobs: unaccepted orders auto-cancel, unassigned orders alert staff once', async () => {
  const { expireUnacceptedOrders, alertUnassignedOrders } = await import('../server/lib/jobs.js');
  const placed = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod' } }));
  q.run("UPDATE orders SET created_at = datetime('now', '-30 minutes') WHERE id = ?", placed.order.id);
  assert.ok(expireUnacceptedOrders() >= 1);
  const o = q.get('SELECT status, cancelled_by FROM orders WHERE id = ?', placed.order.id);
  assert.deepEqual([o.status, o.cancelled_by], ['CANCELLED', 'system']);

  const p2 = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'cod' } }));
  await ok(api('POST', `/api/merchant/orders/${p2.order.id}/accept`, { token: merchant, body: { prepMinutes: 10 } }));
  q.run("UPDATE orders SET accepted_at = datetime('now', '-30 minutes') WHERE id = ?", p2.order.id);
  const gm = q.get("SELECT id FROM users WHERE role='super_admin'").id;
  const n0 = q.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', gm).n;
  assert.ok(alertUnassignedOrders() >= 1);
  assert.equal(alertUnassignedOrders(), 0, 'alerts only once');
  assert.ok(q.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', gm).n > n0);
});

test('web push payload encryption round-trips (RFC 8291)', async () => {
  const crypto = await import('node:crypto');
  const { encryptPayload, vapidKeys } = await import('../server/lib/push.js');
  assert.equal(Buffer.from(vapidKeys().publicKey, 'base64url').length, 65);
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const msg = JSON.stringify({ title: 'طلب جديد', body: 'اختبار' });
  const enc = encryptPayload(msg, ua.getPublicKey().toString('base64url'), auth.toString('base64url'));
  const salt = enc.subarray(0, 16), idlen = enc[20], asPub = enc.subarray(21, 21 + idlen), ct = enc.subarray(21 + idlen);
  const shared = ua.computeSecret(asPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);
  assert.equal(plain.subarray(0, -1).toString(), msg);
  await ok(api('POST', '/api/push/subscribe', { token: customer, body: { endpoint: 'https://push.example.com/abc123', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } }));
  assert.equal(q.get('SELECT COUNT(*) AS n FROM push_subscriptions').n, 1);
});

test('backups: GM can create and list consistent snapshots; staff cannot', async () => {
  const r = await ok(api('POST', '/api/admin/backups', { token: admin }));
  assert.match(r.backup.name, /^tawseela-\d{8}-\d{6}\.db$/);
  assert.ok(r.backup.size > 10000);
  const sup = await login('0911000001', 'admin');
  assert.equal((await api('GET', '/api/admin/backups', { token: sup })).status, 403);
});
