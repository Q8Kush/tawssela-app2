// Daily close: statements at the close hour, store pays + Tawseela matches, overdue reminder → pause → lift, courier payouts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-daily-'));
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
const S = await import('../server/lib/statements.js');
const F = await import('../server/lib/finance.js');
const { storeAvailability } = await import('../server/lib/geo.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const clean = () => F.integrity().checks.filter((c) => !c.ok && c.key !== 'stale_unbilled').map((c) => c.key);
let day, storeSt, merchantToken;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOCS = { receiptDataUrl: PNG, invoiceDataUrl: PNG };

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  q.run(`INSERT INTO settings(key, value) VALUES ('store_reg_bank', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify({ name: 'فوري — بنك فيصل', accountNo: '1234567890', accountName: 'توصيلة' }));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('business day boundaries follow the close hour in Khartoum time', () => {
  // 2026-12-03 00:30 Khartoum (22:30Z the day before) → the last close was 2026-12-02 01:00 Khartoum.
  const b = D.businessDay(new Date('2026-12-02T22:30:00Z'), 0, 1);
  assert.equal(b.end, '2026-12-01T23:00:00.000Z');
  assert.equal(b.start, '2026-11-30T23:00:00.000Z');
  assert.equal(b.label, '2026-12-01');
  // 01:30 Khartoum → today's 01:00 close just happened.
  assert.equal(D.businessDay(new Date('2026-12-02T23:30:00Z'), 0, 1).end, '2026-12-02T23:00:00.000Z');
  assert.equal(D.dailyConfig().cycle, 'daily', 'daily is the default cycle');
});

test('closing a day bills every store and courier once; stores are asked to transfer, couriers are ready to pay', () => {
  const end = new Date(Date.now() + 60e3).toISOString();
  day = { start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار' };
  const out = D.runDailyClose(day);
  assert.ok(out.stores >= 1 && out.couriers >= 1, JSON.stringify(out));
  assert.equal(D.runDailyClose(day), null, 'a day is closed once');
  const st = q.all("SELECT * FROM statements WHERE party_type = 'store' AND cycle = 'daily'");
  assert.equal(st.length, out.stores);
  assert.ok(st.every((x) => ['awaiting_confirmation', 'settled'].includes(x.status)));
  const cs = q.all("SELECT * FROM statements WHERE party_type = 'courier' AND cycle = 'daily'");
  assert.ok(cs.every((x) => ['approved', 'settled'].includes(x.status)), 'courier statements approved by the system');
  assert.equal(q.get("SELECT COUNT(*) AS n FROM orders WHERE status = 'DELIVERED' AND (statement_id IS NULL OR courier_statement_id IS NULL) AND julianday(delivered_at) < julianday(?)", end).n, 0, 'nothing left unbilled');
  assert.equal(out.storesDue, st.filter((x) => x.closing_balance > 0).reduce((a, x) => a + x.closing_balance, 0));
  storeSt = st.find((x) => x.closing_balance > 0);
  const b = D.payoutBoard();
  assert.equal(b.couriers.length, cs.filter((x) => x.closing_balance !== 0).length);
  assert.equal(b.totals.toPay, cs.reduce((a, x) => a + Math.max(0, x.closing_balance), 0));
  assert.deepEqual(clean(), []);
});

test('overdue store: reminder, then pause (hidden from customers), lifted once the store enters its transfer', async () => {
  q.run("UPDATE statements SET created_at = datetime('now', '-25 hours') WHERE id = ?", storeSt.id);
  D.storeDuesJob();
  const store = q.get('SELECT * FROM stores WHERE id = ?', storeSt.party_id);
  assert.ok(q.get('SELECT reminded_at FROM statements WHERE id = ?', storeSt.id).reminded_at, 'reminded');
  assert.equal(store.finance_hold, 1, 'paused after the hold limit');
  assert.equal(storeAvailability(store).open, false);
  assert.equal(storeAvailability(store).reason, 'المتجر غير متاح مؤقتاً');

  // The store pays from its app.
  const ownerUser = q.get('SELECT * FROM users WHERE id = ?', store.owner_id);
  merchantToken = (await ok(api('POST', '/api/auth/login', { body: { phone: ownerUser.phone, password: 'Demo@1234', portal: 'merchant', deviceId: 'test-phone-000000001' } }))).token;
  const list = await ok(api('GET', '/api/merchant/statements', { token: merchantToken }));
  assert.equal(list.cycle, 'daily'); assert.equal(list.financeHold, true); assert.equal(list.payTo.accountNo, '1234567890');
  assert.equal((await api('POST', `/api/merchant/statements/${storeSt.id}/pay`, { token: merchantToken, body: { reference: '12', ...DOCS } })).status, 400, 'reference required');
  const paid = await ok(api('POST', `/api/merchant/statements/${storeSt.id}/pay`, { token: merchantToken, body: { reference: 'FWR-778899', ...DOCS } }));
  assert.equal(paid.statement.status, 'approved');
  assert.equal(paid.payment.status, 'pending_verification');
  assert.equal((await api('POST', `/api/merchant/statements/${storeSt.id}/pay`, { token: merchantToken, body: { reference: 'FWR-778899', ...DOCS } })).status, 400, 'cannot pay more than owed / twice');
  D.storeDuesJob();
  assert.equal(q.get('SELECT finance_hold FROM stores WHERE id = ?', store.id).finance_hold, 0, 'lifted as soon as the transfer is entered');

  // Tawseela matches it on the board.
  const board = await ok(api('GET', '/api/admin/payouts', { token: owner }));
  const p = board.pendingStore.find((x) => x.statement_id === storeSt.id);
  assert.ok(p && p.reference === 'FWR-778899');
  await ok(api('POST', `/api/admin/payments/${p.id}/verify`, { token: owner, body: { approve: true } }));
  assert.equal(S.getStatement(storeSt.id).status, 'settled');
  assert.deepEqual(clean(), []);
});

test('courier payout: account on file, one-step pay, wallet notified, books reconcile', async () => {
  const c = q.get("SELECT s.* FROM statements s WHERE s.party_type = 'courier' AND s.status = 'approved' AND s.closing_balance > 0 LIMIT 1");
  const cu = q.get('SELECT phone FROM users WHERE id = ?', c.party_id);
  const tok = (await ok(api('POST', '/api/auth/login', { body: { phone: cu.phone, password: 'Demo@1234', portal: 'courier', deviceId: 'test-phone-000000001' } }))).token;
  assert.equal((await api('PUT', '/api/courier/payout', { token: tok, body: { method: 'fawry', account: 'abc', name: 'محمد أحمد' } })).status, 400);
  const acc = await ok(api('PUT', '/api/courier/payout', { token: tok, body: { method: 'bankak', account: '0123 4567 89', name: 'محمد أحمد علي' } }));
  assert.equal(acc.account, '0123456789');
  const board = await ok(api('GET', '/api/admin/payouts', { token: owner }));
  const row = board.couriers.find((x) => x.id === c.id);
  assert.equal(row.payoutAccount, '0123456789'); assert.equal(row.payoutMethod, 'bankak');
  const r = await ok(api('POST', `/api/admin/payouts/courier/${c.id}`, { token: owner, body: { reference: 'BNK-5566' } }));
  assert.equal(r.statement.status, 'settled');
  assert.equal((await api('POST', `/api/admin/payouts/courier/${c.id}`, { token: owner, body: { reference: 'BNK-5567' } })).status, 409, 'paid once');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%تم تحويل أرباحك%' AND body LIKE '%BNK-5566%'", c.party_id), 'the courier is told, with the transfer number');
  assert.deepEqual(clean(), []);
});

test('a store can dispute a daily statement it has not paid; weekly job is idle on the daily cycle; config is owner-only', async () => {
  const st = q.get("SELECT * FROM statements WHERE party_type = 'store' AND cycle = 'daily' AND status = 'awaiting_confirmation' AND closing_balance > 0 LIMIT 1");
  if (st) {
    const u = q.get('SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', st.party_id);
    const t = (await ok(api('POST', '/api/auth/login', { body: { phone: u.phone, password: 'Demo@1234', portal: 'merchant', deviceId: 'test-phone-000000001' } }))).token;
    const d = await ok(api('POST', `/api/merchant/statements/${st.id}/dispute`, { token: t, body: { reason: 'طلب ملغي ظهر في الكشف' } }));
    assert.equal(d.statement.status, 'disputed');
    assert.equal(D.overdueStores().some((x) => x.id === st.id), false, 'disputed dues are not chased');
  }
  assert.deepEqual(S.weeklyStatementJob(), []);
  const cfg = await ok(api('PUT', '/api/admin/payouts/config', { token: owner, body: { settlement_cycle: 'daily', daily_close_hour: 2, store_pay_deadline_hours: 1, store_hold_after_hours: 6 } }));
  assert.equal(cfg.config.closeHour, 2); assert.equal(cfg.config.holdAfterHours, 6);
});
