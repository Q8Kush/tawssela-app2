// Store promotions: packages, booked slots (capacity + positions), pay-on-results attribution + statement, customer display.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let refSeq = 700000; // one transfer number per order
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-ads-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const ads = await import('../server/lib/ads.js');
const { courierDeliver, getOrder } = await import('../server/lib/orders.js');

let server, base, admin, customer, mBurger, mPizza, burger, pizza, addressId, city;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal, password = 'Demo@1234') => (await ok(api('POST', '/api/auth/login', { body: { phone, password, portal, deviceId: 'test-phone-000000001' } }))).token;
let refN = 100000;
const payObj = () => ({ ref: `AD${++refN}`, receiptDataUrl: PNG });

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  q.run("UPDATE stores SET open_time = '00:00', close_time = '00:00'"); // 24h: tests must not depend on the clock
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
  customer = await login('0912000001', 'customer');
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  pizza = q.get("SELECT * FROM stores WHERE city_id = ? AND vertical = 'restaurant' AND id <> ? AND approval_status = 'approved' ORDER BY id LIMIT 1", burger.city_id, burger.id);
  city = burger.city_id;
  mBurger = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  mPizza = await login(q.get('SELECT phone FROM users WHERE id = ?', pizza.owner_id).phone, 'merchant');
  addressId = (await ok(api('GET', '/api/customer/addresses', { token: customer }))).addresses[0].id;
  ads.setAdsConfig({ seasons: [], payday: { on: false } }); // prices in these tests must not depend on the calendar (season tests live in promo2.test.js)
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('security: reused transfer numbers and banner links/phones are refused', async () => {
  await ok(api('PUT', '/api/admin/reg-fee', { token: admin, body: { fee: 0, bankName: 'بنكك', accountNo: '55556666', accountName: 'شركة توصيلة' } }));
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { enabled: true } }));
  const later = ads.addDays(ads.today(), 70);
  await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'package', package: 'silver', weeks: 1, startsAt: later, ref: 'DUP998877', receiptDataUrl: PNG } }));
  const again = await api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'silver', weeks: 1, startsAt: later, ref: 'DUP998877', receiptDataUrl: PNG } });
  assert.equal(again.status, 409);
  for (const t of ['اطلب من www.example.com', 'اتصل 0912345678', 'راسلنا wa.me/123']) {
    assert.equal((await api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'slot', placement: 'banner', position: 1, weeks: 1, startsAt: later, bannerTitle: t, ...payObj() } })).status, 400, t);
  }
  q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE pay_ref = 'DUP998877'");
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { enabled: false } }));
});

test('owner configures promotions (off by default; needs Tawseela bank account)', async () => {
  const p0 = await ok(api('GET', '/api/merchant/promote', { token: mBurger }));
  assert.equal(p0.enabled, false);
  assert.equal((await api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'silver', weeks: 1, ...payObj() } })).status, 400);
  const c = (await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: {
    enabled: true, launch: { pct: 0 }, rate: 10000, round: 100, usd: { packages: { silver: 1, gold: 2, platinum: 4 }, slots: { banner: 3 } }, slots: { banner: { capacity: 2 }, section_top: { capacity: 2 } },
    performance: { enabled: true, pct: 5 }, cityFactors: { [city]: 1.5 },
  } }))).config;
  assert.equal(c.slots.banner.capacity, 2);
  assert.equal(c.slots.home_featured.capacity, 6, 'untouched values kept');
  assert.equal(c.performance.autoApprove, true);
  assert.deepEqual([c.packages.silver, c.slots.banner.price, c.slots.banner_mid.capacity], [10000, 30000, 5], 'dollar prices × reference rate; middle strip has 5 places');
});

test('pricing: city factor and position discount', async () => {
  const p = await ok(api('GET', '/api/merchant/promote', { token: mBurger }));
  assert.equal(p.packages.find((x) => x.key === 'silver').weekPrice, 15000); // 10,000 × 1.5
  const q1 = await ok(api('POST', '/api/merchant/promote/quote', { token: mBurger, body: { kind: 'slot', placement: 'banner', position: 1, weeks: 2 } }));
  const q2 = await ok(api('POST', '/api/merchant/promote/quote', { token: mBurger, body: { kind: 'slot', placement: 'banner', position: 2, weeks: 2 } }));
  assert.equal(q1.weekPrice, 45000);
  assert.equal(q2.weekPrice, 38300); // 30,000 × 0.85 × 1.5 rounded to 100
  assert.equal(q1.price, 90000);
  assert.equal(q1.needsBanner, true);
});

test('package: receipt → admin approves → shown on home, in listing, with label; platinum notifies city once', async () => {
  assert.equal((await api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'platinum', weeks: 1, ...payObj() } })).status, 400, 'banner title required');
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'platinum', weeks: 1, bannerTitle: 'خصم 20% على البرجر', bannerTheme: 'fastfood', ...payObj() } }))).campaign;
  assert.equal(a.status, 'submitted');
  assert.equal(a.price, 60000);
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: admin }))).ads, 1);
  let home = await ok(api('GET', `/api/home?cityId=${city}`));
  assert.ok(!home.banners.some((b) => b.sponsored), 'not shown before approval');
  const notifBefore = q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '🔥%'").n;
  await ok(api('POST', `/api/admin/ads/${a.id}/decide`, { token: admin, body: { action: 'approve' } }));
  home = await ok(api('GET', `/api/home?cityId=${city}`));
  const b = home.banners.find((x) => x.sponsored);
  assert.equal(b.title, 'خصم 20% على البرجر');
  assert.equal(b.target_value, String(burger.id));
  assert.ok(home.sections.find((s) => s.key === 'featured').stores.some((s) => s.id === burger.id && s.adLabel === '⭐ مميز'));
  const list = (await ok(api('GET', `/api/stores?cityId=${city}&vertical=restaurant`))).stores;
  const open = list.filter((s) => s.open);
  if (open.some((s) => s.id === burger.id)) assert.equal(open[0].id, burger.id, 'promoted store first among open stores');
  assert.ok(q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '🔥%'").n > notifBefore, 'platinum notification sent');
  const n1 = q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '🔥%'").n;
  ads.adsHousekeeping();
  assert.equal(q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '🔥%'").n, n1, 'only once');
});

test('slots: capacity and positions are enforced; reject needs reason; merchant can cancel before approval', async () => {
  // banner capacity is 2 and burger's platinum holds one this week
  const s1 = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'slot', placement: 'banner', position: 1, weeks: 1, bannerTitle: 'بيتزا طازجة', ...payObj() } }))).campaign;
  const av = await ok(api('GET', '/api/merchant/promote/availability?placement=banner', { token: mPizza }));
  assert.equal(av.weeks[0].used, 2);
  assert.equal(av.weeks[0].positions.every((p) => !p.free), true, 'full');
  assert.equal(av.weeks[2].positions[0].free, true, 'later weeks free');
  // a third store can't book the full week
  const other = q.get("SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved' AND id NOT IN (?, ?) LIMIT 1", city, burger.id, pizza.id);
  const mOther = await login(q.get('SELECT phone FROM users WHERE id = ?', other.owner_id).phone, 'merchant');
  assert.equal((await api('POST', '/api/merchant/promote', { token: mOther, body: { kind: 'slot', placement: 'banner', position: 2, weeks: 1, bannerTitle: 'عرض', ...payObj() } })).status, 409);
  // same position later → position taken
  const later = ads.addDays(ads.today(), 14);
  await ok(api('POST', '/api/merchant/promote', { token: mOther, body: { kind: 'slot', placement: 'home_featured', position: 1, weeks: 1, startsAt: later, ...payObj() } }));
  assert.equal((await api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'slot', placement: 'home_featured', position: 1, weeks: 1, startsAt: later, ...payObj() } })).status, 409);
  // reject without reason fails; with reason works
  assert.equal((await api('POST', `/api/admin/ads/${s1.id}/decide`, { token: admin, body: { action: 'reject' } })).status, 400);
  await ok(api('POST', `/api/admin/ads/${s1.id}/decide`, { token: admin, body: { action: 'reject', note: 'الإيصال غير واضح' } }));
  // merchant cancels a pending one
  const s2 = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'package', package: 'silver', weeks: 1, startsAt: later, ...payObj() } }))).campaign;
  assert.equal((await ok(api('POST', `/api/merchant/promote/${s2.id}/cancel`, { token: mPizza }))).campaign.status, 'cancelled');
  assert.equal((await api('POST', '/api/merchant/promote/999999/cancel', { token: mPizza })).status, 404);
});

test('middle banner strip: priced in dollars below the top banner, needs banner text, shown mid-page only', async () => {
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { usd: { slots: { banner: 15, banner_mid: 13 } } } })); // the launch prices
  const p = await ok(api('GET', '/api/merchant/promote', { token: mPizza }));
  const mid = p.placements.find((x) => x.key === 'banner_mid'), top = p.placements.find((x) => x.key === 'banner');
  assert.equal(mid.capacity, 5);
  assert.ok(mid.topPrice < top.topPrice && mid.topPrice > top.topPrice / 2, 'slightly cheaper than the top banner');
  assert.equal((await api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'slot', placement: 'banner_mid', position: 1, weeks: 1, ...payObj() } })).status, 400, 'banner title required');
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'slot', placement: 'banner_mid', position: 1, weeks: 1, bannerTitle: 'بيتزا وسط الصفحة', ...payObj() } }))).campaign;
  await ok(api('POST', `/api/admin/ads/${a.id}/decide`, { token: admin, body: { action: 'approve' } }));
  const home = await ok(api('GET', `/api/home?cityId=${city}`));
  assert.equal(home.midBanners[0].title, 'بيتزا وسط الصفحة');
  assert.ok(!home.banners.some((b) => b.title === 'بيتزا وسط الصفحة'), 'not in the top slider');
  assert.equal(home.adSpaces.bannerMid, 4);
  q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE id = ?", a.id);
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { usd: { slots: { banner: 3 } } } }));
});

test('launch discount: starts when promotions open, halves prices for its days, then ends', async () => {
  const silver = async () => (await ok(api('GET', '/api/merchant/promote', { token: mPizza })));
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { launch: { pct: 50, days: 30, restart: true } } }));
  let p = await silver();
  const s = p.packages.find((x) => x.key === 'silver');
  assert.equal(s.weekPrice, s.fullPrice / 2);
  assert.equal(p.launch.until, ads.addDays(ads.today(), 29));
  const qt = await ok(api('POST', '/api/merchant/promote/quote', { token: mPizza, body: { kind: 'package', package: 'silver', weeks: 2 } }));
  assert.equal(qt.price, s.fullPrice);
  const c = q.get("SELECT value FROM settings WHERE key = 'ads_config'"); const cfg = JSON.parse(c.value);
  cfg.launch.from = ads.addDays(ads.today(), -30); q.run("UPDATE settings SET value = ? WHERE key = 'ads_config'", JSON.stringify(cfg));
  p = await silver();
  assert.equal(p.launch, null, 'ended after 30 days');
  assert.equal(p.packages.find((x) => x.key === 'silver').weekPrice, s.fullPrice);
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { launch: { pct: 0 } } }));
});

test('scheduled campaign starts on its date and expires after its last day', async () => {
  const start = ads.addDays(ads.today(), 21);
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'package', package: 'gold', weeks: 1, startsAt: start, ...payObj() } }))).campaign;
  await ok(api('POST', `/api/admin/ads/${a.id}/decide`, { token: admin, body: { action: 'approve' } }));
  assert.equal(ads.getCampaign(a.id).status, 'scheduled');
  q.run("UPDATE ad_campaigns SET starts_at = ?, ends_at = ? WHERE id = ?", ads.today(), ads.addDays(ads.today(), 6), a.id);
  ads.adsHousekeeping();
  assert.equal(ads.getCampaign(a.id).status, 'active');
  q.run("UPDATE ad_campaigns SET starts_at = ?, ends_at = ? WHERE id = ?", ads.addDays(ads.today(), -8), ads.addDays(ads.today(), -1), a.id);
  ads.adsHousekeeping();
  assert.equal(ads.getCampaign(a.id).status, 'expired');
});

test('pay-on-results: fee only for orders from the ad, posted to the ledger and the weekly statement', async () => {
  const perf = (await ok(api('POST', '/api/merchant/promote/performance', { token: mPizza, body: { on: true } }))).campaign;
  assert.equal(perf.status, 'active');
  assert.equal((await api('POST', '/api/merchant/promote/performance', { token: mPizza, body: { on: true } })).status, 409);
  const home = await ok(api('GET', `/api/home?cityId=${city}`));
  const sug = home.sections.find((s) => s.key === 'suggested');
  assert.ok(sug && sug.stores.some((s) => s.id === pizza.id && s.adLabel === 'إعلان'));
  // tracking
  await ok(api('POST', '/api/ads/track', { body: { impressions: [perf.id, perf.id], click: perf.id } }));
  await ok(api('POST', '/api/ads/track', { body: { impressions: [perf.id], click: perf.id } }));
  assert.deepEqual([ads.getCampaign(perf.id).impressions, ads.getCampaign(perf.id).clicks], [1, 1], 'repeat views/taps from the same viewer are not counted');
  // order from the ad vs. organic order
  const prod = q.get('SELECT id FROM products WHERE store_id = ? AND active = 1 AND in_stock = 1 AND requires_rx = 0 AND id NOT IN (SELECT product_id FROM modifier_groups WHERE min_select > 0) ORDER BY price DESC LIMIT 1', pizza.id);
  const req = [];
  const place = async (extra) => (await ok(api('POST', '/api/customer/orders', { token: customer, body: { storeId: pizza.id, addressId, items: [{ productId: prod.id, qty: 3, optionIds: req }], paymentMethod: 'direct_store', paymentRef: `TRX${++refSeq}`, receiptDataUrl: PNG, ...extra } }))).order;
  const noTap = await place({ adCampaignId: perf.id });
  assert.equal(q.get('SELECT ad_campaign_id FROM orders WHERE id = ?', noTap.id).ad_campaign_id, null, 'no fee without a recorded tap by this customer');
  await ok(api('POST', '/api/ads/track', { token: customer, body: { click: perf.id } }));
  const fromAd = await place({ adCampaignId: perf.id });
  const organic = await place({});
  const forged = await place({ adCampaignId: 99999 });
  const o1 = q.get('SELECT * FROM orders WHERE id = ?', fromAd.id);
  assert.equal(o1.ad_campaign_id, perf.id);
  assert.equal(o1.ad_fee, Math.round(o1.subtotal * 0.05));
  assert.equal(q.get('SELECT ad_fee FROM orders WHERE id = ?', organic.id).ad_fee, 0);
  assert.equal(q.get('SELECT ad_campaign_id FROM orders WHERE id = ?', forged.id).ad_campaign_id, null);
  assert.equal(o1.total, o1.subtotal + o1.delivery_fee + o1.service_fee - o1.discount + o1.tip, 'customer total unaffected');
  // deliver it
  const courier = q.get("SELECT user_id FROM courier_profiles WHERE city_id = ? AND approval_status = 'approved' LIMIT 1", city).user_id;
  q.run("UPDATE orders SET status = 'ON_THE_WAY', courier_id = ? WHERE id = ?", courier, o1.id);
  courierDeliver(getOrder(o1.id), { id: courier });
  const line = q.get("SELECT l.amount FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE j.ref_type = 'order' AND j.ref_id = ? AND l.account = 'AD_REVENUE'", o1.id);
  assert.equal(line.amount, -o1.ad_fee);
  assert.equal(ads.getCampaign(perf.id).fees, o1.ad_fee);
  // weekly statement carries the fee
  const { generateStoreStatement } = await import('../server/lib/statements.js');
  const st = generateStoreStatement(pizza.id, { periodStart: ads.addDays(ads.today(), -7), periodEnd: ads.addDays(ads.today(), 1) });
  assert.equal(st.ad_fees, o1.ad_fee);
  // turning it off
  assert.equal((await ok(api('POST', '/api/merchant/promote/performance', { token: mPizza, body: { on: false } }))).campaign.status, 'cancelled');
  const sum = await ok(api('GET', '/api/admin/ads?status=all', { token: admin }));
  assert.ok(sum.summary.performanceFees >= o1.ad_fee);
});

test('free activation and cancel are owner-only actions; admins see receipts', async () => {
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'package', package: 'silver', weeks: 1, startsAt: ads.addDays(ads.today(), 35), ...payObj() } }))).campaign;
  const r = await ok(api('POST', `/api/admin/ads/${a.id}/decide`, { token: admin, body: { action: 'free', note: 'فترة الإطلاق' } }));
  assert.equal(r.campaign.price, 0);
  assert.equal((await api('GET', `/api/files/${a.receipt}`, { token: mBurger })).status, 403, 'another store cannot open the receipt');
  const own = await fetch(`${base}/api/files/${a.receipt}`, { headers: { authorization: `Bearer ${mPizza}` } });
  assert.equal(own.status, 200);
});

test('AI employees read promotions: ads.overview, finance summary, Lian report, routing, discrepancy', async () => {
  const E = await import('../server/ai/engine.js');
  const W = await import('../server/ai/worker.js');
  const { parseCommand } = await import('../server/ai/ahmed.js');
  E.ensureEmployees();
  for (const k of ['lian', 'maryam', 'ahmed', 'youssef']) assert.ok(E.employee(k).allowed.includes('ads.overview'), k);
  const o = E.executeTool('lian', 'ads.overview', {});
  assert.equal(o.ok, true);
  assert.ok(o.data.campaigns.length >= 1 && o.data.summary.total >= 0);
  assert.ok(E.executeTool('maryam', 'finance.summary', {}).data.promotions);
  const id = E.createTask({ title: 'ads', assignee: 'lian', requestedBy: 'owner', kind: 'lian.ads_report', refs: { days: 30 } });
  for (let i = 0; i < 5 && E.getTask(id).status !== 'completed'; i++) W.tick(10);
  assert.match(E.getTask(id).result.summary, /إيراد الإعلانات/);
  const cmd = parseCommand('يا أحمد عايز تقرير الإعلانات والباقات');
  assert.ok(JSON.stringify(cmd).includes('lian.ads_report'), JSON.stringify(cmd));
  // a tampered ad fee is caught
  const ord = q.get('SELECT id, ad_fee FROM orders WHERE ad_fee > 0 LIMIT 1');
  q.run('UPDATE orders SET ad_fee = ad_fee + 7 WHERE id = ?', ord.id);
  const disc = E.executeTool('maryam', 'finance.discrepancies', {});
  assert.ok(disc.ok && disc.data.issues.some((i) => i.type === 'ad_fee_mismatch'), JSON.stringify(disc).slice(0, 600));
  q.run('UPDATE orders SET ad_fee = ? WHERE id = ?', ord.ad_fee, ord.id);
});

test('go-live: monitoring off, automation creates role tasks; reminders, payment alerts and ad tips are sent once', async () => {
  const E = await import('../server/ai/engine.js');
  const W = await import('../server/ai/worker.js');
  assert.equal(E.controls().readOnly, true, 'safe default before go-live');
  assert.equal(E.applyGoLive(), true);
  assert.equal(E.applyGoLive(), false, 'only once');
  assert.deepEqual([E.controls().readOnly, E.controls().automation], [false, true]);
  for (const [k, t] of [['noura', 'notify.reg_fee_reminder'], ['maryam', 'alert.pending_payments'], ['lian', 'notify.ad_tip']]) assert.ok(E.employee(k).allowed.includes(t), `${k} ${t}`);
  // a pending store that has not paid its registration fee for 3 days
  const st = q.get("SELECT * FROM stores WHERE approval_status = 'approved' AND id NOT IN (?, ?) ORDER BY id DESC LIMIT 1", burger.id, pizza.id);
  q.run("UPDATE stores SET approval_status = 'pending', reg_fee_status = 'pending_payment', reg_fee_amount = 20000, created_at = datetime('now','-3 days') WHERE id = ?", st.id);
  // a promotion payment waiting 8 hours
  const pend = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'silver', weeks: 1, startsAt: ads.addDays(ads.today(), 50), ...payObj() } }))).campaign;
  q.run("UPDATE ad_campaigns SET submitted_at = datetime('now','-8 hours') WHERE id = ?", pend.id);
  // a live campaign with weak click-through
  const live = q.get("SELECT id, store_id FROM ad_campaigns WHERE status = 'active' AND kind <> 'performance' LIMIT 1");
  q.run('UPDATE ad_campaigns SET impressions = 500, clicks = 2 WHERE id = ?', live.id);
  q.run("DELETE FROM notifications WHERE title LIKE '💡 نصيحة ترويج%' OR title LIKE '⏳ مدفوعات%' OR title LIKE 'تذكير: رسوم تسجيل%'");
  assert.ok(W.scanEvents() >= 3);
  for (let i = 0; i < 10; i++) W.tick(20);
  const owner = (id) => q.get('SELECT owner_id FROM stores WHERE id = ?', id).owner_id;
  assert.equal(q.get("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'تذكير: رسوم تسجيل%'", owner(st.id)).n, 1, 'fee reminder');
  assert.ok(q.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '⏳ مدفوعات بانتظار التأكيد%'").n >= 1, 'payment alert to staff');
  assert.equal(q.get("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE '💡 نصيحة ترويج%'", owner(live.store_id)).n, 1, 'ad tip');
  // running again does not repeat
  W.scanEvents(); for (let i = 0; i < 5; i++) W.tick(20);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'تذكير: رسوم تسجيل%'", owner(st.id)).n, 1);
  assert.equal(E.executeTool('noura', 'notify.reg_fee_reminder', { storeId: st.id }).data.reason, 'reminded_recently');
});
