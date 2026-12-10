// Statistics accuracy: every number checked against independent counts; visitor de-duplication; Khartoum day
// boundaries; demo exclusion; totals = sum of statuses; WhatsApp counter from Meta pricing (idempotent, alerts once).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-stats-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
process.env.AUTH_RATE_LIMIT = '10000';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const S = await import('../server/lib/stats.js');
const B = await import('../server/lib/wabilling.js');
const WA = await import('../server/lib/whatsapp.js');

let server, base, owner;
async function api(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const raw = (sql, ...a) => q.get(sql, ...a).n;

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

test('including demo data: every number equals an independent count of the database', () => {
  const r = S.statsReport({ period: 'all', excludeDemo: false });
  assert.equal(r.users.total, raw("SELECT COUNT(*) AS n FROM users WHERE role = 'customer'"));
  assert.equal(r.users.active + r.users.suspended, r.users.total);
  for (const s of r.stores) {
    assert.equal(s.total, raw('SELECT COUNT(*) AS n FROM stores WHERE vertical = ?', s.vertical), s.vertical);
    assert.equal(s.approved + s.pending + s.rejected + s.suspended, s.total, `${s.vertical} statuses sum to total`);
    assert.equal(s.approved, raw("SELECT COUNT(*) AS n FROM stores WHERE vertical = ? AND approval_status = 'approved'", s.vertical));
    assert.ok(s.openNow <= s.approved);
  }
  assert.equal(r.couriers.total, raw('SELECT COUNT(*) AS n FROM courier_profiles'));
  assert.equal(r.couriers.approved + r.couriers.pending + r.couriers.rejected + r.couriers.suspended, r.couriers.total);
  assert.equal(r.couriers.onlineNow, raw("SELECT COUNT(*) AS n FROM courier_profiles cp JOIN users u ON u.id = cp.user_id WHERE cp.approval_status = 'approved' AND cp.online = 1 AND u.status = 'active'"));
  assert.equal(r.users.orderedInPeriod, raw('SELECT COUNT(DISTINCT customer_id) AS n FROM orders'));
  // city table: approved stores per type add up to the published totals
  for (const [k, i] of [['restaurants', 0], ['pharmacies', 1], ['supermarkets', 2]]) assert.equal(r.cities.reduce((a, c) => a + c[k], 0), r.stores[i].approved, k);
  assert.equal(r.cities.reduce((a, c) => a + c.couriers, 0), r.couriers.approved);
  assert.equal(r.cities.reduce((a, c) => a + c.customers, 0) + r.customersWithoutCity, r.users.total, 'every customer is in exactly one city row or «no city»');
});

test('excluding demo data: only real accounts are counted', async () => {
  const all = S.statsReport({ period: 'all', excludeDemo: false });
  const real0 = S.statsReport({ period: 'all', excludeDemo: true });
  assert.ok(real0.demo.users > 0 && real0.demo.stores > 0);
  const demoIds = (await import('../server/lib/demo.js')).demoSets().users;
  assert.equal(real0.users.total, all.users.total - raw(`SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND id IN (${demoIds.join(',') || -1})`));
  // a real customer registered later
  const phone = '0995551234';
  const r = await api('POST', '/api/auth/register', { body: { name: 'عميل حقيقي', phone, password: 'Real@12345', cityId: 1, acceptTerms: true, phoneVerification: await H.verifyPhone(api, phone, 'customer') } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const real1 = S.statsReport({ period: 'today', excludeDemo: true });
  assert.equal(real1.users.total, real0.users.total + 1);
  assert.equal(real1.users.newInPeriod >= 1, true);
  assert.equal(real1.users.verified, real0.users.verified + 1, 'phone verified at sign-up');
});

test('visitors: one device counts once per period; page views counted; bots and bad ids ignored; new vs returning', () => {
  const dev = (n) => `device${String(n).padStart(12, '0')}`;
  assert.equal(S.recordVisit({ app: 'customer', deviceId: dev(1), ua: 'Mozilla/5.0 (iPhone)' }), true);
  S.recordVisit({ app: 'customer', deviceId: dev(1), ua: 'Mozilla/5.0 (iPhone)' });
  S.recordVisit({ app: 'customer', deviceId: dev(1), ua: 'Mozilla/5.0 (iPhone)' });
  S.recordVisit({ app: 'customer', deviceId: dev(2), ua: 'Mozilla/5.0 (Android)' });
  assert.equal(S.recordVisit({ app: 'customer', deviceId: dev(3), ua: 'Googlebot/2.1' }), false, 'bot');
  assert.equal(S.recordVisit({ app: 'customer', deviceId: 'x', ua: 'Mozilla' }), false, 'invalid id');
  assert.equal(S.recordVisit({ app: 'hacker', deviceId: dev(4), ua: 'Mozilla' }), false, 'unknown app');
  S.recordVisit({ app: 'merchant', deviceId: dev(1), ua: 'Mozilla' }); // same device, other app
  let r = S.statsReport({ period: 'today' });
  assert.equal(r.visitors.customer.visitors, 2);
  assert.equal(r.visitors.customer.views, 4);
  assert.equal(r.visitors.byApp.find((a) => a.app === 'merchant').visitors, 1);
  assert.equal(r.visitors.customer.newVisitors, 2);
  // device 2 also visited 10 days ago → returning in "today", and in "30d" still one visitor with summed views
  const visitor2 = q.get("SELECT visitor FROM app_visits WHERE app = 'customer' AND views = 1").visitor;
  q.run("INSERT INTO app_visits(day, app, visitor, views) VALUES (date('now','-10 days'), 'customer', ?, 3)", visitor2);
  r = S.statsReport({ period: 'today' });
  assert.equal(r.visitors.customer.returning, 1);
  r = S.statsReport({ period: '30d' });
  assert.equal(r.visitors.customer.visitors, 2, 'same device on two days = one visitor in the period');
  assert.equal(r.visitors.customer.views, 7);
  assert.ok(r.trackingSince);
  // the device id itself is never stored
  assert.equal(q.get("SELECT COUNT(*) AS n FROM app_visits WHERE visitor LIKE 'device%'").n, 0);
});

test('visit endpoint: signed-in customer counted as seen; rate limited per IP', async () => {
  const tok = (await api('POST', '/api/auth/login', { body: { phone: '0912000002', password: 'Demo@1234', portal: 'customer', deviceId: 'test-phone-000000001' } })).data.token;
  assert.equal((await api('POST', '/api/stats/visit', { token: tok, body: { app: 'customer', d: 'abcdefghijklmnop1234' }, headers: { 'user-agent': 'Mozilla/5.0' } })).status, 200);
  const r = S.statsReport({ period: 'today', excludeDemo: false });
  assert.equal(r.users.seenInPeriod >= 1, true);
  assert.equal(S.statsReport({ period: 'today', excludeDemo: true }).visitors.customer.signedIn, 0, 'demo customer excluded from visitors too');
});

test('Khartoum calendar: a customer created at 00:30 Khartoum (22:30 UTC the day before) counts as today', () => {
  const kNow = new Date(Date.now() + 2 * 3600e3);
  const kMidnightUtc = Date.UTC(kNow.getUTCFullYear(), kNow.getUTCMonth(), kNow.getUTCDate()) - 2 * 3600e3; // 00:00 Khartoum in UTC
  const at = new Date(kMidnightUtc + 30 * 60e3).toISOString().replace('T', ' ').slice(0, 19);
  const before1 = S.statsReport({ period: 'today', excludeDemo: false }).users.newInPeriod;
  q.run("INSERT INTO users(role, name, phone, password_hash, created_at) VALUES ('customer', 'منتصف الليل', '0995559999', 'x', ?)", at);
  assert.equal(S.statsReport({ period: 'today', excludeDemo: false }).users.newInPeriod, before1 + 1);
  const justBefore = new Date(kMidnightUtc - 60e3).toISOString().replace('T', ' ').slice(0, 19); // 23:59 Khartoum yesterday
  q.run("INSERT INTO users(role, name, phone, password_hash, created_at) VALUES ('customer', 'أمس', '0995558888', 'x', ?)", justBefore);
  assert.equal(S.statsReport({ period: 'today', excludeDemo: false }).users.newInPeriod, before1 + 1, 'yesterday 23:59 is not today');
});

test('admin API: owner sees statistics; staff cannot', async () => {
  const r = await api('GET', '/api/admin/stats?period=7d', { token: owner });
  assert.equal(r.status, 200);
  assert.ok(r.data.stores.length === 3 && r.data.whatsapp);
  const staffTok = (await api('POST', '/api/auth/login', { body: { phone: q.get("SELECT phone FROM users WHERE role = 'staff' LIMIT 1").phone, password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } })).data.token;
  if (staffTok) assert.equal((await api('GET', '/api/admin/stats', { token: staffTok })).status, 403);
});

test('WhatsApp counter: exact from Meta pricing, once per message, free vs billable, alerts once', async () => {
  const st = (id, p) => ({ id, status: 'delivered', timestamp: String(Math.floor(Date.now() / 1000)), pricing: p });
  const svc = { billable: false, pricing_model: 'PMP', category: 'service', type: 'free_tier' };
  assert.equal(B.recordPricing(st('m1', svc)), true);
  assert.equal(B.recordPricing({ ...st('m1', svc), status: 'read' }), false, 'same message, later status → not counted twice');
  B.recordPricing(st('m2', { billable: false, category: 'authentication', type: 'free_tier' }));
  let u = B.usage();
  assert.equal(u.service, 1);
  assert.equal(u.serviceFreeLeft, 999);
  assert.equal(u.billable, 0);
  // reach 800 → one alert
  for (let i = 0; i < 799; i++) B.recordPricing(st(`s${i}`, svc));
  assert.equal(B.usage().service, 800);
  const a800 = () => q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '⚠️ اقتربت رسائل واتساب%'").n;
  assert.ok(a800() >= 1);
  const n1 = a800();
  B.recordPricing(st('s-extra', svc));
  assert.equal(a800(), n1, 'alert sent once per month');
  // billing starts
  B.recordPricing(st('paid1', { billable: true, category: 'service', type: 'regular' }));
  u = B.usage();
  assert.equal(u.billable, 1);
  assert.equal(u.estimateUsd, 0); // 0.004 rounds to 0.00
  for (let i = 0; i < 5; i++) B.recordPricing(st(`paid-x${i}`, { billable: true, category: 'service', type: 'regular' }));
  assert.equal(B.usage().estimateUsd, 0.02);
  assert.ok(q.get("SELECT 1 FROM notifications WHERE title LIKE '💳 بدأ احتساب رسائل واتساب%'"));
  // statuses without pricing are ignored
  assert.equal(B.recordPricing({ id: 'np', status: 'sent' }), false);
  // app-side counter
  WA.setTestTransport(async () => ({ ok: true, messageId: 'x' }));
  await WA.sendText('249912000001', 'hi');
  WA.setTestTransport(null);
  assert.equal(B.usage().sentByApp.replies, 1);
});
