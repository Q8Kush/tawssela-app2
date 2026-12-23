// Finance centre: accountant-grade reports derived from the double-entry ledger (never from estimates), with a city
// dimension for supervisors, and a reconciliation suite that proves the books agree with orders, statements and payments.
//
// Sign convention (ledger): debit = +, credit = −.  Revenue accounts carry credit balances → shown as −sum.
// Pass-through money (store sales, tips, the courier's share) is shown for transparency but is never Tawseela's revenue.
import { q, getSetting } from '../db.js';
import { config } from '../config.js';
import { citySql } from './auth.js';
import { courierShareInfo } from './geo.js';
import { weekBounds, remaining, STATEMENT_STATUS_AR } from './statements.js';

export const ACCOUNTS = {
  PLATFORM_DELIVERY_SHARE: { ar: 'حصة زول فود من رسوم التوصيل', group: 'revenue', order: 1 },
  COMMISSION_REVENUE: { ar: 'عمولات المتاجر', group: 'revenue', order: 2 },
  SERVICE_FEE_REVENUE: { ar: 'رسوم الخدمة', group: 'revenue', order: 3 },
  AD_REVENUE: { ar: 'الإعلانات والترويج', group: 'revenue', order: 4 },
  REG_FEE_REVENUE: { ar: 'رسوم تسجيل المنشآت', group: 'revenue', order: 5 },
  FINE_REVENUE: { ar: 'غرامات تأخير السداد', group: 'revenue', order: 5.5 },
  PLATFORM_REVENUE: { ar: 'إيرادات النموذج القديم (دفع للمنصة)', group: 'revenue', order: 6 },
  PROMO_EXPENSE: { ar: 'خصومات وكوبونات على حساب زول فود', group: 'expense', order: 7 },
  ADJUSTMENTS: { ar: 'تسويات ومعالجات مالية (صافي)', group: 'expense', order: 8 },
  PLATFORM_BANK: { ar: 'حساب زول فود البنكي', group: 'asset', order: 10 },
  PLATFORM_CASH: { ar: 'خزينة زول فود النقدية', group: 'asset', order: 11 },
  STORE_RECEIVABLE: { ar: 'أرصدة المتاجر (مدين = على المتجر)', group: 'party', order: 12 },
  MERCHANT_PAYABLE: { ar: 'مستحقات المتاجر — النموذج القديم', group: 'party', order: 13 },
  COURIER_PAYABLE: { ar: 'مستحقات المناديب (دائن = لهم)', group: 'party', order: 14 },
  COURIER_CASH: { ar: 'نقد لدى المناديب — النموذج القديم', group: 'party', order: 15 },
  STORE_DEPOSIT: { ar: 'تأمينات المتاجر (دائن = محفوظ لهم)', group: 'party', order: 16 },
  CUSTOMER_WALLET: { ar: 'أرصدة محافظ العملاء (دائن = لهم)', group: 'party', order: 17 },
  WALLET_HOLD: { ar: 'مبالغ محجوزة من المحافظ لطلبات جارية', group: 'party', order: 18 },
};
const PNL = Object.keys(ACCOUNTS).filter((k) => ['revenue', 'expense'].includes(ACCOUNTS[k].group));
const inList = (arr) => `(${arr.map((a) => `'${a}'`).join(',')})`;
export const JOURNAL_AR = {
  order_delivered_direct: 'طلب مسلَّم', order_delivered: 'طلب مسلَّم (قديم)', adjustment: 'تسوية مالية', statement_payment: 'دفعة كشف',
  reg_fee: 'رسوم تسجيل', ad_campaign: 'حملة ترويج', store_fine: 'غرامة تأخير', courier_settlement: 'تسوية مندوب (قديم)', merchant_settlement: 'تسوية متجر (قديم)',
  store_deposit: 'تأمين متجر', deposit_released: 'إرجاع تأمين متجر', refund_on_behalf: 'استرداد للعميل نيابة عن متجر',
  wallet_topup: 'شحن محفظة عميل', wallet_hold: 'دفع طلب من المحفظة', wallet_release: 'إرجاع مبلغ للمحفظة',
};
export const SEG_AR = { restaurant: 'المطاعم', pharmacy: 'الصيدليات', supermarket: 'السوبرماركت', beauty: 'صحة وجمال', fashion: 'الأزياء' };

// ---------------------------------------------------------------- periods (Khartoum local time)
const OFF = () => config.timezoneOffsetHours * 3600e3;
const localMidnight = (d) => { const l = new Date(d.getTime() + OFF()); return Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) - OFF(); };
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400e3;
export const PERIOD_AR = { today: 'اليوم', yesterday: 'أمس', week: 'هذا الأسبوع', last_week: 'الأسبوع الماضي', month: 'هذا الشهر', last_month: 'الشهر الماضي', year: 'هذا العام', custom: 'فترة مخصصة' };

/** Resolve a reporting period. Returns UTC ISO bounds [from, to) plus the local dates for display. */
export function period({ preset, from, to } = {}, now = new Date()) {
  const p = PERIOD_AR[preset] ? preset : (from ? 'custom' : 'week');
  const l = new Date(now.getTime() + OFF());
  const monthStart = (y, m) => Date.UTC(y, m, 1) - OFF();
  let a, b;
  if (p === 'today') { a = localMidnight(now); b = a + DAY; }
  else if (p === 'yesterday') { b = localMidnight(now); a = b - DAY; }
  else if (p === 'week') { a = Date.parse(weekBounds(now, 0).start); b = a + 7 * DAY; }
  else if (p === 'last_week') { const w = weekBounds(now, -1); a = Date.parse(w.start); b = Date.parse(w.end); }
  else if (p === 'month') { a = monthStart(l.getUTCFullYear(), l.getUTCMonth()); b = monthStart(l.getUTCFullYear(), l.getUTCMonth() + 1); }
  else if (p === 'last_month') { a = monthStart(l.getUTCFullYear(), l.getUTCMonth() - 1); b = monthStart(l.getUTCFullYear(), l.getUTCMonth()); }
  else if (p === 'year') { a = monthStart(l.getUTCFullYear(), 0); b = monthStart(l.getUTCFullYear() + 1, 0); }
  else {
    const day = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - OFF() : null; };
    a = day(from) ?? localMidnight(now); b = (day(to) ?? day(from) ?? localMidnight(now)) + DAY;
    if (b <= a) b = a + DAY;
    if (b - a > 400 * DAY) a = b - 400 * DAY; // a report never scans more than ~13 months at once
  }
  const localDate = (ms) => new Date(ms + OFF()).toISOString().slice(0, 10);
  return { preset: p, label: PERIOD_AR[p], from: iso(a), to: iso(b), fromDate: localDate(a), toDate: localDate(b - 1), sharePct: courierShareInfo().pct, shareText: courierShareInfo().text };
}

const inRange = (col) => `julianday(${col}) >= julianday(?) AND julianday(${col}) < julianday(?)`;

// ---------------------------------------------------------------- overview (income statement + flows + positions)
export function overview(user, per) {
  const cs = citySql(user, 'j.city_id');
  // Income statement by account and vertical.
  const pnlRows = q.all(`SELECT l.account, COALESCE(j.segment, 'other') AS segment, SUM(l.amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
    WHERE l.account IN ${inList(PNL)} AND ${inRange('j.created_at')} AND ${cs.sql} GROUP BY l.account, segment`, per.from, per.to, ...cs.params);
  const segs = ['restaurant', 'pharmacy', 'supermarket', 'beauty', 'fashion', 'other'];
  const pnl = PNL.map((acc) => {
    const bySeg = Object.fromEntries(segs.map((sg) => [sg, (-(pnlRows.find((r) => r.account === acc && r.segment === sg)?.s || 0)) || 0]));
    return { account: acc, ar: ACCOUNTS[acc].ar, group: ACCOUNTS[acc].group, bySeg, total: segs.reduce((a, sg) => a + bySeg[sg], 0) };
  }).filter((r) => r.total !== 0 || ['PLATFORM_DELIVERY_SHARE', 'COMMISSION_REVENUE', 'SERVICE_FEE_REVENUE', 'AD_REVENUE', 'REG_FEE_REVENUE', 'FINE_REVENUE', 'PROMO_EXPENSE'].includes(r.account));
  const gross = pnl.filter((r) => r.group === 'revenue').reduce((a, r) => a + r.total, 0);
  const net = pnl.reduce((a, r) => a + r.total, 0);
  const netBySeg = Object.fromEntries(segs.map((sg) => [sg, pnl.reduce((a, r) => a + r.bySeg[sg], 0)]));

  // Order volumes (pass-through included, clearly labelled).
  const ocs = citySql(user, 'city_id');
  const v = q.get(`SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal),0) AS sales, COALESCE(SUM(courier_fee),0) AS deliveryFees, COALESCE(SUM(delivery_fee),0) AS deliveryCharged,
      COALESCE(SUM(courier_share),0) AS courierShare, COALESCE(SUM(platform_delivery_share),0) AS platformShare, COALESCE(SUM(tip),0) AS tips,
      COALESCE(SUM(discount),0) AS discounts, COALESCE(SUM(commission_amount),0) AS commissions, COALESCE(SUM(service_fee),0) AS serviceFees, COALESCE(SUM(ad_fee),0) AS adFees,
      COALESCE(SUM(courier_fee - delivery_fee),0) AS storeFundedDelivery
    FROM orders WHERE status = 'DELIVERED' AND payment_method = 'direct_store' AND ${inRange('delivered_at')} AND ${ocs.sql}`, per.from, per.to, ...ocs.params);
  const other = q.get(`SELECT SUM(status IN ('CANCELLED','REJECTED')) AS cancelled, SUM(status = 'DELIVERY_FAILED') AS failed FROM orders WHERE ${inRange('created_at')} AND ${ocs.sql}`, per.from, per.to, ...ocs.params);

  // Cash movements through Tawseela's own accounts.
  const flowRows = q.all(`SELECT j.type, SUM(l.amount) AS s, COUNT(DISTINCT j.id) AS n FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
    WHERE l.account IN ('PLATFORM_BANK','PLATFORM_CASH') AND ${inRange('j.created_at')} AND ${cs.sql} GROUP BY j.type`, per.from, per.to, ...cs.params);
  const payDir = q.all(`SELECT s.party_type, p.direction, COUNT(*) AS n, SUM(p.amount) AS s FROM statement_payments p JOIN statements s ON s.id = p.statement_id
    WHERE p.status = 'verified' AND ${inRange('p.verified_at')} GROUP BY s.party_type, p.direction`, per.from, per.to);
  const pd = (party, dir) => payDir.find((x) => x.party_type === party && x.direction === dir)?.s || 0;
  const cashIn = flowRows.filter((r) => r.s > 0).reduce((a, r) => a + r.s, 0);
  const cashOut = (-flowRows.filter((r) => r.s < 0).reduce((a, r) => a + r.s, 0)) || 0;

  // Positions now (all time), scoped by the party's city.
  const st = storeBalances(user, per).rows;
  const co = courierBalances(user, per).rows;
  const positions = {
    storesOwe: st.filter((r) => r.balance > 0).reduce((a, r) => a + r.balance, 0),
    owedToStores: (-st.filter((r) => r.balance < 0).reduce((a, r) => a + r.balance, 0)) || 0,
    owedToCouriers: co.filter((r) => r.owed > 0).reduce((a, r) => a + r.owed, 0),
    couriersOwe: (-co.filter((r) => r.owed < 0).reduce((a, r) => a + r.owed, 0)) || 0,
    unbilledStores: st.reduce((a, r) => a + r.unbilled, 0),
    bank: user.role === 'super_admin' ? q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account IN ('PLATFORM_BANK','PLATFORM_CASH')").b : null,
  };
  const pipeline = Object.fromEntries(q.all("SELECT status, COUNT(*) AS n FROM statements WHERE status NOT IN ('cancelled','settled') GROUP BY status").map((x) => [x.status, x.n]));
  const pendingPay = q.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM statement_payments WHERE status = 'pending_verification'");

  // Daily trend (local days) for the period.
  const daily = q.all(`SELECT date(j.created_at, '+${config.timezoneOffsetHours} hours') AS day, -SUM(l.amount) AS net FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
    WHERE l.account IN ${inList(PNL)} AND ${inRange('j.created_at')} AND ${cs.sql} GROUP BY day ORDER BY day`, per.from, per.to, ...cs.params);
  const dailyOrders = Object.fromEntries(q.all(`SELECT date(delivered_at, '+${config.timezoneOffsetHours} hours') AS day, COUNT(*) AS n FROM orders WHERE status = 'DELIVERED' AND ${inRange('delivered_at')} AND ${ocs.sql} GROUP BY day`, per.from, per.to, ...ocs.params).map((r) => [r.day, r.n]));

  const integ = integrity();
  return {
    period: per, pnl, gross, net, netBySeg, volumes: { ...v, cancelled: other.cancelled || 0, failed: other.failed || 0, avgOrder: v.orders ? Math.round(v.sales / v.orders) : 0, netPerOrder: v.orders ? Math.round(net / v.orders) : 0 },
    flows: { cashIn, cashOut, net: cashIn - cashOut, byType: flowRows.map((r) => ({ type: r.type, ar: JOURNAL_AR[r.type] || r.type, amount: r.s, count: r.n })),
      fromStores: pd('store', 'to_platform'), toStores: pd('store', 'from_platform'), toCouriers: pd('courier', 'from_platform'), fromCouriers: pd('courier', 'to_platform') },
    positions, pipeline, pipelineAr: STATEMENT_STATUS_AR, pendingPayments: pendingPay,
    daily: daily.map((d) => ({ day: d.day, net: d.net, orders: dailyOrders[d.day] || 0 })),
    integrity: { ok: integ.ok, issues: integ.checks.filter((c) => !c.ok).length, checkedAt: integ.checkedAt },
  };
}

// ---------------------------------------------------------------- order-level register
export function orderRegister(user, per, { segment, storeId, courierId } = {}) {
  const cs = citySql(user, 'o.city_id');
  const where = ["o.status = 'DELIVERED'", inRange('o.delivered_at'), cs.sql];
  const params = [per.from, per.to, ...cs.params];
  if (segment) { where.push('o.vertical = ?'); params.push(segment); }
  if (storeId) { where.push('o.store_id = ?'); params.push(Number(storeId)); }
  if (courierId) { where.push('o.courier_id = ?'); params.push(Number(courierId)); }
  const rows = q.all(`SELECT o.id, o.code, o.delivered_at, o.vertical, o.payment_method, o.subtotal, o.delivery_fee, o.courier_fee, o.courier_share, o.platform_delivery_share,
      o.commission_amount, o.service_fee, o.tip, o.discount, o.promo_code, COALESCE(o.ad_fee,0) AS ad_fee, o.total, o.statement_id, o.courier_statement_id,
      s.name AS store, c.name_ar AS city, u.name AS courier, st.status AS statement_status
    FROM orders o JOIN stores s ON s.id = o.store_id JOIN cities c ON c.id = o.city_id LEFT JOIN users u ON u.id = o.courier_id LEFT JOIN statements st ON st.id = o.statement_id
    WHERE ${where.join(' AND ')} ORDER BY o.delivered_at DESC LIMIT 5000`, ...params);
  return {
    period: per,
    rows: rows.map((o) => {
      const tawseela = (o.platform_delivery_share || 0) + o.commission_amount + o.service_fee + o.ad_fee - o.discount;
      const storeOwes = o.courier_fee + o.service_fee + o.tip + o.commission_amount + o.ad_fee - o.discount;
      return { ...o, tawseela, storeOwes, courierEarn: (o.courier_share || 0) + o.tip, storeKeeps: o.total - storeOwes, statementAr: o.statement_status ? STATEMENT_STATUS_AR[o.statement_status] : 'لم يدخل كشفاً بعد' };
    }),
    truncated: rows.length === 5000,
  };
}

// ---------------------------------------------------------------- party balances
const sumBy = (sql, ...p) => Object.fromEntries(q.all(sql, ...p).map((r) => [r.k, r]));

export function storeBalances(user, per) {
  const cs = citySql(user, 's.city_id');
  const stores = q.all(`SELECT s.id, s.name, s.vertical, s.approval_status, s.op_status, c.name_ar AS city FROM stores s JOIN cities c ON c.id = s.city_id WHERE ${cs.sql}
    AND (s.approval_status = 'approved' OR EXISTS (SELECT 1 FROM ledger_lines l WHERE l.party_type = 'store' AND l.party_id = s.id)) ORDER BY s.name`, ...cs.params);
  const bal = sumBy("SELECT party_id AS k, SUM(amount) AS b FROM ledger_lines WHERE account IN ('STORE_RECEIVABLE','MERCHANT_PAYABLE') AND party_type = 'store' GROUP BY party_id");
  const perOrders = sumBy(`SELECT store_id AS k, COUNT(*) AS n, SUM(subtotal) AS sales, SUM(courier_fee + service_fee + tip + commission_amount + COALESCE(ad_fee,0) - discount) AS owes,
      SUM(COALESCE(platform_delivery_share,0) + commission_amount + service_fee + COALESCE(ad_fee,0) - discount) AS tawseela
    FROM orders WHERE status = 'DELIVERED' AND payment_method = 'direct_store' AND ${inRange('delivered_at')} GROUP BY store_id`, per.from, per.to);
  const paid = sumBy(`SELECT s.party_id AS k, SUM(CASE WHEN p.direction = 'to_platform' THEN p.amount ELSE -p.amount END) AS s, MAX(p.verified_at) AS last FROM statement_payments p JOIN statements s ON s.id = p.statement_id
    WHERE p.status = 'verified' AND s.party_type = 'store' AND ${inRange('p.verified_at')} GROUP BY s.party_id`, per.from, per.to);
  const lastPay = sumBy("SELECT s.party_id AS k, MAX(p.verified_at) AS last FROM statement_payments p JOIN statements s ON s.id = p.statement_id WHERE p.status = 'verified' AND s.party_type = 'store' GROUP BY s.party_id");
  const open = {};
  for (const x of q.all("SELECT * FROM statements WHERE party_type = 'store' AND status NOT IN ('cancelled','settled')")) {
    const o = (open[x.party_id] ||= { n: 0, remaining: 0, disputed: 0 });
    o.n++; o.remaining += remaining(x); if (x.status === 'disputed') o.disputed++;
  }
  const rows = stores.map((s) => {
    const balance = bal[s.id]?.b || 0;
    const op = open[s.id] || { n: 0, remaining: 0, disputed: 0 };
    return { id: s.id, name: s.name, vertical: s.vertical, segAr: SEG_AR[s.vertical] || '', city: s.city, active: s.approval_status === 'approved' && s.op_status !== 'suspended',
      orders: perOrders[s.id]?.n || 0, sales: perOrders[s.id]?.sales || 0, periodOwes: perOrders[s.id]?.owes || 0, tawseela: perOrders[s.id]?.tawseela || 0,
      paidInPeriod: paid[s.id]?.s || 0, lastPaymentAt: lastPay[s.id]?.last || null, balance, openStatements: op.n, statementsRemaining: op.remaining, disputed: op.disputed,
      unbilled: balance - op.remaining };
  });
  return { period: per, rows };
}

export function courierBalances(user, per) {
  const cs = citySql(user, 'p.city_id');
  const couriers = q.all(`SELECT u.id, u.name, u.phone, u.status, c.name_ar AS city, p.approval_status FROM courier_profiles p JOIN users u ON u.id = p.user_id JOIN cities c ON c.id = p.city_id
    WHERE ${cs.sql} AND (p.approval_status = 'approved' OR EXISTS (SELECT 1 FROM ledger_lines l WHERE l.party_type = 'courier' AND l.party_id = u.id)) ORDER BY u.name`, ...cs.params);
  const owed = sumBy("SELECT party_id AS k, -SUM(amount) AS b FROM ledger_lines WHERE account = 'COURIER_PAYABLE' AND party_type = 'courier' GROUP BY party_id");
  const cash = sumBy("SELECT party_id AS k, SUM(amount) AS b FROM ledger_lines WHERE account = 'COURIER_CASH' AND party_type = 'courier' GROUP BY party_id");
  const perOrders = sumBy(`SELECT courier_id AS k, COUNT(*) AS n, SUM(courier_fee) AS fees, SUM(COALESCE(courier_share,0)) AS share, SUM(tip) AS tips
    FROM orders WHERE status = 'DELIVERED' AND courier_id IS NOT NULL AND ${inRange('delivered_at')} GROUP BY courier_id`, per.from, per.to);
  const paid = sumBy(`SELECT s.party_id AS k, SUM(CASE WHEN p.direction = 'from_platform' THEN p.amount ELSE -p.amount END) AS s FROM statement_payments p JOIN statements s ON s.id = p.statement_id
    WHERE p.status = 'verified' AND s.party_type = 'courier' AND ${inRange('p.verified_at')} GROUP BY s.party_id`, per.from, per.to);
  const lastPay = sumBy("SELECT s.party_id AS k, MAX(p.verified_at) AS last FROM statement_payments p JOIN statements s ON s.id = p.statement_id WHERE p.status = 'verified' AND s.party_type = 'courier' GROUP BY s.party_id");
  const open = {};
  for (const x of q.all("SELECT * FROM statements WHERE party_type = 'courier' AND status NOT IN ('cancelled','settled')")) {
    const o = (open[x.party_id] ||= { n: 0, remaining: 0 });
    o.n++; o.remaining += remaining(x);
  }
  const rows = couriers.map((c) => {
    const ow = (owed[c.id]?.b || 0) || 0;
    const op = open[c.id] || { n: 0, remaining: 0 };
    return { id: c.id, name: c.name, phone: c.phone, city: c.city, active: c.approval_status === 'approved' && c.status === 'active',
      deliveries: perOrders[c.id]?.n || 0, deliveryFees: perOrders[c.id]?.fees || 0, share: perOrders[c.id]?.share || 0, tips: perOrders[c.id]?.tips || 0,
      earned: (perOrders[c.id]?.share || 0) + (perOrders[c.id]?.tips || 0), paidInPeriod: paid[c.id]?.s || 0, lastPaymentAt: lastPay[c.id]?.last || null,
      owed: ow, legacyCash: cash[c.id]?.b || 0, openStatements: op.n, statementsRemaining: op.remaining, unbilled: ow - op.remaining };
  });
  return { period: per, rows };
}

// ---------------------------------------------------------------- other revenue (fees, campaigns)
export function otherRevenue(user, per) {
  const cs = citySql(user, 'j.city_id');
  const rows = q.all(`SELECT j.id AS journal, j.type, j.ref_type, j.ref_id, j.memo, j.created_at, j.segment, -SUM(l.amount) AS amount, c.name_ar AS city
    FROM ledger_journals j JOIN ledger_lines l ON l.journal_id = j.id LEFT JOIN cities c ON c.id = j.city_id
    WHERE j.type IN ('reg_fee','ad_campaign','store_fine') AND l.account IN ('REG_FEE_REVENUE','AD_REVENUE','FINE_REVENUE') AND ${inRange('j.created_at')} AND ${cs.sql}
    GROUP BY j.id ORDER BY j.created_at DESC`, per.from, per.to, ...cs.params);
  const perf = q.get(`SELECT COUNT(*) AS n, COALESCE(SUM(ad_fee),0) AS s FROM orders o WHERE o.status = 'DELIVERED' AND COALESCE(o.ad_fee,0) > 0 AND ${inRange('o.delivered_at')} AND ${citySql(user, 'o.city_id').sql}`, per.from, per.to, ...citySql(user, 'o.city_id').params);
  return { period: per, rows: rows.map((r) => ({ ...r, typeAr: JOURNAL_AR[r.type], segAr: SEG_AR[r.segment] || '' })), performance: perf };
}

// ---------------------------------------------------------------- general ledger with running balance
export function ledgerLines(user, per, { account, partyType, partyId, segment, type } = {}) {
  const cs = citySql(user, 'j.city_id');
  const where = [inRange('j.created_at'), cs.sql];
  const params = [per.from, per.to, ...cs.params];
  if (account) { where.push('l.account = ?'); params.push(account); }
  if (partyType) { where.push('l.party_type = ?'); params.push(partyType); }
  if (partyId) { where.push('l.party_id = ?'); params.push(Number(partyId)); }
  if (segment) { where.push('j.segment = ?'); params.push(segment); }
  if (type) { where.push('j.type = ?'); params.push(type); }
  const opening = account ? q.get(`SELECT COALESCE(SUM(l.amount),0) AS b FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE l.account = ? AND julianday(j.created_at) < julianday(?) AND ${cs.sql}
    ${partyType ? 'AND l.party_type = ?' : ''} ${partyId ? 'AND l.party_id = ?' : ''}`, account, per.from, ...cs.params, ...(partyType ? [partyType] : []), ...(partyId ? [Number(partyId)] : [])).b : null;
  const lines = q.all(`SELECT l.id, l.journal_id, l.account, l.party_type, l.party_id, l.amount, j.type, j.ref_type, j.ref_id, j.memo, j.segment, j.created_at,
      CASE WHEN l.party_type = 'store' THEN (SELECT name FROM stores WHERE id = l.party_id) WHEN l.party_type = 'courier' THEN (SELECT name FROM users WHERE id = l.party_id) END AS party_name
    FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE ${where.join(' AND ')} ORDER BY j.created_at, l.id LIMIT 5000`, ...params);
  let run = opening ?? 0;
  return {
    period: per, opening, accounts: Object.entries(ACCOUNTS).map(([k, x]) => ({ key: k, ...x })),
    lines: lines.map((l) => { run += l.amount; return { ...l, accountAr: ACCOUNTS[l.account]?.ar || l.account, typeAr: JOURNAL_AR[l.type] || l.type, debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0, running: opening === null ? null : run }; }),
    trial: q.all('SELECT account, COALESCE(SUM(CASE WHEN amount > 0 THEN amount END),0) AS debit, COALESCE(-SUM(CASE WHEN amount < 0 THEN amount END),0) AS credit, SUM(amount) AS balance FROM ledger_lines GROUP BY account')
      .map((t) => ({ ...t, ar: ACCOUNTS[t.account]?.ar || t.account, order: ACCOUNTS[t.account]?.order ?? 99 })).sort((a, b) => a.order - b.order),
    truncated: lines.length === 5000,
  };
}

// ---------------------------------------------------------------- reconciliation suite («سلامة الدفاتر»)
/** Every check an auditor would run. ok=false lists the exact records to look at. */
export function integrity() {
  const checks = [];
  const add = (key, ar, rows, hint, severity = 'high') => checks.push({ key, ar, ok: rows.length === 0, count: rows.length, severity, hint, details: rows.slice(0, 50) });

  add('balanced', 'كل قيد متوازن (المدين = الدائن)',
    q.all('SELECT journal_id AS journal, SUM(amount) AS diff FROM ledger_lines GROUP BY journal_id HAVING SUM(amount) <> 0'),
    'قيد غير متوازن يعني خطأ في الدفاتر — أوقف التسويات وراجع القيد.');
  add('order_booked', 'كل طلب مسلَّم مقيَّد مرة واحدة بالضبط',
    q.all(`SELECT o.id, o.code, (SELECT COUNT(*) FROM ledger_journals j WHERE j.ref_type = 'order' AND j.ref_id = o.id AND j.type IN ('order_delivered','order_delivered_direct','errand_delivered')) AS journals
      FROM orders o WHERE o.status = 'DELIVERED' AND journals <> 1`),
    'طلب بدون قيد أو بقيدين — يؤثر على كشف المتجر وأرباح المندوب.');
  add('no_ghost', 'لا توجد قيود لطلبات غير مسلَّمة',
    q.all(`SELECT j.id AS journal, o.code, o.status FROM ledger_journals j JOIN orders o ON o.id = j.ref_id WHERE j.ref_type = 'order' AND j.type IN ('order_delivered','order_delivered_direct','errand_delivered') AND o.status <> 'DELIVERED'`),
    'قيد لطلب لم يُسلَّم — يجب عكسه بتسوية مالية موثقة.');
  add('split', 'تقسيم رسوم التوصيل صحيح (المندوب + زول فود = الرسوم)',
    q.all(`SELECT id, code, courier_fee, courier_share, platform_delivery_share FROM orders WHERE status = 'DELIVERED' AND payment_method IN ('direct_store','platform_bank')
      AND (courier_share IS NULL OR platform_delivery_share IS NULL OR courier_share + platform_delivery_share <> courier_fee OR courier_share < 0 OR platform_delivery_share < 0)`),
    'نصيب المندوب ونصيب زول فود لا يساويان رسوم التوصيل.');
  add('order_amounts', 'مبالغ الطلبات سليمة (لا قيم سالبة، الإجمالي = البنود)',
    q.all(`SELECT id, code, total, subtotal, delivery_fee, service_fee, tip, discount FROM orders WHERE status = 'DELIVERED'
      AND (subtotal < 0 OR delivery_fee < 0 OR service_fee < 0 OR tip < 0 OR discount < 0 OR total <> subtotal + delivery_fee + service_fee + tip - discount)`),
    'إجمالي الطلب لا يطابق بنوده.');
  add('statement_paid', 'المدفوع في كل كشف = مجموع دفعاته المتحقق منها',
    q.all(`SELECT s.id, s.verified_paid, COALESCE((SELECT SUM(amount) FROM statement_payments p WHERE p.statement_id = s.id AND p.status = 'verified'),0) AS payments
      FROM statements s WHERE s.verified_paid <> COALESCE((SELECT SUM(amount) FROM statement_payments p WHERE p.statement_id = s.id AND p.status = 'verified'),0)`),
    'رقم «المدفوع» في الكشف لا يطابق الدفعات.');
  add('statement_status', 'حالة كل كشف تطابق ما دُفع منه',
    q.all(`SELECT id, status, closing_balance, verified_paid FROM statements WHERE status <> 'cancelled' AND (
      (status = 'settled' AND verified_paid < ABS(closing_balance)) OR (status IN ('approved','partially_settled') AND ABS(closing_balance) > 0 AND verified_paid >= ABS(closing_balance))
      OR (status = 'partially_settled' AND verified_paid = 0) OR verified_paid > ABS(closing_balance))`),
    'كشف مسدّد وهو غير مدفوع بالكامل، أو العكس، أو مدفوع أكثر من المستحق.');
  add('payment_posted', 'كل دفعة متحقق منها لها قيد في الدفاتر',
    q.all("SELECT p.id, p.statement_id, p.amount FROM statement_payments p WHERE p.status = 'verified' AND (p.journal_id IS NULL OR NOT EXISTS (SELECT 1 FROM ledger_journals j WHERE j.id = p.journal_id))"),
    'دفعة مسجلة كمؤكدة ولم تدخل الدفاتر.');
  add('fees_booked', 'كل رسوم تسجيل مؤكدة مقيَّدة كإيراد',
    q.all("SELECT id, name, reg_fee_amount FROM stores s WHERE reg_fee_status = 'paid' AND reg_fee_amount > 0 AND NOT EXISTS (SELECT 1 FROM ledger_journals j WHERE j.type = 'reg_fee' AND j.ref_type = 'store' AND j.ref_id = s.id)"),
    'تُقيَّد تلقائياً عند إعادة تشغيل الخادم.', 'medium');
  add('ads_booked', 'كل حملة ترويج مدفوعة مقيَّدة كإيراد',
    q.all("SELECT id, store_id, price FROM ad_campaigns a WHERE kind <> 'performance' AND price > 0 AND decided_at IS NOT NULL AND status IN ('scheduled','active','paused','expired','cancelled') AND NOT EXISTS (SELECT 1 FROM ledger_journals j WHERE j.type = 'ad_campaign' AND j.ref_id = a.id)"),
    'تُقيَّد تلقائياً عند إعادة تشغيل الخادم.', 'medium');

  // Sub-ledger reconciliation: party balance (ledger) = open statements + not yet billed (orders & adjustments outside any statement).
  const storeMismatch = [];
  const openSt = {};
  for (const x of q.all("SELECT * FROM statements WHERE status <> 'cancelled'")) {
    const k = `${x.party_type}:${x.party_id}`;
    openSt[k] = (openSt[k] || 0) + remaining(x);
  }
  const unbilledStore = sumBy(`SELECT l.party_id AS k, SUM(l.amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
    WHERE l.account IN ('STORE_RECEIVABLE','MERCHANT_PAYABLE') AND l.party_type = 'store' AND (
      (j.type IN ('order_delivered','order_delivered_direct') AND EXISTS (SELECT 1 FROM orders o WHERE o.id = j.ref_id AND o.statement_id IS NULL))
      OR (j.type = 'adjustment' AND EXISTS (SELECT 1 FROM adjustments a WHERE a.journal_id = j.id AND a.statement_id IS NULL))) GROUP BY l.party_id`);
  const storeBal = sumBy("SELECT party_id AS k, SUM(amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE l.account IN ('STORE_RECEIVABLE','MERCHANT_PAYABLE') AND l.party_type = 'store' AND j.type IN ('order_delivered','order_delivered_direct','adjustment','statement_payment') GROUP BY party_id");
  const legacy = sumBy(`SELECT s.party_id AS k, SUM(json_extract(s.details, '$.legacyBalance')) AS s FROM statements s WHERE s.party_type = 'store' AND s.status <> 'cancelled' GROUP BY s.party_id`);
  for (const id of new Set([...Object.keys(storeBal), ...Object.keys(unbilledStore), ...Object.keys(openSt).filter((k) => k.startsWith('store:')).map((k) => k.slice(6))])) {
    const ledger = (storeBal[id]?.s || 0) + (legacy[id]?.s || 0);
    const explained = (openSt[`store:${id}`] || 0) + (unbilledStore[id]?.s || 0);
    if (ledger !== explained) storeMismatch.push({ storeId: Number(id), name: q.get('SELECT name FROM stores WHERE id = ?', id)?.name, ledger, statementsAndUnbilled: explained, diff: ledger - explained });
  }
  add('store_recon', 'رصيد كل متجر في الدفاتر = كشوفه المفتوحة + ما لم يدخل كشفاً', storeMismatch, 'فرق بين دفتر المتجر وكشوفه — راجع الكشوف الملغاة أو الدفعات.');

  const courierMismatch = [];
  const unbilledCourier = sumBy(`SELECT l.party_id AS k, -SUM(l.amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
    WHERE l.account = 'COURIER_PAYABLE' AND l.party_type = 'courier' AND (
      (j.type = 'order_delivered_direct' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = j.ref_id AND o.courier_statement_id IS NULL AND o.settlement_id IS NULL))
      OR (j.type = 'adjustment' AND EXISTS (SELECT 1 FROM adjustments a WHERE a.journal_id = j.id AND a.statement_id IS NULL))) GROUP BY l.party_id`);
  const courierBal = sumBy("SELECT party_id AS k, -SUM(amount) AS s FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id WHERE l.account = 'COURIER_PAYABLE' AND l.party_type = 'courier' AND j.type IN ('order_delivered_direct','adjustment','statement_payment') GROUP BY party_id");
  for (const id of new Set([...Object.keys(courierBal), ...Object.keys(unbilledCourier), ...Object.keys(openSt).filter((k) => k.startsWith('courier:')).map((k) => k.slice(8))])) {
    const ledger = courierBal[id]?.s || 0;
    const explained = (openSt[`courier:${id}`] || 0) + (unbilledCourier[id]?.s || 0);
    if (ledger !== explained) courierMismatch.push({ courierId: Number(id), name: q.get('SELECT name FROM users WHERE id = ?', id)?.name, ledger, statementsAndUnbilled: explained, diff: ledger - explained });
  }
  add('courier_recon', 'مستحقات كل مندوب في الدفاتر = كشوفه المفتوحة + ما لم يدخل كشفاً', courierMismatch, 'فرق بين دفتر المندوب وكشوفه.');

  add('stale_unbilled', 'لا توجد طلبات مسلَّمة منذ أكثر من 8 أيام خارج كشوف المتاجر',
    q.all(`SELECT o.id, o.code, s.name AS store, o.delivered_at FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.status = 'DELIVERED' AND o.payment_method = 'direct_store'
      AND o.statement_id IS NULL AND julianday('now') - julianday(o.delivered_at) > 8 ORDER BY o.delivered_at LIMIT 200`),
    'أصدر كشوف الأسبوع الماضي من «كشوف التسوية».', 'medium');
  add('stuck_payments', 'لا توجد دفعات معلّقة بدون تحقق أكثر من 48 ساعة',
    q.all("SELECT id, statement_id, amount, recorded_at FROM statement_payments WHERE status = 'pending_verification' AND julianday('now') - julianday(recorded_at) > 2"),
    'طابق الدفعات مع كشف الحساب البنكي ثم أكّدها أو ارفضها.', 'medium');

  // Customer wallet: no balance below zero, and every reserved amount ends with its order (delivered → store, voided → back).
  add('wallet_balances', 'لا يوجد رصيد محفظة سالب لأي عميل',
    q.all("SELECT party_id AS customer, -SUM(amount) AS balance FROM ledger_lines WHERE account = 'CUSTOMER_WALLET' GROUP BY party_id HAVING SUM(amount) > 0"),
    'رصيد محفظة بالسالب يعني دفع بأكثر من الشحن — راجع قيود المحفظة.');
  add('wallet_holds', 'كل مبلغ محجوز من المحفظة اتحوّل للمتجر أو رجع للعميل',
    q.all(`SELECT o.id, o.code, o.status, -SUM(l.amount) AS held FROM ledger_lines l JOIN orders o ON o.id = l.party_id
      WHERE l.account = 'WALLET_HOLD' AND l.party_type = 'order' AND o.status IN ('DELIVERED','CANCELLED','REJECTED') GROUP BY o.id HAVING SUM(l.amount) <> 0`),
    'طلب منتهي ومبلغه لسه محجوز في المحفظة — أرجعه للعميل أو راجع قيد التسليم.');
  add('wallet_topups_booked', 'كل شحن محفظة مؤكد له قيد واحد في الدفاتر',
    q.all("SELECT w.id, w.amount FROM wallet_topups w WHERE w.status = 'approved' AND (SELECT COUNT(*) FROM ledger_journals j WHERE j.type = 'wallet_topup' AND j.ref_id = w.id) <> 1"),
    'شحن مؤكد بدون قيد أو بقيدين.');

  const failed = checks.filter((c) => !c.ok);
  return { ok: failed.every((c) => c.severity !== 'high'), clean: failed.length === 0, checkedAt: new Date().toISOString(), checks };
}
