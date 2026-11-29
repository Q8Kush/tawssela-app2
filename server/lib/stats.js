// Statistics («الإحصاء») — exact counts straight from the database, one definition per number.
//
// Definitions (shown to the owner next to each table):
//  • Visitors: distinct devices that opened the customer app in the period. A device is an anonymous random id kept
//    in the browser (hashed on the server; no name, phone or IP stored). Bots/crawlers are ignored. Each device counts
//    once per period however many pages it opens; page views are counted separately.
//  • App users: customer accounts (staff, merchants and couriers are counted in their own tables).
//  • Restaurants / pharmacies / supermarkets: stores by type and approval status; "published" = approved.
//  • Couriers: courier profiles by approval status; "online now" = approved and currently online.
// Periods use the Khartoum calendar (UTC+2). Demo data from the first install can be excluded (default) so the
// numbers show only real accounts. Every total equals the sum of its status breakdown (checked by tests).
import crypto from 'node:crypto';
import { q } from '../db.js';
import { config } from '../config.js';
import { storeAvailability } from './geo.js';
import { demoSets } from './demo.js';

const OFF = () => config.timezoneOffsetHours;
const localDay = (ms = Date.now()) => new Date(ms + OFF() * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const LD = (col) => `date(${col}, '+${OFF()} hours')`; // stored UTC → Khartoum calendar day

export const APPS = { customer: 'تطبيق العملاء', merchant: 'بوابة التجار', courier: 'تطبيق المناديب' };
const BOT = /(bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegrambot|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python-requests|node-fetch|go-http)/i;
const secret = () => config.secret;

/** One page open from an app. Idempotent per device+app+day for "visitors"; increments page views. */
export function recordVisit({ app, deviceId, userId = null, ua = '' }) {
  if (!APPS[app]) return false;
  const id = String(deviceId || '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id) || BOT.test(String(ua))) return false;
  const visitor = crypto.createHmac('sha256', secret()).update(id).digest('hex').slice(0, 24);
  q.run(`INSERT INTO app_visits(day, app, visitor, user_id) VALUES (?,?,?,?)
    ON CONFLICT(day, app, visitor) DO UPDATE SET views = views + 1, last_at = datetime('now'), user_id = COALESCE(excluded.user_id, app_visits.user_id)`,
  localDay(), app, visitor, userId || null);
  return true;
}

export function periodRange(period) {
  const today = localDay();
  const from = { today, '7d': addDays(today, -6), '30d': addDays(today, -29), month: `${today.slice(0, 7)}-01`, all: '0000-01-01' }[period] || addDays(today, -29);
  return { from, to: today, label: { today: 'اليوم', '7d': 'آخر 7 أيام', '30d': 'آخر 30 يوم', month: 'هذا الشهر', all: 'منذ البداية' }[period] || 'آخر 30 يوم' };
}

const inList = (ids) => (ids.length ? ids.map(Number).join(',') : '-1');

export function statsReport({ period = '30d', excludeDemo = true } = {}) {
  const { from, to, label } = periodRange(period);
  const demo = excludeDemo ? demoSets() : { users: [], stores: [] };
  const DU = inList(demo.users), DS = inList(demo.stores);
  const inPeriod = (col) => `${LD(col)} BETWEEN '${from}' AND '${to}'`;

  // ---- Visitors ----
  const vWhere = `day BETWEEN ? AND ? AND (user_id IS NULL OR user_id NOT IN (${DU}))`;
  const visitsByApp = Object.keys(APPS).map((app) => {
    const r = q.get(`SELECT COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(views),0) AS views, COUNT(DISTINCT user_id) AS signedIn FROM app_visits WHERE app = ? AND ${vWhere}`, app, from, to);
    const newV = q.get(`SELECT COUNT(*) AS n FROM (SELECT visitor, MIN(day) AS first FROM app_visits WHERE app = ? AND (user_id IS NULL OR user_id NOT IN (${DU})) GROUP BY visitor) WHERE first BETWEEN ? AND ?`, app, from, to).n;
    return { app, label: APPS[app], visitors: r.visitors, newVisitors: newV, returning: r.visitors - newV, signedIn: r.signedIn, views: r.views };
  });
  const cust = visitsByApp.find((x) => x.app === 'customer');
  const days = [];
  for (let d = (period === 'all' || period === '30d' || period === 'month') ? addDays(to, -29) : from; d <= to; d = addDays(d, 1)) days.push(d);
  const daily = days.map((d) => {
    const r = q.get(`SELECT COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(views),0) AS views FROM app_visits WHERE app = 'customer' AND day = ? AND (user_id IS NULL OR user_id NOT IN (${DU}))`, d);
    return { day: d, visitors: r.visitors, views: r.views };
  }).reverse();
  const trackingSince = q.get('SELECT MIN(day) AS d FROM app_visits').d;

  // ---- App users (customers) ----
  const cw = `role = 'customer' AND id NOT IN (${DU})`;
  const users = {
    total: q.get(`SELECT COUNT(*) AS n FROM users WHERE ${cw}`).n,
    active: q.get(`SELECT COUNT(*) AS n FROM users WHERE ${cw} AND status = 'active'`).n,
    suspended: q.get(`SELECT COUNT(*) AS n FROM users WHERE ${cw} AND status = 'suspended'`).n,
    verified: q.get(`SELECT COUNT(*) AS n FROM users WHERE ${cw} AND phone_verified_at IS NOT NULL`).n,
    newInPeriod: q.get(`SELECT COUNT(*) AS n FROM users WHERE ${cw} AND ${inPeriod('created_at')}`).n,
    orderedInPeriod: q.get(`SELECT COUNT(DISTINCT customer_id) AS n FROM orders WHERE customer_id NOT IN (${DU}) AND ${inPeriod('created_at')}`).n,
    seenInPeriod: q.get(`SELECT COUNT(DISTINCT v.user_id) AS n FROM app_visits v JOIN users u ON u.id = v.user_id WHERE u.role = 'customer' AND u.id NOT IN (${DU}) AND v.app = 'customer' AND v.day BETWEEN ? AND ?`, from, to).n,
  };
  const accounts = q.all(`SELECT role, COUNT(*) AS n FROM users WHERE id NOT IN (${DU}) GROUP BY role`);

  // ---- Stores by type ----
  const VERT = { restaurant: 'المطاعم', pharmacy: 'الصيدليات', supermarket: 'السوبر ماركت' };
  const stores = Object.entries(VERT).map(([v, title]) => {
    const w = `vertical = '${v}' AND id NOT IN (${DS})`;
    const st = Object.fromEntries(q.all(`SELECT approval_status AS s, COUNT(*) AS n FROM stores WHERE ${w} GROUP BY approval_status`).map((r) => [r.s, r.n]));
    const approved = q.all(`SELECT * FROM stores WHERE ${w} AND approval_status = 'approved'`);
    return {
      vertical: v, title,
      total: q.get(`SELECT COUNT(*) AS n FROM stores WHERE ${w}`).n,
      approved: st.approved || 0, pending: st.pending || 0, rejected: st.rejected || 0, suspended: st.suspended || 0,
      openNow: approved.filter((s) => storeAvailability(s).open).length,
      newInPeriod: q.get(`SELECT COUNT(*) AS n FROM stores WHERE ${w} AND ${inPeriod('created_at')}`).n,
      withOrders: q.get(`SELECT COUNT(DISTINCT o.store_id) AS n FROM orders o JOIN stores s ON s.id = o.store_id WHERE s.vertical = '${v}' AND s.id NOT IN (${DS}) AND ${inPeriod('o.created_at')}`).n,
    };
  });

  // ---- Couriers ----
  const kw = `user_id NOT IN (${DU})`;
  const kst = Object.fromEntries(q.all(`SELECT approval_status AS s, COUNT(*) AS n FROM courier_profiles WHERE ${kw} GROUP BY approval_status`).map((r) => [r.s, r.n]));
  const couriers = {
    total: q.get(`SELECT COUNT(*) AS n FROM courier_profiles WHERE ${kw}`).n,
    approved: kst.approved || 0, pending: kst.pending || 0, rejected: kst.rejected || 0, suspended: kst.suspended || 0,
    onlineNow: q.get(`SELECT COUNT(*) AS n FROM courier_profiles cp JOIN users u ON u.id = cp.user_id WHERE ${kw} AND cp.approval_status = 'approved' AND cp.online = 1 AND u.status = 'active'`).n,
    newInPeriod: q.get(`SELECT COUNT(*) AS n FROM courier_profiles cp JOIN users u ON u.id = cp.user_id WHERE cp.user_id NOT IN (${DU}) AND ${inPeriod('u.created_at')}`).n,
    deliveredInPeriod: q.get(`SELECT COUNT(DISTINCT courier_id) AS n FROM orders WHERE status = 'DELIVERED' AND courier_id IS NOT NULL AND courier_id NOT IN (${DU}) AND ${inPeriod('delivered_at')}`).n,
  };

  // ---- By city ----
  const custCity = `COALESCE(u.city_id, (SELECT a.city_id FROM addresses a WHERE a.user_id = u.id ORDER BY a.id DESC LIMIT 1))`;
  const cities = q.all('SELECT id, name_ar, active FROM cities ORDER BY sort, id').map((c) => ({
    city: c.name_ar, active: !!c.active,
    customers: q.get(`SELECT COUNT(*) AS n FROM users u WHERE u.role = 'customer' AND u.id NOT IN (${DU}) AND ${custCity} = ?`, c.id).n,
    restaurants: q.get(`SELECT COUNT(*) AS n FROM stores WHERE city_id = ? AND vertical = 'restaurant' AND approval_status = 'approved' AND id NOT IN (${DS})`, c.id).n,
    pharmacies: q.get(`SELECT COUNT(*) AS n FROM stores WHERE city_id = ? AND vertical = 'pharmacy' AND approval_status = 'approved' AND id NOT IN (${DS})`, c.id).n,
    supermarkets: q.get(`SELECT COUNT(*) AS n FROM stores WHERE city_id = ? AND vertical = 'supermarket' AND approval_status = 'approved' AND id NOT IN (${DS})`, c.id).n,
    couriers: q.get(`SELECT COUNT(*) AS n FROM courier_profiles WHERE city_id = ? AND approval_status = 'approved' AND ${kw}`, c.id).n,
  })).filter((r) => r.active || r.customers || r.restaurants || r.pharmacies || r.supermarkets || r.couriers);
  const noCity = q.get(`SELECT COUNT(*) AS n FROM users u WHERE u.role = 'customer' AND u.id NOT IN (${DU}) AND ${custCity} IS NULL`).n;

  return {
    period, label, from, to, excludeDemo, demo: { users: demo.users.length, stores: demo.stores.length },
    generatedAt: new Date().toISOString(), trackingSince,
    visitors: { customer: cust, byApp: visitsByApp, daily },
    users, accounts, stores, couriers, cities, customersWithoutCity: noCity,
  };
}
