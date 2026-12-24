// Super Admin Command Center API. Every route is guarded by a granular permission and city scope.
import { supportPhone } from './public.js';
import { managerWaiting, EMP } from '../lib/appchat.js';
import { q, tx, getSetting, setSetting, arNorm } from '../db.js';
import { surgeConfig, surgeNow, pricingConfig, tierFee, courierPctFor, courierShareInfo } from '../lib/geo.js';
import { bad, notFound, conflict } from '../lib/http.js';
import { v, parse, parsePartial, phone, password } from '../lib/validate.js';
import { deletionBlockers, deleteAccount } from '../lib/accountdelete.js';
import { requirePerm, requireRole, assertCity, citySql, audit, hashPassword, ASSIGNABLE_PERMISSIONS, canAccessCity, hasPerm, requireFreshAuth, revokeSessions, closeUserStreams } from '../lib/auth.js';
const canAccessCityFor = (user, cityId) => !cityId || canAccessCity(user, cityId);
import { notify, publish } from '../lib/events.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { courierPosition, settleCourier, storeBalance, courierEarnings, postAdjustment } from '../lib/ledger.js';
import * as fin from '../lib/finance.js';
import * as daily from '../lib/dailyclose.js';
import * as disc from '../lib/discipline.js';
import { listStoreAccounts, storeAccount } from '../lib/storeaccounts.js';
import { config } from '../config.js';
import { getStatement, statementLines, generateStoreStatement, generateWeeklyStoreStatements, generateCourierStatement, sendStatement, approveStatement, cancelStatement, recordPayment, verifyPayment, weekBounds, STATEMENT_STATUS_AR, financeStaff } from '../lib/statements.js';
import { courierEligibility, closeShift, eligibleCouriers, gpsMaxAgeSec } from '../lib/dispatch.js';
import { createBackup, listBackups, backupPath } from '../lib/backup.js';
import { forbidden } from '../lib/http.js';
import { SECTIONS, SECTION_KEYS } from '../lib/sections.js';
import { orderDetail, getOrder, cancelOrder, reassignOrder, STATUS_AR, ACTIVE, courierCodLocked, courierDeliver } from '../lib/orders.js';
import { handoverRequired } from '../lib/handover.js';
import { REQUIRED_DOCS } from './auth.js';
import { approveStore, decideStore, decideCourier } from '../lib/partners.js';
import { catalogOf, saveProduct, replaceModifiers } from './merchant.js';
import * as ads from '../lib/ads.js';
import { saveDataUrl } from '../lib/files.js';
import * as fraud from '../lib/fraud.js';
import { assertFreshRef } from '../lib/payref.js';
import { statsReport } from '../lib/stats.js';
import * as deposits from '../lib/deposits.js';
import { limit } from '../lib/security.js';
import * as refunds from '../lib/refunds.js';
import * as recon from '../lib/reconcile.js';
import { usage as waUsage } from '../lib/wabilling.js';
import { decideErrand, errandConfig } from '../lib/errands.js';
import { VERTICAL_KEYS } from '../lib/verticals.js';
import { topupsBoard, decideTopup, setWalletConfig, releaseHold, orderHold, getTopup } from '../lib/wallet.js';
import { loyaltyConfig } from '../lib/loyalty.js';
import { regFeeConfig, setRegFeeConfig, feeShape, decideFee, listCoupons, createCoupon, updateCoupon, FEE_STATUS_AR } from '../lib/regfee.js';

const staff = requireRole('staff', 'super_admin');
const P = (perm) => requirePerm(perm);
const superOnly = requireRole('super_admin');

const like = (s) => `%${arNorm(String(s || '').trim())}%`;
const actorOf = (u) => ({ id: u.id, role: u.role, name: u.name });

function storeOr404(id) {
  const s = q.get('SELECT * FROM stores WHERE id = ?', Number(id));
  if (!s) throw notFound('المتجر غير موجود');
  return s;
}
function courierOr404(id) {
  const c = q.get('SELECT c.*, u.name, u.phone, u.status AS user_status, u.created_at FROM courier_profiles c JOIN users u ON u.id = c.user_id WHERE c.user_id = ?', Number(id));
  if (!c) throw notFound('المندوب غير موجود');
  return c;
}

export function registerAdmin(r) {
  // ---------- Overview ----------
  r.get('/api/admin/overview', staff, ({ user, query }) => {
    const cs = citySql(user, 'city_id');
    const cityFilter = query.cityId ? (assertCity(user, query.cityId), { sql: 'city_id = ?', params: [Number(query.cityId)] }) : cs;
    const w = `WHERE ${cityFilter.sql}`;
    const p = cityFilter.params;
    const oc = cityFilter.sql.replace(/city_id/g, 'o.city_id');
    const tz = `'+${config.timezoneOffsetHours} hours'`;
    const kday = (col = 'created_at') => `date(${col}, ${tz})`;
    const today = `date('now', ${tz})`;
    const REV = "COALESCE(platform_delivery_share,0) + commission_amount + service_fee + COALESCE(ad_fee,0) - discount";
    // One row per Khartoum day for the last 14 days (this week + the week before, for comparisons).
    const days = Array.from({ length: 14 }, (_, i) => q.get(`SELECT date('now', ${tz}, ?) AS date, COUNT(*) AS orders,
      SUM(CASE WHEN status='DELIVERED' THEN 1 ELSE 0 END) AS delivered, SUM(CASE WHEN status IN ('CANCELLED','REJECTED') THEN 1 ELSE 0 END) AS failed,
      COALESCE(SUM(CASE WHEN status='DELIVERED' THEN total END),0) AS gmv, COALESCE(SUM(CASE WHEN status='DELIVERED' THEN ${REV} END),0) AS revenue
      FROM orders ${w} AND ${kday()} = date('now', ${tz}, ?)`, `-${13 - i} day`, ...p, `-${13 - i} day`));
    const sumOf = (arr) => arr.reduce((a, d) => ({ orders: a.orders + d.orders, delivered: a.delivered + (d.delivered || 0), failed: a.failed + (d.failed || 0), gmv: a.gmv + d.gmv, revenue: a.revenue + d.revenue }), { orders: 0, delivered: 0, failed: 0, gmv: 0, revenue: 0 });
    const t0 = days[13], y0 = days[12], lw = days[6];
    const week = days.slice(7), prevWeek = days.slice(0, 7);
    const w7 = sumOf(week), p7 = sumOf(prevWeek);
    const active = q.get(`SELECT COUNT(*) AS n FROM orders ${w} AND status IN (${ACTIVE.map(() => '?').join(',')})`, ...p, ...ACTIVE).n;
    const late = q.get(`SELECT COUNT(*) AS n FROM orders ${w} AND status IN (${ACTIVE.map(() => '?').join(',')}) AND (julianday('now') - julianday(created_at)) * 1440 > 45`, ...p, ...ACTIVE).n;
    const onlineCouriers = q.get(`SELECT COUNT(*) AS n FROM courier_profiles ${w} AND online = 1 AND approval_status = 'approved'`, ...p).n;
    const slaOf = (from, to) => q.get(`SELECT COUNT(*) AS n, AVG((julianday(delivered_at) - julianday(created_at)) * 1440) AS avg_min,
      SUM(CASE WHEN (julianday(delivered_at) - julianday(created_at)) * 1440 <= 45 THEN 1 ELSE 0 END) AS on_time
      FROM orders ${w} AND status = 'DELIVERED' AND created_at >= datetime('now', ?) AND created_at < datetime('now', ?)`, ...p, from, to);
    const s7 = slaOf('-7 day', '+1 day'), sp = slaOf('-14 day', '-7 day');
    const sla = (x) => ({ delivered: x.n, avgMinutes: x.avg_min ? Math.round(x.avg_min) : null, onTimePct: x.n ? Math.round((x.on_time / x.n) * 100) : null });
    const pct = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : (a ? 100 : 0));
    const completion = (x) => (x.orders ? Math.round((x.delivered / x.orders) * 100) : null);
    const byVertical = q.all(`SELECT s.vertical, COUNT(*) AS orders, SUM(CASE WHEN o.status='DELIVERED' THEN 1 ELSE 0 END) AS delivered, COALESCE(SUM(CASE WHEN o.status='DELIVERED' THEN o.total END),0) AS gmv
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE ${oc} AND o.created_at >= datetime('now','-30 day') GROUP BY s.vertical`, ...p);
    const byCity = q.all(`SELECT c.name_ar AS city, COUNT(*) AS orders, SUM(CASE WHEN o.status='DELIVERED' THEN 1 ELSE 0 END) AS delivered, COALESCE(SUM(CASE WHEN o.status='DELIVERED' THEN o.total END),0) AS gmv
      FROM orders o JOIN cities c ON c.id = o.city_id WHERE ${oc} AND o.created_at >= datetime('now','-30 day') GROUP BY o.city_id ORDER BY orders DESC LIMIT 8`, ...p);
    const topStores = q.all(`SELECT s.id, s.name, s.logo, COUNT(o.id) AS orders, COALESCE(SUM(o.total),0) AS gmv,
      CASE WHEN s.rating_count > 0 THEN ROUND(1.0 * s.rating_sum / s.rating_count, 1) END AS rating
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.status = 'DELIVERED' AND ${oc} AND o.created_at >= datetime('now','-30 day') GROUP BY s.id ORDER BY gmv DESC LIMIT 5`, ...p);
    const topCouriers = q.all(`SELECT u.id, u.name, COUNT(o.id) AS trips,
      CASE WHEN cp.rating_count > 0 THEN ROUND(1.0 * cp.rating_sum / cp.rating_count, 1) END AS rating,
      ROUND(AVG((julianday(o.delivered_at) - julianday(o.created_at)) * 1440)) AS avg_min
      FROM orders o JOIN users u ON u.id = o.courier_id JOIN courier_profiles cp ON cp.user_id = u.id
      WHERE o.status = 'DELIVERED' AND ${oc} AND o.created_at >= datetime('now','-30 day') GROUP BY u.id ORDER BY trips DESC LIMIT 5`, ...p);
    const newCustomers = (from, to) => q.get(`SELECT COUNT(*) AS n FROM users WHERE role='customer' AND deleted_at IS NULL AND created_at >= datetime('now', ?) AND created_at < datetime('now', ?)`, from, to).n;
    const money = hasPerm(user, 'finance.view');
    const out = {
      money,
      today: { ...t0, completionPct: completion(t0) },
      yesterday: y0, lastWeekSameDay: lw,
      change: {
        ordersVsYesterday: pct(t0.orders, y0.orders), ordersVsLastWeek: pct(t0.orders, lw.orders),
        gmvVsYesterday: pct(t0.gmv, y0.gmv), revenueVsYesterday: pct(t0.revenue, y0.revenue),
        orders7: pct(w7.orders, p7.orders), gmv7: pct(w7.gmv, p7.gmv), revenue7: pct(w7.revenue, p7.revenue),
      },
      last7: { ...w7, completionPct: completion(w7), avgBasket: w7.delivered ? Math.round(w7.gmv / w7.delivered) : null },
      prev7: { ...p7, completionPct: completion(p7) },
      activeOrders: active, lateOrders: late, onlineCouriers,
      sla: sla(s7), slaPrev: sla(sp),
      week, prevWeek, byVertical, byCity, topStores, topCouriers,
      customers: { new7: newCustomers('-7 day', '+1 day'), newPrev7: newCustomers('-14 day', '-7 day') },
      counts: {
        stores: q.get(`SELECT COUNT(*) AS n FROM stores ${w} AND approval_status='approved'`, ...p).n,
        couriers: q.get(`SELECT COUNT(*) AS n FROM courier_profiles ${w} AND approval_status='approved'`, ...p).n,
        customers: q.get("SELECT COUNT(*) AS n FROM users WHERE role='customer' AND deleted_at IS NULL").n,
        activeCities: q.get('SELECT COUNT(*) AS n FROM cities WHERE active = 1').n,
      },
    };
    // Money figures (sales, platform revenue, store sales) only for the owner and staff with finance access.
    if (!money) {
      const strip = (o) => { if (o) { o.gmv = null; o.revenue = null; delete o.avgBasket; } };
      [out.today, out.yesterday, out.lastWeekSameDay, out.last7, out.prev7, ...out.week, ...out.prevWeek].forEach(strip);
      for (const x of [...out.byVertical, ...out.byCity, ...out.topStores]) x.gmv = null;
      for (const k of ['gmvVsYesterday', 'revenueVsYesterday', 'gmv7', 'revenue7']) out.change[k] = null;
    }
    return out;
  });

  // ---------- Monthly performance report (one row per month, with growth vs the month before) ----------
  r.get('/api/admin/reports/monthly', staff, ({ user, query }) => {
    if (!hasPerm(user, 'orders.view') && !hasPerm(user, 'finance.view')) throw forbidden('التقرير يحتاج صلاحية الطلبات أو المالية');
    const months = Math.min(Math.max(Number(query.months) || 12, 1), 36);
    const cs = citySql(user, 'o.city_id');
    const cityFilter = query.cityId ? (assertCity(user, query.cityId), { sql: 'o.city_id = ?', params: [Number(query.cityId)] }) : cs;
    const vert = VERTICAL_KEYS.includes(query.vertical) ? query.vertical : null;
    const tz = `'+${config.timezoneOffsetHours} hours'`;
    const REV = "COALESCE(o.platform_delivery_share,0) + o.commission_amount + o.service_fee + COALESCE(o.ad_fee,0) - o.discount";
    const where = `${cityFilter.sql}${vert ? ' AND s.vertical = ?' : ''} AND o.created_at >= datetime('now', ${tz}, 'start of month', ?, ${tz.replace('+', '-')})`;
    const params = [...cityFilter.params, ...(vert ? [vert] : []), `-${months - 1} month`];
    const rows = q.all(`SELECT strftime('%Y-%m', o.created_at, ${tz}) AS month, COUNT(*) AS orders,
      SUM(CASE WHEN o.status='DELIVERED' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN o.status IN ('CANCELLED','REJECTED') THEN 1 ELSE 0 END) AS failed,
      COALESCE(SUM(CASE WHEN o.status='DELIVERED' THEN o.total END),0) AS gmv,
      COALESCE(SUM(CASE WHEN o.status='DELIVERED' THEN ${REV} END),0) AS revenue,
      COALESCE(SUM(CASE WHEN o.status='DELIVERED' THEN o.delivery_fee END),0) AS delivery_fees,
      COUNT(DISTINCT o.customer_id) AS customers, COUNT(DISTINCT o.store_id) AS stores, COUNT(DISTINCT o.courier_id) AS couriers,
      ROUND(AVG(CASE WHEN o.status='DELIVERED' THEN (julianday(o.delivered_at) - julianday(o.created_at)) * 1440 END)) AS avg_min
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE ${where} GROUP BY month ORDER BY month`, ...params);
    const newCust = Object.fromEntries(q.all(`SELECT strftime('%Y-%m', created_at, ${tz}) AS month, COUNT(*) AS n FROM users WHERE role='customer' GROUP BY month`).map((x) => [x.month, x.n]));
    // Every month in the range appears, even with no orders.
    const list = [];
    const now = new Date(Date.now() + config.timezoneOffsetHours * 3600e3);
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const m = d.toISOString().slice(0, 7);
      list.push(rows.find((x) => x.month === m) || { month: m, orders: 0, delivered: 0, failed: 0, gmv: 0, revenue: 0, delivery_fees: 0, customers: 0, stores: 0, couriers: 0, avg_min: null });
    }
    const growth = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : null);
    const money = hasPerm(user, 'finance.view');
    const out = list.map((x, i) => {
      const prev = list[i - 1];
      const r0 = {
        ...x, new_customers: newCust[x.month] || 0,
        completion_pct: x.orders ? Math.round((x.delivered / x.orders) * 1000) / 10 : null,
        cancel_pct: x.orders ? Math.round((x.failed / x.orders) * 1000) / 10 : null,
        avg_basket: x.delivered ? Math.round(x.gmv / x.delivered) : null,
        take_rate_pct: x.gmv ? Math.round((x.revenue / x.gmv) * 1000) / 10 : null,
        orders_growth: prev ? growth(x.orders, prev.orders) : null,
        gmv_growth: prev ? growth(x.gmv, prev.gmv) : null,
        revenue_growth: prev ? growth(x.revenue, prev.revenue) : null,
      };
      if (!money) for (const k of ['gmv', 'revenue', 'delivery_fees', 'avg_basket', 'take_rate_pct', 'gmv_growth', 'revenue_growth']) r0[k] = null;
      return r0;
    });
    return { months: out, money };
  });

  r.get('/api/admin/badges', staff, ({ user }) => {
    const cs = citySql(user, 'city_id');
    return {
      merchants: q.get(`SELECT COUNT(*) AS n FROM stores WHERE approval_status='pending' AND ${cs.sql}`, ...cs.params).n,
      errands: q.get(`SELECT COUNT(*) AS n FROM orders WHERE kind = 'errand' AND status = 'PLACED' AND payment_status = 'pending' AND ${cs.sql}`, ...cs.params).n,
      walletTopups: q.get("SELECT COUNT(*) AS n FROM wallet_topups WHERE status = 'pending'").n,
      regFees: q.get(`SELECT COUNT(*) AS n FROM stores WHERE reg_fee_status='submitted' AND ${cs.sql}`, ...cs.params).n,
      ads: q.get(`SELECT COUNT(*) AS n FROM ad_campaigns WHERE status='submitted' AND ${cs.sql}`, ...cs.params).n,
      couriers: q.get(`SELECT COUNT(*) AS n FROM courier_profiles WHERE approval_status='pending' AND ${cs.sql}`, ...cs.params).n,
      courierDevices: q.get(`SELECT COUNT(*) AS n FROM courier_profiles WHERE pending_device_id IS NOT NULL AND ${cs.sql}`, ...cs.params).n,
      fraud: q.get('SELECT COUNT(*) AS n FROM users WHERE fraud_blocked_at IS NOT NULL').n,
      deposits: q.get("SELECT COUNT(*) AS n FROM store_deposits WHERE kind = 'payment' AND status = 'pending'").n,
      refunds: q.get("SELECT COUNT(*) AS n FROM order_refunds WHERE status IN ('customer_not_received','store_not_received') OR (status = 'due' AND due_at < datetime('now'))").n,
      adjustments: user.role === 'super_admin' ? q.get("SELECT COUNT(*) AS n FROM adjustment_requests WHERE status = 'pending'").n : 0,
      get couriersNav() { return this.couriers + this.courierDevices; },
      get payoutsNav() { return this.deposits + this.refunds; },
      liveOrders: q.get(`SELECT COUNT(*) AS n FROM orders WHERE status IN (${ACTIVE.map(() => '?').join(',')}) AND ${cs.sql}`, ...ACTIVE, ...cs.params).n,
      codLocked: q.all(`SELECT c.user_id, c.city_id FROM courier_profiles c WHERE c.approval_status='approved' AND ${cs.sql.replace('city_id', 'c.city_id')}`, ...cs.params)
        .filter((c) => courierCodLocked(c.user_id, c.city_id).locked).length,
      statements: q.get("SELECT (SELECT COUNT(*) FROM statement_payments WHERE status = 'pending_verification') + (SELECT COUNT(*) FROM statements WHERE status IN ('disputed','pending_review')) AS n").n,
      review: q.get(`SELECT COUNT(*) AS n FROM orders WHERE needs_review = 1 AND ${cs.sql}`, ...cs.params).n,
      complaints: q.get("SELECT COUNT(*) AS n FROM complaints WHERE status IN ('open','investigating','waiting_info')").n + q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'").n,
      support: user.role === 'super_admin' ? q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'").n : q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open' AND desk_staff_id = ?", user.id).n,
      chats: managerWaiting(user),
      aiApprovals: user.role === 'super_admin' ? q.get("SELECT COUNT(*) AS n FROM ai_approvals WHERE status = 'pending'").n + q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE status = 'escalated'").n : 0,
      myTasks: user.role === 'staff' ? q.get("SELECT COUNT(*) AS n FROM staff_tasks WHERE user_id = ? AND status = 'open'", user.id).n : 0,
      staffDevices: user.role === 'super_admin' || user.execDirector ? q.get(`SELECT COUNT(*) AS n FROM staff_device_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' AND u.status = 'active' AND r.user_id != ? ${user.role === 'super_admin' ? '' : 'AND u.exec_director = 0'}`, user.id).n : 0,
    };
  });

  // ---------- Cities ----------
  r.get('/api/admin/cities', P('cities.view'), ({ user }) => {
    const cs = citySql(user, 'c.id');
    return {
      cities: q.all(`SELECT c.*,
        (SELECT COUNT(*) FROM stores s WHERE s.city_id = c.id AND s.approval_status='approved') AS stores_count,
        (SELECT COUNT(*) FROM courier_profiles k WHERE k.city_id = c.id AND k.approval_status='approved') AS couriers_count,
        (SELECT COUNT(*) FROM courier_profiles k WHERE k.city_id = c.id AND k.approval_status='approved' AND k.online = 1) AS online_couriers,
        (SELECT COUNT(*) FROM orders o WHERE o.city_id = c.id) AS orders_count,
        (SELECT COUNT(*) FROM orders o WHERE o.city_id = c.id AND date(o.created_at, '+${config.timezoneOffsetHours} hours') = date('now', '+${config.timezoneOffsetHours} hours')) AS orders_today
        FROM cities c WHERE ${cs.sql} ORDER BY c.sort`, ...cs.params),
    };
  });
  r.patch('/api/admin/cities/:id', P('cities.manage'), ({ user, params, body }) => {
    const id = Number(params.id);
    assertCity(user, id);
    if (!q.get('SELECT 1 FROM cities WHERE id = ?', id)) throw notFound('المدينة غير موجودة');
    const b = parsePartial({
      active: v.bool(), base_fee: v.int({ min: 0, max: 1_000_000 }), per_km: v.int({ min: 0, max: 100_000 }), min_order: v.int({ min: 0, max: 10_000_000 }),
      commission_pct: v.num({ min: 0, max: 60 }), cod_cap: v.int({ min: 0, max: 100_000_000 }), name_ar: v.str({ min: 2, max: 40 }), name_en: v.str({ min: 2, max: 40 }),
    }, body);
    if ('active' in b) b.active = b.active ? 1 : 0;
    // Prices and percentages decide who gets what: only the owner changes them.
    const cur = q.get('SELECT base_fee, per_km, commission_pct, cod_cap FROM cities WHERE id = ?', id);
    if (user.role !== 'super_admin' && ['base_fee', 'per_km', 'commission_pct', 'cod_cap'].some((k) => k in b && Number(b[k]) !== Number(cur[k]))) throw forbidden('تعديل رسوم التوصيل والعمولة للمدير العام فقط');
    const cols = Object.keys(b);
    q.run(`UPDATE cities SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => b[c]), id);
    audit(user, 'city.updated', 'city', id, b);
    return { city: q.get('SELECT * FROM cities WHERE id = ?', id) };
  });

  // ---------- Merchants ----------
  r.get('/api/admin/merchants', P(['merchants.view', 'finance.view']), ({ user, query }) => {
    const cs = citySql(user, 's.city_id');
    const where = [cs.sql, 's.is_system = 0'], params = [...cs.params];
    if (query.status) { where.push('s.approval_status = ?'); params.push(query.status); }
    if (query.vertical) { where.push('s.vertical = ?'); params.push(query.vertical); }
    if (query.fee) { where.push('s.reg_fee_status = ?'); params.push(String(query.fee)); }
    if (query.cityId) { where.push('s.city_id = ?'); params.push(Number(query.cityId)); }
    if (query.q) { where.push('(ar_norm(s.name) LIKE ? OR ar_norm(u.name) LIKE ? OR ar_norm(u.phone) LIKE ?)'); params.push(like(query.q), like(query.q), like(query.q)); }
    const rows = q.all(`SELECT s.*, u.name AS owner_name, u.phone AS owner_phone, c.name_ar AS city_name,
      (SELECT COUNT(*) FROM store_documents d WHERE d.store_id = s.id) AS docs_count,
      (SELECT COUNT(*) FROM store_documents d WHERE d.store_id = s.id AND d.verify_status = 'verified') AS docs_verified,
      (SELECT COUNT(*) FROM orders o WHERE o.store_id = s.id AND o.status='DELIVERED') AS delivered_orders
      FROM stores s JOIN users u ON u.id = s.owner_id JOIN cities c ON c.id = s.city_id WHERE ${where.join(' AND ')} ORDER BY s.approval_status = 'pending' DESC, s.id DESC LIMIT 300`, ...params);
    const countsRows = q.all(`SELECT approval_status, COUNT(*) AS n FROM stores s WHERE ${cs.sql} GROUP BY approval_status`, ...cs.params);
    return { merchants: rows, counts: Object.fromEntries(countsRows.map((x) => [x.approval_status, x.n])) };
  });
  r.get('/api/admin/merchants/:id', P(['merchants.view', 'finance.view']), ({ user, params }) => {
    const s = storeOr404(params.id);
    assertCity(user, s.city_id);
    return {
      store: s,
      owner: q.get('SELECT id, name, phone, email, status, created_at FROM users WHERE id = ?', s.owner_id),
      city: q.get('SELECT id, name_ar, commission_pct FROM cities WHERE id = ?', s.city_id),
      documents: q.all('SELECT * FROM store_documents WHERE store_id = ? ORDER BY id', s.id),
      requiredDocs: REQUIRED_DOCS[s.vertical],
      payable: storeBalance(s.id),
      stats: q.get("SELECT COUNT(*) AS orders, COALESCE(SUM(CASE WHEN status='DELIVERED' THEN total END),0) AS gmv FROM orders WHERE store_id = ?", s.id),
      regFee: feeShape(s),
      discipline: disc.storeDiscipline(s.id),
    };
  });
  // Payment discipline: set the fine, confirm/reject its transfer, waive it (owner), reinstate a removed store (owner).
  r.post('/api/admin/merchants/:id/fine', P('finance.settle'), ({ user, params, body }) => {
    const s = storeOr404(params.id); assertCity(user, s.city_id);
    const b = parse({ amount: v.int({ min: 1, max: 100_000_000 }), note: v.str({ max: 200, optional: true }) }, body);
    const f = disc.setFineAmount(s.id, b.amount, user, b.note || '');
    audit(user, 'store.fine_set', 'store', s.id, { fine: f.id, amount: b.amount });
    return { fine: f, discipline: disc.storeDiscipline(s.id) };
  });
  // «حسابات المنشآت»: search every store, open one account file (statements, payments, invoices, receipts, fines).
  r.get('/api/admin/store-accounts', P('finance.view'), ({ user, query }) => ({ stores: listStoreAccounts(user, { search: String(query.q || ''), vertical: VERTICAL_KEYS.includes(query.vertical) ? query.vertical : '' }) }));
  r.get('/api/admin/store-accounts/:id', P('finance.view'), ({ user, params }) => {
    const s = storeOr404(params.id); assertCity(user, s.city_id);
    return storeAccount(s.id);
  });
  r.post('/api/admin/fines/:id/decide', P('finance.settle'), ({ user, params, body }) => {
    const f0 = q.get('SELECT store_id FROM store_fines WHERE id = ?', Number(params.id));
    if (!f0) throw notFound('الغرامة غير موجودة');
    assertCity(user, storeOr404(f0.store_id).city_id);
    const b = parse({ ok: v.bool(), kind: v.oneOf(['not_received', 'rejected', 'fake'], { optional: true }), note: v.str({ max: 200, optional: true }) }, body);
    const fake = !b.ok && b.kind === 'fake';
    const ref0 = q.get('SELECT reference FROM store_fines WHERE id = ?', Number(params.id))?.reference;
    const f = disc.decideFine(Number(params.id), b.ok, user, fake ? `⛔ إيصال مزيف${b.note ? ` — ${b.note}` : ''}` : (b.note || ''), fake ? 'rejected' : (b.kind || 'not_received'));
    if (fake) fraud.strike(storeOr404(f0.store_id).owner_id, 'fake_receipt', `غرامة #${f.id} — رقم العملية ${ref0 || '—'}`, { reportedBy: user.id });
    audit(user, b.ok ? 'store.fine_paid' : 'store.fine_rejected', 'store', f.store_id, { fine: f.id, amount: f.amount });
    return { fine: f, discipline: disc.storeDiscipline(f.store_id) };
  });
  r.post('/api/admin/merchants/:id/fine/waive', P('finance.settle'), ({ user, params, body }) => {
    if (user.role !== 'super_admin') throw forbidden('الإعفاء من الغرامة للمدير العام فقط');
    const s = storeOr404(params.id);
    const b = parse({ note: v.str({ max: 200, optional: true }) }, body);
    disc.waiveFine(s.id, user, b.note || '');
    audit(user, 'store.fine_waived', 'store', s.id, {});
    return { discipline: disc.storeDiscipline(s.id) };
  });
  r.post('/api/admin/merchants/:id/reinstate', P('merchants.approve'), ({ user, params }) => {
    if (user.role !== 'super_admin') throw forbidden('إعادة تفعيل منشأة موقوفة نهائياً للمدير العام فقط');
    const s = storeOr404(params.id);
    const d = disc.reinstateStore(s.id, user);
    audit(user, 'store.reinstated', 'store', s.id, {});
    return { discipline: d };
  });
  // ⭐ points and invites: owner settings + what the programme costs.
  r.get('/api/admin/loyalty', P('content.view'), () => ({
    config: loyaltyConfig(),
    stats: {
      earned: q.get('SELECT COALESCE(SUM(points),0) AS n FROM loyalty_points').n,
      spent: q.get("SELECT COALESCE(SUM(points_used),0) AS n FROM orders WHERE status NOT IN ('CANCELLED','REJECTED','DELIVERY_FAILED')").n,
      invited: q.get('SELECT COUNT(*) AS n FROM users WHERE referred_by IS NOT NULL').n,
      favorites: q.get('SELECT COUNT(*) AS n FROM favorites').n,
    },
  }));
  r.put('/api/admin/loyalty', P('content.manage'), requireFreshAuth, ({ user, body }) => {
    const b = parse({ enabled: v.bool(), earnPer1000: v.int({ min: 0, max: 100 }), pointValue: v.int({ min: 1, max: 10000 }), minRedeem: v.int({ min: 0, max: 100000 }),
      referralEnabled: v.bool(), welcomePoints: v.int({ min: 0, max: 100000 }), inviterPoints: v.int({ min: 0, max: 100000 }) }, body);
    setSetting('loyalty_config', b);
    audit(user, 'loyalty.config', 'settings', null, b);
    return { config: loyaltyConfig() };
  });

  // «وصّل لي»: trips waiting for finance to match the customer's transfer with ZOL FOOD's account.
  r.get('/api/admin/errands', P('finance.view'), ({ user }) => {
    const cs = citySql(user, 'o.city_id');
    const rows = q.all(`SELECT o.*, u.name AS customer_name, u.phone AS customer_phone, c.name_ar AS city FROM orders o JOIN users u ON u.id = o.customer_id JOIN cities c ON c.id = o.city_id
      WHERE o.kind = 'errand' AND ${cs.sql} ORDER BY (o.status = 'PLACED' AND o.payment_status = 'pending') DESC, o.id DESC LIMIT 200`, ...cs.params);
    return { errands: rows, config: errandConfig() };
  });
  r.post('/api/admin/errands/:id/decide', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ action: v.oneOf(['confirm', 'reject']), reason: v.str({ max: 200, optional: true }), fake: v.bool({ optional: true }) }, body);
    const o0 = q.get('SELECT * FROM orders WHERE id = ?', Number(params.id));
    if (o0) assertCity(user, o0.city_id);
    const o = decideErrand(o0, user, b.action === 'confirm', b.fake ? `⛔ إيصال مزيف / التحويل ما وصل${b.reason ? ` — ${b.reason}` : ''}` : (b.reason || ''));
    if (b.action === 'reject' && b.fake) fraud.strike(o0.customer_id, 'fake_receipt', `مشوار ${o0.code} — رقم العملية ${o0.payment_ref || '—'}`, { reportedBy: user.id });
    audit(user, `errand.${b.action}`, 'order', o.id, { code: o.code, fee: o.total, ref: o.payment_ref, reason: b.reason || null });
    return { order: o };
  });
  // ---------- «محفظتي»: customer wallet top-ups (lib/wallet.js) ----------
  r.get('/api/admin/wallet', P('finance.view'), () => topupsBoard());
  r.post('/api/admin/wallet/topups/:id/decide', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ action: v.oneOf(['approve', 'reject']), reason: v.str({ max: 200, optional: true }), fake: v.bool({ optional: true }) }, body);
    const t0 = getTopup(Number(params.id));
    const t = decideTopup(Number(params.id), user, b.action === 'approve', b.fake ? `⛔ إيصال مزيف / التحويل ما وصل${b.reason ? ` — ${b.reason}` : ''}` : (b.reason || ''));
    if (b.action === 'reject' && b.fake && t0) fraud.strike(q.get('SELECT * FROM users WHERE id = ?', t0.user_id), 'fake_receipt', `شحن محفظة #${t0.id} — رقم العملية ${t0.pay_ref}`, { reportedBy: user.id });
    audit(user, `wallet.topup_${b.action}`, 'wallet_topup', t.id, { amount: t.amount, ref: t.pay_ref, customer: t.user_id, reason: b.reason || null });
    return { topup: t };
  });
  // Turning the wallet on and the account customers transfer to: the owner only (money comes into ZOL FOOD's account).
  r.put('/api/admin/wallet/config', superOnly, ({ user, body }) => {
    const b = parse({ enabled: v.bool({ optional: true }), bankName: v.str({ max: 60, optional: true }), accountNo: v.str({ max: 40, optional: true }), accountName: v.str({ max: 80, optional: true }),
      presets: v.arr(v.int({ min: 1000, max: 10_000_000 }), { min: 1, max: 6, optional: true }), min: v.int({ min: 1000, max: 10_000_000, optional: true }) }, body);
    const c = setWalletConfig(b);
    audit(user, 'wallet.config', 'settings', null, { enabled: c.switchedOn, bank: c.bank?.name || null, presets: c.presets, min: c.min });
    return { config: c };
  });
  // A wallet order that failed to deliver: once the review is done, finance returns the reserved amount to the wallet.
  r.post('/api/admin/orders/:id/wallet-release', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ reason: v.str({ min: 2, max: 200 }) }, body);
    const o = q.get('SELECT * FROM orders WHERE id = ?', Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    if (o.paid_by !== 'wallet') throw bad('الطلب ده ما مدفوع من المحفظة');
    if (!['DELIVERY_FAILED', 'CANCELLED', 'REJECTED'].includes(o.status)) throw conflict('الإرجاع للمحفظة بعد فشل التوصيل أو الإلغاء فقط');
    if (orderHold(o.id) <= 0) throw conflict('المبلغ رجع للمحفظة مسبقاً');
    releaseHold(o, user.id, b.reason);
    audit(user, 'wallet.order_released', 'order', o.id, { code: o.code, total: o.total, reason: b.reason });
    return { ok: true, held: orderHold(o.id) };
  });

  r.put('/api/admin/errands/config', P('content.manage'), ({ user, body }) => {
    const b = parse({ enabled: v.bool(), minFee: v.int({ min: 0, max: 10_000_000 }) }, body);
    setSetting('errands_enabled', b.enabled); setSetting('errands_min_fee', b.minFee);
    audit(user, 'errand.config', 'settings', null, b);
    return { config: errandConfig() };
  });
  // Registration fee decision for a store: confirm the transfer arrived in Tawseela's account, reject the receipt, or waive.
  r.post('/api/admin/merchants/:id/reg-fee', P(['finance.settle', 'merchants.approve']), ({ user, params, body }) => {
    const b = parse({ action: v.oneOf(['confirm', 'reject', 'waive']), note: v.str({ max: 200, optional: true }), fake: v.bool({ optional: true }) }, body);
    const s0 = storeOr404(params.id);
    const fakeFee = b.action === 'reject' && b.fake;
    if (fakeFee) b.note = `⛔ إيصال مزيف${b.note ? ` — ${b.note}` : ''}`;
    assertCity(user, s0.city_id);
    if (b.action === 'waive' && user.role !== 'super_admin') throw forbidden('إعفاء المنشأة من الرسوم للمدير العام فقط');
    const s = decideFee(s0.id, b.action, user.id, b.note || '');
    if (fakeFee) fraud.strike(s0.owner_id, 'fake_receipt', `رسوم التسجيل — رقم العملية ${s0.reg_fee_ref || '—'}`, { reportedBy: user.id });
    audit(user, `merchant.reg_fee_${b.action}`, 'store', s.id, { amount: s0.reg_fee_amount, ref: s0.reg_fee_ref, note: b.note || null });
    const msg = { confirm: ['تم تأكيد رسوم التسجيل ✅', 'استلمنا رسوم تسجيل منشأتك، وطلبك الآن في مرحلة المراجعة النهائية'],
      reject: ['إيصال رسوم التسجيل مرفوض', `السبب: ${b.note || ''} — ارفع إيصالاً صحيحاً من صفحة حالة الطلب`],
      waive: ['تم إعفاؤك من رسوم التسجيل', 'طلبك الآن في مرحلة المراجعة النهائية'] }[b.action];
    notify(s.owner_id, msg[0], msg[1], '#/');
    publish('admin', 'badges', {});
    return { store: s, regFee: feeShape(s) };
  });

  // ---- Registration fee settings and coupons (owner) ----
  const ownerOnly = (ctx) => { if (ctx.user?.role !== 'super_admin') throw forbidden('هذه الإعدادات للمدير العام فقط'); };
  r.get('/api/admin/reg-fee', P(['finance.view', 'merchants.view']), () => ({
    ...regFeeConfig(), statusAr: FEE_STATUS_AR,
    counts: q.all('SELECT reg_fee_status AS status, COUNT(*) AS n FROM stores GROUP BY reg_fee_status'),
    collected: q.get("SELECT COALESCE(SUM(reg_fee_amount),0) AS total, COUNT(*) AS n FROM stores WHERE reg_fee_status = 'paid'"),
  }));
  r.put('/api/admin/reg-fee', P('content.manage'), ownerOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse({ fee: v.int({ min: 0, max: 100_000_000 }), bankName: v.oneOf(['بنكك', 'فوري'], { optional: true }), accountNo: v.str({ max: 30, optional: true, pattern: /^[0-9 -]*$/ }), accountName: v.str({ max: 80, optional: true }) }, body);
    if (b.accountNo && String(b.accountNo).replace(/\D/g, '').length < 6) throw bad('رقم الحساب قصير — اكتبه كاملاً كما في تطبيق البنك');
    if (b.fee > 0 && !String(b.accountNo || '').replace(/\D/g, '')) throw bad('أضف حساب زول فود البنكي اللي المنشآت بتحوّل له الرسوم');
    if (b.accountNo && (!b.accountName || b.accountName.trim().length < 5)) throw bad('اكتب اسم صاحب الحساب كاملاً');
    const before = regFeeConfig();
    const c = setRegFeeConfig({ fee: b.fee, bankName: (b.bankName || 'بنكك').trim(), accountNo: b.accountNo || '', accountName: (b.accountName || '').trim() });
    audit(user, 'settings.reg_fee', 'setting', null, { before: { fee: before.fee, account: before.bank ? `${before.bank.name} …${before.bank.accountNo.slice(-4)}` : null }, after: { fee: c.fee, account: c.bank ? `${c.bank.name} …${c.bank.accountNo.slice(-4)}` : null } });
    if ((before.bank?.accountNo || '') !== (c.bank?.accountNo || '') || (before.bank?.name || '') !== (c.bank?.name || '')) {
      // The one account all of ZOL FOOD's money goes to: any change is loud (owner by e-mail too, and the finance team).
      import('../lib/authlog.js').then((a) => a.alertOwner('تغيير حساب زول فود البنكي الموحّد', `من ${before.bank ? `${before.bank.name} …${before.bank.accountNo.slice(-4)}` : '—'} إلى ${c.bank ? `${c.bank.name} …${c.bank.accountNo.slice(-4)} باسم ${c.bank.accountName}` : '—'}`)).catch(() => {});
      for (const f of financeStaff()) notify(f.id, '🏦 تغيّر حساب زول فود البنكي', c.bank ? `${c.bank.name} — ${c.bank.accountNo} (${c.bank.accountName})` : 'تمت إزالة الحساب', '#/payouts');
    }
    return c;
  });
  r.get('/api/admin/reg-coupons', P(['finance.view', 'merchants.view']), () => ({ coupons: listCoupons() }));
  const couponShape = {
    discountPct: v.int({ min: 1, max: 100, optional: true }),
    startsAt: v.str({ max: 10, optional: true, pattern: /^(\d{4}-\d{2}-\d{2})?$/ }), endsAt: v.str({ max: 10, optional: true, pattern: /^(\d{4}-\d{2}-\d{2})?$/ }),
    maxUses: v.int({ min: 0, max: 100000, optional: true }), note: v.str({ max: 120, optional: true }), active: v.bool({ optional: true }),
  };
  r.post('/api/admin/reg-coupons', P('content.manage'), ownerOnly, ({ user, body }) => {
    const b = parse({ code: v.str({ min: 3, max: 30 }), ...couponShape }, body);
    const c = createCoupon(b, user.id);
    audit(user, 'reg_coupon.created', 'reg_coupon', c.id, { code: c.code, discountPct: c.discount_pct, startsAt: c.starts_at, endsAt: c.ends_at, maxUses: c.max_uses });
    return { coupon: c };
  });
  r.patch('/api/admin/reg-coupons/:id', P('content.manage'), ownerOnly, ({ user, params, body }) => {
    const b = parsePartial(couponShape, body);
    const c = updateCoupon(Number(params.id), b);
    audit(user, 'reg_coupon.updated', 'reg_coupon', c.id, b);
    return { coupon: c };
  });
  // ---- Statistics («الإحصاء») + WhatsApp monthly counter (owner only) ----
  r.get('/api/admin/stats', superOnly, ({ query }) => ({
    ...statsReport({ period: ['today', '7d', '30d', 'month', 'all'].includes(query.period) ? query.period : '30d', excludeDemo: query.demo !== '1' }),
    whatsapp: waUsage(/^\d{4}-\d{2}$/.test(query.month || '') ? query.month : undefined),
  }));

  // ---- Promotions: packages, slots, pay-on-results ----
  r.get('/api/admin/ads', P('content.view'), ({ user, query }) => {
    const cs = citySql(user, 'a.city_id');
    const status = query.status || 'submitted';
    const where = status === 'all' ? '1=1' : status === 'live' ? "a.status IN ('active','scheduled','paused')" : 'a.status = ?';
    const rows = status === 'sponsors' ? [] : q.all(`SELECT a.*, s.name AS store_name, s.vertical FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE ${where} AND ${cs.sql} ORDER BY a.id DESC LIMIT 200`,
      ...(['all', 'live'].includes(status) ? [] : [status]), ...cs.params);
    return { config: ads.adsConfig(), launch: ads.launchOffer(), bank: ads.adsBank(), summary: ads.adsSummary(), campaigns: rows.map((a) => ({ ...ads.shape(a), cityName: cityName0(a.city_id), vertical: a.vertical, packageAr: a.kind === 'badge' ? `🛡️ ${ads.wordsFor(a.vertical).badge}` : ads.shape(a).packageAr })),
      packages: ads.PACKAGES, placements: ads.PLACEMENTS, statusAr: ads.STATUS_AR, sponsors: user.role === 'super_admin' || status === 'sponsors' ? ads.listSponsors() : [] };
  });
  // Sponsors: advertisers that are not stores (telecoms, banks, wallets, airlines…) — a contract the owner records here.
  const sponsorShape = {
    advertiser: v.str({ min: 2, max: 60 }), contact: v.str({ max: 80, optional: true }), cityId: v.int({ min: 1, optional: true }), placement: v.oneOf(['banner', 'banner_mid']),
    title: v.str({ min: 2, max: 40 }), subtitle: v.str({ max: 70, optional: true }), link: v.str({ max: 300, optional: true }), theme: v.str({ max: 20, optional: true }),
    startsAt: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/ }), endsAt: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/ }), amount: v.int({ min: 0, max: 10_000_000_000, optional: true }),
    payRef: v.str({ max: 40, optional: true }), imageDataUrl: v.str({ max: 8_000_000, optional: true }), status: v.oneOf(['active', 'paused', 'cancelled'], { optional: true }), note: v.str({ max: 200, optional: true }),
  };
  const sponsorInput = (b) => ({ advertiser: b.advertiser, contact: b.contact, city_id: b.cityId || null, placement: b.placement, title: b.title, subtitle: b.subtitle, link: b.link || '', theme: b.theme,
    starts_at: b.startsAt, ends_at: b.endsAt, amount: b.amount || 0, pay_ref: b.payRef ? b.payRef.trim() : null, status: b.status, note: b.note,
    ...(b.imageDataUrl ? { image: saveDataUrl(b.imageDataUrl, { visibility: 'public', field: 'imageDataUrl' }).url } : {}) });
  r.post('/api/admin/sponsors', P('content.manage'), ownerOnly, ({ user, body }) => {
    const b = parse(sponsorShape, body);
    const x = ads.saveSponsor(sponsorInput(b), user.id);
    audit(user, 'ads.sponsor_created', 'sponsor_ad', x.id, { advertiser: x.advertiser, amount: x.amount, from: x.starts_at, to: x.ends_at });
    return { sponsor: x };
  });
  r.put('/api/admin/sponsors/:id', P('content.manage'), ownerOnly, ({ user, params, body }) => {
    const b = parse(sponsorShape, body);
    const x = ads.saveSponsor(sponsorInput(b), user.id, Number(params.id));
    audit(user, 'ads.sponsor_updated', 'sponsor_ad', x.id, { advertiser: x.advertiser, amount: x.amount, status: x.status });
    return { sponsor: x };
  });
  const cityName0 = (id) => q.get('SELECT name_ar FROM cities WHERE id = ?', id)?.name_ar || '';
  r.put('/api/admin/ads/config', P('content.manage'), ownerOnly, requireFreshAuth, ({ user, body }) => {
    const usd0 = v.num({ min: 0.5, max: 10_000, optional: true });
    const sdg0 = v.int({ min: 100, max: 1_000_000_000, optional: true }); // pound prices
    const cap = (max) => v.obj({ capacity: v.int({ min: 1, max, optional: true }) }, { optional: true });
    const b = parse({
      enabled: v.bool({ optional: true }), maxWeeks: v.int({ min: 1, max: 52, optional: true }), positionStep: v.int({ min: 0, max: 30, optional: true }),
      launch: v.obj({ pct: v.int({ min: 0, max: 90, optional: true }), days: v.int({ min: 1, max: 120, optional: true }), restart: v.bool({ optional: true }) }, { optional: true }),
      rate: v.int({ min: 100, max: 1_000_000, optional: true }), round: v.int({ min: 100, max: 100_000, optional: true }),
      usd: v.obj({
        packages: v.obj({ silver: usd0, gold: usd0, platinum: usd0 }, { optional: true }),
        slots: v.obj({ banner: usd0, banner_mid: usd0, home_featured: usd0, section_top: usd0 }, { optional: true }),
        badge: usd0,
      }, { optional: true }),
      sdg: v.obj({
        packages: v.obj({ silver: sdg0, gold: sdg0, platinum: sdg0 }, { optional: true }),
        slots: v.obj({ banner: sdg0, banner_mid: sdg0, home_featured: sdg0, section_top: sdg0 }, { optional: true }),
        badge: sdg0,
      }, { optional: true }),
      subscription: v.obj({ monthOff: v.int({ min: 0, max: 60, optional: true }), m3Off: v.int({ min: 0, max: 60, optional: true }), m6Off: v.int({ min: 0, max: 60, optional: true }),
        renewDays: v.int({ min: 1, max: 14, optional: true }), graceDays: v.int({ min: 1, max: 14, optional: true }) }, { optional: true }),
      payday: v.obj({ on: v.bool({ optional: true }), days: v.int({ min: 1, max: 15, optional: true }), pct: v.int({ min: 0, max: 200, optional: true }) }, { optional: true }),
      seasons: v.arr(v.obj({ id: v.str({ max: 30, optional: true }), name: v.str({ min: 2, max: 30 }), from: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/ }), to: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/ }),
        pct: v.int({ min: 0, max: 200 }), on: v.bool({ optional: true }) }), { max: 30, optional: true }),
      slots: v.obj({ banner: cap(12), banner_mid: cap(12), home_featured: cap(20), section_top: cap(10) }, { optional: true }),
      performance: v.obj({ enabled: v.bool({ optional: true }), pct: v.num({ min: 0.5, max: 30, optional: true }), autoApprove: v.bool({ optional: true }), homeMax: v.int({ min: 1, max: 20, optional: true }) }, { optional: true }),
      cityFactors: (val) => val ?? null,
    }, body);
    if (!Array.isArray(body?.seasons)) delete b.seasons; // an omitted list keeps the saved seasons (the validator turns «missing» into [])
    if (b.cityFactors && (typeof b.cityFactors !== 'object' || Object.entries(b.cityFactors).some(([k, f]) => !/^\d+$/.test(k) || !(Number(f) >= 0.2 && Number(f) <= 5)))) throw bad('معامل سعر المدينة بين 0.2 و 5');
    if (b.enabled && !ads.adsBank()) throw bad('أضف حساب زول فود البنكي أولاً من صفحة «رسوم التسجيل والأكواد» — المتاجر بتحوّل له قيمة الإعلان');
    const before = ads.adsConfig();
    const c = ads.setAdsConfig(b);
    audit(user, 'settings.ads', 'setting', null, { before: { enabled: before.enabled, rate: before.rate, usd: before.usd, performance: before.performance }, after: { enabled: c.enabled, rate: c.rate, usd: c.usd, packages: c.packages, slots: c.slots, performance: c.performance, cityFactors: c.cityFactors } });
    return { config: c };
  });
  r.post('/api/admin/ads/:id/decide', P('content.manage'), ({ user, params, body }) => {
    const b = parse({ action: v.oneOf(['approve', 'reject', 'free', 'pause', 'resume', 'cancel']), note: v.str({ max: 200, optional: true }), fake: v.bool({ optional: true }) }, body);
    const a0 = q.get('SELECT * FROM ad_campaigns WHERE id = ?', Number(params.id));
    if (!a0) throw notFound('الحملة غير موجودة');
    const fakeAd = b.action === 'reject' && b.fake && a0.status === 'submitted';
    if (fakeAd) b.note = `⛔ إيصال مزيف${b.note ? ` — ${b.note}` : ''}`;
    assertCity(user, a0.city_id);
    if (['free', 'cancel'].includes(b.action) && user.role !== 'super_admin') throw forbidden('هذا الإجراء للمدير العام فقط');
    const a = ads.decideCampaign(a0.id, b.action, user.id, b.note || '');
    if (fakeAd) fraud.strike(q.get('SELECT owner_id FROM stores WHERE id = ?', a0.store_id).owner_id, 'fake_receipt', `ترويج #${a0.id} — رقم العملية ${a0.pay_ref || '—'}`, { reportedBy: user.id });
    audit(user, `ads.${b.action}`, 'ad_campaign', a.id, { store: a.storeName, price: a0.price, ref: a0.pay_ref, note: b.note || null });
    const owner = q.get('SELECT owner_id FROM stores WHERE id = ?', a0.store_id).owner_id;
    const msg = { approve: ['تم تفعيل حملتك 📣', a.status === 'active' ? 'حملتك ظاهرة للعملاء الآن' : `تبدأ حملتك يوم ${a.startsAt}`], free: ['تم تفعيل حملتك مجاناً 🎁', 'هدية من زول فود'],
      reject: ['طلب الترويج مرفوض', `السبب: ${b.note || ''}`], pause: ['تم إيقاف حملتك مؤقتاً', b.note || ''], resume: ['تم استئناف حملتك', ''], cancel: ['تم إلغاء حملتك', b.note || ''] }[b.action];
    notify(owner, msg[0], msg[1], '#/promote');
    if (['approve', 'free'].includes(b.action)) ads.adsHousekeeping(); // platinum notification goes out right away when due
    publish('admin', 'badges', {});
    return { campaign: a };
  });

  r.post('/api/admin/merchants/:id/documents/:docId', P('merchants.approve'), ({ user, params, body }) => {
    const s = storeOr404(params.id);
    assertCity(user, s.city_id);
    const b = parse({ status: v.oneOf(['verified', 'invalid', 'pending']), note: v.str({ max: 200, optional: true }) }, body);
    const r2 = q.run('UPDATE store_documents SET verify_status = ?, note = ? WHERE id = ? AND store_id = ?', b.status, b.note || null, Number(params.docId), s.id);
    if (!r2.changes) throw notFound('المستند غير موجود');
    audit(user, 'merchant.document_' + b.status, 'store', s.id, { docId: Number(params.docId), note: b.note });
    return { documents: q.all('SELECT * FROM store_documents WHERE store_id = ?', s.id) };
  });
  r.post('/api/admin/merchants/:id/approve', P('merchants.approve'), ({ user, params }) => {
    assertCity(user, storeOr404(params.id).city_id);
    return { store: approveStore(user, params.id) };
  });
  const merchantDecision = (kind) => ({ user, params, body }) => {
    const s = storeOr404(params.id);
    assertCity(user, s.city_id);
    const b = parse({ reason: v.str({ min: kind === 'reactivated' ? 0 : 3, max: 300, optional: kind === 'reactivated' }) }, body);
    return { store: decideStore(user, s.id, kind, b.reason) };
  };
  r.post('/api/admin/merchants/:id/reject', P('merchants.approve'), merchantDecision('rejected'));
  r.post('/api/admin/merchants/:id/suspend', P('merchants.approve'), merchantDecision('suspended'));
  r.post('/api/admin/merchants/:id/reactivate', P('merchants.approve'), merchantDecision('reactivated'));
  r.patch('/api/admin/merchants/:id', P('merchants.approve'), ({ user, params, body }) => {
    const s = storeOr404(params.id);
    assertCity(user, s.city_id);
    const b = parsePartial({
      name: v.str({ min: 2, max: 80 }), description: v.str({ max: 300, optional: true }), address: v.str({ min: 3, max: 200 }),
      commission_pct: v.num({ min: 0, max: 60, optional: true }), featured: v.bool(), free_delivery: v.bool(), promo_text: v.str({ max: 60, optional: true }),
      tags: v.str({ max: 200, optional: true }), op_status: v.oneOf(['open', 'busy', 'closed']), logo: v.str({ max: 300, optional: true }), cover: v.str({ max: 300, optional: true }),
      prep_minutes: v.int({ min: 5, max: 120 }), min_order: v.int({ min: 0, max: 1_000_000 }),
    }, body);
    for (const k of ['featured', 'free_delivery']) if (k in b) b[k] = b[k] ? 1 : 0;
    if ('commission_pct' in b && user.role !== 'super_admin' && Number(b.commission_pct ?? -1) !== Number(s.commission_pct ?? -1)) throw forbidden('تعديل عمولة المتجر للمدير العام فقط');
    const cols = Object.keys(b);
    q.run(`UPDATE stores SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => b[c]), s.id);
    audit(user, 'merchant.updated', 'store', s.id, b);
    return { store: storeOr404(s.id) };
  });

  // Catalog moderation for any store
  r.get('/api/admin/merchants/:id/catalog', P('content.view'), ({ user, params }) => {
    const s = storeOr404(params.id);
    assertCity(user, s.city_id);
    return catalogOf(s.id);
  });
  r.get('/api/admin/products', P('content.view'), ({ user, query }) => {
    const cs = citySql(user, 's.city_id');
    const where = [cs.sql], params = [...cs.params];
    if (query.q) { where.push('(ar_norm(p.name) LIKE ? OR ar_norm(s.name) LIKE ?)'); params.push(like(query.q), like(query.q)); }
    if (query.storeId) { where.push('p.store_id = ?'); params.push(Number(query.storeId)); }
    if (query.vertical) { where.push('s.vertical = ?'); params.push(query.vertical); }
    if (query.stock === 'out') where.push('p.in_stock = 0');
    if (query.featured === '1') where.push('p.featured = 1');
    return {
      products: q.all(`SELECT p.*, s.name AS store_name, s.vertical, c.name AS category_name FROM products p JOIN stores s ON s.id = p.store_id
        LEFT JOIN categories c ON c.id = p.category_id WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT 300`, ...params),
    };
  });
  r.put('/api/admin/products/:id', P('content.manage'), ({ user, params, body }) => {
    const p = q.get('SELECT * FROM products WHERE id = ?', Number(params.id));
    if (!p) throw notFound('المنتج غير موجود');
    const s = storeOr404(p.store_id);
    assertCity(user, s.city_id);
    const b = parse({
      category_id: v.int({ min: 1, optional: true }), name: v.str({ min: 2, max: 100 }), description: v.str({ max: 400, optional: true }),
      price: v.int({ min: 0, max: 10_000_000 }), image: v.str({ max: 300, optional: true }), unit_label: v.str({ max: 40, optional: true }),
      stock_qty: v.int({ min: 0, max: 1_000_000, optional: true }), in_stock: v.bool(), featured: v.bool({ optional: true }),
      requires_rx: v.bool({ optional: true }), active: v.bool({ optional: true }), sort: v.int({ min: 0, max: 10000, optional: true }),
    }, { ...p, ...body, in_stock: body.in_stock ?? !!p.in_stock });
    saveProduct(s, b, p.id);
    if (Array.isArray(body.modifierGroups)) replaceModifiers(p.id, body.modifierGroups);
    audit(user, 'product.moderated', 'product', p.id, { price: b.price, in_stock: b.in_stock, active: b.active, featured: b.featured });
    return { product: q.get('SELECT * FROM products WHERE id = ?', p.id) };
  });

  // ---------- Couriers ----------
  r.get('/api/admin/couriers', P('couriers.view'), ({ user, query }) => {
    const cs = citySql(user, 'c.city_id');
    const where = [cs.sql], params = [...cs.params];
    if (query.status === 'devices') where.push('c.pending_device_id IS NOT NULL');
    else if (query.status) { where.push('c.approval_status = ?'); params.push(query.status); }
    if (query.cityId) { where.push('c.city_id = ?'); params.push(Number(query.cityId)); }
    if (query.online === '1') where.push('c.shift_id IS NOT NULL');
    if (query.q) { where.push('(ar_norm(u.name) LIKE ? OR ar_norm(u.phone) LIKE ? OR ar_norm(c.plate) LIKE ?)'); params.push(like(query.q), like(query.q), like(query.q)); }
    const rows = q.all(`SELECT c.*, u.name, u.phone, u.created_at, ci.name_ar AS city_name,
      (SELECT COUNT(*) FROM orders o WHERE o.courier_id = c.user_id AND o.status='DELIVERED') AS trips
      FROM courier_profiles c JOIN users u ON u.id = c.user_id JOIN cities ci ON ci.id = c.city_id WHERE ${where.join(' AND ')} ORDER BY c.approval_status = 'pending' DESC, u.id DESC LIMIT 300`, ...params);
    const countsRows = q.all(`SELECT approval_status, COUNT(*) AS n FROM courier_profiles c WHERE ${cs.sql} GROUP BY approval_status`, ...cs.params);
    const cur = (id) => q.get("SELECT id, code, status FROM orders WHERE courier_id = ? AND status IN ('PREPARING','READY_FOR_PICKUP','PICKED_UP','ON_THE_WAY') LIMIT 1", id);
    const devices = q.get(`SELECT COUNT(*) AS n FROM courier_profiles c WHERE c.pending_device_id IS NOT NULL AND ${cs.sql}`, ...cs.params).n;
    return { couriers: rows.map(({ device_id: _d, pending_device_id: pd, ...c }) => ({ ...c, devicePending: !!pd, deviceBound: !!_d, position: courierPosition(c.user_id), earnings: courierEarnings(c.user_id), eligibility: courierEligibility(c.user_id), current: cur(c.user_id),
      shift: c.shift_id ? q.get('SELECT started_at FROM courier_shifts WHERE id = ?', c.shift_id) : null })), gpsMaxAgeSec: gpsMaxAgeSec(), counts: { ...Object.fromEntries(countsRows.map((x) => [x.approval_status, x.n])), devices } };
  });
  r.get('/api/admin/couriers/:id', P('couriers.view'), ({ user, params }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const { device_id: dv, pending_device_id: pd, ...safe } = c;
    return { courier: { ...safe, deviceBound: !!dv, devicePending: !!pd, position: courierPosition(c.user_id), city: q.get('SELECT name_ar FROM cities WHERE id = ?', c.city_id).name_ar } };
  });
  const courierDecision = (kind) => ({ user, params, body }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const needsReason = kind === 'rejected' || kind === 'suspended';
    const b = parse({ reason: v.str({ min: needsReason ? 3 : 0, max: 300, optional: !needsReason }) }, body);
    decideCourier(user, c.user_id, kind, b.reason);
    return { courier: courierOr404(c.user_id) };
  };
  r.post('/api/admin/couriers/:id/approve', P('couriers.approve'), courierDecision('approved'));
  r.post('/api/admin/couriers/:id/reject', P('couriers.approve'), courierDecision('rejected'));
  r.post('/api/admin/couriers/:id/suspend', P('couriers.approve'), courierDecision('suspended'));
  r.post('/api/admin/couriers/:id/reactivate', P('couriers.approve'), courierDecision('reactivated'));
  // One phone per courier: approve a move to the phone they asked from (the old phone is signed out), refuse it, or unlink the
  // phone so the next sign-in becomes theirs (lost or broken phone).
  r.post('/api/admin/couriers/:id/device/:act', P('couriers.approve'), ({ user, params }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const act = params.act;
    if (act === 'approve') {
      if (!c.pending_device_id) throw bad('ما في طلب جهاز جديد للمندوب ده');
      q.run("UPDATE courier_profiles SET device_id = pending_device_id, device_bound_at = datetime('now'), pending_device_id = NULL, pending_device_at = NULL, pending_device_ua = NULL WHERE user_id = ?", c.user_id);
      notify(c.user_id, '✅ وافقت الإدارة على جهازك الجديد', 'سجّل دخولك من الجهاز الجديد. الجهاز القديم اتقفل', '#/');
    } else if (act === 'reject') {
      if (!c.pending_device_id) throw bad('ما في طلب جهاز جديد للمندوب ده');
      q.run('UPDATE courier_profiles SET pending_device_id = NULL, pending_device_at = NULL, pending_device_ua = NULL WHERE user_id = ?', c.user_id);
      notify(c.user_id, '⛔ رفضت الإدارة الدخول من جهاز جديد', 'حسابك باقي في جهازك الحالي بس. لو ما إنت اللي حاولت غيّر كلمة السر', '#/account');
    } else if (act === 'unlink') {
      q.run('UPDATE courier_profiles SET device_id = NULL, device_bound_at = NULL, pending_device_id = NULL, pending_device_at = NULL, pending_device_ua = NULL WHERE user_id = ?', c.user_id);
      q.run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', c.user_id);
    } else throw notFound();
    if (act !== 'reject') {
      closeUserStreams(c.user_id);
      q.run('DELETE FROM push_subscriptions WHERE user_id = ?', c.user_id); // offers stop ringing on the old phone
    }
    audit(user, `courier.device_${act}`, 'courier', c.user_id, {});
    publish('admin', 'badges', {});
    const { device_id: dv, pending_device_id: pd, ...safe } = courierOr404(c.user_id);
    return { courier: { ...safe, deviceBound: !!dv, devicePending: !!pd } };
  });

  // ---------- Finance ----------
  r.get('/api/admin/finance/couriers', P('finance.view'), ({ user, query }) => {
    const cs = citySql(user, 'c.city_id');
    const where = [cs.sql, "c.approval_status IN ('approved','suspended')"], params = [...cs.params];
    if (query.cityId) { where.push('c.city_id = ?'); params.push(Number(query.cityId)); }
    if (query.q) { where.push('(ar_norm(u.name) LIKE ? OR ar_norm(u.phone) LIKE ?)'); params.push(like(query.q), like(query.q)); }
    const rows = q.all(`SELECT c.user_id, c.city_id, c.online, c.approval_status, u.name, u.phone, ci.name_ar AS city_name, ci.cod_cap,
      (SELECT COUNT(*) FROM orders o WHERE o.courier_id = c.user_id AND o.status='DELIVERED' AND o.settlement_id IS NULL) AS unsettled_trips
      FROM courier_profiles c JOIN users u ON u.id = c.user_id JOIN cities ci ON ci.id = c.city_id WHERE ${where.join(' AND ')} ORDER BY u.name`, ...params);
    const list = rows.map((c) => { const pos = courierPosition(c.user_id); return { ...c, ...pos, codLocked: pos.cashHeld >= c.cod_cap }; });
    const filtered = query.filter === 'owes' ? list.filter((c) => c.net > 0) : query.filter === 'owed' ? list.filter((c) => c.net < 0) : query.filter === 'locked' ? list.filter((c) => c.codLocked) : list;
    return {
      couriers: filtered.sort((a, b) => Math.abs(b.net) - Math.abs(a.net)),
      totals: {
        cashHeld: list.reduce((s, c) => s + c.cashHeld, 0), earningsOwed: list.reduce((s, c) => s + c.earningsOwed, 0),
        couriersOwe: list.filter((c) => c.net > 0).reduce((s, c) => s + c.net, 0), platformOwes: -list.filter((c) => c.net < 0).reduce((s, c) => s + c.net, 0),
        locked: list.filter((c) => c.codLocked).length,
      },
    };
  });
  r.get('/api/admin/finance/couriers/:id', P('finance.view'), ({ user, params }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const trips = q.all(`SELECT o.id, o.code, o.payment_method, o.total, o.courier_fee, o.tip, o.delivered_at, s.name AS store_name,
      CASE WHEN o.payment_method='cod' THEN o.total ELSE 0 END AS cash_collected, o.courier_fee + o.tip AS earning
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.courier_id = ? AND o.status='DELIVERED' AND o.settlement_id IS NULL ORDER BY o.id`, c.user_id);
    const settlements = q.all('SELECT st.*, u.name AS settled_by_name FROM settlements st JOIN users u ON u.id = st.settled_by WHERE st.courier_id = ? ORDER BY st.id DESC', c.user_id);
    const cap = q.get('SELECT cod_cap FROM cities WHERE id = ?', c.city_id).cod_cap;
    const pos = courierPosition(c.user_id);
    return { courier: { user_id: c.user_id, name: c.name, phone: c.phone, city_id: c.city_id }, position: pos, codCap: cap, codLocked: pos.cashHeld >= cap, trips, settlements };
  });
  r.post('/api/admin/finance/couriers/:id/settle', P('finance.settle'), ({ user, params, body }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const b = parse({
      amount: v.int({ min: 1, max: 1_000_000_000 }), method: v.oneOf(['bank_transfer']),
      reference: v.str({ min: 4, max: 60 }), note: v.str({ max: 300, optional: true }),
    }, body);
    // ZOL FOOD's money moves only through its one bank account (no cash at the office, no off-book netting).
    assertFreshRef(b.reference, { by: user });
    const result = settleCourier({ courierId: c.user_id, amount: b.amount, method: b.method, reference: b.reference, note: b.note, by: user.id });
    audit(user, 'finance.settled', 'courier', c.user_id, { amount: b.amount, method: b.method, reference: b.reference, settlementId: result.settlementId });
    notify(c.user_id, 'تمت تسوية رصيدك', `مبلغ ${b.amount} ج.س — ${b.method}`, '#/wallet');
    return { ...result, settlement: q.get('SELECT * FROM settlements WHERE id = ?', result.settlementId) };
  });
  r.get('/api/admin/finance/settlements', P('finance.view'), ({ user, query }) => {
    const cs = citySql(user, 'c.city_id');
    const where = [cs.sql], params = [...cs.params];
    if (query.courierId) { where.push('st.courier_id = ?'); params.push(Number(query.courierId)); }
    if (query.method) { where.push('st.method = ?'); params.push(query.method); }
    return {
      settlements: q.all(`SELECT st.*, u.name AS courier_name, u.phone AS courier_phone, a.name AS settled_by_name, ci.name_ar AS city_name
        FROM settlements st JOIN users u ON u.id = st.courier_id JOIN users a ON a.id = st.settled_by JOIN courier_profiles c ON c.user_id = st.courier_id
        JOIN cities ci ON ci.id = c.city_id WHERE ${where.join(' AND ')} ORDER BY st.id DESC LIMIT 300`, ...params),
    };
  });
  r.get('/api/admin/finance/settlements/:id', P('finance.view'), ({ user, params }) => {
    const st = q.get(`SELECT st.*, u.name AS courier_name, u.phone AS courier_phone, a.name AS settled_by_name, c.city_id
      FROM settlements st JOIN users u ON u.id = st.courier_id JOIN users a ON a.id = st.settled_by JOIN courier_profiles c ON c.user_id = st.courier_id WHERE st.id = ?`, Number(params.id));
    if (!st) throw notFound('التسوية غير موجودة');
    assertCity(user, st.city_id);
    return { settlement: st, lines: q.all('SELECT account, party_type, party_id, amount FROM ledger_lines WHERE journal_id = ?', st.journal_id) };
  });
  r.get('/api/admin/finance/merchants', P('finance.view'), ({ user }) => {
    const cs = citySql(user, 's.city_id');
    return {
      merchants: q.all(`SELECT s.id, s.name, s.vertical, s.logo, ci.name_ar AS city_name FROM stores s JOIN cities ci ON ci.id = s.city_id WHERE ${cs.sql} AND s.approval_status IN ('approved','suspended')`, ...cs.params)
        .map((s) => ({ ...s, balance: storeBalance(s.id) })).filter((s) => s.balance !== 0).sort((a, b) => b.balance - a.balance),
    };
  });

  // ---------- Orders ----------
  r.get('/api/admin/orders', P('orders.view'), ({ user, query }) => {
    const cs = citySql(user, 'o.city_id');
    const where = [cs.sql], params = [...cs.params];
    if (query.scope === 'live') { where.push(`o.status IN (${ACTIVE.map(() => '?').join(',')})`); params.push(...ACTIVE); }
    if (query.status) { where.push('o.status = ?'); params.push(query.status); }
    if (query.cityId) { where.push('o.city_id = ?'); params.push(Number(query.cityId)); }
    if (query.vertical) { where.push('s.vertical = ?'); params.push(query.vertical); }
    if (query.q) { where.push('(ar_norm(o.code) LIKE ? OR ar_norm(u.name) LIKE ? OR ar_norm(u.phone) LIKE ? OR ar_norm(s.name) LIKE ?)'); params.push(like(query.q), like(query.q), like(query.q), like(query.q)); }
    const rows = q.all(`SELECT o.id, o.code, o.status, o.courier_status, o.total, o.payment_method, o.created_at, o.updated_at, o.city_id, o.courier_id,
      s.name AS store_name, s.vertical, s.logo, u.name AS customer_name, u.phone AS customer_phone, k.name AS courier_name, ci.name_ar AS city_name,
      CAST((julianday('now') - julianday(o.created_at)) * 1440 AS INTEGER) AS age_min
      FROM orders o JOIN stores s ON s.id = o.store_id JOIN users u ON u.id = o.customer_id LEFT JOIN users k ON k.id = o.courier_id JOIN cities ci ON ci.id = o.city_id
      WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT 300`, ...params);
    return { orders: rows.map((o) => ({ ...o, status_ar: STATUS_AR[o.status] })) };
  });
  r.get('/api/admin/orders/:id', P('orders.view'), ({ user, params }) => {
    const o = orderDetail(Number(params.id));
    assertCity(user, o.city_id);
    return { order: o };
  });
  r.get('/api/admin/orders/:id/couriers', P('orders.intervene'), ({ user, params }) => {
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    return {
      couriers: q.all(`SELECT c.user_id, u.name, u.phone, c.online, c.vehicle_type,
        (SELECT COUNT(*) FROM orders x WHERE x.courier_id = c.user_id AND x.status IN ('PREPARING','READY_FOR_PICKUP','PICKED_UP','ON_THE_WAY')) AS active_orders
        FROM courier_profiles c JOIN users u ON u.id = c.user_id WHERE c.city_id = ? AND c.approval_status = 'approved' ORDER BY c.online DESC, u.name`, o.city_id),
    };
  });
  r.post('/api/admin/orders/:id/cancel', P('orders.intervene'), ({ user, params, body }) => {
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    const b = parse({ reason: v.str({ min: 3, max: 300 }) }, body);
    cancelOrder(o, { id: user.id, role: user.role }, b.reason);
    audit(user, 'order.cancelled', 'order', o.id, { reason: b.reason, code: o.code });
    return { order: orderDetail(o.id) };
  });
  r.post('/api/admin/orders/:id/reassign', P('orders.intervene'), ({ user, params, body }) => {
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    const b = parse({ courierId: v.int({ min: 1, optional: true }) }, body);
    reassignOrder(o, { id: user.id, role: user.role }, b.courierId);
    audit(user, 'order.reassigned', 'order', o.id, { courierId: b.courierId, code: o.code });
    return { order: orderDetail(o.id) };
  });

  // ---------- Customers ----------
  r.get('/api/admin/customers', P('orders.view'), ({ query }) => {
    const where = ["u.role = 'customer'"], params = [];
    if (query.q) { where.push('(ar_norm(u.name) LIKE ? OR ar_norm(u.phone) LIKE ?)'); params.push(like(query.q), like(query.q)); }
    return {
      customers: q.all(`SELECT u.id, u.name, u.phone, u.email, u.status, u.created_at, u.deleted_at, c.name_ar AS city_name,
        (SELECT COUNT(*) FROM orders o WHERE o.customer_id = u.id) AS orders_count,
        (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.customer_id = u.id AND o.status='DELIVERED') AS spent
        FROM users u LEFT JOIN cities c ON c.id = u.city_id WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT 300`, ...params),
    };
  });
  r.post('/api/admin/customers/:id/status', P('orders.intervene'), ({ user, params, body }) => {
    const b = parse({ status: v.oneOf(['active', 'suspended']) }, body);
    const r2 = q.run("UPDATE users SET status = ? WHERE id = ? AND role = 'customer'", b.status, Number(params.id));
    if (!r2.changes) throw notFound('العميل غير موجود');
    audit(user, 'customer.' + b.status, 'user', Number(params.id), {});
    return { ok: true };
  });
  // ---------- Phone book: every customer, courier and store number in one place (named the way the app names them) ----------
  const PHONE_PERM = { customer: 'orders.view', courier: 'couriers.view', store: 'merchants.view' };
  r.get('/api/admin/phones', staff, ({ user, query }) => {
    const type = ['customer', 'courier', 'store'].includes(query.type) ? query.type : 'customer';
    if (user.role !== 'super_admin' && !user.permissions.includes(PHONE_PERM[type])) throw forbidden();
    const where = [], params = [];
    const search = (cols) => { if (query.q) { where.push(`(${cols.map((c) => `ar_norm(${c}) LIKE ?`).join(' OR ')})`); params.push(...cols.map(() => like(query.q))); } };
    let rows;
    if (type === 'customer') {
      search(['u.name', 'u.phone']);
      rows = q.all(`SELECT u.id AS user_id, u.id AS ref_id, u.name, u.phone, u.email, u.status, u.deleted_at, u.created_at, c.name_ar AS city_name, NULL AS city_id,
        (SELECT COUNT(*) FROM orders o WHERE o.customer_id = u.id) AS orders_count,
        (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.customer_id = u.id AND o.status='DELIVERED') AS spent
        FROM users u LEFT JOIN cities c ON c.id = u.city_id WHERE u.role = 'customer' ${where.length ? 'AND ' + where.join(' AND ') : ''} ORDER BY u.id DESC LIMIT 500`, ...params);
    } else if (type === 'courier') {
      search(['u.name', 'u.phone', 'cp.plate']);
      rows = q.all(`SELECT u.id AS user_id, u.id AS ref_id, u.name, u.phone, u.status, u.deleted_at, u.created_at, ci.name_ar AS city_name, cp.city_id,
        cp.approval_status, cp.vehicle_type, cp.plate, cp.online,
        (SELECT COUNT(*) FROM orders o WHERE o.courier_id = u.id AND o.status='DELIVERED') AS orders_count
        FROM courier_profiles cp JOIN users u ON u.id = cp.user_id JOIN cities ci ON ci.id = cp.city_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY u.id DESC LIMIT 500`, ...params);
    } else {
      search(['s.name', 'u.name', 'u.phone']);
      rows = q.all(`SELECT u.id AS user_id, s.id AS ref_id, s.name, u.phone, u.name AS owner_name, u.status, u.deleted_at, u.created_at, ci.name_ar AS city_name, s.city_id,
        s.vertical, s.approval_status, s.op_status,
        (SELECT COUNT(*) FROM orders o WHERE o.store_id = s.id AND o.status='DELIVERED') AS orders_count,
        (SELECT COUNT(*) FROM stores s2 WHERE s2.owner_id = s.owner_id) AS owner_stores
        FROM stores s JOIN users u ON u.id = s.owner_id JOIN cities ci ON ci.id = s.city_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.id DESC LIMIT 500`, ...params);
    }
    if (type !== 'customer') rows = rows.filter((x) => canAccessCity(user, x.city_id));
    const counts = {
      customer: q.get("SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND deleted_at IS NULL").n,
      courier: q.get('SELECT COUNT(*) AS n FROM courier_profiles cp JOIN users u ON u.id = cp.user_id WHERE u.deleted_at IS NULL').n,
      store: q.get('SELECT COUNT(*) AS n FROM stores s JOIN users u ON u.id = s.owner_id WHERE u.deleted_at IS NULL').n,
    };
    return { type, rows, counts };
  });
  // The general manager deletes a customer, courier or store-owner account: the same erase as «حذف حسابي» (personal data
  // goes, the phone number becomes free again, orders and money records stay without the personal details).
  r.post('/api/admin/accounts/:id/delete', superOnly, requireFreshAuth, ({ user, params }) => {
    const target = q.get("SELECT * FROM users WHERE id = ? AND role IN ('customer','courier','merchant')", Number(params.id));
    if (!target) throw notFound('الحساب غير موجود');
    if (target.deleted_at) throw conflict('هذا الحساب محذوف مسبقاً، ورقمه متاح للتسجيل.');
    const blockers = deletionBlockers(target);
    if (blockers.length) throw conflict(`لا يمكن حذف الحساب الآن: ${blockers.join(' ').replace(/عندك/g, 'عنده').replace(/حسابك/g, 'حسابه')}`);
    deleteAccount(target);
    audit(user, `${target.role}.deleted`, 'user', target.id, { name: target.name });
    return { ok: true };
  });
  // The general manager deletes a customer account (e.g. a test account, or a number that must become a staff account):
  // same erase as «حذف حسابي» — personal data goes, the phone number becomes free again, orders stay as financial records.
  r.post('/api/admin/customers/:id/delete', superOnly, requireFreshAuth, ({ user, params }) => {
    const target = q.get("SELECT * FROM users WHERE id = ? AND role = 'customer'", Number(params.id));
    if (!target) throw notFound('العميل غير موجود');
    if (target.deleted_at) throw conflict('هذا الحساب محذوف مسبقاً، ورقمه متاح للتسجيل.');
    const blockers = deletionBlockers(target);
    if (blockers.length) throw conflict(`لا يمكن حذف الحساب الآن: ${blockers.join(' ')}`);
    deleteAccount(target);
    audit(user, 'customer.deleted', 'user', target.id, { name: target.name });
    return { ok: true };
  });

  // ---------- Content: banners, promos, settings ----------
  const bannerShape = {
    title: v.str({ min: 2, max: 80 }), subtitle: v.str({ max: 160, optional: true }), image: v.str({ max: 300, optional: true }), emoji: v.str({ max: 24, optional: true }),
    theme: v.oneOf(['orange', 'black', 'sudanese', 'fastfood', 'pharmacy', 'supermarket']), target_type: v.oneOf(['none', 'store', 'vertical', 'search']),
    target_value: v.str({ max: 80, optional: true }), city_id: v.int({ min: 1, optional: true }), active: v.bool(), sort: v.int({ min: 0, max: 1000, optional: true }),
    vertical: v.oneOf(VERTICAL_KEYS, { optional: true }), placement: v.oneOf(['top', 'mid'], { optional: true }),
  };
  r.get('/api/admin/banners', P('content.view'), () => ({ banners: q.all('SELECT b.*, c.name_ar AS city_name FROM banners b LEFT JOIN cities c ON c.id = b.city_id ORDER BY b.sort, b.id') }));
  r.post('/api/admin/banners', P('content.manage'), ({ user, body }) => {
    const b = parse(bannerShape, body);
    const sort = b.sort ?? (q.get('SELECT COALESCE(MAX(sort),0) + 1 AS n FROM banners').n);
    const id = Number(q.run('INSERT INTO banners(title, subtitle, image, emoji, theme, target_type, target_value, city_id, active, sort, vertical, placement) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      b.title, b.subtitle || '', b.image || '', b.emoji || '', b.theme, b.target_type, b.target_value || '', b.city_id, b.active ? 1 : 0, sort, b.vertical || 'restaurant', b.placement || 'top').lastInsertRowid);
    audit(user, 'banner.created', 'banner', id, { title: b.title });
    return { banner: q.get('SELECT * FROM banners WHERE id = ?', id) };
  });
  r.put('/api/admin/banners/:id', P('content.manage'), ({ user, params, body }) => {
    const id = Number(params.id);
    const cur = q.get('SELECT * FROM banners WHERE id = ?', id);
    if (!cur) throw notFound('البانر غير موجود');
    const b = parse(bannerShape, body);
    q.run('UPDATE banners SET title=?, subtitle=?, image=?, emoji=?, theme=?, target_type=?, target_value=?, city_id=?, active=?, sort=?, vertical=?, placement=? WHERE id=?',
      b.title, b.subtitle || '', b.image || '', b.emoji || '', b.theme, b.target_type, b.target_value || '', b.city_id, b.active ? 1 : 0, b.sort ?? cur.sort, b.vertical || cur.vertical, b.placement || cur.placement || 'top', id);
    audit(user, 'banner.updated', 'banner', id, { title: b.title, active: b.active });
    return { banner: q.get('SELECT * FROM banners WHERE id = ?', id) };
  });
  r.post('/api/admin/banners/reorder', P('content.manage'), ({ user, body }) => {
    const b = parse({ ids: v.arr(v.int({ min: 1 }), { min: 1, max: 200 }) }, body);
    tx(() => b.ids.forEach((id, i) => q.run('UPDATE banners SET sort = ? WHERE id = ?', i, id)));
    audit(user, 'banner.reordered', 'banner', null, { ids: b.ids });
    return { ok: true };
  });
  r.delete('/api/admin/banners/:id', P('content.manage'), ({ user, params }) => {
    const r2 = q.run('DELETE FROM banners WHERE id = ?', Number(params.id));
    if (!r2.changes) throw notFound('البانر غير موجود');
    audit(user, 'banner.deleted', 'banner', Number(params.id), {});
    return { ok: true };
  });

  const promoShape = {
    code: v.str({ min: 3, max: 30, pattern: /^[A-Za-z0-9_-]+$/ }), description: v.str({ max: 160, optional: true }), type: v.oneOf(['percent', 'fixed', 'free_delivery']),
    value: v.int({ min: 0, max: 10_000_000 }), max_discount: v.int({ min: 0, max: 10_000_000, optional: true }), min_subtotal: v.int({ min: 0, max: 10_000_000 }),
    city_id: v.int({ min: 1, optional: true }), vertical: v.oneOf(VERTICAL_KEYS, { optional: true }),
    usage_limit: v.int({ min: 1, max: 10_000_000, optional: true }), per_user_limit: v.int({ min: 1, max: 1000 }),
    starts_at: v.str({ max: 30, optional: true }), ends_at: v.str({ max: 30, optional: true }), active: v.bool(),
  };
  const checkPromo = (b) => {
    if (b.type === 'percent' && (b.value < 1 || b.value > 100)) throw bad('نسبة الخصم يجب أن تكون بين 1 و 100');
    if (b.type === 'fixed' && b.value < 1) throw bad('قيمة الخصم مطلوبة');
    for (const k of ['starts_at', 'ends_at']) if (b[k] && Number.isNaN(Date.parse(b[k]))) throw bad(`${k}: تاريخ غير صالح`);
    if (b.starts_at) b.starts_at = new Date(b.starts_at).toISOString();
    if (b.ends_at) b.ends_at = new Date(b.ends_at).toISOString();
  };
  r.get('/api/admin/promos', P('content.view'), () => ({ promos: q.all('SELECT p.*, c.name_ar AS city_name FROM promo_codes p LEFT JOIN cities c ON c.id = p.city_id ORDER BY p.id DESC') }));
  r.post('/api/admin/promos', P('content.manage'), ({ user, body }) => {
    const b = parse(promoShape, body);
    checkPromo(b);
    if (q.get('SELECT 1 FROM promo_codes WHERE code = ? COLLATE NOCASE', b.code)) throw conflict('الكود مستخدم مسبقاً');
    const id = Number(q.run(`INSERT INTO promo_codes(code, description, type, value, max_discount, min_subtotal, city_id, vertical, usage_limit, per_user_limit, starts_at, ends_at, active)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, b.code.toUpperCase(), b.description || '', b.type, b.value, b.max_discount, b.min_subtotal, b.city_id, b.vertical, b.usage_limit, b.per_user_limit, b.starts_at, b.ends_at, b.active ? 1 : 0).lastInsertRowid);
    audit(user, 'promo.created', 'promo', id, { code: b.code });
    return { promo: q.get('SELECT * FROM promo_codes WHERE id = ?', id) };
  });
  r.put('/api/admin/promos/:id', P('content.manage'), ({ user, params, body }) => {
    const id = Number(params.id);
    if (!q.get('SELECT 1 FROM promo_codes WHERE id = ?', id)) throw notFound('الكود غير موجود');
    const b = parse(promoShape, body);
    checkPromo(b);
    if (q.get('SELECT 1 FROM promo_codes WHERE code = ? COLLATE NOCASE AND id != ?', b.code, id)) throw conflict('الكود مستخدم مسبقاً');
    q.run(`UPDATE promo_codes SET code=?, description=?, type=?, value=?, max_discount=?, min_subtotal=?, city_id=?, vertical=?, usage_limit=?, per_user_limit=?, starts_at=?, ends_at=?, active=? WHERE id=?`,
      b.code.toUpperCase(), b.description || '', b.type, b.value, b.max_discount, b.min_subtotal, b.city_id, b.vertical, b.usage_limit, b.per_user_limit, b.starts_at, b.ends_at, b.active ? 1 : 0, id);
    audit(user, 'promo.updated', 'promo', id, { code: b.code, active: b.active });
    return { promo: q.get('SELECT * FROM promo_codes WHERE id = ?', id) };
  });
  r.delete('/api/admin/promos/:id', P('content.manage'), ({ user, params }) => {
    const id = Number(params.id);
    const p = q.get('SELECT * FROM promo_codes WHERE id = ?', id);
    if (!p) throw notFound('الكود غير موجود');
    if (q.get('SELECT 1 FROM orders WHERE promo_code = ?', p.code)) q.run('UPDATE promo_codes SET active = 0 WHERE id = ?', id);
    else q.run('DELETE FROM promo_codes WHERE id = ?', id);
    audit(user, 'promo.deleted', 'promo', id, { code: p.code });
    return { ok: true };
  });

  // Distance-tier delivery prices and the courier's share per distance — the general manager only.
  r.get('/api/admin/delivery-pricing', P('content.view'), () => {
    const cfg = pricingConfig();
    return { config: cfg, examples: [2, 4, 7, 10, 14, 20].map((km) => ({ km, fee: tierFee(km, cfg), pct: courierPctFor(km) })) };
  });
  r.put('/api/admin/delivery-pricing', superOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse({
      mode: v.oneOf(['tiers', 'distance']),
      tiers: v.arr(v.obj({ upTo: v.num({ min: 0.5, max: 200 }), fee: v.int({ min: 0, max: 10_000_000 }) }), { min: 1, max: 12 }),
      extraPerKm: v.int({ min: 0, max: 1_000_000 }),
      shares: v.arr(v.obj({ upTo: v.num({ min: 0.5, max: 200, optional: true, nullable: true }), pct: v.int({ min: 0, max: 100 }) }), { min: 1, max: 6 }),
    }, body);
    const tiers = [...b.tiers].sort((a, c) => a.upTo - c.upTo);
    for (let i = 1; i < tiers.length; i++) {
      if (tiers[i].upTo === tiers[i - 1].upTo) throw bad('في شريحتين بنفس المسافة');
      if (tiers[i].fee < tiers[i - 1].fee) throw bad('سعر الشريحة الأبعد لازم يكون أكبر أو يساوي الأقرب');
    }
    const shares = [...b.shares].map((x) => ({ upTo: x.upTo ?? null, pct: x.pct })).sort((a, c) => (a.upTo ?? Infinity) - (c.upTo ?? Infinity));
    if (shares[shares.length - 1].upTo !== null) throw bad('آخر شريحة لنسبة المندوب لازم تكون «فوق ذلك» (بدون حد)');
    const before = pricingConfig();
    setSetting('delivery_pricing', { mode: b.mode, tiers, extraPerKm: b.extraPerKm, shares });
    audit(user, 'delivery_pricing.updated', 'setting', null, { before, after: { mode: b.mode, tiers, extraPerKm: b.extraPerKm, shares } });
    return { config: pricingConfig() };
  });
  // Busy-time delivery pricing: late night, lunch/dinner peaks, and a manual surge per city (rain, holidays…).
  r.get('/api/admin/surge', P('content.view'), () => ({
    config: surgeConfig(), cities: q.all('SELECT id, name_ar AS name FROM cities WHERE active = 1 ORDER BY id').map((c) => ({ ...c, now: surgeNow(c.id) })),
  }));
  r.put('/api/admin/surge', P('content.manage'), requireFreshAuth, ({ user, body }) => {
    const hhmm = v.str({ pattern: /^([01]\d|2[0-3]):[0-5]\d$/ });
    const rule = { on: v.bool(), from: hhmm, to: hhmm, pct: v.int({ min: 0, max: 100 }) };
    const b = parse({
      night: v.obj(rule),
      peaks: v.arr(v.obj({ ...rule, label: v.str({ min: 2, max: 30 }) }), { min: 2, max: 2 }),
      manual: v.arr(v.obj({ cityId: v.int({ min: 1 }), pct: v.int({ min: 0, max: 100 }), hours: v.int({ min: 1, max: 72 }), reason: v.str({ max: 40, optional: true }) }), { max: 50, optional: true }),
    }, body);
    const manual = {};
    for (const m of b.manual || []) if (m.pct > 0) manual[String(m.cityId)] = { pct: m.pct, until: new Date(Date.now() + m.hours * 3600e3).toISOString(), reason: m.reason || 'طلب عالي حالياً' };
    // Manual surges not sent again stay until they expire unless switched off with pct 0.
    const cur = surgeConfig().manual;
    for (const m of b.manual || []) if (m.pct === 0) delete cur[String(m.cityId)];
    const cfg = { night: b.night, peaks: b.peaks, manual: { ...cur, ...manual } };
    setSetting('surge_config', cfg);
    audit(user, 'surge.updated', 'settings', null, cfg);
    return { config: surgeConfig() };
  });

  r.get('/api/admin/settings', P('content.view'), () => ({
    settings: {
      service_fee: getSetting('service_fee', 0), max_delivery_km: getSetting('max_delivery_km', 25), support_phone: supportPhone(),
      merchant_accept_timeout_min: getSetting('merchant_accept_timeout_min', 8), dispatch_alert_min: getSetting('dispatch_alert_min', 10),
      offer_timeout_sec: getSetting('offer_timeout_sec', 60), gps_max_age_sec: getSetting('gps_max_age_sec', 180), courier_delivery_share_pct: getSetting('courier_delivery_share_pct', 40),
      abroad_fee_pct: getSetting('abroad_fee_pct', 5), fx_usd_sdg: getSetting('fx_usd_sdg', 11000),
    },
  }));
  r.put('/api/admin/settings', P('content.manage'), requireFreshAuth, ({ user, body }) => {
    if (user.role !== 'super_admin' && Number(body?.courier_delivery_share_pct) !== Number(getSetting('courier_delivery_share_pct', 40))) throw forbidden('تعديل نسبة المندوب من رسوم التوصيل للمدير العام فقط');
    // every other money figure too (what customers pay, the abroad fee, the exchange rate): owner only
    for (const [k, d] of [['service_fee', 0], ['abroad_fee_pct', 5], ['fx_usd_sdg', 11000]]) {
      if (user.role !== 'super_admin' && body?.[k] !== undefined && Number(body[k]) !== Number(getSetting(k, d))) throw forbidden('تعديل الرسوم ونسبها للمدير العام فقط');
    }
    const b = parse({
      service_fee: v.int({ min: 0, max: 100000 }), max_delivery_km: v.int({ min: 1, max: 200 }), support_phone: v.str({ max: 20, optional: true }),
      merchant_accept_timeout_min: v.int({ min: 0, max: 120 }), dispatch_alert_min: v.int({ min: 0, max: 240 }),
      offer_timeout_sec: v.int({ min: 15, max: 600 }), gps_max_age_sec: v.int({ min: 30, max: 3600 }), courier_delivery_share_pct: v.int({ min: 0, max: 100 }),
      abroad_fee_pct: v.int({ min: 0, max: 30, optional: true }), fx_usd_sdg: v.int({ min: 100, max: 10_000_000, optional: true }),
    }, body);
    for (const k of ['abroad_fee_pct', 'fx_usd_sdg']) if (b[k] === undefined) delete b[k];
    if (b.support_phone && !/^\+?[0-9 ]{6,20}$/.test(b.support_phone)) throw bad('رقم الدعم غير صحيح — أرقام فقط');
    b.support_phone = b.support_phone || '';
    for (const [k, val] of Object.entries(b)) setSetting(k, val);
    audit(user, 'settings.updated', 'settings', null, b);
    return { settings: b };
  });

  // ---------- Staff & RBAC (General Manager only) ----------
  r.get('/api/admin/staff', superOnly, () => ({
    staff: q.all("SELECT id, name, phone, email, status, role, created_at, owner_approved_at, chat_desks, admin_section, office_id, exec_director FROM users WHERE role IN ('staff','super_admin') AND (role = 'staff' OR id IN (SELECT user_id FROM owner_auth)) ORDER BY role DESC, id").map((u) => ({
      ...u, phone: u.role === 'super_admin' ? '' : u.phone,
      permissions: u.role === 'super_admin' ? ['*'] : q.all('SELECT permission FROM staff_permissions WHERE user_id = ?', u.id).map((x) => x.permission),
      cityIds: q.all('SELECT city_id FROM staff_cities WHERE user_id = ?', u.id).map((x) => x.city_id),
      chatDesks: (() => { try { return JSON.parse(u.chat_desks || '[]'); } catch { return []; } })(),
      section: u.admin_section || '', officeId: u.office_id || null, execDirector: !!u.exec_director,
    })),
    offices: q.all("SELECT id, name, kind, status, city_id FROM offices WHERE status != 'closed' ORDER BY sort, id").map((o) => ({ ...o, cityIds: q.all('SELECT city_id FROM office_cities WHERE office_id = ?', o.id).map((x) => x.city_id) })),
    sections: Object.fromEntries(Object.entries(SECTIONS).map(([k, x]) => [k, { title: x.title, perms: x.perms, desks: x.desks || [], ai: x.ai.map((e) => ({ key: e, name: EMP[e].name, title: EMP[e].title, avatar: EMP[e].avatar })) }])),
    desks: Object.entries(EMP).map(([key, e]) => ({ key, name: e.name, title: e.title, avatar: e.avatar })),
    permissions: ASSIGNABLE_PERMISSIONS,
    templates: {
      supervisor: ASSIGNABLE_PERMISSIONS.filter((p) => !p.startsWith('finance.settle')),
      finance: ['finance.view', 'finance.settle', 'couriers.view', 'orders.view'],
      onboarding: ['merchants.view', 'merchants.approve', 'couriers.view', 'couriers.approve', 'cities.view'],
      operations: ['orders.view', 'orders.intervene', 'couriers.view', 'merchants.view', 'cities.view'],
      content: ['content.view', 'content.manage', 'merchants.view'],
    },
  }));
  const staffShape = (creating) => ({
    name: v.str({ min: 2, max: 80 }), phone, email: v.str({ max: 120, optional: true, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }),
    password: creating ? password : v.str({ min: 8, max: 72, optional: true, trim: false }),
    permissions: v.arr(v.oneOf(ASSIGNABLE_PERMISSIONS), { max: 30 }), cityIds: v.arr(v.int({ min: 1 }), { max: 29 }), chatDesks: v.arr(v.oneOf(Object.keys(EMP)), { max: 10, optional: true }), section: v.oneOf(['', ...SECTION_KEYS], { optional: true }), status: v.oneOf(['active', 'suspended'], { optional: true }),
    officeId: v.int({ min: 1, optional: true }), execDirector: v.bool({ optional: true }),
  });
  const writeStaffAccess = (id, b) => {
    q.run('DELETE FROM staff_permissions WHERE user_id = ?', id);
    q.run('DELETE FROM staff_cities WHERE user_id = ?', id);
    for (const p of new Set(b.permissions)) q.run('INSERT INTO staff_permissions(user_id, permission) VALUES (?,?)', id, p);
    q.run('UPDATE users SET chat_desks = ? WHERE id = ?', JSON.stringify([...new Set(b.chatDesks || [])]), id);
    q.run('UPDATE users SET admin_section = ? WHERE id = ?', b.section || null, id);
    if (b.officeId && !q.get('SELECT 1 FROM offices WHERE id = ?', b.officeId)) throw bad('مكتب غير صالح');
    q.run('UPDATE users SET office_id = ? WHERE id = ?', b.officeId || null, id);
    if (b.execDirector !== undefined) {
      // one executive director at a time: giving it to someone takes it from the previous one
      if (b.execDirector) q.run("UPDATE users SET exec_director = 0 WHERE role = 'staff' AND id != ?", id);
      q.run('UPDATE users SET exec_director = ? WHERE id = ?', b.execDirector ? 1 : 0, id);
    }
    for (const c of new Set(b.cityIds)) {
      if (!q.get('SELECT 1 FROM cities WHERE id = ?', c)) throw bad('مدينة غير صالحة');
      q.run('INSERT INTO staff_cities(user_id, city_id) VALUES (?,?)', id, c);
    }
  };
  r.post('/api/admin/staff', superOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse(staffShape(true), body);
    const taken = q.get('SELECT role FROM users WHERE phone = ?', b.phone);
    if (taken) throw conflict(taken.role === 'customer' ? 'هذا الرقم مسجّل كحساب عميل — احذف حساب العميل من «أرقام الهواتف» (زر حذف) ثم أضفه كموظف.' : 'رقم الهاتف مسجل مسبقاً');
    if (b.email && q.get('SELECT 1 FROM users WHERE email = ?', b.email)) throw conflict('البريد الإلكتروني مسجل مسبقاً');
    const id = tx(() => {
      const nid = Number(q.run("INSERT INTO users(role, name, phone, email, password_hash, owner_approved_at) VALUES ('staff',?,?,?,?, datetime('now'))", b.name, b.phone, b.email || null, hashPassword(b.password)).lastInsertRowid);
      writeStaffAccess(nid, b);
      return nid;
    });
    audit(user, 'staff.created', 'user', id, { name: b.name, permissions: b.permissions, cityIds: b.cityIds, chatDesks: b.chatDesks || [], section: b.section || null });
    return { id };
  });
  r.put('/api/admin/staff/:id', superOnly, requireFreshAuth, ({ user, params, body }) => {
    const id = Number(params.id);
    const target = q.get('SELECT * FROM users WHERE id = ?', id);
    if (!target || target.role !== 'staff') throw notFound('الموظف غير موجود');
    const b = parse(staffShape(false), body);
    if (q.get('SELECT 1 FROM users WHERE phone = ? AND id != ?', b.phone, id)) throw conflict('رقم الهاتف مسجل مسبقاً');
    tx(() => {
      q.run('UPDATE users SET name = ?, phone = ?, email = ?, status = COALESCE(?, status) WHERE id = ?', b.name, b.phone, b.email || null, b.status, id);
      if (b.ownerApproved === true) q.run("UPDATE users SET owner_approved_at = COALESCE(owner_approved_at, datetime('now')) WHERE id = ?", id);
      if (b.ownerApproved === false) { q.run('UPDATE users SET owner_approved_at = NULL WHERE id = ?', id); revokeSessions(id); }
      if (b.password) q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), id);
      writeStaffAccess(id, b);
    });
    // Suspension or a new password ends every active session of that staff member immediately.
    if (b.password || b.status === 'suspended') revokeSessions(id, b.password ? 'password_reset_by_owner' : 'suspended');
    audit(user, 'staff.updated', 'user', id, { permissions: b.permissions, cityIds: b.cityIds, chatDesks: b.chatDesks || [], section: b.section || null, status: b.status, passwordReset: !!b.password });
    return { ok: true };
  });
  r.delete('/api/admin/staff/:id', superOnly, requireFreshAuth, ({ user, params }) => {
    const id = Number(params.id);
    const target = q.get('SELECT * FROM users WHERE id = ?', id);
    if (!target || target.role !== 'staff') throw notFound('الموظف غير موجود');
    const hasHistory = q.get('SELECT 1 FROM settlements WHERE settled_by = ?', id) || q.get('SELECT 1 FROM audit_logs WHERE actor_id = ?', id);
    if (hasHistory) {
      // Keep the account for audit integrity; revoke access.
      q.run("UPDATE users SET status = 'suspended' WHERE id = ?", id);
      q.run('DELETE FROM staff_permissions WHERE user_id = ?', id);
    } else {
      q.run('DELETE FROM users WHERE id = ?', id);
    }
    revokeSessions(id, 'staff_removed');
    audit(user, hasHistory ? 'staff.revoked' : 'staff.deleted', 'user', id, { name: target.name });
    return { ok: true, archived: !!hasHistory };
  });

  r.get('/api/admin/audit', superOnly, ({ query }) => {
    const where = ['1=1'], params = [];
    if (query.actorId) { where.push('actor_id = ?'); params.push(Number(query.actorId)); }
    if (query.entity) { where.push('entity = ?'); params.push(query.entity); }
    if (query.q) { where.push('(ar_norm(action) LIKE ? OR ar_norm(actor_name) LIKE ? OR ar_norm(details) LIKE ?)'); params.push(like(query.q), like(query.q), like(query.q)); }
    return { logs: q.all(`SELECT * FROM audit_logs WHERE ${where.join(' AND ')} AND action != 'rx.uploaded' ORDER BY id DESC LIMIT 300`, ...params) };
  });

  // ---------- Settlement statements (stores weekly, couriers on demand) ----------
  const stmtView = (st) => {
    const name = st.party_type === 'store' ? q.get('SELECT name, logo, city_id FROM stores WHERE id = ?', st.party_id) : q.get('SELECT u.name, p.city_id FROM users u JOIN courier_profiles p ON p.user_id = u.id WHERE u.id = ?', st.party_id);
    return { ...st, party_name: name?.name, party_logo: name?.logo, city_id: name?.city_id };
  };
  const stmtGuard = (user, st) => { const v2 = stmtView(st); assertCity(user, v2.city_id); return v2; };
  r.get('/api/admin/statements', P('finance.view'), ({ user, query }) => {
    const where = ['1=1'], params = [];
    if (query.party) { where.push('party_type = ?'); params.push(query.party); }
    if (query.status) { where.push('status = ?'); params.push(query.status); }
    if (query.segment) { where.push('segment = ?'); params.push(query.segment); }
    const rows = q.all(`SELECT id FROM statements WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 300`, ...params).map((x) => stmtView(getStatement(x.id)))
      .filter((x) => canAccessCityFor(user, x.city_id));
    const counts = Object.fromEntries(q.all('SELECT status, COUNT(*) AS n FROM statements GROUP BY status').map((x) => [x.status, x.n]));
    return { statements: rows, counts, statusAr: STATEMENT_STATUS_AR, lastWeek: weekBounds(new Date(), -1), thisWeek: weekBounds(new Date(), 0) };
  });
  r.get('/api/admin/statements/:id', P('finance.view'), ({ user, params }) => {
    const st = stmtGuard(user, getStatement(Number(params.id)));
    return { statement: st, ...statementLines(st) };
  });
  r.post('/api/admin/statements/generate-weekly', P('finance.settle'), ({ user, body }) => {
    const b = parse({ week: v.oneOf(['last', 'current'], { optional: true }) }, body);
    const { start, end } = weekBounds(new Date(), b.week === 'current' ? 0 : -1);
    const made = generateWeeklyStoreStatements({ periodStart: start, periodEnd: b.week === 'current' ? new Date().toISOString() : end, by: user.id });
    audit(user, 'statement.generated_weekly', 'statement', null, { count: made.length, start });
    return { count: made.length };
  });
  r.post('/api/admin/statements/generate-store/:id', P('finance.settle'), ({ user, params }) => {
    const store = storeOr404(params.id);
    assertCity(user, store.city_id);
    const { start } = weekBounds(new Date(), 0);
    const st = generateStoreStatement(store.id, { periodStart: start, periodEnd: new Date().toISOString(), by: user.id });
    if (!st) throw bad('لا توجد طلبات أو تسويات جديدة لهذا المتجر');
    audit(user, 'statement.generated', 'statement', st.id, { store: store.id });
    return { statement: st };
  });
  r.post('/api/admin/statements/generate-courier/:id', P('finance.settle'), ({ user, params }) => {
    const c = courierOr404(params.id);
    assertCity(user, c.city_id);
    const st = generateCourierStatement(c.user_id, { by: user.id });
    audit(user, 'statement.generated', 'statement', st.id, { courier: c.user_id });
    return { statement: st };
  });
  const stmtAction = (fn, action) => ({ user, params, body }) => {
    stmtGuard(user, getStatement(Number(params.id)));
    const st = fn(Number(params.id), user, body || {});
    audit(user, action, 'statement', Number(params.id), body || {});
    return { statement: st };
  };
  r.post('/api/admin/statements/:id/send', P('finance.settle'), stmtAction((id, u) => sendStatement(id, u), 'statement.sent'));
  r.post('/api/admin/statements/:id/approve', P('finance.settle'), stmtAction((id, u, b) => approveStatement(id, u, { overrideReason: parse({ overrideReason: v.str({ max: 300, optional: true }) }, b).overrideReason }), 'statement.approved'));
  r.post('/api/admin/statements/:id/cancel', P('finance.settle'), stmtAction((id, u, b) => cancelStatement(id, u, parse({ reason: v.str({ min: 3, max: 300 }) }, b).reason), 'statement.cancelled'));
  r.post('/api/admin/statements/:id/payments', P('finance.settle'), ({ user, params, body }) => {
    stmtGuard(user, getStatement(Number(params.id)));
    const b = parse({ amount: v.int({ min: 1, max: 1_000_000_000 }), method: v.oneOf(['bank_transfer']), reference: v.str({ min: 4, max: 60 }), note: v.str({ max: 300, optional: true }) }, body);
    const p = recordPayment(Number(params.id), user, b);
    audit(user, 'statement.payment_recorded', 'statement', Number(params.id), { paymentId: p.id, amount: b.amount, reference: b.reference });
    return { payment: p, statement: getStatement(Number(params.id)) };
  });
  r.post('/api/admin/payments/:id/verify', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ approve: v.bool(), kind: v.oneOf(['not_received', 'rejected', 'fake'], { optional: true }), note: v.str({ max: 300, optional: true }) }, body);
    const p = q.get('SELECT * FROM statement_payments WHERE id = ?', Number(params.id));
    if (!p) throw notFound('الدفعة غير موجودة');
    const st0 = getStatement(p.statement_id);
    stmtGuard(user, st0);
    // Four eyes: money said to have come IN is confirmed by someone other than the person who entered it (the owner excepted).
    if (b.approve && p.direction === 'to_platform' && p.recorded_by === user.id && user.role !== 'super_admin') throw forbidden('الدفعة دي إنت اللي سجّلتها — لازم موظف تاني أو المدير يأكد وصولها');
    const fake = !b.approve && b.kind === 'fake';
    const st = verifyPayment(p.id, user, b.approve, { kind: fake ? 'rejected' : (b.kind || 'not_received'), note: fake ? `⛔ إيصال مزيف / تحويل غير صحيح${b.note ? ` — ${b.note}` : ''}` : (b.note || '') });
    if (fake) fraud.strike(st0.party_type === 'store' ? q.get('SELECT owner_id FROM stores WHERE id = ?', st0.party_id).owner_id : st0.party_id, 'fake_receipt', `كشف #${st0.id} — رقم العملية ${p.reference || '—'}`, { reportedBy: user.id });
    audit(user, b.approve ? 'statement.payment_verified' : `statement.payment_${b.kind || 'not_received'}`, 'statement', st.id, { paymentId: p.id, amount: p.amount, note: b.note || undefined });
    return { statement: st };
  });

  // ---------- Financial-integrity shield ----------
  const fraudView = (ctx) => { requireRole('super_admin', 'staff')(ctx); if (ctx.user.role !== 'super_admin' && !ctx.user.permissions.some((x) => ['finance.view', 'orders.view'].includes(x))) throw forbidden(); };
  r.get('/api/admin/fraud', fraudView, () => fraud.fraudBoard());
  r.post('/api/admin/fraud/:id/unblock', requireRole('super_admin'), requireFreshAuth, ({ user, params, body }) => {
    const b = parse({ note: v.str({ min: 5, max: 300 }) }, body);
    if (!fraud.unblock(Number(params.id), user, b.note)) throw bad('هذا الحساب غير محجوب');
    return fraud.fraudBoard();
  });
  r.put('/api/admin/fraud/config', requireRole('super_admin'), requireFreshAuth, ({ user, body }) => {
    const b = parse({ blockAfter: v.int({ min: 1, max: 20 }), windowDays: v.int({ min: 1, max: 365 }) }, body);
    setSetting('fraud_block_after', b.blockAfter); setSetting('fraud_window_days', b.windowDays);
    audit(user, 'settings.fraud', 'setting', null, b);
    return fraud.fraudBoard();
  });

  // ---------- Adjustments (traceable corrections) ----------
  r.get('/api/admin/adjustments', P('finance.view'), () => ({
    adjustments: q.all(`SELECT a.*, u.name AS created_by_name, o.code AS order_code,
      CASE WHEN a.party_type = 'store' THEN (SELECT name FROM stores WHERE id = a.party_id) ELSE (SELECT name FROM users WHERE id = a.party_id) END AS party_name
      FROM adjustments a JOIN users u ON u.id = a.created_by LEFT JOIN orders o ON o.id = a.order_id ORDER BY a.id DESC LIMIT 300`),
    requests: q.all(`SELECT r.*, u.name AS requested_by_name, d.name AS decided_by_name, o.code AS order_code,
      CASE WHEN r.party_type = 'store' THEN (SELECT name FROM stores WHERE id = r.party_id) ELSE (SELECT name FROM users WHERE id = r.party_id) END AS party_name
      FROM adjustment_requests r JOIN users u ON u.id = r.requested_by LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN orders o ON o.id = r.order_id ORDER BY r.status = 'pending' DESC, r.id DESC LIMIT 200`),
  }));
  // A correction changes what someone owes. Staff ask; only the owner books it (no one can quietly move a balance).
  r.post('/api/admin/adjustments', P('finance.settle'), ({ user, body }) => {
    const b = parse({ partyType: v.oneOf(['store', 'courier']), partyId: v.int({ min: 1 }), orderCode: v.str({ max: 20, optional: true }), amount: v.int({ min: -100_000_000, max: 100_000_000 }), reason: v.str({ min: 5, max: 300 }) }, body);
    if (!b.amount) throw bad('المبلغ يجب ألا يكون صفراً');
    let order = null, segment = null, cityId;
    if (b.partyType === 'store') { const st = storeOr404(b.partyId); cityId = st.city_id; segment = st.vertical; } else { cityId = courierOr404(b.partyId).city_id; }
    assertCity(user, cityId);
    if (b.orderCode) {
      order = q.get('SELECT * FROM orders WHERE code = ?', b.orderCode.trim().toUpperCase());
      if (!order) throw bad('رقم الطلب غير موجود');
      if (b.partyType === 'store' ? order.store_id !== b.partyId : order.courier_id !== b.partyId) throw bad('الطلب لا يخص هذا الطرف');
      segment = order.vertical || segment;
    }
    if (user.role !== 'super_admin') {
      const rid = Number(q.run('INSERT INTO adjustment_requests(party_type, party_id, order_id, amount, reason, segment, requested_by) VALUES (?,?,?,?,?,?,?)', b.partyType, b.partyId, order?.id ?? null, b.amount, b.reason, segment, user.id).lastInsertRowid);
      audit(user, 'finance.adjustment_requested', b.partyType, b.partyId, { requestId: rid, amount: b.amount, order: b.orderCode, reason: b.reason });
      const own = q.get("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
      if (own) notify(own.id, '🧮 طلب تعديل مالي بانتظار موافقتك', `${user.name}: ${b.amount.toLocaleString('en-US')} ج.س — ${b.reason}`, '#/adjustments');
      publish('admin', 'badges', {});
      return { requested: true, id: rid };
    }
    const id = postAdjustment({ partyType: b.partyType, partyId: b.partyId, orderId: order?.id, amount: b.amount, reason: b.reason, by: user.id, segment });
    if (order) q.run('UPDATE orders SET needs_review = 0 WHERE id = ?', order.id);
    audit(user, 'finance.adjustment', b.partyType, b.partyId, { adjustmentId: id, amount: b.amount, order: b.orderCode, reason: b.reason });
    return { id };
  });
  r.post('/api/admin/adjustment-requests/:id/decide', requireRole('super_admin'), requireFreshAuth, ({ user, params, body }) => {
    const b = parse({ approve: v.bool(), note: v.str({ max: 300, optional: true }) }, body);
    const rq = q.get("SELECT * FROM adjustment_requests WHERE id = ? AND status = 'pending'", Number(params.id));
    if (!rq) throw conflict('الطلب غير موجود أو تم البت فيه');
    return tx(() => {
      let adjId = null;
      if (b.approve) {
        adjId = postAdjustment({ partyType: rq.party_type, partyId: rq.party_id, orderId: rq.order_id, amount: rq.amount, reason: `${rq.reason} (بموافقة المدير)`, by: rq.requested_by, segment: rq.segment });
        if (rq.order_id) q.run('UPDATE orders SET needs_review = 0 WHERE id = ?', rq.order_id);
      }
      const r2 = q.run("UPDATE adjustment_requests SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ?, adjustment_id = ? WHERE id = ? AND status = 'pending'", b.approve ? 'approved' : 'rejected', user.id, b.note || '', adjId, rq.id);
      if (!r2.changes) throw conflict('تم البت في الطلب مسبقاً');
      audit(user, b.approve ? 'finance.adjustment_approved' : 'finance.adjustment_rejected', rq.party_type, rq.party_id, { requestId: rq.id, adjustmentId: adjId, amount: rq.amount });
      notify(rq.requested_by, b.approve ? '✅ وافق المدير على التعديل المالي' : '✕ رفض المدير التعديل المالي', `${rq.amount.toLocaleString('en-US')} ج.س — ${rq.reason}${b.note ? ` · ${b.note}` : ''}`, '#/adjustments');
      publish('admin', 'badges', {});
      return { ok: true, adjustmentId: adjId };
    });
  });
  r.get('/api/admin/orders-review', P('orders.view'), ({ user }) => {
    const cs = citySql(user, 'o.city_id');
    return { orders: q.all(`SELECT o.id, o.code, o.status, o.cancel_stage, o.cancel_reason, o.failure_reason, o.delivered_off_km, o.delivered_off_reason, o.cancelled_by, o.total, o.updated_at, s.name AS store_name, o.store_id, o.courier_id
      FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.needs_review = 1 AND ${cs.sql} ORDER BY o.id DESC LIMIT 200`, ...cs.params) };
  });
  // Escape hatch: the customer's phone died / the code got locked — management confirms the handover (by phone call).
  r.post('/api/admin/orders/:id/force-deliver', P('orders.intervene'), ({ user, params, body }) => {
    const b = parse({ reason: v.str({ min: 5, max: 300 }) }, body);
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    if (o.status !== 'ON_THE_WAY' || !o.courier_id) throw conflict('يمكن تأكيد التسليم فقط لطلب في الطريق ومعه مندوب');
    courierDeliver(o, { id: o.courier_id });
    q.run("UPDATE orders SET handover_by = 'admin', needs_review = 1, delivered_off_reason = ? WHERE id = ?", `تأكيد من الإدارة: ${b.reason}`, o.id);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', o.id, 'DELIVERED', 'DELIVERED', user.id, user.role, `تأكيد تسليم من الإدارة بدون باركود: ${b.reason}`);
    audit(user, 'order.force_delivered', 'order', o.id, { reason: b.reason });
    return { order: orderDetail(o.id) };
  });
  r.get('/api/admin/handover', P('content.view'), () => ({ required: handoverRequired() }));
  r.post('/api/admin/handover', P('content.manage'), ({ user, body }) => {
    const b = parse({ required: v.bool() }, body);
    setSetting('handover_code_required', b.required);
    audit(user, 'settings.handover', 'setting', null, b);
    return { required: b.required };
  });
  r.post('/api/admin/orders/:id/reviewed', P('orders.intervene'), ({ user, params, body }) => {
    const b = parse({ note: v.str({ min: 3, max: 300 }) }, body);
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    q.run('UPDATE orders SET needs_review = 0 WHERE id = ?', o.id);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', o.id, o.status, o.status, user.id, user.role, `مراجعة مالية: ${b.note}`);
    audit(user, 'order.financial_review', 'order', o.id, { note: b.note });
    return { ok: true };
  });

  // ---------- Financial dashboard: separate categories, never one blended "revenue" ----------
  r.get('/api/admin/finance/summary', P('finance.view'), ({ query }) => {
    const from = query.from || weekBounds(new Date(), 0).start, to = query.to || new Date(Date.now() + 60e3).toISOString();
    const seg = (v2) => q.get(`SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal),0) AS sales, COALESCE(SUM(courier_fee),0) AS delivery_fees, COALESCE(SUM(courier_share),0) AS courier_share,
        COALESCE(SUM(platform_delivery_share),0) AS platform_share, COALESCE(SUM(commission_amount),0) AS commissions, COALESCE(SUM(service_fee),0) AS service_fees,
        COALESCE(SUM(tip),0) AS tips, COALESCE(SUM(discount),0) AS discounts
      FROM orders WHERE status = 'DELIVERED' AND vertical = ? AND payment_method = 'direct_store' AND julianday(delivered_at) >= julianday(?) AND julianday(delivered_at) < julianday(?)`, v2, from, to);
    const segments = Object.fromEntries(VERTICAL_KEYS.map((k) => [k, seg(k)]));
    const stores = q.all('SELECT id FROM stores').map((x) => storeBalance(x.id));
    const couriersOwed = q.all('SELECT user_id FROM courier_profiles').reduce((a, c) => a + Math.max(0, courierEarnings(c.user_id)), 0);
    const paid = (party, dir) => q.get(`SELECT COALESCE(SUM(p.amount),0) AS s FROM statement_payments p JOIN statements s ON s.id = p.statement_id WHERE p.status = 'verified' AND s.party_type = ? AND p.direction = ?
      AND julianday(p.verified_at) >= julianday(?) AND julianday(p.verified_at) < julianday(?)`, party, dir, from, to).s;
    return {
      from, to, segments,
      outstanding: { storesOweTawseela: stores.filter((b2) => b2 > 0).reduce((a, b2) => a + b2, 0), tawseelaOwesStores: -stores.filter((b2) => b2 < 0).reduce((a, b2) => a + b2, 0), courierEarningsOwed: couriersOwed },
      payments: { fromStores: paid('store', 'to_platform'), toStores: paid('store', 'from_platform'), toCouriers: paid('courier', 'from_platform') },
      pendingVerification: q.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM statement_payments WHERE status = 'pending_verification'"),
      needsReview: q.get('SELECT COUNT(*) AS n FROM orders WHERE needs_review = 1').n,
      sharePct: courierShareInfo().pct, shareText: courierShareInfo().text,
    };
  });
  // ---------- Daily close & payouts («الصرف اليومي») ----------
  r.get('/api/admin/payouts', P('finance.view'), () => daily.payoutBoard());
  r.post('/api/admin/payouts/courier/:id', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ reference: v.str({ min: 4, max: 60 }), method: v.oneOf(['bank_transfer'], { optional: true }) }, body);
    const st = daily.payCourier(Number(params.id), user, { reference: b.reference, method: b.method || 'bank_transfer' });
    audit(user, 'payout.courier', 'statement', st.id, { reference: b.reference });
    return { statement: st };
  });
  r.post('/api/admin/payouts/store/:id', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ reference: v.str({ min: 4, max: 60 }), method: v.oneOf(['bank_transfer'], { optional: true }) }, body);
    const st = daily.payStore(Number(params.id), user, { reference: b.reference, method: b.method || 'bank_transfer' });
    audit(user, 'payout.store', 'statement', st.id, { reference: b.reference });
    return { statement: st };
  });
  // ---------- Store security deposits («التأمين») ----------
  r.get('/api/admin/deposits', P('finance.view'), () => ({
    config: deposits.depositConfig(),
    pending: q.all(`SELECT d.*, s.name AS store FROM store_deposits d JOIN stores s ON s.id = d.store_id WHERE d.kind = 'payment' AND d.status = 'pending' ORDER BY d.id`),
    stores: q.all('SELECT id, name, deposit_required FROM stores ORDER BY name').map((s) => ({ id: s.id, name: s.name, required: !!s.deposit_required, balance: deposits.depositBalance(s.id), short: deposits.depositShort(s) })),
  }));
  r.put('/api/admin/deposits/config', P('finance.settle'), ownerOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse({ amount: v.int({ min: 0, max: 100_000_000 }), refundHours: v.int({ min: 1, max: 168, optional: true }), requireAll: v.bool({ optional: true }) }, body);
    const before = deposits.depositConfig();
    const c = deposits.setDepositConfig(b);
    if (b.requireAll) q.run('UPDATE stores SET deposit_required = 1');
    audit(user, 'settings.deposit', 'setting', null, { before, after: c, requireAll: !!b.requireAll });
    return { config: c };
  });
  r.put('/api/admin/deposits/store/:id', P('finance.settle'), ownerOnly, ({ user, params, body }) => {
    const b = parse({ required: v.bool() }, body);
    q.run('UPDATE stores SET deposit_required = ? WHERE id = ?', b.required ? 1 : 0, Number(params.id));
    audit(user, 'store.deposit_required', 'store', Number(params.id), { required: b.required });
    return { ok: true };
  });
  r.post('/api/admin/deposits/:id/decide', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ ok: v.bool(), note: v.str({ max: 200, optional: true }), fake: v.bool({ optional: true }) }, body);
    const d = deposits.decideDeposit(Number(params.id), user, b.ok, b.fake ? `⛔ إيصال مزيف${b.note ? ` — ${b.note}` : ''}` : (b.note || ''));
    audit(user, b.ok ? 'deposit.verified' : 'deposit.rejected', 'store', d.store_id, { amount: d.amount, reference: d.reference });
    if (!b.ok && b.fake) {
      const owner = q.get('SELECT owner_id FROM stores WHERE id = ?', d.store_id)?.owner_id;
      if (owner) fraud.strike(q.get('SELECT * FROM users WHERE id = ?', owner), 'fake_receipt', `تأمين — رقم العملية ${d.reference}`, { reportedBy: user.id });
    }
    return { deposit: d };
  });
  r.post('/api/admin/deposits/store/:id/release', P('finance.settle'), ownerOnly, requireFreshAuth, ({ user, params, body }) => {
    const b = parse({ amount: v.int({ min: 1, max: 100_000_000 }), reference: v.str({ min: 4, max: 60 }) }, body);
    const out = deposits.releaseDeposit(Number(params.id), user, b);
    audit(user, 'deposit.released', 'store', Number(params.id), b);
    return { deposit: out };
  });
  // ---------- Customer refunds («الاسترداد») ----------
  r.get('/api/admin/refunds', P('finance.view'), () => ({ refunds: refunds.refundsBoard(), statusAr: refunds.REFUND_AR }));
  r.post('/api/admin/refunds/:id/zol-pay', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ reference: v.str({ min: 4, max: 60 }) }, body);
    const out = refunds.zolRefunds(Number(params.id), user, b);
    audit(user, 'refund.paid_by_zol', 'order', out.order_id, { amount: out.amount, reference: b.reference });
    return { refund: out };
  });
  // ---------- Bank statement reconciliation («مطابقة كشف البنك») ----------
  const statementShape = { text: v.str({ max: 2_000_000, optional: true }), fileDataUrl: v.str({ max: 14_000_000, optional: true }) };
  r.post('/api/admin/reconcile', P('finance.settle'), ({ user, body }) => {
    limit(`reconcile:${user.id}`, 30, 3600e3);
    const b = parse(statementShape, body);
    const out = recon.reconcile(b, user);
    audit(user, 'finance.reconcile', 'settings', out.run, { rows: out.rows, matched: out.matched.length, wrongAmount: out.wrongAmount.length, missing: out.missing.length });
    return out;
  });
  r.post('/api/admin/reconcile/:id/confirm', P('finance.settle'), ({ user, params, body }) => {
    const b = parse({ ...statementShape, items: v.arr(v.obj({ kind: v.oneOf(Object.keys(recon.KIND_AR)), id: v.int({ min: 1 }) }), { min: 1, max: 500 }) }, body);
    const out = recon.confirmMatches(Number(params.id), b.items, user, b);
    audit(user, 'finance.reconcile_confirm', 'settings', Number(params.id), { confirmed: out.confirmed, skipped: out.skipped.length });
    return out;
  });
  r.post('/api/admin/payouts/close-now', P('finance.settle'), ({ user }) => {
    const out = daily.runDailyClose(daily.businessDay(), user.id);
    audit(user, 'daily_close.manual', 'settings', null, out || {});
    if (!out) throw conflict('تم إقفال هذا اليوم مسبقاً');
    return out;
  });
  r.put('/api/admin/payouts/config', P('finance.settle'), requireFreshAuth, ({ user, body }) => {
    if (user.role !== 'super_admin') throw forbidden('إعدادات الإقفال للمدير العام فقط');
    const b = parse({ settlement_cycle: v.oneOf(['daily', 'weekly']), daily_close_hour: v.int({ min: 0, max: 23 }), store_pay_deadline_hours: v.int({ min: 0, max: 72 }), store_hold_after_hours: v.int({ min: 0, max: 168 }),
      dues_nag_minutes: v.int({ min: 5, max: 240, optional: true }), red_points_fine_at: v.int({ min: 1, max: 50, optional: true }), red_points_ban_over: v.int({ min: 1, max: 500, optional: true }) }, body);
    for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
    for (const [k, val] of Object.entries(b)) setSetting(k, val);
    audit(user, 'daily_close.config', 'settings', null, b);
    return daily.payoutBoard();
  });

  // ---------- Finance centre (ledger-based reports + reconciliation) ----------
  const finPer = (query) => fin.period({ preset: query.preset, from: query.from, to: query.to });
  r.get('/api/admin/fin/overview', P('finance.view'), ({ user, query }) => fin.overview(user, finPer(query)));
  r.get('/api/admin/fin/orders', P('finance.view'), ({ user, query }) => fin.orderRegister(user, finPer(query), { segment: query.segment, storeId: query.storeId, courierId: query.courierId }));
  r.get('/api/admin/fin/stores', P('finance.view'), ({ user, query }) => fin.storeBalances(user, finPer(query)));
  r.get('/api/admin/fin/couriers', P('finance.view'), ({ user, query }) => fin.courierBalances(user, finPer(query)));
  r.get('/api/admin/fin/other', P('finance.view'), ({ user, query }) => fin.otherRevenue(user, finPer(query)));
  r.get('/api/admin/fin/ledger', P('finance.view'), ({ user, query }) => fin.ledgerLines(user, finPer(query), { account: query.account, partyType: query.partyType, partyId: query.partyId, segment: query.segment, type: query.type }));
  r.get('/api/admin/fin/integrity', P('finance.view'), () => fin.integrity());
  r.get('/api/admin/finance/ledger', P('finance.view'), ({ query }) => {
    const where = ['1=1'], params = [];
    if (query.account) { where.push('l.account = ?'); params.push(query.account); }
    if (query.segment) { where.push('j.segment = ?'); params.push(query.segment); }
    if (query.partyType) { where.push('l.party_type = ?'); params.push(query.partyType); }
    if (query.partyId) { where.push('l.party_id = ?'); params.push(Number(query.partyId)); }
    return {
      accounts: q.all('SELECT account, COALESCE(SUM(amount),0) AS balance, COUNT(*) AS lines FROM ledger_lines GROUP BY account ORDER BY account'),
      lines: q.all(`SELECT l.*, j.type, j.ref_type, j.ref_id, j.memo, j.segment, j.created_at FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 300`, ...params),
    };
  });
  r.get('/api/admin/orders/:id/eligible-couriers', P('orders.view'), ({ user, params }) => {
    const o = getOrder(Number(params.id));
    if (!o) throw notFound('الطلب غير موجود');
    assertCity(user, o.city_id);
    return { couriers: eligibleCouriers(o), offers: q.all('SELECT f.*, u.name FROM delivery_offers f JOIN users u ON u.id = f.courier_id WHERE f.order_id = ? ORDER BY f.id', o.id) };
  });

  // ---------- Password reset by staff (no SMS yet) ----------
  r.post('/api/admin/users/:id/reset-password', staff, requireFreshAuth, ({ user, params }) => {
    const target = q.get('SELECT id, role, name, city_id FROM users WHERE id = ?', Number(params.id));
    if (!target) throw notFound('المستخدم غير موجود');
    const need = { customer: 'orders.intervene', merchant: 'merchants.approve', courier: 'couriers.approve' }[target.role];
    if (target.role === 'super_admin') throw forbidden('غيّر كلمة مرور المدير العام من حسابك');
    if (target.role === 'staff' && user.role !== 'super_admin') throw forbidden();
    if (need && !user.permissions.includes(need)) throw forbidden(`هذا الإجراء يتطلب الصلاحية: ${need}`);
    if (target.role === 'merchant') { const st = q.get('SELECT city_id FROM stores WHERE owner_id = ?', target.id); if (st) assertCity(user, st.city_id); }
    if (target.role === 'courier') { const c = q.get('SELECT city_id FROM courier_profiles WHERE user_id = ?', target.id); if (c) assertCity(user, c.city_id); }
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const temp = Array.from(crypto.randomBytes(10), (x) => alphabet[x % alphabet.length]).join('');
    q.run('UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1 WHERE id = ?', hashPassword(temp), target.id);
    if (target.role === 'staff') revokeSessions(target.id, 'password_reset');
    audit(user, 'user.password_reset', 'user', target.id, { role: target.role, name: target.name });
    return { tempPassword: temp, name: target.name };
  });

  // ---------- Backups (General Manager only) ----------
  r.get('/api/admin/backups', superOnly, () => ({ backups: listBackups() }));
  r.post('/api/admin/backups', superOnly, requireFreshAuth, ({ user }) => {
    const b = createBackup();
    audit(user, 'backup.created', 'backup', null, b);
    return { backup: b, backups: listBackups() };
  });
  r.get('/api/admin/backups/:name', superOnly, requireFreshAuth, ({ user, params, res }) => {
    const f = backupPath(params.name);
    if (!f) throw notFound('النسخة غير موجودة');
    audit(user, 'backup.downloaded', 'backup', null, { name: params.name });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${params.name}"`, 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
  });

  r.get('/api/admin/permissions', staff, ({ user }) => ({ permissions: user.permissions, cityIds: user.cityIds, role: user.role, forbidden: user.role === 'staff' ? ['staff.manage'] : [] }));
}
