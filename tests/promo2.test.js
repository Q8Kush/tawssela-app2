// Steady ad income: monthly subscriptions (locked price, renewal invoice, reserved place), season pricing,
// the verified-store badge, and sponsors that are not stores (banners + revenue in the ledger).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-promo2-'));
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

let server, base, admin, mBurger, mPizza, burger, pizza, city;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = async (phone, portal) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId: 'test-phone-000000001' } }))).token;
let refN = 300000;
const pay = () => ({ ref: `SB${++refN}`, receiptDataUrl: PNG });
const approve = (id) => ok(api('POST', `/api/admin/ads/${id}/decide`, { token: admin, body: { action: 'approve' } }));

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
  burger = q.get("SELECT * FROM stores WHERE name = 'برجر هاوس'");
  pizza = q.get("SELECT * FROM stores WHERE city_id = ? AND vertical = 'restaurant' AND id <> ? AND approval_status = 'approved' ORDER BY id LIMIT 1", burger.city_id, burger.id);
  city = burger.city_id;
  mBurger = await login(q.get('SELECT phone FROM users WHERE id = ?', burger.owner_id).phone, 'merchant');
  mPizza = await login(q.get('SELECT phone FROM users WHERE id = ?', pizza.owner_id).phone, 'merchant');
  await ok(api('PUT', '/api/admin/reg-fee', { token: admin, body: { fee: 0, bankName: 'بنكك', accountNo: '55556666', accountName: 'زول فود' } }));
  ads.setAdsConfig({ enabled: true, launch: { pct: 0 }, seasons: [], payday: { on: false } });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('monthly subscription: cheaper than weekly, more off for 3 and 6 months, price shown to the store', async () => {
  const c = ads.adsConfig();
  const week = c.packages.gold;
  const p = await ok(api('GET', '/api/merchant/promote', { token: mBurger }));
  const gold = p.subscription.packages.find((x) => x.key === 'gold').prices;
  assert.equal(gold[1], Math.round((week * 4 * 0.9) / 100) * 100, '1 month = 4 weeks − 10%');
  assert.equal(gold[3], Math.round((week * 12 * 0.85) / 100) * 100, '3 months − 15%');
  assert.equal(gold[6], Math.round((week * 24 * 0.8) / 100) * 100, '6 months − 20%');
  assert.equal(p.badge.prices[1], c.badgeMonth);
  const qt = await ok(api('POST', '/api/merchant/promote/quote', { token: mBurger, body: { kind: 'package', package: 'gold', months: 3 } }));
  assert.equal(qt.price, gold[3]);
  assert.equal(qt.ends_at, ads.addDays(qt.starts_at, 89));
  assert.equal((await api('POST', '/api/merchant/promote/quote', { token: mBurger, body: { kind: 'package', package: 'gold', months: 2 } })).status, 400);
});

test('renewal: an invoice before the end keeps the place reserved; paying continues it, ignoring it frees the place', async () => {
  // Burger subscribes to gold (home featured row) for 1 month; capacity of that row is 1 for this test.
  ads.setAdsConfig({ slots: { home_featured: { capacity: 1 } } });
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'gold', months: 1, ...pay() } }))).campaign;
  assert.equal(a.months, 1);
  assert.equal(a.autoRenew, true);
  await approve(a.id);
  // Another store cannot take the place for next month either: the subscriber has priority.
  const next = ads.addDays(a.endsAt, 3);
  const blocked = await api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'slot', placement: 'home_featured', position: 1, weeks: 1, startsAt: next, ...pay() } });
  assert.equal(blocked.status, 409, 'reserved for the auto-renewing subscriber');
  // 4 days before the end → renewal invoice
  q.run('UPDATE ad_campaigns SET starts_at = ?, ends_at = ? WHERE id = ?', ads.addDays(ads.today(), -26), ads.addDays(ads.today(), 3), a.id);
  ads.adsHousekeeping();
  const inv = q.get("SELECT * FROM ad_campaigns WHERE renewal_of = ? AND status = 'renewal_due'", a.id);
  assert.ok(inv, 'renewal invoice issued');
  assert.equal(inv.starts_at, ads.addDays(ads.today(), 4));
  ads.adsHousekeeping();
  assert.equal(q.get('SELECT COUNT(*) AS n FROM ad_campaigns WHERE renewal_of = ?', a.id).n, 1, 'only one invoice');
  const r = (await ok(api('POST', `/api/merchant/promote/${inv.id}/pay`, { token: mBurger, body: pay() }))).campaign;
  assert.equal(r.status, 'submitted');
  assert.equal((await approve(inv.id)).campaign.status, 'scheduled');
  const j = q.get("SELECT COUNT(*) AS n FROM ledger_journals WHERE type = 'ad_campaign' AND ref_type = 'ad_campaign' AND ref_id = ?", inv.id).n;
  assert.equal(j, 1, 'renewal booked as ad revenue');

  // A second subscription whose invoice is not paid: dropped after the grace days, place freed.
  q.run("UPDATE ad_campaigns SET status = 'expired' WHERE id IN (?, ?)", a.id, inv.id);
  const b = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'package', package: 'gold', months: 1, ...pay() } }))).campaign;
  await approve(b.id);
  q.run('UPDATE ad_campaigns SET starts_at = ?, ends_at = ? WHERE id = ?', ads.addDays(ads.today(), -30), ads.addDays(ads.today(), -1), b.id);
  ads.adsHousekeeping(); // expires b and issues its invoice (starting today)
  const inv2 = q.get('SELECT * FROM ad_campaigns WHERE renewal_of = ?', b.id);
  assert.equal(inv2.status, 'renewal_due');
  q.run('UPDATE ad_campaigns SET starts_at = ? WHERE id = ?', ads.addDays(ads.today(), -3), inv2.id);
  ads.adsHousekeeping();
  assert.equal(q.get('SELECT status FROM ad_campaigns WHERE id = ?', inv2.id).status, 'cancelled', 'grace over');
  ads.setAdsConfig({ slots: { home_featured: { capacity: 6 } } });
});

test('the store can switch auto-renewal off (that drops an unpaid invoice)', async () => {
  const a = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'silver', months: 1, startsAt: ads.addDays(ads.today(), 40), ...pay() } }))).campaign;
  await approve(a.id);
  q.run('UPDATE ad_campaigns SET starts_at = ?, ends_at = ? WHERE id = ?', ads.addDays(ads.today(), -27), ads.addDays(ads.today(), 2), a.id);
  ads.adsHousekeeping();
  const inv = q.get('SELECT * FROM ad_campaigns WHERE renewal_of = ?', a.id);
  assert.equal(inv.status, 'renewal_due');
  const off = (await ok(api('POST', `/api/merchant/promote/${a.id}/autorenew`, { token: mBurger, body: { on: false } }))).campaign;
  assert.equal(off.autoRenew, false);
  assert.equal(q.get('SELECT status FROM ad_campaigns WHERE id = ?', inv.id).status, 'cancelled');
  assert.equal((await api('POST', `/api/merchant/promote/${a.id}/autorenew`, { token: mPizza, body: { on: true } })).status, 404, 'not your subscription');
});

test('seasons: weekly bookings cost more in Ramadan / Eid / payday weeks; subscriptions keep their price', async () => {
  const from = ads.addDays(ads.today(), 21);
  ads.setAdsConfig({ seasons: [{ name: 'رمضان', from: ads.addDays(from, 7), to: ads.addDays(from, 13), pct: 30 }] });
  const base0 = ads.adsConfig().slots.section_top.price;
  const qt = await ok(api('POST', '/api/merchant/promote/quote', { token: mPizza, body: { kind: 'slot', placement: 'section_top', position: 1, weeks: 3, startsAt: from } }));
  assert.equal(qt.price, base0 * 2 + Math.round((base0 * 1.3) / 100) * 100, 'only the Ramadan week is +30%');
  assert.deepEqual(qt.seasons.map((x) => [x.name, x.pct]), [['رمضان', 30]]);
  const sub = await ok(api('POST', '/api/merchant/promote/quote', { token: mPizza, body: { kind: 'package', package: 'silver', months: 1, startsAt: from } }));
  assert.equal(sub.price, ads.subscriptionPrice({ kind: 'package', pkg: 'silver' }, 1, city), 'locked subscription price');
  const av = await ok(api('GET', '/api/merchant/promote/availability?placement=section_top', { token: mPizza }));
  assert.ok(av.weeks.some((w) => w.season?.name === 'رمضان'));
  // payday: the first 7 days of a month
  assert.deepEqual(ads.seasonOn('2027-06-03', { ...ads.adsConfig(), seasons: [], payday: { on: true, days: 7, pct: 20 } }), { name: 'أول الشهر (المرتبات)', pct: 20 });
  assert.equal(ads.seasonOn('2027-06-12', { ...ads.adsConfig(), seasons: [], payday: { on: true, days: 7, pct: 20 } }), null);
  // the owner edits seasons from the admin
  const c = (await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { seasons: [{ name: 'عيد الفطر', from: '2027-03-10', to: '2027-03-14', pct: 50 }], payday: { on: true, pct: 25 } } }))).config;
  assert.deepEqual(c.seasons.map((x) => [x.name, x.pct, x.on]), [['عيد الفطر', 50, true]]);
  assert.equal(c.payday.pct, 25);
  await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { maxWeeks: 10 } }));
  assert.equal(ads.adsConfig().seasons.length, 1, 'saving other settings keeps the seasons');
  ads.setAdsConfig({ seasons: [], payday: { on: false } });
});

test('verified badge: monthly, approved by management, shown on the store card and page; one at a time', async () => {
  const before = await ok(api('GET', `/api/stores/${pizza.id}`));
  assert.equal(before.store.verified, false);
  const b = (await ok(api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'badge', months: 3, ...pay() } }))).campaign;
  assert.equal(b.kind, 'badge');
  assert.equal(b.price, ads.subscriptionPrice({ kind: 'badge' }, 3, city));
  assert.equal((await api('POST', '/api/merchant/promote', { token: mPizza, body: { kind: 'badge', months: 1, ...pay() } })).status, 409, 'one badge at a time');
  assert.equal((await ok(api('GET', `/api/stores/${pizza.id}`))).store.verified, false, 'not before approval');
  await approve(b.id);
  const s = (await ok(api('GET', `/api/stores/${pizza.id}`))).store;
  assert.equal(s.verified, true);
  assert.equal(s.verifiedSince, ads.today());
  const list = (await ok(api('GET', `/api/stores?cityId=${city}&vertical=restaurant`))).stores;
  assert.equal(list.find((x) => x.id === pizza.id).verified, true);
  assert.equal(list.find((x) => x.id === burger.id).verified, false);
  assert.equal((await ok(api('GET', '/api/merchant/promote', { token: mPizza }))).badge.verified, true);
  // a suspended store loses it
  q.run("UPDATE stores SET approval_status = 'suspended' WHERE id = ?", pizza.id);
  ads.adsHousekeeping();
  assert.equal(ads.isVerified(pizza.id), false);
  q.run("UPDATE stores SET approval_status = 'approved' WHERE id = ?", pizza.id);
  await ok(api('POST', `/api/admin/ads/${b.id}/decide`, { token: admin, body: { action: 'resume' } }));
  assert.equal(ads.isVerified(pizza.id), true);
});

test('sponsors (not stores): banner on the home page, labelled, revenue in the ledger once, link must be https', async () => {
  const body = { advertiser: 'شركة اتصالات', contact: 'مدير التسويق', placement: 'banner', title: 'باقات الإنترنت', subtitle: 'جديد', startsAt: ads.today(), endsAt: ads.addDays(ads.today(), 29), amount: 3_000_000, payRef: 'SPN778899', link: 'https://example.com/offer' };
  assert.equal((await api('POST', '/api/admin/sponsors', { token: admin, body: { ...body, link: 'http://bad' } })).status, 400);
  const x = (await ok(api('POST', '/api/admin/sponsors', { token: admin, body }))).sponsor;
  assert.equal(x.live, true);
  const j = q.all("SELECT * FROM ledger_journals WHERE ref_type = 'sponsor_ad' AND ref_id = ?", x.id);
  assert.equal(j.length, 1);
  const home = await ok(api('GET', `/api/home?cityId=${city}`));
  const sb = home.banners.find((b) => b.sponsor === x.id);
  assert.deepEqual([sb.sponsored, sb.target_type, sb.target_value], [true, 'url', 'https://example.com/offer']);
  await ok(api('PUT', `/api/admin/sponsors/${x.id}`, { token: admin, body: { ...body, status: 'paused' } }));
  assert.equal(q.all("SELECT * FROM ledger_journals WHERE ref_type = 'sponsor_ad' AND ref_id = ?", x.id).length, 1, 'booked once');
  assert.equal((await api('PUT', `/api/admin/sponsors/${x.id}`, { token: admin, body: { ...body, amount: 1 } })).status, 409, 'amount locked once booked');
  assert.ok(!(await ok(api('GET', `/api/home?cityId=${city}`))).banners.some((b) => b.sponsor === x.id), 'paused → hidden');
  await ok(api('POST', '/api/ads/track', { body: { sponsors: [x.id], sponsorClick: x.id } }));
  const row = q.get('SELECT impressions, clicks FROM sponsor_ads WHERE id = ?', x.id);
  assert.deepEqual([row.impressions, row.clicks], [1, 1]);
  const sum = (await ok(api('GET', '/api/admin/ads?status=sponsors', { token: admin }))).summary;
  assert.equal(sum.sponsorRevenue, 3_000_000);
  assert.equal((await api('POST', '/api/admin/sponsors', { token: mBurger, body })).status, 403);
});

test('prices are typed in Sudanese pounds; an old dollar config converts once and keeps today\'s prices', async () => {
  const { setSetting } = await import('../server/db.js');
  const keep = ads.adsConfig();
  setSetting('ads_config', { v: 2, enabled: true, rate: 12000, round: 1000, usd: { packages: { gold: 10 }, slots: { banner: 20 }, badge: 4 } });
  const m = ads.adsConfig();
  assert.equal(m.v, 3);
  assert.deepEqual([m.packages.gold, m.slots.banner.price, m.badgeMonth], [120000, 240000, 48000], 'same prices as before, now in pounds');
  assert.deepEqual(ads.adsConfig().sdg.packages.gold, 120000, 'converted only once');
  const c = (await ok(api('PUT', '/api/admin/ads/config', { token: admin, body: { sdg: { packages: { gold: 150000 }, slots: { banner: 200000 }, badge: 40000 } } }))).config;
  assert.deepEqual([c.packages.gold, c.slots.banner.price, c.badgeMonth, c.packages.silver], [150000, 200000, 40000, m.packages.silver]);
  const p = await ok(api('GET', '/api/merchant/promote', { token: mPizza }));
  assert.equal(p.badge.monthly, 40000);
  assert.equal((await api('PUT', '/api/admin/ads/config', { token: admin, body: { sdg: { badge: 5 } } })).status, 400, 'too low');
  setSetting('ads_config', { ...keep });
});

test('monthly platinum includes the verified badge free for a month (weekly platinum does not); after it the store subscribes', async () => {
  q.run("UPDATE ad_campaigns SET status = 'expired' WHERE store_id = ?", burger.id);
  ads.setAdsConfig({ slots: { banner: { capacity: 5 }, home_featured: { capacity: 6 } } });
  const wk = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'platinum', weeks: 1, startsAt: ads.today(), bannerTitle: 'عرض أسبوعي', ...pay() } }))).campaign;
  await approve(wk.id);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM ad_campaigns WHERE gift_of = ?', wk.id).n, 0, 'weekly platinum: no badge');
  assert.equal(ads.isVerified(burger.id), false);
  q.run("UPDATE ad_campaigns SET status = 'expired' WHERE id = ?", wk.id);
  const p = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'platinum', months: 1, startsAt: ads.today(), bannerTitle: 'عرض البلاتينية', ...pay() } }))).campaign;
  assert.equal(ads.isVerified(burger.id), false);
  await approve(p.id);
  const gift = q.get("SELECT * FROM ad_campaigns WHERE gift_of = ?", p.id);
  assert.deepEqual([gift.kind, gift.price, gift.status, gift.starts_at, gift.ends_at, gift.auto_renew], ['badge', 0, 'active', ads.today(), ads.addDays(ads.today(), 29), 0]);
  assert.equal(ads.isVerified(burger.id), true);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ledger_journals WHERE ref_type = 'ad_campaign' AND ref_id = ?", gift.id).n, 0, 'a gift is not revenue');
  const pr = await ok(api('GET', '/api/merchant/promote', { token: mBurger }));
  assert.deepEqual([pr.badge.gift, pr.badge.until], [true, gift.ends_at]);
  assert.match(pr.packages.find((x) => x.key === 'platinum').perks.join(' '), /مطعم موثّق/, 'in the restaurant\'s own words');
  // buying the badge to start right after the gift month is allowed; overlapping it is not
  assert.equal((await api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'badge', months: 1, ...pay() } })).status, 409);
  const sub = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'badge', months: 1, startsAt: ads.addDays(gift.ends_at, 1), ...pay() } }))).campaign;
  await approve(sub.id);
  // a second platinum while verified gives no second gift
  q.run("UPDATE ad_campaigns SET status = 'expired' WHERE id = ?", p.id);
  q.run("UPDATE ad_campaigns SET status = 'cancelled' WHERE renewal_of = ?", p.id);
  const p2 = (await ok(api('POST', '/api/merchant/promote', { token: mBurger, body: { kind: 'package', package: 'platinum', months: 1, autoRenew: false, startsAt: ads.today(), bannerTitle: 'عرض تاني', ...pay() } }))).campaign;
  await approve(p2.id);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM ad_campaigns WHERE gift_of = ?', p2.id).n, 0);
});

test('each kind of store sees promotions in its own words', async () => {
  const pharm = q.get("SELECT * FROM stores WHERE vertical = 'pharmacy' AND approval_status = 'approved' LIMIT 1");
  const t = await login(q.get('SELECT phone FROM users WHERE id = ?', pharm.owner_id).phone, 'merchant');
  const p = await ok(api('GET', '/api/merchant/promote', { token: t }));
  assert.equal(p.words.badge, 'صيدلية موثّقة');
  assert.deepEqual(p.themes, ['pharmacy', 'orange', 'black'], 'no fast-food banner themes for a pharmacy');
  assert.equal(p.placements.find((x) => x.key === 'section_top').ar, 'أعلى قسم الصيدليات');
  assert.ok(!JSON.stringify(p.packages).includes('مطعم'));
  const r = await ok(api('GET', '/api/merchant/promote', { token: mPizza }));
  assert.equal(r.placements.find((x) => x.key === 'section_top').ar, 'أعلى قسم المطاعم');
});
