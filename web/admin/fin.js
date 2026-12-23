// «المركز المالي» — one place for every money question, built like a finance department's workbook:
// summary & income statement, order register, store and courier balances, fees & ads, general ledger, and the
// reconciliation suite. Every figure comes from the double-entry ledger on the server (lib/finance.js).
import { html, mount, money, toast, busy, confirmDialog, fmtDateTime } from '/shared/ui.js';
import { xtable, acct } from './xtable.js';

const PRESETS = [['today', 'اليوم'], ['yesterday', 'أمس'], ['week', 'هذا الأسبوع'], ['last_week', 'الأسبوع الماضي'], ['month', 'هذا الشهر'], ['last_month', 'الشهر الماضي'], ['year', 'هذا العام']];
const TABS = [['overview', '📊', 'الملخص وقائمة الدخل'], ['orders', '🧾', 'سجل الطلبات المالي'], ['stores', '🏪', 'أرصدة المتاجر'], ['couriers', '🛵', 'أرصدة المناديب'],
  ['other', '💳', 'رسوم التسجيل والإعلانات'], ['ledger', '📚', 'دفتر الأستاذ'], ['integrity', '🛡️', 'سلامة الدفاتر']];
const SEG = { restaurant: '🍽️ المطاعم', pharmacy: '💊 الصيدليات', supermarket: '🛒 السوبرماركت', beauty: '💄 صحة وجمال', fashion: '👗 الأزياء', other: '🏢 أخرى' };
const nf = new Intl.NumberFormat('en-US');
const KEY_AR = { id: 'المعرّف', code: 'الطلب', journal: 'القيد', journals: 'عدد القيود', diff: 'الفرق', status: 'الحالة', name: 'الاسم', store: 'المتجر', storeId: 'رقم المتجر', courierId: 'رقم المندوب',
  ledger: 'رصيد الدفاتر', statementsAndUnbilled: 'الكشوف + غير المفوتر', courier_fee: 'رسوم التوصيل', courier_share: 'نصيب المندوب', platform_delivery_share: 'حصة زول فود', total: 'الإجمالي',
  subtotal: 'الأصناف', delivery_fee: 'رسوم العميل', service_fee: 'الخدمة', tip: 'الإكرامية', discount: 'الخصم', verified_paid: 'المدفوع', payments: 'مجموع الدفعات', closing_balance: 'الرصيد',
  statement_id: 'الكشف', amount: 'المبلغ', reg_fee_amount: 'الرسوم', price: 'السعر', store_id: 'المتجر', delivered_at: 'التسليم', recorded_at: 'تاريخ التسجيل' };

export async function pageFin({ query }, D) {
  const { shell, can, denied, api, router, qs, statementDrawer } = D;
  const c = shell('fin', 'المركز المالي');
  if (!can('finance.view')) return denied(c);
  const tab = TABS.some(([k]) => k === query.tab) ? query.tab : 'overview';
  const per = { preset: query.preset || (query.from ? '' : (tab === 'ledger' || tab === 'other' ? 'month' : 'week')), from: query.from, to: query.to };
  const go = (patch) => router.go(`#/fin?${qs({ tab, preset: per.preset, from: per.from, to: per.to, segment: query.segment, ...patch })}`);
  const settle = can('finance.settle');

  mount(c, html`
    <nav class="fin-tabs" aria-label="أقسام المركز المالي">${TABS.map(([k, i, t]) => html`<a href="#/fin?${qs({ tab: k, preset: query.preset, from: query.from, to: query.to })}" class="${tab === k ? 'active' : ''}"><span>${i}</span>${t}</a>`)}</nav>
    ${tab === 'integrity' ? '' : html`<div class="fin-period card">
      <div class="chips wrap">${PRESETS.map(([k, t]) => html`<button class="chip ${per.preset === k ? 'active' : ''}" data-p="${k}">${t}</button>`)}</div>
      <div class="row wrap" style="gap:.4rem"><label class="small muted">من</label><input class="input" type="date" id="fp-from" value="${query.from || ''}"><label class="small muted">إلى</label><input class="input" type="date" id="fp-to" value="${query.to || ''}"><button class="btn btn-dark btn-sm" id="fp-go">عرض الفترة</button></div>
      <span class="small muted" id="fp-label"></span></div>`}
    <div id="fin-body"><div class="center"><div class="spinner"></div></div></div>`);
  c.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => go({ preset: b.dataset.p, from: '', to: '' })));
  c.querySelector('#fp-go')?.addEventListener('click', () => { const f = c.querySelector('#fp-from').value, t = c.querySelector('#fp-to').value; if (!f) return toast('اختر تاريخ البداية', 'error'); go({ preset: '', from: f, to: t || f }); });
  const body = c.querySelector('#fin-body');
  const pq = qs({ preset: per.preset, from: per.from, to: per.to });
  const label = (p) => { const l = c.querySelector('#fp-label'); if (l) l.textContent = `الفترة: ${p.label} · ${p.fromDate} ← ${p.toDate} (بتوقيت الخرطوم)`; };

  // ------------------------------------------------------------------ overview
  if (tab === 'overview') {
    const d = await api.get(`/api/admin/fin/overview?${pq}`);
    label(d.period);
    const v = d.volumes, pos = d.positions;
    const maxDay = Math.max(1, ...d.daily.map((x) => Math.abs(x.net)));
    const pipe = Object.entries(d.pipeline);
    mount(body, html`
      <a class="fin-health ${d.integrity.ok ? (d.integrity.issues ? 'warn' : 'ok') : 'bad'}" href="#/fin?tab=integrity">
        ${d.integrity.ok && !d.integrity.issues ? '✅ الدفاتر متوازنة ومطابقة للطلبات والكشوف والدفعات' : d.integrity.ok ? `🟡 الدفاتر متوازنة — ${d.integrity.issues} تنبيه متابعة` : `⛔ ${d.integrity.issues} ملاحظة في سلامة الدفاتر — راجعها الآن`}<span class="grow"></span><small>فحص آلي لحظي ←</small></a>
      <div class="grid grid-4 fin-kpis">
        <div class="stat accent"><span class="k">صافي إيراد زول فود</span><span class="v">${money(d.net)}</span><span class="tiny">بعد الخصومات والتسويات · ${nf.format(v.netPerOrder)} للطلب</span></div>
        <div class="stat"><span class="k">إجمالي الإيرادات</span><span class="v">${money(d.gross)}</span><span class="tiny muted">قبل الخصومات</span></div>
        <div class="stat dark"><span class="k">الطلبات المسلّمة</span><span class="v num">${nf.format(v.orders)}</span><span class="tiny">متوسط الطلب ${nf.format(v.avgOrder)} · ملغي ${v.cancelled} · متعثّر ${v.failed}</span></div>
        <a class="stat" href="#/fin?tab=stores"><span class="k">مستحق على المتاجر الآن</span><span class="v">${money(pos.storesOwe)}</span><span class="tiny muted">منها لم يدخل كشفاً ${nf.format(pos.unbilledStores)}</span></a>
        <a class="stat" href="#/fin?tab=couriers"><span class="k">مستحق للمناديب الآن</span><span class="v">${money(pos.owedToCouriers)}</span>${pos.couriersOwe ? html`<span class="tiny red">على مناديب لزول فود ${nf.format(pos.couriersOwe)}</span>` : html`<span class="tiny muted">أرباح لم تُصرف بعد</span>`}</a>
        <div class="stat"><span class="k">صافي حركة النقد في الفترة</span><span class="v">${acct(d.flows.net)} <small>ج.س</small></span><span class="tiny muted">وارد ${nf.format(d.flows.cashIn)} · صادر ${nf.format(d.flows.cashOut)}</span></div>
        <a class="stat" href="#/statements"><span class="k">دفعات بانتظار التحقق</span><span class="v"><span class="num">${d.pendingPayments.n}</span> · ${money(d.pendingPayments.s)}</span><span class="tiny muted">طابقها مع كشف البنك</span></a>
        ${pos.bank !== null ? html`<div class="stat"><span class="k">رصيد حسابات زول فود (دفترياً)</span><span class="v">${acct(pos.bank)} <small>ج.س</small></span><span class="tiny muted">البنك + الخزينة منذ البداية</span></div>` : html`<div class="stat"><span class="k">مستحق من زول فود للمتاجر</span><span class="v">${money(pos.owedToStores)}</span></div>`}
      </div>
      <div id="pnl" class="fin-sec"></div>
      <div class="grid grid-2 stack-sm fin-sec">
        <div class="card">
          <h3>🚚 توزيع رسوم التوصيل${v.deliveryFees ? ` (${100 - Math.round((v.courierShare / v.deliveryFees) * 100)}% زول فود / ${Math.round((v.courierShare / v.deliveryFees) * 100)}% المندوب)` : ''}</h3>
          ${v.deliveryFees ? html`<div class="split-bar"><span style="flex:${v.platformShare}" class="t">زول فود ${nf.format(v.platformShare)}</span><span style="flex:${v.courierShare}" class="c">المناديب ${nf.format(v.courierShare)}</span></div>` : html`<p class="muted small">لا توجد توصيلات في الفترة</p>`}
          <dl class="kv" style="margin-top:.7rem">
            <dt>إجمالي رسوم التوصيل</dt><dd>${money(v.deliveryFees)}</dd>
            <dt>منها دفعه العملاء</dt><dd>${money(v.deliveryCharged)}</dd>
            <dt>توصيل مجاني على حساب المتاجر</dt><dd>${money(v.storeFundedDelivery)}</dd>
            <dt>إكراميات (100% للمندوب)</dt><dd>${money(v.tips)}</dd>
            <dt>خصومات وكوبونات على حساب زول فود</dt><dd class="red">${money(v.discounts)}</dd>
            <dt>مبيعات المتاجر <span class="tiny muted">(للمتاجر — ليست إيراداً لزول فود)</span></dt><dd>${money(v.sales)}</dd>
          </dl>
        </div>
        <div class="card">
          <h3>💵 حركة النقد في حسابات زول فود</h3>
          <dl class="kv">
            <dt>محصّل من المتاجر (كشوف)</dt><dd>${money(d.flows.fromStores)}</dd>
            <dt>مدفوع للمناديب (كشوف)</dt><dd>${money(d.flows.toCouriers)}</dd>
            ${d.flows.toStores ? html`<dt>مدفوع للمتاجر</dt><dd>${money(d.flows.toStores)}</dd>` : ''}
            ${d.flows.fromCouriers ? html`<dt>محصّل من مناديب</dt><dd>${money(d.flows.fromCouriers)}</dd>` : ''}
            ${d.flows.byType.filter((x) => ['reg_fee', 'ad_campaign'].includes(x.type)).map((x) => html`<dt>${x.ar} (${x.count})</dt><dd>${money(x.amount)}</dd>`)}
            <dt><b>الصافي</b></dt><dd><b>${acct(d.flows.net)} ج.س</b></dd>
          </dl>
          <h3 style="margin-top:1rem">📒 الكشوف المفتوحة</h3>
          ${pipe.length ? html`<div class="chips wrap">${pipe.map(([k, n]) => html`<a class="chip" href="#/statements?status=${k}">${d.pipelineAr[k]} <b class="num">${n}</b></a>`)}</div>` : html`<p class="small muted">لا توجد كشوف مفتوحة ✅</p>`}
        </div>
      </div>
      ${d.daily.length ? html`<div class="card fin-sec"><h3>📈 صافي الإيراد اليومي</h3><div class="day-bars">${d.daily.map((x) => html`<div class="db" title="${x.day}: ${nf.format(x.net)} ج.س · ${x.orders} طلب"><span class="bar ${x.net < 0 ? 'neg' : ''}" style="height:${Math.max(3, Math.round((Math.abs(x.net) / maxDay) * 100))}%"></span><small>${x.day.slice(5)}</small></div>`)}</div></div>` : ''}
      <p class="tiny muted fin-sec">💡 النموذج المعتمد: العميل يدفع للمتجر مباشرة. المتجر يحوّل لزول فود رسوم التوصيل (+ أي رسوم إعلان على النتيجة) عبر الكشف الأسبوعي، وزول فود تصرف للمندوب نصيبه من رسوم التوصيل (حسب المسافة) + إكرامياته. الإيراد يُثبت عند تسليم الطلب أو تأكيد استلام الرسوم.</p>`);
    const pnlRows = d.pnl.map((r) => ({ ...r, ...r.bySeg }));
    xtable(body.querySelector('#pnl'), {
      title: '📑 قائمة الدخل حسب القطاع', filename: 'tawseela-income-statement', search: false, totalLabel: 'صافي إيراد زول فود',
      note: 'الإيرادات موجبة، والخصومات على حساب زول فود سالبة بين قوسين. الأرقام من دفتر الأستاذ مباشرة.',
      columns: [{ key: 'ar', label: 'البند', render: (r) => html`${r.group === 'expense' ? '➖' : '➕'} ${r.ar}` },
        ...['restaurant', 'pharmacy', 'supermarket', 'beauty', 'fashion', 'other'].map((k) => ({ key: k, label: SEG[k], type: 'money', sum: true, blankZero: true })),
        { key: 'total', label: 'الإجمالي', type: 'money', sum: true, cls: 'bold' }],
      rows: pnlRows, empty: 'لا توجد إيرادات مسجلة في الفترة',
    });
    return;
  }

  // ------------------------------------------------------------------ order register
  if (tab === 'orders') {
    const d = await api.get(`/api/admin/fin/orders?${qs({ preset: per.preset, from: per.from, to: per.to, segment: query.segment, storeId: query.storeId, courierId: query.courierId })}`);
    label(d.period);
    mount(body, html`<div class="row wrap fin-filters"><select class="input" id="seg"><option value="">كل القطاعات</option>${Object.entries(SEG).filter(([k]) => k !== 'other').map(([k, t]) => html`<option value="${k}" ${query.segment === k ? 'selected' : ''}>${t}</option>`)}</select>
      ${query.storeId || query.courierId ? html`<a class="chip active" href="#/fin?${qs({ tab, preset: per.preset, from: per.from, to: per.to })}">✕ إلغاء تصفية ${query.storeId ? 'المتجر' : 'المندوب'}</a>` : ''}
      ${d.truncated ? html`<span class="badge amber">يُعرض أول 5000 طلب — ضيّق الفترة</span>` : ''}</div><div id="grid"></div>`);
    body.querySelector('#seg').addEventListener('change', (e) => go({ segment: e.target.value }));
    xtable(body.querySelector('#grid'), {
      filename: 'tawseela-orders-register', sort: { key: 'delivered_at', dir: -1 },
      note: 'كل طلب مسلّم ببنوده المالية: ما يحوّله المتجر لزول فود = نصيب المندوب + الإكرامية + صافي زول فود. قيمة الأصناف يستلمها المتجر كاملة.',
      columns: [
        { key: 'code', label: 'الطلب', render: (r) => html`<b class="num">${r.code}</b>` },
        { key: 'delivered_at', label: 'التسليم', type: 'date' },
        { key: 'store', label: 'المتجر' }, { key: 'city', label: 'المدينة' }, { key: 'courier', label: 'المندوب' },
        { key: 'subtotal', label: 'قيمة الأصناف (للمتجر)', type: 'money', sum: true },
        { key: 'courier_fee', label: 'رسوم التوصيل', type: 'money', sum: true },
        { key: 'courier_share', label: 'نصيب المندوب', type: 'money', sum: true },
        { key: 'platform_delivery_share', label: 'حصة زول فود', type: 'money', sum: true },
        { key: 'tip', label: 'إكرامية', type: 'money', sum: true, blankZero: true },
        { key: 'discount', label: 'خصم على زول فود', type: 'money', sum: true, blankZero: true, value: (r) => -r.discount },
        { key: 'ad_fee', label: 'رسوم إعلان', type: 'money', sum: true, blankZero: true },
        { key: 'storeOwes', label: 'على المتجر لزول فود', type: 'money', sum: true, cls: 'bold' },
        { key: 'tawseela', label: 'صافي زول فود', type: 'money', sum: true, cls: 'orange bold' },
        { key: 'statementAr', label: 'الكشف', render: (r) => (r.statement_id ? html`<a href="#/statements?open=${r.statement_id}" class="small">#${r.statement_id} · ${r.statementAr}</a>` : html`<span class="tiny amber">${r.statementAr}</span>`), value: (r) => (r.statement_id ? `#${r.statement_id} ${r.statementAr}` : r.statementAr) },
      ],
      rows: d.rows, empty: 'لا توجد طلبات مسلّمة في هذه الفترة',
    });
    return;
  }

  // ------------------------------------------------------------------ stores
  if (tab === 'stores') {
    const d = await api.get(`/api/admin/fin/stores?${pq}`);
    label(d.period);
    mount(body, html`<div id="grid"></div>`);
    xtable(body.querySelector('#grid'), {
      filename: 'tawseela-store-balances', sort: { key: 'balance', dir: -1 },
      note: 'الرصيد الحالي (منذ البداية): موجب = على المتجر لزول فود، وسالب بين قوسين = لزول فود على المتجر. «لم يدخل كشفاً» يصدر في كشف السبت القادم. اضغط الصف لعرض طلبات المتجر.',
      columns: [
        { key: 'name', label: 'المتجر', render: (r) => html`<b>${r.name}</b>${r.active ? '' : html` <span class="badge gray">غير نشط</span>`}${r.disputed ? html` <span class="badge red">اعتراض</span>` : ''}` , value: (r) => r.name },
        { key: 'segAr', label: 'القطاع' }, { key: 'city', label: 'المدينة' },
        { key: 'orders', label: 'طلبات الفترة', type: 'int', sum: true },
        { key: 'sales', label: 'مبيعات الفترة', type: 'money', sum: true },
        { key: 'periodOwes', label: 'المستحق من الفترة', type: 'money', sum: true },
        { key: 'tawseela', label: 'صافي زول فود من الفترة', type: 'money', sum: true },
        { key: 'paidInPeriod', label: 'المسدَّد في الفترة', type: 'money', sum: true, blankZero: true },
        { key: 'balance', label: 'الرصيد الحالي', type: 'money', sum: true, cls: 'bold' },
        { key: 'statementsRemaining', label: 'في كشوف مفتوحة', type: 'money', sum: true, blankZero: true },
        { key: 'unbilled', label: 'لم يدخل كشفاً', type: 'money', sum: true, blankZero: true },
        { key: 'lastPaymentAt', label: 'آخر سداد', type: 'date' },
        ...(settle ? [{ key: '_a', label: '', csv: () => '', render: (r) => (r.unbilled ? html`<button class="btn btn-sm btn-outline" data-gen-store="${r.id}">📒 إصدار كشف</button>` : '') }] : []),
      ],
      rows: d.rows, empty: 'لا توجد متاجر',
      onRow: (r) => go({ tab: 'orders', storeId: r.id }),
    });
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-gen-store]');
      if (!b) return;
      if (!(await confirmDialog({ title: 'إصدار كشف تسوية', message: 'سيصدر كشف يشمل كل الطلبات والتسويات التي لم تدخل كشفاً حتى الآن، ويُرسل للمراجعة. متابعة؟', confirmText: 'إصدار الكشف' }))) return;
      busy(b, async () => { const r = await api.post(`/api/admin/statements/generate-store/${b.dataset.genStore}`); toast('تم إصدار الكشف', 'success'); statementDrawer(r.statement.id); });
    });
    return;
  }

  // ------------------------------------------------------------------ couriers
  if (tab === 'couriers') {
    const d = await api.get(`/api/admin/fin/couriers?${pq}`);
    label(d.period);
    mount(body, html`<div id="grid"></div>`);
    xtable(body.querySelector('#grid'), {
      filename: 'tawseela-courier-balances', sort: { key: 'owed', dir: -1 },
      note: 'أرباح المندوب = نصيبه من رسوم التوصيل + الإكراميات. «المستحق الآن» موجب = لزول فود أن تصرفه للمندوب. اضغط الصف لعرض توصيلاته.',
      columns: [
        { key: 'name', label: 'المندوب', render: (r) => html`<b>${r.name}</b>${r.active ? '' : html` <span class="badge gray">غير نشط</span>`}<div class="tiny muted num">${r.phone}</div>`, value: (r) => r.name },
        { key: 'city', label: 'المدينة' },
        { key: 'deliveries', label: 'توصيلات الفترة', type: 'int', sum: true },
        { key: 'deliveryFees', label: 'رسوم التوصيل', type: 'money', sum: true },
        { key: 'share', label: `نصيبه`, type: 'money', sum: true },
        { key: 'tips', label: 'الإكراميات', type: 'money', sum: true, blankZero: true },
        { key: 'earned', label: 'أرباح الفترة', type: 'money', sum: true, cls: 'bold' },
        { key: 'paidInPeriod', label: 'المصروف له في الفترة', type: 'money', sum: true, blankZero: true },
        { key: 'owed', label: 'المستحق له الآن', type: 'money', sum: true, cls: 'bold' },
        { key: 'statementsRemaining', label: 'في كشوف مفتوحة', type: 'money', sum: true, blankZero: true },
        { key: 'unbilled', label: 'لم يدخل كشفاً', type: 'money', sum: true, blankZero: true },
        { key: 'lastPaymentAt', label: 'آخر صرف', type: 'date' },
        ...(settle ? [{ key: '_a', label: '', csv: () => '', render: (r) => (r.unbilled ? html`<button class="btn btn-sm btn-primary" data-gen-courier="${r.id}">📒 كشف أرباح</button>` : '') }] : []),
      ],
      rows: d.rows, empty: 'لا يوجد مناديب',
      onRow: (r) => go({ tab: 'orders', courierId: r.id }),
    });
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-gen-courier]');
      if (!b) return;
      busy(b, async () => { const r = await api.post(`/api/admin/statements/generate-courier/${b.dataset.genCourier}`); toast('تم إصدار كشف الأرباح', 'success'); statementDrawer(r.statement.id); });
    });
    return;
  }

  // ------------------------------------------------------------------ fees & ads
  if (tab === 'other') {
    const d = await api.get(`/api/admin/fin/other?${pq}`);
    label(d.period);
    const fees = d.rows.filter((r) => r.type === 'reg_fee').reduce((a, r) => a + r.amount, 0);
    const ads = d.rows.filter((r) => r.type === 'ad_campaign').reduce((a, r) => a + r.amount, 0);
    mount(body, html`<div class="grid grid-3 fin-kpis">
        <div class="stat"><span class="k">رسوم تسجيل محصّلة</span><span class="v">${money(fees)}</span></div>
        <div class="stat"><span class="k">حملات ترويج مدفوعة</span><span class="v">${money(ads)}</span></div>
        <div class="stat"><span class="k">«ادفع على النتيجة» (ضمن الطلبات)</span><span class="v">${money(d.performance.s)}</span><span class="tiny muted">${d.performance.n} طلب</span></div></div>
      <div id="grid" class="fin-sec"></div>`);
    xtable(body.querySelector('#grid'), {
      filename: 'tawseela-fees-and-ads', sort: { key: 'created_at', dir: -1 },
      note: 'تُقيَّد كإيراد لحظة تأكيد وصول التحويل لحساب زول فود. رسوم «ادفع على النتيجة» تظهر في سجل الطلبات لأنها تُحصّل عبر كشف المتجر.',
      columns: [{ key: 'created_at', label: 'تاريخ التأكيد', type: 'date' }, { key: 'typeAr', label: 'النوع' }, { key: 'memo', label: 'البيان' }, { key: 'segAr', label: 'القطاع' }, { key: 'city', label: 'المدينة' }, { key: 'amount', label: 'المبلغ', type: 'money', sum: true }],
      rows: d.rows, empty: 'لا توجد رسوم أو حملات مدفوعة في الفترة',
    });
    return;
  }

  // ------------------------------------------------------------------ general ledger
  if (tab === 'ledger') {
    const d = await api.get(`/api/admin/fin/ledger?${qs({ preset: per.preset, from: per.from, to: per.to, account: query.account, type: query.type, segment: query.segment })}`);
    label(d.period);
    const TYPES = { order_delivered_direct: 'طلب مسلَّم', adjustment: 'تسوية مالية', statement_payment: 'دفعة كشف', reg_fee: 'رسوم تسجيل', ad_campaign: 'حملة ترويج' };
    mount(body, html`<div id="tb"></div>
      <div class="row wrap fin-filters fin-sec"><select class="input" id="acc"><option value="">كل الحسابات</option>${d.accounts.map((a) => html`<option value="${a.key}" ${query.account === a.key ? 'selected' : ''}>${a.ar}</option>`)}</select>
        <select class="input" id="typ"><option value="">كل أنواع القيود</option>${Object.entries(TYPES).map(([k, t]) => html`<option value="${k}" ${query.type === k ? 'selected' : ''}>${t}</option>`)}</select>
        ${d.opening !== null ? html`<span class="badge gray">الرصيد الافتتاحي: ${acct(d.opening)}</span>` : html`<span class="tiny muted">اختر حساباً لعرض الرصيد التراكمي</span>`}
        ${d.truncated ? html`<span class="badge amber">يُعرض أول 5000 سطر — ضيّق الفترة</span>` : ''}</div>
      <div id="grid"></div>`);
    body.querySelector('#acc').addEventListener('change', (e) => go({ account: e.target.value, type: query.type }));
    body.querySelector('#typ').addEventListener('change', (e) => go({ type: e.target.value, account: query.account }));
    xtable(body.querySelector('#tb'), {
      title: '⚖️ ميزان المراجعة (منذ البداية)', filename: 'tawseela-trial-balance', search: false, totalLabel: 'المجموع — يجب أن يتساوى المدين والدائن',
      columns: [{ key: 'ar', label: 'الحساب' }, { key: 'debit', label: 'مدين', type: 'money', sum: true }, { key: 'credit', label: 'دائن', type: 'money', sum: true }, { key: 'balance', label: 'الرصيد (مدين +)', type: 'money', sum: true, cls: 'bold' }],
      rows: d.trial, empty: 'لا توجد قيود بعد',
      onRow: (r) => go({ account: r.account }),
    });
    xtable(body.querySelector('#grid'), {
      title: '📚 قيود اليومية', filename: 'tawseela-general-ledger',
      note: 'قيود مزدوجة غير قابلة للتعديل — أي تصحيح يتم بتسوية مالية موثقة بسبب.',
      columns: [{ key: 'created_at', label: 'التاريخ', type: 'date' }, { key: 'journal_id', label: 'رقم القيد', type: 'int' }, { key: 'typeAr', label: 'النوع' }, { key: 'accountAr', label: 'الحساب' },
        { key: 'party_name', label: 'الطرف' }, { key: 'memo', label: 'البيان' },
        { key: 'debit', label: 'مدين', type: 'money', sum: true, blankZero: true }, { key: 'credit', label: 'دائن', type: 'money', sum: true, blankZero: true },
        ...(d.opening !== null ? [{ key: 'running', label: 'الرصيد', type: 'money', cls: 'bold' }] : [])],
      rows: d.lines, empty: 'لا توجد قيود في هذه الفترة',
    });
    return;
  }

  // ------------------------------------------------------------------ integrity
  const d = await api.get('/api/admin/fin/integrity');
  mount(body, html`<div class="fin-health ${d.clean ? 'ok' : d.ok ? 'warn' : 'bad'}">${d.clean ? '✅ كل الفحوص ناجحة — الدفاتر متوازنة ومطابقة' : d.ok ? '🟡 الدفاتر متوازنة، مع تنبيهات متابعة' : '⛔ توجد ملاحظات جوهرية — أوقف التسويات حتى تُعالج'}<span class="grow"></span><small>${fmtDateTime(d.checkedAt)}</small></div>
    <p class="small muted fin-sec">مريم (المالية) تشغّل نفس الفحوص تلقائياً كل 6 ساعات وترفع أي فرق فوراً، ويوسف (التدقيق) يراجعها عند الطلب.</p>
    <div class="checks">${d.checks.map((ch, i) => html`<div class="card check ${ch.ok ? 'ok' : ch.severity}">
      <div class="row"><span class="ci">${ch.ok ? '✅' : ch.severity === 'high' ? '⛔' : '🟡'}</span><b class="grow">${ch.ar}</b>${ch.ok ? html`<span class="badge green">سليم</span>` : html`<span class="badge ${ch.severity === 'high' ? 'red' : 'amber'}">${ch.count} حالة</span>`}</div>
      ${ch.ok ? '' : html`<p class="small muted">${ch.hint}</p><div id="ck-${i}"></div>`}</div>`)}</div>`);
  d.checks.forEach((ch, i) => {
    if (ch.ok || !ch.details.length) return;
    const keys = Object.keys(ch.details[0]);
    xtable(body.querySelector(`#ck-${i}`), { search: false, filename: `tawseela-check-${ch.key}`, columns: keys.map((k) => ({ key: k, label: KEY_AR[k] || k, type: typeof ch.details[0][k] === 'number' && !/id|journal/i.test(k) ? 'money' : 'text' })), rows: ch.details });
  });
}
