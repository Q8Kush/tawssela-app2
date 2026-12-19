// Operating model acceptance tests (customer pays the store directly, courier offers, shifts, weekly statements,
// 40/60 delivery split, separated ledgers, verified payments). Numbers in test names refer to the scenarios in the spec.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let refSeq = 700000; // one transfer number per order
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-om-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');

const { openDb, q, setSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { runDispatch } = await import('../server/lib/dispatch.js');
const { weekBounds } = await import('../server/lib/statements.js');

let server, base;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const login = async (phone, portal, password = 'Demo@1234') => (await ok(api('POST', '/api/auth/login', { body: { phone, password, portal, deviceId: 'test-phone-000000001' } }))).token;
const uid = (phone) => q.get('SELECT id FROM users WHERE phone = ?', phone).id;
const freshGps = (id) => q.run("UPDATE courier_profiles SET location_at = datetime('now') WHERE user_id = ?", id);

let admin, customer, merchant, c1, c2, c3, burger, pharmacy, market, addressId, khartoum;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  // couriers in these flows hand over without moving their GPS to the address
  setSetting('deliver_max_km', 10000);
  setSetting('handover_code_required', false); // the handover QR has its own test file
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'"); // owner-approved demo staff
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
  customer = await login('0912000001', 'customer');
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  pharmacy = q.get("SELECT * FROM stores WHERE name = 'صيدلية النيل الأزرق'");
  market = q.get("SELECT * FROM stores WHERE name = 'سوبرماركت الواحة'");
  khartoum = burger.city_id;
  merchant = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  c1 = await login('0933000001', 'courier'); // Khartoum, shift open
  c2 = await login('0933000002', 'courier'); // Khartoum, shift open
  c3 = await login('0933000004', 'courier'); // Port Sudan, shift open (other city)
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const burgerItem = () => {
  const p = q.get("SELECT * FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  return { productId: p.id, qty: 2, optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id WHERE g.product_id = ? AND o.name = 'ساندوتش فقط'", p.id).id] };
};
const place = async (body = {}) => (await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: `TRX${++refSeq}`, receiptDataUrl: PNG, ...body } }))).order;
const offersOf = async (t) => (await ok(api('GET', '/api/courier/offers', { token: t }))).offers;

test('payment: customer pays the store directly; legacy cod/bankak are refused for new orders', async () => {
  for (const m of ['cod', 'bankak']) assert.equal((await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: m } })).status, 400);
  const o = await place();
  assert.equal(o.payment_method, 'direct_store');
  assert.equal(o.payment_status, 'pending');
  await ok(api('POST', `/api/merchant/orders/${o.id}/payment-received`, { token: merchant }));
  assert.equal((await api('POST', `/api/merchant/orders/${o.id}/payment-received`, { token: merchant })).status, 409, 'no double confirmation');
  await ok(api('POST', `/api/customer/orders/${o.id}/cancel`, { token: customer, body: { reason: 'تجربة' } }));
});

test('bank transfer checkout: store account required, transfer number and receipt arrive with the order', async () => {
  assert.equal((await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', receiptDataUrl: PNG } })).status, 400, 'transfer number required');
  assert.equal((await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: 'TRX1234' } })).status, 400, 'receipt required');
  const pub = await ok(api('GET', `/api/stores/${burger.id}`));
  assert.equal(pub.store.bank.accountNo, '1234567');
  // Changing the account needs the password, and the order keeps what the customer was shown.
  assert.equal((await api('POST', '/api/merchant/store/bank', { token: merchant, body: { bankName: 'بنكك', accountNo: '7654321', accountName: 'مطعم برجر الخرطوم', password: 'wrong' } })).status, 400);
  const o = await place({ paymentRef: 'TRX998877' });
  const row = q.get('SELECT payment_ref, payment_receipt, pay_account_no FROM orders WHERE id = ?', o.id);
  assert.equal(row.payment_ref, 'TRX998877'); assert.ok(row.payment_receipt); assert.equal(row.pay_account_no, '1234567');
  await ok(api('POST', '/api/merchant/store/bank', { token: merchant, body: { bankName: 'بنكك', accountNo: '765 4321', accountName: 'مطعم برجر الخرطوم', password: 'Demo@1234' } }));
  assert.equal(q.get('SELECT bank_account_no FROM stores WHERE id = ?', burger.id).bank_account_no, '7654321');
  assert.equal(q.get('SELECT pay_account_no FROM orders WHERE id = ?', o.id).pay_account_no, '1234567');
  // The store sees the receipt, and the customer can view their own.
  const mo = (await ok(api('GET', '/api/merchant/orders?scope=active', { token: merchant }))).orders.find((x) => x.id === o.id);
  assert.equal(mo.payment_ref, 'TRX998877'); assert.ok(mo.payment_receipt);
  await ok(api('POST', `/api/merchant/orders/${o.id}/reject`, { token: merchant, body: { reason: 'المبلغ لم يصل للحساب' } }));
  // A store without a bank account cannot take orders.
  q.run("UPDATE stores SET bank_account_no = '' WHERE id = ?", burger.id);
  const r = await api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [burgerItem()], paymentMethod: 'direct_store', paymentRef: 'TRX1234', receiptDataUrl: PNG } });
  assert.equal(r.status, 400); assert.match(r.data.error, /حسابه البنكي/);
  q.run("UPDATE stores SET bank_account_no = '1234567', bank_account_name = 'حساب تجريبي للمتجر' WHERE id = ?", burger.id);
});

test('scenarios 1-12 & 16: full lifecycle with offers, eligibility, 60/40 split, store ledger, courier records', async () => {
  for (const id of [uid('0933000001'), uid('0933000002'), uid('0933000004')]) freshGps(id);
  // 1-4: place, accept, prepare, ready
  const o = await place({ tip: 1000, promoCode: 'WELCOME' });
  // The store must confirm the transfer before it can accept.
  const noPay = await api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 15 } });
  assert.equal(noPay.status, 409); assert.match(noPay.data.error, /إيصال التحويل/);
  assert.equal((await offersOf(c1)).length + (await offersOf(c2)).length, 0, 'no offers before the store confirmed payment and accepted');
  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 15, paymentConfirmed: true } }));
  assert.equal(q.get('SELECT payment_status FROM orders WHERE id = ?', o.id).payment_status, 'confirmed');
  // 5-6: as soon as the store accepts a paid order the nearest courier is offered it (they reach the store while it prepares): exactly one eligible Khartoum courier gets the offer; the Port Sudan courier never does
  const o1 = await offersOf(c1), o2 = await offersOf(c2);
  assert.equal(o1.length + o2.length, 1, 'one courier at a time');
  assert.equal((await offersOf(c3)).length, 0, 'courier in another city gets nothing');
  const [first, firstTok, otherTok] = o1.length ? [o1[0], c1, c2] : [o2[0], c2, c1];
  assert.equal(first.share + first.tip, first.payout, 'the offer shows the delivery share and the tip apart, adding up to the payout');
  // rejection passes the offer to the next eligible courier
  await ok(api('POST', `/api/courier/offers/${first.id}/reject`, { token: firstTok }));
  const next = await offersOf(otherTok);
  assert.equal(next.length, 1);
  assert.equal((await api('POST', `/api/courier/offers/${first.id}/accept`, { token: firstTok })).status, 409, 'rejected offer cannot be accepted');
  // 7-10
  await ok(api('POST', `/api/courier/offers/${next[0].id}/accept`, { token: otherTok }));
  assert.equal((await api('POST', '/api/courier/shift/close', { token: otherTok })).status, 409, 'cannot close shift during an active delivery');
  await ok(api('POST', `/api/courier/orders/${o.id}/arrived`, { token: otherTok }));
  assert.equal((await api('POST', `/api/courier/orders/${o.id}/pickup`, { token: otherTok })).status, 409, 'pickup only once the store marks it ready');
  await ok(api('POST', `/api/merchant/orders/${o.id}/ready`, { token: merchant }));
  await ok(api('POST', `/api/courier/orders/${o.id}/pickup`, { token: otherTok }));
  await ok(api('POST', `/api/courier/orders/${o.id}/depart`, { token: otherTok }));
  const track = await ok(api('GET', `/api/customer/orders/${o.id}`, { token: customer }));
  assert.equal(track.order.status, 'ON_THE_WAY'); // 9: customer sees updates
  assert.ok(track.order.events.length >= 6, 'every status change is timestamped');
  await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: otherTok }));
  const d = q.get('SELECT * FROM orders WHERE id = ?', o.id);
  // 16: the courier's 60% (trip up to 5 km) applies to the delivery charge only
  assert.equal(d.courier_share, Math.round(d.courier_fee * 0.6));
  assert.equal(d.courier_share + d.platform_delivery_share, d.courier_fee);
  const j = q.get("SELECT id FROM ledger_journals WHERE ref_type = 'order' AND ref_id = ?", o.id).id;
  const line = (acc) => q.get('SELECT COALESCE(SUM(amount),0) AS a FROM ledger_lines WHERE journal_id = ? AND account = ?', j, acc).a;
  assert.equal(line('COURIER_PAYABLE'), -(d.courier_share + d.tip));
  assert.equal(line('PLATFORM_DELIVERY_SHARE'), -d.platform_delivery_share);
  // 11: store owes Tawseela what it collected on Tawseela's behalf (delivery + service + tip + commission − discount); sales stay the store's
  assert.equal(line('STORE_RECEIVABLE'), d.courier_fee + d.service_fee + d.tip + d.commission_amount - d.discount);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ledger_lines WHERE journal_id = ? AND account LIKE '%CASH%'", j).n, 0, 'no money held by Tawseela or courier');
  assert.equal(q.get("SELECT segment FROM ledger_journals WHERE id = ?", j).segment, 'restaurant');
  // 12: courier records
  const w = await ok(api('GET', '/api/courier/wallet', { token: otherTok }));
  assert.ok(w.trips.some((t) => t.id === o.id && t.earning === d.courier_share + d.tip));
  assert.equal(q.get('SELECT COUNT(*) AS n FROM (SELECT journal_id, SUM(amount) s FROM ledger_lines GROUP BY journal_id HAVING s != 0)').n, 0, 'all journals balance');
});

test('eligibility: stale GPS, closed shift, suspension and pending offers exclude couriers', async () => {
  const id1 = uid('0933000001'), id2 = uid('0933000002');
  freshGps(id1); q.run("UPDATE courier_profiles SET location_at = datetime('now', '-1 hour') WHERE user_id = ?", id2);
  const o = await place();
  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 10, paymentConfirmed: true } }));
  await ok(api('POST', `/api/merchant/orders/${o.id}/ready`, { token: merchant }));
  assert.equal((await offersOf(c2)).length, 0, 'stale GPS → no offer');
  const off = await offersOf(c1);
  assert.equal(off.length, 1);
  // offer expiry moves on; with nobody else eligible the order waits
  q.run("UPDATE delivery_offers SET expires_at = datetime('now', '-1 second') WHERE id = ?", off[0].id);
  runDispatch();
  assert.equal(q.get('SELECT status FROM delivery_offers WHERE id = ?', off[0].id).status, 'expired');
  assert.equal(q.get('SELECT courier_id FROM orders WHERE id = ?', o.id).courier_id, null);
  // courier 2 refreshes GPS → gets the offer on the next dispatch run
  freshGps(id2); runDispatch();
  const o2 = await offersOf(c2);
  assert.equal(o2.length, 1);
  // suspension closes the shift and blocks acceptance
  await ok(api('POST', `/api/admin/couriers/${id2}/suspend`, { token: admin, body: { reason: 'اختبار الإيقاف' } }));
  assert.equal((await api('POST', `/api/courier/offers/${o2[0].id}/accept`, { token: c2 })).status, 403);
  assert.equal(q.get('SELECT shift_id FROM courier_profiles WHERE user_id = ?', id2).shift_id, null);
  await ok(api('POST', `/api/admin/couriers/${id2}/reactivate`, { token: admin }));
  // closed shift → no offers
  await ok(api('POST', '/api/courier/shift/close', { token: c1 }));
  runDispatch();
  assert.equal((await offersOf(c1)).length, 0);
  await ok(api('POST', '/api/courier/shift/open', { token: c1, body: { lat: 15.5, lng: 32.56 } }));
  assert.equal((await api('POST', '/api/courier/shift/open', { token: c1, body: { lat: 15.5, lng: 32.56 } })).status, 409, 'one open shift at a time');
  await ok(api('POST', `/api/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'تنظيف الاختبار' } }));
  assert.equal(q.get("SELECT COUNT(*) AS n FROM delivery_offers WHERE order_id = ? AND status = 'offered'", o.id).n, 0, 'cancel withdraws offers');
  const shifts = await ok(api('GET', '/api/courier/shifts', { token: c1 }));
  assert.ok(shifts.shifts.some((s) => s.ended_at), 'shift history kept');
});

test('18-19: cancellations are recorded by stage, not counted as sales, and flagged for review; failed delivery too', async () => {
  const o = await place();
  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 10, paymentConfirmed: true } }));
  await ok(api('POST', `/api/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'العميل طلب الإلغاء عبر الدعم' } }));
  const c = q.get('SELECT * FROM orders WHERE id = ?', o.id);
  assert.deepEqual([c.status, c.cancel_stage, c.needs_review], ['CANCELLED', 'after_acceptance', 1]);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ledger_journals WHERE ref_type = 'order' AND ref_id = ?", o.id).n, 0, 'no financial posting');
  // failed delivery
  freshGps(uid('0933000001')); freshGps(uid('0933000002'));
  const f = await place();
  await ok(api('POST', `/api/merchant/orders/${f.id}/accept`, { token: merchant, body: { prepMinutes: 10, paymentConfirmed: true } }));
  await ok(api('POST', `/api/merchant/orders/${f.id}/ready`, { token: merchant }));
  const tok = (await offersOf(c1)).length ? c1 : c2;
  const off = (await offersOf(tok))[0];
  await ok(api('POST', `/api/courier/offers/${off.id}/accept`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${f.id}/arrived`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${f.id}/pickup`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${f.id}/fail`, { token: tok, body: { reason: 'العميل لا يرد على الهاتف' } }));
  assert.equal(q.get('SELECT status FROM orders WHERE id = ?', f.id).status, 'DELIVERY_FAILED');
  const review = await ok(api('GET', '/api/admin/orders-review', { token: admin }));
  assert.ok(review.orders.some((x) => x.id === o.id) && review.orders.some((x) => x.id === f.id));
  // traceable adjustment linked to the original order
  const ord = q.get('SELECT code FROM orders WHERE id = ?', f.id).code;
  await ok(api('POST', '/api/admin/adjustments', { token: admin, body: { partyType: 'store', partyId: burger.id, orderCode: ord, amount: -500, reason: 'تعويض المتجر عن فشل التوصيل' } }));
  const adj = q.get('SELECT * FROM adjustments WHERE order_id = ?', f.id);
  assert.equal(adj.amount, -500);
  assert.ok(adj.journal_id);
});

test('13-15: weekly store statement — generated once, reviewed, confirmed, approved, paid only after verification', async () => {
  const fin = await login('0911000002', 'admin');
  const before = q.get("SELECT COUNT(*) AS n FROM orders WHERE store_id = ? AND status = 'DELIVERED' AND statement_id IS NULL", burger.id).n;
  assert.ok(before > 0);
  const st = (await ok(api('POST', `/api/admin/statements/generate-store/${burger.id}`, { token: fin }))).statement;
  assert.equal(st.status, 'pending_review');
  assert.equal(st.orders_count, before);
  assert.equal((await api('POST', `/api/admin/statements/generate-store/${burger.id}`, { token: fin })).status, 409, 'duplicate statement for the same period is refused');
  // cancelled orders are never counted as sales
  const ids = st.details.orderIds;
  assert.equal(q.get(`SELECT COUNT(*) AS n FROM orders WHERE id IN (${ids.join(',')}) AND status != 'DELIVERED'`).n, 0);
  // each order is in exactly one statement
  assert.equal(q.get('SELECT COUNT(*) AS n FROM orders WHERE statement_id = ?', st.id).n, before);
  // store cannot see it before review is finished
  assert.equal((await api('GET', `/api/merchant/statements/${st.id}`, { token: merchant })).status, 404);
  await ok(api('POST', `/api/admin/statements/${st.id}/send`, { token: fin }));
  // dispute → resend → confirm
  await ok(api('POST', `/api/merchant/statements/${st.id}/dispute`, { token: merchant, body: { reason: 'طلب واحد غير موجود عندنا' } }));
  assert.equal(q.get('SELECT status FROM statements WHERE id = ?', st.id).status, 'disputed');
  await ok(api('POST', `/api/admin/statements/${st.id}/send`, { token: fin }));
  assert.equal((await api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: 100, method: 'bank_transfer', reference: 'OPM-T-0001' } })).status, 409, 'no payment before approval');
  await ok(api('POST', `/api/merchant/statements/${st.id}/confirm`, { token: merchant }));
  const appr = (await ok(api('POST', `/api/admin/statements/${st.id}/approve`, { token: fin }))).statement;
  assert.equal(appr.status, 'approved');
  assert.equal((await api('POST', `/api/admin/statements/${st.id}/cancel`, { token: fin, body: { reason: 'محاولة' } })).status, 409, 'approved period is locked');
  const due = Math.abs(appr.closing_balance);
  const balBefore = q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = 'STORE_RECEIVABLE' AND party_id = ?", burger.id).b;
  // record → not posted until verified
  const p1 = (await ok(api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: 1000, method: 'bank_transfer', reference: 'BK-900' } }))).payment;
  assert.equal(p1.status, 'pending_verification');
  assert.equal((await api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: 1000, method: 'bank_transfer', reference: 'BK-900' } })).status, 409, 'duplicate reference refused');
  assert.equal((await api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: due, method: 'bank_transfer', reference: 'OPM-T-0002' } })).status, 400, 'cannot exceed what is open');
  assert.equal(q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = 'STORE_RECEIVABLE' AND party_id = ?", burger.id).b, balBefore, 'unverified payment not in ledger');
  assert.equal((await api('POST', `/api/admin/payments/${p1.id}/verify`, { token: fin, body: { approve: true } })).status, 403, 'four eyes: who entered money in cannot confirm it');
  const v1 = (await ok(api('POST', `/api/admin/payments/${p1.id}/verify`, { token: admin, body: { approve: true } }))).statement;
  assert.equal(v1.status, 'partially_settled');
  assert.equal((await api('POST', `/api/admin/payments/${p1.id}/verify`, { token: admin, body: { approve: true } })).status, 409, 'cannot verify twice');
  const p2 = (await ok(api('POST', `/api/admin/statements/${st.id}/payments`, { token: fin, body: { amount: due - 1000, method: 'bank_transfer', reference: 'OPM-T-0003' } }))).payment;
  const v2 = (await ok(api('POST', `/api/admin/payments/${p2.id}/verify`, { token: admin, body: { approve: true } }))).statement;
  assert.equal(v2.status, 'settled');
  assert.equal(v2.remaining, 0);
  // the store sees it
  const mine = await ok(api('GET', '/api/merchant/statements', { token: merchant }));
  assert.ok(mine.statements.some((x) => x.id === st.id && x.status === 'settled'));
});

test('17: courier earnings statement and verified payout', async () => {
  const cid = uid('0933000002');
  const st = (await ok(api('POST', `/api/admin/statements/generate-courier/${cid}`, { token: admin }))).statement;
  const expected = q.get("SELECT COALESCE(SUM(courier_share + tip),0) AS s FROM orders WHERE courier_statement_id = ?", st.id).s
    + q.get('SELECT COALESCE(SUM(-amount),0) AS s FROM adjustments WHERE statement_id = ?', st.id).s;
  assert.equal(st.closing_balance, expected);
  await ok(api('POST', `/api/admin/statements/${st.id}/approve`, { token: admin }));
  const p = (await ok(api('POST', `/api/admin/statements/${st.id}/payments`, { token: admin, body: { amount: st.closing_balance, method: 'bank_transfer', reference: 'PAY-C2' } }))).payment;
  let w = await ok(api('GET', '/api/courier/wallet', { token: c2 }));
  assert.ok(w.statements.some((x) => x.id === st.id && x.status === 'approved'), 'payment recorded but not yet completed');
  await ok(api('POST', `/api/admin/payments/${p.id}/verify`, { token: admin, body: { approve: true } }));
  w = await ok(api('GET', '/api/courier/wallet', { token: c2 }));
  assert.ok(w.statements.some((x) => x.id === st.id && x.status === 'settled'));
  assert.equal((await api('POST', `/api/admin/statements/generate-courier/${cid}`, { token: admin })).status, 400, 'nothing to pay twice');
});

test('20: pharmacy and supermarket orders stay in their own ledgers and statements', async () => {
  const pr = q.get("SELECT id FROM products WHERE store_id = ? AND name = 'بنادول 500 مجم'", pharmacy.id);
  const po = (await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: pharmacy.id, addressId, items: [{ productId: pr.id, qty: 2 }], paymentMethod: 'direct_store', paymentRef: `TRX${++refSeq}`, receiptDataUrl: PNG } }))).order;
  assert.equal(po.vertical, 'pharmacy');
  const sum = await ok(api('GET', `/api/admin/finance/summary?from=${encodeURIComponent('2000-01-01T00:00:00Z')}`, { token: admin }));
  assert.ok(sum.segments.restaurant.orders > 0 && 'pharmacy' in sum.segments && 'supermarket' in sum.segments);
  const ledger = await ok(api('GET', '/api/admin/finance/ledger?segment=supermarket', { token: admin }));
  assert.ok(ledger.lines.every((l) => l.segment === 'supermarket'));
  const weekly = await ok(api('POST', '/api/admin/statements/generate-weekly', { token: admin, body: { week: 'current' } }));
  assert.ok(weekly.count >= 1);
  const list = await ok(api('GET', '/api/admin/statements?party=store', { token: admin }));
  const m = list.statements.find((x) => x.party_id === market.id);
  assert.ok(m && m.segment === 'supermarket');
  void po;
});

test('security: parties only see their own data; finance needs permission; share % is GM-only', async () => {
  const other = await login(q.get('SELECT phone FROM users WHERE id = ?', pharmacy.owner_id).phone, 'merchant');
  const st = q.get("SELECT id FROM statements WHERE party_type = 'store' AND party_id = ? AND status != 'pending_review'", burger.id);
  assert.equal((await api('GET', `/api/merchant/statements/${st.id}`, { token: other })).status, 404);
  const sup = await login('0911000001', 'admin');
  assert.equal((await api('GET', '/api/admin/statements', { token: sup })).status, 403);
  assert.equal((await api('POST', '/api/courier/offers/1/accept', { token: customer })).status, 403);
  const settings = (await ok(api('GET', '/api/admin/settings', { token: admin }))).settings;
  assert.equal(settings.courier_delivery_share_pct, 40);
  const fin = await login('0911000002', 'admin');
  void fin;
  // a content manager could change settings but not the approved split
  q.run("INSERT OR IGNORE INTO staff_permissions VALUES (?, 'content.manage')", uid('0911000001'));
  q.run("INSERT OR IGNORE INTO staff_permissions VALUES (?, 'content.view')", uid('0911000001'));
  const sup2 = await login('0911000001', 'admin');
  assert.equal((await api('PUT', '/api/admin/settings', { token: sup2, body: { ...settings, courier_delivery_share_pct: 50 } })).status, 403);
  await ok(api('PUT', '/api/admin/settings', { token: sup2, body: { ...settings, offer_timeout_sec: 90 } }));
});

test('week boundaries run Saturday 00:00 → Saturday 00:00 Khartoum time', () => {
  const { start, end } = weekBounds(new Date('2026-11-27T10:00:00Z')); // Friday
  assert.equal(start, '2026-11-20T22:00:00.000Z'); // Sat 21 Nov 00:00 Khartoum
  assert.equal(end, '2026-11-27T22:00:00.000Z');
});

test('v1 databases migrate: payment_method CHECK removed, rows kept', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = path.join(dir, 'v1.db');
  const d = new DatabaseSync(f);
  d.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, code TEXT, payment_method TEXT NOT NULL CHECK (payment_method IN ('cod','bankak')), status TEXT)");
  d.exec("INSERT INTO orders(code, payment_method, status) VALUES ('TW1','cod','DELIVERED')");
  d.close();
  const child = await import('node:child_process');
  const out = child.execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    process.env.DATA_DIR=${JSON.stringify(dir)};
    const m = await import(${JSON.stringify(path.resolve('server/db.js'))});
    try { m.openDb(${JSON.stringify(f)}); } catch (e) { /* other tables of a partial v1 schema may be missing */ }
    const { DatabaseSync } = await import('node:sqlite');
    const x = new DatabaseSync(${JSON.stringify(f)});
    console.log(JSON.stringify([x.prepare("SELECT sql FROM sqlite_master WHERE name='orders'").get().sql.includes('CHECK'), x.prepare('SELECT COUNT(*) n FROM orders').get().n]));
  `], { input: '', encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), [false, 1]);
});

test('paid orders: longer acceptance window, refund follow-up when voided, old receipts cleaned up', async () => {
  const { expireUnacceptedOrders, storageHousekeeping } = await import('../server/lib/jobs.js');
  const o = await place();
  q.run("UPDATE orders SET created_at = datetime('now', '-12 minutes') WHERE id = ?", o.id);
  expireUnacceptedOrders();
  assert.equal(q.get('SELECT status FROM orders WHERE id = ?', o.id).status, 'PLACED', 'a paid order gets the longer window (20 min)');
  q.run("UPDATE orders SET created_at = datetime('now', '-25 minutes') WHERE id = ?", o.id);
  expireUnacceptedOrders();
  const c = q.get('SELECT status, needs_review FROM orders WHERE id = ?', o.id);
  assert.equal(c.status, 'CANCELLED'); assert.equal(c.needs_review, 1, 'refund follow-up flagged for admin');
  const note = q.get("SELECT body FROM notifications WHERE user_id = (SELECT customer_id FROM orders WHERE id = ?) ORDER BY id DESC LIMIT 1", o.id).body;
  assert.match(note, /ملزم بإرجاعه/);
  // Receipts of old finished orders are removed after the retention period; flagged ones are kept.
  const o2 = await place();
  q.run("UPDATE orders SET status = 'DELIVERED', delivered_at = datetime('now', '-200 days') WHERE id = ?", o2.id);
  const r = storageHousekeeping({ force: true });
  assert.ok(r.removed >= 1);
  assert.equal(q.get('SELECT payment_receipt FROM orders WHERE id = ?', o2.id).payment_receipt, null);
  assert.ok(q.get('SELECT payment_receipt FROM orders WHERE id = ?', o.id).payment_receipt, 'order under review keeps its receipt');
});

test('approved money model: store keeps 100% of items, delivery split 40% courier / 60% Tawseela', async () => {
  const { splitDelivery } = await import('../server/lib/ledger.js');
  const o = await place();
  const r = q.get('SELECT subtotal, delivery_fee, service_fee, commission_amount, discount, tip, total FROM orders WHERE id = ?', o.id);
  assert.equal(r.service_fee, 0, 'no service fee charged to the customer');
  assert.equal(r.commission_amount, 0, 'no commission taken from the store');
  assert.equal(r.total, r.subtotal + r.delivery_fee + r.tip - r.discount, 'customer pays items + delivery only');
  const s = splitDelivery(25000, 40); assert.deepEqual([s.courier, s.platform], [10000, 15000]);
  await ok(api('POST', `/api/merchant/orders/${o.id}/reject`, { token: merchant, body: { reason: 'اختبار' } }));
});

test('a transfer waiting for the store: reminder at 3 min, staff call at 8 min, customer sees the deadline', async () => {
  const { chaseUnconfirmedPayments } = await import('../server/lib/jobs.js');
  (await import('../server/lib/security.js')).resetLimits(); // earlier tests used up the hourly order allowance
  const o = await place();
  const owner = q.get('SELECT s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = ?', o.id).owner_id;
  q.run("UPDATE orders SET payment_receipt_at = datetime('now', '-4 minutes') WHERE id = ?", o.id);
  chaseUnconfirmedPayments();
  assert.ok(q.get('SELECT payment_reminded_at FROM orders WHERE id = ?', o.id).payment_reminded_at, 'store reminded');
  assert.match(q.get('SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', owner).title, /ينتظرك/);
  assert.equal(q.get('SELECT payment_escalated_at FROM orders WHERE id = ?', o.id).payment_escalated_at, null, 'not escalated yet');
  q.run("UPDATE orders SET payment_receipt_at = datetime('now', '-9 minutes') WHERE id = ?", o.id);
  const before = q.get('SELECT COUNT(*) AS n FROM notifications WHERE title LIKE ?', '%اتصل بالمتجر%').n;
  chaseUnconfirmedPayments(); chaseUnconfirmedPayments();
  assert.ok(q.get('SELECT payment_escalated_at FROM orders WHERE id = ?', o.id).payment_escalated_at, 'staff alerted');
  const after = q.get('SELECT COUNT(*) AS n FROM notifications WHERE title LIKE ?', '%اتصل بالمتجر%').n;
  assert.ok(after > before, 'staff notified');
  assert.equal(chaseUnconfirmedPayments(), 0, 'each step happens once');
  const tok = await login(q.get('SELECT phone FROM users WHERE id = (SELECT customer_id FROM orders WHERE id = ?)', o.id).phone, 'customer');
  const d = (await ok(api('GET', `/api/customer/orders/${o.id}`, { token: tok }))).order;
  assert.ok(d.payment_wait && d.payment_wait.minutes === 20 && Date.parse(d.payment_wait.deadline) > Date.parse(d.payment_wait.since), 'customer sees the wait and the deadline');
});
