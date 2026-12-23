// «محفظتي» — customer wallet: top-up by transfer to ZOL FOOD (checked by finance), pay orders from the balance,
// automatic return on cancel/reject, ZOL FOOD owes the store on delivery, ledger checks stay clean.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-wallet-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off';
const H = await import('./_helpers.js');
const { openDb, q, setSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { integrity } = await import('../server/lib/finance.js');
const { walletBalance, orderHold } = await import('../server/lib/wallet.js');
const { storeBalance } = await import('../server/lib/ledger.js');

let server, base, admin, customer, merchant, courier, burger, addressId;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
let refSeq = 900000;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  setSetting('deliver_max_km', 10000);
  setSetting('handover_code_required', false);
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
  customer = await login('0912000001', 'customer');
  courier = await login('0933000001', 'courier');
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  merchant = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const item = () => {
  const p = q.get("SELECT * FROM products WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  return { productId: p.id, qty: 2, optionIds: [q.get("SELECT o.id FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id WHERE g.product_id = ? AND o.name = 'ساندوتش فقط'", p.id).id] };
};
const cid = () => q.get("SELECT id FROM users WHERE phone = '0912000001'").id;
const topup = (amount, ref = `W${++refSeq}`) => api('POST', '/api/customer/wallet/topups', { token: customer, body: { amount, paymentRef: ref, receiptDataUrl: PNG } });
const payWallet = (extra = {}) => api('POST', '/api/customer/orders', { token: customer, body: { storeId: burger.id, addressId, items: [item()], paymentMethod: 'direct_store', payWith: 'wallet', ...extra } });

test('closed until the owner enters ZOL FOOD’s account and switches it on', async () => {
  const w = await ok(api('GET', '/api/customer/wallet', { token: customer }));
  assert.equal(w.config.enabled, false);
  assert.equal(w.balance, 0);
  assert.equal((await topup(50000)).status, 409);
  assert.equal((await payWallet()).status, 409);
  // a staff member without the owner role cannot open it
  assert.equal((await api('PUT', '/api/admin/wallet/config', { token: admin, body: { enabled: true } })).status, 400, 'no account yet');
  await ok(api('PUT', '/api/admin/wallet/config', { token: admin, body: { bankName: 'بنك الخرطوم', accountNo: '1234567', accountName: 'زول فود', presets: [50000, 100000, 150000, 200000], min: 50000, enabled: true } }));
  const w2 = await ok(api('GET', '/api/customer/wallet', { token: customer }));
  assert.equal(w2.config.enabled, true);
  assert.deepEqual(w2.config.presets, [50000, 100000, 150000, 200000]);
  assert.equal(w2.config.bank.accountNo, '1234567');
});

test('a top-up is credited only after finance confirms the transfer; rejected ones never are', async () => {
  assert.equal((await topup(20000)).status, 400, 'below the minimum');
  const t = (await ok(topup(100000, 'WREF-1'))).topup;
  assert.equal(t.status, 'pending');
  assert.equal(walletBalance(cid()), 0, 'nothing before the check');
  assert.equal((await topup(50000, 'WREF-1')).status, 409, 'the same transfer number cannot be used twice');
  const bad = (await ok(topup(70000))).topup;
  await ok(api('POST', `/api/admin/wallet/topups/${bad.id}/decide`, { token: admin, body: { action: 'reject', reason: 'التحويل ما وصل' } }));
  await ok(api('POST', `/api/admin/wallet/topups/${t.id}/decide`, { token: admin, body: { action: 'approve' } }));
  assert.equal((await api('POST', `/api/admin/wallet/topups/${t.id}/decide`, { token: admin, body: { action: 'approve' } })).status, 409, 'approved once');
  const w = await ok(api('GET', '/api/customer/wallet', { token: customer }));
  assert.equal(w.balance, 100000);
  assert.equal(w.moves[0].kind, 'wallet_topup');
  assert.equal(w.rejected.length, 1);
  // the customer cannot approve his own top-up
  assert.equal((await api('POST', `/api/admin/wallet/topups/${t.id}/decide`, { token: customer, body: { action: 'approve' } })).status, 403);
});

test('pay from the wallet: no transfer to check, the store is owed the order, ledger stays clean', async () => {
  const before = walletBalance(cid());
  const sb = storeBalance(burger.id);
  const o = (await ok(payWallet({ tip: 1000 }))).order;
  assert.equal(o.paid_by, 'wallet');
  assert.equal(o.payment_status, 'confirmed');
  assert.equal(walletBalance(cid()), before - o.total, 'reserved at once');
  assert.equal(orderHold(o.id), o.total);
  // the store accepts without any payment check
  await ok(api('POST', `/api/merchant/orders/${o.id}/accept`, { token: merchant, body: { prepMinutes: 10 } }));
  q.run("UPDATE courier_profiles SET location_at = datetime('now') WHERE user_id IN (SELECT id FROM users WHERE phone IN ('0933000001','0933000002'))");
  const c2 = await login('0933000002', 'courier');
  let offer = (await ok(api('GET', '/api/courier/offers', { token: courier }))).offers[0];
  let tok = courier;
  if (!offer) { offer = (await ok(api('GET', '/api/courier/offers', { token: c2 }))).offers[0]; tok = c2; }
  await ok(api('POST', `/api/courier/offers/${offer.id}/accept`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${o.id}/arrived`, { token: tok }));
  await ok(api('POST', `/api/merchant/orders/${o.id}/ready`, { token: merchant }));
  await ok(api('POST', `/api/courier/orders/${o.id}/pickup`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${o.id}/depart`, { token: tok }));
  await ok(api('POST', `/api/courier/orders/${o.id}/deliver`, { token: tok }));
  const d = q.get('SELECT * FROM orders WHERE id = ?', o.id);
  assert.equal(orderHold(o.id), 0, 'the hold went to the store');
  // the store did not receive the money: ZOL FOOD owes it the items (it still pays nothing for delivery)
  assert.equal(storeBalance(burger.id) - sb, (d.courier_fee + d.service_fee + d.tip + d.commission_amount + (d.ad_fee || 0) - d.discount) - d.total);
  assert.ok(storeBalance(burger.id) - sb < 0, 'ZOL FOOD owes the store');
  const ig = integrity();
  assert.equal(ig.clean, true, JSON.stringify(ig.checks.filter((c) => !c.ok)));
});

test('cancel or reject: the amount comes straight back to the wallet', async () => {
  const start = walletBalance(cid());
  const a = (await ok(payWallet())).order;
  assert.equal(walletBalance(cid()), start - a.total);
  await ok(api('POST', `/api/customer/orders/${a.id}/cancel`, { token: customer, body: { reason: 'غيرت رأيي' } }));
  assert.equal(walletBalance(cid()), start);
  const b = (await ok(payWallet())).order;
  await ok(api('POST', `/api/merchant/orders/${b.id}/reject`, { token: merchant, body: { reason: 'الصنف خلص' } }));
  assert.equal(walletBalance(cid()), start);
  assert.equal(orderHold(b.id), 0);
  assert.equal((await api('POST', `/api/admin/orders/${b.id}/wallet-release`, { token: admin, body: { reason: 'تكرار' } })).status, 409, 'never returned twice');
  assert.equal(integrity().clean, true);
});

test('not enough balance: refused, nothing reserved; the balance cannot be withdrawn or spent twice', async () => {
  const have = walletBalance(cid());
  q.run("UPDATE products SET price = 400000 WHERE store_id = ? AND name = 'كلاسيك برجر'", burger.id);
  const r = await payWallet();
  assert.equal(r.status, 409);
  assert.match(r.data.error, /ما بيكفي/);
  assert.equal(walletBalance(cid()), have);
  assert.equal((await api('POST', '/api/customer/wallet/withdraw', { token: customer, body: { amount: 1000 } })).status, 404, 'no withdrawal route');
  const del = await ok(api('GET', '/api/me/deletion', { token: customer }));
  assert.ok(del.blockers.some((x) => /محفظتك/.test(x)), 'an account with a balance cannot be deleted silently');
});

test('profile photo: set, opened only by its owner, removed', async () => {
  const r = await ok(api('PUT', '/api/me/avatar', { token: customer, body: { dataUrl: PNG } }));
  assert.ok(r.user.avatar);
  const me = await ok(api('GET', '/api/me', { token: customer }));
  assert.equal(me.user.avatar, r.user.avatar);
  assert.equal((await fetch(`${base}/api/files/${r.user.avatar}`, { headers: { authorization: `Bearer ${customer}` } })).status, 200);
  assert.equal((await fetch(`${base}/api/files/${r.user.avatar}`, { headers: { authorization: `Bearer ${merchant}` } })).status, 403, 'a store cannot open a customer photo');
  assert.equal((await api('PUT', '/api/me/avatar', { token: customer, body: { dataUrl: 'data:text/html;base64,PGI+' } })).status, 400);
  assert.equal((await ok(api('PUT', '/api/me/avatar', { token: customer, body: {} }))).user.avatar, null);
});
