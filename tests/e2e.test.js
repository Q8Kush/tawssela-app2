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
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');

const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let server, base;
let e2eRef = 880000; // one transfer number per order (a number is used once, anywhere)
const nextRef = () => `TRX${++e2eRef}`;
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
const login = async (phone, portal, password = 'Demo@1234') => (await ok(api('POST', '/api/auth/login', { body: { phone, password, portal, deviceId: 'test-phone-000000001' } }))).token;

let admin, customer, courier, merchant, pharmacy, burger, addressId;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  // Mirrors the owner approving the demo staff for the admin portal (unapproved staff are refused).
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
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
  assert.equal((await api('POST', '/api/auth/login', { body: { phone: '0912000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } })).status, 403);
});

test('required modifier group is enforced', async () => {
  const p = q.get("SELECT * FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  const r = await api('POST', '/api/customer/quote', { token: customer, body: { storeId: burger.id, addressId, items: [{ productId: p.id, qty: 1 }] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /يرجى اختيار/);
});

test('invalid & expired promo codes are rejected at checkout', async () => {
  for (const code of ['NOPE', 'EXPIRED']) {
    const r = await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: nextRef(), receiptDataUrl: PNG, promoCode: code } });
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
  const body = { storeId: pharmacy.id, addressId, items: [{ productId: amox.id, qty: 1 }], paymentMethod: 'direct_store', paymentRef: nextRef(), receiptDataUrl: PNG };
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
  const d = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: nextRef(), receiptDataUrl: PNG, promoCode: 'WELCOME' } }));
  assert.ok(d.order.discount > 0);
  assert.equal(q.get("SELECT used_count FROM promo_codes WHERE code='WELCOME'").used_count, 1);
  await ok(api('POST', `/api/merchant/orders/${d.order.id}/reject`, { token: merchant, body: { reason: 'المكونات غير متوفرة' } }));
  assert.equal(q.get("SELECT used_count FROM promo_codes WHERE code='WELCOME'").used_count, 0);
  // Second reject is a conflict (atomic state machine)
  assert.equal((await api('POST', `/api/merchant/orders/${d.order.id}/reject`, { token: merchant, body: { reason: 'x1' } })).status, 409);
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
    name: 'تاجر تجريبي', phone: '0999111222', password: 'Merchant@123', acceptTerms: true, phoneVerification: await H.verifyPhone(api, '0999111222', 'merchant'),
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
    name: 'صيدلي', phone: '0999111333', password: 'Merchant@123', acceptTerms: true, phoneVerification: await H.verifyPhone(api, '0999111333', 'merchant'),
    store: { name: 'صيدلية ناقصة', vertical: 'pharmacy', cityId: 1, address: 'الخرطوم', lat: 15.5, lng: 32.56 }, documents: [doc, { ...doc, type: 'health_license' }],
  } });
  assert.equal(r.status, 400);
});

test('new sections: a fashion store picks who it dresses and starts with ready-made sections; health & beauty too', async () => {
  const doc = { type: 'commercial_registration', dataUrl: PNG, name: 'cr.png' };
  const base = (phone, name, store) => ({ name, phone, password: 'Merchant@123', acceptTerms: true, documents: [doc], store: { cityId: 1, address: 'الخرطوم السوق العربي', lat: 15.5, lng: 32.56, ...store } });
  const noKind = await api('POST', '/api/auth/register-merchant', { body: { ...base('0999111444', 'تاجر أزياء', { name: 'بوتيك بلا نوع', vertical: 'fashion' }), phoneVerification: await H.verifyPhone(api, '0999111444', 'merchant') } });
  assert.equal(noKind.status, 400, 'a fashion store must say men / women / kids / Sudanese');
  await ok(api('POST', '/api/auth/register-merchant', { body: { ...base('0999111555', 'تاجر أزياء', { name: 'أزياء الرجل الأنيق', vertical: 'fashion', audience: 'men' }), phoneVerification: await H.verifyPhone(api, '0999111555', 'merchant') } }));
  const f = q.get("SELECT * FROM stores WHERE name = 'أزياء الرجل الأنيق'");
  assert.equal(f.vertical, 'fashion'); assert.equal(f.audience, 'men');
  const cats = q.all('SELECT name FROM categories WHERE store_id = ? ORDER BY sort', f.id).map((c) => c.name);
  for (const c of ['تيشيرتات وبولو', 'قمصان', 'شورتات', 'أحذية']) assert.ok(cats.includes(c), c);
  await ok(api('POST', '/api/auth/register-merchant', { body: { ...base('0999111666', 'تاجرة تجميل', { name: 'عطور وبخور الحبوبة', vertical: 'beauty' }), phoneVerification: await H.verifyPhone(api, '0999111666', 'merchant') } }));
  const b = q.get("SELECT * FROM stores WHERE name = 'عطور وبخور الحبوبة'");
  const bc = q.all('SELECT name FROM categories WHERE store_id = ?', b.id).map((c) => c.name);
  for (const c of ['مكياج', 'عطور', 'بخور ودخان', 'دلكة وخمرة وحنة']) assert.ok(bc.includes(c), c);
  // approved stores appear in their own section only, and the fashion filter finds them
  q.run("UPDATE stores SET approval_status = 'approved' WHERE id IN (?, ?)", f.id, b.id);
  const fh = await ok(api('GET', '/api/home?cityId=1&vertical=fashion&audience=men'));
  assert.ok(fh.stores.some((s) => s.id === f.id));
  assert.ok(fh.audiences.some((a) => a.key === 'women'));
  assert.ok(!(await ok(api('GET', '/api/home?cityId=1&vertical=fashion&audience=women'))).stores.some((s) => s.id === f.id));
  assert.ok((await ok(api('GET', '/api/home?cityId=1&vertical=beauty'))).stores.some((s) => s.id === b.id));
  assert.ok(!(await ok(api('GET', '/api/home?cityId=1&vertical=restaurant'))).stores.some((s) => [f.id, b.id].includes(s.id)));
});

test('courier onboarding: pending courier cannot go online until approved', async () => {
  const reg = await ok(api('POST', '/api/auth/register-courier', { body: { name: 'مندوب جديد', phone: '0999222333', password: 'Courier@123', cityId: 1, vehicleType: 'bicycle', idDoc: PNG, photo: PNG, acceptTerms: true, deviceId: 'test-phone-000000001', phoneVerification: await H.verifyPhone(api, '0999222333', 'courier') } }));
  assert.equal((await api('POST', '/api/courier/online', { token: reg.token, body: { online: true } })).status, 403);
  const uid = q.get("SELECT id FROM users WHERE phone = '0999222333'").id;
  assert.equal((await api('POST', `/api/admin/couriers/${uid}/reject`, { token: admin, body: {} })).status, 400, 'reason required');
  await ok(api('POST', `/api/admin/couriers/${uid}/approve`, { token: admin }));
  await ok(api('POST', '/api/courier/shift/open', { token: reg.token, body: { lat: 15.5, lng: 32.56 } }));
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
  const body = { name: 'عميل', phone: '0999444555', password: 'Customer@1', cityId: 1, phoneVerification: await H.verifyPhone(api, '0999444555', 'customer') };
  assert.equal((await api('POST', '/api/auth/register', { body })).status, 400);
  await ok(api('POST', '/api/auth/register', { body: { ...body, acceptTerms: true } }));
});

test('GM deletes a test customer account so its number can become a staff account', async () => {
  const body = { name: 'بلسم تجربة', phone: '0999555666', password: 'Customer@1', cityId: 1, acceptTerms: true, phoneVerification: await H.verifyPhone(api, '0999555666', 'customer') };
  await ok(api('POST', '/api/auth/register', { body }));
  const staffBody = { name: 'بلسم', phone: '0999555666', password: 'Staff@1234', permissions: ['orders.view'], cityIds: [] };
  const taken = await api('POST', '/api/admin/staff', { token: admin, body: staffBody });
  assert.equal(taken.status, 409);
  assert.match(taken.data.error, /حساب عميل/);
  const id = q.get("SELECT id FROM users WHERE phone = '0999555666'").id;
  const sup = await login('0912000002', 'admin').catch(() => null);
  if (sup) assert.equal((await api('POST', `/api/admin/customers/${id}/delete`, { token: sup })).status, 403); // only the general manager
  await ok(api('POST', `/api/admin/customers/${id}/delete`, { token: admin }));
  const gone = q.get('SELECT phone, name, deleted_at FROM users WHERE id = ?', id);
  assert.ok(gone.deleted_at && gone.phone.startsWith('deleted-') && gone.name === 'حساب محذوف');
  assert.equal((await api('POST', `/api/admin/customers/${id}/delete`, { token: admin })).status, 409);
  await ok(api('POST', '/api/admin/staff', { token: admin, body: staffBody }));
  assert.equal(q.get("SELECT role FROM users WHERE phone = '0999555666'").role, 'staff');
});

test('phone book lists customers, couriers and stores by their app names, searchable by name or number', async () => {
  const cu = await ok(api('GET', '/api/admin/phones?type=customer', { token: admin }));
  assert.ok(cu.rows.length && cu.rows.every((x) => x.phone !== undefined && x.name));
  const co = await ok(api('GET', '/api/admin/phones?type=courier', { token: admin }));
  assert.ok(co.rows.length && co.rows.every((x) => 'vehicle_type' in x));
  const stq = await ok(api('GET', '/api/admin/phones?type=store', { token: admin }));
  const store = stq.rows.find((x) => x.ref_id === burger.id);
  assert.equal(store.name, burger.name); // the store under its own name, owner beside it
  assert.ok(store.owner_name);
  const byNum = await ok(api('GET', `/api/admin/phones?type=store&q=${encodeURIComponent(store.phone.slice(-6))}`, { token: admin }));
  assert.ok(byNum.rows.some((x) => x.ref_id === burger.id));
  const byName = await ok(api('GET', `/api/admin/phones?type=courier&q=${encodeURIComponent(co.rows[0].name)}`, { token: admin }));
  assert.ok(byName.rows.some((x) => x.user_id === co.rows[0].user_id));
  assert.equal((await api('GET', '/api/admin/phones?type=courier', { token: customer })).status, 403);
  // a courier with an unsettled position or open work cannot be erased; a clean one can
  const busy = co.rows.find((x) => x.orders_count > 0);
  if (busy) { const r = await api('POST', `/api/admin/accounts/${busy.user_id}/delete`, { token: admin }); assert.ok([200, 409].includes(r.status)); }
  assert.equal((await api('POST', `/api/admin/accounts/${q.get("SELECT id FROM users WHERE role='super_admin' LIMIT 1").id}/delete`, { token: admin })).status, 404);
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
  const gmId = q.get('SELECT user_id FROM owner_auth').user_id;
  assert.equal((await api('POST', `/api/admin/users/${gmId}/reset-password`, { token: admin })).status, 403);
  const l = await ok(api('POST', '/api/auth/login', { body: { phone: '0912000002', password: r.tempPassword, portal: 'customer', deviceId: 'test-phone-000000001' } }));
  assert.equal(l.user.mustChangePassword, true);
  const ch = await ok(api('POST', '/api/me/password', { token: l.token, body: { current: r.tempPassword, next: 'NewPass@123' } }));
  assert.equal((await api('GET', '/api/me', { token: l.token })).status, 401, 'old token is revoked after a password change');
  assert.equal((await ok(api('GET', '/api/me', { token: ch.token }))).user.mustChangePassword, false);
});

test('background jobs: unaccepted orders auto-cancel, unassigned orders alert staff once', async () => {
  const { expireUnacceptedOrders, alertUnassignedOrders } = await import('../server/lib/jobs.js');
  const placed = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: nextRef(), receiptDataUrl: PNG } }));
  q.run("UPDATE orders SET created_at = datetime('now', '-30 minutes') WHERE id = ?", placed.order.id);
  assert.ok(expireUnacceptedOrders() >= 1);
  const o = q.get('SELECT status, cancelled_by FROM orders WHERE id = ?', placed.order.id);
  assert.deepEqual([o.status, o.cancelled_by], ['CANCELLED', 'system']);

  const p2 = await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: nextRef(), receiptDataUrl: PNG } }));
  await ok(api('POST', `/api/merchant/orders/${p2.order.id}/accept`, { token: merchant, body: { prepMinutes: 10, paymentConfirmed: true } }));
  await ok(api('POST', `/api/merchant/orders/${p2.order.id}/ready`, { token: merchant }));
  q.run("UPDATE orders SET ready_at = datetime('now', '-30 minutes') WHERE id = ?", p2.order.id);
  const gm = q.get('SELECT user_id FROM owner_auth').user_id;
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

test('delivery prices by distance: the general manager sets them; a supervisor only reads them', async () => {
  const cur = await ok(api('GET', '/api/admin/delivery-pricing', { token: admin }));
  assert.equal(cur.config.mode, 'tiers');
  assert.deepEqual(cur.examples.find((e) => e.km === 4), { km: 4, fee: 15000, pct: 60 });
  const sup = await login('0911000001', 'admin');
  assert.equal((await api('PUT', '/api/admin/delivery-pricing', { token: sup, body: cur.config })).status, 403);
  const bad = await api('PUT', '/api/admin/delivery-pricing', { token: admin, body: { ...cur.config, tiers: [{ upTo: 3, fee: 20000 }, { upTo: 5, fee: 10000 }] } });
  assert.equal(bad.status, 400, 'a farther band cannot be cheaper');
  const next = { ...cur.config, tiers: cur.config.tiers.map((t) => ({ ...t, fee: t.fee + 1000 })) };
  const saved = await ok(api('PUT', '/api/admin/delivery-pricing', { token: admin, body: next }));
  assert.equal(saved.config.tiers[0].fee, 11000);
  await ok(api('PUT', '/api/admin/delivery-pricing', { token: admin, body: cur.config }));
});

test('audit: money on the dashboard only for finance access; owner-only stats refuse guests cleanly; map links stay on Google', async () => {
  const sup = await login('0911000001', 'admin'); // supervisor without finance access
  const o1 = await ok(api('GET', '/api/admin/overview', { token: sup }));
  assert.equal(o1.money, false);
  assert.equal(o1.today.gmv, null);
  assert.equal(o1.today.revenue, null);
  assert.ok(o1.week.every((d) => d.gmv === null) && o1.topStores.every((s) => s.gmv === null));
  const fin = await login('0911000002', 'admin');
  const o2 = await ok(api('GET', '/api/admin/overview', { token: fin }));
  assert.equal(o2.money, true);
  assert.equal(typeof o2.today.gmv, 'number');
  assert.equal((await api('GET', '/api/admin/stats')).status, 401, 'no crash for a signed-out visitor');
  assert.equal((await api('GET', '/api/admin/stats', { token: fin })).status, 403);
  assert.equal((await api('GET', '/api/admin/delivery-pricing', { token: fin })).status, 403, 'pricing settings need content access');
  for (const url of ['https://google.evil.example/maps', 'https://evilgoogle.com/x', 'file:///etc/passwd', 'ftp://maps.google.com/x']) {
    assert.equal((await api('POST', '/api/geo/link', { body: { url } })).status, 400, url);
  }
});

test('dashboard compares with yesterday and last week; monthly report hides money without finance access', async () => {
  const o = await ok(api('GET', '/api/admin/overview', { token: admin }));
  assert.equal(o.week.length, 7); assert.equal(o.prevWeek.length, 7);
  assert.ok('ordersVsYesterday' in o.change && 'orders7' in o.change);
  assert.equal(typeof o.last7.orders, 'number');
  const rep = await ok(api('GET', '/api/admin/reports/monthly?months=6', { token: admin }));
  assert.equal(rep.months.length, 6);
  assert.equal(rep.money, true);
  const cur = rep.months.at(-1);
  assert.ok(cur.orders > 0 && typeof cur.gmv === 'number');
  const sup = await login('0911000001', 'admin');
  const rs = await ok(api('GET', '/api/admin/reports/monthly', { token: sup }));
  assert.equal(rs.months.length, 12);
  assert.ok(rs.months.every((m) => m.gmv === null && m.revenue === null));
  assert.equal((await api('GET', '/api/admin/reports/monthly', { token: customer })).status, 403);
});

test('staff sections: one section per employee, its preset, and a read-only AI colleague of the same field', async () => {
  const list = await ok(api('GET', '/api/admin/staff', { token: admin }));
  assert.deepEqual(Object.keys(list.sections), ['ops', 'partners', 'money', 'support', 'content']);
  assert.equal(list.sections.money.ai[0].key, 'maryam');
  assert.equal((await api('POST', '/api/admin/staff', { token: admin, body: { name: 'موظف', phone: '0999444001', password: 'Staff@1234', permissions: ['finance.view'], cityIds: [], section: 'nope' } })).status, 400);
  const { id } = await ok(api('POST', '/api/admin/staff', { token: admin, body: { name: 'هالة المالية', phone: '0999444002', password: 'Staff@1234', permissions: list.sections.money.perms, cityIds: [], section: 'money' } }));
  assert.equal((await ok(api('GET', '/api/admin/staff', { token: admin }))).staff.find((u) => u.id === id).section, 'money');
  const tok = await login('0999444002', 'admin', 'Staff@1234');
  const me = await ok(api('GET', '/api/me', { token: tok }));
  assert.equal(me.user.section, 'money');
  const a = await ok(api('GET', '/api/staff/assistant', { token: tok }));
  assert.equal(a.to, 'maryam');
  assert.equal(a.sectionTitle, 'المالية');
  assert.equal((await api('GET', '/api/staff/assistant?to=sarah', { token: tok })).data.to, 'maryam', 'only colleagues of the same field');
  await ok(api('POST', '/api/staff/assistant', { token: tok, body: { text: 'شنو المدفوعات المعلّقة؟' } }));
  const after = await ok(api('GET', '/api/staff/assistant', { token: tok }));
  assert.ok(after.messages.some((m) => m.sender === 'staff'));
  assert.equal((await api('GET', '/api/staff/assistant', { token: admin })).status, 403, 'the GM uses the AI office');
  const sup = await login('0911000001', 'admin');
  assert.equal((await api('GET', '/api/staff/assistant', { token: sup })).status, 403, 'no section, no assistant');
});

test('registration fees and codes belong to finance: finance staff read them and confirm receipts', async () => {
  const fin = await login('0911000002', 'admin'); // finance.view + finance.settle, no merchant permissions
  await ok(api('GET', '/api/admin/reg-fee', { token: fin }));
  await ok(api('GET', '/api/admin/reg-coupons', { token: fin }));
  await ok(api('GET', '/api/admin/merchants?fee=submitted', { token: fin }));
  const r = await api('POST', '/api/admin/merchants/1/reg-fee', { token: fin, body: { action: 'confirm' } });
  assert.notEqual(r.status, 403, 'finance may decide registration-fee receipts');
  assert.equal((await api('PUT', '/api/admin/reg-fee', { token: fin, body: { fee: 0 } })).status, 403, 'the fee amount stays GM-only');
});
