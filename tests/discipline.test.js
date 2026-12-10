// Payment discipline: 20-minute reminders, the 1-hour warning + red point, the full-day pause, the 5-point fine
// (set by the management, paid by the store, confirmed → points back to 0 and booked as revenue), and removal above 15.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-disc-'));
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
const X = await import('../server/lib/discipline.js');
const F = await import('../server/lib/finance.js');
const { storeAvailability } = await import('../server/lib/geo.js');

let server, base, owner, st, store, merchant;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOCS = { receiptDataUrl: PNG, invoiceDataUrl: PNG };
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const clean = () => F.integrity().checks.filter((c) => !c.ok && c.key !== 'stale_unbilled').map((c) => c.key);
const notes = (uid, since) => q.all('SELECT title FROM notifications WHERE user_id = ? AND id > ? ORDER BY id', uid, since).map((n) => n.title);
const lastNote = () => q.get('SELECT COALESCE(MAX(id),0) AS m FROM notifications').m;
const ago = (sql) => q.run(`UPDATE statements SET created_at = datetime('now', '${sql}') WHERE id = ?`, st.id);
const reload = () => q.get('SELECT * FROM stores WHERE id = ?', store.id);

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  q.run(`INSERT INTO settings(key, value) VALUES ('store_reg_bank', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify({ name: 'فوري', accountNo: '1234567890', accountName: 'توصيلة' }));
  const end = new Date(Date.now() + 60e3).toISOString();
  D.runDailyClose({ start: new Date(Date.parse(end) - 864e5).toISOString(), end, label: 'اختبار' });
  st = q.get("SELECT * FROM statements WHERE party_type = 'store' AND cycle = 'daily' AND closing_balance > 0 LIMIT 1");
  store = q.get('SELECT * FROM stores WHERE id = ?', st.party_id);
  const u = q.get('SELECT phone FROM users WHERE id = ?', store.owner_id);
  merchant = (await ok(api('POST', '/api/auth/login', { body: { phone: u.phone, password: 'Demo@1234', portal: 'merchant', deviceId: 'test-phone-000000001' } }))).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('owner policy defaults: warn after 6 hours, pause after a full day, nag every 20 minutes, fine at 5, removal above 15', () => {
  const c = D.dailyConfig(), x = X.disciplineConfig();
  assert.equal(c.remindAfterHours, 6); assert.equal(c.holdAfterHours, 24);
  assert.deepEqual([x.nagMinutes, x.fineAt, x.banOver], [20, 5, 15]);
});

test('a reminder every 20 minutes, then the warning + one red point at 6 hours, then the pause after a full day', async () => {
  let m = lastNote();
  ago('-25 minutes'); D.storeDuesJob();
  assert.deepEqual(notes(store.owner_id, m), ['🔔 تذكير: ادفع مستحقات اليوم']);
  m = lastNote(); D.storeDuesJob();
  assert.deepEqual(notes(store.owner_id, m), [], 'not again within 20 minutes');
  q.run("UPDATE statements SET nagged_at = datetime('now', '-21 minutes') WHERE id = ?", st.id);
  D.storeDuesJob();
  assert.equal(notes(store.owner_id, m).length, 1, 'again after 20 minutes');
  assert.equal(reload().red_points, 0, 'no point before the hour');

  m = lastNote(); ago('-370 minutes'); D.storeDuesJob();
  assert.ok(notes(store.owner_id, m).includes('⚠️ تحذير: ادفع الآن وإلا يُوقف متجرك مؤقتاً'));
  assert.equal(reload().red_points, 1); assert.equal(reload().finance_hold, 0, 'not paused yet');
  D.storeDuesJob();
  assert.equal(reload().red_points, 1, 'one point per late statement');

  const dues = await ok(api('GET', '/api/merchant/dues', { token: merchant }));
  assert.equal(dues.overdue[0].id, st.id); assert.equal(dues.points, 1); assert.equal(dues.fineAt, 5);

  ago('-25 hours'); D.storeDuesJob();
  assert.equal(reload().finance_hold, 1, 'paused after a full day');
  assert.equal(reload().red_points, 2, '+1 for the full day');
  assert.equal(storeAvailability(reload()).open, false);

  await ok(api('POST', `/api/merchant/statements/${st.id}/pay`, { token: merchant, body: { reference: 'FWR-100200', ...DOCS } }));
  m = lastNote(); D.storeDuesJob();
  assert.equal(reload().finance_hold, 0, 'back as soon as the transfer number is in');
  assert.ok(!notes(store.owner_id, m).some((t) => t.startsWith('🔔') || t.startsWith('⚠️')), 'no more reminders once paid');
});

test('5 red points stop the store until it pays a fine the management sets; confirmed → points to 0, revenue booked', async () => {
  for (let i = 0; i < 3; i++) X.addRedPoint(store.id, { kind: 'manual', statementId: 9000 + i });
  let s = reload();
  assert.equal(s.red_points, 5); assert.equal(s.fine_hold, 1);
  assert.equal(storeAvailability(s).open, false);
  const fine = q.get("SELECT * FROM store_fines WHERE store_id = ? AND status = 'awaiting_amount'", store.id);
  assert.ok(fine, 'fine opened, waiting for the amount');
  assert.equal((await api('POST', '/api/merchant/fine/pay', { token: merchant, body: { reference: 'FWR-555', receiptDataUrl: PNG } })).status, 400, 'cannot pay before the amount is set');

  const file = await ok(api('GET', `/api/admin/merchants/${store.id}`, { token: owner }));
  assert.equal(file.discipline.points, 5); assert.equal(file.discipline.fine.status, 'awaiting_amount');
  await ok(api('POST', `/api/admin/merchants/${store.id}/fine`, { token: owner, body: { amount: 50000 } }));
  const paid = await ok(api('POST', '/api/merchant/fine/pay', { token: merchant, body: { reference: 'FWR-555666', receiptDataUrl: PNG } }));
  assert.equal(paid.fine.status, 'submitted');
  const board = await ok(api('GET', '/api/admin/payouts', { token: owner }));
  assert.ok(board.fines.some((f) => f.id === fine.id));
  assert.ok(board.stopped.some((x) => x.id === store.id));

  await ok(api('POST', `/api/admin/fines/${fine.id}/decide`, { token: owner, body: { ok: true } }));
  s = reload();
  assert.equal(s.red_points, 0, 'points back to 0'); assert.equal(s.red_points_total, 5, 'the record keeps the history');
  assert.equal(s.fine_hold, 0); assert.equal(storeAvailability(s).open !== false || storeAvailability(s).reason !== 'المتجر غير متاح مؤقتاً', true);
  const rev = q.get("SELECT -SUM(l.amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE j.type = 'store_fine' AND l.account = 'FINE_REVENUE'").s;
  assert.equal(rev, 50000);
  assert.deepEqual(clean(), []);
});

test('more than 15 red points in the record removes the store from the app; only the owner can bring it back', async () => {
  for (let i = 0; i < 11; i++) X.addRedPoint(store.id, { kind: 'manual', statementId: 9100 + i });
  const s = reload();
  assert.equal(s.red_points_total, 16);
  assert.ok(s.banned_at); assert.equal(s.approval_status, 'suspended');
  const city = q.get('SELECT * FROM cities WHERE id = ?', s.city_id);
  const list = await ok(api('GET', `/api/stores?cityId=${city.id}`));
  assert.ok(!JSON.stringify(list).includes(`"id":${s.id},`), 'hidden from customers');
  assert.equal((await api('GET', '/api/merchant/statements', { token: merchant })).status, 200, 'can still settle what it owes');

  await ok(api('POST', `/api/admin/merchants/${store.id}/reinstate`, { token: owner }));
  const r = reload();
  assert.equal(r.approval_status, 'approved'); assert.equal(r.banned_at, null); assert.equal(r.red_points_total, 0); assert.equal(r.red_points, 0);
});

test('the owner can tune the policy', async () => {
  const res = await api('PUT', '/api/admin/payouts/config', { token: owner, body: { settlement_cycle: 'daily', daily_close_hour: 1, store_pay_deadline_hours: 1, store_hold_after_hours: 24, dues_nag_minutes: 30, red_points_fine_at: 4, red_points_ban_over: 12 } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual([X.disciplineConfig().nagMinutes, X.disciplineConfig().fineAt, X.disciplineConfig().banOver], [30, 4, 12]);
});

test('a store payment needs the bank receipt and the invoice; Tawseela can mark it «not received» or «rejected»; the store account file has it all', async () => {
  const st2 = q.get("SELECT * FROM statements WHERE party_type = 'store' AND cycle = 'daily' AND closing_balance > 0 AND party_id <> ? LIMIT 1", store.id) || st;
  const owner2 = q.get('SELECT u.phone FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.id = ?', st2.party_id);
  const t2 = (await ok(api('POST', '/api/auth/login', { body: { phone: owner2.phone, password: 'Demo@1234', portal: 'merchant', deviceId: 'test-phone-000000001' } }))).token;
  const path_ = `/api/merchant/statements/${st2.id}/pay`;
  if (st2.id !== st.id) {
    assert.equal((await api('POST', path_, { token: t2, body: { reference: 'FWR-1' + '23456' } })).status, 400, 'receipt required');
    assert.equal((await api('POST', path_, { token: t2, body: { reference: 'FWR-123456', receiptDataUrl: PNG } })).status, 400, 'invoice required');
    const r = await ok(api('POST', path_, { token: t2, body: { reference: 'FWR-123456', ...DOCS } }));
    assert.ok(r.payment.receipt && r.payment.invoice);
    await ok(api('POST', `/api/admin/payments/${r.payment.id}/verify`, { token: owner, body: { approve: false, kind: 'not_received', note: 'لا يوجد في الكشف البنكي' } }));
    const p = q.get('SELECT * FROM statement_payments WHERE id = ?', r.payment.id);
    assert.equal(p.status, 'rejected'); assert.equal(p.reject_kind, 'not_received');
    const file = await fetch(`${base}/api/files/${p.receipt}`, { headers: { authorization: `Bearer ${owner}` } });
    assert.equal(file.status, 200, 'finance can open the receipt');
    assert.equal((await fetch(`${base}/api/files/${p.receipt}`, { headers: { authorization: `Bearer ${merchant}` } })).status, 403, 'another store cannot');
    // Staff need the permission AND the store's city inside their scope.
    const sara = q.get("SELECT id FROM users WHERE phone = '0911000001'");
    q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE id = ?", sara.id);
    const cityId = q.get('SELECT city_id FROM stores WHERE id = ?', st2.party_id).city_id;
    q.run("INSERT OR IGNORE INTO staff_permissions VALUES (?, 'finance.view')", sara.id);
    q.run('DELETE FROM staff_cities WHERE user_id = ?', sara.id);
    q.run('INSERT INTO staff_cities(user_id, city_id) SELECT ?, id FROM cities WHERE id <> ? LIMIT 1', sara.id, cityId);
    const tSara = (await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }))).token;
    assert.equal((await fetch(`${base}/api/files/${p.receipt}`, { headers: { authorization: `Bearer ${tSara}` } })).status, 403, 'staff outside the city cannot');
    q.run('INSERT INTO staff_cities(user_id, city_id) VALUES (?, ?)', sara.id, cityId);
    const inCity = await fetch(`${base}/api/files/${p.receipt}`, { headers: { authorization: `Bearer ${tSara}` } });
    assert.equal(inCity.status, 200, 'staff in the city can');
    assert.match(inCity.headers.get('content-security-policy') || '', /sandbox/, 'files are served sandboxed');
  }
  const list = await ok(api('GET', `/api/admin/store-accounts?q=${encodeURIComponent(q.get('SELECT name FROM stores WHERE id = ?', st2.party_id).name.slice(0, 3))}`, { token: owner }));
  assert.ok(list.stores.some((x) => x.id === st2.party_id), 'found by name');
  const acc = await ok(api('GET', `/api/admin/store-accounts/${st2.party_id}`, { token: owner }));
  assert.ok(acc.statements.some((x) => x.id === st2.id));
  if (st2.id !== st.id) {
    assert.ok(acc.payments.some((p) => p.statusAr === 'لم يتم استلام المبلغ'));
    assert.ok(acc.files.some((f) => f.kind === 'receipt') && acc.files.some((f) => f.kind === 'invoice'), 'picture box has the receipt and the invoice');
  }
});
