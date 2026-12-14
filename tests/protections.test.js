// Closing the three money gaps: the store security deposit («التأمين»), customer refunds with a deadline and proof
// («الاسترداد»), and matching the bank statement against every pending transfer («مطابقة كشف البنك»).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-prot-'));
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
const R = await import('../server/lib/refunds.js');
const G = await import('../server/lib/geo.js');
const F = await import('../server/lib/finance.js');

let server, base, owner, fin, customer, merchant, burger, addressId;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let pic = 0;
const receipt = () => `data:image/png;base64,${Buffer.concat([PNG, Buffer.from(`r-${++pic}-${Math.random()}`)]).toString('base64')}`;
let refN = 700000;
const ref = () => `PRT${++refN}`;
const item = () => ({ productId: q.get("SELECT id FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id).id, qty: 1,
  optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ? AND p.name = 'كلاسيك برجر' AND o.name = 'ساندوتش فقط'", burger.id).id] });
const placeOrder = async () => (await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', paymentRef: ref(), receiptDataUrl: receipt() } }))).order;
const titles = (uid, since) => q.all('SELECT title FROM notifications WHERE user_id = ? AND id > ? ORDER BY id', uid, since).map((n) => n.title);
const mark = () => q.get('SELECT COALESCE(MAX(id),0) AS m FROM notifications').m;
const balanced = () => assert.equal(q.get('SELECT COALESCE(SUM(amount),0) AS s FROM ledger_lines').s, 0, 'ledger stays balanced');

before(async () => {
  openDb(path.join(dir, 'test.db'));
  setSetting('delivery_pricing', { mode: 'distance' }); // these money checks use the per-city formula's small fees (tiers: tests/pricing)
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
  merchant = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
  setSetting('store_reg_bank', { name: 'بنكك', accountNo: '1234567890', accountName: 'زول فود للتوصيل' });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('refund: a rejected paid order opens a refund; the store returns it with proof and the customer confirms', async () => {
  const o = await placeOrder();
  await ok(api('POST', `/api/merchant/orders/${o.id}/reject`, { token: merchant, body: { reason: 'نفدت الكمية' } }));
  let d = (await ok(api("GET", `/api/customer/orders/${o.id}`, { token: customer }))).order;
  assert.equal(d.refund.status, 'awaiting_account');
  assert.equal(d.refund.amount, o.total, 'the full amount comes back');
  // the store cannot "send" before it knows where to
  const rid = R.refundForOrder(o.id).id;
  assert.equal((await api('POST', `/api/merchant/refunds/${rid}/sent`, { token: merchant, body: { reference: ref(), receiptDataUrl: receipt() } })).status, 409);
  const m0 = mark();
  await ok(api('POST', `/api/customer/orders/${o.id}/refund-account`, { token: customer, body: { bank: 'بنكك', accountNo: '0912 345 678', accountName: 'عميل تجريبي' } }));
  assert.ok(titles(burger.owner_id, m0).some((t) => t.includes('لازم ترجعوا')), 'the store is told how much, where, and by when');
  const list = await ok(api('GET', '/api/merchant/refunds', { token: merchant }));
  assert.equal(list.refunds[0].customer_account_no, '0912345678');
  // a transfer number already used elsewhere is refused (and is a strike)
  assert.equal((await api('POST', `/api/merchant/refunds/${rid}/sent`, { token: merchant, body: { reference: o.payment_ref, receiptDataUrl: receipt() } })).status, 409);
  const sentRef = ref();
  await ok(api('POST', `/api/merchant/refunds/${rid}/sent`, { token: merchant, body: { reference: sentRef, receiptDataUrl: receipt() } }));
  d = (await ok(api("GET", `/api/customer/orders/${o.id}`, { token: customer }))).order;
  assert.equal(d.refund.status, 'sent'); assert.equal(d.refund.storeRef, sentRef);
  await ok(api('POST', `/api/customer/orders/${o.id}/refund-answer`, { token: customer, body: { received: true } }));
  assert.equal(R.refundForOrder(o.id).status, 'confirmed');
});

test('refund: a store past its deadline gets a red point; ZOL FOOD refunds the customer and the store owes it', async () => {
  const o = await placeOrder();
  await ok(api('POST', `/api/merchant/orders/${o.id}/reject`, { token: merchant, body: { reason: 'مغلق' } }));
  await ok(api('POST', `/api/customer/orders/${o.id}/refund-account`, { token: customer, body: { bank: 'فوري', accountNo: '55667788', accountName: 'عميل تجريبي' } }));
  const rid = R.refundForOrder(o.id).id;
  q.run("UPDATE order_refunds SET due_at = datetime('now','-1 hour') WHERE id = ?", rid);
  const pts = q.get('SELECT red_points FROM stores WHERE id = ?', burger.id).red_points;
  R.refundsJob(); R.refundsJob();
  assert.equal(q.get('SELECT red_points FROM stores WHERE id = ?', burger.id).red_points, pts + 1, 'one red point, once');
  const board = await ok(api('GET', '/api/admin/refunds', { token: fin }));
  assert.ok(board.refunds.find((x) => x.id === rid && x.overdue === 1), 'shown on the finance desk as overdue');
  const before = L.storeBalance(burger.id);
  const bank = q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = 'PLATFORM_BANK'").b;
  const zr = ref();
  await ok(api('POST', `/api/admin/refunds/${rid}/zol-pay`, { token: fin, body: { reference: zr } }));
  assert.equal(R.refundForOrder(o.id).status, 'paid_by_zol');
  assert.equal(L.storeBalance(burger.id) - before, o.total, 'added to what the store owes');
  assert.equal(q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = 'PLATFORM_BANK'").b - bank, -o.total, 'cash left ZOL FOOD');
  assert.equal((await api('POST', `/api/admin/refunds/${rid}/zol-pay`, { token: fin, body: { reference: ref() } })).status, 409, 'only once');
  assert.equal((await api('POST', `/api/merchant/refunds/${rid}/sent`, { token: merchant, body: { reference: zr, receiptDataUrl: receipt() } })).status, 409);
  balanced();
});

test('refund: a store that confirmed the money arrived can never say it did not', async () => {
  const o = await placeOrder();
  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 15, paymentConfirmed: true } }));
  await ok(api('POST', `/api/admin/orders/${o.id}/cancel`, { token: owner, body: { reason: 'تعذّر التوصيل للمنطقة' } }));
  const rid = R.refundForOrder(o.id).id;
  assert.equal((await api('POST', `/api/merchant/refunds/${rid}/not-received`, { token: merchant, body: { note: 'ما وصل' } })).status, 403);
  // but a store that refused the order because the transfer never came says so at once
  const o2 = await placeOrder();
  await ok(api('POST', `/api/merchant/orders/${o2.id}/reject`, { token: merchant, body: { reason: 'التحويل ما وصل', fakeReceipt: true } }));
  assert.equal(R.refundForOrder(o2.id).status, 'store_not_received');
});

test('deposit: a store that must keep one is closed until it is in, and the transfer is checked like any other', async () => {
  await ok(api('PUT', '/api/admin/deposits/config', { token: owner, body: { amount: 50000, refundHours: 24 } }));
  assert.equal((await api('PUT', '/api/admin/deposits/config', { token: fin, body: { amount: 1 } })).status, 403, 'owner only');
  await ok(api('PUT', `/api/admin/deposits/store/${burger.id}`, { token: owner, body: { required: true } }));
  const st = () => G.storeAvailability(q.get('SELECT * FROM stores WHERE id = ?', burger.id));
  assert.equal(st().open, false, 'no orders without the deposit');
  let v = await ok(api('GET', '/api/merchant/deposit', { token: merchant }));
  assert.equal(v.deposit.short, 50000); assert.equal(v.payTo.accountNo, '1234567890');
  const r1 = ref();
  await ok(api('POST', '/api/merchant/deposit', { token: merchant, body: { amount: 50000, reference: r1, receiptDataUrl: receipt() } }));
  assert.equal((await api('POST', '/api/merchant/deposit', { token: merchant, body: { amount: 50000, reference: r1, receiptDataUrl: receipt() } })).status, 409, 'one transfer, once');
  assert.equal(st().open, false, 'still closed until ZOL FOOD sees the money');
  const pend = (await ok(api('GET', '/api/admin/deposits', { token: fin }))).pending.find((x) => x.reference === r1);
  await ok(api('POST', `/api/admin/deposits/${pend.id}/decide`, { token: fin, body: { ok: true } }));
  v = await ok(api('GET', '/api/merchant/deposit', { token: merchant }));
  assert.equal(v.deposit.balance, 50000); assert.equal(v.deposit.short, 0);
  assert.equal(st().open, true);
  balanced();
});

test('deposit: an overdue statement is settled from the deposit before the store would be paused', async () => {
  const end = new Date(Date.now() + 60e3).toISOString();
  q.run("UPDATE statements SET status = 'settled' WHERE party_type = 'store' AND party_id = ? AND status IN ('awaiting_confirmation','approved','partially_settled')", burger.id);
  D.runDailyClose({ start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار التأمين' });
  const s = q.get("SELECT * FROM statements WHERE party_type = 'store' AND party_id = ? AND cycle = 'daily' AND closing_balance > 0 AND status != 'settled' ORDER BY id DESC LIMIT 1", burger.id);
  assert.ok(s, 'the store owes a day (the ZOL FOOD refund above)');
  q.run("UPDATE statements SET created_at = datetime('now','-25 hours') WHERE id = ?", s.id);
  const m0 = mark();
  D.storeDuesJob();
  const after = q.get('SELECT status FROM statements WHERE id = ?', s.id).status;
  assert.equal(after, 'settled', 'paid from the deposit');
  assert.equal(q.get('SELECT finance_hold FROM stores WHERE id = ?', burger.id).finance_hold, 0, 'not paused');
  assert.ok(titles(burger.owner_id, m0).includes('🔐 سدّدنا كشفكم من التأمين'));
  const v = await ok(api('GET', '/api/merchant/deposit', { token: merchant }));
  assert.equal(v.deposit.balance, 50000 - s.closing_balance);
  assert.equal(G.storeAvailability(q.get('SELECT * FROM stores WHERE id = ?', burger.id)).open, false, 'closed until topped up');
  balanced();
  assert.deepEqual(F.integrity().checks.filter((c) => !c.ok && c.key !== 'stale_unbilled').map((c) => c.key), []);
});

test('deposit: only the owner returns it, after the transfer', async () => {
  const bal = (await ok(api('GET', '/api/merchant/deposit', { token: merchant }))).deposit.balance;
  assert.equal((await api('POST', `/api/admin/deposits/store/${burger.id}/release`, { token: fin, body: { amount: bal, reference: ref() } })).status, 403);
  assert.equal((await api('POST', `/api/admin/deposits/store/${burger.id}/release`, { token: owner, body: { amount: bal + 1, reference: ref() } })).status, 400);
  await ok(api('POST', `/api/admin/deposits/store/${burger.id}/release`, { token: owner, body: { amount: bal, reference: ref() } }));
  assert.equal((await ok(api('GET', '/api/merchant/deposit', { token: merchant }))).deposit.balance, 0);
  await ok(api('PUT', `/api/admin/deposits/store/${burger.id}`, { token: owner, body: { required: false } }));
  balanced();
});

// a real .xlsx (zip with deflate) holding a shared-strings sheet
function xlsx(rows) {
  const strings = [], idx = (s) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((c) => (typeof c === 'number' ? `<c><v>${c}</v></c>` : `<c t="s"><v>${idx(c)}</v></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const sst = `<?xml version="1.0"?><sst>${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`;
  const files = [['xl/sharedStrings.xml', sst], ['xl/worksheets/sheet1.xml', sheet]];
  const local = [], central = []; let off = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text), data = zlib.deflateRawSync(raw), nb = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nb.length, 26);
    local.push(h, nb, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nb); off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.concat([...local, cd, e]).toString('base64')}`;
}

test('bank statement: matched by number AND amount; wrong amounts and missing transfers are flagged; confirm in one step', async () => {
  // three deposits waiting: one in the statement with its amount, one with another amount, one not in it
  await ok(api('PUT', `/api/admin/deposits/store/${burger.id}`, { token: owner, body: { required: true } }));
  const [a, b, c] = [ref(), ref(), ref()];
  for (const r of [a, b, c]) await ok(api('POST', '/api/merchant/deposit', { token: merchant, body: { amount: 20000, reference: r, receiptDataUrl: receipt() } }));
  const text = `التاريخ | رقم العملية | المبلغ\n2026-12-12 | ${a} | 20,000.00\n2026-12-12 | ${b} | 2,000.00\n2026-12-12 | XYZ999 | 20,000`;
  const res = await ok(api('POST', '/api/admin/reconcile', { token: fin, body: { text } }));
  const kinds = (arr) => arr.filter((x) => x.kind === 'deposit').map((x) => x.ref);
  assert.deepEqual(kinds(res.matched), [a]);
  assert.deepEqual(kinds(res.wrongAmount), [b]);
  assert.ok(kinds(res.missing).includes(c));
  // a ref of a missing/wrong-amount item cannot be pushed through confirm
  const all = (await ok(api('GET', '/api/admin/deposits', { token: fin }))).pending.filter((x) => [a, b].includes(x.reference));
  const out = await ok(api('POST', `/api/admin/reconcile/${res.run}/confirm`, { token: fin, body: { text, items: all.map((x) => ({ kind: 'deposit', id: x.id })) } }));
  assert.equal(out.confirmed, 1); assert.equal(out.skipped.length, 1);
  assert.equal(q.get('SELECT status FROM store_deposits WHERE reference = ?', a).status, 'verified');
  assert.equal(q.get('SELECT status FROM store_deposits WHERE reference = ?', b).status, 'pending');
  // the same, from an Excel statement (numbers as numbers, refs as text)
  const file = xlsx([['Date', 'Reference', 'Amount'], ['2026-12-12', c, 20000]]);
  const res2 = await ok(api('POST', '/api/admin/reconcile', { token: fin, body: { fileDataUrl: file } }));
  assert.deepEqual(kinds(res2.matched), [c]);
  assert.equal((await api('POST', '/api/admin/reconcile', { token: merchant, body: { text } })).status, 403, 'finance only');
  balanced();
});

test('a short number does not match inside a longer one', async () => {
  const short = 'PR1234';
  q.run("INSERT INTO store_deposits(store_id, kind, amount, reference, created_by) VALUES (?, 'payment', 777, ?, ?)", burger.id, short, burger.owner_id);
  const res = await ok(api('POST', '/api/admin/reconcile', { token: fin, body: { text: `2026-12-12 PR12345 777` } }));
  assert.ok(!res.matched.some((x) => x.ref === short));
});
