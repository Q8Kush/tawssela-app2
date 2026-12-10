// Store owners' money: one bank transfer settles one thing; days where ZOL FOOD owes the store are paid; free-text
// fields cannot redirect customers' money; a statement is disputed once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-mmoney-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const D = await import('../server/lib/dailyclose.js');
const L = await import('../server/lib/ledger.js');
const F = await import('../server/lib/finance.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOCS = { receiptDataUrl: PNG, invoiceDataUrl: PNG };
const clean = () => F.integrity().checks.filter((c) => !c.ok && c.key !== 'stale_unbilled').map((c) => c.key);
const storeOf = (phone) => q.get('SELECT s.* FROM stores s JOIN users u ON u.id = s.owner_id WHERE u.phone = ?', phone);

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  q.run("UPDATE statements SET status = 'settled' WHERE party_type = 'store'"); // start from a clean desk
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** A day for a store: what it owes (+) or is owed (−) through a ledger adjustment, then the daily close. */
function closeDayWith(store, amount) {
  L.postAdjustment({ partyType: 'store', partyId: store.id, amount, reason: amount > 0 ? 'رسوم توصيل اليوم' : 'خصومات عروض زول فود', by: q.get("SELECT id FROM users WHERE role = 'super_admin'").id, segment: store.vertical });
  q.run("UPDATE adjustments SET created_at = datetime('now','-2 minutes') WHERE statement_id IS NULL");
  const end = new Date(Date.now() + 60e3 * (1 + Math.random())).toISOString();
  D.runDailyClose({ start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار' });
  return q.get("SELECT * FROM statements WHERE party_type = 'store' AND party_id = ? ORDER BY id DESC LIMIT 1", store.id);
}

test('one bank transfer settles one thing: not twice, not for two stores, not a customer\'s transfer', async () => {
  const rest = storeOf('0922000001'), pharm = storeOf('0922000008');
  const tR = await login('0922000001', 'merchant'), tP = await login('0922000008', 'merchant');
  const a = closeDayWith(rest, 3000), b = closeDayWith(pharm, 2000);
  assert.equal(a.status, 'awaiting_confirmation'); assert.equal(b.status, 'awaiting_confirmation');
  const custRef = q.get("SELECT payment_ref FROM orders WHERE payment_ref IS NOT NULL AND payment_ref <> '' LIMIT 1")?.payment_ref;
  if (custRef) assert.equal((await api('POST', `/api/merchant/statements/${a.id}/pay`, { token: tR, body: { reference: custRef, ...DOCS } })).status, 409, "a customer's transfer number");
  await ok(api('POST', `/api/merchant/statements/${a.id}/pay`, { token: tR, body: { reference: 'FWR-11223344', ...DOCS } }));
  assert.equal((await api('POST', `/api/merchant/statements/${b.id}/pay`, { token: tP, body: { reference: 'fwr 11223344', ...DOCS } })).status, 409, 'same transfer for another store');
  // a customer cannot use a store's settlement transfer for an order either
  const pay = q.get("SELECT id FROM statement_payments WHERE reference = 'FWR-11223344'");
  const { refUsed } = await import('../server/lib/payref.js');
  assert.ok(refUsed('FWR11223344'));
  // a rejected transfer frees its number (the store may resend the same one once the bank shows it)
  await ok(api('POST', `/api/admin/payments/${pay.id}/verify`, { token: owner, body: { approve: false, kind: 'not_received' } }));
  assert.equal(refUsed('FWR11223344'), false);
  await ok(api('POST', `/api/merchant/statements/${a.id}/pay`, { token: tR, body: { reference: 'FWR-11223344', ...DOCS } }));
  assert.deepEqual(clean(), []);
});

test('a day where ZOL FOOD owes the store: approved by the close, on the payout desk, paid with its own number', async () => {
  const sup = storeOf('0922000010');
  const tS = await login('0922000010', 'merchant');
  const st = closeDayWith(sup, -4500);
  assert.equal(st.closing_balance, -4500);
  assert.equal(st.status, 'approved', 'the close approves it (figures from the ledger)');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%لكم مبلغ عند زول فود%'", sup.owner_id));
  assert.equal((await api('POST', `/api/merchant/statements/${st.id}/pay`, { token: tS, body: { reference: 'X-99887766', ...DOCS } })).status, 400, 'the store has nothing to transfer');
  const board = await ok(api('GET', '/api/admin/payouts', { token: owner }));
  const row = board.storesToPay.find((x) => x.id === st.id);
  assert.ok(row, 'on the payout desk');
  assert.equal(row.amount, 4500); assert.equal(board.totals.toStores >= 4500, true);
  assert.ok(row.bankAccount, 'with the store account');
  assert.equal((await api('POST', `/api/admin/payouts/store/${st.id}`, { token: owner, body: { reference: 'FWR-11223344' } })).status, 409, 'not with a number already used');
  const before = L.storeBalance(sup.id);
  const r = await ok(api('POST', `/api/admin/payouts/store/${st.id}`, { token: owner, body: { reference: 'ZF-OUT-5501' } }));
  assert.equal(r.statement.status, 'settled');
  assert.equal(L.storeBalance(sup.id) - before, 4500, 'the 4,500 owed to the store is cleared in the books');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%حوّلت لكم زول فود%' AND body LIKE '%ZF-OUT-5501%'", sup.owner_id));
  assert.equal((await api('POST', `/api/admin/payouts/store/${st.id}`, { token: owner, body: { reference: 'ZF-OUT-5502' } })).status, 400, 'paid once');
  assert.ok(!(await ok(api('GET', '/api/admin/payouts', { token: owner }))).storesToPay.find((x) => x.id === st.id));
  assert.deepEqual(clean(), []);
});

test('a statement is disputed once; after the review the store pays or talks to support', async () => {
  const s = storeOf('0922000004');
  const t = await login('0922000004', 'merchant');
  const st = closeDayWith(s, 2500);
  await ok(api('POST', `/api/merchant/statements/${st.id}/dispute`, { token: t, body: { reason: 'طلب ملغي ظهر في الكشف' } }));
  await ok(api('POST', `/api/admin/statements/${st.id}/send`, { token: owner }));
  assert.equal((await api('POST', `/api/merchant/statements/${st.id}/dispute`, { token: t, body: { reason: 'تاني نفس الاعتراض' } })).status, 409);
  await ok(api('POST', `/api/merchant/statements/${st.id}/pay`, { token: t, body: { reference: 'BOK-55667788', ...DOCS } }));
});

test('the checkout note cannot carry an account number (that changes only with the password)', async () => {
  const t = await login('0922000002', 'merchant');
  assert.equal((await api('PATCH', '/api/merchant/store', { token: t, body: { payment_info: 'حوّل على الحساب 9988776655 بدل القديم' } })).status, 400);
  assert.equal((await api('PATCH', '/api/merchant/store', { token: t, body: { payment_info: 'حوّل على ٩٩٨٨٧٧٦٦٥٥' } })).status, 400, 'Arabic digits too');
  assert.equal((await api('PATCH', '/api/merchant/store', { token: t, body: { description: 'اطلب واتساب 0912 345 678' } })).status, 400);
  await ok(api('PATCH', '/api/merchant/store', { token: t, body: { payment_info: 'اكتب اسمك ورقم الطلب في ملاحظة التحويل' } }));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'super_admin' AND n.title LIKE '%ملاحظة الدفع%'"));
});
