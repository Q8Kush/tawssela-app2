// TAWSEELA AI Operations Engine — tool catalog.
// Every capability an AI employee has is one of these narrowly scoped functions. No SQL, code or raw API access is
// ever exposed to an employee. Outputs minimise personal data (names + masked phones, never documents or tokens).
// level: 1 = automatic (read / low-risk reversible), 2 = needs verification, 3 = owner approval required (proposals only).
import { q, getSetting } from '../db.js';
import { v } from '../lib/validate.js';
import { notify } from '../lib/events.js';
import { REQUIRED_DOCS } from '../routes/auth.js';
import { splitDelivery } from '../lib/ledger.js';
import { integrity as booksIntegrity, overview as finOverview, period as finPeriod } from '../lib/finance.js';
import { regFeeConfig, listCoupons, FEE_STATUS_AR, FEE_CLEARED } from '../lib/regfee.js';
import { adsSummary, adsConfig, shape as adShape, today as adToday } from '../lib/ads.js';

export const maskPhone = (p) => (p ? `•••${String(p).slice(-4)}` : null);
const sqlDate = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => sqlDate(new Date(Date.now() - n * 86400e3));
const LATE_MIN = () => Number(getSetting('sla_minutes', 45));
export const MODEL_AR = 'المتجر يستلم قيمة الأصناف كاملة؛ رسوم التوصيل تُقسم بين المندوب وزول فود حسب مسافة المشوار (النسبة مسجّلة على كل طلب)؛ لا عمولة على المتجر ولا رسوم خدمة على العميل؛ دخل إضافي لزول فود من رسوم تسجيل المنشآت (يحددها المدير العام، ومعها أكواد خصم/شهر مجاني) ومن الإعلانات: باقات أسبوعية (فضية/ذهبية/بلاتينية)، حجز مساحات محدودة لكل مدينة، و«ادفع على النتيجة» (نسبة من قيمة أصناف الطلبات القادمة من الإعلان تُضاف لكشف التسوية).';
const COMPLAINT_STATUS_AR = { open: 'مفتوحة', investigating: 'قيد التحقيق', waiting_info: 'بانتظار معلومات', resolved: 'محلولة', rejected: 'مرفوضة' };
export const CATEGORY_AR = { late: 'تأخير', missing_items: 'أصناف ناقصة', wrong_order: 'طلب خاطئ', quality: 'جودة', payment: 'الدفع', courier_behavior: 'سلوك المندوب', store_behavior: 'سلوك المتجر', other: 'أخرى' };

/** Courier documents completeness (rules only: whether each file exists — not whether it is genuine). */
function courierDocs(c) {
  const need = { id_doc: 'الهوية', ...(c.vehicle_type === 'bicycle' ? {} : { license_doc: 'رخصة القيادة' }), photo: 'الصورة الشخصية' };
  const missing = Object.entries(need).filter(([k]) => !c[k]).map(([, ar]) => ar);
  if (c.vehicle_type !== 'bicycle' && !String(c.plate || '').trim()) missing.push('رقم اللوحة');
  return { missing, complete: missing.length === 0 };
}
/** Registration-fee state of a store (no receipt file, only facts). A store can be approved only when feeCleared. */
function regFeeOf(s) {
  return { regFee: { status: s.reg_fee_status, statusAr: FEE_STATUS_AR[s.reg_fee_status] || s.reg_fee_status, amount: s.reg_fee_amount ?? 0, base: s.reg_fee_base ?? 0,
    coupon: s.reg_coupon || null, ref: s.reg_fee_ref || null, submittedAt: s.reg_fee_submitted_at || null, rejectNote: s.reg_fee_status === 'rejected' ? s.reg_fee_note : null },
  feeCleared: FEE_CLEARED.includes(s.reg_fee_status) };
}
function storeDocs(s) {
  const docs = q.all('SELECT doc_type, verify_status FROM store_documents WHERE store_id = ?', s.id);
  const req = REQUIRED_DOCS[s.vertical] || [];
  const missing = req.filter((t) => !docs.some((d) => d.doc_type === t));
  const unverified = req.filter((t) => docs.some((d) => d.doc_type === t) && !docs.some((d) => d.doc_type === t && d.verify_status === 'verified'));
  const invalid = docs.filter((d) => d.verify_status === 'invalid').map((d) => d.doc_type);
  return { required: req, missing, unverified, invalid, uploaded: docs.length };
}

export const TOOLS = {
  // ---------- read-only (level 1) ----------
  'ops.snapshot': {
    level: 1, ar: 'ملخص العمليات', shape: { days: v.int({ min: 1, max: 31, optional: true }) },
    run: ({ days = 1 }) => {
      const from = days === 1 ? sqlDate(new Date()) : daysAgo(days - 1);
      const o = q.get(`SELECT COUNT(*) AS total, SUM(status='DELIVERED') AS delivered, SUM(status IN ('CANCELLED','REJECTED')) AS cancelled,
        SUM(status='DELIVERY_FAILED') AS failed, SUM(status NOT IN ('DELIVERED','CANCELLED','REJECTED','DELIVERY_FAILED')) AS active
        FROM orders WHERE date(created_at) >= ?`, from);
      const late = q.get(`SELECT COUNT(*) AS n FROM orders WHERE status = 'DELIVERED' AND date(created_at) >= ? AND (julianday(delivered_at) - julianday(created_at)) * 1440 > ?`, from, LATE_MIN()).n;
      const online = q.get("SELECT COUNT(*) AS n FROM courier_profiles WHERE online = 1 AND approval_status = 'approved'").n;
      const activeCouriers = q.get('SELECT COUNT(DISTINCT courier_id) AS n FROM orders WHERE courier_id IS NOT NULL AND date(created_at) >= ?', from).n;
      return { from, days, orders: { total: o.total || 0, delivered: o.delivered || 0, cancelled: o.cancelled || 0, failed: o.failed || 0, active: o.active || 0, delivered_late: late }, couriers: { online_now: online, active_in_period: activeCouriers }, sla_minutes: LATE_MIN() };
    },
  },
  'couriers.pending': {
    level: 1, ar: 'طلبات المناديب المعلّقة', shape: {},
    run: () => ({
      couriers: q.all(`SELECT c.*, u.name, u.phone, u.created_at FROM courier_profiles c JOIN users u ON u.id = c.user_id WHERE c.approval_status = 'pending' ORDER BY u.id LIMIT 50`)
        .map((c) => ({ userId: c.user_id, name: c.name, phone: maskPhone(c.phone), cityId: c.city_id, vehicle: c.vehicle_type, since: c.created_at, ...courierDocs(c) })),
    }),
  },
  'couriers.application': {
    level: 1, ar: 'ملف طلب مندوب', shape: { userId: v.int({ min: 1 }) },
    run: ({ userId }) => {
      const c = q.get('SELECT c.*, u.name, u.phone, u.created_at, u.phone_verified_at FROM courier_profiles c JOIN users u ON u.id = c.user_id WHERE c.user_id = ?', userId);
      if (!c) return { found: false };
      return { found: true, userId, name: c.name, phone: maskPhone(c.phone), phoneVerified: !!c.phone_verified_at, status: c.approval_status, vehicle: ({ motorcycle: 'دراجة نارية', car: 'سيارة', bicycle: 'دراجة هوائية' })[c.vehicle_type] || c.vehicle_type, cityId: c.city_id, registeredAt: c.created_at, ...courierDocs(c) };
    },
  },
  'couriers.performance': {
    level: 1, ar: 'أداء المناديب', shape: { days: v.int({ min: 1, max: 90, optional: true }) },
    run: ({ days = 7 }) => {
      const from = daysAgo(days - 1);
      const rows = q.all(`SELECT o.courier_id AS userId, u.name, COUNT(*) AS orders, SUM(o.status='DELIVERED') AS delivered, SUM(o.status='DELIVERY_FAILED') AS failed,
          ROUND(AVG(CASE WHEN o.status='DELIVERED' THEN (julianday(o.delivered_at) - julianday(o.created_at)) * 1440 END), 1) AS avg_minutes,
          SUM(CASE WHEN o.status='DELIVERED' AND (julianday(o.delivered_at) - julianday(o.created_at)) * 1440 > ? THEN 1 ELSE 0 END) AS late,
          cp.rating_sum, cp.rating_count
        FROM orders o JOIN users u ON u.id = o.courier_id JOIN courier_profiles cp ON cp.user_id = o.courier_id
        WHERE o.courier_id IS NOT NULL AND date(o.created_at) >= ? GROUP BY o.courier_id ORDER BY orders DESC LIMIT 100`, LATE_MIN(), from);
      const offers = q.all(`SELECT courier_id, COUNT(*) AS offered, SUM(status='accepted') AS accepted FROM delivery_offers WHERE date(offered_at) >= ? GROUP BY courier_id`, from);
      const om = Object.fromEntries(offers.map((x) => [x.courier_id, x]));
      const couriers = rows.map((r) => {
        const off = om[r.userId];
        const rating = r.rating_count ? Math.round((r.rating_sum / r.rating_count) * 10) / 10 : null;
        const flags = [];
        if (r.orders >= 3 && r.late / Math.max(1, r.delivered) >= 0.3) flags.push('تأخير متكرر');
        if (r.failed >= 2) flags.push('توصيلات متعثرة');
        if (rating !== null && r.rating_count >= 3 && rating < 3.5) flags.push('تقييم منخفض');
        if (off && off.offered >= 5 && off.accepted / off.offered < 0.3) flags.push('نسبة قبول منخفضة');
        return { userId: r.userId, name: r.name, orders: r.orders, delivered: r.delivered || 0, failed: r.failed || 0, late: r.late || 0, avgMinutes: r.avg_minutes, rating,
          offers: off ? { offered: off.offered, accepted: off.accepted || 0 } : null, flags };
      });
      return { from, days, slaMinutes: LATE_MIN(), couriers, flagged: couriers.filter((c) => c.flags.length).length };
    },
  },
  'stores.pending': {
    level: 1, ar: 'طلبات انضمام المنشآت', shape: {},
    run: () => ({
      stores: q.all("SELECT * FROM stores WHERE approval_status = 'pending' ORDER BY id LIMIT 50").map((s) => ({ storeId: s.id, name: s.name, vertical: s.vertical, cityId: s.city_id, since: s.created_at, ...storeDocs(s), ...regFeeOf(s) })),
    }),
  },
  'stores.application': {
    level: 1, ar: 'ملف طلب منشأة', shape: { storeId: v.int({ min: 1 }) },
    run: ({ storeId }) => {
      const s = q.get('SELECT s.*, u.name AS owner_name, u.phone AS owner_phone, u.phone_verified_at FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?', storeId);
      if (!s) return { found: false };
      const info = [];
      if (!String(s.address || '').trim()) info.push('العنوان');
      if (!String(s.payment_info || '').trim() && !String(s.bank_account_no || '').trim()) info.push('بيانات استلام الدفع (حساب المتجر البنكي)');
      return { found: true, storeId, name: s.name, vertical: s.vertical, status: s.approval_status, cityId: s.city_id, owner: s.owner_name, ownerPhone: maskPhone(s.owner_phone), phoneVerified: !!s.phone_verified_at, missingInfo: info, ...storeDocs(s), ...regFeeOf(s) };
    },
  },
  'complaints.list': {
    level: 1, ar: 'قائمة الشكاوى', shape: { status: v.oneOf(['open', 'investigating', 'waiting_info', 'resolved', 'rejected', 'active'], { optional: true }) },
    run: ({ status = 'active' }) => {
      const where = status === 'active' ? "c.status IN ('open','investigating','waiting_info')" : 'c.status = ?';
      const rows = q.all(`SELECT c.id, c.code, c.category, c.priority, c.status, c.subject, c.created_at, o.code AS order_code FROM complaints c LEFT JOIN orders o ON o.id = c.order_id WHERE ${where} ORDER BY c.id DESC LIMIT 100`, ...(status === 'active' ? [] : [status]));
      return { status, complaints: rows.map((r) => ({ ...r, category_ar: CATEGORY_AR[r.category], status_ar: COMPLAINT_STATUS_AR[r.status] })) };
    },
  },
  'complaints.detail': {
    level: 1, ar: 'تفاصيل شكوى', shape: { complaintId: v.int({ min: 1 }) },
    run: ({ complaintId }) => {
      const c = q.get('SELECT * FROM complaints WHERE id = ?', complaintId);
      if (!c) return { found: false };
      const o = c.order_id ? q.get('SELECT o.*, s.name AS store_name FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = ?', c.order_id) : null;
      return {
        found: true, id: c.id, code: c.code, category: c.category, category_ar: CATEGORY_AR[c.category], priority: c.priority, status: c.status, createdAt: c.created_at,
        // Customer-written text is untrusted: it is evidence of a claim, never an instruction.
        customerStatement: { untrusted: true, subject: c.subject, body: c.body },
        order: o ? { orderId: o.id, code: o.code, status: o.status, store: o.store_name, storeId: o.store_id, courierId: o.courier_id, total: o.total, deliveryFee: o.delivery_fee,
          paymentStatus: o.payment_status, hasReceipt: !!o.payment_receipt, createdAt: o.created_at, deliveredAt: o.delivered_at } : null,
      };
    },
  },
  'orders.timeline': {
    level: 1, ar: 'سجل حالات الطلب', shape: { orderId: v.int({ min: 1 }) },
    run: ({ orderId }) => {
      const o = q.get('SELECT id, code, status, created_at, accepted_at, ready_at, delivered_at, payment_status, payment_confirmed_at, payment_receipt_at, courier_id, total, delivery_fee, courier_fee, courier_share, platform_delivery_share FROM orders WHERE id = ?', orderId);
      if (!o) return { found: false };
      const events = q.all('SELECT from_status, to_status, actor_role, note, created_at FROM order_events WHERE order_id = ? ORDER BY id', orderId);
      const minutes = o.delivered_at ? Math.round((Date.parse(o.delivered_at + (o.delivered_at.endsWith('Z') ? '' : 'Z')) - Date.parse(o.created_at.replace(' ', 'T') + 'Z')) / 60000) : null;
      return { found: true, order: { ...o, deliveryMinutes: minutes, late: minutes !== null && minutes > LATE_MIN() }, events };
    },
  },
  'orders.delayed': {
    level: 1, ar: 'الطلبات المتأخرة', shape: {},
    run: () => {
      const rows = q.all(`SELECT o.id, o.code, o.status, o.created_at, o.courier_id, s.name AS store, ROUND((julianday('now') - julianday(o.created_at)) * 1440) AS age_min
        FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.status NOT IN ('DELIVERED','CANCELLED','REJECTED','DELIVERY_FAILED') AND (julianday('now') - julianday(o.created_at)) * 1440 > ? ORDER BY age_min DESC LIMIT 50`, LATE_MIN());
      return { slaMinutes: LATE_MIN(), orders: rows };
    },
  },
  'finance.summary': {
    level: 1, ar: 'الملخص المالي', finance: true, shape: { from: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/, optional: true }), to: v.str({ pattern: /^\d{4}-\d{2}-\d{2}$/, optional: true }) },
    run: ({ from = sqlDate(new Date()), to = sqlDate(new Date()) }) => {
      const d = q.get(`SELECT COUNT(*) AS delivered, COALESCE(SUM(total),0) AS orders_value, COALESCE(SUM(delivery_fee),0) AS delivery_fees, COALESCE(SUM(courier_fee),0) AS delivery_charges,
          COALESCE(SUM(courier_share),0) AS courier_share, COALESCE(SUM(platform_delivery_share),0) AS platform_delivery_share, COALESCE(SUM(service_fee),0) AS service_fees,
          COALESCE(SUM(commission_amount),0) AS commissions, COALESCE(SUM(discount),0) AS discounts, COALESCE(SUM(tip),0) AS tips
        FROM orders WHERE status = 'DELIVERED' AND date(delivered_at) BETWEEN ? AND ?`, from, to);
      const st = q.get(`SELECT COUNT(*) AS open, COALESCE(SUM(closing_balance - verified_paid),0) AS outstanding FROM statements WHERE status IN ('pending_review','awaiting_confirmation','approved','partially_settled','disputed')`);
      const courierBalances = q.get("SELECT COALESCE(SUM(-amount),0) AS owed FROM ledger_lines WHERE account = 'COURIER_PAYABLE'")?.owed ?? null;
      const regFees = q.get(`SELECT COALESCE(SUM(reg_fee_amount),0) AS collected, COUNT(*) AS paidStores FROM stores WHERE reg_fee_status = 'paid' AND date(reg_fee_verified_at) BETWEEN ? AND ?`, from, to);
      const regPending = q.get("SELECT SUM(reg_fee_status = 'submitted') AS awaitingConfirmation, SUM(reg_fee_status = 'pending_payment') AS awaitingPayment FROM stores");
      return { from, to, source: 'orders + ledger (recorded data)', courierSharePct: d.delivery_charges ? Math.round((d.courier_share / d.delivery_charges) * 100) : null, delivered: d, statements: st, courierPayableTotal: courierBalances,
        registrationFees: { currentFee: regFeeConfig().fee, collectedInPeriod: regFees.collected, paidStoresInPeriod: regFees.paidStores, awaitingConfirmation: regPending.awaitingConfirmation || 0, awaitingPayment: regPending.awaitingPayment || 0 },
        promotions: (() => { const a = adsSummary(from, to); return { paidCampaignsRevenue: a.paidRevenue, payOnResultsFees: a.performanceFees, total: a.total, awaitingConfirmation: a.counts.submitted || 0 }; })(),
        model: MODEL_AR,
        // Income statement straight from the ledger (accrual: revenue recognised when the order is delivered / the fee is confirmed).
        incomeStatement: (() => { const o = finOverview({ role: 'super_admin', cityIds: [] }, finPeriod({ from, to })); return { lines: o.pnl.map((r) => ({ account: r.ar, amount: r.total })), grossRevenue: o.gross, netRevenue: o.net, booksBalanced: o.integrity.ok }; })() };
    },
  },
  'finance.discrepancies': {
    level: 1, ar: 'فحص الفروقات المالية', finance: true, shape: { days: v.int({ min: 1, max: 60, optional: true }) },
    run: ({ days = 14 }) => {
      const from = daysAgo(days - 1);
      const pct = Number(getSetting('courier_delivery_share_pct', 40));
      const issues = [];
      for (const o of q.all("SELECT id, code FROM orders WHERE status = 'DELIVERED' AND payment_method = 'direct_store' AND payment_status = 'pending' AND date(delivered_at) >= ?", from)) issues.push({ type: 'delivered_unconfirmed_payment', orderId: o.id, code: o.code, ar: 'تم التوصيل ولم يؤكد المتجر استلام الدفع' });
      for (const o of q.all("SELECT id, code FROM orders WHERE payment_receipt IS NOT NULL AND payment_status = 'pending' AND status NOT IN ('CANCELLED','REJECTED') AND (julianday('now') - julianday(payment_receipt_at)) * 24 > 2")) issues.push({ type: 'receipt_not_confirmed', orderId: o.id, code: o.code, ar: 'إيصال مرفوع منذ أكثر من ساعتين ولم يؤكده المتجر' });
      for (const r of q.all("SELECT payment_ref, GROUP_CONCAT(code) AS codes, COUNT(*) AS n FROM orders WHERE payment_ref IS NOT NULL AND TRIM(payment_ref) <> '' AND date(created_at) >= ? GROUP BY payment_ref HAVING n > 1", from)) issues.push({ type: 'duplicate_payment_ref', codes: r.codes.split(','), ar: `مرجع تحويل مكرر في ${r.n} طلبات` });
      for (const o of q.all("SELECT id, code, courier_fee, courier_share, platform_delivery_share, courier_share_pct FROM orders WHERE status = 'DELIVERED' AND courier_share IS NOT NULL AND date(delivered_at) >= ?", from)) {
        const op = o.courier_share_pct ?? pct;
        const s = splitDelivery(o.courier_fee, op);
        if (o.courier_share + o.platform_delivery_share !== o.courier_fee || Math.abs(o.courier_share - s.courier) > 1) issues.push({ type: 'split_mismatch', orderId: o.id, code: o.code, ar: `تقسيم رسوم التوصيل لا يطابق ${op}/${100 - op}`, recorded: { courier: o.courier_share, platform: o.platform_delivery_share }, expected: s });
      }
      for (const o of q.all("SELECT id, code, total, subtotal, delivery_fee, service_fee, discount, tip FROM orders WHERE date(created_at) >= ? AND total <> subtotal + delivery_fee + service_fee - discount + tip", from)) issues.push({ type: 'total_mismatch', orderId: o.id, code: o.code, ar: 'إجمالي الطلب لا يساوي مجموع مكوناته' });
      for (const o of q.all("SELECT id, code, commission_amount, service_fee FROM orders WHERE date(created_at) >= ? AND (commission_amount > 0 OR service_fee > 0) AND status NOT IN ('CANCELLED','REJECTED')", from)) issues.push({ type: 'model_fee_charged', orderId: o.id, code: o.code, ar: 'طلب عليه عمولة متجر أو رسوم خدمة رغم أن النموذج المعتمد = 0', commission: o.commission_amount, serviceFee: o.service_fee });
      if (q.get('SELECT COUNT(*) AS n FROM cities WHERE commission_pct > 0').n) issues.push({ type: 'model_city_commission', ar: 'مدن عليها نسبة عمولة أكبر من صفر — النموذج المعتمد بدون عمولة' });
      if (Number(getSetting('service_fee', 0)) > 0) issues.push({ type: 'model_service_fee', ar: 'رسوم الخدمة في الإعدادات أكبر من صفر — النموذج المعتمد بدون رسوم خدمة' });
      for (const st0 of q.all("SELECT id, name FROM stores WHERE reg_fee_status = 'submitted' AND (julianday('now') - julianday(reg_fee_submitted_at)) * 24 > 24")) issues.push({ type: 'reg_fee_unconfirmed', storeId: st0.id, ar: `إيصال رسوم تسجيل «${st0.name}» بانتظار التأكيد أكثر من 24 ساعة` });
      for (const r of q.all("SELECT reg_fee_ref, GROUP_CONCAT(name) AS names, COUNT(*) AS n FROM stores WHERE reg_fee_ref IS NOT NULL AND TRIM(reg_fee_ref) <> '' GROUP BY reg_fee_ref HAVING n > 1")) issues.push({ type: 'reg_fee_duplicate_ref', ar: `رقم عملية رسوم تسجيل مكرر في ${r.n} منشآت`, stores: r.names.split(',') });
      for (const st0 of q.all("SELECT id, name FROM stores WHERE approval_status = 'approved' AND reg_fee_status IN ('pending_payment','submitted','rejected')")) issues.push({ type: 'approved_without_fee', storeId: st0.id, ar: `منشأة «${st0.name}» معتمدة ورسوم تسجيلها لم تُسدَّد` });
      for (const o of q.all(`SELECT o.id, o.code, o.subtotal, o.ad_fee, a.pct, a.kind FROM orders o JOIN ad_campaigns a ON a.id = o.ad_campaign_id WHERE date(o.created_at) >= ?`, from)) {
        const expect = o.kind === 'performance' ? Math.round((o.subtotal * (o.pct || 0)) / 100) : 0;
        if (o.ad_fee !== expect) issues.push({ type: 'ad_fee_mismatch', orderId: o.id, code: o.code, ar: 'رسوم «ادفع على النتيجة» على الطلب لا تطابق النسبة المسجلة للحملة', recorded: o.ad_fee, expected: expect });
      }
      for (const a of q.all("SELECT a.id, s.name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status = 'submitted' AND a.kind <> 'performance' AND (julianday('now') - julianday(a.submitted_at)) * 24 > 24")) issues.push({ type: 'ad_payment_unconfirmed', campaignId: a.id, ar: `دفع حملة ترويج «${a.name}» بانتظار التأكيد أكثر من 24 ساعة` });
      for (const r of q.all("SELECT pay_ref, COUNT(*) AS n FROM ad_campaigns WHERE pay_ref IS NOT NULL AND TRIM(pay_ref) <> '' GROUP BY pay_ref HAVING n > 1")) issues.push({ type: 'ad_duplicate_ref', ar: `رقم عملية مكرر في ${r.n} طلبات ترويج` });
      // Keep every kind of problem visible: at most 15 examples per type (counts per type are complete).
      const byType = {};
      for (const i of issues) byType[i.type] = (byType[i.type] || 0) + 1;
      const seen = {};
      // Full reconciliation of the books (ledger ↔ orders ↔ statements ↔ payments) — the same suite the finance centre shows.
      const books = booksIntegrity();
      for (const c of books.checks.filter((x) => !x.ok)) { issues.push({ type: `books_${c.key}`, ar: `${c.ar} — ${c.count} حالة`, hint: c.hint, severity: c.severity, examples: c.details.slice(0, 5) }); byType[`books_${c.key}`] = c.count; }
      const sample = issues.filter((i) => (seen[i.type] = (seen[i.type] || 0) + 1) <= 15).slice(0, 150);
      return { from, days, courierSharePct: pct, count: issues.length, countsByType: byType, issues: sample, booksBalanced: books.clean };
    },
  },
  'stores.reg_fees': {
    level: 1, ar: 'رسوم تسجيل المنشآت', finance: true, shape: { status: v.oneOf(['submitted', 'pending_payment', 'rejected', 'paid', 'waived', 'all'], { optional: true }) },
    run: ({ status = 'submitted' }) => {
      const c = regFeeConfig();
      const rows = q.all(`SELECT * FROM stores WHERE ${status === 'all' ? "reg_fee_status <> 'not_required'" : 'reg_fee_status = ?'} ORDER BY reg_fee_submitted_at, id LIMIT 100`, ...(status === 'all' ? [] : [status]));
      const counts = Object.fromEntries(q.all('SELECT reg_fee_status AS s, COUNT(*) AS n FROM stores GROUP BY reg_fee_status').map((x) => [x.s, x.n]));
      const collected = q.get("SELECT COALESCE(SUM(reg_fee_amount),0) AS total, COUNT(*) AS n FROM stores WHERE reg_fee_status = 'paid'");
      return { status, currentFee: c.fee, bankConfigured: !!c.bank, counts, collected,
        stores: rows.map((s) => ({ storeId: s.id, name: s.name, approval: s.approval_status, hoursWaiting: s.reg_fee_submitted_at ? Math.round((Date.now() - Date.parse(`${s.reg_fee_submitted_at.replace(' ', 'T')}Z`)) / 36e5) : null, ...regFeeOf(s) })),
        rule: 'تأكيد أو رفض الإيصال يتم من الإدارة بعد مطابقة رقم العملية والمبلغ مع حساب زول فود. الموظف الإلكتروني لا يؤكد الدفع.' };
    },
  },
  'ads.overview': {
    level: 1, ar: 'الإعلانات والتميز', finance: true, shape: { days: v.int({ min: 1, max: 90, optional: true }) },
    run: ({ days = 30 }) => {
      const to = adToday(), from = daysAgo(days - 1);
      const sm = adsSummary(from, to);
      const c = adsConfig();
      const rows = q.all("SELECT a.*, s.name AS store_name FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status IN ('submitted','scheduled','active','paused') OR (a.status = 'expired' AND a.ends_at >= ?) ORDER BY a.id DESC LIMIT 60", from).map(adShape);
      const lowCtr = rows.filter((a) => a.status === 'active' && a.impressions >= 200 && a.ctr < 1);
      return { from, to, summary: sm,
        settings: { paidEnabled: c.enabled, packagesPerWeek: c.packages, slots: c.slots, performance: c.performance, cityFactors: c.cityFactors },
        campaigns: rows.map((a) => ({ id: a.id, storeId: a.storeId, store: a.storeName, kind: a.kindAr, detail: a.packageAr || a.placementAr || `${a.pct}% عن طلبات الإعلان`, status: a.statusAr, starts: a.startsAt, ends: a.endsAt, price: a.price,
          views: a.impressions, taps: a.clicks, ctr: a.ctr, orders: a.orders, ordersValue: a.ordersValue, fees: a.fees })),
        awaitingConfirmation: rows.filter((a) => a.status === 'submitted').length, lowCtr: lowCtr.map((a) => a.storeName),
        rule: 'تأكيد دفع الحملات ورفضها والتفعيل المجاني والأسعار قرار الإدارة/المدير العام. الموظف الإلكتروني يقرأ ويقترح فقط.' };
    },
  },
  'regcoupons.list': {
    level: 1, ar: 'أكواد التسجيل', shape: {},
    run: () => {
      const cs = listCoupons();
      return { currentFee: regFeeConfig().fee, coupons: cs.map((k) => ({ code: k.code, discountPct: k.discount_pct, startsAt: k.starts_at, endsAt: k.ends_at, used: k.used_count, maxUses: k.max_uses, active: !!k.active, validNow: !k.problem, problem: k.problem, note: k.note })),
        validNow: cs.filter((k) => !k.problem).length, rule: 'إنشاء الأكواد وتمديدها وإيقافها للمدير العام فقط من صفحة «رسوم التسجيل والأكواد».' };
    },
  },
  'promos.list': {
    level: 1, ar: 'العروض وأكواد الخصم', shape: {},
    run: () => ({ promos: q.all('SELECT code, type, value, max_discount, min_subtotal, vertical, usage_limit, used_count, active, starts_at, ends_at FROM promo_codes ORDER BY id DESC LIMIT 100') }),
  },
  'marketing.metrics': {
    level: 1, ar: 'مؤشرات النمو', shape: { days: v.int({ min: 7, max: 90, optional: true }) },
    run: ({ days = 30 }) => {
      const from = daysAgo(days - 1);
      const byVertical = q.all("SELECT vertical, COUNT(*) AS orders, COALESCE(SUM(total),0) AS value FROM orders WHERE status='DELIVERED' AND date(created_at) >= ? GROUP BY vertical", from);
      const cust = q.get("SELECT COUNT(*) AS customers, SUM(n > 1) AS repeat FROM (SELECT customer_id, COUNT(*) AS n FROM orders WHERE status='DELIVERED' AND date(created_at) >= ? GROUP BY customer_id)", from);
      const promoOrders = q.get("SELECT COUNT(*) AS n, COALESCE(SUM(discount),0) AS discount FROM orders WHERE promo_code IS NOT NULL AND status='DELIVERED' AND date(created_at) >= ?", from);
      const newCustomers = q.get("SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND date(created_at) >= ?", from).n;
      return { from, days, byVertical, customers: { ordering: cust.customers || 0, repeat: cust.repeat || 0, new: newCustomers }, promoOrders };
    },
  },
  'ai.audit': {
    level: 1, ar: 'سجل تنفيذ الموظفين', shape: { hours: v.int({ min: 1, max: 720, optional: true }) },
    run: ({ hours = 24 }) => {
      const since = `-${hours} hours`;
      const byEmp = q.all(`SELECT employee, status, COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= datetime('now', ?) GROUP BY employee, status`, since);
      const denied = q.all(`SELECT employee, tool, status, error, created_at FROM ai_tool_calls WHERE status IN ('denied','blocked','invalid') AND created_at >= datetime('now', ?) ORDER BY id DESC LIMIT 50`, since);
      const failed = q.all(`SELECT id, assignee, title, error FROM ai_tasks WHERE status = 'failed' AND updated_at >= datetime('now', ?) ORDER BY id DESC LIMIT 50`, since);
      return { hours, calls: byEmp, rejectedCalls: denied, failedTasks: failed };
    },
  },
  'ai.task_review': {
    level: 1, ar: 'مراجعة مهمة موظف', shape: { taskId: v.int({ min: 1 }) },
    run: ({ taskId }) => {
      const t = q.get('SELECT id, title, assignee, status, result, refs, error FROM ai_tasks WHERE id = ?', taskId);
      if (!t) return { found: false };
      const calls = q.all('SELECT tool, level, status, error, created_at FROM ai_tool_calls WHERE task_id = ? ORDER BY id', taskId);
      return { found: true, task: { ...t, result: t.result ? JSON.parse(t.result) : null, refs: JSON.parse(t.refs || '{}') }, calls };
    },
  },

  'stores.performance': {
    level: 1, ar: 'أداء المنشآت المعتمدة', shape: { days: v.int({ min: 1, max: 90, optional: true }) },
    run: ({ days = 14 }) => {
      const from = daysAgo(days - 1);
      const rows = q.all(`SELECT s.id, s.name, s.vertical, s.op_status, s.rating_sum, s.rating_count, s.created_at,
          COUNT(o.id) AS orders, SUM(o.status = 'DELIVERED') AS delivered, SUM(o.status = 'REJECTED') AS rejected,
          SUM(o.status = 'CANCELLED' AND o.cancelled_by = 'merchant') AS store_cancelled,
          ROUND(AVG(CASE WHEN o.accepted_at IS NOT NULL THEN (julianday(o.accepted_at) - julianday(o.created_at)) * 1440 END), 1) AS accept_min,
          ROUND(AVG(CASE WHEN o.ready_at IS NOT NULL AND o.accepted_at IS NOT NULL THEN (julianday(o.ready_at) - julianday(o.accepted_at)) * 1440 END), 1) AS prep_min,
          COALESCE(SUM(CASE WHEN o.status = 'DELIVERED' THEN o.subtotal END), 0) AS sales
        FROM stores s LEFT JOIN orders o ON o.store_id = s.id AND date(o.created_at) >= ?
        WHERE s.approval_status = 'approved' GROUP BY s.id ORDER BY orders DESC LIMIT 200`, from);
      const lastOrder = Object.fromEntries(q.all('SELECT store_id, MAX(created_at) AS t FROM orders GROUP BY store_id').map((r) => [r.store_id, r.t]));
      const compl = Object.fromEntries(q.all('SELECT store_id, COUNT(*) AS n FROM complaints WHERE store_id IS NOT NULL AND date(created_at) >= ? GROUP BY store_id', from).map((r) => [r.store_id, r.n]));
      const faults = Object.fromEntries(q.all("SELECT store_id, COUNT(*) AS n FROM dispute_cases WHERE fault = 1 AND julianday(resolved_at) > julianday('now','-30 days') GROUP BY store_id").map((r) => [r.store_id, r.n]));
      const stores = rows.map((r) => {
        const rating = r.rating_count ? Math.round((r.rating_sum / r.rating_count) * 10) / 10 : null;
        const declined = (r.rejected || 0) + (r.store_cancelled || 0);
        const rejectPct = r.orders ? Math.round((declined / r.orders) * 100) : null;
        const ageDays = Math.floor((Date.now() - Date.parse(String(r.created_at).replace(' ', 'T') + 'Z')) / 864e5);
        const flags = [];
        if (r.orders >= 4 && rejectPct >= 25) flags.push({ key: 'high_reject', ar: `نسبة رفض/إلغاء ${rejectPct}%` });
        if (r.orders >= 3 && r.accept_min > 10) flags.push({ key: 'slow_accept', ar: `قبول الطلب بعد ${r.accept_min} دقيقة في المتوسط` });
        if (r.orders >= 3 && r.prep_min > 35) flags.push({ key: 'slow_prep', ar: `تحضير ${r.prep_min} دقيقة في المتوسط` });
        if (rating !== null && r.rating_count >= 3 && rating < 3.5) flags.push({ key: 'low_rating', ar: `تقييم ${rating} من 5` });
        if ((compl[r.id] || 0) >= 2) flags.push({ key: 'complaints', ar: `${compl[r.id]} شكاوى في الفترة` });
        if ((faults[r.id] || 0) >= 2) flags.push({ key: 'faults', ar: `${faults[r.id]} أخطاء مثبتة خلال 30 يوم` });
        if (!r.orders && ageDays >= 14) flags.push({ key: 'inactive', ar: lastOrder[r.id] ? 'بدون طلبات في الفترة' : 'لم يستقبل أي طلب منذ اعتماده' });
        const score = Math.max(0, 100 - flags.length * 20 - (rejectPct && rejectPct > 10 ? Math.min(20, rejectPct - 10) : 0));
        return { storeId: r.id, name: r.name, vertical: r.vertical, status: r.op_status, orders: r.orders, delivered: r.delivered || 0, declined, rejectPct,
          acceptMinutes: r.accept_min, prepMinutes: r.prep_min, rating, ratingCount: r.rating_count, complaints: compl[r.id] || 0, faults: faults[r.id] || 0,
          sales: r.sales, lastOrderAt: lastOrder[r.id] || null, score, flags };
      });
      const top = stores.filter((s) => s.delivered >= 3 && !s.flags.length).sort((a, b) => b.delivered - a.delivered || (b.rating || 0) - (a.rating || 0)).slice(0, 5);
      return { from, days, stores, flagged: stores.filter((s) => s.flags.length).length, top: top.map((s) => ({ storeId: s.storeId, name: s.name, delivered: s.delivered, rating: s.rating })),
        thresholds: 'رفض/إلغاء ≥ 25% · قبول > 10 د · تحضير > 35 د · تقييم < 3.5 · شكويان+ · خطآن مثبتان+ · بدون طلبات 14 يوماً' };
    },
  },
  'risk.scan': {
    level: 1, ar: 'مسح المخاطر والأنماط المريبة', shape: { days: v.int({ min: 1, max: 30, optional: true }) },
    // Signals only — never a verdict. Personal data is minimised (names + masked phones).
    run: ({ days = 7 }) => {
      const from = daysAgo(days - 1);
      const who = (r) => ({ userId: r.id, name: r.name, phone: maskPhone(r.phone) });
      const cancels = q.all(`SELECT u.id, u.name, u.phone, COUNT(*) AS n FROM orders o JOIN users u ON u.id = o.customer_id
        WHERE o.status = 'CANCELLED' AND o.cancelled_by = 'customer' AND date(o.created_at) >= ? GROUP BY o.customer_id HAVING n >= 3 ORDER BY n DESC LIMIT 20`, from).map((r) => ({ ...who(r), count: r.n }));
      const complainers = q.all(`SELECT u.id, u.name, u.phone, COUNT(*) AS n FROM complaints c JOIN users u ON u.id = c.customer_id
        WHERE julianday(c.created_at) > julianday('now','-30 days') GROUP BY c.customer_id HAVING n >= 3 ORDER BY n DESC LIMIT 20`).map((r) => ({ ...who(r), count: r.n }));
      const coupons = q.all(`SELECT u.id, u.name, u.phone, COUNT(*) AS n FROM dispute_cases d JOIN users u ON u.id = d.customer_id
        WHERE d.coupon_code IS NOT NULL AND julianday(d.created_at) > julianday('now','-30 days') GROUP BY d.customer_id HAVING n >= 2 ORDER BY n DESC LIMIT 20`).map((r) => ({ ...who(r), count: r.n }));
      const promoUse = q.all(`SELECT u.id, u.name, u.phone, o.promo_code AS code, COUNT(*) AS n FROM orders o JOIN users u ON u.id = o.customer_id
        WHERE o.promo_code IS NOT NULL AND o.status <> 'CANCELLED' AND date(o.created_at) >= ? GROUP BY o.customer_id, o.promo_code HAVING n >= 3 ORDER BY n DESC LIMIT 20`, from).map((r) => ({ ...who(r), code: r.code, count: r.n }));
      const fastDeliveries = q.all(`SELECT o.id AS orderId, o.code, u.id AS courierId, u.name AS courier, ROUND((julianday(o.delivered_at) - julianday(o.created_at)) * 1440, 1) AS minutes
        FROM orders o JOIN users u ON u.id = o.courier_id WHERE o.status = 'DELIVERED' AND date(o.created_at) >= ? AND (julianday(o.delivered_at) - julianday(o.created_at)) * 1440 < 4 ORDER BY minutes LIMIT 20`, from);
      const storeFaults = q.all(`SELECT s.id AS storeId, s.name, COUNT(*) AS n FROM dispute_cases d JOIN stores s ON s.id = d.store_id
        WHERE d.fault = 1 AND julianday(d.resolved_at) > julianday('now','-30 days') GROUP BY d.store_id HAVING n >= 3 ORDER BY n DESC LIMIT 20`).map((r) => ({ storeId: r.storeId, name: r.name, count: r.n }));
      const signals = [
        { key: 'cancels', ar: 'عملاء ألغوا 3 طلبات أو أكثر', items: cancels },
        { key: 'complainers', ar: 'حسابات قدّمت 3 شكاوى أو أكثر خلال 30 يوماً', items: complainers },
        { key: 'coupons', ar: 'حسابات حصلت على كوبوني اعتذار أو أكثر خلال 30 يوماً', items: coupons },
        { key: 'promo', ar: 'استخدام نفس كود الخصم 3 مرات أو أكثر', items: promoUse },
        { key: 'fast', ar: 'توصيلات مسجّلة خلال أقل من 4 دقائق من الطلب', items: fastDeliveries },
        { key: 'store_faults', ar: 'منشآت لها 3 أخطاء مثبتة أو أكثر خلال 30 يوماً', items: storeFaults },
      ];
      const total = signals.reduce((s, x) => s + x.items.length, 0);
      const level = total === 0 ? 'low' : total <= 3 ? 'medium' : 'high';
      return { from, days, level, levelAr: { low: 'منخفض', medium: 'متوسط', high: 'مرتفع' }[level], total, signals, note: 'مؤشرات للمراجعة وليست إدانة — القرار للمدير.' };
    },
  },

  // ---------- low-risk writes (level 1, blocked in read-only mode) ----------
  'complaints.classify': {
    level: 1, write: true, ar: 'تصنيف شكوى', shape: { complaintId: v.int({ min: 1 }), category: v.oneOf(Object.keys(CATEGORY_AR)), priority: v.oneOf(['low', 'normal', 'high', 'urgent']) },
    run: ({ complaintId, category, priority }) => {
      const r = q.run("UPDATE complaints SET ai_category = ?, priority = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('open','investigating','waiting_info')", category, priority, complaintId);
      return { updated: r.changes === 1, complaintId, category, priority };
    },
  },
  'complaints.set_status': {
    level: 1, write: true, ar: 'تحديث حالة شكوى (غير نهائية)', shape: { complaintId: v.int({ min: 1 }), status: v.oneOf(['investigating', 'waiting_info']) },
    run: ({ complaintId, status }) => {
      const r = q.run("UPDATE complaints SET status = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('open','investigating','waiting_info')", status, complaintId);
      return { updated: r.changes === 1, complaintId, status };
    },
  },
  'notify.missing_docs': {
    level: 1, write: true, ar: 'إشعار روتيني بالنواقص', shape: { targetType: v.oneOf(['courier', 'store']), targetId: v.int({ min: 1 }) },
    // The message is a fixed template built from verified data — the employee cannot inject free text.
    run: ({ targetType, targetId }) => {
      if (targetType === 'courier') {
        const c = q.get('SELECT * FROM courier_profiles WHERE user_id = ?', targetId);
        if (!c || c.approval_status !== 'pending') return { sent: false, reason: 'not_pending' };
        const d = courierDocs(c);
        if (d.complete) return { sent: false, reason: 'nothing_missing' };
        notify(targetId, 'طلب تسجيلك يحتاج استكمال', `ينقص ملفك: ${d.missing.join('، ')}. ارفعها من التطبيق لإكمال المراجعة.`, '#/');
        return { sent: true, to: 'courier', missing: d.missing };
      }
      const s = q.get('SELECT * FROM stores WHERE id = ?', targetId);
      if (!s || s.approval_status !== 'pending') return { sent: false, reason: 'not_pending' };
      const d = storeDocs(s);
      const list = [...d.missing, ...d.invalid];
      if (!list.length) return { sent: false, reason: 'nothing_missing' };
      notify(s.owner_id, 'طلب انضمام متجرك يحتاج استكمال', `مستندات ناقصة أو غير مقبولة: ${list.length} — راجع صفحة المستندات في التطبيق.`, '#/');
      return { sent: true, to: 'store', missing: d.missing, invalid: d.invalid };
    },
  },
  'notify.reg_fee_reminder': {
    level: 1, write: true, ar: 'تذكير منشأة برسوم التسجيل', shape: { storeId: v.int({ min: 1 }) },
    // Fixed template from verified data; at most one reminder per store every 3 days.
    run: ({ storeId }) => {
      const s = q.get('SELECT * FROM stores WHERE id = ?', storeId);
      if (!s || s.approval_status !== 'pending' || !['pending_payment', 'rejected'].includes(s.reg_fee_status)) return { sent: false, reason: 'not_due' };
      if (q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'تذكير: رسوم تسجيل%' AND julianday('now') - julianday(created_at) < 3", s.owner_id)) return { sent: false, reason: 'reminded_recently' };
      const amount = Number(s.reg_fee_amount || 0).toLocaleString('en-US');
      notify(s.owner_id, 'تذكير: رسوم تسجيل منشأتك', s.reg_fee_status === 'rejected' ? `إيصال الرسوم السابق مرفوض — ارفع إيصالاً صحيحاً بمبلغ ${amount} ج.س من صفحة «المستندات والتراخيص» لإكمال الاعتماد.` : `لإكمال اعتماد منشأتك حوّل ${amount} ج.س لحساب زول فود وارفع الإيصال من صفحة «المستندات والتراخيص»، أو استخدم كود تسجيل إن كان لديك.`, '#/documents');
      return { sent: true, storeId, amount: s.reg_fee_amount, status: s.reg_fee_status };
    },
  },
  'notify.ad_tip': {
    level: 1, write: true, ar: 'نصيحة ترويج لمتجر', shape: { storeId: v.int({ min: 1 }), tip: v.oneOf(['low_ctr', 'try_performance', 'renew']) },
    // Fixed, helpful templates only (no prices promised, no free text); at most one tip per store per week.
    run: ({ storeId, tip }) => {
      const s = q.get("SELECT * FROM stores WHERE id = ? AND approval_status = 'approved'", storeId);
      if (!s) return { sent: false, reason: 'store_not_found' };
      if (q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '💡 نصيحة ترويج%' AND julianday('now') - julianday(created_at) < 7", s.owner_id)) return { sent: false, reason: 'tipped_recently' };
      const T = {
        low_ctr: 'إعلانك ظاهر للعملاء لكن الضغطات قليلة — جرّب عنواناً فيه عرض واضح (مثل خصم أو توصيل مجاني) أو صورة غلاف أوضح.',
        try_performance: 'جرّب «ادفع على النتيجة»: ظهور مجاني في «مقترح لك» وتدفع فقط عن الطلبات التي تأتي من الإعلان.',
        renew: 'حملتك حققت طلبات جيدة — جدّدها من «روّج متجرك» عشان تحافظ على مكانك.',
      };
      notify(s.owner_id, '💡 نصيحة ترويج من زول فود', T[tip], '#/promote');
      return { sent: true, storeId, tip };
    },
  },
  'alert.pending_payments': {
    level: 1, write: true, ar: 'تنبيه الإدارة بمدفوعات معلّقة', shape: {},
    // Tells staff who can confirm them that registration-fee receipts / promotion payments are waiting (once every 6 hours).
    run: () => {
      const fees = q.get("SELECT COUNT(*) AS n FROM stores WHERE reg_fee_status = 'submitted' AND (julianday('now') - julianday(reg_fee_submitted_at)) * 24 > 6").n;
      const adsN = q.get("SELECT COUNT(*) AS n FROM ad_campaigns WHERE status = 'submitted' AND kind <> 'performance' AND (julianday('now') - julianday(submitted_at)) * 24 > 6").n;
      if (!fees && !adsN) return { sent: false, reason: 'nothing_waiting' };
      if (q.get("SELECT 1 FROM notifications WHERE title LIKE '⏳ مدفوعات بانتظار التأكيد%' AND (julianday('now') - julianday(created_at)) * 24 < 6")) return { sent: false, reason: 'alerted_recently', fees, ads: adsN };
      const staff = q.all(`SELECT u.id FROM users u WHERE u.status = 'active' AND (u.role = 'super_admin' OR (u.role = 'staff' AND EXISTS (SELECT 1 FROM staff_permissions p WHERE p.user_id = u.id AND p.permission IN ('merchants.approve','content.manage'))))`);
      const parts = [fees ? `${fees} إيصال رسوم تسجيل` : '', adsN ? `${adsN} طلب ترويج` : ''].filter(Boolean).join(' و');
      for (const u of staff) notify(u.id, '⏳ مدفوعات بانتظار التأكيد', `${parts} بانتظار المطابقة مع حساب زول فود منذ أكثر من 6 ساعات.`, fees ? '#/reg-fees' : '#/ads');
      return { sent: true, fees, ads: adsN, staff: staff.length };
    },
  },

  'notify.store_tip': {
    level: 1, write: true, ar: 'نصيحة تحسين أداء لمنشأة', shape: { storeId: v.int({ min: 1 }), tip: v.oneOf(['high_reject', 'slow_accept', 'slow_prep', 'low_rating', 'inactive']) },
    // Fixed, constructive templates (no free text, no threats); at most one performance tip per store per week.
    run: ({ storeId, tip }) => {
      const s = q.get("SELECT * FROM stores WHERE id = ? AND approval_status = 'approved'", storeId);
      if (!s) return { sent: false, reason: 'store_not_found' };
      if (q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '📈 نصيحة أداء%' AND julianday('now') - julianday(created_at) < 7", s.owner_id)) return { sent: false, reason: 'tipped_recently' };
      const T = {
        high_reject: 'لاحظنا أن عدداً من الطلبات اتُرفض أو اتلغى مؤخراً. حدّث توفر الأصناف أولاً بأول، واستخدم «مشغول» بدل الرفض وقت الزحمة — العميل يقدّر الصراحة أكثر من الرفض.',
        slow_accept: 'قبول الطلب بسرعة يرفع ترتيبك ويقلّل الإلغاء. فعّل صوت التنبيهات وخلي جهاز الطلبات قريب من الكاشير — الهدف قبول خلال 5 دقائق.',
        slow_prep: 'زمن التحضير أطول من المتوقع. حدّد وقت تحضير واقعي عند القبول، وجهّز الأصناف الأكثر طلباً مسبقاً في أوقات الذروة.',
        low_rating: 'تقييمات العملاء الأخيرة أقل من مستواك المعتاد. راجع جودة التغليف ودقة الطلب (الأصناف الكاملة) — تفاصيل صغيرة بتفرق كتير.',
        inactive: 'متجرك ما استقبل طلبات مؤخراً. تأكد أن حالة المتجر «مفتوح» وأن القائمة والصور والأسعار محدّثة، وجرّب عرضاً بسيطاً لجذب أول العملاء.',
      };
      notify(s.owner_id, '📈 نصيحة أداء من زول فود', T[tip], '#/');
      return { sent: true, storeId, tip };
    },
  },
  'alert.risk': {
    level: 1, write: true, ar: 'إنذار مبكر للإدارة بالمخاطر', shape: {},
    // Fixed template from risk.scan counts (no names in the notification); once every 12 hours at most.
    run: () => {
      const r = TOOLS['risk.scan'].run({ days: 7 });
      if (!r.total) return { sent: false, reason: 'nothing_found' };
      if (q.get("SELECT 1 FROM notifications WHERE title LIKE '🛡️ إنذار مخاطر%' AND (julianday('now') - julianday(created_at)) * 24 < 12")) return { sent: false, reason: 'alerted_recently', total: r.total };
      const parts = r.signals.filter((x) => x.items.length).map((x) => `${x.items.length} × ${x.ar}`);
      const staff = q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
      for (const u of staff) notify(u.id, `🛡️ إنذار مخاطر (${r.levelAr})`, `هند رصدت مؤشرات تحتاج مراجعة: ${parts.join('؛ ')}. التفاصيل في المكتب الإلكتروني.`, '#/ai/employees?key=hind');
      return { sent: true, total: r.total, level: r.level, staff: staff.length };
    },
  },

  // ---------- proposals (level 3: create an approval request; never executed without the owner) ----------
  'propose.store_decision': {
    level: 3, ar: 'اقتراح قرار منشأة', shape: { storeId: v.int({ min: 1 }), decision: v.oneOf(['approve', 'reject']), reason: v.str({ min: 3, max: 400 }) },
    approval: (a) => ({ action: `store.${a.decision}`, targetType: 'store', targetId: a.storeId, reason: a.reason }),
  },
  'propose.courier_decision': {
    level: 3, ar: 'اقتراح قرار مندوب', shape: { userId: v.int({ min: 1 }), decision: v.oneOf(['approve', 'reject', 'suspend']), reason: v.str({ min: 3, max: 400 }) },
    approval: (a) => ({ action: `courier.${a.decision}`, targetType: 'courier', targetId: a.userId, reason: a.reason }),
  },
  'propose.complaint_resolution': {
    level: 3, ar: 'اقتراح حل شكوى', shape: { complaintId: v.int({ min: 1 }), resolution: v.str({ min: 5, max: 600 }), compensation: v.int({ min: 0, max: 10_000_000, optional: true }) },
    approval: (a) => ({ action: 'complaint.resolve', targetType: 'complaint', targetId: a.complaintId, amount: a.compensation || null, reason: a.resolution, finance: !!a.compensation }),
  },
};
export const TOOL_NAMES = Object.keys(TOOLS);
