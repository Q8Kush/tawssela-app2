// Finance centre: ledger-derived reports, reconciliation suite, revenue booking of fees/campaigns, idempotency, directions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-fin-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const L = await import('../server/lib/ledger.js');
const F = await import('../server/lib/finance.js');
const S = await import('../server/lib/statements.js');
const { decideFee } = await import('../server/lib/regfee.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const ALL = { role: 'super_admin', cityIds: [] };
const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const wide = () => F.period({ from: day(-300), to: day(30) });
const failing = () => F.integrity().checks.filter((c) => !c.ok).map((c) => `${c.key}:${c.count}`);

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('seeded books reconcile: every check passes and the income statement equals the ledger', () => {
  assert.deepEqual(failing().filter((k) => !k.startsWith('stale_unbilled')), []);
  const o = F.overview(ALL, wide());
  assert.ok(o.volumes.orders > 0, 'demo orders delivered');
  // Net revenue = − (sum of every revenue/expense line), cross-checked independently.
  const direct = -q.get("SELECT COALESCE(SUM(amount),0) AS s FROM ledger_lines WHERE account IN ('PLATFORM_DELIVERY_SHARE','COMMISSION_REVENUE','SERVICE_FEE_REVENUE','AD_REVENUE','REG_FEE_REVENUE','PLATFORM_REVENUE','PROMO_EXPENSE','ADJUSTMENTS')").s;
  assert.equal(o.net, direct);
  assert.equal(o.net, Object.values(o.netBySeg).reduce((a, b) => a + b, 0), 'segments add up to the total');
  // 40/60: the courier share plus Tawseela's share equals the delivery fees.
  assert.equal(o.volumes.courierShare + o.volumes.platformShare, o.volumes.deliveryFees);
  // The order register agrees with the overview.
  const reg = F.orderRegister(ALL, wide());
  assert.equal(reg.rows.length, o.volumes.orders);
  assert.equal(reg.rows.reduce((a, r) => a + r.courier_share, 0), o.volumes.courierShare);
  for (const r of reg.rows) assert.equal(r.storeOwes, r.courierEarn + r.tawseela, `store owes = courier earnings + Tawseela for ${r.code}`);
  // Trial balance: total debits = total credits.
  const tb = F.ledgerLines(ALL, wide(), {}).trial;
  assert.equal(tb.reduce((a, t) => a + t.debit, 0), tb.reduce((a, t) => a + t.credit, 0));
});

test('registration fees and paid campaigns are booked as revenue exactly once', () => {
  const st = q.get("SELECT * FROM stores WHERE approval_status = 'approved' ORDER BY id LIMIT 1");
  q.run("UPDATE stores SET reg_fee_status = 'submitted', reg_fee_amount = 25000, reg_fee_ref = 'TRX-REG-1', reg_fee_submitted_at = datetime('now') WHERE id = ?", st.id);
  const before = F.overview(ALL, wide()).net;
  decideFee(st.id, 'confirm', 1);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ledger_journals WHERE type = 'reg_fee' AND ref_id = ?", st.id).n, 1);
  assert.equal(F.overview(ALL, wide()).net, before + 25000);
  // Idempotent: posting again (or the boot backfill) never books it twice.
  L.postRegFeePaid(q.get('SELECT * FROM stores WHERE id = ?', st.id));
  assert.equal(L.backfillRevenueJournals(), 0);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ledger_journals WHERE type = 'reg_fee' AND ref_id = ?", st.id).n, 1);
  // The database itself refuses a second booking of the same reference.
  assert.throws(() => q.run("INSERT INTO ledger_journals(type, ref_type, ref_id) VALUES ('reg_fee','store',?)", st.id), /UNIQUE/);

  // A campaign confirmed before ledger v3 is picked up by the boot backfill.
  const city = st.city_id;
  const ins = q.run(`INSERT INTO ad_campaigns(store_id, city_id, kind, package, weeks, starts_at, ends_at, price, status, pay_ref, decided_at) VALUES (?,?, 'package','gold',1, date('now'), date('now','+6 days'), 40000, 'active', 'TRX-AD-1', datetime('now'))`, st.id, city);
  assert.equal(F.integrity().checks.find((c) => c.key === 'ads_booked').ok, false, 'detected before backfill');
  assert.equal(L.backfillRevenueJournals(), 1);
  assert.equal(F.integrity().checks.find((c) => c.key === 'ads_booked').ok, true);
  const other = F.otherRevenue(ALL, wide());
  assert.ok(other.rows.some((r) => r.type === 'ad_campaign' && r.ref_id === Number(ins.lastInsertRowid) && r.amount === 40000));
  assert.ok(other.rows.some((r) => r.type === 'reg_fee' && r.amount === 25000));
  assert.deepEqual(failing().filter((k) => !k.startsWith('stale_unbilled')), []);
});

test('weekly statements, payments and the store/courier sub-ledgers stay reconciled end to end', () => {
  const end = new Date(Date.now() + 60e3).toISOString();
  const made = S.generateWeeklyStoreStatements({ periodStart: S.weekBounds(new Date(), 0).start, periodEnd: end });
  assert.ok(made.length >= 1);
  const by = q.get("SELECT * FROM users WHERE role = 'super_admin'");
  const st = made.find((x) => x.closing_balance > 0);
  S.approveStatement(st.id, by, { overrideReason: 'اختبار' });
  const pay = S.recordPayment(st.id, by, { amount: Math.floor(st.closing_balance / 2), method: 'bank_transfer', reference: 'TRX-ST-1' });
  S.verifyPayment(pay.id, by, true);
  assert.equal(S.getStatement(st.id).status, 'partially_settled');
  const rows = F.storeBalances(ALL, wide()).rows;
  const row = rows.find((r) => r.id === st.party_id);
  assert.equal(row.balance, L.storeBalance(st.party_id));
  assert.equal(row.statementsRemaining + row.unbilled, row.balance);
  // Courier statement + payout.
  const cid = q.get("SELECT courier_id FROM orders WHERE status = 'DELIVERED' AND courier_id IS NOT NULL LIMIT 1").courier_id;
  const cs = S.generateCourierStatement(cid, {});
  assert.equal(cs.direction, 'from_platform');
  S.approveStatement(cs.id, by);
  S.verifyPayment(S.recordPayment(cs.id, by, { amount: cs.closing_balance, method: 'bank_transfer', reference: 'TRX-CR-1' }).id, by, true);
  assert.equal(S.getStatement(cs.id).status, 'settled');
  assert.deepEqual(failing().filter((k) => !k.startsWith('stale_unbilled')), []);
  const co = F.courierBalances(ALL, wide()).rows.find((r) => r.id === cid);
  assert.equal(co.statementsRemaining, 0);
  assert.equal(co.owed, co.unbilled);
});

test('a courier who owes Tawseela (after a deduction) pays in the right direction', () => {
  const cid = q.get("SELECT user_id FROM courier_profiles WHERE approval_status = 'approved' ORDER BY user_id DESC LIMIT 1").user_id;
  L.postAdjustment({ partyType: 'courier', partyId: cid, amount: 999_000, reason: 'خصم تلف — اختبار', by: 1 });
  const cs = S.generateCourierStatement(cid, {});
  assert.ok(cs.closing_balance < 0);
  assert.equal(cs.direction, 'to_platform', 'the courier pays Tawseela');
  const by = q.get("SELECT * FROM users WHERE role = 'super_admin'");
  S.approveStatement(cs.id, by);
  S.verifyPayment(S.recordPayment(cs.id, by, { amount: -cs.closing_balance, method: 'bank_transfer', reference: 'FIN-T-0001' }).id, by, true);
  assert.equal(S.getStatement(cs.id).status, 'settled');
  assert.equal(L.courierEarnings(cid) || 0, F.courierBalances(ALL, wide()).rows.find((r) => r.id === cid).unbilled || 0);
  assert.deepEqual(failing().filter((k) => !k.startsWith('stale_unbilled')), []);
});

test('the reconciliation suite catches tampering', () => {
  const s = q.get("SELECT * FROM statements WHERE status = 'partially_settled' LIMIT 1");
  q.run('UPDATE statements SET verified_paid = verified_paid + 1 WHERE id = ?', s.id);
  const bad = failing();
  assert.ok(bad.some((k) => k.startsWith('statement_paid')));
  assert.ok(bad.some((k) => k.startsWith('store_recon')));
  q.run('UPDATE statements SET verified_paid = verified_paid - 1 WHERE id = ?', s.id);
  const o = q.get("SELECT id FROM orders WHERE status = 'DELIVERED' AND payment_method = 'direct_store' LIMIT 1");
  q.run('UPDATE orders SET courier_share = courier_share + 5 WHERE id = ?', o.id);
  assert.ok(failing().some((k) => k.startsWith('split')));
  q.run('UPDATE orders SET courier_share = courier_share - 5 WHERE id = ?', o.id);
  assert.throws(() => L.postJournal({ type: 'x', refType: 'order', refId: 1, lines: [{ account: 'A', amount: 10 }, { account: 'B', amount: -9 }] }), /Unbalanced/);
  assert.throws(() => L.postJournal({ type: 'x', refType: 'order', refId: 1, lines: [{ account: 'A', amount: 1.5 }, { account: 'B', amount: -1.5 }] }), /Non-integer/);
});

test('periods (Khartoum time) and the admin API', async () => {
  const now = new Date('2026-12-03T21:30:00Z'); // 23:30 Khartoum, Thursday
  const t = F.period({ preset: 'today' }, now);
  assert.equal(t.fromDate, '2026-12-03');
  assert.equal(t.from, '2026-12-02T22:00:00.000Z');
  const m = F.period({ preset: 'last_month' }, now);
  assert.equal(m.fromDate, '2026-11-01'); assert.equal(m.toDate, '2026-11-30');
  const c = F.period({ from: '2026-11-10', to: '2026-11-12' }, now);
  assert.equal(c.preset, 'custom'); assert.equal(c.toDate, '2026-11-12');
  for (const ep of ['overview', 'orders', 'stores', 'couriers', 'other', 'ledger?account=STORE_RECEIVABLE', 'integrity']) {
    const d = await ok(api('GET', `/api/admin/fin/${ep}${ep.includes('?') ? '&' : '?'}preset=year`, { token: owner }));
    assert.ok(d, ep);
  }
  const led = await ok(api('GET', `/api/admin/fin/ledger?from=${day(-300)}&to=${day(30)}&account=STORE_RECEIVABLE`, { token: owner }));
  assert.equal(led.opening, 0);
  if (led.lines.length) assert.equal(led.lines.at(-1).running, q.get("SELECT SUM(amount) AS s FROM ledger_lines WHERE account = 'STORE_RECEIVABLE'").s);
  assert.equal((await api('GET', '/api/admin/fin/overview')).status, 401);
});
