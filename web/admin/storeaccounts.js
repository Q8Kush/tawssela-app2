// «حسابات المنشآت» — search a store by name and open its own account file: statements (settlements), payments,
// invoices and payment receipts (with a picture box), fines and fees — every table in spreadsheet form with Excel export.
import { html, mount, money, toast, debounce, fmtDateTime } from '/shared/ui.js';
import { xtable } from './xtable.js';

const VERT = [['', 'الكل'], ['restaurant', '🍽️ المطاعم'], ['pharmacy', '💊 الصيدليات'], ['supermarket', '🛒 السوبر ماركت'], ['beauty', '💄 صحة وجمال'], ['fashion', '👗 الأزياء']];
const VICON = { restaurant: '🍽️', pharmacy: '💊', supermarket: '🛒' };
const nf = new Intl.NumberFormat('en-US');
const TABS = [['statements', '📒', 'الكشوف والتسويات'], ['payments', '💸', 'الدفعات'], ['files', '🖼️', 'الإيصالات والفواتير'], ['fees', '⚖️', 'الغرامات والرسوم']];
const slug = (s) => String(s || 'store').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'store';
const dots = (n, max) => html`<span class="rdots" role="img" aria-label="${n} من ${max} نقاط حمراء">${Array.from({ length: max }, (_, i) => html`<i class="${i < n ? 'on' : ''}"></i>`)}</span>`;

export async function pageStoreAccounts({ query }, D) {
  const { shell, can, denied, api, router, statementDrawer, viewFile } = D;
  const c = shell('store-accounts', 'حسابات المنشآت');
  if (!can('finance.view')) return denied(c);
  if (query.id) return account(Number(query.id), query.tab);

  // ------------------------------------------------------------ list + search
  let vertical = VERT.some(([k]) => k === query.vertical) ? query.vertical : '';
  mount(c, html`
    <div class="sa-search card">
      <label for="sa-q" class="bold">🔎 ابحث عن المنشأة بالاسم</label>
      <input id="sa-q" class="input sa-input" type="search" placeholder="مثلاً: برجر هاوس، صيدلية الحياة…" value="${query.q || ''}" autocomplete="off" autofocus>
      <div class="chips wrap" style="margin-top:.6rem">${VERT.map(([k, t]) => html`<button class="chip ${vertical === k ? 'active' : ''}" data-v="${k}">${t}</button>`)}</div>
      <p class="tiny muted" style="margin-top:.4rem">اضغط Enter لفتح أول نتيجة. لكل منشأة ملف مالي مستقل: الكشوف، الدفعات، الفواتير، الإيصالات، الغرامات.</p>
    </div>
    <div id="sa-list"><div class="center"><div class="spinner"></div></div></div>`);
  const input = c.querySelector('#sa-q');
  const list = c.querySelector('#sa-list');
  let rows = [];
  const draw = () => {
    if (!rows.length) { mount(list, html`<div class="empty"><div class="big">🏪</div><p>لا توجد منشأة بهذا الاسم</p></div>`); return; }
    mount(list, html`<div class="sa-list">${rows.map((r) => html`<a class="card sa-row" href="#/store-accounts?id=${r.id}">
      <span class="sa-ico">${VICON[r.vertical] || '🏪'}</span>
      <span class="grow" style="min-width:0"><b class="ellipsis" style="display:block">${r.name}</b>
        <span class="tiny muted">${r.verticalAr} · ${r.city} · ${r.statements} كشف${r.last_payment ? ` · آخر دفعة ${fmtDateTime(r.last_payment)}` : ''}</span>
        ${r.banned_at ? html` <span class="badge red">موقوف نهائياً</span>` : r.fine_hold ? html` <span class="badge red">متوقف حتى دفع الغرامة</span>` : r.finance_hold ? html` <span class="badge red">موقوف لتأخر السداد</span>` : ''}</span>
      ${r.red_points ? dots(Math.min(r.red_points, 5), 5) : ''}
      <span class="sa-money"><span class="tiny muted">عليه الآن</span><b class="${r.outstanding ? 'red' : 'green'}">${money(r.outstanding)}</b>${r.pending ? html`<span class="tiny amber">قيد التحقق ${nf.format(r.pending)}</span>` : ''}</span>
      <span class="sa-money"><span class="tiny muted">دفع لزول فود</span><b>${money(r.paid)}</b></span></a>`)}</div>`);
  };
  const load = async () => {
    const qv = input.value.trim();
    const d = await api.get(`/api/admin/store-accounts?q=${encodeURIComponent(qv)}${vertical ? `&vertical=${vertical}` : ''}`);
    rows = d.stores; draw();
  };
  input.addEventListener('input', debounce(load, 250));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && rows[0]) { e.preventDefault(); router.go(`#/store-accounts?id=${rows[0].id}`); } });
  c.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { vertical = b.dataset.v; c.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('active', x === b)); load(); }));
  await load();
  input.focus();

  // ------------------------------------------------------------ one store's account file
  async function account(id, tabQ) {
    const tab = TABS.some(([k]) => k === tabQ) ? tabQ : 'statements';
    mount(c, html`<div class="center"><div class="spinner"></div></div>`);
    const d = await api.get(`/api/admin/store-accounts/${id}`);
    const s = d.store, S = d.summary, x = d.discipline;
    const file = `${slug(s.name)}-${s.id}`;
    mount(c, html`
      <div class="row wrap" style="gap:.5rem;margin-bottom:.8rem"><a class="btn btn-sm btn-outline" href="#/store-accounts">→ كل المنشآت</a><a class="btn btn-sm btn-ghost" href="#/merchants?open=${s.id}">ملف المتجر</a></div>
      <div class="card sa-head">
        <div class="row wrap" style="gap:.8rem"><span class="sa-ico big">${VICON[s.vertical] || '🏪'}</span>
          <div class="grow"><h2>${s.name}</h2><div class="small muted">${s.verticalAr} · ${s.city} · المالك ${s.owner} · <span class="num">${s.phone}</span>${s.bank_account_no ? html` · حساب المتجر <span class="num">${s.bank_account_no}</span> ${s.bank_name}` : ''}</div></div>
          ${x ? html`<div class="col" style="align-items:flex-end;gap:.25rem">${dots(Math.min(x.points, x.fineAt), x.fineAt)}<span class="tiny muted">النقاط ${x.points}/${x.fineAt} · السجل ${x.total}/${x.banOver}</span></div>` : ''}</div>
      </div>
      <div class="grid grid-4 fin-kpis" style="margin:.8rem 0">
        <div class="stat"><span class="k">إجمالي الكشوف (على المنشأة)</span><span class="v">${money(S.billed)}</span><span class="tiny muted">${S.statements} كشف</span></div>
        <div class="stat"><span class="k">دفعت لزول فود (مؤكَّد)</span><span class="v green">${money(S.paid)}</span>${S.pending ? html`<span class="tiny amber">قيد التحقق ${money(S.pending)}</span>` : html`<span class="tiny muted">—</span>`}</div>
        <div class="stat ${S.outstanding ? 'accent' : ''}"><span class="k">المتبقي عليها الآن</span><span class="v">${money(S.outstanding)}</span><span class="tiny">${S.rejected ? `${S.rejected} دفعة مرفوضة/لم تُستلم` : ''}</span></div>
        <div class="stat"><span class="k">غرامات · تسجيل · إعلانات</span><span class="v">${money(S.finesPaid + S.regFeePaid + S.adsPaid)}</span><span class="tiny muted">${S.receipts} إيصال وفاتورة محفوظة</span></div>
      </div>
      <nav class="fin-tabs">${TABS.map(([k, i, t]) => html`<a href="#/store-accounts?id=${s.id}&tab=${k}" class="${tab === k ? 'active' : ''}">${i} ${t}</a>`)}</nav>
      <div id="sa-body"></div>`);
    const body = c.querySelector('#sa-body');
    const docBtns = (r) => html`<span class="row" style="gap:.2rem">${r.receipt ? html`<button class="btn btn-ghost btn-xs" data-file="${r.receipt}" title="إشعار الدفع">📸</button>` : ''}${r.invoice ? html`<button class="btn btn-ghost btn-xs" data-file="${r.invoice}" title="الفاتورة">🧾</button>` : ''}${!r.receipt && !r.invoice ? html`<span class="muted">—</span>` : ''}</span>`;
    c.addEventListener('click', (e) => { const f = e.target.closest('[data-file]'); if (f) { e.preventDefault(); e.stopPropagation(); viewFile(f.dataset.file, /\.pdf$/i.test(f.dataset.file) ? 'application/pdf' : 'image/*'); } });

    if (tab === 'statements') {
      mount(body, html`<div id="g"></div>`);
      xtable(body.querySelector('#g'), {
        filename: `${file}-statements`, sort: { key: 'id', dir: -1 }, title: `كشوف وتسويات ${s.name}`,
        note: 'كل كشف = ما يخص زول فود من طلبات اليوم (رسوم التوصيل والإكراميات ورسوم الإعلان). اضغط على الكشف لفتحه.',
        columns: [
          { key: 'id', label: 'الكشف', type: 'int', render: (r) => html`<b class="num">#${r.id}</b>` },
          { key: 'period_start', label: 'اليوم / الفترة', type: 'date' },
          { key: 'orders_count', label: 'الطلبات', type: 'int', sum: true },
          { key: 'orders_value', label: 'المبيعات (للمنشأة)', type: 'money', sum: true },
          { key: 'delivery_fees', label: 'رسوم التوصيل', type: 'money', sum: true },
          { key: 'tips', label: 'الإكراميات', type: 'money', sum: true, blankZero: true },
          { key: 'ad_fees', label: 'رسوم إعلان', type: 'money', sum: true, blankZero: true },
          { key: 'closing_balance', label: 'المستحق لزول فود', type: 'money', sum: true, cls: 'bold' },
          { key: 'verified_paid', label: 'المدفوع', type: 'money', sum: true },
          { key: 'pending', label: 'قيد التحقق', type: 'money', sum: true, blankZero: true },
          { key: 'remaining', label: 'المتبقي', type: 'money', sum: true, cls: 'orange bold' },
          { key: 'statusAr', label: 'الحالة' },
        ],
        rows: d.statements, empty: 'لا توجد كشوف لهذه المنشأة بعد', onRow: (r) => statementDrawer(r.id),
      });
    } else if (tab === 'payments') {
      mount(body, html`<div id="g"></div>`);
      xtable(body.querySelector('#g'), {
        filename: `${file}-payments`, sort: { key: 'recorded_at', dir: -1 }, title: `دفعات ${s.name}`,
        note: 'كل تحويل أرسلته المنشأة مع إشعار الدفع والفاتورة، وقرار زول فود: تم الاستلام، لم يتم استلام المبلغ، أو مرفوضة.',
        columns: [
          { key: 'id', label: '#', type: 'int' },
          { key: 'recorded_at', label: 'تاريخ الإرسال', type: 'date' },
          { key: 'statement_id', label: 'الكشف', render: (r) => html`<a href="#" class="num" data-st="${r.statement_id}">#${r.statement_id}</a>`, value: (r) => r.statement_id },
          { key: 'amount', label: 'المبلغ', type: 'money', sum: true, cls: 'bold' },
          { key: 'directionAr', label: 'الاتجاه' },
          { key: 'reference', label: 'رقم العملية', render: (r) => html`<span class="num" dir="ltr">${r.reference || '—'}</span>` },
          { key: 'statusAr', label: 'الحالة', render: (r) => html`<span class="badge ${r.status === 'verified' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}">${r.statusAr}</span>${r.reject_note ? html`<div class="tiny muted">${r.reject_note}</div>` : ''}` },
          { key: 'verified_by_name', label: 'قرار بواسطة', value: (r) => r.verified_by_name || '' },
          { key: 'verified_at', label: 'وقت القرار', type: 'date' },
          { key: 'docs', label: 'الإشعار / الفاتورة', render: docBtns, value: (r) => [r.receipt, r.invoice].filter(Boolean).join(' ') },
        ],
        rows: d.payments, empty: 'لا توجد دفعات بعد',
      });
      body.addEventListener('click', (e) => { const a = e.target.closest('[data-st]'); if (a) { e.preventDefault(); statementDrawer(Number(a.dataset.st)); } });
    } else if (tab === 'files') {
      mount(body, d.files.length ? html`<p class="tiny muted" style="margin-bottom:.6rem">كل إشعارات الدفع والفواتير التي أرسلتها المنشأة — اضغط على الصورة لتكبيرها أو تنزيلها.</p>
        <div class="sa-gallery">${d.files.map((f) => html`<button class="sa-shot" data-file="${f.file}" title="${f.label}">
          <span class="sa-thumb" data-thumb="${f.pdf ? '' : f.file}">${f.pdf ? '📕' : html`<span class="spinner"></span>`}</span>
          <span class="sa-cap"><b>${f.kind === 'invoice' ? '🧾' : '📸'} ${f.label}</b><span class="tiny muted">${f.amount ? money(f.amount) : ''}${f.reference ? html` · <span class="num" dir="ltr">${f.reference}</span>` : ''}</span><span class="tiny muted">${f.at ? fmtDateTime(f.at) : ''}${f.status ? ` · ${f.status}` : ''}</span></span></button>`)}</div>`
        : html`<div class="empty"><div class="big">🖼️</div><p>لا توجد إيصالات أو فواتير محفوظة لهذه المنشأة بعد</p></div>`);
      body.querySelectorAll('[data-thumb]').forEach(async (el) => {
        if (!el.dataset.thumb) return;
        try { const u = await api.fileUrl(el.dataset.thumb); mount(el, html`<img src="${u}" alt="" loading="lazy">`); } catch { el.textContent = '🖼️'; }
      });
    } else {
      const feeRows = [
        ...d.fines.map((f) => ({ kind: 'غرامة تأخير', id: f.id, at: f.created_at, detail: `${f.points} نقاط حمراء`, amount: f.amount || 0, reference: f.reference, statusAr: f.statusAr, receipt: f.receipt, invoice: f.invoice })),
        ...(d.regFee ? [{ kind: 'رسوم التسجيل', id: '', at: d.regFee.submittedAt, detail: '', amount: d.regFee.amount || 0, reference: d.regFee.ref, statusAr: d.regFee.status, receipt: d.regFee.receipt }] : []),
        ...d.ads.map((a) => ({ kind: 'حملة ترويج', id: a.id, at: a.created_at, detail: a.kind, amount: a.price, reference: a.pay_ref, statusAr: a.status, receipt: a.pay_receipt })),
      ];
      mount(body, html`<div id="g"></div>`);
      xtable(body.querySelector('#g'), {
        filename: `${file}-fees-fines`, sort: { key: 'at', dir: -1 }, title: `غرامات ورسوم ${s.name}`,
        columns: [
          { key: 'kind', label: 'النوع' }, { key: 'id', label: '#' }, { key: 'at', label: 'التاريخ', type: 'date' }, { key: 'detail', label: 'التفاصيل' },
          { key: 'amount', label: 'المبلغ', type: 'money', sum: true, cls: 'bold' },
          { key: 'reference', label: 'رقم العملية', render: (r) => html`<span class="num" dir="ltr">${r.reference || '—'}</span>` },
          { key: 'statusAr', label: 'الحالة' },
          { key: 'docs', label: 'الإيصال', render: docBtns, value: (r) => r.receipt || '' },
        ],
        rows: feeRows, empty: 'لا توجد غرامات أو رسوم',
      });
    }
  }
}
