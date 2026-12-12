// «الصرف اليومي» — the daily-close desk: match store transfers, pay couriers, chase overdue stores.
// Nothing here moves money by itself: each transfer is made in the bank app, then recorded with its reference.
import { html, mount, money, toast, busy, confirmDialog, fmtDateTime, modal } from '/shared/ui.js';

const METHOD_AR = { bankak: 'بنكك', fawry: 'فوري', ocash: 'أوكاش', other: 'حساب بنكي' };
const nf = new Intl.NumberFormat('en-US');
const khTime = (iso) => new Date(iso).toLocaleString((document.documentElement.lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn'), { timeZone: 'Africa/Khartoum', weekday: 'long', hour: '2-digit', minute: '2-digit' });
const wa = (phone) => `https://wa.me/${String(phone || '').replace(/^0/, '249').replace(/\D/g, '')}`;
async function copy(text, what) {
  try { await navigator.clipboard.writeText(String(text)); toast(`تم نسخ ${what}`, 'success'); } catch { toast(String(text)); }
}

export async function pagePayouts(_ctx, D) {
  const { shell, can, denied, api, router, statementDrawer, viewFile } = D;
  const docBtns = (x) => html`${x.receipt ? html`<button class="btn btn-ghost btn-xs" data-file="${x.receipt}">📸 الإشعار</button>` : ''}${x.invoice ? html`<button class="btn btn-ghost btn-xs" data-file="${x.invoice}">🧾 الفاتورة</button>` : ''}`;
  const c = shell('payouts', 'الصرف اليومي');
  if (!can('finance.view')) return denied(c);
  const settle = can('finance.settle');
  const isOwner = D.isGM ? D.isGM() : api.user?.role === 'super_admin';
  const [d, dep, rf] = await Promise.all([api.get('/api/admin/payouts'), api.get('/api/admin/deposits'), api.get('/api/admin/refunds')]);
  const cfg = d.config;
  const T = d.totals;
  const missingAcc = d.couriers.filter((x) => x.amount > 0 && !x.payoutAccount).length;

  mount(c, html`
    <div class="card pay-head">
      <div class="grow">
        <div class="row wrap" style="gap:.5rem">${cfg.cycle === 'daily' ? html`<span class="badge green">الإقفال اليومي مفعّل</span>` : html`<span class="badge amber">الدورة الحالية: أسبوعية</span>`}
          <span class="small">يُقفل اليوم الساعة <b class="num">${String(cfg.closeHour).padStart(2, '0')}:00</b> بتوقيت الخرطوم</span></div>
        <div class="small muted" style="margin-top:.35rem">آخر إقفال: <b>${d.lastClose.label}</b> ${d.lastClose.done ? html`<span class="green">✓ تم</span>${d.lastClose.summary ? html` — ${d.lastClose.summary.stores} متجر · ${d.lastClose.summary.couriers} مندوب` : ''}` : html`<span class="amber">لم يُنفَّذ بعد</span>`} · الإقفال القادم: ${khTime(d.nextClose)}</div>
        <div class="tiny muted" style="margin-top:.25rem">تذكير المتجر بعد ${cfg.remindAfterHours} ساعة من الإقفال · ${cfg.holdAfterHours ? html`إيقاف استقبال الطلبات بعد ${cfg.holdAfterHours} ساعة حتى يُحوّل` : 'بدون إيقاف تلقائي'}</div>
      </div>
      <div class="row wrap" style="gap:.4rem">${settle ? html`<button class="btn btn-outline btn-sm" id="recon">📄 مطابقة كشف البنك</button>` : ''}${isOwner ? html`<button class="btn btn-outline btn-sm" id="depcfg">🔐 التأمين والاسترداد</button>` : ''}${settle && cfg.cycle === 'daily' && !d.lastClose.done ? html`<button class="btn btn-primary btn-sm" id="close-now">🌙 إقفال الآن</button>` : ''}${isOwner ? html`<button class="btn btn-outline btn-sm" id="cfg">⚙️ إعدادات الإقفال</button>` : ''}</div>
    </div>
    ${d.bank ? html`<div class="alert info small" style="margin-top:.8rem">🏦 حساب زول فود الذي تحوّل له المتاجر: <b>${d.bank.name}</b> — <b class="num">${d.bank.accountNo}</b> (${d.bank.accountName})</div>`
      : html`<div class="alert warn small" style="margin-top:.8rem">⚠️ لم يُحدَّد حساب زول فود لاستلام التحويلات — أضفه من «رسوم التسجيل والأكواد» (حساب الاستلام) حتى يظهر للمتاجر.</div>`}
    <div class="grid grid-4 fin-kpis">
      <div class="stat ${T.toMatch ? 'accent' : ''}"><span class="k">تحويلات متاجر بانتظار المطابقة</span><span class="v">${money(T.toMatch)}</span><span class="tiny">${d.pendingStore.length} تحويل</span></div>
      <div class="stat dark"><span class="k">أرباح مناديب للصرف</span><span class="v">${money(T.toPay)}</span><span class="tiny">${d.couriers.filter((x) => x.amount > 0).length} مندوب${missingAcc ? ` · ${missingAcc} بدون حساب` : ''}</span></div>
      <div class="stat"><span class="k">محصّل من المتاجر منذ الإقفال</span><span class="v">${money(T.collectedSinceClose)}</span><span class="tiny muted">مصروف للمناديب ${nf.format(T.paidOutSinceClose)}</span></div>
      <div class="stat"><span class="k">لم تحوّله المتاجر بعد</span><span class="v">${money(T.overdue)}</span><span class="tiny ${T.late ? 'red' : 'muted'}">${T.late ? `متأخر ${nf.format(T.late)} · ` : ''}${d.overdue.filter((x) => x.held).length} متجر موقوف</span></div>
    </div>

    <section class="fin-sec"><h3>① تحويلات المتاجر — طابقها مع حساب زول فود</h3>
      ${d.pendingStore.length ? html`<div class="pay-list">${d.pendingStore.map((p) => html`<div class="card pay-row">
        <div class="grow"><b>${p.store}</b> <a class="tiny" href="#" data-st="${p.statement_id}">كشف #${p.statement_id}</a><div class="small">رقم العملية: <b class="num">${p.reference}</b> <button class="btn btn-ghost btn-xs" data-copy="${p.reference}" data-what="رقم العملية">📋</button></div><div class="tiny muted">${fmtDateTime(p.recorded_at)}</div></div>
        <b class="pay-amt">${money(p.amount)}</b>
        <div class="row wrap" style="gap:.25rem">${docBtns(p)}</div>
        ${settle ? html`<div class="row wrap" style="gap:.35rem"><button class="btn btn-success btn-sm" data-verify="${p.id}">✓ تم استلام المبلغ</button><button class="btn btn-outline btn-sm" data-reject="${p.id}" data-kind="not_received">⏳ لم يتم استلام المبلغ</button><button class="btn btn-danger btn-sm" data-reject="${p.id}" data-kind="rejected">✕ رفض</button><button class="btn btn-danger btn-sm" data-reject="${p.id}" data-kind="fake" title="يُسجَّل تحذير ⛔ على المتجر ويُحجب لو تكرر">⛔ مزيف</button></div>` : ''}</div>`)}</div>`
        : html`<p class="small muted">لا توجد تحويلات بانتظار المطابقة ✅</p>`}
    </section>

    <section class="fin-sec"><h3>② أرباح المناديب — حوّل ثم أدخل رقم العملية</h3>
      <p class="tiny muted">انسخ رقم الحساب والمبلغ، حوّل من تطبيق البنك، ثم اكتب رقم العملية واضغط «تم التحويل». يُسجَّل في الدفاتر فوراً ويصل للمندوب إشعار.</p>
      <p class="tiny" style="margin:.2rem 0 .5rem">المندوب لما يقفل ورديته بيطلب التسوية، وبيظهر هنا أول القائمة بعلامة «طلب التسوية». أي مندوب ما طلب، كشفه بيطلع تلقائياً عند إقفال اليوم.</p>
      <p class="tiny" style="margin:.2rem 0 .5rem"><b>السياسة:</b> كل مندوب ياخد حقه كاملاً في موعده (قبل الساعة 2 صباحاً) حتى لو متجر طلباته ما حوّل بعد — زول فود تسترد من المتجر عبر كشفه ونظام الانضباط.</p>
      ${d.couriers.length ? html`<div class="pay-list">${d.couriers.map((x) => html`<div class="card pay-row ${x.amount < 0 ? 'owes' : ''}">
        <div class="grow"><b>${x.name}</b> ${x.requestedAt ? html`<span class="badge orange">🛵 طلب التسوية · ${fmtDateTime(x.requestedAt)}</span>` : ''} <span class="tiny muted num">${x.phone}</span> <a class="tiny" href="#" data-st="${x.id}">كشف #${x.id}</a> <span class="tiny muted">· ${x.orders} توصيلة · يوم ${x.day}</span>
          ${x.ackIssue ? html`<div class="small red">⚠️ المندوب يقول: ${x.ackIssue}</div>` : ''}
          ${x.amount < 0 ? html`<div class="small red">على المندوب لزول فود (خصومات) — يُحصَّل منه</div>`
            : x.payoutAccount ? html`<div class="small">${METHOD_AR[x.payoutMethod] || ''}: <b class="num">${x.payoutAccount}</b> <button class="btn btn-ghost btn-xs" data-copy="${x.payoutAccount}" data-what="رقم الحساب">📋</button> · ${x.payoutName}</div>`
            : html`<div class="small amber">⚠️ لم يُضف حساب استلام — <a href="${wa(x.phone)}" target="_blank" rel="noopener">راسله واتساب</a> ليضيفه من «أرباحي»</div>`}</div>
        <div class="row" style="gap:.3rem"><b class="pay-amt">${money(Math.abs(x.amount))}</b><button class="btn btn-ghost btn-xs" data-copy="${Math.abs(x.amount)}" data-what="المبلغ">📋</button></div>
        ${settle && x.amount > 0 ? html`<form class="row pay-form" data-pay="${x.id}" style="gap:.35rem"><input class="input" name="ref" placeholder="رقم العملية" required minlength="3" style="width:9.5rem"><button class="btn btn-primary btn-sm">✓ تم التحويل</button></form>` : ''}
        ${settle && x.amount < 0 ? html`<button class="btn btn-outline btn-sm" data-st="${x.id}">تسجيل التحصيل</button>` : ''}</div>`)}</div>`
        : html`<p class="small muted">لا توجد أرباح مستحقة للصرف ✅</p>`}
    </section>

    ${d.storesToPay.length ? html`<section class="fin-sec"><h3>💚 مستحقات للمتاجر على زول فود — حوّل ثم أدخل رقم العملية</h3>
      <p class="tiny muted">يوم خصوماته وعروضه (اللي بتدفعها زول فود) أكبر من اللي على المتجر، فالفرق حق المتجر. حوّل لحسابه المسجّل واكتب رقم العملية.</p>
      <div class="pay-list">${d.storesToPay.map((x) => html`<div class="card pay-row">
        <div class="grow"><b>${x.store}</b> <a class="tiny" href="#" data-st="${x.id}">كشف #${x.id}</a> <span class="tiny muted">· ${x.orders} طلب · يوم ${x.day}</span>
          ${x.bankAccount ? html`<div class="small">${x.bankName}: <b class="num">${x.bankAccount}</b> <button class="btn btn-ghost btn-xs" data-copy="${x.bankAccount}" data-what="رقم الحساب">📋</button> · ${x.bankAccountName}</div>` : html`<div class="small amber">⚠️ ما عنده حساب بنكي مسجّل — <a href="${wa(x.phone)}" target="_blank" rel="noopener">راسله واتساب</a></div>`}</div>
        <div class="row" style="gap:.3rem"><b class="pay-amt">${money(x.amount)}</b><button class="btn btn-ghost btn-xs" data-copy="${x.amount}" data-what="المبلغ">📋</button></div>
        ${settle ? html`<form class="row pay-form" data-paystore="${x.id}" style="gap:.35rem"><input class="input" name="ref" placeholder="رقم العملية" required minlength="3" style="width:9.5rem"><button class="btn btn-primary btn-sm">✓ تم التحويل</button></form>` : ''}</div>`)}</div></section>` : ''}

    <section class="fin-sec"><h3>③ متاجر لم تحوّل بعد</h3><p class="tiny muted">تنبيه بصوت كل ${cfg.nagMinutes} دقيقة · تحذير + نقطة حمراء بعد ${cfg.remindAfterHours} ساعة${cfg.holdAfterHours ? ` · إيقاف مؤقت بعد ${cfg.holdAfterHours} ساعة (+ نقطة عن كل يوم)` : ''} · غرامة عند ${cfg.fineAt} نقاط · إيقاف نهائي فوق ${cfg.banOver} نقطة.</p>
      ${d.overdue.length ? html`<div class="pay-list">${d.overdue.map((o) => html`<div class="card pay-row">
        <div class="grow"><b>${o.store}</b> ${o.held ? html`<span class="badge red">موقوف عن الطلبات</span>` : ''} ${o.points ? html`<span class="badge red" title="النقاط الحالية / مجموع السجل">🔴 ${o.points} · ${o.pointsTotal}</span>` : ''} <a class="tiny" href="#" data-st="${o.id}">كشف #${o.id}</a><div class="tiny ${o.late ? 'red' : 'muted'}">${!o.late ? html`⏳ نقطة حمراء بعد <span class="num" data-until="${o.pointAt}"></span> · ` : o.holdAt && Date.parse(o.holdAt) > Date.now() ? html`⛔ إيقاف بعد <span class="num" data-until="${o.holdAt}"></span> · ` : ''}يوم ${o.day} · ${o.hoursLate ? `منذ ${o.hoursLate} ساعة من الإقفال` : 'صدر الكشف للتو'}${o.late ? ' — متأخر' : ''}</div></div>
        <b class="pay-amt">${money(o.amount)}</b><a class="btn btn-outline btn-sm" href="${wa(o.phone)}" target="_blank" rel="noopener">💬 واتساب</a></div>`)}</div>`
        : html`<p class="small muted">كل المتاجر حوّلت ما عليها ✅</p>`}
    </section>

    <section class="fin-sec"><h3>④ غرامات التأخير والمتاجر الموقوفة</h3>
      ${d.fines.length ? html`<div class="pay-list">${d.fines.map((f) => html`<div class="card pay-row">
        <div class="grow"><b>${f.store}</b> <span class="badge red">غرامة ${f.points} نقاط</span><div class="small">رقم العملية: <b class="num">${f.reference}</b> <button class="btn btn-ghost btn-xs" data-copy="${f.reference}" data-what="رقم العملية">📋</button></div></div>
        <b class="pay-amt">${money(f.amount)}</b>
        <div class="row wrap" style="gap:.25rem">${docBtns(f)}</div>
        ${settle ? html`<div class="row wrap" style="gap:.35rem"><button class="btn btn-success btn-sm" data-fine-ok="${f.id}">✓ تم استلام المبلغ</button><button class="btn btn-outline btn-sm" data-fine-no="${f.id}" data-kind="not_received">⏳ لم يتم استلام المبلغ</button><button class="btn btn-danger btn-sm" data-fine-no="${f.id}" data-kind="rejected">✕ رفض</button><button class="btn btn-danger btn-sm" data-fine-no="${f.id}" data-kind="fake">⛔ مزيف</button></div>` : ''}</div>`)}</div>` : ''}
      ${d.stopped.length ? html`<div class="pay-list" style="margin-top:.5rem">${d.stopped.map((x) => html`<div class="card pay-row">
        <div class="grow"><b>${x.name}</b> ${x.banned_at ? html`<span class="badge red">🚫 موقوف نهائياً</span>` : html`<span class="badge red">⛔ متوقف حتى دفع الغرامة</span>`}
          <div class="tiny muted">النقاط الحالية ${x.red_points} · مجموع السجل ${x.red_points_total}${x.fine_status ? ` · الغرامة: ${{ awaiting_amount: 'بانتظار تحديد المبلغ', due: 'مستحقة', submitted: 'بانتظار التأكيد', paid: 'مدفوعة', waived: 'معفاة' }[x.fine_status] || ''}` : ''}${x.fine_amount ? ` (${nf.format(x.fine_amount)} ج.س)` : ''}</div></div>
        <a class="btn btn-outline btn-sm" href="#/merchants?open=${x.id}">فتح ملف المتجر</a></div>`)}</div>`
        : !d.fines.length ? html`<p class="small muted">لا توجد غرامات أو متاجر موقوفة ✅</p>` : ''}
    </section>

    <section class="fin-sec"><h3>⑤ تأمينات المتاجر — طابقها مع حساب زول فود</h3>
      <p class="tiny muted">${dep.config.amount ? `التأمين المطلوب ${nf.format(dep.config.amount)} ج.س — المتجر الملزَم ما يستقبل طلبات قبل ما يكتمل، ولو تأخر في سداد كشف لحد الإيقاف يُسدَّد من تأمينه تلقائياً ويُطلب منه التكملة.` : 'التأمين غير مفعّل (المبلغ 0) — يفعّله المدير من «🔐 التأمين والاسترداد».'}</p>
      ${dep.pending.length ? html`<div class="pay-list">${dep.pending.map((x) => html`<div class="card pay-row">
        <div class="grow"><b>${x.store}</b> <span class="badge">🔐 تأمين</span><div class="small">رقم العملية: <b class="num">${x.reference}</b> <button class="btn btn-ghost btn-xs" data-copy="${x.reference}" data-what="رقم العملية">📋</button></div><div class="tiny muted">${fmtDateTime(x.created_at)}</div></div>
        <b class="pay-amt">${money(x.amount)}</b>
        <div class="row wrap" style="gap:.25rem">${x.receipt_file ? html`<button class="btn btn-ghost btn-xs" data-file="${x.receipt_file}">📸 الإشعار</button>` : ''}</div>
        ${settle ? html`<div class="row wrap" style="gap:.35rem"><button class="btn btn-success btn-sm" data-dep="${x.id}" data-ok="1">✓ وصل</button><button class="btn btn-outline btn-sm" data-dep="${x.id}">⏳ ما وصل</button><button class="btn btn-danger btn-sm" data-dep="${x.id}" data-fake="1">⛔ مزيف</button></div>` : ''}</div>`)}</div>`
        : html`<p class="small muted">لا توجد تحويلات تأمين بانتظار المطابقة ✅</p>`}
    </section>

    <section class="fin-sec"><h3>⑥ استرداد مبالغ العملاء — متأخر أو عليه خلاف</h3>
      <p class="tiny muted">طلب مدفوع ما اتوصّل: المتجر يرجّع المبلغ كامل لحساب العميل خلال ${dep.config.refundHours} ساعة ويرفع الإيصال، والعميل يأكّد. لو المتجر تأخر أو في خلاف، زول فود ممكن ترجّع للعميل من حسابها ويُضاف المبلغ على كشف المتجر.</p>
      ${rf.refunds.length ? html`<div class="pay-list">${rf.refunds.map((x) => html`<div class="card pay-row">
        <div class="grow"><b>${x.store}</b> ← <b>${x.customer}</b> <span class="tiny muted num">${x.customer_phone}</span> <span class="badge ${x.overdue || x.status !== 'due' ? 'red' : 'amber'}">${x.overdue ? '⛔ متأخر — ' : ''}${x.statusAr}</span> <span class="tiny muted">الطلب ${x.code}</span>
          ${x.customer_account_no ? html`<div class="small">${x.customer_bank}: <b class="num">${x.customer_account_no}</b> <button class="btn btn-ghost btn-xs" data-copy="${x.customer_account_no}" data-what="رقم الحساب">📋</button> · ${x.customer_account_name}</div>` : html`<div class="small amber">العميل لسه ما أدخل حساب الاسترداد</div>`}
          ${x.store_ref ? html`<div class="tiny">رقم عملية المتجر: <b class="num">${x.store_ref}</b> ${x.store_receipt ? html`<button class="btn btn-ghost btn-xs" data-file="${x.store_receipt}">📸 إيصال المتجر</button>` : ''}</div>` : ''}
          ${x.note ? html`<div class="tiny red">«${x.note}»</div>` : ''}
          ${x.due_at ? html`<div class="tiny muted">المهلة حتى ${fmtDateTime(x.due_at.replace(' ', 'T') + 'Z')}</div>` : ''}</div>
        <b class="pay-amt">${money(x.amount)}</b>
        ${settle && x.customer_account_no ? html`<form class="row pay-form" data-zolpay="${x.id}" style="gap:.35rem"><input class="input" name="ref" placeholder="رقم العملية" required minlength="4" style="width:9.5rem"><button class="btn btn-primary btn-sm" title="بعد ما تحوّل للعميل من حساب زول فود">💸 زول فود رجّعت للعميل</button></form>` : ''}</div>`)}</div>`
        : html`<p class="small muted">ما في استرداد متأخر أو عليه خلاف ✅</p>`}
    </section>`);

  const reload = () => router.run();
  const tick = () => c.querySelectorAll('[data-until]').forEach((el) => { const t = Math.max(0, Math.floor((Date.parse(el.dataset.until) - Date.now()) / 1000)); el.textContent = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':'); });
  tick(); const timer = setInterval(() => { if (!document.body.contains(c)) return clearInterval(timer); tick(); }, 1000);
  c.addEventListener('click', async (e) => {
    const fl = e.target.closest('[data-file]');
    if (fl) { e.preventDefault(); return viewFile(fl.dataset.file, /\.pdf$/i.test(fl.dataset.file) ? 'application/pdf' : 'image/*'); }
    const cp = e.target.closest('[data-copy]');
    if (cp) { e.preventDefault(); return copy(cp.dataset.copy, cp.dataset.what); }
    const st = e.target.closest('[data-st]');
    if (st) { e.preventDefault(); return statementDrawer(Number(st.dataset.st)); }
    const v = e.target.closest('[data-verify]');
    if (v) return busy(v, async () => { await api.post(`/api/admin/payments/${v.dataset.verify}/verify`, { approve: true }); toast('تمت المطابقة وسُجّل التحويل في الدفاتر', 'success'); reload(); });
    const fo = e.target.closest('[data-fine-ok]');
    if (fo) { if (!(await confirmDialog({ title: 'تأكيد دفع الغرامة', message: 'تأكدت أن المبلغ وصل لحساب زول فود؟ سيعود المتجر وتُصفَّر نقاطه.', confirmText: 'نعم، وصل' }))) return; return busy(fo, async () => { await api.post(`/api/admin/fines/${fo.dataset.fineOk}/decide`, { ok: true }); toast('تم — عاد المتجر للعمل', 'success'); reload(); }); }
    const fn = e.target.closest('[data-fine-no]');
    if (fn) { const kind = fn.dataset.kind || 'not_received'; const note = await confirmDialog({ title: kind === 'fake' ? '⛔ إيصال غرامة مزيف' : kind === 'rejected' ? 'رفض دفع الغرامة' : 'لم يتم استلام مبلغ الغرامة', message: kind === 'fake' ? 'يُسجَّل ⛔ تحذير على المتجر ويُحجب لو تكرر.' : 'يصل ذلك للمتجر ليصحّح ويعيد الإرسال.', confirmText: 'إرسال', danger: kind !== 'not_received', input: { label: kind === 'not_received' ? 'ملاحظة (اختياري)' : 'السبب', required: kind !== 'not_received', min: 3 } }); if (note === false) return; return busy(fn, async () => { await api.post(`/api/admin/fines/${fn.dataset.fineNo}/decide`, { ok: false, kind, note: note || '' }); toast('تم إبلاغ المتجر'); reload(); }); }
    const dp = e.target.closest('[data-dep]');
    if (dp) {
      const ok = !!dp.dataset.ok, fake = !!dp.dataset.fake;
      let note = '';
      if (ok) { if (!(await confirmDialog({ title: 'تأكيد وصول التأمين', message: 'تأكدت إن المبلغ ظهر في حساب زول فود بنفس رقم العملية؟', confirmText: 'نعم، وصل' }))) return; }
      else { note = await confirmDialog({ title: fake ? '⛔ إيصال تأمين مزيف' : 'تحويل التأمين ما وصل', message: fake ? 'يُسجَّل ⛔ تحذير على المتجر ويُحجب لو تكرر.' : 'يصل للمتجر ليتأكد ويعيد الإرسال.', confirmText: 'إرسال', danger: fake, input: { label: fake ? 'السبب' : 'ملاحظة (اختياري)', required: fake, min: 3 } }); if (note === false) return; }
      return busy(dp, async () => { await api.post(`/api/admin/deposits/${dp.dataset.dep}/decide`, { ok, fake, note: note || '' }); toast(ok ? 'تم — أُضيف لرصيد تأمين المتجر' : 'تم إبلاغ المتجر', ok ? 'success' : undefined); reload(); });
    }
    const rj = e.target.closest('[data-reject]');
    if (rj) {
      const kind = rj.dataset.kind || 'not_received';
      const note = await confirmDialog({ title: kind === 'fake' ? '⛔ إيصال مزيف / تحويل غير حقيقي' : kind === 'rejected' ? 'رفض الدفعة' : 'لم يتم استلام المبلغ', message: kind === 'fake' ? 'تُرفض الدفعة ويُسجَّل ⛔ تحذير على المنشأة، وتُحجب تلقائياً لو تكرر. استخدمه فقط لو متأكد إنه تزوير.' : kind === 'rejected' ? 'عند خطأ في المبلغ أو إيصال غير صحيح. يصل السبب للمنشأة.' : 'المبلغ لم يظهر في حساب زول فود — ستُبلَّغ المنشأة لتتأكد وتعيد الإرسال.', confirmText: 'إرسال', danger: kind !== 'not_received', input: { label: kind === 'not_received' ? 'ملاحظة (اختياري)' : 'السبب', required: kind !== 'not_received', min: 3 } });
      if (note === false) return;
      return busy(rj, async () => { await api.post(`/api/admin/payments/${rj.dataset.reject}/verify`, { approve: false, kind, note: note || '' }); toast(kind === 'fake' ? '⛔ رُفضت وسُجّلت محاولة تزوير' : kind === 'rejected' ? 'رُفضت الدفعة' : 'تم: لم يتم استلام المبلغ'); reload(); });
    }
  });
  c.querySelectorAll('[data-pay]').forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    busy(btn, async () => { await api.post(`/api/admin/payouts/courier/${f.dataset.pay}`, { reference: f.ref.value.trim() }); toast('تم تسجيل الصرف — وصل للمندوب إشعار', 'success'); reload(); });
  }));
  c.querySelectorAll('[data-paystore]').forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    busy(btn, async () => { await api.post(`/api/admin/payouts/store/${f.dataset.paystore}`, { reference: f.ref.value.trim() }); toast('تم تسجيل التحويل — وصل للمتجر إشعار', 'success'); reload(); });
  }));
  c.querySelectorAll('[data-zolpay]').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(await confirmDialog({ title: 'زول فود رجّعت المبلغ للعميل', message: 'حوّلت المبلغ كامل لحساب العميل من حساب زول فود؟ يُضاف المبلغ على كشف المتجر القادم ويوصل إشعار للعميل والمتجر.', confirmText: 'نعم، حوّلت' }))) return;
    busy(f.querySelector('button'), async () => { await api.post(`/api/admin/refunds/${f.dataset.zolpay}/zol-pay`, { reference: f.ref.value.trim() }); toast('تم — أُضيف على كشف المتجر', 'success'); reload(); });
  }));
  c.querySelector('#recon')?.addEventListener('click', () => reconcileModal(api, reload));
  c.querySelector('#depcfg')?.addEventListener('click', () => depositModal(api, dep, reload));
  c.querySelector('#close-now')?.addEventListener('click', async (e) => {
    if (!(await confirmDialog({ title: 'إقفال اليوم الآن', message: `سيُقفل يوم ${d.lastClose.label}: تصدر كشوف المتاجر وتُرسل لها، وتُجهَّز أرباح المناديب للصرف. يحدث هذا تلقائياً عادةً عند ${String(cfg.closeHour).padStart(2, '0')}:00.`, confirmText: 'إقفال' }))) return;
    busy(e.target, async () => { const r = await api.post('/api/admin/payouts/close-now'); toast(`تم الإقفال: ${r.stores} متجر · ${r.couriers} مندوب`, 'success'); reload(); });
  });
  c.querySelector('#cfg')?.addEventListener('click', () => {
    const m = modal({
      title: '⚙️ إعدادات الإقفال اليومي',
      body: html`<form id="cf" class="stack">
        <div class="field"><label>دورة التسوية</label><select class="input" name="settlement_cycle"><option value="daily" ${cfg.cycle === 'daily' ? 'selected' : ''}>يومية (موصى بها)</option><option value="weekly" ${cfg.cycle === 'weekly' ? 'selected' : ''}>أسبوعية</option></select></div>
        <div class="field"><label>ساعة الإقفال (بتوقيت الخرطوم)</label><select class="input" name="daily_close_hour">${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${cfg.closeHour === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`)}</select></div>
        <div class="field"><label>تحذير + نقطة حمراء بعد (ساعات من الإقفال)</label><input class="input" type="number" min="0" max="72" name="store_pay_deadline_hours" value="${cfg.remindAfterHours}"></div>
        <div class="field"><label>إيقاف استقبال الطلبات بعد (ساعات) — 0 = بدون إيقاف</label><input class="input" type="number" min="0" max="168" name="store_hold_after_hours" value="${cfg.holdAfterHours}"></div>
        <div class="field"><label>تكرار التنبيه الصوتي للمتجر (دقائق)</label><input class="input" type="number" min="5" max="240" name="dues_nag_minutes" value="${cfg.nagMinutes}"></div>
        <div class="field"><label>غرامة وإيقاف عند (نقاط حمراء)</label><input class="input" type="number" min="1" max="50" name="red_points_fine_at" value="${cfg.fineAt}"></div>
        <div class="field"><label>إيقاف نهائي إذا تجاوز السجل (نقطة)</label><input class="input" type="number" min="1" max="500" name="red_points_ban_over" value="${cfg.banOver}"></div>
        <p class="tiny muted">الإيقاف المؤقت يُرفع تلقائياً بمجرد أن يُدخل المتجر رقم التحويل. العميل يرى «المتجر غير متاح مؤقتاً» فقط.</p></form>`,
      foot: html`<button class="btn btn-primary" id="sv">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
    });
    m.el.querySelector('#sv').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#cf');
      await api.put('/api/admin/payouts/config', { settlement_cycle: f.settlement_cycle.value, daily_close_hour: Number(f.daily_close_hour.value), store_pay_deadline_hours: Number(f.store_pay_deadline_hours.value), store_hold_after_hours: Number(f.store_hold_after_hours.value),
        dues_nag_minutes: Number(f.dues_nag_minutes.value), red_points_fine_at: Number(f.red_points_fine_at.value), red_points_ban_over: Number(f.red_points_ban_over.value) });
      m.close(); toast('تم حفظ إعدادات الإقفال', 'success'); reload();
    }));
  });
}

const readFile = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('تعذّر قراءة الملف')); r.readAsDataURL(file); });

/** «مطابقة كشف البنك»: upload the statement, see what matched, confirm the ticked matches in one step. */
function reconcileModal(api, reload) {
  const m = modal({
    title: '📄 مطابقة كشف البنك',
    body: html`<div class="stack" id="rc">
      <p class="small">نزّل كشف حساب زول فود (بنكك أو فوري) من تطبيق البنك وارفعه هنا — Excel أو CSV — أو انسخ نص الكشف والصقه. النظام بيدوّر على كل تحويل منتظر التأكيد برقم العملية والمبلغ.</p>
      <div class="field"><label>ملف الكشف</label><input class="input" type="file" name="f" accept=".xlsx,.csv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
      <div class="field"><label>أو الصق نص الكشف</label><textarea class="input" name="t" rows="5" placeholder="كل عملية في سطر: التاريخ، رقم العملية، المبلغ…"></textarea></div>
      <div id="rcout"></div></div>`,
    foot: html`<button class="btn btn-primary" id="go">🔍 طابق</button><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
  let src = null, run = null;
  const box = m.el.querySelector('#rc');
  const out = m.el.querySelector('#rcout');
  const row = (x, tick) => html`<label class="card pay-row" style="padding:.5rem">${tick ? html`<input type="checkbox" checked data-k="${x.kind}" data-i="${x.id}">` : ''}<div class="grow"><b>${x.kindAr}</b> — ${x.who || ''} <div class="tiny">رقم العملية <b class="num">${x.ref}</b>${x.line ? html` · <span class="muted">${x.line}</span>` : ''}</div></div><b class="num">${money(x.amount)}</b></label>`;
  m.el.querySelector('#go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const file = box.querySelector('[name=f]').files[0];
    src = file ? { fileDataUrl: await readFile(file) } : { text: box.querySelector('[name=t]').value };
    const r = await api.post('/api/admin/reconcile', src);
    run = r.run;
    mount(out, html`<p class="small">قرأنا <b class="num">${r.rows}</b> سطر من الكشف.</p>
      <h4 class="green">✅ مطابق (${r.matched.length})</h4>${r.matched.length ? html`<div class="pay-list">${r.matched.map((x) => row(x, true))}</div><button class="btn btn-success" id="cf">✓ تأكيد المحدد</button>` : html`<p class="tiny muted">لا شيء</p>`}
      <h4 class="red">⚠️ الرقم موجود لكن المبلغ مختلف (${r.wrongAmount.length})</h4>${r.wrongAmount.length ? html`<div class="pay-list">${r.wrongAmount.map((x) => row(x))}</div><p class="tiny muted">راجعها يدوياً — ما بتتأكد من هنا.</p>` : html`<p class="tiny muted">لا شيء</p>`}
      <h4 class="amber">⏳ ما ظهرت في الكشف (${r.missing.length})</h4>${r.missing.length ? html`<div class="pay-list">${r.missing.map((x) => row(x))}</div><p class="tiny muted">ممكن لسه ما وصلت، أو الرقم غلط — تابعها من أقسامها.</p>` : html`<p class="tiny muted">لا شيء</p>`}`);
    out.querySelector('#cf')?.addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
      const items = [...out.querySelectorAll('input[data-k]:checked')].map((i) => ({ kind: i.dataset.k, id: Number(i.dataset.i) }));
      if (!items.length) return toast('حدد عمليات للتأكيد');
      const c2 = await api.post(`/api/admin/reconcile/${run}/confirm`, { ...src, items });
      toast(`تم تأكيد ${c2.confirmed} عملية${c2.skipped.length ? ` · ${c2.skipped.length} ما اتأكدت` : ''}`, 'success');
      m.close(); reload();
    }));
  }));
}

/** Owner: deposit amount, refund deadline, which stores must keep a deposit, and returning a deposit. */
function depositModal(api, dep, reload) {
  const m = modal({
    title: '🔐 التأمين والاسترداد',
    body: html`<form id="df" class="stack">
      <div class="field"><label>مبلغ التأمين المطلوب من المتجر (ج.س) — 0 = غير مفعّل</label><input class="input" type="number" min="0" name="amount" value="${dep.config.amount}"></div>
      <div class="field"><label>مهلة المتجر لإرجاع مبلغ العميل (ساعات)</label><input class="input" type="number" min="1" max="168" name="hours" value="${dep.config.refundHours}"></div>
      <label class="row" style="gap:.4rem"><input type="checkbox" name="all"> إلزام كل المتاجر الحالية بالتأمين (المتاجر الجديدة تُلزَم تلقائياً)</label>
      <p class="tiny muted">المتجر الملزَم ما يستقبل طلبات قبل ما يكتمل تأمينه. لو تأخر في سداد كشف لحد الإيقاف، يُسدَّد من التأمين تلقائياً ويُطلب منه التكملة.</p>
      <h4>المتاجر</h4><div class="pay-list">${dep.stores.map((s) => html`<div class="card pay-row" style="padding:.45rem">
        <label class="grow row" style="gap:.4rem"><input type="checkbox" data-req="${s.id}" ${s.required ? 'checked' : ''}> <b>${s.name}</b></label>
        <span class="small">رصيد: <b class="num">${nf.format(s.balance)}</b>${s.short ? html` <span class="red">· ناقص ${nf.format(s.short)}</span>` : ''}</span>
        ${s.balance > 0 ? html`<button type="button" class="btn btn-ghost btn-xs" data-rel="${s.id}" data-bal="${s.balance}">💸 إرجاع</button>` : ''}</div>`)}</div></form>`,
    foot: html`<button class="btn btn-primary" id="sv">حفظ</button><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
  const f = m.el.querySelector('#df');
  f.addEventListener('change', async (e) => {
    const cb = e.target.closest('[data-req]');
    if (cb) { await api.put(`/api/admin/deposits/store/${cb.dataset.req}`, { required: cb.checked }); toast('تم'); }
  });
  f.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rel]');
    if (!b) return;
    const ref = await confirmDialog({ title: 'إرجاع التأمين للمتجر', message: `حوّل للمتجر من حساب زول فود أولاً (الرصيد ${nf.format(Number(b.dataset.bal))} ج.س)، ثم اكتب رقم العملية. يُرجَّع الرصيد كامل.`, confirmText: 'تم التحويل', input: { label: 'رقم العملية', required: true, min: 4 } });
    if (ref === false) return;
    busy(b, async () => { await api.post(`/api/admin/deposits/store/${b.dataset.rel}/release`, { amount: Number(b.dataset.bal), reference: ref }); toast('تم إرجاع التأمين', 'success'); m.close(); reload(); });
  });
  m.el.querySelector('#sv').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    await api.put('/api/admin/deposits/config', { amount: Number(f.amount.value) || 0, refundHours: Number(f.hours.value) || 24, requireAll: f.all.checked });
    m.close(); toast('تم الحفظ', 'success'); reload();
  }));
}
