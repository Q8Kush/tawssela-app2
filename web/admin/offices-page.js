// «مكاتبنا» — the offices of ZOL FOOD: head office + one office per city, each with its departments and employees.
// Only the general manager and the executive director. Employees see their own assignments in «شغلي ومهامي».
import { html, money, moneyText, fmtDateTime, timeAgo, toast, errorToast, modal, confirmDialog, formData, busy } from '/shared/ui.js';

const nf = new Intl.NumberFormat('en-US');
const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const ST_AR = { present: ['حاضر', 'green'], late: ['متأخر', 'orange'], absent: ['غايب', 'red'], leave: ['إجازة', 'blue'], off: ['عطلة', ''], not_yet: ['لسه', ''] };
const KIND_AR = { review: ['⭐ تقييم', 'green'], warning: ['⚠️ إنذار', 'red'], bonus: ['🎁 مكافأة', 'orange'], note: ['🔒 ملاحظة خاصة', 'dark'] };
const PRI_AR = { high: ['عاجل', 'red'], normal: ['عادي', ''], low: ['غير مستعجل', 'blue'] };
const hrs = (m) => (m >= 60 ? `${Math.floor(m / 60)} س ${m % 60 ? `${m % 60} د` : ''}` : `${m || 0} د`);
const localTime = (utc) => (utc ? new Date(`${utc.replace(' ', 'T')}Z`).toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Khartoum' }) : '—');
const initial = (n) => String(n || '؟').trim().charAt(0);
const kpi = (icon, label, value, sub = '', tone = '') => html`<div class="kpi ${tone}"><div class="kpi-top"><span class="kpi-ico">${icon}</span><span class="kpi-label">${label}</span></div><div class="kpi-val">${value}</div><div class="kpi-foot">${sub}</div></div>`;

export function createOffices({ api, st, shell, denied, router, isGM, isBoss, mount, bind }) {
  let meta = null;
  const loadMeta = async (force = false) => { if (!meta || force) meta = await api.get('/api/offices'); return meta; };
  const deptTitle = (k) => meta?.depts?.[k]?.title || k;
  const dot = (t) => (t?.onLeave ? html`<span class="of-dot leave" title="إجازة"></span>` : t?.online ? html`<span class="of-dot on" title="شغّال هسة"></span>` : t?.firstAt ? html`<span class="of-dot idle" title="دخل اليوم"></span>` : html`<span class="of-dot off" title="ما دخل اليوم"></span>`);
  const person = (m) => html`<a class="of-person" href="#/offices/staff/${m.id}"><span class="of-av">${initial(m.name)}</span><span class="grow"><b>${m.name}</b>${m.execDirector ? html` <span class="badge solid tiny">⭐ تنفيذي</span>` : ''}
    <span class="tiny muted" style="display:block">${m.today?.onLeave ? `🌴 إجازة لحد ${m.today.onLeave.until} — البديل ${m.today.onLeave.cover}` : m.today?.firstAt ? `دخل ${localTime(m.today.firstAt)} · شغّال ${hrs(m.today.activeMin)}` : 'ما دخل اليوم'}${m.tasks?.n ? ` · 📌 ${m.tasks.n}${m.tasks.late ? ` (${m.tasks.late} متأخر)` : ''}` : ''}</span></span>${dot(m.today)}</a>`;

  // ---------------- offices list ----------------
  async function list() {
    const c = shell('offices', '🏢 مكاتبنا', isGM() ? html`<button class="btn btn-primary" id="newoff">+ مكتب جديد</button>` : '');
    if (!isBoss()) return denied(c);
    const d = await loadMeta(true);
    const hq = d.offices.filter((o) => o.kind === 'hq'), cities = d.offices.filter((o) => o.kind === 'city');
    const card = (o) => html`<a class="card of-card ${o.status}" href="#/offices/${o.id}">
      <div class="row between"><h3>${o.kind === 'hq' ? '🏛️' : '🏢'} ${o.name}</h3>${o.status === 'planned' ? html`<span class="badge">قريباً</span>` : html`<span class="badge green">شغّال</span>`}</div>
      ${o.cities?.length > 1 ? html`<div class="small">📍 ${o.city}</div>` : ''}
      <div class="tiny muted">${o.manager ? `مدير المكتب: ${o.manager.name}` : 'ما في مدير مكتب لسه'} · ${o.workStart}–${o.workEnd}</div>
      ${o.phone || o.supportPhone || o.whatsapp ? html`<div class="tiny" dir="auto">${o.phone ? `☎️ ${o.phone}` : ''}${o.supportPhone ? ` · 🎧 ${o.supportPhone}` : ''}${o.whatsapp ? ` · 💬 ${o.whatsapp}` : ''}</div>` : html`<div class="tiny muted">ما في أرقام تواصل لسه</div>`}
      <div class="of-chips">${o.depts.map((k) => html`<span class="chip sm">${d.depts[k]?.icon} ${d.depts[k]?.title}</span>`)}</div>
      <div class="of-stats"><div><b class="num">${o.staff}</b><span>موظف</span></div><div><b class="num" style="color:var(--green)">${o.online}</b><span>شغّال هسة</span></div><div><b class="num">${nf.format(o.numbers.orders)}</b><span>طلب اليوم</span></div><div><b class="num">${nf.format(o.numbers.delivered)}</b><span>اتوصّل</span></div></div>
      ${o.onLeave ? html`<div class="tiny" style="color:var(--blue)">🌴 ${o.onLeave} في إجازة اليوم</div>` : ''}</a>`;
    mount(c, html`<div class="alert info" style="margin-bottom:1rem">🔒 القسم ده بتشوفه انت والمدير التنفيذي بس. المكتب الرئيسي فيه الأقسام المركزية (المالية والتسويق) لكل المدن، ومكتب كل مدينة فيه شغل الأرض (العمليات، خدمة العملاء، الشركاء). أي فتح لملف موظف بيتسجّل في سجل النشاط.</div>
      ${d.devices?.length ? html`<section class="card" style="border:1px solid var(--orange);margin-bottom:1rem"><h3 style="margin:0 0 .5rem">💻 طلبات دخول من جهاز جديد (${d.devices.length})</h3>
        <p class="tiny muted" style="margin:0 0 .5rem">الموظفين بيدخلوا من كمبيوتر المكتب بس. وافق بس لو ده كمبيوتر المكتب — الموافقة بتطلّع الموظف من جهازه القديم.</p>
        ${d.devices.map((r) => html`<div class="of-log"><b>${r.name}</b><span class="small grow">${r.has_device ? `جهاز جديد بدل «${r.current_label}»` : 'أول جهاز'} — ${r.label}${r.ip ? html` · <span dir="ltr">${r.ip}</span>` : ''} · ${timeAgo(r.created_at)}</span>
          <button class="btn btn-sm btn-primary" data-act="devok" data-id="${r.id}">✅ وافق</button><button class="btn btn-sm btn-ghost" data-act="devno" data-id="${r.id}">رفض</button></div>`)}</section>` : ''}
      ${hq.length ? html`<h3 class="of-h">المكتب الرئيسي</h3><div class="of-grid">${hq.map(card)}</div>` : ''}
      <h3 class="of-h">مكاتب المدن</h3><div class="of-grid">${cities.length ? cities.map(card) : html`<div class="empty">ما في مكاتب مدن لسه</div>`}</div>
      ${d.closed.length ? html`<p class="tiny muted" style="margin-top:1rem">مكاتب مقفولة: ${d.closed.map((o) => o.name).join('، ')}</p>` : ''}`);
    document.querySelector('#newoff')?.addEventListener('click', () => officeForm());
    bind(c, {
      devok: (el) => busy(el, async () => { await api.post(`/api/offices/devices/${el.dataset.id}/decide`, { approve: true }); toast('اتعتمد الجهاز', 'success'); router.run(); }),
      devno: (el) => busy(el, async () => { await api.post(`/api/offices/devices/${el.dataset.id}/decide`, { approve: false }); toast('اترفض الطلب', 'success'); router.run(); }),
    });
  }

  function officeForm(o = null) {
    const d = meta;
    const takenBy = new Map(); for (const x of d.offices) if (x.id !== o?.id) for (const c of x.cityIds || []) takenBy.set(c, x.name);
    const v = { name: '', cityIds: [], supportPhone: '', whatsapp: '', depts: ['ops', 'support', 'partners'], workStart: '08:00', workEnd: '16:00', workDays: [6, 0, 1, 2, 3, 4], address: '', phone: '', status: 'active', manager: null, ...o };
    const m = modal({ title: o ? `تعديل ${o.name}` : 'مكتب جديد', wide: true, body: html`<form id="of"><div class="grid grid-2">
      <div class="field"><label>اسم المكتب</label><input class="input" name="name" required minlength="2" value="${v.name}" placeholder="مثلاً: مكتب كسلا"></div>
      <div class="field"><label>هاتف المكتب</label><input class="input" name="phone" dir="ltr" inputmode="tel" value="${v.phone || ''}" placeholder="0912345678"></div>
      <div class="field"><label>بداية الدوام</label><input class="input" type="time" name="workStart" value="${v.workStart}"></div>
      <div class="field"><label>نهاية الدوام</label><input class="input" type="time" name="workEnd" value="${v.workEnd}"></div>
      <div class="field"><label>العنوان</label><input class="input" name="address" value="${v.address || ''}"></div>
      <div class="field"><label>رقم خدمة العملاء</label><input class="input" name="supportPhone" dir="ltr" inputmode="tel" value="${v.supportPhone || ''}"></div>
      <div class="field"><label>واتساب المكتب</label><input class="input" name="whatsapp" dir="ltr" inputmode="tel" value="${v.whatsapp || ''}"></div>
      <div class="field"><label>مدير المكتب</label><select class="input" name="managerId"><option value="">— ما في —</option>${d.staff.map((s) => html`<option value="${s.id}" ${v.manager?.id === s.id ? 'selected' : ''}>${s.name}</option>`)}</select></div>
      <div class="field"><label>الحالة</label><select class="input" name="status"><option value="active" ${v.status === 'active' ? 'selected' : ''}>شغّال</option><option value="planned" ${v.status === 'planned' ? 'selected' : ''}>قريباً</option>${o ? html`<option value="closed">مقفول</option>` : ''}</select></div></div>
      <div class="field"><label>المدن اللي بيخدمها المكتب <span class="tiny muted">(فاضي = مكتب رئيسي / مركزي لكل المدن)</span></label><div class="grid grid-4" style="gap:.2rem" id="ofcities">${d.cities.map((c) => html`<label class="check small" ${takenBy.has(c.id) ? html`title="تابعة لـ ${takenBy.get(c.id)}" style="opacity:.45"` : ''}><input type="checkbox" name="cityIds" data-multi="1" data-type="number" value="${c.id}" ${v.cityIds.includes(c.id) ? 'checked' : ''} ${takenBy.has(c.id) ? 'disabled' : ''}> ${c.name_ar}${c.active ? '' : ' (قريباً)'}</label>`)}</div>
        <p class="tiny muted">الأرقام بتظهر للعملاء في المدن دي في «تواصل معنا».</p></div>
      <div class="field"><label>أقسام المكتب</label><div class="grid grid-3" style="gap:.3rem">${Object.entries(d.depts).map(([k, x]) => html`<label class="check small"><input type="checkbox" name="depts" data-multi="1" value="${k}" ${v.depts.includes(k) ? 'checked' : ''}> ${x.icon} ${x.title}</label>`)}</div></div>
      <div class="field"><label>أيام الدوام</label><div class="row wrap" style="gap:.3rem">${[6, 0, 1, 2, 3, 4, 5].map((i) => html`<label class="check small"><input type="checkbox" name="workDays" data-multi="1" data-type="number" value="${i}" ${v.workDays.includes(i) ? 'checked' : ''}> ${DAYS_AR[i]}</label>`)}</div></div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    const f = m.el.querySelector('#of');
    m.el.querySelector('#ofcities').addEventListener('change', (e) => {
      if (o) return;
      const checked = [...f.querySelectorAll('[name=cityIds]:checked')];
      const name = f.querySelector('[name=name]'); const c = d.cities.find((x) => String(x.id) === e.target.value);
      if (c && e.target.checked && !name.value) name.value = `مكتب ${c.name_ar}`;
      f.querySelectorAll('[name=depts]').forEach((i) => { i.checked = (checked.length ? ['ops', 'support', 'partners'] : ['money', 'content']).includes(i.value); });
    });
    m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (!f.reportValidity()) return;
      const b = formData(f);
      if (!b.depts?.length) throw new Error('اختر قسم واحد على الأقل');
      const body = { name: b.name, cityIds: b.cityIds || [], depts: b.depts, managerId: b.managerId ? Number(b.managerId) : undefined, address: b.address || '', phone: b.phone || '', supportPhone: b.supportPhone || '', whatsapp: b.whatsapp || '', workStart: b.workStart || undefined, workEnd: b.workEnd || undefined, workDays: b.workDays, status: b.status };
      if (o) await api.put(`/api/offices/${o.id}`, body); else await api.post('/api/offices', body);
      m.close(); toast('اتحفظ المكتب', 'success'); meta = null; router.run();
    }));
  }

  // ---------------- one office ----------------
  async function office({ params }) {
    const c = shell('offices', '🏢 المكتب');
    if (!isBoss()) return denied(c);
    await loadMeta();
    const { office: o } = await api.get(`/api/offices/${params.id}`);
    const t = document.querySelector('.tb-title h1'); if (t) t.textContent = `${o.kind === 'hq' ? '🏛️' : '🏢'} ${o.name}`;
    const n = o.numbers;
    mount(c, html`<div class="row between wrap" style="gap:.5rem;margin-bottom:.8rem"><a class="btn btn-sm btn-ghost" href="#/offices">→ كل المكاتب</a>
        <div class="row" style="gap:.4rem">${isGM() ? html`<button class="btn btn-sm btn-outline" data-act="edit">✏️ تعديل المكتب</button><a class="btn btn-sm btn-outline" href="#/staff">👥 إضافة موظف</a>` : ''}</div></div>
      <p class="small muted" style="margin:0 0 .3rem">${o.city ? `📍 ${o.city} · ` : ''}${o.manager ? `مدير المكتب: ${o.manager.name}` : 'ما في مدير مكتب'} · الدوام ${o.workStart}–${o.workEnd} (${o.workDays.map((i) => DAYS_AR[i]).join('، ')})${o.address ? ` · ${o.address}` : ''}</p>
      <p class="small" style="margin:0 0 .8rem">${o.phone ? html`☎️ المكتب <a href="tel:${o.phone}" dir="ltr">${o.phone}</a> ` : ''}${o.supportPhone ? html`· 🎧 خدمة العملاء <a href="tel:${o.supportPhone}" dir="ltr">${o.supportPhone}</a> ` : ''}${o.whatsapp ? html`· 💬 واتساب <span dir="ltr">${o.whatsapp}</span>` : ''}${!o.phone && !o.supportPhone && !o.whatsapp ? html`<span class="muted">ما في أرقام تواصل — ${isGM() ? 'أضفها من «تعديل المكتب»' : 'المدير العام بيضيفها'}</span>` : ''}</p>
      <div class="kpi-grid">${kpi('🧾', o.kind === 'hq' ? 'طلبات اليوم (كل المدن)' : 'طلبات اليوم', nf.format(n.orders), `اتوصّل ${nf.format(n.delivered)} · اتلغى ${nf.format(n.cancelled)}`)}
        ${kpi('💵', 'رسوم التوصيل المكتملة', money(n.fees))}${kpi('🛵', 'المناديب', nf.format(n.couriers), `متصل هسة ${nf.format(n.couriersOnline)}`)}
        ${kpi('🏪', 'المتاجر المعتمدة', nf.format(n.stores), n.pendingStores ? html`<span class="red bold">${n.pendingStores} منتظر الاعتماد</span>` : 'ما في متجر منتظر', n.pendingStores || n.complaints ? 'alert' : '')}</div>
      <section class="card" style="margin-top:1rem"><div class="row between"><h3>📋 تقرير أحمد ${o.report ? html`<span class="tiny muted">— ${o.report.day}</span>` : ''}</h3><button class="btn btn-sm btn-outline" data-act="report">🔄 تقرير هسة</button></div>
        ${o.report ? html`<pre class="of-report">${o.report.body}</pre>` : html`<p class="muted small">أحمد بيكتب تقرير المكتب كل يوم بعد الدوام (5 مساءً). اضغط «تقرير هسة» لو عاوزه الآن.</p>`}</section>
      <h3 class="of-h">الأقسام</h3>
      <div class="of-grid">${o.deptsDetail.map((dp) => html`<section class="card of-dept"><div class="row between"><h3>${dp.icon} ${dp.title}</h3><span class="tiny muted">🤖 ${dp.ai.map((k) => ({ sarah: 'سارة', omar: 'عمر', maryam: 'مريم', noura: 'نورة', khalid: 'خالد', lian: 'ليان' }[k] || k)).join(' و')}</span></div>
        ${dp.staff.length ? dp.staff.map(person) : html`<div class="of-empty">ما في موظف في القسم ده${isGM() ? html` — <a href="#/staff">أضفه من «الموظفون والصلاحيات»</a> واختار المكتب والقسم` : ''}</div>`}</section>`)}</div>
      ${o.central.length ? html`<h3 class="of-h">من المكتب الرئيسي (بيخدموا المدينة دي كمان)</h3><div class="of-grid">${o.central.map((m) => html`<section class="card of-dept"><div class="tiny muted">${deptTitle(m.section)}</div>${person(m)}</section>`)}</div>` : ''}
      ${o.unassigned.length ? html`<h3 class="of-h">في المكتب بدون قسم من أقسامه</h3><div class="of-grid">${o.unassigned.map((m) => html`<section class="card of-dept">${person(m)}</section>`)}</div>` : ''}`);
    bind(c, {
      edit: () => officeForm(meta.offices.find((x) => x.id === o.id) || o),
      report: (el) => busy(el, async () => { await api.post(`/api/offices/${o.id}/report`); router.run(); }),
    });
  }

  // ---------------- employee file ----------------
  async function staff({ params, query }) {
    const c = shell('offices', '👤 ملف الموظف');
    if (!isBoss()) return denied(c);
    await loadMeta();
    const { staff: s } = await api.get(`/api/offices/staff/${params.uid}`);
    const t = document.querySelector('.tb-title h1'); if (t) t.textContent = `👤 ${s.name}`;
    const tab = query.tab || 'perf';
    const self = !isGM() && s.id === st.me.id;
    const p = s.performance, a = s.attendance;
    const days14 = [...Array(14)].map((_, i) => { const d = new Date(Date.now() + 2 * 3600e3 - i * 864e5).toISOString().slice(0, 10); return [d, p.byDay[d] || 0]; }).reverse();
    const max = Math.max(1, ...days14.map(([, x]) => x));
    const tabs = [['perf', '📊 الأداء'], ['log', `🧾 السجل`], ['att', '🕘 الحضور'], ['tasks', `📌 التكليفات${s.tasks.filter((x) => x.status === 'open').length ? ` (${s.tasks.filter((x) => x.status === 'open').length})` : ''}`], ['reviews', '⭐ التقييمات']];
    const body = {
      perf: html`<div class="kpi-grid">${kpi('⚡', 'إجراءات اليوم', nf.format(p.actionsToday))}${kpi('📅', 'آخر 7 أيام', nf.format(p.actions7))}${kpi('🗓️', 'آخر 30 يوم', nf.format(p.actions30))}${kpi('🕘', 'نسبة الحضور (30 يوم)', a.summary.rate === null ? '—' : `${a.summary.rate}%`, `متوسط الشغل ${hrs(a.summary.avgActiveMin)} في اليوم`)}</div>
        ${p.measures.length ? html`<section class="card" style="margin-top:1rem"><h3>شغل قسم ${s.deptTitle}</h3><table class="mini"><thead><tr><th>البند</th><th class="n">اليوم</th><th class="n">30 يوم</th></tr></thead><tbody>${p.measures.map((x) => html`<tr><td>${x.label}</td><td class="n num">${x.today}</td><td class="n num"><b>${x.total}</b></td></tr>`)}</tbody></table>
          ${p.extra.chatsOpen !== undefined ? html`<p class="small" style="margin:.6rem 0 0">💬 محادثات مفتوحة عنده: <b>${p.extra.chatsOpen}</b> · قفل ${p.extra.chatsDone} في 30 يوم · حالات واتساب مفتوحة ${p.extra.ticketsOpen} · عالج ${p.extra.ticketsDone}</p>` : ''}</section>` : html`<p class="muted small" style="margin-top:1rem">الموظف ما عنده قسم محدد — بيظهر عدد إجراءاته بس.</p>`}
        <section class="card" style="margin-top:1rem"><h3>الإجراءات في آخر 14 يوم</h3><div class="of-bars">${days14.map(([d, x]) => html`<div title="${d}: ${x}"><span style="height:${Math.round((x / max) * 100)}%"></span><i>${d.slice(8)}</i></div>`)}</div>
          <p class="tiny muted" style="margin:.4rem 0 0">آخر إجراء: ${p.lastActionAt ? `${fmtDateTime(p.lastActionAt)} (${timeAgo(p.lastActionAt)})` : 'ما عمل أي إجراء لسه'}</p></section>`,
      log: html`<section class="card"><p class="tiny muted" style="margin:0 0 .5rem">كل حاجة الموظف عملها في لوحة الإدارة، باسمه ووقتها.</p><div id="logbox">${logRows(s.activity)}</div>
        ${s.activity.length >= 60 ? html`<button class="btn btn-sm btn-outline" data-act="more" style="margin-top:.6rem">عرض أقدم</button>` : ''}</section>`,
      att: html`<div class="kpi-grid">${kpi('✅', 'حاضر', a.summary.present)}${kpi('⏰', 'متأخر', a.summary.late, '', a.summary.late ? 'alert' : '')}${kpi('❌', 'غايب', a.summary.absent, '', a.summary.absent ? 'alert' : '')}${kpi('🌴', 'إجازة', a.summary.leave)}</div>
        <p class="small muted" style="margin:.8rem 0">الدوام ${a.hours.start}–${a.hours.end}. الحضور بيتسجّل براه من شغل الموظف في لوحة الإدارة: أول دخول وآخر نشاط ومدة الشغل. التأخير فوق 15 دقيقة بيتحسب.</p>
        <div class="table-wrap"><table class="table"><thead><tr><th>اليوم</th><th>الحالة</th><th>أول دخول</th><th>آخر نشاط</th><th>مدة الشغل</th></tr></thead><tbody>
        ${a.days.map((x) => html`<tr><td class="num small">${x.day} <span class="tiny muted">${DAYS_AR[new Date(`${x.day}T12:00:00Z`).getUTCDay()]}</span></td><td><span class="badge ${ST_AR[x.status][1]}">${ST_AR[x.status][0]}${x.lateMin ? ` ${x.lateMin} د` : ''}</span></td><td class="small">${localTime(x.firstAt)}</td><td class="small">${localTime(x.lastAt)}</td><td class="small">${x.activeMin ? hrs(x.activeMin) : '—'}</td></tr>`)}</tbody></table></div>`,
      tasks: html`${self ? '' : html`<button class="btn btn-primary btn-sm" data-act="task" style="margin-bottom:.8rem">+ تكليف جديد</button>`}
        ${s.tasks.length ? s.tasks.map((x) => html`<section class="card of-task ${x.status}"><div class="row between wrap"><b>${x.title}</b><span class="row" style="gap:.3rem"><span class="badge ${PRI_AR[x.priority][1]}">${PRI_AR[x.priority][0]}</span>${x.status === 'done' ? html`<span class="badge green">✅ اتنجز</span>` : x.status === 'cancelled' ? html`<span class="badge">ملغي</span>` : x.due_at && Date.parse(`${x.due_at.replace(' ', 'T')}Z`) < Date.now() ? html`<span class="badge red">فات موعده</span>` : html`<span class="badge orange">مفتوح</span>`}</span></div>
          ${x.details ? html`<p class="small" style="margin:.3rem 0">${x.details}</p>` : ''}<div class="tiny muted">من ${x.by_name || '—'} · ${fmtDateTime(x.created_at)}${x.due_at ? ` · التسليم ${fmtDateTime(x.due_at)}` : ''}${x.done_at ? ` · اتنجز ${fmtDateTime(x.done_at)}` : ''}</div>
          ${x.done_note ? html`<p class="small" style="margin:.3rem 0 0">📝 ${x.done_note}</p>` : ''}
          ${self ? '' : x.status === 'open' ? html`<button class="btn btn-sm btn-ghost" data-act="tcancel" data-id="${x.id}">إلغاء التكليف</button>` : x.status !== 'done' ? '' : html`<button class="btn btn-sm btn-ghost" data-act="treopen" data-id="${x.id}">إعادة فتح</button>`}</section>`) : html`<div class="empty">ما في تكليفات</div>`}`,
      reviews: html`${self ? '' : html`<div class="row wrap" style="gap:.4rem;margin-bottom:.8rem">${Object.entries(KIND_AR).map(([k, [lbl]]) => html`<button class="btn btn-sm btn-outline" data-act="review" data-kind="${k}">+ ${lbl}</button>`)}</div>`}
        ${s.reviews.length ? s.reviews.map((r) => html`<section class="card"><div class="row between"><span class="badge ${KIND_AR[r.kind][1]}">${KIND_AR[r.kind][0]}${r.score ? ` ${'★'.repeat(r.score)}${'☆'.repeat(5 - r.score)}` : ''}${r.amount ? ` ${moneyText(r.amount)}` : ''}</span><span class="tiny muted">${r.period || ''} · ${r.auto_key ? 'تلقائي من الحضور' : r.by_name || ''} · ${fmtDateTime(r.created_at)}</span></div>${r.note ? html`<p class="small" style="margin:.4rem 0 0">${r.note}</p>` : ''}</section>`) : html`<div class="empty">ما في تقييمات لسه</div>`}
        <p class="tiny muted">التقييم والإنذار والمكافأة بتوصل للموظف إشعار ويشوفها في «شغلي ومهامي». الملاحظة الخاصة ما بتظهر ليه.</p>`,
    };
    mount(c, html`<div class="row between wrap" style="gap:.5rem;margin-bottom:.8rem"><a class="btn btn-sm btn-ghost" href="${s.office ? `#/offices/${s.office.id}` : '#/offices'}">→ ${s.office?.name || 'مكاتبنا'}</a>
        ${self ? '' : html`<div class="row wrap" style="gap:.4rem"><button class="btn btn-sm btn-primary" data-act="task">📌 تكليف</button><button class="btn btn-sm btn-outline" data-act="review" data-kind="review">⭐ تقييم</button><button class="btn btn-sm btn-outline" data-act="cover">🌴 إجازة وبديل</button>${s.status === 'active' ? html`<button class="btn btn-sm btn-dark" data-act="viewas">👁 شوف بعينه</button>` : ''}</div>`}</div>
      <section class="card of-head"><span class="of-av big">${initial(s.name)}</span><div class="grow"><h2 style="margin:0">${s.name} ${dot(s.today)}</h2>
        <div class="small muted">${s.deptTitle ? `قسم ${s.deptTitle}` : 'بدون قسم'}${s.office ? ` · ${s.office.name}` : ''}${s.execDirector ? ' · ⭐ المدير التنفيذي' : ''} · ${s.cities.length ? s.cities.map((x) => x.name_ar).join('، ') : 'كل المدن'}</div>
        <div class="tiny muted">${s.today.onLeave ? `🌴 في إجازة لحد ${s.today.onLeave.until} — البديل ${s.today.onLeave.cover}` : s.today.firstAt ? `دخل اليوم ${localTime(s.today.firstAt)} · شغّال ${hrs(s.today.activeMin)}${s.today.online ? ' · 🟢 شغّال هسة' : ''}` : 'ما دخل اليوم'}${s.status !== 'active' ? ' · ⛔ الحساب موقوف' : ''}</div>
        <div class="tiny" style="margin-top:.3rem">💻 ${s.device ? html`الجهاز المعتمد: <b>${s.device.label}</b> (من ${fmtDateTime(s.device.at)}) ${self ? '' : html`<button class="linkbtn" data-act="devreset">إلغاء الربط</button>`}` : html`<span class="red">ما في جهاز معتمد — ما بيقدر يدخل لحدي ما توافق على جهاز</span>`}</div>
        ${s.deviceReqs?.length && !self ? html`<div style="margin-top:.4rem">${s.deviceReqs.map((r) => html`<div class="alert warn" style="padding:.4rem .6rem;margin-top:.3rem">💻 طلب دخول من ${r.label}${r.ip ? html` · <span dir="ltr">${r.ip}</span>` : ''} · ${timeAgo(r.created_at)} <button class="btn btn-sm btn-primary" data-act="devok" data-id="${r.id}">وافق</button> <button class="btn btn-sm btn-ghost" data-act="devno" data-id="${r.id}">رفض</button></div>`)}</div>` : ''}
        ${s.covers.length ? html`<div class="tiny" style="margin-top:.3rem">${s.covers.map((x) => html`<span class="badge blue">🔁 ${x.user_id === s.id ? `إجازة ${x.from_day} → ${x.to_day} · البديل ${x.cover_name}` : `بديل لـ ${x.user_name} ${x.from_day} → ${x.to_day}`} ${self ? '' : html`<button class="linkbtn" data-act="cancelcover" data-id="${x.id}">إلغاء</button>`}</span> `)}</div>` : ''}</div></section>
      <nav class="hubtabs" style="margin:1rem 0">${tabs.map(([k, l]) => html`<a href="#/offices/staff/${s.id}?tab=${k}" class="${tab === k ? 'active' : ''}">${l}</a>`)}</nav>
      ${body[tab] || body.perf}`);
    let oldest = s.activity.at(-1)?.id;
    bind(c, {
      task: () => taskForm(s),
      devok: (el) => busy(el, async () => { await api.post(`/api/offices/devices/${el.dataset.id}/decide`, { approve: true }); toast('اتعتمد الجهاز', 'success'); router.run(); }),
      devno: (el) => busy(el, async () => { await api.post(`/api/offices/devices/${el.dataset.id}/decide`, { approve: false }); router.run(); }),
      devreset: async () => { if (await confirmDialog({ title: 'إلغاء ربط الجهاز', message: `${s.name} بيطلع من الجهاز فوراً، وأول دخول بعدها محتاج موافقتك على جهاز.`, danger: true, confirmText: 'إلغاء الربط' })) { try { await api.post(`/api/offices/staff/${s.id}/device/reset`); router.run(); } catch (e) { errorToast(e); } } },
      review: (el) => reviewForm(s, el.dataset.kind),
      cover: () => coverForm(s),
      cancelcover: async (el) => { if (await confirmDialog({ title: 'إلغاء الإجازة / البديل', message: 'متأكد؟', confirmText: 'إلغاء' })) { try { await api.del(`/api/offices/covers/${el.dataset.id}`); router.run(); } catch (e) { errorToast(e); } } },
      tcancel: async (el) => { try { await api.put(`/api/offices/tasks/${el.dataset.id}`, { status: 'cancelled' }); router.run(); } catch (e) { errorToast(e); } },
      treopen: async (el) => { try { await api.put(`/api/offices/tasks/${el.dataset.id}`, { status: 'open' }); router.run(); } catch (e) { errorToast(e); } },
      more: (el) => busy(el, async () => { const r = await api.get(`/api/offices/staff/${s.id}/activity?before=${oldest}`); if (!r.activity.length) { el.remove(); return; } oldest = r.activity.at(-1).id; c.querySelector('#logbox').insertAdjacentHTML('beforeend', String(logRows(r.activity))); }),
      viewas: async (el) => {
        const ok = await confirmDialog({ title: `👁 شوف بعين ${s.name}`, message: 'بتنفتح شاشة الموظف زي ما هو شايفها في تبويب جديد، للقراءة بس (ما بتقدر تغيّر أي حاجة)، ولمدة 30 دقيقة. الفتح بيتسجّل في سجل النشاط.', confirmText: 'افتح الشاشة' });
        if (!ok) return;
        const w = window.open('about:blank', '_blank');
        await busy(el, async () => {
          try { const r = await api.post(`/api/offices/staff/${s.id}/viewas`); if (w) w.location = `/admin/?vt=${encodeURIComponent(r.token)}#/`; else toast('المتصفح منع فتح التبويب — اسمح بالنوافذ المنبثقة', 'red'); } catch (e) { w?.close(); throw e; }
        });
      },
    });
  }
  const logRows = (rows) => (rows.length ? rows.map((r) => html`<div class="of-log"><span class="badge ${/reject|suspend|cancel|delete|warning|fake/.test(r.action) ? 'red' : /approv|verified|done|confirm|paid/.test(r.action) ? 'green' : ''}">${r.label}</span>
    <span class="small grow">${r.entity}${r.entity_id ? html` <span class="num">#${r.entity_id}</span>` : ''}${r.details?.name || r.details?.title ? ` — ${r.details.name || r.details.title}` : ''}${r.details?.amount ? ` — ${nf.format(r.details.amount)} ج.س` : ''}</span>
    <span class="tiny muted" title="${fmtDateTime(r.created_at)}">${timeAgo(r.created_at)}</span></div>`) : html`<div class="empty">ما في نشاط مسجّل</div>`);

  function taskForm(s) {
    const m = modal({ title: `📌 تكليف لـ ${s.name}`, body: html`<form id="tf"><div class="field"><label>المطلوب</label><input class="input" name="title" required minlength="3" maxlength="120" placeholder="مثلاً: زيارة 5 مطاعم جديدة في السوق الكبير"></div>
      <div class="field"><label>التفاصيل</label><textarea class="input" name="details" rows="3"></textarea></div>
      <div class="grid grid-2"><div class="field"><label>موعد التسليم</label><input class="input" type="datetime-local" name="dueAt"></div>
      <div class="field"><label>الأولوية</label><select class="input" name="priority"><option value="normal">عادي</option><option value="high">عاجل</option><option value="low">غير مستعجل</option></select></div></div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">إرسال التكليف</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#tf'); if (!f.reportValidity()) return;
      const b = formData(f);
      await api.post(`/api/offices/staff/${s.id}/tasks`, { title: b.title, details: b.details || '', priority: b.priority, dueAt: b.dueAt ? new Date(b.dueAt).toISOString() : undefined });
      m.close(); toast('وصل التكليف للموظف', 'success'); router.go(`#/offices/staff/${s.id}?tab=tasks`);
    }));
  }
  function reviewForm(s, kind = 'review') {
    const month = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 7);
    const m = modal({ title: `${KIND_AR[kind][0]} — ${s.name}`, body: html`<form id="rf">
      ${kind === 'review' ? html`<div class="field"><label>الدرجة</label><div class="row" style="gap:.4rem">${[1, 2, 3, 4, 5].map((i) => html`<label class="check"><input type="radio" name="score" data-type="number" value="${i}" ${i === 4 ? 'checked' : ''}> ${'★'.repeat(i)}</label>`)}</div></div>
        <div class="field"><label>الشهر</label><input class="input" type="month" name="period" value="${month}"></div>` : ''}
      ${kind === 'bonus' ? html`<div class="field"><label>المبلغ (ج.س) — اختياري</label><input class="input" name="amount" type="number" min="0" data-type="number"></div>` : ''}
      <div class="field"><label>${kind === 'review' ? 'ملاحظات (اختياري)' : 'السبب / الملاحظة'}</label><textarea class="input" name="note" rows="3" ${kind === 'review' ? '' : 'required'}></textarea></div>
      <p class="tiny muted">${kind === 'note' ? '🔒 الملاحظة الخاصة بتشوفها انت والمدير التنفيذي بس.' : 'بيوصل للموظف إشعار، وبيظهر في «شغلي ومهامي».'}</p></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#rf'); if (!f.reportValidity()) return;
      const b = formData(f);
      await api.post(`/api/offices/staff/${s.id}/reviews`, { kind, score: b.score || undefined, period: b.period || undefined, amount: b.amount || undefined, note: b.note || '' });
      m.close(); toast('اتحفظ', 'success'); router.go(`#/offices/staff/${s.id}?tab=reviews`);
    }));
  }
  function coverForm(s) {
    const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
    const others = meta.staff.filter((x) => x.id !== s.id);
    const same = others.filter((x) => x.admin_section === s.section);
    const m = modal({ title: `🌴 إجازة ${s.name} والبديل`, body: html`<form id="cf"><div class="grid grid-2"><div class="field"><label>من</label><input class="input" type="date" name="fromDay" value="${today}" min="${today}" required></div>
      <div class="field"><label>لحد</label><input class="input" type="date" name="toDay" value="${today}" min="${today}" required></div></div>
      <div class="field"><label>البديل</label><select class="input" name="coverId" required><option value="">— اختار —</option>
        ${same.length ? html`<optgroup label="نفس القسم">${same.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</optgroup>` : ''}
        <optgroup label="موظفين تانين">${others.filter((x) => !same.includes(x)).map((x) => html`<option value="${x.id}">${x.name}${x.admin_section ? ` — ${deptTitle(x.admin_section)}` : ''}</option>`)}</optgroup></select></div>
      <div class="field"><label>السبب (اختياري)</label><input class="input" name="reason" maxlength="200"></div>
      <p class="tiny muted">في أيام الإجازة البديل بيشوف قسم الموظف وصلاحياته ومدنه، ومحادثات الدعم المحوّلة للموظف بتمشي للبديل. بعد الإجازة كل حاجة بترجع براها.</p></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#cf'); if (!f.reportValidity()) return;
      const b = formData(f);
      await api.post(`/api/offices/staff/${s.id}/covers`, { coverId: Number(b.coverId), fromDay: b.fromDay, toDay: b.toDay, reason: b.reason || '' });
      m.close(); toast('اتسجّلت الإجازة والبديل', 'success'); router.run();
    }));
  }

  // ---------------- ranking ----------------
  async function rank({ query }) {
    const c = shell('offices-rank', '🏆 ترتيب المكاتب');
    if (!isBoss()) return denied(c);
    const days = [7, 30, 90].includes(Number(query.days)) ? Number(query.days) : 30;
    const { rows } = await api.get(`/api/offices/rank?days=${days}`);
    const pct = (x) => (x === null || x === undefined ? html`<span class="muted">—</span>` : html`<span class="num">${x}%</span>`);
    mount(c, html`<div class="row between wrap" style="gap:.5rem;margin-bottom:.8rem"><p class="small muted" style="margin:0">الدرجة من 100: نسبة إكمال الطلبات 35%، الحضور 25%، التكليفات في وقتها 20%، تقييم الموظفين 20%. البند اللي ما عنده بيانات ما بيدخل في الحساب، والمكتب اللي ما فيه موظفين ما بيترتّب. المكتب الرئيسي بيتقيّم على موظفيه بس، لأنه ما مسؤول عن طلبات المدن.</p>
      <div class="chips">${[7, 30, 90].map((d) => html`<a class="chip ${d === days ? 'active' : ''}" href="#/offices-rank?days=${d}">${d} يوم</a>`)}</div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>المكتب</th><th>الدرجة</th><th class="n">الطلبات</th><th class="n">اتوصّل</th><th class="n">الإكمال</th><th class="n">الحضور</th><th class="n">التكليفات في وقتها</th><th class="n">التقييم</th><th class="n">رسوم التوصيل</th></tr></thead><tbody>
      ${rows.map((r, i) => html`<tr><td>${['🥇', '🥈', '🥉'][i] || i + 1}</td><td><a href="#/offices/${r.id}"><b>${r.name}</b></a><div class="tiny muted">${r.staff} موظف</div></td>
        <td style="min-width:120px">${r.score === null ? html`<span class="muted small">${r.staff ? 'ما في بيانات كفاية' : 'ما في موظفين'}</span>` : html`<div class="of-score"><span style="width:${r.score}%"></span></div><b class="num">${r.score}</b>`}</td>
        <td class="n num">${nf.format(r.orders)}</td><td class="n num">${nf.format(r.delivered)}</td><td class="n">${pct(r.completion)}</td><td class="n">${pct(r.attendance)}</td><td class="n">${pct(r.tasksOnTime)}</td><td class="n">${r.review ? html`<span class="num">${r.review}/5</span>` : html`<span class="muted">—</span>`}</td><td class="n">${moneyText(r.fees)}</td></tr>`)}</tbody></table></div>`);
  }

  // ---------------- the employee's own page ----------------
  async function myWork() {
    const c = shell('my-work', '📌 شغلي ومهامي');
    if (st.me.role !== 'staff') return denied(c);
    const [d, pay] = await Promise.all([api.get('/api/me/work'), api.get('/api/me/payslips').catch(() => null)]);
    const open = d.tasks.filter((t) => t.status === 'open'), done = d.tasks.filter((t) => t.status === 'done');
    mount(c, html`${st.me.readOnly ? '' : html`<div class="alert info" style="margin-bottom:1rem">ℹ️ للشفافية: حضورك (أول دخول وآخر نشاط ومدة الشغل) وكل إجراء بتعمله في لوحة الإدارة بيتسجّل، والمدير العام والمدير التنفيذي بيقدروا يشوفوه.</div>`}
      <div class="kpi-grid">${kpi('🕘', 'اليوم', d.today ? (ST_AR[d.today.status]?.[0] || '—') : '—', d.today?.firstAt ? `دخلت ${localTime(d.today.firstAt)} · ${hrs(d.today.activeMin)}` : '')}${kpi('📌', 'تكليفات مفتوحة', open.length, '', open.length ? 'accent' : '')}${kpi('✅', 'اتنجز', done.length)}${kpi('⭐', 'آخر تقييم', d.reviews.find((r) => r.kind === 'review')?.score ? `${d.reviews.find((r) => r.kind === 'review').score}/5` : '—')}</div>
      ${d.leave.length || d.covering.length ? html`<section class="card" style="margin-top:1rem">${d.leave.map((l) => html`<p class="small" style="margin:.2rem 0">🌴 إجازتك من ${l.from_day} لحد ${l.to_day} — البديل: <b>${l.cover}</b></p>`)}${d.covering.map((l) => html`<p class="small" style="margin:.2rem 0">🔁 انت البديل لـ <b>${l.for_name}</b> من ${l.from_day} لحد ${l.to_day} — شغل قسمه بيظهر ليك في القائمة</p>`)}</section>` : ''}
      <h3 class="of-h">📌 التكليفات</h3>
      ${d.tasks.length ? d.tasks.map((x) => html`<section class="card of-task ${x.status}"><div class="row between wrap"><b>${x.title}</b><span class="row" style="gap:.3rem"><span class="badge ${PRI_AR[x.priority][1]}">${PRI_AR[x.priority][0]}</span>${x.status === 'done' ? html`<span class="badge green">✅ اتنجز</span>` : x.due_at && Date.parse(`${x.due_at.replace(' ', 'T')}Z`) < Date.now() ? html`<span class="badge red">فات موعده</span>` : html`<span class="badge orange">مفتوح</span>`}</span></div>
        ${x.details ? html`<p class="small" style="margin:.3rem 0">${x.details}</p>` : ''}<div class="tiny muted">من ${x.by_name || '—'} · ${fmtDateTime(x.created_at)}${x.due_at ? ` · التسليم ${fmtDateTime(x.due_at)}` : ''}</div>
        ${x.done_note ? html`<p class="small" style="margin:.3rem 0 0">📝 ${x.done_note}</p>` : ''}
        ${x.status === 'open' && !st.me.readOnly ? html`<button class="btn btn-sm btn-primary" data-act="done" data-id="${x.id}" style="margin-top:.4rem">✅ أنجزته</button>` : ''}</section>`) : html`<div class="empty">ما عندك تكليفات</div>`}
      ${pay ? html`<h3 class="of-h">🧾 راتبي</h3>
        <section class="card"><p class="small" style="margin:0 0 .4rem">شهر ${pay.current.month} لحد اليوم: أجر اليوم <b>${moneyText(pay.current.rate)}</b> (الأساسي ${moneyText(pay.current.base)} ÷ ${pay.config.divisor}) · غياب بدون إذن <b class="${pay.current.absent ? 'red' : ''}">${pay.current.absent}</b> · تأخير ${pay.current.late}${pay.current.unreasonable ? ` (${pay.current.unreasonable} فوق ساعتين)` : ''} · رصيد الإجازة <b>${pay.current.leaveAvail}</b> يوم · الصافي لحد هسة <b>${moneyText(pay.current.netSoFar)}</b></p>
          <p class="tiny muted" style="margin:0">الغياب بدون إذن بيتخصم بأجر يوم. التأخير ما بيتخصم، لكن التأخير الخامس والتامن في الشهر، وأي تأخير فوق ${Math.round(pay.config.unreasonableMin / 60)} ساعة بدون إذن، بيجيب إنذار مكتوب.</p></section>
        ${pay.slips.map((x) => html`<section class="card"><div class="row between"><b>كشف راتب ${x.month || ''}</b><b>${moneyText(x.net)}</b></div><div class="tiny muted">الأساسي ${moneyText(x.base)} · حضر ${x.present} من ${x.workDays} · غياب ${x.absent} · إجازة ${x.leaveDays} · خصم ${moneyText(x.deduction)}</div></section>`)}` : ''}
      <h3 class="of-h">⭐ التقييمات والملاحظات</h3>
      ${d.reviews.length ? d.reviews.map((r) => html`<section class="card"><div class="row between"><span class="badge ${KIND_AR[r.kind][1]}">${KIND_AR[r.kind][0]}${r.score ? ` ${'★'.repeat(r.score)}${'☆'.repeat(5 - r.score)}` : ''}${r.amount ? ` ${moneyText(r.amount)}` : ''}</span><span class="tiny muted">${r.period || ''} · ${r.auto_key ? 'تلقائي من الحضور' : r.by_name || ''}</span></div>${r.note ? html`<p class="small" style="margin:.4rem 0 0">${r.note}</p>` : ''}</section>`) : html`<div class="empty">ما في تقييمات لسه</div>`}`);
    bind(c, {
      done: (el) => {
        const m = modal({ title: '✅ إنجاز التكليف', body: html`<div class="field"><label>شنو عملت؟ (اختياري)</label><textarea class="input" id="dn" rows="3"></textarea></div>`, foot: html`<button class="btn btn-primary" id="ok">تم</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
        m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => { await api.post(`/api/me/tasks/${el.dataset.id}/done`, { note: m.el.querySelector('#dn').value.trim() }); m.close(); toast('اتسجّل الإنجاز ووصل للإدارة', 'success'); router.run(); }));
      },
    });
  }

  // ---------------- «الرواتب» ----------------
  const DAY_AR = { present: ['حاضر', 'green'], absent: ['غايب — بيتخصم', 'red'], leave: ['إجازة', 'blue'], sick: ['مرضي بشهادة', 'blue'], excused: ['غياب بعذر — ما بيتخصم', ''], off: ['عطلة', ''], holiday: ['عطلة رسمية', ''], future: ['لسه', ''], pending: ['اليوم', ''], before: ['قبل التعيين', ''] };
  const MARKS = [['', 'تلقائي (من الحضور)'], ['present', '✅ حاضر (كان شغّال برّه اللوحة)'], ['excused', '🟨 غياب بعذر — ما بيتخصم'], ['sick', '🩺 مرضي بشهادة طبية'], ['leave', '🌴 إجازة (من الرصيد)'], ['absent', '❌ غياب بدون إذن'], ['late_ok', '⏰ إذن تأخير']];
  const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  async function payroll({ query }) {
    const c = shell('offices-payroll', '🧾 الرواتب');
    if (!isBoss()) return denied(c);
    const d = await api.get(`/api/offices/payroll${query.month ? `?month=${query.month}` : ''}`);
    const cfg = d.config;
    const canApprove = isGM() && !d.approved && !d.open;
    const sum = (k) => d.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    mount(c, html`<div class="row between wrap" style="gap:.5rem;margin-bottom:.8rem">
        <div class="row" style="gap:.4rem"><a class="btn btn-sm btn-outline" href="#/offices-payroll?month=${shiftMonth(d.month, -1)}">→ الشهر السابق</a><b class="num" style="font-size:1.1rem">${d.month}</b>${d.month < d.today.slice(0, 7) ? html`<a class="btn btn-sm btn-outline" href="#/offices-payroll?month=${shiftMonth(d.month, 1)}">الشهر الجاي ←</a>` : ''}
          ${d.approved ? html`<span class="badge green">✅ معتمد — ${d.approvedBy || ''} ${fmtDateTime(d.approvedAt)}</span>` : d.open ? html`<span class="badge orange">الشهر شغّال — الأرقام لحد اليوم</span>` : html`<span class="badge">منتظر الاعتماد</span>`}</div>
        <div class="row" style="gap:.4rem">${isGM() ? html`<button class="btn btn-sm btn-outline" data-act="cfg">⚙️ قواعد الرواتب</button>` : ''}${canApprove ? html`<button class="btn btn-sm btn-primary" data-act="approve">✅ اعتماد رواتب ${d.month}</button>` : ''}</div></div>
      <div class="alert info" style="margin-bottom:1rem">📐 الراتب الأساسي ${moneyText(cfg.baseSalary)} ÷ ${cfg.divisor} يوم = <b>${moneyText(Math.round(cfg.baseSalary / cfg.divisor * 100) / 100)}</b> لليوم (الجمعة عطلة).
        <b>الراتب = الأساسي − (أيام الغياب بدون إذن × أجر اليوم)</b> — الشهر الكامل بيدفع الأساسي كامل مهما كانت أيامه 24 أو 26 أو 27. الموظف الجديد بياخد أيام شغله × أجر اليوم.
        التأخير ما بيتخصم: سماح ${cfg.graceMin} دقيقة، التأخير التالت تنبيه، الخامس والتامن إنذار مكتوب، وفوق ${Math.round(cfg.unreasonableMin / 60)} ساعة بدون إذن إنذار مكتوب فوري، و3 إنذارات في 90 يوم إنذار نهائي. الإجازة المدفوعة ${cfg.leavePerMonth} يوم في الشهر، والمرضي بشهادة ما بيتخصم.</div>
      <div class="kpi-grid">${kpi('👥', 'الموظفين', d.rows.length)}${kpi('💵', d.approved ? 'إجمالي الرواتب المعتمدة' : 'إجمالي الرواتب لحد هسة', money(d.total), '', 'accent')}${kpi('❌', 'أيام الغياب بدون إذن', sum('absent'), sum('deduction') ? `خصم ${moneyText(sum('deduction'))}` : '', sum('absent') ? 'alert' : '')}${kpi('⏰', 'مرات التأخير', sum('late'), `غير منطقي ${sum('unreasonable')} · إنذارات ${sum('warnings')}`, sum('unreasonable') ? 'alert' : '')}</div>
      <div class="table-wrap" style="margin-top:1rem"><table class="table"><thead><tr><th>الموظف</th><th class="n">الأساسي</th><th class="n">أيام الشغل</th><th class="n">حضر</th><th class="n">غاب بدون إذن</th><th class="n">إجازة (مدفوعة/مخصومة)</th><th class="n">مرضي / بعذر</th><th class="n">تأخير</th><th class="n">إنذارات</th><th class="n">الخصم</th><th class="n">الصافي</th></tr></thead><tbody>
      ${d.rows.length ? d.rows.map((r) => html`<tr class="clickable" data-act="detail" data-id="${r.userId}"><td><b>${r.name}</b><div class="tiny muted">${r.office || 'بدون مكتب'}${r.partial ? ' · بدأ هذا الشهر' : ''}</div></td>
        <td class="n">${moneyText(r.base)}</td><td class="n num">${r.workDays}${r.pending ? html`<span class="tiny muted"> (${r.pending} لسه)</span>` : ''}</td><td class="n num">${r.present}</td>
        <td class="n num">${r.absent ? html`<span class="red bold">${r.absent}</span>` : 0}</td><td class="n num">${r.leaveDays ? `${r.paidLeave} / ${r.unpaidLeave}` : '—'}</td><td class="n num">${r.sick || r.excused ? `${r.sick} / ${r.excused}` : '—'}</td>
        <td class="n num">${r.late}${r.unreasonable ? html` <span class="badge red tiny">${r.unreasonable} فوق ساعتين</span>` : ''}</td><td class="n num">${r.warnings ? html`<span class="red bold">${r.warnings}</span>` : 0}</td>
        <td class="n">${r.deduction ? html`<span class="red">${moneyText(r.deduction)}</span>` : '—'}</td><td class="n"><b>${moneyText(r.net)}</b></td></tr>`) : html`<tr><td colspan="11"><div class="empty">ما في موظفين في الشهر ده</div></td></tr>`}
      </tbody>${d.rows.length ? html`<tfoot><tr><td><b>المجموع</b></td><td class="n">${moneyText(sum('base'))}</td><td></td><td></td><td class="n num">${sum('absent')}</td><td></td><td></td><td class="n num">${sum('late')}</td><td class="n num">${sum('warnings')}</td><td class="n">${moneyText(sum('deduction'))}</td><td class="n"><b>${moneyText(d.total)}</b></td></tr></tfoot>` : ''}</table></div>
      <p class="tiny muted">اضغط على أي موظف عشان تشوف أيامه يوم بيوم وتصلّح أي يوم قبل الاعتماد (مثلاً «كان شغّال برّه اللوحة»، أو «مرضي بشهادة»).</p>`);
    bind(c, {
      detail: (el) => payDetail(Number(el.dataset.id), d),
      cfg: () => payConfig(cfg),
      approve: async (el) => {
        const ok = await confirmDialog({ title: `اعتماد رواتب ${d.month}`, message: `إجمالي ${moneyText(d.total)} لـ ${d.rows.length} موظف. بعد الاعتماد الأرقام بتتقفل، وكل موظف بيوصله كشف راتبه. متأكد؟`, confirmText: 'اعتماد' });
        if (ok) busy(el, async () => { await api.post('/api/offices/payroll/approve', { month: d.month }); toast('اتعتمدت الرواتب ووصلت الكشوف للموظفين', 'success'); router.run(); });
      },
    });
  }
  async function payDetail(uid, d) {
    let x;
    try { x = await api.get(`/api/offices/payroll/staff/${uid}?month=${d.month}`); } catch (e) { errorToast(e); return; }
    const s = x.salary;
    const self = !isGM() && uid === st.me.id;
    const editable = !x.approved && !self;
    const m = modal({ title: `🧾 ${s.name} — ${d.month}`, wide: true, body: html`
      <div class="kpi-grid">${kpi('💵', 'الصافي', money(s.net), s.deduction ? `خصم ${moneyText(s.deduction)}` : 'ما في خصم', 'accent')}${kpi('📅', 'أجر اليوم', money(s.rate), `الأساسي ${moneyText(s.base)}`)}${kpi('❌', 'غياب بدون إذن', s.absent, '', s.absent ? 'alert' : '')}${kpi('🌴', 'رصيد الإجازة المتاح', s.leaveAvail, `استخدم ${s.leaveDays} الشهر ده`)}</div>
      ${isGM() && !x.approved ? html`<div class="row" style="gap:.4rem;margin:.8rem 0"><label class="small">راتب أساسي خاص للموظف ده:</label><input class="input" id="bs" type="number" min="0" style="width:160px" placeholder="${d.config.baseSalary}" value="${s.base !== d.config.baseSalary ? s.base : ''}"><button class="btn btn-sm btn-outline" id="bsok">حفظ</button><span class="tiny muted">فاضي = الراتب العام</span></div>` : ''}
      <div class="table-wrap" style="margin-top:.6rem"><table class="table"><thead><tr><th>اليوم</th><th>الحالة</th><th>أول دخول</th><th>التأخير</th><th>مدة الشغل</th>${editable ? html`<th>تصليح</th>` : ''}</tr></thead><tbody>
      ${x.days.filter((dd) => dd.status !== 'before').map((dd) => html`<tr><td class="num small">${dd.day} <span class="tiny muted">${DAYS_AR[new Date(`${dd.day}T12:00:00Z`).getUTCDay()]}</span></td>
        <td><span class="badge ${DAY_AR[dd.status]?.[1] || ''}">${DAY_AR[dd.status]?.[0] || dd.status}</span>${dd.mark ? html` <span class="tiny muted">✍️ ${dd.mark.kind === 'late_ok' ? 'إذن تأخير' : 'معدّل يدوياً'}${dd.mark.note ? ` — ${dd.mark.note}` : ''}</span>` : ''}</td>
        <td class="small">${localTime(dd.firstAt)}</td><td class="small">${dd.lateMin ? html`<span class="${dd.lateMin > d.config.unreasonableMin ? 'red bold' : 'orange'}">${dd.lateMin} د</span>` : '—'}</td><td class="small">${dd.activeMin ? hrs(dd.activeMin) : '—'}</td>
        ${editable ? html`<td>${['off', 'holiday', 'before'].includes(dd.status) ? '' : html`<select class="input" style="min-height:34px;font-size:.8rem" data-day="${dd.day}">${MARKS.map(([k, l]) => html`<option value="${k}" ${(dd.mark?.kind || '') === k ? 'selected' : ''}>${l}</option>`)}</select>`}</td>` : ''}</tr>`)}</tbody></table></div>`,
    foot: html`<button class="btn btn-ghost" data-close>إغلاق</button>` });
    m.el.querySelectorAll('select[data-day]').forEach((sel) => { sel.dataset.prev = sel.value; }, null);
    m.el.querySelectorAll('select[data-day]').forEach((sel) => sel.addEventListener('change', async () => {
      let note = '';
      if (sel.value) {
        note = await askNote(sel.value === 'sick' ? 'بيانات الشهادة الطبية (الجهة والتاريخ)' : 'ملاحظة (اختياري)', sel.value === 'sick');
        if (note === null) { sel.value = sel.dataset.prev || ''; return; }
      }
      try { await api.put(`/api/offices/payroll/mark/${uid}`, { day: sel.dataset.day, kind: sel.value, note }); toast('اتصلّح اليوم', 'success'); m.close(); payDetail(uid, d); router.run(); } catch (e) { errorToast(e); }
    }));
    m.el.querySelector('#bsok')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const v = Number(m.el.querySelector('#bs').value) || undefined;
      await api.put(`/api/offices/payroll/salary/${uid}`, { baseSalary: v }); toast('اتحفظ الراتب', 'success'); m.close(); router.run();
    }));
  }
  const askNote = (label, required) => new Promise((resolve) => {
    let done = false;
    const m = modal({ title: label, body: html`<input class="input" id="nt" maxlength="200" ${required ? 'required' : ''}>`, foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`, onClose: () => { if (!done) resolve(null); } });
    m.el.querySelector('#ok').addEventListener('click', () => { const v = m.el.querySelector('#nt').value.trim(); if (required && !v) { m.el.querySelector('#nt').reportValidity(); return; } done = true; m.close(); resolve(v); });
  });
  function payConfig(cfg) {
    const m = modal({ title: '⚙️ قواعد الرواتب', body: html`<form id="pc"><div class="grid grid-2">
      <div class="field"><label>الراتب الأساسي العام (ج.س)</label><input class="input" name="baseSalary" type="number" min="1000" data-type="number" value="${cfg.baseSalary}" required></div>
      <div class="field"><label>الراتب بيتقسم على (يوم)</label><input class="input" name="divisor" type="number" min="20" max="31" data-type="number" value="${cfg.divisor}" required></div>
      <div class="field"><label>سماح التأخير (دقيقة)</label><input class="input" name="graceMin" type="number" min="0" max="60" data-type="number" value="${cfg.graceMin}" required></div>
      <div class="field"><label>التأخير الغير منطقي بعد (دقيقة)</label><input class="input" name="unreasonableMin" type="number" min="30" max="480" data-type="number" value="${cfg.unreasonableMin}" required></div>
      <div class="field"><label>الإجازة المدفوعة في الشهر (يوم)</label><input class="input" name="leavePerMonth" type="number" min="0" max="5" step="0.5" data-type="number" value="${cfg.leavePerMonth}" required></div></div>
      <div class="field"><label>العطلات الرسمية (تاريخ في كل سطر، مثلاً 2027-01-01)</label><textarea class="input" name="holidays" rows="4" dir="ltr">${(cfg.holidays || []).join('\n')}</textarea></div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#pc'); if (!f.reportValidity()) return;
      const b = formData(f);
      const holidays = String(b.holidays || '').split(/\s+/).map((x) => x.trim()).filter(Boolean);
      if (holidays.some((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h))) throw new Error('اكتب العطلات بالشكل 2027-01-01');
      await api.put('/api/offices/payroll/config', { baseSalary: b.baseSalary, divisor: b.divisor, graceMin: b.graceMin, unreasonableMin: b.unreasonableMin, leavePerMonth: b.leavePerMonth, holidays });
      m.close(); toast('اتحفظت القواعد', 'success'); router.run();
    }));
  }

  return { list, office, staff, rank, myWork, payroll };
}
