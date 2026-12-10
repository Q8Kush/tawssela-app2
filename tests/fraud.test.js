// «الدرع المالي»: reused/fake transfers and receipts are refused, warned, reported to the management, and repeated
// attempts block the account until the owner lifts it; staff money actions reach the owner; one bank account, owner-only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-fraud-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
const H = await import('./_helpers.js');
const { openDb, q, setSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const L = await import('../server/lib/ledger.js');
const D = await import('../server/lib/dailyclose.js');

let server, base, owner, fin, customer, cust2, merchant, burger, addressId, addr2;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let pic = 0;
const receipt = () => `data:image/png;base64,${Buffer.concat([PNG, Buffer.from(`receipt-${++pic}-${Math.random()}`)]).toString('base64')}`; // a different picture each time
let refN = 300000;
const ref = () => `FRD${++refN}`;
const item = () => ({ productId: q.get("SELECT id FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id).id, qty: 1,
  optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ? AND p.name = 'كلاسيك برجر' AND o.name = 'ساندوتش فقط'", burger.id).id] });
const order = (token, paymentRef, receiptDataUrl, addr = addressId) => api('POST', '/api/customer/orders', { token, body: { storeId: burger.id, addressId: addr, items: [item()], paymentMethod: 'direct_store', paymentRef, receiptDataUrl } });
const strikes = (uid) => q.get('SELECT COUNT(*) AS n FROM fraud_events WHERE user_id = ?', uid).n;
const uidOf = (phone) => q.get('SELECT id FROM users WHERE phone = ?', phone).id;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  q.run("UPDATE stores SET open_time = '00:00', close_time = '00:00'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  fin = await login('0911000002', 'admin');
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  customer = await login('0912000001', 'customer');
  cust2 = await login('0912000002', 'customer');
  merchant = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
  const a = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0];
  addr2 = (await ok(api('POST', '/api/customer/addresses', { token: cust2, body: { label: 'البيت', cityId: burger.city_id, details: 'بيت تجريبي', lat: a.lat, lng: a.lng } }))).address.id;
  setSetting('store_reg_bank', { name: 'بنكك', accountNo: '1234567890', accountName: 'زول فود للتوصيل' });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a reused transfer number or receipt picture is refused, warned ⛔, reported, and kept on record', async () => {
  const me = uidOf('0912000001');
  const pic1 = receipt();
  const first = (await ok(order(customer, ref(), pic1))).order;
  const again = await order(customer, first.payment_ref, receipt());
  assert.equal(again.status, 409);
  assert.match(again.data.error, /⛔/);
  assert.equal(strikes(me), 1, 'the strike survives the refused (rolled back) order');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%⛔ تحذير%'", me), 'the person is warned');
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%محاولة تلاعب مالي%'"), 'the management is told');
  const samePic = await order(cust2, ref(), pic1, addr2);
  assert.equal(samePic.status, 409, 'the same picture cannot pay for another order, even by someone else');
  assert.equal(strikes(uidOf('0912000002')), 1);
  // a fresh transfer with a fresh picture is fine
  await ok(order(customer, ref(), receipt()));
});

test('after repeated attempts the account is blocked: only the management can be reached, and they are alerted', async () => {
  const me = uidOf('0912000001');
  const used = q.get("SELECT payment_ref FROM orders WHERE customer_id = ? AND payment_ref LIKE 'FRD%' ORDER BY id LIMIT 1", me).payment_ref;
  await order(customer, used, receipt()); // 2
  const third = await order(customer, used, receipt()); // 3 → blocked
  assert.equal(third.status, 409, JSON.stringify(third.data));
  assert.ok(q.get('SELECT fraud_blocked_at FROM users WHERE id = ?', me).fraud_blocked_at, 'blocked');
  const blocked = await order(customer, ref(), receipt());
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.details?.code, 'FRAUD_BLOCKED');
  assert.equal((await api('POST', '/api/customer/addresses', { token: customer, body: { label: 'x', cityId: 1, details: 'xx', lat: 15.5, lng: 32.5 } })).status, 403);
  await ok(api('GET', '/api/me', { token: customer }));
  await ok(api('POST', '/api/chat', { token: customer, body: { text: 'ليه حسابي موقوف؟' } }));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%تواصل من حساب محجوب%'"), 'contact from a blocked account is flagged');
  const thread = q.get('SELECT id FROM chat_threads WHERE user_id = ? ORDER BY id DESC LIMIT 1', me);
  const view = await ok(api('GET', `/api/admin/chats/${thread.id}`, { token: owner }));
  assert.ok(view.fraud?.blockedAt, 'the conversation shows the block to whoever answers');
  const board = await ok(api('GET', '/api/admin/fraud', { token: fin }));
  assert.ok(board.people.find((p) => p.id === me && p.fraud_blocked_at));
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: owner }))).fraud >= 1, true);
  // only the owner lifts it, with a reason
  assert.equal((await api('POST', `/api/admin/fraud/${me}/unblock`, { token: fin, body: { note: 'راجعت الحالة معه' } })).status, 403);
  await ok(api('POST', `/api/admin/fraud/${me}/unblock`, { token: owner, body: { note: 'راجعت الحالة معه بالتلفون' } }));
  assert.equal(strikes(me), 3, 'the record is kept');
  await ok(order(customer, ref(), receipt()));
});

test('a store cannot pay its day with a picture or number already used; finance can mark a payment fake', async () => {
  const sid = burger.id, oid = burger.owner_id;
  const by = uidOf('0911000002');
  L.postAdjustment({ partyType: 'store', partyId: sid, amount: 3000, reason: 'رسوم توصيل اليوم', by, segment: 'restaurant' });
  q.run("UPDATE adjustments SET created_at = datetime('now','-2 minutes') WHERE statement_id IS NULL");
  const end = new Date(Date.now() + 60e3).toISOString();
  D.runDailyClose({ start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار' });
  const st = q.get("SELECT * FROM statements WHERE party_type = 'store' AND party_id = ? AND closing_balance > 0 ORDER BY id DESC LIMIT 1", sid);
  const custPic = receipt();
  await ok(order(cust2, ref(), custPic, addr2));
  const r1 = await api('POST', `/api/merchant/statements/${st.id}/pay`, { token: merchant, body: { reference: ref(), receiptDataUrl: custPic, invoiceDataUrl: receipt() } });
  assert.equal(r1.status, 409, "a customer's receipt picture");
  assert.equal(strikes(oid), 1);
  const pay = await ok(api('POST', `/api/merchant/statements/${st.id}/pay`, { token: merchant, body: { reference: 'BNK-77001122', receiptDataUrl: receipt(), invoiceDataUrl: receipt() } }));
  await ok(api('POST', `/api/admin/payments/${pay.payment.id}/verify`, { token: fin, body: { approve: false, kind: 'fake', note: 'رقم العملية غير موجود في كشف البنك' } }));
  assert.equal(strikes(oid), 2, 'a fake receipt is a strike');
  assert.ok(q.get("SELECT 1 FROM fraud_events WHERE user_id = ? AND kind = 'fake_receipt' AND reported_by = ?", oid, by));
  // third → the store is blocked and disappears for customers
  const pay2 = await ok(api('POST', `/api/merchant/statements/${st.id}/pay`, { token: merchant, body: { reference: 'BNK-77001133', receiptDataUrl: receipt(), invoiceDataUrl: receipt() } }));
  await ok(api('POST', `/api/admin/payments/${pay2.payment.id}/verify`, { token: owner, body: { approve: false, kind: 'fake' } }));
  assert.ok(q.get('SELECT fraud_blocked_at FROM users WHERE id = ?', oid).fraud_blocked_at);
  const o = await order(cust2, ref(), receipt(), addr2);
  assert.equal(o.status, 400, 'customers cannot order from a blocked store');
  assert.equal((await api('GET', '/api/merchant/statements', { token: merchant })).status, 200, 'the store still sees what it owes');
  assert.equal((await api('POST', `/api/merchant/statements/${st.id}/pay`, { token: merchant, body: { reference: 'BNK-77001144', receiptDataUrl: receipt(), invoiceDataUrl: receipt() } })).status, 403);
  await ok(api('POST', `/api/admin/fraud/${oid}/unblock`, { token: owner, body: { note: 'اتصل وسدد المبلغ' } }));
});

test('a store reporting a fake customer transfer strikes the customer, with the store named', async () => {
  const o = (await ok(order(cust2, ref(), receipt(), addr2))).order;
  const before0 = strikes(uidOf('0912000002'));
  await ok(api('POST', `/api/merchant/orders/${o.id}/reject`, { token: merchant, body: { reason: 'المبلغ ما وصل حسابنا', fakeReceipt: true } }));
  assert.equal(strikes(uidOf('0912000002')), before0 + 1);
  assert.ok(q.get("SELECT 1 FROM fraud_events WHERE kind = 'store_report' AND reported_by = ?", burger.owner_id));
});

test('money moves only by bank transfer; who enters money in cannot confirm it; staff corrections wait for the owner', async () => {
  const c = q.get("SELECT user_id FROM courier_profiles WHERE approval_status = 'approved' LIMIT 1").user_id;
  assert.equal((await api('POST', `/api/admin/finance/couriers/${c}/settle`, { token: fin, body: { amount: 100, method: 'cash_office' } })).status, 400, 'no cash');
  const st = q.get("SELECT id FROM statements WHERE status IN ('approved','partially_settled') LIMIT 1");
  if (st) assert.equal((await api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: 1, method: 'cash_office', reference: 'CASH-1' } })).status, 400);
  const bal = L.storeBalance(burger.id);
  const rq = await ok(api('POST', '/api/admin/adjustments', { token: fin, body: { partyType: 'store', partyId: burger.id, amount: -5000, reason: 'تعويض عن طلب ملغي' } }));
  assert.equal(rq.requested, true);
  assert.equal(L.storeBalance(burger.id), bal, 'nothing moves until the owner decides');
  assert.equal((await api('POST', `/api/admin/adjustment-requests/${rq.id}/decide`, { token: fin, body: { approve: true } })).status, 403);
  await ok(api('POST', `/api/admin/adjustment-requests/${rq.id}/decide`, { token: owner, body: { approve: true } }));
  assert.equal(L.storeBalance(burger.id), bal - 5000);
  assert.equal((await api('POST', `/api/admin/adjustment-requests/${rq.id}/decide`, { token: owner, body: { approve: true } })).status, 409, 'once');
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%طلب تعديل مالي%'"));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '👁%'"), 'staff money actions reach the owner');
});

test('one ZOL FOOD account (Bankak or Fawry), changed only by the owner, loudly', async () => {
  const body = { fee: 0, bankName: 'بنكك', accountNo: '9988776655', accountName: 'زول فود للتوصيل' };
  assert.equal((await api('PUT', '/api/admin/reg-fee', { token: fin, body })).status, 403);
  assert.equal((await api('PUT', '/api/admin/reg-fee', { token: owner, body: { ...body, bankName: 'بنك آخر' } })).status, 400);
  await ok(api('PUT', '/api/admin/reg-fee', { token: owner, body }));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%حساب زول فود البنكي%'"));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.phone = '0911000002' AND n.title LIKE '%تغيّر حساب زول فود%'"));
});

test('probing records that are not yours many times is a strike', async () => {
  const t = await login('0912000003', 'customer').catch(() => null);
  if (!t) return;
  const me = uidOf('0912000003');
  for (let i = 0; i < 26; i++) await api('GET', `/api/customer/orders/${900000 + i}`, { token: t });
  assert.equal(q.get("SELECT COUNT(*) AS n FROM fraud_events WHERE user_id = ? AND kind = 'probing'", me).n, 1);
});
