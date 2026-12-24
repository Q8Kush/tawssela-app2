// Super Admin Command Center — full platform control with granular RBAC enforced in UI (and server-side).
import { html, raw, mount, $, $$, money, moneyText, fmtDateTime, fmtDay, timeAgo, toast, errorToast, modal, drawer, confirmDialog, formData, busy, fileToDataUrl,
  createRouter, bindActions, debounce, media, logo, statusBadge, approvalBadge, brand, beep, VERTICAL_AR, PAYMENT_AR, VEHICLE_AR, DOC_AR, STATUS, fmtTime, orderStageAr, statementBadge, CANCEL_STAGE_AR, registerSW } from '/shared/ui.js';
import { createApi } from '/shared/api.js';
import { seal } from '/shared/verified.js';
import { prefButtons } from '/shared/prefs.js';
import { changePasswordDialog, pushRow, wirePushToggle, syncPush } from '/shared/account.js';
import { createAiOffice } from './ai-office.js';
import { pageFin } from './fin.js';
import { pagePayouts } from './payouts.js';
import { pageStoreAccounts } from './storeaccounts.js';
import { xtable } from './xtable.js';
import { createOffices } from './offices-page.js';

// «شوف بعينه»: a tab opened by the owner / executive director with a read-only session on a staff member's account.
const viewTok = (() => {
  try {
    const p = new URLSearchParams(location.search).get('vt');
    if (p) { sessionStorage.setItem('tw_admin_viewas', p); history.replaceState(null, '', location.pathname + location.hash); }
    return sessionStorage.getItem('tw_admin_viewas');
  } catch { return null; }
})();
const api = createApi('admin', viewTok ? { temp: { token: viewTok } } : {});
const root = $('#root');
const st = { me: null, meta: null, badges: {}, collapsed: localStorage.getItem('tw_a_col') === '1' };
let routeCtl = new AbortController();
const can = (p) => st.me?.permissions.includes(p);
const isGM = () => st.me?.role === 'super_admin';
/** This computer's id for the one-computer rule (random, kept in this browser only; the server keeps a one-way hash of it). */
function deviceId() {
  try {
    let d = localStorage.getItem('tw_admin_device');
    if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 40); localStorage.setItem('tw_admin_device', d); }
    return d;
  } catch { return ''; }
}
const isBoss = () => isGM() || (!!st.me?.execDirector && !st.me?.readOnly); // «مكاتبنا»: the owner + the executive director
const cityName = (id) => st.meta.cities.find((c) => c.id === id)?.name_ar || '—';
const visibleCities = () => st.meta.cities.filter((c) => isGM() || !st.me.cityIds.length || st.me.cityIds.includes(c.id));
const PERM_AR = {
  'cities.view': 'عرض المدن', 'cities.manage': 'إدارة المدن والتسعير', 'merchants.view': 'عرض التجار', 'merchants.approve': 'اعتماد/رفض التجار والتراخيص',
  'couriers.view': 'عرض المناديب', 'couriers.approve': 'اعتماد/رفض المناديب', 'finance.view': 'عرض المحافظ المالية', 'finance.settle': 'تنفيذ التسويات المالية',
  'orders.view': 'عرض الطلبات والعملاء', 'orders.intervene': 'إلغاء/إعادة تعيين الطلبات', 'content.view': 'عرض المحتوى والعروض', 'content.manage': 'إدارة الواجهة والعروض والمنتجات والإعدادات',
};
const METHOD_AR = { cash_office: 'تسليم نقدي بالمكتب', bank_transfer: 'تحويل بنكي / بنكك', wallet_offset: 'مقاصة من المحفظة' };

// ---------------- Shell ----------------
// Seven sections; each one is a page with tabs. Everyone sees only the sections and tabs their permissions allow.
const HUBS = [
  ['home', '🏠', 'الرئيسية', [['overview', 'لوحة المؤشرات', null], ['reports', 'التقرير الشهري', ['orders.view', 'finance.view']], ['stats', 'الإحصاء والزيارات', 'staff.manage'], ['ai', 'المكتب الإلكتروني', 'staff.manage', 'aiApprovals']]],
  ['offices', '🏢', 'مكاتبنا', [['offices', 'المكاتب', () => isBoss(), 'staffDevices'], ['offices-rank', 'ترتيب المكاتب', () => isBoss()], ['offices-payroll', 'الرواتب', () => isBoss()]]],
  ['ops', '🧾', 'العمليات', [['orders', 'الطلبات', 'orders.view', 'liveOrders'], ['errands', 'مشاوير وصّل لي', 'finance.view', 'errands'], ['review', 'مراجعة الإلغاء والتعثّر', 'orders.view', 'review'], ['cities', 'المدن والتسعير', 'cities.view'], ['assistant', '🤖 زميلك الإلكتروني', () => !!st.me?.section]]],
  ['partners', '🤝', 'الشركاء والعملاء', [['merchants', 'التجار والمنشآت', 'merchants.view', 'merchants'], ['couriers', 'المناديب', 'couriers.view', 'couriersNav'], ['phones', 'العملاء وأرقام الهواتف', ['orders.view', 'couriers.view', 'merchants.view']], ['assistant', '🤖 زميلك الإلكتروني', () => !!st.me?.section]]],
  ['money', '💰', 'المالية', [['fin', 'المركز المالي', 'finance.view'], ['reg-fees', 'رسوم التسجيل والأكواد', ['finance.view', 'merchants.view'], 'regFees'], ['wallet-topups', 'محافظ العملاء', 'finance.view', 'walletTopups'], ['payouts', 'الصرف اليومي', 'finance.view', 'payoutsNav'], ['statements', 'كشوف التسوية', 'finance.view', 'statements'], ['store-accounts', 'حسابات المنشآت', 'finance.view'], ['adjustments', 'التعديلات المالية', 'finance.view', 'adjustments'], ['fraud', 'الدرع المالي', 'finance.view', 'fraud'], ['assistant', '🤖 زميلك الإلكتروني', () => !!st.me?.section]]],
  ['support', '🎧', 'خدمة العملاء', [['chats', 'محادثات الدعم', ['orders.view', 'chats.desk'], 'chats'], ['complaints', 'الشكاوى والنزاعات', 'orders.view', 'complaints'], ['assistant', '🤖 زميلك الإلكتروني', () => !!st.me?.section]]],
  ['content', '📣', 'المحتوى والتسويق', [['banners', 'الواجهة والبانرات', 'content.view'], ['products', 'المنتجات والقوائم', 'content.view'], ['promos', 'أكواد الخصم', 'content.view'], ['ads', 'الإعلانات والتميّز', 'content.view', 'ads'], ['assistant', '🤖 زميلك الإلكتروني', () => !!st.me?.section]]],
  ['admin', '⚙️', 'الإدارة', [['settings', 'إعدادات المنصة', 'content.view'], ['staff', 'الموظفون والصلاحيات', 'staff.manage'], ['audit', 'سجل النشاط', 'staff.manage'], ['backups', 'النسخ الاحتياطي', 'staff.manage'], ['security', 'الأمان والجلسات', 'staff.manage'], ['account', 'حسابي والإشعارات', null]]],
];
// Pages reached from inside a section (no tab of their own) light up their section.
const HUB_EXTRA = { 'finance': 'money', 'finance-summary': 'money', 'settlements': 'money', 'ledger': 'money', 'payables': 'money', 'customers': 'partners' };
const allowed = (perm) => !perm || (typeof perm === 'function' ? perm() : Array.isArray(perm) ? perm.some(can) : can(perm));
// A staff member given one section sees that section only (the general manager sees everything).
const mySections = () => (st.me?.section ? [st.me.section, ...(st.me.extraSections || [])] : null); // + a colleague's section while standing in for them
const myHubs = () => (st.me?.section ? HUBS.filter((h) => mySections().includes(h[0])) : HUBS);
const homeOf = () => { const h = myHubs().find((x) => hubTabs(x).length); return h ? `#/${hubTabs(h)[0][0]}` : '#/account'; };
const hubTabs = (hub) => hub[3].filter(([, , perm]) => allowed(perm));
const hubOf = (key) => (key === 'assistant' ? HUBS.find((h) => h[0] === st.me?.section) : null) || HUBS.find((h) => h[3].some(([k]) => k === key)) || HUBS.find((h) => h[0] === HUB_EXTRA[key]) || null;
const hubBadge = (hub) => hubTabs(hub).reduce((n, [, , , b]) => n + (b ? Number(st.badges[b] || 0) : 0), 0);
function shell(active, title, actions = '') {
  const hub = hubOf(active);
  if (st.me.section && hub && !mySections().includes(hub[0])) queueMicrotask(() => router.go(homeOf())); // outside their section
  const tabs = hub ? hubTabs(hub) : [];
  mount(root, html`<div class="shell ${st.collapsed ? 'collapsed' : ''}" id="shell">
    <aside class="sidebar">${brand(true)}
      <div class="grp">الأقسام</div>
      ${myHubs().map((h) => { const t = hubTabs(h); if (!t.length) return ''; const n = hubBadge(h);
        return html`<a class="nav ${hub?.[0] === h[0] ? 'active' : ''}" href="#/${t[0][0]}" title="${h[2]}" data-hub="${h[0]}"><span class="i">${h[1]}</span><span class="lbl">${h[2]}</span>${n ? html`<span class="cnt num">${n}</span>` : ''}</a>`; })}
      <div class="me-box"><b style="color:#fff">${st.me.name}</b><div>${isGM() ? 'المدير العام — صلاحيات كاملة' : `${st.me.execDirector ? '⭐ المدير التنفيذي' : 'موظف'} · ${st.me.cityIds.length ? st.me.cityIds.map(cityName).join('، ') : 'كل المدن'}`}</div>
        ${st.me.role === 'staff' ? html`<a class="btn btn-sm" style="margin-top:.6rem;width:100%;background:rgba(255,122,0,.25);color:#fff" href="#/my-work">📌 شغلي ومهامي${st.badges.myTasks ? html` <span class="num">(${st.badges.myTasks})</span>` : ''}</a>` : ''}
        ${st.me.coveringFor?.length ? html`<div class="tiny" style="margin-top:.4rem;color:#ffd8b0">🔁 بديل لـ ${st.me.coveringFor.map((x) => x.name).join('، ')} اليوم</div>` : ''}
        ${st.me.section ? html`<a class="btn btn-sm" style="margin-top:.6rem;width:100%;background:rgba(255,255,255,.08);color:#fff" href="#/account">👤 حسابي والإشعارات</a>` : ''}
        <button class="btn btn-sm" style="margin-top:.6rem;width:100%;background:rgba(255,255,255,.08);color:#fff" data-act="pw">🔑 تغيير كلمة المرور</button>
        <button class="btn btn-sm" style="margin-top:.4rem;width:100%;background:rgba(255,255,255,.08);color:#fff" data-act="logout">تسجيل الخروج</button></div>
    </aside>
    <div class="main">${st.me.readOnly ? html`<div class="viewas-bar">👁 انت بتشوف شاشة <b>${st.me.name}</b> زي ما هو شايفها — للقراءة بس، وما بتقدر تغيّر حاجة · الجلسة بتنتهي خلال 30 دقيقة <button class="btn btn-sm" data-act="endview">قفل</button></div>` : ''}<div class="topbar"><button class="icon-btn mobile-only" data-act="menu" aria-label="القائمة">☰</button><button class="icon-btn" data-act="collapse" aria-label="طي القائمة" style="display:${innerWidth > 1000 ? 'inline-grid' : 'none'}">⇆</button>
      <div class="grow tb-title">${hub ? html`<span class="crumb">${hub[1]} ${hub[2]}</span>` : ''}<h1>${title}</h1></div>${actions}${raw(prefButtons())}</div>
      ${tabs.length > 1 ? html`<nav class="hubtabs" aria-label="${hub[2]}">${tabs.map(([k, t, , b]) => html`<a href="#/${k}" class="${active === k ? 'active' : ''}">${t}${b && st.badges[b] ? html`<span class="n num" data-badge="${b}">${st.badges[b]}</span>` : ''}</a>`)}</nav>` : ''}
      <div class="content" id="content"><div class="center"><div class="spinner"></div></div></div></div></div>`);
  root.querySelector('.hubtabs a.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  bindActions(root, {
    logout: async () => { await api.post('/api/auth/logout').catch(() => {}); api.setSession(null); st.me = null; if (viewTok) { window.close(); return; } location.hash = '#/login'; },
    endview: async () => { await api.post('/api/auth/logout').catch(() => {}); api.setSession(null); st.me = null; window.close(); document.body.innerHTML = '<p style="padding:3rem;text-align:center;font-family:sans-serif">اتقفلت شاشة المشاهدة — تقدر تقفل التبويب ده.</p>'; },
    pw: () => (st.me.role === 'super_admin' ? router.go('#/security') : changePasswordDialog(api)),
    menu: () => $('#shell').classList.toggle('open'),
    collapse: () => { st.collapsed = !st.collapsed; localStorage.setItem('tw_a_col', st.collapsed ? '1' : '0'); $('#shell').classList.toggle('collapsed', st.collapsed); },
  }, { signal: routeCtl.signal });
  $('#shell').addEventListener('click', (e) => { if (e.target.id === 'shell') e.target.classList.remove('open'); });
  return $('#content');
}
const bind = (el, acts) => bindActions(el, acts, { signal: routeCtl.signal });
const denied = (c) => mount(c, html`<div class="empty"><div class="big">🔒</div><h3>لا تملك صلاحية الوصول لهذه الصفحة</h3></div>`);
async function refreshBadges() {
  try {
    st.badges = await api.get('/api/admin/badges');
    for (const [k, v] of Object.entries(st.badges)) {
      const el = document.querySelector(`[data-badge="${k}"]`);
      if (el) { el.textContent = v; el.classList.toggle('hidden', !v); }
    }
    for (const h of myHubs()) {
      const a = document.querySelector(`.sidebar [data-hub="${h[0]}"]`);
      if (!a) continue;
      const n = hubBadge(h);
      let cnt = a.querySelector('.cnt');
      if (n && !cnt) { cnt = document.createElement('span'); cnt.className = 'cnt num'; a.append(cnt); }
      if (cnt) { cnt.textContent = n; cnt.classList.toggle('hidden', !n); }
    }
  } catch { /* ignore */ }
}
const cityFilter = (sel, name = 'cityId') => html`<select class="input" name="${name}"><option value="">كل المدن</option>${visibleCities().map((c) => html`<option value="${c.id}" ${String(sel) === String(c.id) ? 'selected' : ''}>${c.name_ar}</option>`)}</select>`;
const qs = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''))).toString();
function wireFilters(c, base, query) {
  const f = c.querySelector('.filters');
  if (!f) return;
  const go = () => { const d = Object.fromEntries([...f.querySelectorAll('[name]')].map((i) => [i.name, i.value])); location.hash = `${base}?${qs({ ...query, ...d })}`; };
  f.querySelectorAll('select').forEach((s) => s.addEventListener('change', go));
  f.querySelector('input[name=q]')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  f.querySelector('[data-go]')?.addEventListener('click', go);
}
async function viewFile(name, mime, title = 'عرض المستند') {
  try {
    const url = await api.fileUrl(name);
    modal({ title, wide: true, body: mime === 'application/pdf' || /\.pdf$/.test(name) ? html`<iframe class="viewer" src="${url}" title="${title}"></iframe>` : html`<img src="${url}" alt="${title}" style="max-width:100%;margin:auto;border-radius:12px">`,
      foot: html`<a class="btn btn-outline" href="${url}" download="${name}">⬇️ تنزيل</a><button class="btn btn-ghost" data-close>إغلاق</button>` });
  } catch (e) { errorToast(e); }
}

/** Issue a temporary password for a user (shown once to the staff member). */
async function resetPassword(userId, name) {
  const ok = await confirmDialog({ title: 'إعادة تعيين كلمة المرور', message: `سيتم إنشاء كلمة مرور مؤقتة لـ "${name}". تحقق من هوية الشخص أولاً. سيُطلب منه تغييرها عند أول دخول.`, confirmText: 'إنشاء كلمة مرور مؤقتة' });
  if (!ok) return;
  try {
    const r = await api.post(`/api/admin/users/${userId}/reset-password`);
    const m = modal({ title: 'كلمة المرور المؤقتة', body: html`<p class="small muted">أرسلها إلى ${r.name} بطريقة آمنة. لن تظهر مرة أخرى.</p>
      <div class="card flat row between" style="margin-top:.6rem"><b class="num" style="font-size:1.4rem;letter-spacing:.08em" id="tp">${r.tempPassword}</b><button class="btn btn-sm btn-outline" id="cp">نسخ</button></div>`,
    foot: html`<button class="btn btn-primary" data-close>تم</button>` });
    m.el.querySelector('#cp').addEventListener('click', () => navigator.clipboard?.writeText(r.tempPassword).then(() => toast('تم النسخ', 'success')).catch(() => toast('انسخها يدوياً')));
  } catch (e) { errorToast(e); }
}

// ---------------- Overview ----------------
// ---------------- Dashboard ----------------
const nfmt = new Intl.NumberFormat('en-US');
const APPROVAL_TXT = { pending: 'قيد المراجعة', approved: 'معتمد', rejected: 'مرفوض', suspended: 'موقوف' };
// ▲ 12.5% green when better, ▼ red when worse (lowerIsBetter flips the colours, e.g. delivery minutes).
const delta = (v, { lowerIsBetter = false, label = '' } = {}) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const good = lowerIsBetter ? v < 0 : v > 0;
  const cls = v === 0 ? 'flat' : good ? 'up' : 'down';
  return html`<span class="kpi-delta ${cls}" title="${label}">${v > 0 ? '▲' : v < 0 ? '▼' : '•'} <span class="num">${Math.abs(v)}%</span>${label ? html` <span class="dl">${label}</span>` : ''}</span>`;
};
// Green = gain, red = loss, amber = no change (flipped where lower is better, e.g. delivery minutes).
const trendOf = (v, lowerIsBetter = false) => (v === null || v === undefined || !Number.isFinite(v) ? '' : v === 0 ? 't-flat' : (lowerIsBetter ? v < 0 : v > 0) ? 't-up' : 't-down');
const pctChange = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : (a ? 100 : 0));
const kpi = ({ icon, label, value, sub = '', d = '', href = '', tone = '', trend = '' }) => {
  const inner = html`<div class="kpi-top"><span class="kpi-ico">${icon}</span><span class="kpi-label">${label}</span></div><div class="kpi-val">${value}</div><div class="kpi-foot">${d}${sub ? html`<span class="kpi-sub">${sub}</span>` : ''}</div>`;
  return href ? html`<a class="kpi ${tone} ${trend}" href="${href}">${inner}</a>` : html`<div class="kpi ${tone} ${trend}">${inner}</div>`;
};
function actionQueue() {
  const b = st.badges || {};
  const items = [
    [b.chats, ['orders.view', 'chats.desk'], '#/chats', '🙋🏾', 'محادثة دعم تنتظر ردك', 'danger'],
    [b.liveOrders, 'orders.view', '#/orders', '🔴', 'طلب نشط الآن', ''],
    [b.review, 'orders.view', '#/review', '🔍', 'طلب ملغي أو متعثّر للمراجعة', 'warn'],
    [b.complaints, 'orders.view', '#/complaints', '🎧', 'شكوى أو نزاع مفتوح', 'warn'],
    [b.merchants, 'merchants.view', '#/merchants?status=pending', '🏪', 'تاجر بانتظار الاعتماد', 'warn'],
    [b.couriers, 'couriers.view', '#/couriers?status=pending', '🛵', 'مندوب بانتظار الاعتماد', 'warn'],
    [b.courierDevices, 'couriers.view', '#/couriers?status=devices', '📱', 'مندوب يطلب جهازاً جديداً', 'warn'],
    [b.regFees, ['finance.view', 'merchants.view'], '#/reg-fees', '💳', 'إيصال رسوم تسجيل للتأكيد', 'warn'],
    [b.errands, 'finance.view', '#/errands', '📦', 'تحويل مشوار بانتظار التأكيد', 'warn'],
    [b.walletTopups, 'finance.view', '#/wallet-topups', '💳', 'شحن محفظة عميل بانتظار التأكيد', 'warn'],
    [b.payoutsNav, 'finance.view', '#/payouts', '💸', 'تأمين أو استرجاع للمتابعة', 'warn'],
    [b.statements, 'finance.view', '#/statements', '📒', 'دفعة أو اعتراض على كشف', 'warn'],
    [b.codLocked, 'finance.view', '#/finance?filter=locked', '🔒', 'مندوب تجاوز حد النقد', 'danger'],
    [b.adjustments, 'staff.manage', '#/adjustments', '🧮', 'طلب تعديل مالي بانتظارك', 'warn'],
    [b.ads, 'content.view', '#/ads', '📣', 'طلب ترويج للتأكيد', 'warn'],
    [b.aiApprovals, 'staff.manage', '#/ai', '🤖', 'موافقة من المكتب الإلكتروني', 'warn'],
  ].filter(([n, perm]) => n && allowed(perm));
  return html`<section class="card aq"><div class="row between"><h3>⚡ محتاج تصرّف</h3><span class="small muted">${items.length ? html`<b class="num">${items.reduce((a, [n]) => a + n, 0)}</b> بند` : ''}</span></div>
    ${items.length ? html`<div class="aq-list">${items.map(([n, , href, i, t, tone]) => html`<a class="aq-item ${tone}" href="${href}"><span class="aq-i">${i}</span><b class="num">${n}</b><span class="grow">${t}</span><span class="aq-go">←</span></a>`)}</div>`
      : html`<p class="muted small" style="margin:.4rem 0 0">✅ ما في حاجة معلّقة — كل شيء تمام.</p>`}</section>`;
}
async function pageOverview({ query }) {
  if (st.me.section) { router.go(homeOf()); return; } // section staff start in their section
  const ops = can('orders.view') || can('finance.view') || isGM();
  const c = shell('overview', 'لوحة المؤشرات', ops ? html`<select class="input" style="width:auto;min-height:38px" id="ovcity"><option value="">كل المدن</option>${visibleCities().map((x) => html`<option value="${x.id}" ${query.cityId === String(x.id) ? 'selected' : ''}>${x.name_ar}</option>`)}</select>` : '');
  $('#ovcity')?.addEventListener('change', (e) => { location.hash = `#/overview?${qs({ cityId: e.target.value })}`; });
  if (!ops) { // support desk and content staff: their queue only
    mount(c, html`<p class="muted" style="margin:0 0 1rem">أهلاً ${st.me.name.split(' ')[0]} — دي الحاجات اللي تخص شغلك.</p>${actionQueue()}`);
    return;
  }
  const d = await api.get(`/api/admin/overview?${qs({ cityId: query.cityId })}`);
  const M = d.money !== false;
  const metric = query.m === 'revenue' && M ? 'revenue' : query.m === 'gmv' && M ? 'gmv' : 'orders';
  const MET = { orders: ['الطلبات', (v) => nfmt.format(v || 0)], gmv: ['المبيعات المسلّمة', (v) => moneyText(v || 0)], revenue: ['صافي الإيراد', (v) => moneyText(v || 0)] };
  const max = Math.max(1, ...d.week.map((x) => x[metric] || 0), ...d.prevWeek.map((x) => x[metric] || 0));
  const totalVert = d.byVertical.reduce((a, v) => a + v.orders, 0) || 1;
  const vt = Object.fromEntries(d.byVertical.map((v) => [v.vertical, v]));
  const dayName = (iso) => new Intl.DateTimeFormat('ar', { weekday: 'short', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
  const rows7 = [
    ['الطلبات', d.last7.orders, d.prev7.orders, 'int'], ['المسلّمة', d.last7.delivered, d.prev7.delivered, 'int'],
    ['الملغاة / المرفوضة', d.last7.failed, d.prev7.failed, 'int', true],
    ['نسبة الإكمال', d.last7.completionPct, d.prev7.completionPct, 'pct'],
    ['متوسط زمن التوصيل (دقيقة)', d.sla.avgMinutes, d.slaPrev.avgMinutes, 'int', true],
    ['الالتزام بالوقت (≤ 45 د)', d.sla.onTimePct, d.slaPrev.onTimePct, 'pct'],
    ['عملاء جدد', d.customers.new7, d.customers.newPrev7, 'int'],
    ...(M ? [['المبيعات المسلّمة', d.last7.gmv, d.prev7.gmv, 'money'], ['صافي إيراد زول فود', d.last7.revenue, d.prev7.revenue, 'money']] : []),
  ];
  const fmtV = (v, t) => (v === null || v === undefined ? '—' : t === 'money' ? moneyText(v) : t === 'pct' ? `${v}%` : nfmt.format(v));
  mount(c, html`
    ${actionQueue()}
    <div class="kpi-grid" style="margin-top:1rem">
      ${kpi({ icon: '🧾', label: 'طلبات اليوم', value: nfmt.format(d.today.orders), d: delta(d.change.ordersVsYesterday, { label: 'عن أمس' }), trend: trendOf(d.change.ordersVsYesterday), sub: `أمس ${nfmt.format(d.yesterday.orders)} · نفس اليوم الأسبوع الماضي ${nfmt.format(d.lastWeekSameDay.orders)}`, href: '#/orders?scope=all' })}
      ${kpi({ icon: '✅', label: 'المسلّمة اليوم', value: nfmt.format(d.today.delivered || 0), sub: `نسبة الإكمال ${d.today.completionPct ?? '—'}% · فشل ${nfmt.format(d.today.failed || 0)}` })}
      ${M ? kpi({ icon: '💵', label: 'المبيعات المسلّمة اليوم', value: moneyText(d.today.gmv), d: delta(d.change.gmvVsYesterday, { label: 'عن أمس' }), trend: trendOf(d.change.gmvVsYesterday), sub: `أمس ${moneyText(d.yesterday.gmv)}`, tone: 'accent' }) : ''}
      ${M ? kpi({ icon: '📈', label: 'صافي إيراد زول فود اليوم', value: moneyText(d.today.revenue), d: delta(d.change.revenueVsYesterday, { label: 'عن أمس' }), trend: trendOf(d.change.revenueVsYesterday), sub: 'المركز المالي ←', href: '#/fin?preset=today', tone: 'dark' }) : ''}
      ${kpi({ icon: '🔥', label: 'طلبات نشطة الآن', value: nfmt.format(d.activeOrders), sub: d.lateOrders ? html`<span class="red bold">${d.lateOrders} متأخر فوق 45 د</span>` : 'ما في طلب متأخر', href: '#/orders', tone: d.lateOrders ? 'alert' : '' })}
      ${kpi({ icon: '🛵', label: 'مناديب متصلون', value: nfmt.format(d.onlineCouriers), sub: `من ${nfmt.format(d.counts.couriers)} معتمد` })}
      ${kpi({ icon: '⏱️', label: 'متوسط زمن التوصيل (7 أيام)', value: html`${d.sla.avgMinutes ?? '—'} <small>دقيقة</small>`, d: d.sla.avgMinutes && d.slaPrev.avgMinutes ? delta(pctChange(d.sla.avgMinutes, d.slaPrev.avgMinutes), { lowerIsBetter: true, label: 'عن الأسبوع السابق' }) : '', trend: d.sla.avgMinutes && d.slaPrev.avgMinutes ? trendOf(pctChange(d.sla.avgMinutes, d.slaPrev.avgMinutes), true) : '' })}
      ${kpi({ icon: '🎯', label: 'الالتزام بالوقت ≤ 45 د', value: html`${d.sla.onTimePct ?? '—'}<small>%</small>`, trend: d.sla.onTimePct !== null && d.slaPrev.onTimePct !== null ? trendOf(d.sla.onTimePct - d.slaPrev.onTimePct) : '', sub: `${nfmt.format(d.sla.delivered)} توصيلة في 7 أيام` })}
    </div>

    <div class="dash-2" style="margin-top:1rem">
      <section class="card">
        <div class="row between wrap" style="gap:.5rem"><h3>📊 ${MET[metric][0]} — هذا الأسبوع مقابل الأسبوع السابق</h3>
          ${M ? html`<div class="seg">${Object.entries(MET).map(([k, [t]]) => html`<a href="#/overview?${qs({ cityId: query.cityId, m: k })}" class="${metric === k ? 'active' : ''}">${t}</a>`)}</div>` : ''}</div>
        <div class="row small" style="gap:1rem;margin:.4rem 0 .2rem"><span><i class="lg cur"></i> هذا الأسبوع: <b>${MET[metric][1](d.last7[metric])}</b></span><span><i class="lg prev"></i> السابق: ${MET[metric][1](d.prev7[metric])}</span>${delta(metric === 'orders' ? d.change.orders7 : metric === 'gmv' ? d.change.gmv7 : d.change.revenue7)}</div>
        <div class="cbars">${d.week.map((x, i) => html`<div class="cb" title="${x.date}: ${MET[metric][1](x[metric])} · الأسبوع السابق ${MET[metric][1](d.prevWeek[i][metric])}">
          <span class="cb-v num">${metric === 'orders' ? (x.orders || '') : x[metric] ? `${Math.round(x[metric] / 1000)}k` : ''}</span>
          <div class="cb-pair"><i class="prev" style="height:${((d.prevWeek[i][metric] || 0) / max) * 100}%"></i><i class="cur" style="height:${((x[metric] || 0) / max) * 100}%"></i></div>
          <span class="cb-d">${dayName(x.date)}<br><span class="num">${x.date.slice(8)}/${x.date.slice(5, 7)}</span></span></div>`)}</div>
      </section>
      <section class="card">
        <h3 style="margin-bottom:.6rem">🗓️ ملخص الأسبوع</h3>
        <table class="mini"><thead><tr><th>المؤشر</th><th class="n">آخر 7 أيام</th><th class="n">السابق</th><th class="n">التغيير</th></tr></thead><tbody>
          ${rows7.map(([t, a, b, ty, low]) => html`<tr><td>${t}</td><td class="n bold">${fmtV(a, ty)}</td><td class="n muted">${fmtV(b, ty)}</td><td class="n">${a === null || b === null || a === undefined || b === undefined ? '—' : ty === 'pct' ? html`<span class="kpi-delta ${a - b === 0 ? 'flat' : (a > b) !== !!low ? 'up' : 'down'}">${a - b > 0 ? '+' : ''}${Math.round((a - b) * 10) / 10} نقطة</span>` : delta(pctChange(a, b), { lowerIsBetter: !!low })}</td></tr>`)}
          ${M && d.last7.avgBasket ? html`<tr><td>متوسط قيمة الطلب</td><td class="n bold">${moneyText(d.last7.avgBasket)}</td><td class="n muted">—</td><td></td></tr>` : ''}</tbody></table>
      </section>
    </div>

    <div class="dash-3" style="margin-top:1rem">
      <section class="card"><h3 style="margin-bottom:.7rem">🍽️ حسب القطاع (30 يوم)</h3>
        ${['restaurant', 'pharmacy', 'supermarket', 'beauty', 'fashion'].map((k) => { const v = vt[k] || { orders: 0, delivered: 0, gmv: 0 }; const share = Math.round((v.orders / totalVert) * 100);
          return html`<div class="share"><div class="row between small"><b>${VERTICAL_AR[k]}</b><span><span class="num">${nfmt.format(v.orders)}</span> طلب · <b class="num">${share}%</b>${M ? html` · ${money(v.gmv)}` : ''}</span></div><div class="progress"><i style="width:${share}%"></i></div></div>`; })}
        <div class="mini-stats"><div><span>متاجر معتمدة</span><b class="num">${nfmt.format(d.counts.stores)}</b></div><div><span>مناديب معتمدون</span><b class="num">${nfmt.format(d.counts.couriers)}</b></div><div><span>العملاء</span><b class="num">${nfmt.format(d.counts.customers)}</b></div><div><span>مدن مفعّلة</span><b class="num">${d.counts.activeCities}<small> / 29</small></b></div></div>
      </section>
      <section class="card"><h3 style="margin-bottom:.6rem">🏆 أفضل المتاجر (30 يوم)</h3>
        ${d.topStores.length ? html`<table class="mini"><thead><tr><th>#</th><th>المتجر</th><th class="n">طلبات</th>${M ? html`<th class="n">المبيعات</th>` : ''}<th class="n">⭐</th></tr></thead><tbody>${d.topStores.map((s, i) => html`<tr><td class="num muted">${i + 1}</td><td><span class="row" style="gap:.4rem">${logo(s.logo, 'logo xs')}<b>${s.name}</b></span></td><td class="n num">${s.orders}</td>${M ? html`<td class="n">${money(s.gmv)}</td>` : ''}<td class="n num">${s.rating ?? '—'}</td></tr>`)}</tbody></table>` : html`<p class="muted small">لا توجد بيانات بعد</p>`}
      </section>
      <section class="card"><h3 style="margin-bottom:.6rem">🛵 أفضل المناديب (30 يوم)</h3>
        ${d.topCouriers.length ? html`<table class="mini"><thead><tr><th>#</th><th>المندوب</th><th class="n">توصيلات</th><th class="n">متوسط د</th><th class="n">⭐</th></tr></thead><tbody>${d.topCouriers.map((k, i) => html`<tr><td class="num muted">${i + 1}</td><td><b>${k.name}</b></td><td class="n num">${k.trips}</td><td class="n num">${k.avg_min ?? '—'}</td><td class="n num">${k.rating ?? '—'}</td></tr>`)}</tbody></table>` : html`<p class="muted small">لا توجد بيانات بعد</p>`}
      </section>
    </div>
    ${d.byCity.length > 1 ? html`<section class="card" style="margin-top:1rem"><h3 style="margin-bottom:.6rem">🏙️ المدن (30 يوم)</h3><table class="mini"><thead><tr><th>المدينة</th><th class="n">الطلبات</th><th class="n">المسلّمة</th><th class="n">نسبة الإكمال</th>${M ? html`<th class="n">المبيعات</th>` : ''}</tr></thead><tbody>
      ${d.byCity.map((x) => html`<tr><td><b>${x.city}</b></td><td class="n num">${nfmt.format(x.orders)}</td><td class="n num">${nfmt.format(x.delivered)}</td><td class="n num">${x.orders ? Math.round((x.delivered / x.orders) * 100) : 0}%</td>${M ? html`<td class="n">${money(x.gmv)}</td>` : ''}</tr>`)}</tbody></table></section>` : ''}
    <p class="tiny muted" style="margin-top:.8rem">الأيام بتوقيت الخرطوم. التقارير الشهرية الكاملة مع التصدير إلى Excel في <a href="#/reports">التقرير الشهري</a>.</p>`);
}

// ---------------- A staff member's AI colleague (same field, read-only) ----------------
async function pageAssistant({ query }) {
  const c = shell('assistant', 'زميلك الإلكتروني');
  if (!st.me.section) return denied(c);
  let d = await api.get(`/api/staff/assistant?${qs({ to: query.to })}`);
  const me = d.colleagues.find((x) => x.key === d.to);
  const draw = () => {
    mount(c, html`<div class="asst card">
      <div class="row between wrap" style="gap:.6rem"><div class="row" style="gap:.6rem"><span class="asst-av">${me.avatar}</span><div><b>${me.name}</b><div class="tiny muted">${me.title} · زميلك في قسم ${d.sectionTitle}</div></div></div>
        ${d.colleagues.length > 1 ? html`<div class="seg">${d.colleagues.map((x) => html`<a href="#/assistant?to=${x.key}" class="${x.key === d.to ? 'active' : ''}">${x.avatar} ${x.name}</a>`)}</div>` : ''}</div>
      <p class="tiny muted" style="margin:.5rem 0 0">${me.name} بيقرأ بيانات التطبيق ويشرح ويقترح خطوات — ما بينفّذ أي إجراء. القرارات بتتعمل منك أو من المدير العام.${d.ai ? '' : html` <b class="red">الذكاء الاصطناعي غير مفعّل حالياً.</b>`}</p>
      <div class="asst-log" id="alog">${d.messages.length ? d.messages.map((m) => html`<div class="asst-msg ${m.sender === 'staff' ? 'mine' : m.sender === 'system' ? 'sys' : 'theirs'}">${m.sender !== 'staff' && m.sender !== 'system' ? html`<div class="tiny muted">${me.avatar} ${d.colleagues.find((x) => x.key === m.sender)?.name || ''}</div>` : ''}<div class="asst-body">${m.body}</div><div class="tiny muted">${timeAgo(m.created_at.replace(' ', 'T') + 'Z')}</div></div>`)
        : html`<div class="muted small center" style="padding:1.5rem">اسأل ${me.name} عن أي حاجة في شغلك — مثلاً: ${{ ops: '«كم طلب متأخر الآن؟»', partners: '«منو التجار المنتظرين الاعتماد؟»', money: '«شنو المدفوعات المعلّقة؟»', support: '«لخّص لي آخر الشكاوى»', content: '«شنو أكواد الخصم الشغالة؟»' }[d.section] || ''}</div>`}</div>
      <form class="asst-form" id="af"><textarea class="input" name="text" rows="2" maxlength="1500" placeholder="اكتب رسالتك لـ${me.name}…" required></textarea><button class="btn btn-primary" type="submit">إرسال</button></form></div>`);
    const log = c.querySelector('#alog'); log.scrollTop = log.scrollHeight;
    c.querySelector('#af').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.currentTarget; const text = f.text.value.trim(); if (!text) return;
      busy(f.querySelector('button'), async () => {
        d.messages.push({ sender: 'staff', body: text, created_at: new Date().toISOString().replace('T', ' ').slice(0, 19) },
          { sender: d.to, body: '… بيكتب', created_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
        draw();
        try { await api.post('/api/staff/assistant', { to: d.to, text }); } finally { d = await api.get(`/api/staff/assistant?${qs({ to: d.to })}`); draw(); }
      });
    });
  };
  draw();
}

// ---------------- Monthly performance report ----------------
async function pageReports({ query }) {
  const c = shell('reports', 'التقرير الشهري للأداء');
  if (!can('orders.view') && !can('finance.view')) return denied(c);
  const months = ['6', '12', '24'].includes(query.months) ? query.months : '12';
  const d = await api.get(`/api/admin/reports/monthly?${qs({ months, cityId: query.cityId, vertical: query.vertical })}`);
  const M = d.money;
  const mname = (m) => new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(m + '-01T00:00:00Z'));
  const g = (v) => (v === null || v === undefined ? html`<span class="muted">—</span>` : html`<span class="kpi-delta ${v > 0 ? 'up' : v < 0 ? 'down' : 'flat'}">${v > 0 ? '▲' : v < 0 ? '▼' : '•'} <span class="num">${Math.abs(v)}%</span></span>`);
  const last = d.months[d.months.length - 1] || {};
  const tot = d.months.reduce((a, x) => ({ orders: a.orders + x.orders, delivered: a.delivered + x.delivered, gmv: a.gmv + (x.gmv || 0), revenue: a.revenue + (x.revenue || 0) }), { orders: 0, delivered: 0, gmv: 0, revenue: 0 });
  mount(c, html`<div class="filters"><select class="input" name="months">${[['6', 'آخر 6 شهور'], ['12', 'آخر 12 شهر'], ['24', 'آخر 24 شهر']].map(([k, t]) => html`<option value="${k}" ${months === k ? 'selected' : ''}>${t}</option>`)}</select>
      ${cityFilter(query.cityId)}<select class="input" name="vertical"><option value="">كل القطاعات</option>${Object.entries(VERTICAL_AR).map(([k, v]) => html`<option value="${k}" ${query.vertical === k ? 'selected' : ''}>${v}</option>`)}</select></div>
    <div class="kpi-grid">
      ${kpi({ icon: '🧾', label: `طلبات ${last.month ? mname(last.month) : ''}`, value: nfmt.format(last.orders || 0), d: g(last.orders_growth), trend: trendOf(last.orders_growth), sub: 'عن الشهر السابق' })}
      ${kpi({ icon: '✅', label: 'نسبة الإكمال هذا الشهر', value: html`${last.completion_pct ?? '—'}<small>%</small>`, sub: `إلغاء ${last.cancel_pct ?? '—'}%` })}
      ${M ? kpi({ icon: '💵', label: 'مبيعات هذا الشهر', value: moneyText(last.gmv || 0), d: g(last.gmv_growth), trend: trendOf(last.gmv_growth), sub: 'عن الشهر السابق', tone: 'accent' }) : ''}
      ${M ? kpi({ icon: '📈', label: 'صافي الإيراد هذا الشهر', value: moneyText(last.revenue || 0), d: g(last.revenue_growth), trend: trendOf(last.revenue_growth), sub: `نسبة الاستقطاع ${last.take_rate_pct ?? '—'}%`, tone: 'dark' }) : ''}
      ${kpi({ icon: '🗂️', label: `إجمالي ${d.months.length} شهر`, value: nfmt.format(tot.orders), sub: M ? `مبيعات ${moneyText(tot.gmv)} · إيراد ${moneyText(tot.revenue)}` : `مسلّمة ${nfmt.format(tot.delivered)}` })}
    </div>
    <div id="rp-grid" style="margin-top:1rem"></div>`);
  wireFilters(c, '#/reports', {});
  const cols = [
    { key: 'month', label: 'الشهر', render: (x) => html`<b>${mname(x.month)}</b>`, value: (x) => x.month },
    { key: 'orders', label: 'الطلبات', type: 'int', sum: true },
    { key: 'orders_growth', label: 'نمو الطلبات', type: 'pct', render: (x) => g(x.orders_growth) },
    { key: 'delivered', label: 'المسلّمة', type: 'int', sum: true },
    { key: 'failed', label: 'ملغاة/مرفوضة', type: 'int', sum: true },
    { key: 'completion_pct', label: 'الإكمال', type: 'pct' },
    ...(M ? [
      { key: 'gmv', label: 'المبيعات', type: 'money', sum: true },
      { key: 'gmv_growth', label: 'نمو المبيعات', type: 'pct', render: (x) => g(x.gmv_growth) },
      { key: 'revenue', label: 'صافي الإيراد', type: 'money', sum: true, cls: 'bold' },
      { key: 'revenue_growth', label: 'نمو الإيراد', type: 'pct', render: (x) => g(x.revenue_growth) },
      { key: 'take_rate_pct', label: 'نسبة الاستقطاع', type: 'pct', hint: 'صافي الإيراد ÷ المبيعات' },
      { key: 'avg_basket', label: 'متوسط الطلب', type: 'money' },
      { key: 'delivery_fees', label: 'رسوم التوصيل', type: 'money', sum: true },
    ] : []),
    { key: 'customers', label: 'عملاء طلبوا', type: 'int' },
    { key: 'new_customers', label: 'عملاء جدد', type: 'int', sum: true },
    { key: 'stores', label: 'متاجر نشطة', type: 'int' },
    { key: 'couriers', label: 'مناديب نشطون', type: 'int' },
    { key: 'avg_min', label: 'متوسط التوصيل (د)', type: 'int' },
  ];
  xtable(c.querySelector('#rp-grid'), { title: '📅 الأداء شهراً بشهر', filename: 'zolfood-monthly-report', columns: cols, rows: [...d.months].reverse(), sort: null, search: false,
    note: 'النمو مقارنة بالشهر السابق. الأشهر بتوقيت الخرطوم. اضغط عنوان أي عمود للترتيب، و«Excel» لتنزيل الجدول كاملاً.' });
}

// ---------------- Cities ----------------
async function pageCities() {
  const c = shell('cities', 'المدن والمناطق — 29 مدينة سودانية');
  if (!can('cities.view')) return denied(c);
  const { cities } = await api.get('/api/admin/cities');
  const active = cities.filter((x) => x.active).length;
  mount(c, html`<div class="page-head"><div><h2>المدن</h2><p><span class="num">${active}</span> مدينة مفعلة من <span class="num">${cities.length}</span> — تفعيل المدينة يسمح للعملاء والتجار والمناديب بالعمل فيها.</p></div></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>المدينة</th><th>مفعلة</th><th>رسوم أساسية</th><th>لكل كم</th><th>الحد الأدنى</th><th>العمولة</th><th>سقف النقد</th><th>متاجر</th><th>مناديب (متصل)</th><th>الطلبات (اليوم)</th><th></th></tr></thead><tbody>
    ${cities.map((x) => html`<tr><td class="num muted">${x.sort}</td><td><b>${x.name_ar}</b><div class="tiny muted">${x.name_en}</div></td>
      <td><label class="switch"><input type="checkbox" data-toggle="${x.id}" ${x.active ? 'checked' : ''} ${can('cities.manage') ? '' : 'disabled'}><span></span></label></td>
      <td>${money(x.base_fee)}</td><td>${money(x.per_km)}</td><td>${money(x.min_order)}</td><td class="num">${x.commission_pct}%</td><td>${money(x.cod_cap)}</td>
      <td class="num">${x.stores_count}</td><td class="num">${x.couriers_count} <span class="green">(${x.online_couriers})</span></td><td class="num">${x.orders_count} <span class="orange">(${x.orders_today})</span></td>
      <td>${can('cities.manage') ? html`<button class="btn btn-sm btn-outline" data-act="edit" data-id="${x.id}">تعديل التسعير</button>` : ''}</td></tr>`)}</tbody></table></div>`);
  c.querySelectorAll('[data-toggle]').forEach((sw) => sw.addEventListener('change', async () => {
    try { await api.patch(`/api/admin/cities/${sw.dataset.toggle}`, { active: sw.checked }); toast(sw.checked ? 'تم تفعيل المدينة' : 'تم إيقاف المدينة', 'success'); st.meta = await api.cached('/api/meta', 300_000, { persist: true }); } catch (e) { sw.checked = !sw.checked; errorToast(e); }
  }));
  bind(c, {
    edit: (el) => {
      const x = cities.find((k) => k.id === Number(el.dataset.id));
      const m = modal({ title: `إعدادات ${x.name_ar}`, body: html`<form id="cf" class="grid grid-2">
        ${[['base_fee', 'رسوم التوصيل الأساسية (ج.س)'], ['per_km', 'السعر لكل كيلومتر (بعد أول 2 كم)'], ['min_order', 'الحد الأدنى للطلب (ج.س)'], ['commission_pct', 'عمولة المنصة %'], ['cod_cap', 'سقف النقد للمندوب (ج.س)']].map(([k, t]) => html`<div class="field"><label>${t}</label><input class="input" type="number" step="${k === 'commission_pct' ? '0.5' : '50'}" min="0" name="${k}" data-type="number" value="${x[k]}" required></div>`)}
        <label class="check" style="grid-column:1/-1"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> المدينة مفعلة</label></form>
        <p class="hint">رسوم التوصيل = الأساسية + (سعر الكيلو × المسافة الزائدة عن 2 كم)، مقربة لأقرب 50.</p>`,
      foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => { const f = m.el.querySelector('#cf'); if (!f.reportValidity()) return; await api.patch(`/api/admin/cities/${x.id}`, formData(f)); m.close(); toast('تم الحفظ', 'success'); router.run(); }));
    },
  });
}

// ---------------- Merchants ----------------
async function pageMerchants({ query }) {
  const c = shell('merchants', 'اعتماد التجار والتحقق من التراخيص');
  if (!can('merchants.view')) return denied(c);
  const status = query.status ?? 'pending';
  const d = await api.get(`/api/admin/merchants?${qs({ ...query, status })}`);
  const tabs = [['pending', 'قيد المراجعة'], ['approved', 'معتمد'], ['rejected', 'مرفوض'], ['suspended', 'موقوف'], ['', 'الكل']];
  mount(c, html`
    <div class="tabs">${tabs.map(([k, t]) => html`<a href="#/merchants?${qs({ ...query, status: k })}" class="${status === k ? 'active' : ''}">${t} ${k ? html`<span class="n num">${d.counts[k] || 0}</span>` : ''}</a>`)}</div>
    <div class="filters"><input class="input search" name="q" placeholder="بحث بالاسم أو الهاتف…" value="${query.q || ''}">
      <select class="input" name="vertical"><option value="">كل القطاعات</option>${Object.entries(VERTICAL_AR).map(([k, v]) => html`<option value="${k}" ${query.vertical === k ? 'selected' : ''}>${v}</option>`)}</select>${cityFilter(query.cityId)}<button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    <div id="mx"></div>`);
  xtable(c.querySelector('#mx'), {
    filename: 'zolfood-merchants', empty: 'لا يوجد تجار في هذا القسم', onRow: (s0) => merchantDrawer(s0.id),
    columns: [
      { key: 'name', label: 'المتجر', render: (s0) => html`<span class="row" style="gap:.5rem;flex-wrap:nowrap">${logo(s0.logo, 'logo xs')}<b>${s0.name}</b></span>` },
      { key: 'vertical', label: 'القطاع', value: (s0) => VERTICAL_AR[s0.vertical] || s0.vertical },
      { key: 'owner_name', label: 'المالك' },
      { key: 'owner_phone', label: 'الهاتف', render: (s0) => html`<span class="num" dir="ltr">${s0.owner_phone}</span>` },
      { key: 'city_name', label: 'المدينة' },
      { key: 'delivered_orders', label: 'طلبات مسلّمة', type: 'int', sum: true },
      { key: 'rating', label: 'التقييم', type: 'int', value: (s0) => (s0.rating_count ? Math.round((s0.rating_sum / s0.rating_count) * 10) / 10 : 0), render: (s0) => (s0.rating_count ? html`<span class="num">${(s0.rating_sum / s0.rating_count).toFixed(1)}</span> ⭐ <span class="tiny muted">(${s0.rating_count})</span>` : html`<span class="muted">—</span>`) },
      { key: 'docs_verified', label: 'المستندات', render: (s0) => html`<span class="badge ${s0.docs_verified === s0.docs_count && s0.docs_count ? 'green' : 'amber'}"><span class="num">${s0.docs_verified}/${s0.docs_count}</span> موثّق</span>`, value: (s0) => `${s0.docs_verified}/${s0.docs_count}` },
      { key: 'reg_fee_status', label: 'رسوم التسجيل', render: (s0) => feeBadge(s0.reg_fee_status), value: (s0) => FEE_AR[s0.reg_fee_status] || '' },
      { key: 'approval_status', label: 'الحالة', render: (s0) => approvalBadge(s0.approval_status), value: (s0) => APPROVAL_TXT[s0.approval_status] || s0.approval_status },
      { key: 'created_at', label: 'التسجيل', type: 'date' },
    ],
    rows: d.merchants,
  });
  wireFilters(c, '#/merchants', { status });
  if (query.open) merchantDrawer(Number(query.open));
}

const FEE_AR = { not_required: 'بدون رسوم', waived: 'معفاة', pending_payment: 'بانتظار الدفع', submitted: 'إيصال بانتظار التأكيد', paid: 'مدفوعة', rejected: 'الإيصال مرفوض' };
const FEE_CLS = { not_required: '', waived: 'green', paid: 'green', pending_payment: 'amber', submitted: 'orange', rejected: 'red' };
const feeBadge = (k) => html`<span class="badge ${FEE_CLS[k] || ''}">${FEE_AR[k] || k || '—'}</span>`;

// ---------------- Registration fee + coupons ----------------
async function pageRegFees() {
  const c = shell('reg-fees', 'رسوم تسجيل المنشآت وأكواد التسجيل', isGM() ? html`<button class="btn btn-primary" id="addc">+ كود تسجيل جديد</button>` : '');
  if (!can('finance.view') && !can('merchants.view')) return denied(c);
  const [cfg, { coupons }, sub] = await Promise.all([api.get('/api/admin/reg-fee'), api.get('/api/admin/reg-coupons'), api.get('/api/admin/merchants?fee=submitted')]);
  const cnt = Object.fromEntries(cfg.counts.map((x) => [x.status, x.n]));
  const gm = isGM();
  mount(c, html`
    <div class="alert info small">💡 <b>نموذج الأرباح المعتمد:</b> المتجر يستلم قيمة الأصناف كاملة · رسوم التوصيل تُقسم بين المندوب وزول فود حسب المسافة (النسب في <a class="orange bold" href="#/settings">الإعدادات</a>) · لا عمولة على المتجر ولا رسوم خدمة على العميل.
      <br>مثال: طلب 75,000 + توصيل 15,000 (5 كم) = 90,000 ← المتجر 75,000 · المندوب 9,000 · زول فود 6,000.</div>
    <div class="grid grid-4 stack-sm" style="margin-top:1rem">
      <div class="card kpi"><div class="small muted">رسوم التسجيل الحالية</div><b>${cfg.fee ? money(cfg.fee) : 'مجاني'}</b></div>
      <div class="card kpi"><div class="small muted">إيصالات بانتظار التأكيد</div><b class="num">${cnt.submitted || 0}</b></div>
      <div class="card kpi"><div class="small muted">بانتظار الدفع</div><b class="num">${cnt.pending_payment || 0}</b></div>
      <div class="card kpi"><div class="small muted">المحصَّل من الرسوم</div><b>${money(cfg.collected.total)}</b><div class="tiny muted"><span class="num">${cfg.collected.n}</span> منشأة</div></div></div>

    <h3 style="margin:1.2rem 0 .6rem">⏳ إيصالات بانتظار التأكيد</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>المتجر</th><th>المالك</th><th>المبلغ</th><th>رقم العملية</th><th>المدينة</th><th></th></tr></thead><tbody>
      ${sub.merchants.length ? sub.merchants.map((s) => html`<tr><td><b>${s.name}</b></td><td>${s.owner_name}<div class="tiny muted num">${s.owner_phone}</div></td><td>${money(s.reg_fee_amount)}</td><td class="num" dir="ltr">${s.reg_fee_ref || '—'}</td><td>${s.city_name}</td>
        <td><button class="btn btn-sm btn-primary" data-act="open" data-id="${s.id}">مراجعة الإيصال</button></td></tr>`) : html`<tr><td colspan="6"><div class="empty">لا توجد إيصالات بانتظار التأكيد</div></td></tr>`}</tbody></table></div>

    <h3 style="margin:1.2rem 0 .6rem">⚙️ إعداد رسوم التسجيل ${gm ? '' : html`<span class="tiny muted">(للمدير العام فقط)</span>`}</h3>
    <form id="ff" class="card grid grid-2" style="max-width:760px">
      <div class="field"><label>مبلغ رسوم التسجيل (ج.س) — 0 = التسجيل مجاني</label><input class="input" type="number" min="0" name="fee" data-type="number" value="${cfg.fee}" ${gm ? '' : 'disabled'}></div>
      <div class="field"><label>🏦 حساب زول فود الموحّد — البنك</label><select class="input" name="bankName" ${gm ? '' : 'disabled'}>${['بنكك', 'فوري'].map((n) => html`<option ${(cfg.bank?.name || 'بنكك') === n ? 'selected' : ''}>${n}</option>`)}</select></div>
      <div class="field"><label>رقم حساب زول فود (كل أموال التطبيق: التسويات والرسوم والترويج والغرامات والمشاوير)</label><input class="input" name="accountNo" dir="ltr" maxlength="30" value="${cfg.bank?.accountNo || ''}" ${gm ? '' : 'disabled'}></div>
      <div class="field"><label>اسم صاحب الحساب</label><input class="input" name="accountName" maxlength="80" value="${cfg.bank?.accountName || ''}" ${gm ? '' : 'disabled'}></div>
      <p class="hint" style="grid-column:1/-1">🔒 حساب واحد ثابت لكل التطبيق — كل تحويل لزول فود يصل له فقط. تغييره للمدير العام فقط بعد تأكيد الهوية، ويصلك تنبيه بالبريد ويُبلَّغ فريق المالية. المنشآت المسجلة قبل تفعيل الرسوم لا تُطالَب بها.</p>
      ${gm ? html`<div style="grid-column:1/-1"><button class="btn btn-primary" id="fsave">حفظ رسوم التسجيل</button></div>` : ''}</form>

    <h3 style="margin:1.2rem 0 .6rem">🎟️ أكواد التسجيل (مثل: شهر مجاني)</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>الكود</th><th>الخصم</th><th>من</th><th>إلى</th><th>الاستخدام</th><th>الحالة</th><th>ملاحظة</th><th></th></tr></thead><tbody>
      ${coupons.length ? coupons.map((k) => html`<tr><td><b class="num orange">${k.code}</b></td><td>${k.discount_pct === 100 ? html`<span class="badge green">مجاني 100%</span>` : html`<span class="num">${k.discount_pct}%</span>`}</td>
        <td class="num small">${k.starts_at || '—'}</td><td class="num small">${k.ends_at || 'مفتوح'}</td><td class="num">${k.used_count}${k.max_uses ? ` / ${k.max_uses}` : ''}</td>
        <td>${k.problem ? html`<span class="badge ${k.active ? 'amber' : ''}">${k.active ? k.problem.replace('كود التسجيل ', '') : 'موقوف'}</span>` : html`<span class="badge green">صالح الآن</span>`}</td><td class="small">${k.note || ''}</td>
        <td>${gm ? html`<div class="row"><button class="btn btn-sm btn-outline" data-act="edit" data-id="${k.id}">تعديل / تمديد</button><button class="btn btn-sm btn-ghost" data-act="toggle" data-id="${k.id}" data-on="${k.active ? 0 : 1}">${k.active ? '⏸ إيقاف' : '▶ تفعيل'}</button></div>` : ''}</td></tr>`)
      : html`<tr><td colspan="8"><div class="empty">لا توجد أكواد بعد${gm ? ' — اضغط «+ كود تسجيل جديد» أعلى الصفحة' : ''}</div></td></tr>`}</tbody></table></div>`);
  bind(c, {
    open: (el) => merchantDrawer(Number(el.dataset.id)),
    edit: (el) => couponForm(coupons.find((k) => k.id === Number(el.dataset.id))),
    toggle: (el) => busy(el, async () => { await api.patch(`/api/admin/reg-coupons/${el.dataset.id}`, { active: el.dataset.on === '1' }); toast('تم', 'success'); router.run(); }),
  });
  $('#addc')?.addEventListener('click', () => couponForm());
  $('#ff').addEventListener('submit', (e) => { e.preventDefault(); busy($('#fsave'), async () => { const b = formData($('#ff')); await api.put('/api/admin/reg-fee', { fee: Number(b.fee) || 0, bankName: b.bankName || '', accountNo: b.accountNo || '', accountName: b.accountName || '' }); toast('تم حفظ رسوم التسجيل', 'success'); router.run(); }); });
}
function couponForm(k = null) {
  const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  const plus = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  const v = { code: '', discount_pct: 100, starts_at: today, ends_at: plus(30), max_uses: null, note: '', ...k };
  const m = modal({
    title: k ? `تعديل ${k.code}` : 'كود تسجيل جديد', wide: true,
    body: html`<form id="cf" class="grid grid-2">
      <div class="field"><label>الكود (حروف إنجليزية وأرقام)</label><input class="input" name="code" dir="ltr" required pattern="[A-Za-z0-9_\\-]{3,30}" value="${v.code}" ${k ? 'disabled' : ''} style="text-transform:uppercase" placeholder="FREE-MONTH"></div>
      <div class="field"><label>نسبة الخصم من الرسوم %</label><input class="input" type="number" min="1" max="100" name="discountPct" data-type="number" value="${v.discount_pct}" required><span class="hint">100 = تسجيل مجاني</span></div>
      <div class="field"><label>يبدأ من</label><input class="input" type="date" name="startsAt" value="${v.starts_at || ''}"></div>
      <div class="field"><label>ينتهي في</label><input class="input" type="date" name="endsAt" id="cend" value="${v.ends_at || ''}"><div class="row wrap" style="margin-top:.3rem">${[[30, 'شهر'], [60, 'شهرين'], [90, '3 أشهر'], [180, '6 أشهر']].map(([d, t]) => html`<button type="button" class="btn btn-sm btn-ghost" data-days="${d}">${t}</button>`)}</div></div>
      <div class="field"><label>أقصى عدد منشآت تستخدمه</label><input class="input" type="number" min="0" name="maxUses" data-type="number" value="${v.max_uses ?? ''}" placeholder="غير محدود"></div>
      <div class="field"><label>ملاحظة داخلية</label><input class="input" name="note" maxlength="120" value="${v.note || ''}" placeholder="مثال: حملة الإطلاق"></div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelectorAll('[data-days]').forEach((b) => b.addEventListener('click', () => {
    const start = m.el.querySelector('[name=startsAt]').value || today;
    m.el.querySelector('#cend').value = new Date(Date.parse(start) + Number(b.dataset.days) * 864e5).toISOString().slice(0, 10);
  }));
  m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#cf'); if (!f.reportValidity()) return;
    const b = formData(f);
    const body = { discountPct: Number(b.discountPct), startsAt: b.startsAt || '', endsAt: b.endsAt || '', maxUses: b.maxUses ? Number(b.maxUses) : 0, note: b.note || '' };
    if (k) await api.patch(`/api/admin/reg-coupons/${k.id}`, body); else await api.post('/api/admin/reg-coupons', { code: String(b.code).toUpperCase(), ...body });
    m.close(); toast('تم حفظ الكود', 'success'); router.run();
  }));
}

const rdots = (n, max) => html`<span class="rdots" role="img" aria-label="${n} من ${max} نقاط حمراء">${Array.from({ length: max }, (_, i) => html`<i class="${i < n ? 'on' : ''}"></i>`)}</span>`;
function disciplineSection(x) {
  if (!x) return '';
  const f = x.fine?.open ? x.fine : null;
  const settle = can('finance.settle');
  return html`<h3 style="margin:1rem 0 .6rem">🔴 الالتزام بالسداد</h3><div class="card">
    <div class="row between wrap">${rdots(Math.min(x.points, x.fineAt), x.fineAt)}<span class="small">النقاط الحالية <b class="num">${x.points}</b>/${x.fineAt} · مجموع السجل <b class="num ${x.total > x.banOver - 4 ? 'red' : ''}">${x.total}</b>/${x.banOver}</span></div>
    ${x.banned ? html`<div class="alert danger small" style="margin-top:.6rem">🚫 موقوف نهائياً منذ ${fmtDateTime(x.bannedAt)} — تجاوز ${x.banOver} نقطة.${isGM() ? html` <button class="btn btn-sm btn-outline" data-act="reinstate">↺ إعادة تفعيل بسجل جديد</button>` : ''}</div>` : ''}
    ${f ? html`<div class="alert ${f.status === 'submitted' ? 'warn' : 'danger'} small" style="margin-top:.6rem">⛔ متوقف حتى دفع غرامة (${f.points} نقاط) — <b>${f.statusAr}</b>${f.amount ? html` · ${money(f.amount)}` : ''}${f.reference ? html` · رقم العملية <b class="num" dir="ltr">${f.reference}</b>` : ''}
      <div class="row wrap" style="gap:.4rem;margin-top:.4rem">
        ${settle && ['awaiting_amount', 'due'].includes(f.status) ? html`<button class="btn btn-sm btn-primary" data-act="setfine">${f.status === 'due' ? '✎ تعديل المبلغ' : '💳 تحديد مبلغ الغرامة'}</button>` : ''}
        ${settle && f.status === 'submitted' ? html`<button class="btn btn-sm btn-success" data-act="fineok" data-fine="${f.id}">✓ وصل المبلغ</button><button class="btn btn-sm btn-danger" data-act="fineno" data-fine="${f.id}">✕ لم يصل</button>` : ''}
        ${isGM() ? html`<button class="btn btn-sm btn-ghost" data-act="finewaive">🎁 إعفاء</button>` : ''}</div></div>` : ''}
    ${x.history.length ? html`<details style="margin-top:.6rem"><summary class="small bold" style="cursor:pointer">سجل النقاط (${x.history.length})</summary><div class="col" style="gap:.3rem;margin-top:.4rem">
      ${x.history.map((p) => html`<div class="row small" style="gap:.5rem"><i class="rdot ${p.cleared_at ? '' : 'on'}"></i><span class="grow">${p.kindAr}${p.statement_id ? html` · كشف <span class="num">#${p.statement_id}</span>` : ''}</span><span class="tiny muted">${fmtDateTime(p.created_at)}${p.cleared_at ? ' · صُفّرت' : ''}</span></div>`)}</div></details>` : html`<p class="tiny muted" style="margin-top:.5rem">لا توجد نقاط — ملتزم بالسداد.</p>`}
    ${x.fines.length ? html`<details style="margin-top:.4rem"><summary class="small bold" style="cursor:pointer">الغرامات (${x.fines.length})</summary><div class="col" style="gap:.3rem;margin-top:.4rem">
      ${x.fines.map((g) => html`<div class="row small" style="gap:.5rem"><span class="grow">#${g.id} · ${g.points} نقاط · ${g.amount ? money(g.amount) : '—'}</span><span class="badge">${g.statusAr}</span></div>`)}</div></details>` : ''}
  </div>`;
}
async function merchantDrawer(id) {
  const dr = drawer({ title: 'ملف التاجر', body: html`<div class="center"><div class="spinner"></div></div>` });
  const render = async () => {
    const d = await api.get(`/api/admin/merchants/${id}`);
    const s = d.store;
    const canAct = can('merchants.approve');
    const allVerified = d.requiredDocs.every((t) => d.documents.some((x) => x.doc_type === t && x.verify_status === 'verified'));
    const f = d.regFee;
    const feeOk = !f || f.cleared;
    dr.setBody(html`
      <div class="card"><div class="row">${logo(s.logo)}<style>.drawer-panel .card .logo{width:56px;height:56px;border-radius:14px}</style><div class="grow"><h2>${s.name}</h2><div class="row wrap">${approvalBadge(s.approval_status)}<span class="badge">${VERTICAL_AR[s.vertical]}</span>${s.featured ? html`<span class="badge orange">مميز</span>` : ''}</div></div></div>
        ${s.rejection_reason ? html`<div class="alert danger small" style="margin-top:.6rem">السبب: ${s.rejection_reason}</div>` : ''}
        <dl class="kv" style="margin-top:.8rem"><dt>المالك</dt><dd>${d.owner.name}</dd><dt>الهاتف</dt><dd class="num">${d.owner.phone}</dd><dt>تواصل المتجر</dt><dd class="num">${s.owner_contact || '—'}</dd>
          <dt>المدينة</dt><dd>${d.city.name_ar}</dd><dt>العنوان</dt><dd>${s.address}</dd>
          <dt>الموقع</dt><dd><a class="orange bold" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}">📍 <span class="num">${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}</span></a></dd>
          <dt>العمولة</dt><dd><span class="num">${s.commission_pct ?? d.city.commission_pct}</span>% ${s.commission_pct === null ? html`<span class="tiny muted">(افتراضي المدينة)</span>` : html`<span class="tiny orange">(مخصصة)</span>`}</dd>
          <dt>الطلبات</dt><dd><span class="num">${d.stats.orders}</span> · ${money(d.stats.gmv)}</dd><dt>مستحقات التاجر</dt><dd>${money(d.payable)}</dd><dt>تاريخ التسجيل</dt><dd>${fmtDateTime(s.created_at)}</dd></dl></div>
      ${f && f.status !== 'not_required' ? html`<h3 style="margin:1rem 0 .6rem">💳 رسوم التسجيل</h3><div class="card">
        <div class="row between">${feeBadge(f.status)}<b>${money(f.amount || 0)}</b></div>
        <dl class="kv" style="margin-top:.6rem">${f.base && f.amount < f.base ? html`<dt>الرسوم الأصلية</dt><dd>${money(f.base)}</dd>` : ''}${f.coupon ? html`<dt>كود التسجيل</dt><dd><span class="badge green">${f.coupon}</span></dd>` : ''}
          ${f.ref ? html`<dt>رقم العملية</dt><dd class="num" dir="ltr">${f.ref}</dd>` : ''}${f.submittedAt ? html`<dt>وقت الإرسال</dt><dd>${fmtDateTime(f.submittedAt)}</dd>` : ''}${f.verifiedAt ? html`<dt>وقت التأكيد</dt><dd>${fmtDateTime(f.verifiedAt)}</dd>` : ''}${f.note ? html`<dt>ملاحظة</dt><dd>${f.note}</dd>` : ''}</dl>
        <div class="row wrap" style="margin-top:.6rem">${f.receipt ? html`<button class="btn btn-sm btn-outline" data-act="file" data-file="${f.receipt}" data-mime="${/\.pdf$/i.test(f.receipt) ? 'application/pdf' : 'image/*'}">👁 عرض الإيصال</button>` : ''}
          ${(canAct || can('finance.settle')) && f.status === 'submitted' ? html`<button class="btn btn-sm btn-success" data-act="feeok">✓ تأكيد وصول الرسوم</button><button class="btn btn-sm btn-danger" data-act="feeno">✕ رفض الإيصال</button>` : ''}
          ${isGM() && !f.cleared ? html`<button class="btn btn-sm btn-ghost" data-act="feewaive">🎁 إعفاء من الرسوم</button>` : ''}</div>
        ${f.status === 'submitted' ? html`<p class="tiny muted" style="margin-top:.4rem">طابق رقم العملية والمبلغ مع كشف حساب زول فود قبل التأكيد.</p>` : ''}</div>` : ''}
      ${disciplineSection(d.discipline)}
      <h3 style="margin:1rem 0 .6rem">📄 المستندات والتراخيص الحكومية</h3>
      <div class="col">${['commercial_registration', 'health_license', 'pharmacy_permit', 'tax_id'].filter((t) => d.requiredDocs.includes(t) || d.documents.some((x) => x.doc_type === t)).map((t) => {
        const doc = d.documents.find((x) => x.doc_type === t);
        return html`<div class="doc"><div class="thumb" ${doc ? raw(`data-act="file" data-file="${doc.file_name}" data-mime="${doc.mime}"`) : ''}>${doc ? (doc.mime === 'application/pdf' ? '📕' : '🖼️') : '❔'}</div>
          <div class="grow"><b>${DOC_AR[t]}</b> ${d.requiredDocs.includes(t) ? html`<span class="badge">مطلوب</span>` : ''}
            <div class="small">${doc ? html`${doc.verify_status === 'verified' ? html`<span class="badge green">✓ تم التحقق</span>` : doc.verify_status === 'invalid' ? html`<span class="badge red">✕ غير صالح</span>` : html`<span class="badge amber">بانتظار التحقق</span>`} <span class="tiny muted">${doc.original_name}</span>${doc.note ? html`<div class="tiny red">${doc.note}</div>` : ''}` : html`<span class="red">لم يُرفع</span>`}</div></div>
          ${doc ? html`<div class="col gap-xs"><button class="btn btn-sm btn-outline" data-act="file" data-file="${doc.file_name}" data-mime="${doc.mime}">👁 عرض</button>
            ${canAct ? html`<div class="row gap-xs"><button class="btn btn-sm ${doc.verify_status === 'verified' ? 'btn-success' : 'btn-ghost'}" data-act="verify" data-doc="${doc.id}" title="صالح">✓</button><button class="btn btn-sm ${doc.verify_status === 'invalid' ? 'btn-danger' : 'btn-ghost'}" data-act="invalid" data-doc="${doc.id}" title="غير صالح">✕</button></div>` : ''}</div>` : ''}</div>`;
      })}</div>
      ${canAct ? html`<h3 style="margin:1rem 0 .6rem">⚙️ تعديل بيانات المتجر</h3><form id="mf" class="card grid grid-2">
        <div class="field"><label>الاسم</label><input class="input" name="name" value="${s.name}" required minlength="2"></div>
        <div class="field"><label>عمولة مخصصة % (فارغ = المدينة)</label><input class="input" name="commission_pct" type="number" step="0.5" min="0" max="60" data-type="number" value="${s.commission_pct ?? ''}"></div>
        <div class="field"><label>العنوان</label><input class="input" name="address" value="${s.address}" required minlength="3"></div>
        <div class="field"><label>حالة التشغيل</label><select class="input" name="op_status">${[['open', 'مفتوح'], ['busy', 'مزدحم'], ['closed', 'مغلق']].map(([k, v]) => html`<option value="${k}" ${s.op_status === k ? 'selected' : ''}>${v}</option>`)}</select></div>
        <div class="field"><label>نص العرض</label><input class="input" name="promo_text" maxlength="60" value="${s.promo_text}"></div>
        <div class="field"><label>الوسوم</label><input class="input" name="tags" maxlength="200" value="${s.tags}"></div>
        <label class="check"><input type="checkbox" name="featured" ${s.featured ? 'checked' : ''}> متجر مميز</label><label class="check"><input type="checkbox" name="free_delivery" ${s.free_delivery ? 'checked' : ''}> توصيل مجاني</label>
        <div style="grid-column:1/-1" class="row"><button class="btn btn-dark btn-sm" data-act="save" type="button">حفظ التعديلات</button>${can('content.view') ? html`<a class="btn btn-sm btn-outline" href="#/products?storeId=${s.id}">📦 القائمة والمنتجات</a>` : ''}</div></form>` : ''}`);
    dr.setFoot(canAct ? html`
      ${['pending', 'rejected'].includes(s.approval_status) ? html`<button class="btn btn-primary" data-act="approve" ${allVerified && feeOk ? '' : `disabled title="${!feeOk ? 'رسوم التسجيل لم تُسدَّد بعد' : 'تحقق من جميع المستندات المطلوبة أولاً'}"`}>✓ اعتماد ونشر المتجر</button>` : ''}
      ${s.approval_status === 'pending' ? html`<button class="btn btn-danger" data-act="reject">رفض الطلب</button>` : ''}
      ${s.approval_status === 'approved' ? html`<button class="btn btn-danger" data-act="suspend">إيقاف المتجر</button>` : ''}
      ${s.approval_status === 'suspended' ? html`<button class="btn btn-success" data-act="reactivate">إعادة التفعيل</button>` : ''}
      <button class="btn btn-ghost" data-act="resetpw" data-uid="${d.owner.id}" data-name="${d.owner.name}">🔑 كلمة مرور مؤقتة</button>
      ${!allVerified && ['pending', 'rejected'].includes(s.approval_status) ? html`<span class="small muted">تحقق من جميع المستندات المطلوبة لتفعيل زر الاعتماد</span>` : ''}
      ${!feeOk && ['pending', 'rejected'].includes(s.approval_status) ? html`<span class="small muted">💳 لا يمكن الاعتماد قبل تأكيد رسوم التسجيل أو الإعفاء منها</span>` : ''}` : html`<span class="small muted">🔒 عرض فقط — لا تملك صلاحية الاعتماد</span>`);
  };
  await render();
  const act = (path, msg, body) => busy(null, async () => { await api.post(`/api/admin/merchants/${id}/${path}`, body); toast(msg, 'success'); await render(); refreshBadges(); router.run(); });
  bindActions(dr.el, {
    file: (el) => viewFile(el.dataset.file, el.dataset.mime),
    verify: (el) => busy(el, async () => { await api.post(`/api/admin/merchants/${id}/documents/${el.dataset.doc}`, { status: 'verified' }); await render(); }),
    invalid: async (el) => { const note = await confirmDialog({ title: 'مستند غير صالح', message: 'سيظهر السبب للتاجر.', confirmText: 'تأكيد', danger: true, choices: ['صورة غير واضحة', 'المستند منتهي الصلاحية', 'الاسم غير مطابق', 'مستند غير صحيح'], input: { label: 'الملاحظة', required: true } }); if (note) { await api.post(`/api/admin/merchants/${id}/documents/${el.dataset.doc}`, { status: 'invalid', note }).catch(errorToast); render(); } },
    approve: () => act('approve', 'تم اعتماد المتجر ونشره للعملاء'),
    setfine: async () => {
      const v = await confirmDialog({ title: 'مبلغ غرامة التأخير', message: 'يصل المبلغ للمتجر مع حساب التحويل. بعد تأكيد وصوله يعود المتجر وتُصفَّر نقاطه.', confirmText: 'إرسال للمتجر', input: { label: 'المبلغ بالجنيه السوداني (أرقام فقط)', required: true, min: 1 } });
      const amount = Number(String(v || '').replace(/[^\d]/g, ''));
      if (!v) return; if (!(amount > 0)) { toast('أدخل مبلغاً صحيحاً', 'error'); return; }
      await api.post(`/api/admin/merchants/${id}/fine`, { amount }); toast('تم إرسال مبلغ الغرامة للمتجر', 'success'); await render();
    },
    fineok: async (el) => { if (await confirmDialog({ title: 'تأكيد دفع الغرامة', message: 'تأكدت أن المبلغ وصل لحساب زول فود ورقم العملية مطابق؟ سيعود المتجر وتُصفَّر نقاطه.', confirmText: 'نعم، وصل' })) { await api.post(`/api/admin/fines/${el.dataset.fine}/decide`, { ok: true }); toast('تم — عاد المتجر للعمل', 'success'); await render(); } },
    fineno: async (el) => { const note = await confirmDialog({ title: 'لم يصل مبلغ الغرامة', message: 'سيصل السبب للمتجر.', confirmText: 'إرسال', danger: true, input: { label: 'السبب', required: true, min: 3 } }); if (note) { await api.post(`/api/admin/fines/${el.dataset.fine}/decide`, { ok: false, note }); toast('تم إبلاغ المتجر', 'success'); await render(); } },
    finewaive: async () => { const note = await confirmDialog({ title: 'إعفاء من الغرامة', message: 'سيعود المتجر وتُصفَّر النقاط الحالية بدون دفع.', confirmText: 'إعفاء', input: { label: 'السبب', required: true, min: 3 } }); if (note) { await api.post(`/api/admin/merchants/${id}/fine/waive`, { note }); toast('تم الإعفاء', 'success'); await render(); } },
    reinstate: async () => { if (await confirmDialog({ title: 'إعادة تفعيل المنشأة', message: 'ستعود المنشأة للتطبيق بسجل نقاط جديد (صفر).', confirmText: 'إعادة التفعيل' })) { await api.post(`/api/admin/merchants/${id}/reinstate`); toast('تمت إعادة التفعيل', 'success'); await render(); } },
    reject: async () => { const reason = await confirmDialog({ title: 'رفض طلب الانضمام', message: 'السبب إلزامي وسيظهر للتاجر.', confirmText: 'رفض', danger: true, choices: ['مستندات غير واضحة', 'السجل التجاري منتهي', 'ترخيص الصيدلة غير موجود', 'بيانات غير مكتملة'], input: { label: 'سبب الرفض', required: true, min: 3 } }); if (reason) act('reject', 'تم رفض الطلب', { reason }); },
    suspend: async () => { const reason = await confirmDialog({ title: 'إيقاف المتجر', message: 'سيتم إخفاء المتجر وإغلاقه فوراً.', confirmText: 'إيقاف', danger: true, input: { label: 'السبب', required: true, min: 3 } }); if (reason) act('suspend', 'تم إيقاف المتجر', { reason }); },
    reactivate: () => act('reactivate', 'تم إعادة تفعيل المتجر'),
    feeok: async () => { if (await confirmDialog({ title: 'تأكيد رسوم التسجيل', message: 'تأكدت أن المبلغ وصل لحساب زول فود ورقم العملية مطابق؟', confirmText: 'نعم، وصل المبلغ' })) act('reg-fee', 'تم تأكيد الرسوم', { action: 'confirm' }); },
    feeno: async () => { const note = await confirmDialog({ title: 'رفض إيصال الرسوم', message: 'السبب سيظهر للتاجر ليرفع إيصالاً صحيحاً.', confirmText: 'رفض', danger: true, choices: ['المبلغ لم يصل لحساب زول فود', 'رقم العملية غير مطابق', 'الإيصال غير واضح', 'المبلغ أقل من المطلوب'], input: { label: 'السبب', required: true, min: 3 } }); if (note) { const fake = await askFake('المتجر'); act('reg-fee', fake ? '⛔ رُفض الإيصال وسُجّلت محاولة تزوير' : 'تم رفض الإيصال', { action: 'reject', note, fake }); } },
    feewaive: async () => { const note = await confirmDialog({ title: 'إعفاء من رسوم التسجيل', message: 'سيُعفى المتجر من الرسوم نهائياً.', confirmText: 'إعفاء', input: { label: 'السبب', required: true, min: 3 } }); if (note) act('reg-fee', 'تم الإعفاء', { action: 'waive', note }); },
    resetpw: (el) => resetPassword(Number(el.dataset.uid), el.dataset.name),
    save: (el) => busy(el, async () => { const f = dr.el.querySelector('#mf'); if (!f.reportValidity()) return; const b = formData(f); await api.patch(`/api/admin/merchants/${id}`, { ...b, featured: !!b.featured, free_delivery: !!b.free_delivery, promo_text: b.promo_text || '', tags: b.tags || '' }); toast('تم الحفظ', 'success'); await render(); }),
  });
}

// ---------------- Couriers ----------------
async function pageCouriers({ query }) {
  const c = shell('couriers', 'اعتماد المناديب');
  if (!can('couriers.view')) return denied(c);
  const status = query.status ?? 'pending';
  const d = await api.get(`/api/admin/couriers?${qs({ ...query, status })}`);
  const tabs = [['pending', 'قيد المراجعة'], ['devices', '📱 أجهزة جديدة'], ['approved', 'معتمد / نشط'], ['rejected', 'مرفوض'], ['suspended', 'موقوف'], ['', 'الكل']];
  mount(c, html`
    <div class="tabs">${tabs.map(([k, t]) => html`<a href="#/couriers?${qs({ ...query, status: k })}" class="${status === k ? 'active' : ''}">${t} ${k ? html`<span class="n num">${d.counts[k] || 0}</span>` : ''}</a>`)}</div>
    <div class="filters"><input class="input search" name="q" placeholder="بحث بالاسم أو الهاتف أو اللوحة…" value="${query.q || ''}">${cityFilter(query.cityId)}<select class="input" name="online"><option value="">الكل</option><option value="1" ${query.online === '1' ? 'selected' : ''}>في وردية فقط</option></select><button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    ${status === 'devices' && d.couriers.length ? html`<div class="alert info small" style="margin-bottom:.6rem">📱 حساب المندوب يشتغل في جهاز واحد بس. المناديب دول حاولوا يدخلوا من جهاز جديد — افتح الملف ووافق (الجهاز القديم يتقفل) أو ارفض.</div>` : ''}
    <div id="cx"></div>`);
  xtable(c.querySelector('#cx'), {
    filename: 'zolfood-couriers', empty: 'لا يوجد مناديب في هذا القسم', onRow: (k) => courierDrawer(k.user_id),
    columns: [
      { key: 'name', label: 'المندوب', render: (k) => html`<b>${k.name}</b>${k.devicePending ? html` <span class="badge amber">📱 جهاز جديد</span>` : ''}` },
      { key: 'phone', label: 'الهاتف', render: (k) => html`<span class="num" dir="ltr">${k.phone}</span>` },
      { key: 'city_name', label: 'المدينة' },
      { key: 'vehicle_type', label: 'المركبة', value: (k) => `${VEHICLE_AR[k.vehicle_type] || ''} ${k.plate || ''}`.trim() },
      { key: 'approval_status', label: 'الحالة', render: (k) => approvalBadge(k.approval_status), value: (k) => APPROVAL_TXT[k.approval_status] || k.approval_status },
      { key: 'shift', label: 'الوردية', value: (k) => (k.shift ? 'مفتوحة' : 'مغلقة'), render: (k) => (k.shift ? html`<span class="badge green">● منذ ${fmtTime(k.shift.started_at)}</span>` : html`<span class="badge">مغلقة</span>`) },
      { key: 'gps', label: 'GPS', value: (k) => (k.eligibility.gpsAgeSec === null ? '' : k.eligibility.gpsAgeSec <= d.gpsMaxAgeSec ? 'حديث' : 'قديم'), render: (k) => (k.eligibility.gpsAgeSec === null ? html`<span class="badge">—</span>` : k.eligibility.gpsAgeSec <= d.gpsMaxAgeSec ? html`<span class="badge green">حديث</span>` : html`<span class="badge red">قديم (${Math.round(k.eligibility.gpsAgeSec / 60)} د)</span>`) },
      { key: 'current', label: 'المهمة الحالية', value: (k) => k.current?.code || '', render: (k) => (k.current ? html`<span class="num small">${k.current.code}</span> ${statusBadge(k.current.status)}` : k.shift ? html`<span class="small ${k.eligibility.ok ? 'green' : 'muted'}">${k.eligibility.ok ? 'متاح للعروض' : k.eligibility.reasons.join('، ')}</span>` : '—') },
      { key: 'trips', label: 'الرحلات', type: 'int', sum: true },
      { key: 'earnings', label: 'أرباح مستحقة', type: 'money', sum: true },
    ],
    rows: d.couriers,
  });
  wireFilters(c, '#/couriers', { status });
}

async function courierDrawer(id) {
  const dr = drawer({ title: 'ملف المندوب', body: html`<div class="center"><div class="spinner"></div></div>` });
  const render = async () => {
    const { courier: k } = await api.get(`/api/admin/couriers/${id}`);
    const canAct = can('couriers.approve');
    let photo = '';
    if (k.photo) { try { photo = await api.fileUrl(k.photo); } catch { photo = ''; } }
    dr.setBody(html`<div class="card"><div class="row"><div class="media" style="width:72px;height:72px;border-radius:50%">${photo ? html`<img src="${photo}" alt="الصورة الشخصية">` : html`<span class="emoji">🛵</span>`}</div>
      <div class="grow"><h2>${k.name}</h2><div class="row wrap">${approvalBadge(k.approval_status)}${k.online ? html`<span class="badge green">● متصل</span>` : ''}</div></div></div>
      ${k.rejection_reason ? html`<div class="alert danger small" style="margin-top:.6rem">السبب: ${k.rejection_reason}</div>` : ''}
      ${k.devicePending ? html`<div class="alert warn small" style="margin-top:.6rem"><b>📱 طلب دخول من جهاز جديد</b> — ${fmtDateTime(k.pending_device_at)}<div class="tiny muted" dir="ltr" style="margin:.2rem 0">${k.pending_device_ua || ''}</div>
        الموافقة بتنقل الحساب للجهاز الجديد وتقفل القديم فوراً${k.shift_id ? ' (ورديته المفتوحة بتكمل في الجديد)' : ''}. لو المندوب ما طلب ده بنفسه ارفض.
        ${canAct ? html`<div class="row" style="margin-top:.5rem"><button class="btn btn-sm btn-primary" data-act="devok">✓ موافقة على الجهاز الجديد</button><button class="btn btn-sm btn-danger" data-act="devno">رفض</button></div>` : ''}</div>` : ''}
      <dl class="kv" style="margin-top:.8rem"><dt>الجهاز</dt><dd>${k.deviceBound ? html`📱 مربوط بجهاز واحد منذ ${fmtDateTime(k.device_bound_at)}` : 'غير مربوط — أول دخول يربطه'}</dd><dt>الهاتف</dt><dd class="num">${k.phone}</dd><dt>المدينة</dt><dd>${k.city}</dd><dt>المركبة</dt><dd>${VEHICLE_AR[k.vehicle_type]}</dd><dt>رقم اللوحة</dt><dd>${k.plate || '—'}</dd>
        <dt>التقييم</dt><dd>${k.rating_count ? `${(k.rating_sum / k.rating_count).toFixed(1)} ⭐ (${k.rating_count})` : '—'}</dd><dt>النقد بحوزته</dt><dd>${money(k.position.cashHeld)}</dd><dt>أرباحه المستحقة</dt><dd>${money(k.position.earningsOwed)}</dd><dt>التسجيل</dt><dd>${fmtDateTime(k.created_at)}</dd></dl></div>
      <h3 style="margin:1rem 0 .6rem">📄 المستندات</h3><div class="col">
        ${[['id_doc', '🆔 الهوية الوطنية'], ['license_doc', '📄 رخصة القيادة'], ['photo', '🤳 الصورة الشخصية']].map(([f, t]) => html`<div class="doc"><div class="thumb">${k[f] ? '📎' : '❔'}</div><div class="grow"><b>${t}</b><div class="small muted">${k[f] ? 'مرفوع' : f === 'license_doc' && k.vehicle_type === 'bicycle' ? 'غير مطلوب للدراجة الهوائية' : 'غير مرفوع'}</div></div>${k[f] ? html`<button class="btn btn-sm btn-outline" data-act="file" data-file="${k[f]}">👁 عرض</button>` : ''}</div>`)}</div>`);
    dr.setFoot(canAct ? html`${['pending', 'rejected'].includes(k.approval_status) ? html`<button class="btn btn-primary" data-act="approve">✓ اعتماد وتفعيل الحساب</button>` : ''}
      ${k.approval_status === 'pending' ? html`<button class="btn btn-danger" data-act="reject">رفض / طلب إعادة رفع</button>` : ''}
      ${k.approval_status === 'approved' ? html`<button class="btn btn-danger" data-act="suspend">إيقاف</button>` : ''}${k.approval_status === 'suspended' ? html`<button class="btn btn-success" data-act="reactivate">إعادة التفعيل</button>` : ''}
      ${can('finance.view') && k.approval_status !== 'pending' ? html`<a class="btn btn-outline" href="#/fin?tab=couriers">💰 الرصيد المالي</a>` : ''}
      <button class="btn btn-ghost" data-act="resetpw" data-uid="${k.user_id}" data-name="${k.name}">🔑 كلمة مرور مؤقتة</button>
      ${k.deviceBound ? html`<button class="btn btn-ghost" data-act="devunlink">📱 فك ربط الجهاز</button>` : ''}` : html`<span class="small muted">🔒 عرض فقط</span>`);
  };
  await render();
  const act = (path, msg, body) => busy(null, async () => { await api.post(`/api/admin/couriers/${id}/${path}`, body); toast(msg, 'success'); await render(); refreshBadges(); router.run(); });
  bindActions(dr.el, {
    file: (el) => viewFile(el.dataset.file, ''),
    approve: () => act('approve', 'تم تفعيل حساب المندوب'),
    reject: async () => { const reason = await confirmDialog({ title: 'رفض / طلب إعادة الرفع', message: 'السبب سيظهر للمندوب ليصحح المستندات.', confirmText: 'إرسال', danger: true, choices: ['صورة الهوية غير واضحة', 'رخصة القيادة منتهية', 'الصورة الشخصية غير واضحة', 'رقم اللوحة غير مطابق'], input: { label: 'السبب', required: true, min: 3 } }); if (reason) act('reject', 'تم إرسال طلب إعادة الرفع', { reason }); },
    suspend: async () => { const reason = await confirmDialog({ title: 'إيقاف المندوب', message: 'سيتم فصله فوراً من استقبال الطلبات.', confirmText: 'إيقاف', danger: true, input: { label: 'السبب', required: true, min: 3 } }); if (reason) act('suspend', 'تم الإيقاف', { reason }); },
    reactivate: () => act('reactivate', 'تم إعادة التفعيل'),
    devok: async () => { if (await confirmDialog({ title: 'نقل الحساب للجهاز الجديد؟', message: 'الجهاز القديم يتقفل فوراً وما بيستقبل عروض. اتأكد إن المندوب نفسه هو اللي طلب.', confirmText: 'موافقة' })) act('device/approve', 'تمت الموافقة — المندوب يقدر يدخل من الجهاز الجديد'); },
    devno: () => act('device/reject', 'تم رفض الجهاز الجديد'),
    devunlink: async () => { if (await confirmDialog({ title: 'فك ربط الجهاز', message: 'للتلفون الضايع أو المكسور: الجهاز الحالي يتقفل، وأول جهاز يدخل منه المندوب بعد كده يصبح جهازه.', confirmText: 'فك الربط', danger: true })) act('device/unlink', 'تم فك الربط — أول دخول يربط الجهاز الجديد'); },
    resetpw: (el) => resetPassword(Number(el.dataset.uid), el.dataset.name),
  });
}

// ---------------- Finance ----------------
async function pageFinance({ query }) {
  const c = shell('finance', 'أرباح المناديب');
  if (!can('finance.view')) return denied(c);
  const d = await api.get(`/api/admin/finance/couriers?${qs({ cityId: query.cityId, q: query.q, filter: query.filter })}`);
  const t = d.totals;
  mount(c, html`
    <div class="grid grid-4">
      <div class="stat accent"><span class="k">مستحق على المناديب (نقد)</span><span class="v">${money(t.couriersOwe)}</span></div>
      <div class="stat dark"><span class="k">مستحق للمناديب (أرباح)</span><span class="v">${money(t.platformOwes)}</span></div>
      <div class="stat"><span class="k">إجمالي النقد لدى المناديب</span><span class="v">${money(t.cashHeld)}</span></div>
      <div class="stat"><span class="k">مناديب تجاوزوا سقف النقد</span><span class="v num ${t.locked ? 'red' : ''}">${t.locked}</span></div></div>
    <div class="filters" style="margin-top:1rem"><div class="seg">${[['', 'الكل'], ['owes', 'عليهم للمنصة'], ['owed', 'لهم عند المنصة'], ['locked', '🔒 موقوفون نقدياً']].map(([k, v]) => html`<button class="${(query.filter || '') === k ? 'active' : ''}" data-act="flt" data-v="${k}">${v}</button>`)}</div>
      <input class="input search" name="q" placeholder="بحث…" value="${query.q || ''}">${cityFilter(query.cityId)}<button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>المندوب</th><th>المدينة</th><th>نقد قديم بحوزته</th><th>أرباح مستحقة</th><th>صافي المركز</th><th>سقف النقد</th><th>رحلات غير مسوّاة</th><th></th></tr></thead><tbody>
      ${d.couriers.length ? d.couriers.map((k) => html`<tr><td><b>${k.name}</b><div class="tiny muted num">${k.phone}</div></td><td>${k.city_name}</td><td>${money(k.cashHeld)}</td><td>${money(k.earningsOwed)}</td>
        <td>${k.net > 0 ? html`<span class="indicator owes">▲ المندوب مدين للمنصة ${money(k.net)}</span>` : k.net < 0 ? html`<span class="indicator owed">▼ المنصة مدينة للمندوب ${money(-k.net)}</span>` : html`<span class="indicator even">متوازن</span>`}</td>
        <td>${k.codLocked ? html`<span class="badge red">🔒 تجاوز ${money(k.cod_cap)}</span>` : html`<span class="small muted">${Math.round((k.cashHeld / Math.max(1, k.cod_cap)) * 100)}% من ${money(k.cod_cap)}</span>`}</td>
        <td class="num">${k.unsettled_trips}</td><td><div class="row">${can('finance.settle') ? html`<button class="btn btn-sm btn-primary" data-act="cstmt" data-id="${k.user_id}" data-name="${k.name}">إصدار كشف أرباح</button>` : ''}${k.cashHeld > 0 ? html`<button class="btn btn-sm btn-outline" data-act="settle" data-id="${k.user_id}">النقد القديم</button>` : ''}</div></td></tr>`)
      : html`<tr><td colspan="8"><div class="empty">لا توجد نتائج</div></td></tr>`}</tbody></table></div>`);
  wireFilters(c, '#/finance', { filter: query.filter });
  bind(c, {
    flt: (el) => { location.hash = `#/finance?${qs({ ...query, filter: el.dataset.v, settle: '' })}`; },
    settle: (el) => settleModal(Number(el.dataset.id)),
    cstmt: (el) => busy(el, async () => { const r = await api.post(`/api/admin/statements/generate-courier/${el.dataset.id}`); toast(`تم إصدار كشف أرباح ${el.dataset.name}`, 'success'); statementDrawer(r.statement.id); }),
  });
  if (query.settle) settleModal(Number(query.settle));
}

async function settleModal(courierId) {
  const d = await api.get(`/api/admin/finance/couriers/${courierId}`);
  const p = d.position;
  const owes = p.net > 0;
  const canSettle = can('finance.settle') && (p.cashHeld > 0 || p.earningsOwed > 0);
  const offsetMax = Math.min(p.cashHeld, p.earningsOwed);
  const m = modal({
    title: `تسوية رصيد: ${d.courier.name}`, wide: true,
    body: html`<div class="grid grid-3">
        <div class="stat"><span class="k">💵 نقد محصّل لدى المندوب</span><span class="v" style="font-size:1.2rem">${money(p.cashHeld)}</span></div>
        <div class="stat"><span class="k">💰 أرباح مستحقة للمندوب</span><span class="v" style="font-size:1.2rem">${money(p.earningsOwed)}</span></div>
        <div class="stat ${owes ? 'accent' : 'dark'}"><span class="k">${owes ? 'المندوب مدين للمنصة' : p.net < 0 ? 'المنصة مدينة للمندوب' : 'متوازن'}</span><span class="v" style="font-size:1.2rem">${money(Math.abs(p.net))}</span></div></div>
      ${d.codLocked ? html`<div class="alert danger" style="margin-top:.8rem">🔒 تجاوز سقف النقد (${moneyText(d.codCap)}) — الطلبات النقدية موقوفة له حتى التسوية.</div>` : ''}
      <h4 style="margin:1rem 0 .5rem">الرحلات غير المسوّاة (<span class="num">${d.trips.length}</span>)</h4>
      <div class="table-wrap" style="max-height:220px;overflow:auto;box-shadow:none;border:1px solid var(--gray-100)"><table class="table"><thead><tr><th>الطلب</th><th>المتجر</th><th>الدفع</th><th>نقد محصّل</th><th>أرباح</th><th>التاريخ</th></tr></thead><tbody>
        ${d.trips.length ? d.trips.map((t) => html`<tr><td class="num">${t.code}</td><td>${t.store_name}</td><td>${PAYMENT_AR[t.payment_method]}</td><td>${money(t.cash_collected)}</td><td class="green">${money(t.earning)}</td><td class="small muted">${fmtDateTime(t.delivered_at)}</td></tr>`) : html`<tr><td colspan="6" class="empty small">لا توجد رحلات غير مسوّاة</td></tr>`}</tbody></table></div>
      ${canSettle ? html`<h4 style="margin:1rem 0 .5rem">تنفيذ التسوية</h4><form id="sf" class="grid grid-2">
        <div class="field"><label>طريقة التسوية</label><select class="input" name="method" id="smethod">
          <option value="bank_transfer">${owes ? 'تحويل من المندوب لحساب زول فود' : 'تحويل من حساب زول فود للمندوب'}</option></select></div>
        <div class="field"><label>المبلغ (ج.س)</label><input class="input" type="number" min="1" name="amount" id="samount" data-type="number" required value="${owes ? p.cashHeld : -p.net}"></div>
        <div class="field"><label>رقم المرجع / الإيصال</label><input class="input" name="reference" dir="ltr" minlength="4" maxlength="60" placeholder="رقم العملية من تطبيق البنك" required></div>
        <div class="field"><label>ملاحظة</label><input class="input" name="note" maxlength="300"></div></form>` : html`<p class="small muted" style="margin-top:.8rem">${can('finance.settle') ? 'لا يوجد رصيد للتسوية.' : '🔒 لا تملك صلاحية تنفيذ التسويات (finance.settle).'}</p>`}
      <h4 style="margin:1rem 0 .5rem">سجل تسويات المندوب</h4>${d.settlements.length ? d.settlements.map((s) => html`<div class="sum-row small"><span>${fmtDateTime(s.created_at)} · ${METHOD_AR[s.method]} · ${s.reference || '—'} · ${s.settled_by_name}</span><b>${money(s.amount)}</b></div>`) : html`<p class="small muted">لا توجد تسويات سابقة</p>`}`,
    foot: canSettle ? html`<button class="btn btn-primary" id="sgo">تنفيذ التسوية</button><button class="btn btn-ghost" data-close>إغلاق</button>` : html`<button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
  const sm = m.el.querySelector('#smethod'), sa = m.el.querySelector('#samount');
  sm?.addEventListener('change', () => { sa.value = sm.value === 'wallet_offset' ? offsetMax : owes ? p.cashHeld : -p.net; });
  m.el.querySelector('#sgo')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#sf'); if (!f.reportValidity()) return;
    const b = formData(f);
    const ok = await confirmDialog({ title: 'تأكيد التسوية', message: `سيتم تسجيل ${moneyText(b.amount)} — ${METHOD_AR[b.method]}. لا يمكن التراجع عن القيد (سجل غير قابل للتعديل).`, confirmText: 'تأكيد' });
    if (!ok) return;
    const r = await api.post(`/api/admin/finance/couriers/${courierId}/settle`, b);
    m.close(); toast('تمت التسوية وتسجيل القيد', 'success'); refreshBadges();
    receiptModal(r.settlement.id);
    router.run();
  }));
}

async function receiptModal(id) {
  const { settlement: s, lines } = await api.get(`/api/admin/finance/settlements/${id}`);
  const ACC = { COURIER_CASH: 'نقد لدى المندوب', COURIER_PAYABLE: 'مستحقات المندوب', PLATFORM_CASH: 'صندوق المنصة', PLATFORM_BANK: 'حساب المنصة البنكي' };
  modal({
    title: `إيصال تسوية #${s.id}`,
    body: html`<div class="print-area">${brand()}<p class="tiny muted" style="margin:.4rem 0">إيصال تسوية مالية — سجل غير قابل للتعديل</p><hr>
      <dl class="kv"><dt>رقم التسوية</dt><dd class="num">#${s.id}</dd><dt>التاريخ</dt><dd>${fmtDateTime(s.created_at)}</dd><dt>المندوب</dt><dd>${s.courier_name} — <span class="num">${s.courier_phone}</span></dd>
        <dt>الاتجاه</dt><dd>${{ courier_to_platform: 'من المندوب إلى المنصة', platform_to_courier: 'من المنصة إلى المندوب', offset: 'مقاصة' }[s.direction]}</dd><dt>الطريقة</dt><dd>${METHOD_AR[s.method]}</dd><dt>المرجع</dt><dd class="num">${s.reference || '—'}</dd>
        <dt>المبلغ</dt><dd><b style="font-size:1.2rem">${money(s.amount)}</b></dd><dt>الرصيد قبل / بعد</dt><dd>${money(s.balance_before)} ← ${money(s.balance_after)}</dd><dt>نفّذها</dt><dd>${s.settled_by_name}</dd>${s.note ? html`<dt>ملاحظة</dt><dd>${s.note}</dd>` : ''}</dl>
      <h4 style="margin:.8rem 0 .4rem">القيد المحاسبي</h4><table class="table"><thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead><tbody>${lines.map((l) => html`<tr><td>${ACC[l.account] || l.account}</td><td>${l.amount > 0 ? money(l.amount) : ''}</td><td>${l.amount < 0 ? money(-l.amount) : ''}</td></tr>`)}</tbody></table></div>`,
    foot: html`<button class="btn btn-primary" data-print>🖨️ طباعة / PDF</button><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
}

async function pageSettlements({ query }) {
  const c = shell('settlements', 'سجل التسويات المالية');
  if (!can('finance.view')) return denied(c);
  const { settlements } = await api.get(`/api/admin/finance/settlements?${qs({ method: query.method })}`);
  const rows = settlements.map((s) => [s.id, s.created_at, s.courier_name, s.courier_phone, s.city_name, s.direction, s.method, s.amount, s.reference, s.settled_by_name]);
  mount(c, html`<div class="filters"><select class="input" name="method"><option value="">كل الطرق</option>${Object.entries(METHOD_AR).map(([k, v]) => html`<option value="${k}" ${query.method === k ? 'selected' : ''}>${v}</option>`)}</select><span class="grow"></span><button class="btn btn-outline btn-sm" data-act="csv">⬇️ تصدير CSV</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>التاريخ</th><th>المندوب</th><th>المدينة</th><th>الاتجاه</th><th>الطريقة</th><th>المبلغ</th><th>المرجع</th><th>بواسطة</th><th></th></tr></thead><tbody>
      ${settlements.length ? settlements.map((s) => html`<tr><td class="num">${s.id}</td><td class="small">${fmtDateTime(s.created_at)}</td><td><b>${s.courier_name}</b></td><td>${s.city_name}</td>
        <td>${s.direction === 'courier_to_platform' ? html`<span class="indicator owes">من المندوب</span>` : s.direction === 'platform_to_courier' ? html`<span class="indicator owed">للمندوب</span>` : html`<span class="indicator even">مقاصة</span>`}</td>
        <td class="small">${METHOD_AR[s.method]}</td><td><b>${money(s.amount)}</b></td><td class="num small">${s.reference || '—'}</td><td class="small">${s.settled_by_name}</td><td><button class="btn btn-sm btn-ghost" data-act="rcpt" data-id="${s.id}">🧾 إيصال</button></td></tr>`) : html`<tr><td colspan="10"><div class="empty">لا توجد تسويات</div></td></tr>`}</tbody></table></div>`);
  wireFilters(c, '#/settlements', {});
  bind(c, {
    rcpt: (el) => receiptModal(Number(el.dataset.id)),
    csv: () => {
      const head = ['id', 'date', 'courier', 'phone', 'city', 'direction', 'method', 'amount', 'reference', 'settled_by'];
      const csv = '﻿' + [head, ...rows].map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `settlements-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    },
  });
}

const SEG_AR = { restaurant: '🍽️ المطاعم', pharmacy: '💊 الصيدليات', supermarket: '🛒 السوبر ماركت', beauty: '💄 صحة وجمال', fashion: '👗 الأزياء' };
const ACC_AR = { STORE_RECEIVABLE: 'مستحقات على المتاجر', MERCHANT_PAYABLE: 'مستحقات للمتاجر (قديم)', COURIER_PAYABLE: 'أرباح مستحقة للمناديب', COURIER_CASH: 'نقد لدى المناديب (قديم)',
  PLATFORM_DELIVERY_SHARE: 'حصة زول فود من رسوم التوصيل', COMMISSION_REVENUE: 'إيراد العمولات', SERVICE_FEE_REVENUE: 'إيراد رسوم الخدمة', PROMO_EXPENSE: 'مصروف الخصومات والعروض',
  ADJUSTMENTS: 'التعديلات', PLATFORM_BANK: 'حساب زول فود البنكي', PLATFORM_CASH: 'صندوق زول فود النقدي', PLATFORM_REVENUE: 'إيراد المنصة (قديم)' };
const PMETHOD_AR = { cash_office: 'نقداً بالمكتب', bank_transfer: 'تحويل بنكي / بنكك' };
const PSTATUS = { pending_verification: html`<span class="badge amber">بانتظار التحقق</span>`, verified: html`<span class="badge green">✓ تم التحقق</span>`, rejected: html`<span class="badge red">مرفوضة</span>` };
const khDay = (iso) => new Date(iso).toLocaleDateString((document.documentElement.lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn'), { timeZone: 'Africa/Khartoum', day: 'numeric', month: 'long' });
const periodText = (s) => `${khDay(s.period_start)} ← ${khDay(new Date(new Date(s.period_end).getTime() - 1000).toISOString())}`;

async function pageFinanceSummary({ query }) {
  const c = shell('finance-summary', 'لوحة المالية');
  if (!can('finance.view')) return denied(c);
  const d = await api.get(`/api/admin/finance/summary?${qs({ from: query.from, to: query.to })}`);
  const S = Object.values(d.segments);
  const sum = (k) => S.reduce((a, x) => a + x[k], 0);
  const rows = [['orders', 'عدد الطلبات المسلّمة', true], ['sales', 'مبيعات المتاجر (يدفعها العميل للمتجر)'], ['delivery_fees', 'رسوم التوصيل'], ['courier_share', 'نصيب المناديب (حسب المسافة)'],
    ['platform_share', 'حصة زول فود من التوصيل'], ['commissions', 'العمولات'], ['service_fees', 'رسوم الخدمة'], ['tips', 'الإكراميات (للمندوب 100%)'], ['discounts', 'الخصومات والعروض']];
  mount(c, html`
    <div class="alert info" style="margin-bottom:1rem">💡 العميل يدفع المبلغ كاملاً للمتجر مباشرة. زول فود لا تستلم أموال العملاء؛ المتجر يحوّل لزول فود رسوم التوصيل والخدمة والعمولة عبر كشف التسوية اليومي، وزول فود تدفع للمندوب نصيبه من رسوم التوصيل حسب المسافة.</div>
    <div class="filters"><label class="small">من</label><input class="input" type="date" name="from" value="${(d.from || '').slice(0, 10)}"><label class="small">إلى</label><input class="input" type="date" name="to" value="${(d.to || '').slice(0, 10)}"><button class="btn btn-dark btn-sm" data-go>عرض</button><span class="small muted">الافتراضي: الأسبوع الحالي (سبت ← جمعة)</span></div>
    <div class="grid grid-4">
      <a class="stat accent" href="#/statements"><span class="k">مستحق على المتاجر لزول فود</span><span class="v">${money(d.outstanding.storesOweTawseela)}</span></a>
      <div class="stat"><span class="k">مستحق من زول فود للمتاجر</span><span class="v">${money(d.outstanding.tawseelaOwesStores)}</span></div>
      <a class="stat dark" href="#/finance"><span class="k">أرباح مستحقة للمناديب</span><span class="v">${money(d.outstanding.courierEarningsOwed)}</span></a>
      <a class="stat" href="#/statements?status=awaiting_confirmation"><span class="k">دفعات بانتظار التحقق</span><span class="v"><span class="num">${d.pendingVerification.n}</span> · ${money(d.pendingVerification.s)}</span></a></div>
    <div class="table-wrap" style="margin-top:1rem"><table class="table"><thead><tr><th>البند</th>${Object.keys(d.segments).map((k) => html`<th>${SEG_AR[k]}</th>`)}<th>الإجمالي</th></tr></thead><tbody>
      ${rows.map(([k, t, n]) => html`<tr><td>${t}</td>${S.map((x) => html`<td>${n ? html`<span class="num">${x[k]}</span>` : money(x[k])}</td>`)}<td><b>${n ? html`<span class="num">${sum(k)}</span>` : money(sum(k))}</b></td></tr>`)}
      <tr><td><b>صافي إيراد زول فود</b><div class="tiny muted">حصة التوصيل + العمولات + رسوم الخدمة − الخصومات</div></td>${S.map((x) => html`<td><b>${money(x.platform_share + x.commissions + x.service_fees - x.discounts)}</b></td>`)}<td><b class="orange">${money(sum('platform_share') + sum('commissions') + sum('service_fees') - sum('discounts'))}</b></td></tr>
    </tbody></table></div>
    <div class="grid grid-3" style="margin-top:1rem">
      <div class="stat"><span class="k">دفعات متحقق منها من المتاجر</span><span class="v">${money(d.payments.fromStores)}</span></div>
      <div class="stat"><span class="k">دفعات متحقق منها للمتاجر</span><span class="v">${money(d.payments.toStores)}</span></div>
      <div class="stat"><span class="k">دفعات متحقق منها للمناديب</span><span class="v">${money(d.payments.toCouriers)}</span></div></div>
    ${d.needsReview ? html`<a class="alert warn" style="margin-top:1rem;display:block" href="#/review">⚠️ يوجد <b class="num">${d.needsReview}</b> طلب ملغي أو متعثّر بحاجة لمراجعة مالية ←</a>` : ''}`);
  wireFilters(c, '#/finance-summary', {});
}

async function pageStatements({ query }) {
  const c = shell('statements', 'كشوف التسوية');
  if (!can('finance.view')) return denied(c);
  const party = query.party ?? 'store';
  const d = await api.get(`/api/admin/statements?${qs({ party, status: query.status })}`);
  const settle = can('finance.settle');
  mount(c, html`
    <div class="tabs">${[['store', '🏪 كشوف المتاجر'], ['courier', '🛵 كشوف أرباح المناديب']].map(([k, t]) => html`<a href="#/statements?${qs({ party: k })}" class="${party === k ? 'active' : ''}">${t}</a>`)}</div>
    <div class="filters"><select class="input" name="status"><option value="">كل الحالات</option>${Object.entries(d.statusAr).map(([k, v]) => html`<option value="${k}" ${query.status === k ? 'selected' : ''}>${v} (${d.counts[k] || 0})</option>`)}</select><button class="btn btn-dark btn-sm" data-go>تصفية</button><span class="grow"></span>
      ${settle && party === 'store' ? html`<button class="btn btn-primary btn-sm" data-act="gen" data-w="last">إصدار كشوف الأسبوع الماضي</button><button class="btn btn-outline btn-sm" data-act="gen" data-w="current">كشوف الأسبوع الحالي حتى الآن</button>` : ''}</div>
    <p class="small muted" style="margin-bottom:.6rem">تُصدر كشوف المتاجر تلقائياً عند إقفال اليوم بتوقيت الخرطوم. زرّا الأسبوع للإصدار اليدوي عند الحاجة فقط.</p>
    <div id="st-grid"></div>`);
  xtable(c.querySelector('#st-grid'), {
    filename: party === 'store' ? 'tawseela-store-statements' : 'tawseela-courier-statements', sort: { key: 'id', dir: -1 },
    empty: `لا توجد كشوف${settle && party === 'store' ? ' — اضغط «إصدار كشوف الأسبوع الماضي»' : ''}`,
    columns: [
      { key: 'id', label: '#', type: 'int' },
      { key: 'party_name', label: party === 'store' ? 'المتجر' : 'المندوب', render: (s) => html`<span class="row" style="gap:.4rem;flex-wrap:nowrap">${s.party_logo ? logo(s.party_logo, 'logo xs') : ''}<b>${s.party_name}</b></span>${s.segment ? html`<div class="tiny muted">${SEG_AR[s.segment] || ''}</div>` : ''}` },
      { key: 'period_start', label: 'الفترة', render: (s) => html`<span class="small">${periodText(s)}</span>`, value: (s) => `${khDay(s.period_start)} - ${khDay(s.period_end)}` },
      { key: 'orders_count', label: 'الطلبات', type: 'int', sum: true },
      { key: 'closing_balance', label: party === 'store' ? 'المستحق (+ على المتجر)' : 'الأرباح', type: 'money', sum: true },
      { key: 'verified_paid', label: 'المسدَّد', type: 'money', sum: true, blankZero: true },
      { key: 'remaining', label: 'المتبقي', type: 'money', sum: true, cls: 'bold', render: (s) => html`${money(s.remaining)}${s.pending_payments ? html`<div class="tiny amber">بانتظار تحقق ${money(s.pending_payments)}</div>` : ''}` },
      { key: 'status_ar', label: 'الحالة', render: (s) => statementBadge(s.status), value: (s) => s.status_ar },
    ],
    rows: d.statements, onRow: (s) => statementDrawer(s.id),
  });
  wireFilters(c, '#/statements', { party });
  bind(c, {
    open: (el) => statementDrawer(Number(el.dataset.id)),
    gen: (el) => busy(el, async () => { const r = await api.post('/api/admin/statements/generate-weekly', { week: el.dataset.w }); toast(r.count ? `تم إصدار ${r.count} كشف` : 'لا توجد طلبات جديدة تحتاج كشفاً', r.count ? 'success' : 'info'); router.run(); }),
  });
  if (query.open) statementDrawer(Number(query.open));
}

async function statementDrawer(id) {
  const { statement: s, orders, adjustments } = await api.get(`/api/admin/statements/${id}`);
  const settle = can('finance.settle'), isStore = s.party_type === 'store';
  const toPlat = s.direction === 'to_platform';
  const canPay = settle && ['approved', 'partially_settled'].includes(s.status) && Math.abs(s.remaining) > s.pending_payments; // works for both directions
  const dr = drawer({
    title: `كشف #${s.id} — ${s.party_name}`,
    body: html`<div class="row" style="justify-content:space-between;margin-bottom:.6rem">${statementBadge(s.status)}<span class="small muted">${periodText(s)}</span></div>
      ${s.status === 'disputed' ? html`<div class="alert danger" style="margin-bottom:.6rem">اعتراض المتجر: ${s.dispute_reason}</div>` : ''}
      ${s.cancel_reason ? html`<div class="alert warn" style="margin-bottom:.6rem">سبب الإلغاء: ${s.cancel_reason}</div>` : ''}
      <div class="card"><dl class="kv">
        <dt>الطلبات المسلّمة</dt><dd class="num">${s.orders_count}</dd>
        ${isStore ? html`<dt>قيمة الطلبات (استلمها المتجر)</dt><dd>${money(s.orders_value)}</dd>
          <dt>ملغاة / متعثّرة</dt><dd class="num">${s.cancelled_count} / ${s.failed_count}</dd>
          <dt>رسوم التوصيل</dt><dd>${money(s.delivery_fees)}</dd><dt>رسوم الخدمة</dt><dd>${money(s.service_fees)}</dd><dt>العمولات</dt><dd>${money(s.commissions)}</dd>${s.ad_fees ? html`<dt>رسوم الإعلانات (ادفع على النتيجة)</dt><dd>${money(s.ad_fees)}</dd>` : ''}
          <dt>الإكراميات</dt><dd>${money(s.tips)}</dd><dt>خصومات تتحملها زول فود</dt><dd>− ${money(s.discounts)}</dd>` : html`<dt>نصيب رسوم التوصيل</dt><dd>${money(s.delivery_fees)}</dd><dt>الإكراميات</dt><dd>${money(s.tips)}</dd>`}
        <dt>التعديلات</dt><dd>${money(s.adjustments_total)}</dd>
        ${s.previous_balance ? html`<dt>أرصدة سابقة (للعلم)</dt><dd class="muted">${money(s.previous_balance)}</dd>` : ''}
        <dt>${isStore ? (toPlat ? 'المستحق على المتجر لزول فود' : 'المستحق من زول فود للمتجر') : 'المستحق للمندوب'}</dt><dd><b style="font-size:1.15rem">${money(Math.abs(s.closing_balance))}</b></dd>
        <dt>مدفوع ومتحقق منه</dt><dd class="green">${money(s.verified_paid)}</dd><dt>المتبقي</dt><dd><b class="orange">${money(Math.abs(s.remaining))}</b> <span class="tiny muted">${s.direction === "to_platform" ? "يُحصَّل لزول فود" : "تصرفه زول فود"}</span></dd>
        ${s.party_confirmed_at ? html`<dt>أكّده المتجر</dt><dd>${fmtDateTime(s.party_confirmed_at)}</dd>` : ''}${s.approved_at ? html`<dt>اعتُمد</dt><dd>${fmtDateTime(s.approved_at)}</dd>` : ''}</dl></div>
      <h4 style="margin:1rem 0 .4rem">الدفعات</h4>
      ${s.payments.length ? s.payments.map((p) => html`<div class="card" style="padding:.6rem;margin-bottom:.4rem"><div class="row" style="justify-content:space-between"><b>${money(p.amount)}</b>${PSTATUS[p.status]}</div>
        <div class="tiny muted">${PMETHOD_AR[p.method]} · مرجع <span class="num">${p.reference || '—'}</span> · سجّلها ${p.recorded_by_name} ${fmtDateTime(p.recorded_at)}${p.verified_by_name ? ` · ${p.status === 'verified' ? 'تحقق' : 'رفض'}: ${p.verified_by_name}` : ''}</div>
        ${settle && p.status === 'pending_verification' ? html`<div class="row" style="margin-top:.4rem"><button class="btn btn-sm btn-success" data-act="verify" data-id="${p.id}" data-ok="1">✓ تم استلام المبلغ</button><button class="btn btn-sm btn-outline" data-act="verify" data-id="${p.id}" data-ok="0" data-kind="not_received">⏳ لم يتم استلام المبلغ</button><button class="btn btn-sm btn-danger" data-act="verify" data-id="${p.id}" data-ok="0" data-kind="rejected">✕ رفض</button></div>` : ''}
        ${p.receipt || p.invoice ? html`<div class="row wrap" style="gap:.35rem;margin-top:.4rem">${p.receipt ? html`<button class="btn btn-sm btn-outline" data-act="pfile" data-file="${p.receipt}">📸 إشعار الدفع</button>` : ''}${p.invoice ? html`<button class="btn btn-sm btn-outline" data-act="pfile" data-file="${p.invoice}">🧾 الفاتورة</button>` : ''}</div>` : ''}
        ${p.status === 'rejected' && p.reject_kind ? html`<div class="tiny red" style="margin-top:.3rem">${p.reject_kind === 'not_received' ? 'لم يتم استلام المبلغ' : 'مرفوضة'}${p.reject_note ? ` — ${p.reject_note}` : ''}</div>` : ''}</div>`) : html`<p class="small muted">لا توجد دفعات بعد</p>`}
      ${canPay ? html`<h4 style="margin:1rem 0 .4rem">تسجيل دفعة ${toPlat ? 'من المتجر' : isStore ? 'للمتجر' : 'للمندوب'}</h4><form id="pf" class="grid grid-2">
        <div class="field"><label>المبلغ</label><input class="input" type="number" min="1" max="${Math.abs(s.remaining) - s.pending_payments}" name="amount" data-type="number" value="${Math.abs(s.remaining) - s.pending_payments}" required></div>
        <div class="field"><label>الطريقة</label><select class="input" name="method"><option value="bank_transfer">تحويل عبر حساب زول فود البنكي</option></select></div>
        <div class="field"><label>رقم المرجع / الإيصال</label><input class="input" name="reference" dir="ltr" minlength="4" maxlength="60" placeholder="رقم العملية من تطبيق البنك" required></div>
        <div class="field"><label>ملاحظة</label><input class="input" name="note" maxlength="300"></div>
        <p class="tiny muted" style="grid-column:1/-1">تُسجَّل الدفعة «بانتظار التحقق» ولا تُعتبر مكتملة ولا تدخل القيود إلا بعد التحقق من وصول المبلغ فعلياً.</p></form>` : ''}
      <h4 style="margin:1rem 0 .4rem">الطلبات المشمولة (${orders.length})</h4>
      <div class="table-wrap" style="max-height:260px;overflow:auto;box-shadow:none;border:1px solid var(--gray-100)"><table class="table"><thead><tr><th>الطلب</th>${isStore ? html`<th>المنتجات</th><th>التوصيل</th><th>العمولة</th><th>خدمة</th>` : html`<th>رسوم التوصيل</th><th>نصيبه</th><th>إكرامية</th>`}<th>التاريخ</th></tr></thead><tbody>
        ${orders.map((o) => html`<tr><td class="num">${o.code}</td>${isStore ? html`<td>${money(o.subtotal)}</td><td>${money(o.courier_fee)}</td><td>${money(o.commission_amount)}</td><td>${money(o.service_fee)}</td>` : html`<td>${money(o.courier_fee)}</td><td class="green">${money(o.courier_share)}</td><td>${money(o.tip)}</td>`}<td class="tiny muted">${fmtDateTime(o.delivered_at)}</td></tr>`)}</tbody></table></div>
      ${adjustments.length ? html`<h4 style="margin:1rem 0 .4rem">التعديلات</h4>${adjustments.map((a) => html`<div class="sum-row small"><span>${a.reason}</span><b>${money(a.amount)}</b></div>`)}` : ''}`,
    foot: html`${settle && isStore && ['pending_review', 'disputed'].includes(s.status) ? html`<button class="btn btn-primary" data-act="send">📤 إرسال للمتجر للتأكيد</button>` : ''}
      ${settle && (isStore ? ['awaiting_confirmation', 'pending_review', 'disputed'] : ['pending_review']).includes(s.status) ? html`<button class="btn ${!isStore || s.party_confirmed_at ? 'btn-primary' : 'btn-outline'}" data-act="approve">اعتماد الكشف</button>` : ''}
      ${canPay ? html`<button class="btn btn-dark" data-act="pay">تسجيل الدفعة</button>` : ''}
      ${settle && ['pending_review', 'awaiting_confirmation', 'disputed'].includes(s.status) ? html`<button class="btn btn-ghost red" data-act="cancel">إلغاء الكشف</button>` : ''}
      <button class="btn btn-ghost" data-print>🖨️</button>`,
  });
  const reopen = () => { dr.close?.(); refreshBadges(); router.run(); };
  bindActions(dr.el, {
    send: (el) => busy(el, async () => { await api.post(`/api/admin/statements/${id}/send`); toast('أُرسل الكشف للمتجر', 'success'); reopen(); }),
    approve: async (el) => {
      let overrideReason;
      if (isStore && !s.party_confirmed_at) {
        overrideReason = await promptText('اعتماد بدون تأكيد المتجر', 'المتجر لم يؤكد الكشف بعد. اكتب سبب الاعتماد الإداري (سيُسجَّل في سجل التدقيق):');
        if (!overrideReason) return;
      } else if (!(await confirmDialog({ title: 'اعتماد الكشف', message: 'بعد الاعتماد يُقفل الكشف ولا يمكن تعديله؛ أي تصحيح يتم عبر تعديل مالي في الكشف التالي.', confirmText: 'اعتماد' }))) return;
      busy(el, async () => { await api.post(`/api/admin/statements/${id}/approve`, { overrideReason }); toast('تم اعتماد الكشف', 'success'); reopen(); });
    },
    cancel: async () => {
      const reason = await promptText('إلغاء الكشف', 'سبب الإلغاء (تُعاد الطلبات لتدخل في كشف جديد):');
      if (reason) { await api.post(`/api/admin/statements/${id}/cancel`, { reason }); toast('أُلغي الكشف', 'success'); reopen(); }
    },
    pay: (el) => busy(el, async () => {
      const f = dr.el.querySelector('#pf'); if (!f.reportValidity()) return;
      const b = formData(f);
      if (b.method === 'bank_transfer' && !b.reference) { toast('رقم المرجع إلزامي للتحويل البنكي', 'error'); return; }
      await api.post(`/api/admin/statements/${id}/payments`, b); toast('سُجّلت الدفعة — بانتظار التحقق', 'success'); dr.close?.(); statementDrawer(id);
    }),
    pfile: (el) => viewFile(el.dataset.file, /\.pdf$/i.test(el.dataset.file) ? 'application/pdf' : 'image/*'),
    verify: async (el) => {
      const ok = el.dataset.ok === '1';
      const kind = el.dataset.kind || 'not_received';
      let note = '';
      if (ok) { if (!(await confirmDialog({ title: 'تأكيد استلام المبلغ', message: 'أؤكد أن المبلغ وصل فعلياً إلى حساب زول فود/الصندوق. سيُسجَّل القيد ولا يمكن التراجع.', confirmText: 'نعم، تم الاستلام' }))) return; }
      else {
        note = await confirmDialog({ title: kind === 'rejected' ? 'رفض الدفعة' : 'لم يتم استلام المبلغ', message: kind === 'rejected' ? 'استخدمه عند خطأ في المبلغ أو إيصال غير صحيح. يصل السبب للمنشأة.' : 'المبلغ لم يظهر في حساب زول فود. ستُبلَّغ المنشأة لتتأكد وتعيد الإرسال.', confirmText: 'إرسال', danger: kind === 'rejected', input: { label: kind === 'rejected' ? 'سبب الرفض' : 'ملاحظة (اختياري)', required: kind === 'rejected', min: 3 } });
        if (note === false) return;
      }
      busy(el, async () => { await api.post(`/api/admin/payments/${el.dataset.id}/verify`, { approve: ok, ...(ok ? {} : { kind, note: note || '' }) }); toast(ok ? 'تم تأكيد الاستلام وتسجيل القيد' : kind === 'rejected' ? 'رُفضت الدفعة' : 'تم: لم يتم استلام المبلغ', 'success'); dr.close?.(); refreshBadges(); statementDrawer(id); });
    },
  });
}

function promptText(title, message) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({ title, body: html`<p class="small" style="margin-bottom:.5rem">${message}</p><textarea class="input" id="pt" rows="3" maxlength="300"></textarea>`,
      foot: html`<button class="btn btn-primary" id="pok">تأكيد</button><button class="btn btn-ghost" data-close>إلغاء</button>`, onClose: () => { if (!done) resolve(null); } });
    m.el.querySelector('#pok').addEventListener('click', () => {
      const v = m.el.querySelector('#pt').value.trim();
      if (v.length < 3) { toast('اكتب سبباً واضحاً (3 أحرف على الأقل)', 'error'); return; }
      done = true; resolve(v); m.close();
    });
  });
}

async function pageReview() {
  const c = shell('review', 'مراجعة الإلغاءات والتعثّر');
  if (!can('orders.view')) return denied(c);
  const { orders } = await api.get('/api/admin/orders-review');
  mount(c, html`<p class="small muted" style="margin-bottom:.8rem">طلبات أُلغيت بعد قبول المتجر أو تعثّر توصيلها. راجع كل حالة: إن احتاجت تصحيحاً مالياً (تعويض المتجر أو المندوب) أضف تعديلاً، وإلا علّمها «تمت المراجعة».</p>
    <div class="table-wrap"><table class="table"><thead><tr><th>الطلب</th><th>المتجر</th><th>الحالة</th><th>المرحلة</th><th>السبب</th><th>القيمة</th><th></th></tr></thead><tbody>
    ${orders.length ? orders.map((o) => html`<tr><td class="num click" data-act="order" data-id="${o.id}"><b>${o.code}</b></td><td>${o.store_name}</td><td>${statusBadge(o.status)}</td><td class="small">${CANCEL_STAGE_AR[o.cancel_stage] || '—'}${o.cancelled_by ? html`<div class="tiny muted">بواسطة ${o.cancelled_by}</div>` : ''}</td>
      <td class="small">${o.cancel_reason || o.failure_reason || (o.delivered_off_reason ? `📍 تسليم على بُعد ${o.delivered_off_km} كم: ${o.delivered_off_reason}` : '—')}</td><td>${money(o.total)}</td>
      <td><div class="row">${can('orders.intervene') ? html`<button class="btn btn-sm btn-outline" data-act="ok" data-id="${o.id}">تمت المراجعة</button>` : ''}${can('finance.settle') ? html`<button class="btn btn-sm btn-primary" data-act="adj" data-code="${o.code}" data-store="${o.store_id}" data-courier="${o.courier_id || ''}">تعديل مالي</button>` : ''}</div></td></tr>`)
      : html`<tr><td colspan="7"><div class="empty"><div class="big">✅</div>لا توجد طلبات بانتظار المراجعة</div></td></tr>`}</tbody></table></div>`);
  bind(c, {
    order: (el) => orderDrawer(Number(el.dataset.id)),
    ok: async (el) => { const note = await promptText('تمت المراجعة', 'ملاحظة المراجعة (مثال: لا يلزم تعويض):'); if (note) { await api.post(`/api/admin/orders/${el.dataset.id}/reviewed`, { note }); toast('تم', 'success'); refreshBadges(); router.run(); } },
    adj: (el) => adjustmentForm({ orderCode: el.dataset.code, storeId: el.dataset.store, courierId: el.dataset.courier }),
  });
}

async function adjustmentForm(pre = {}) {
  const [{ merchants }, { couriers }] = await Promise.all([api.get('/api/admin/merchants?status=approved'), api.get('/api/admin/couriers?status=approved')]);
  const m = modal({
    title: 'تعديل مالي جديد',
    body: html`<form id="af" class="grid grid-2">
      <div class="field"><label>الطرف</label><select class="input" name="partyType" id="apt"><option value="store">متجر</option><option value="courier" ${pre.courierId && !pre.storeId ? 'selected' : ''}>مندوب</option></select></div>
      <div class="field" id="as"><label>المتجر</label><select class="input" name="storeId">${merchants.map((s) => html`<option value="${s.id}" ${String(pre.storeId) === String(s.id) ? 'selected' : ''}>${s.name}</option>`)}</select></div>
      <div class="field" id="ac" style="display:none"><label>المندوب</label><select class="input" name="courierId">${couriers.map((k) => html`<option value="${k.user_id}" ${String(pre.courierId) === String(k.user_id) ? 'selected' : ''}>${k.name}</option>`)}</select></div>
      <div class="field"><label>رقم الطلب (اختياري)</label><input class="input" name="orderCode" dir="ltr" value="${pre.orderCode || ''}" maxlength="20"></div>
      <div class="field" style="grid-column:1/-1"><label>المبلغ (ج.س)</label><input class="input" type="number" name="amount" data-type="number" required>
        <span class="hint" id="ahint"></span></div>
      <div class="field" style="grid-column:1/-1"><label>السبب (إلزامي)</label><textarea class="input" name="reason" minlength="5" maxlength="300" required rows="2"></textarea></div></form>
      <p class="tiny muted">التعديلات لا تغيّر السجلات الأصلية؛ تُسجَّل كقيد مستقل وتظهر في الكشف القادم للطرف.</p>`,
    foot: html`<button class="btn btn-primary" id="ago">حفظ التعديل</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const pt = m.el.querySelector('#apt');
  const sync = () => {
    const st = pt.value === 'store';
    m.el.querySelector('#as').style.display = st ? '' : 'none'; m.el.querySelector('#ac').style.display = st ? 'none' : '';
    m.el.querySelector('#ahint').textContent = st ? 'موجب = يزيد ما على المتجر لزول فود · سالب = تعويض للمتجر (يقلل ما عليه)' : 'موجب = يزيد أرباح المندوب المستحقة · سالب = خصم من أرباحه';
  };
  pt.addEventListener('change', sync); sync();
  m.el.querySelector('#ago').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#af'); if (!f.reportValidity()) return;
    const b = formData(f);
    const body = { partyType: b.partyType, partyId: Number(b.partyType === 'store' ? b.storeId : b.courierId), amount: b.amount, reason: b.reason, ...(b.orderCode ? { orderCode: b.orderCode } : {}) };
    if (!(await confirmDialog({ title: 'تأكيد التعديل', message: `${moneyText(body.amount)} — ${body.reason}`, confirmText: 'حفظ' }))) return;
    const r = await api.post('/api/admin/adjustments', body); m.close(); toast(r.requested ? 'أُرسل الطلب للمدير العام للموافقة' : 'سُجّل التعديل', 'success'); refreshBadges(); router.run();
  }));
}

async function pageAdjustments() {
  const c = shell('adjustments', 'التعديلات المالية', can('finance.settle') ? html`<button class="btn btn-primary btn-sm" data-act="new">+ تعديل جديد</button>` : '');
  if (!can('finance.view')) return denied(c);
  const { adjustments, requests = [] } = await api.get('/api/admin/adjustments');
  const owner = isGM();
  const RQ = { pending: ['amber', 'بانتظار المدير'], approved: ['green', 'وافق المدير'], rejected: ['red', 'رفض المدير'] };
  mount(c, html`<div class="alert info small">🔒 أي تعديل يغيّر رصيد متجر أو مندوب يحتاج موافقة المدير العام — طلبات الموظفين تظهر هنا حتى يبت فيها.</div>
    ${requests.length ? html`<h3 style="margin:1rem 0 .5rem">طلبات التعديل</h3><div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>الطرف</th><th>الطلب</th><th>المبلغ</th><th>السبب</th><th>طلبها</th><th>الحالة</th><th></th></tr></thead><tbody>
      ${requests.map((r) => html`<tr><td class="num">${r.id}</td><td>${r.party_type === 'store' ? '🏪' : '🛵'} ${r.party_name}</td><td class="num small">${r.order_code || '—'}</td><td><b class="${r.amount < 0 ? 'red' : ''}">${money(r.amount)}</b></td><td class="small">${r.reason}</td>
        <td class="small">${r.requested_by_name}<div class="tiny muted">${fmtDateTime(r.created_at)}</div></td><td><span class="badge ${RQ[r.status][0]}">${RQ[r.status][1]}</span>${r.decision_note ? html`<div class="tiny muted">${r.decision_note}</div>` : ''}</td>
        <td>${owner && r.status === 'pending' ? html`<div class="row" style="gap:.3rem"><button class="btn btn-success btn-xs" data-act="rqok" data-id="${r.id}">✓ موافقة</button><button class="btn btn-danger btn-xs" data-act="rqno" data-id="${r.id}">رفض</button></div>` : ''}</td></tr>`)}</tbody></table></div>
      <h3 style="margin:1rem 0 .5rem">التعديلات المسجّلة</h3>` : ''}
    <div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>التاريخ</th><th>الطرف</th><th>الطلب</th><th>المبلغ</th><th>السبب</th><th>الكشف</th><th>بواسطة</th></tr></thead><tbody>
    ${adjustments.length ? adjustments.map((a) => html`<tr><td class="num">${a.id}</td><td class="small">${fmtDateTime(a.created_at)}</td><td>${a.party_type === 'store' ? '🏪' : '🛵'} ${a.party_name}</td><td class="num small">${a.order_code || '—'}</td>
      <td><b class="${a.amount < 0 ? 'red' : ''}">${money(a.amount)}</b></td><td class="small">${a.reason}</td><td>${a.statement_id ? html`<a class="orange" href="#/statements?open=${a.statement_id}">#${a.statement_id}</a>` : html`<span class="badge amber">الكشف القادم</span>`}</td><td class="small">${a.created_by_name}</td></tr>`)
    : html`<tr><td colspan="8"><div class="empty">لا توجد تعديلات</div></td></tr>`}</tbody></table></div>`);
  const decide = async (id, approve) => {
    const note = await confirmDialog({ title: approve ? 'الموافقة على التعديل' : 'رفض التعديل', message: approve ? 'سيُسجَّل قيد مستقل ويظهر في الكشف القادم للطرف.' : 'يصل الرفض للموظف الذي طلبه.', confirmText: approve ? 'موافقة' : 'رفض', danger: !approve, input: { label: 'ملاحظة (اختياري)', required: false } });
    if (note === false) return;
    try { await api.post(`/api/admin/adjustment-requests/${id}/decide`, { approve, note: note || '' }); toast(approve ? 'تم تسجيل التعديل' : 'تم الرفض', 'success'); refreshBadges(); router.run(); } catch (e) { errorToast(e); }
  };
  bindActions(c.parentElement, { new: () => adjustmentForm(), rqok: (el) => decide(Number(el.dataset.id), true), rqno: (el) => decide(Number(el.dataset.id), false) }, { signal: routeCtl.signal });
}

// «الدرع المالي»: every attempt to reuse/fake a transfer or receipt, who is blocked, and the owner's decision.
/** After a rejection: was it an attempt to cheat (fake receipt / made-up transfer)? Then the person gets a ⛔ strike. */
const askFake = (who) => confirmDialog({ title: 'هل هي محاولة تزوير؟', message: `لو الإيصال مزيف أو رقم العملية مش حقيقي اضغط «نعم، مزيف»: يُسجَّل ⛔ تحذير على ${who} ويُحجب الحساب لو تكرر. لو المبلغ بس ما وصل لسه، اضغط «لا».`, confirmText: 'نعم، مزيف', cancelText: 'لا', danger: true }).then((x) => x === true);

async function pageFraud() {
  const c = shell('fraud', '⛔ الدرع المالي');
  if (!can('finance.view') && !can('orders.view')) return denied(c);
  const d = await api.get('/api/admin/fraud');
  const owner = isGM();
  const ROLE = { customer: '👤 عميل', merchant: '🏪 متجر', courier: '🛵 مندوب' };
  mount(c, html`<div class="card"><p class="small">كل رقم تحويل وكل صورة إيصال تُستخدم <b>مرة واحدة</b> في كل التطبيق. أي محاولة تكرار أو تزوير ترسل للشخص ⛔ تحذيراً وتصلكم فوراً.
      بعد <b class="num">${d.config.blockAfter}</b> محاولات خلال <b class="num">${d.config.windowDays}</b> يوم يُحجب الحساب تلقائياً: لا يقدر يطلب أو يدفع أو يستلم طلبات، ويقدر فقط يتواصل مع الإدارة — وتصلكم ⛔ تنبيه لما يكتب. فك الحجب للمدير العام فقط.</p>
      ${owner ? html`<form id="fcfg" class="row wrap" style="gap:.5rem;margin-top:.6rem"><label class="small">الحجب بعد <input class="input" style="width:5rem" type="number" min="1" max="20" name="blockAfter" value="${d.config.blockAfter}"> محاولات</label><label class="small">خلال <input class="input" style="width:5rem" type="number" min="1" max="365" name="windowDays" value="${d.config.windowDays}"> يوم</label><button class="btn btn-outline btn-sm">حفظ</button></form>` : ''}</div>
    <h3 style="margin:1rem 0 .5rem">الأشخاص</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>الشخص</th><th>الحالة</th><th>المحاولات</th><th>آخر محاولة</th><th></th></tr></thead><tbody>
      ${d.people.length ? d.people.map((p) => html`<tr><td><b>${p.name}</b> <span class="tiny muted">${ROLE[p.role] || p.role}</span><div class="tiny muted num" dir="ltr">${p.phone}</div></td>
        <td>${p.fraud_blocked_at ? html`<span class="badge red">⛔ محجوب منذ ${fmtDateTime(p.fraud_blocked_at)}</span><div class="tiny muted">${p.fraud_block_reason || ''}</div>${p.fraud_contact_alert_at ? html`<div class="tiny red">تواصل مع الإدارة ${fmtDateTime(p.fraud_contact_alert_at)}</div>` : ''}` : html`<span class="badge amber">تحذير</span>`}</td>
        <td class="num">${p.recent} <span class="tiny muted">(الكل ${p.total})</span></td><td class="small">${fmtDateTime(p.last_at)}</td>
        <td>${owner && p.fraud_blocked_at ? html`<button class="btn btn-sm btn-outline" data-act="unblock" data-id="${p.id}" data-name="${p.name}">فك الحجب</button>` : ''}</td></tr>`)
      : html`<tr><td colspan="5"><div class="empty">ما في أي محاولة تلاعب ✅</div></td></tr>`}</tbody></table></div>
    <h3 style="margin:1rem 0 .5rem">سجل المحاولات</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>الشخص</th><th>النوع</th><th>التفاصيل</th><th>بلّغ</th></tr></thead><tbody>
      ${d.events.length ? d.events.map((e) => html`<tr><td class="small">${fmtDateTime(e.created_at)}</td><td>${e.name} <span class="tiny muted num" dir="ltr">${e.phone}</span></td><td><span class="badge red">${e.kindAr}</span></td><td class="small">${e.detail || '—'}</td><td class="small">${e.reported_by_name || 'النظام'}</td></tr>`)
      : html`<tr><td colspan="5"><div class="empty">السجل فارغ</div></td></tr>`}</tbody></table></div>`);
  $('#fcfg', c)?.addEventListener('submit', (e) => { e.preventDefault(); const b = formData(e.target); busy(e.target.querySelector('button'), async () => { await api.put('/api/admin/fraud/config', { blockAfter: Number(b.blockAfter), windowDays: Number(b.windowDays) }); toast('تم الحفظ', 'success'); router.run(); }); });
  bindActions(c.parentElement, {
    unblock: async (el) => {
      const note = await confirmDialog({ title: `فك حجب ${el.dataset.name}`, message: 'السجل يبقى كما هو. أي محاولة جديدة تُحسب من الآن.', confirmText: 'فك الحجب', input: { label: 'سبب فك الحجب (يُحفظ في السجل)', required: true, min: 5 } });
      if (!note) return;
      try { await api.post(`/api/admin/fraud/${el.dataset.id}/unblock`, { note }); toast('تم فك الحجب', 'success'); refreshBadges(); router.run(); } catch (e) { errorToast(e); }
    },
  }, { signal: routeCtl.signal });
}

async function pageLedger({ query }) {
  const c = shell('ledger', 'دفتر الأستاذ');
  if (!can('finance.view')) return denied(c);
  const d = await api.get(`/api/admin/finance/ledger?${qs({ account: query.account, segment: query.segment })}`);
  mount(c, html`<p class="small muted" style="margin-bottom:.6rem">قيود مزدوجة غير قابلة للتعديل. الرصيد الموجب = مدين.</p>
    <div class="grid grid-4" style="margin-bottom:1rem">${d.accounts.map((a) => html`<a class="stat ${query.account === a.account ? 'accent' : ''}" href="#/ledger?${qs({ ...query, account: query.account === a.account ? '' : a.account })}"><span class="k">${ACC_AR[a.account] || a.account}</span><span class="v">${money(a.balance)}</span><span class="tiny muted num">${a.lines} قيد</span></a>`)}</div>
    <div class="filters"><select class="input" name="segment"><option value="">كل الفئات</option>${Object.entries(SEG_AR).map(([k, v]) => html`<option value="${k}" ${query.segment === k ? 'selected' : ''}>${v}</option>`)}</select><button class="btn btn-dark btn-sm" data-go>تصفية</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>القيد</th><th>التاريخ</th><th>الحساب</th><th>الطرف</th><th>مدين</th><th>دائن</th><th>البيان</th></tr></thead><tbody>
    ${d.lines.length ? d.lines.map((l) => html`<tr><td class="num">${l.journal_id}</td><td class="small">${fmtDateTime(l.created_at)}</td><td class="small">${ACC_AR[l.account] || l.account}</td><td class="small">${l.party_type ? `${l.party_type === 'store' ? 'متجر' : 'مندوب'} #${l.party_id}` : '—'}</td>
      <td>${l.amount > 0 ? money(l.amount) : ''}</td><td>${l.amount < 0 ? money(-l.amount) : ''}</td><td class="tiny muted">${l.memo || l.type}${l.segment ? ` · ${SEG_AR[l.segment] || ''}` : ''}</td></tr>`) : html`<tr><td colspan="7"><div class="empty">لا توجد قيود</div></td></tr>`}</tbody></table></div>`);
  wireFilters(c, '#/ledger', { account: query.account });
}

async function pageOrders({ query }) {
  const c = shell('orders', 'الطلبات والعمليات المباشرة');
  if (!can('orders.view')) return denied(c);
  const scope = query.scope ?? 'live';
  const load = async () => {
    const { orders } = await api.get(`/api/admin/orders?${qs({ ...query, scope })}`);
    mount(c, html`<div class="tabs"><a href="#/orders?${qs({ ...query, scope: 'live' })}" class="${scope === 'live' ? 'active' : ''}">🔴 المباشرة</a><a href="#/orders?${qs({ ...query, scope: 'all' })}" class="${scope === 'all' ? 'active' : ''}">كل الطلبات</a></div>
      <div class="filters"><input class="input search" name="q" placeholder="رقم الطلب، العميل، المتجر…" value="${query.q || ''}"><select class="input" name="status"><option value="">كل الحالات</option>${Object.entries(STATUS).map(([k, [v]]) => html`<option value="${k}" ${query.status === k ? 'selected' : ''}>${v}</option>`)}</select>
        <select class="input" name="vertical"><option value="">كل القطاعات</option>${Object.entries(VERTICAL_AR).map(([k, v]) => html`<option value="${k}" ${query.vertical === k ? 'selected' : ''}>${v}</option>`)}</select>${cityFilter(query.cityId)}<button class="btn btn-dark btn-sm" data-go>بحث</button></div>
      <div id="ox"></div>`);
    xtable(c.querySelector('#ox'), {
      filename: scope === 'live' ? 'zolfood-live-orders' : 'zolfood-orders', onRow: (o) => orderDrawer(o.id),
      empty: scope === 'live' ? 'لا توجد طلبات نشطة حالياً ✨' : 'لا توجد نتائج',
      note: scope === 'all' ? 'يعرض آخر 300 طلب حسب التصفية — استعمل البحث والفلاتر لتضييق النتائج قبل التصدير.' : '',
      columns: [
        { key: 'code', label: 'الطلب', render: (o) => html`<b class="num">${o.code}</b>` },
        { key: 'store_name', label: 'المتجر', render: (o) => html`<span class="row" style="gap:.4rem;flex-wrap:nowrap">${logo(o.logo, 'logo xs')}${o.store_name}</span>` },
        { key: 'customer_name', label: 'العميل', render: (o) => html`${o.customer_name}<div class="tiny muted num" dir="ltr">${o.customer_phone}</div>`, csv: (o) => `${o.customer_name} ${o.customer_phone || ''}` },
        { key: 'courier_name', label: 'المندوب', render: (o) => o.courier_name || html`<span class="muted small">${['PREPARING', 'READY_FOR_PICKUP'].includes(o.status) ? '🔎 بانتظار مندوب' : '—'}</span>` },
        { key: 'city_name', label: 'المدينة' },
        { key: 'total', label: 'الإجمالي', type: 'money', sum: true },
        { key: 'payment_method', label: 'الدفع', value: (o) => PAYMENT_AR[o.payment_method] || o.payment_method },
        { key: 'status', label: 'الحالة', render: (o) => statusBadge(o.status), value: (o) => (STATUS[o.status] || [o.status])[0] },
        scope === 'live'
          ? { key: 'age_min', label: 'العمر (دقيقة)', type: 'int', render: (o) => html`<span class="num ${o.age_min > 45 ? 'red bold' : 'muted'}">${o.age_min} د</span>` }
          : { key: 'created_at', label: 'الوقت', type: 'date' },
      ],
      rows: orders, sort: scope === 'live' ? { key: 'age_min', dir: -1 } : null,
    });
    wireFilters(c, '#/orders', { scope });
  };
  await load();
  const off = api.on((ev) => { if (ev === 'order') debounced(); });
  const debounced = debounce(load, 600);
  routeCtl.signal.addEventListener('abort', off);
}

// ---------------- In-app support chats (customers, stores, couriers ↔ AI team ↔ manager) ----------------
const CHAT_STAGE_CLS = { manager: 'amber', dept: 'green', reception: 'blue', closed: '' };
async function pageChats({ query }) {
  const c = shell('chats', '💬 محادثات الدعم');
  const stage = query.stage || 'manager', role = query.role || '';
  const load = async () => {
    const d = await api.get(`/api/admin/chats?${qs({ stage, role })}`);
    const tabsFor = d.desk ? [['manager', '🙋🏾 محوّلة ليك'], ['closed', '🗄️ الأرشيف'], ['all', 'الكل']] : [['manager', '🙋🏾 لدى البشر (موظفين وإدارة)'], ['dept', 'لدى الأقسام'], ['reception', 'الاستقبال'], ['closed', '🗄️ الأرشيف'], ['all', 'الكل']];
    mount(c, html`<div class="tabs">${tabsFor.map(([k, t]) => html`<a href="#/chats?${qs({ stage: k, role })}" class="${stage === k ? 'active' : ''}">${t} ${k !== 'all' ? html`<span class="n num">${d.counts[k] || 0}</span>` : ''}</a>`)}</div>
      <div class="row wrap" style="margin:.6rem 0">${[['', 'الكل'], ['customer', '👤 العملاء'], ['merchant', '🏪 المتاجر'], ['courier', '🛵 المناديب']].map(([k, t]) => html`<a class="chip ${role === k ? 'active' : ''}" href="#/chats?${qs({ stage, role: k })}">${t}</a>`)}</div>
      ${d.desk ? html`<a class="btn btn-sm btn-outline" href="#/complaints?tab=whatsapp" style="margin-bottom:.5rem">💬 رسائل واتساب المحوّلة ليك${st.badges.support ? html` <span class="badge red num">${st.badges.support}</span>` : ''}</a>` : ''}
      <div class="alert info small">${d.desk ? '🙋🏾 هنا المحادثات اللي حوّلها ليك الموظف الإلكتروني اللي إنت مسؤول عن قسمه (أو طلب فيها الشخص التحدث مع موظف). رد مباشرة من المحادثة، ولو احتاجت قرار الإدارة اضغط «رفع للإدارة».' : '💬 كل محادثة تبدأ مع سارة (الاستقبال)، وتتحول تلقائياً للقسم المختص ويرد الموظف الإلكتروني فوراً. ما يحتاج تدخّل بشري يتحول للموظف البشري المسؤول عن نفس القسم (تحدده في صفحة الموظفين)، ولو ما في موظف أو طلب الشخص «الإدارة» يجيك إنت مباشرة.'}</div>
      ${d.threads.length ? html`<div class="col" style="gap:.5rem">${d.threads.map((t) => html`<a class="card flat row" href="#/chats/${t.id}" style="text-decoration:none;color:inherit;gap:.7rem">
        <span style="font-size:1.5rem">${{ customer: '👤', merchant: '🏪', courier: '🛵' }[t.role]}</span>
        <div class="grow" style="min-width:0"><div class="row wrap" style="gap:.35rem"><b>${t.userName}</b><span class="tiny muted">${t.roleAr}</span><span class="badge ${CHAT_STAGE_CLS[t.stage]}">${t.stageAr}</span>${t.deptAr ? html`<span class="badge">${t.deptAr}</span>` : ''}${t.unread ? html`<span class="badge red num">${t.unread} جديدة</span>` : ''}${t.rating ? html`<span class="tiny">${'⭐'.repeat(t.rating)}</span>` : ''}</div>
          ${t.reason && t.stage === 'manager' ? html`<div class="small" style="color:var(--amber)">⚠️ ${t.reason}</div>` : ''}
          <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.last}</div></div>
        <div class="tiny muted" style="text-align:end"><span class="num">${t.code}</span><br>${timeAgo(t.lastAt)}<br>${t.assignee}</div></a>`)}</div>`
      : html`<div class="empty"><div class="big">💬</div><h3>لا توجد محادثات هنا</h3><p class="muted small">${stage === 'manager' ? 'ممتاز — لا توجد محادثات بانتظار الرد.' : ''}</p></div>`}`);
  };
  await load();
  const off = api.on((ev) => { if (ev === 'chat') deb(); });
  const deb = debounce(load, 800);
  routeCtl.signal.addEventListener('abort', off);
}
async function pageChatThread({ params }) {
  const c = shell('chats', '💬 محادثة دعم');
  const id = Number(params.id);
  let lastKey = '', cases = [], fraud = null;
  const WHO = { customer: '👤 العميل', store: '🏪 المتجر', courier: '🛵 المندوب', omar: '⚖️ عمر', maryam: '💰 مريم', khalid: '🛵 خالد', noura: '🏪 نورة', sarah: '🎧 سارة', manager: '🧑🏾‍💼 المدير' };
  const WHAT = { claim: 'قدّم الشكوى', admit: 'اعترف بالخطأ', explain: 'قدّم توضيحاً', reject: 'رفض الشكوى', note: 'كتب', 'remedy:refund': 'اختار إرجاع المبلغ', 'remedy:replace': 'اختار تجهيز بديل', refund_sent: 'أكد التحويل', refund_ref: 'رقم التحويل', replacement_sent: 'أكد إرسال البديل', apology: 'كتب الاعتذار',
    accepted_explanation: 'اقتنع بالتوضيح', objected: 'غير مقتنع', remedy_confirmed: 'أكد استلام التعويض', remedy_not_received: 'قال إن التعويض ما وصل', escalated: 'رفعها للمدير', reminded_store: 'ذكّر المتجر', customer_right: 'قرر: العميل على حق', store_right: 'قرر: المتجر على حق', joint_opened: 'فتح غرفة مشتركة', joint_closed: 'أغلق الغرفة المشتركة', joint_msg: 'في الغرفة المشتركة', resolved: 'أقفل القضية', closed: 'أقفل القضية' };
  const casePanel = (k) => html`<div class="card" style="margin-top:.6rem;border-color:${k.status === 'awaiting_manager' ? 'var(--amber)' : 'var(--gray-100)'}">
    <div class="row between wrap"><h3>⚖️ القضية <span class="num">${k.code}</span></h3><div class="row wrap"><span class="badge ${['resolved', 'closed'].includes(k.status) ? 'green' : k.status === 'awaiting_manager' ? 'amber' : 'blue'}">${k.statusAr}</span>${k.joint ? html`<span class="badge red">👥 غرفة مشتركة مفتوحة</span>` : ''}</div></div>
    <div class="small" style="margin-top:.3rem"><b>${k.kindAr}</b>: ${k.complainant.name} ← ضد → <b>${k.respondent.name}</b> · 🧾 <span class="num">${k.order.code}</span> (${money(k.order.total)})${k.respondentFaults30d ? html` · <span style="color:var(--red)">شكاوى مثبتة على ${k.respondent.roleAr} (30 يوم): <b class="num">${k.respondentFaults30d}</b></span>` : ''}</div>
    <div class="small" style="margin-top:.4rem"><b>الشكوى:</b> ${k.claim}</div>
    ${k.storeNote ? html`<div class="small" style="margin-top:.3rem"><b>رد ${k.respondent.roleAr} (${{ admit: 'اعتراف/اعتذار', explain: 'توضيح', reject: 'رفض' }[k.storeResponse] || ''}):</b> ${k.storeNote}</div>` : k.storeResponse === 'admit' ? html`<div class="small" style="margin-top:.3rem"><b>${k.respondent.roleAr} اعترف بالخطأ</b></div>` : ''}
    ${k.remedyAr ? html`<div class="small" style="margin-top:.3rem"><b>الحل:</b> ${k.remedyAr}${k.remedyRef ? html` — رقم التحويل <span class="num">${k.remedyRef}</span>` : ''}</div>` : ''}
    ${k.coupon ? html`<div class="small green" style="margin-top:.3rem">🎁 كوبون 10٪ للعميل: <b class="num">${k.coupon}</b></div>` : ''}${k.outcome ? html`<div class="small" style="margin-top:.3rem"><b>النتيجة:</b> ${k.outcome}</div>` : ''}
    <details style="margin-top:.4rem"><summary class="small muted">سجل القضية (${k.log.length})</summary>${k.log.map((l) => html`<div class="tiny" style="padding:.15rem 0">${fmtDateTime(l.at)} — <b>${WHO[l.who] || l.who}</b> ${WHAT[l.what] || l.what}${l.text ? `: ${l.text}` : ''}</div>`)}</details>
    ${['resolved', 'closed'].includes(k.status) && can('orders.intervene') ? html`<div class="row wrap" style="margin-top:.6rem"><span class="tiny muted grow">🗄️ القضية مقفلة ومؤرشفة لدى كل الأطراف.</span><button class="btn btn-sm btn-outline" data-act="case" data-a="reopen" data-id="${k.id}">🔓 إعادة فتح القضية</button></div>` : ''}
    ${!['resolved', 'closed'].includes(k.status) && can('orders.intervene') ? html`<div class="row wrap" style="margin-top:.6rem;gap:.4rem">
      <button class="btn btn-sm btn-primary" data-act="case" data-a="customer_right" data-id="${k.id}">✅ ${k.complainant.roleAr} على حق${k.remedyMode === 'remedy' ? ' — ألزم المتجر بالتعويض' : ' — سجّل المخالفة'}</button>
      <button class="btn btn-sm btn-outline" data-act="case" data-a="store_right" data-id="${k.id}">${k.respondent.roleAr} على حق — أقفل</button>
      ${k.joint ? html`<button class="btn btn-sm btn-ghost" data-act="case" data-a="unjoint" data-id="${k.id}">🔒 إغلاق الغرفة المشتركة</button>` : html`<button class="btn btn-sm btn-ghost" data-act="case" data-a="joint" data-id="${k.id}">👥 فتح غرفة مشتركة (الخيار 2)</button>`}
      <button class="btn btn-sm btn-ghost" data-act="case" data-a="close" data-id="${k.id}">إقفال بدون قرار</button></div>
      <p class="tiny muted" style="margin-top:.3rem">${k.remedyMode === 'remedy' ? '«العميل على حق»: المتجر يختار التعويض (إرجاع المبلغ فقط إن لم يصل الطلب أو وصل تالفاً، أو بديل/الناقص)، وبعد تأكيد العميل يحصل تلقائياً على كوبون 10٪ هدية من زول فود.' : `«${k.complainant.roleAr} على حق»: تُسجَّل مخالفة على ${k.respondent.roleAr} (إنذار عند الثانية خلال 30 يوماً، واقتراح إيقاف عند الثالثة)${k.complainant.role === 'customer' ? '، ويحصل العميل على كوبون 10٪ هدية' : ''}.`}</p>` : ''}
  </div>`;
  const bubble = (m) => m.sender === 'system' ? html`<div class="chat-sys">${m.body}</div>`
    : html`<div class="chat-msg ${m.sender === 'user' ? 'theirs' : 'mine'} ${m.sender === 'staff' ? 'staff' : ''}" style="${m.sender === 'staff' ? '' : m.sender === 'ai' ? 'background:var(--black);color:#fff' : ''}"><div class="chat-from" style="${m.sender === 'ai' ? 'color:#fff' : ''}">${m.sender === 'user' ? '👤 ' : `${m.avatar || ''} `}${m.sender === 'user' ? '' : m.name}${m.sender === 'ai' ? ' (موظف إلكتروني)' : m.sender === 'staff' && m.title ? ` (${m.title})` : ''}</div><div class="chat-body" data-no-tr style="white-space:pre-wrap">${m.body}</div><div class="chat-at">${fmtDateTime(m.at)}</div></div>`;
  const draw = (t) => {
    const key = `${t.messages.length}:${t.stage}:${t.messages.at(-1)?.id}:${JSON.stringify(cases.map((k) => [k.status, k.log.length, k.joint]))}`;
    if (key === lastKey) return;
    const keepDraft = $('#cr-text', c)?.value || '';
    lastKey = key;
    mount(c, html`<a class="btn btn-ghost btn-sm" href="#/chats">→ كل المحادثات</a>
      <div class="card" style="margin-top:.6rem"><div class="row between wrap"><div><h3>${{ customer: '👤', merchant: '🏪', courier: '🛵' }[t.role]} ${t.user.name} <span class="tiny muted">${t.roleAr}${t.store ? ` — ${t.store.name}` : ''}</span></h3>
        <div class="small muted"><span class="num" dir="ltr">${t.user.phone}</span> · <span class="num">${t.code}</span> · بدأت ${fmtDateTime(t.createdAt)}</div></div>
        <div class="row wrap"><span class="badge ${CHAT_STAGE_CLS[t.stage]}">${t.stage === 'manager' ? (t.level === 'desk' ? `لدى ${t.desk?.name || 'الموظف المختص'}` : 'لدى الإدارة') : t.stageAr}</span>${t.deptAr ? html`<span class="badge">${t.deptAr} — ${t.aiEmployee || t.with.name}</span>` : ''}</div></div>
        ${fraud ? html`<div class="alert danger small" style="margin-top:.5rem">⛔ <b>${fraud.blockedAt ? 'حساب محجوب' : 'عليه محاولات تلاعب مالي'}</b> — ${fraud.strikes} محاولة مسجّلة${fraud.reason ? ` · ${fraud.reason}` : ''}. <a href="#/fraud">راجع السجل</a> قبل أي إجراء مالي.</div>` : ''}
        ${t.escalationReason ? html`<div class="alert warn small" style="margin-top:.5rem">⚠️ سبب التحويل: ${t.escalationReason}</div>` : ''}
        <div class="row wrap small" style="margin-top:.4rem">${t.order ? html`<span>🧾 الطلب <b class="num">${t.order.code}</b> ${statusBadge(t.order.status)}</span>` : ''}${t.complaint ? html`<a href="#/complaints">📝 الشكوى <b class="num">${t.complaint.code}</b> (${t.complaint.status})</a>` : ''}</div></div>
      ${cases.map(casePanel)}
      <div class="chat" style="--chat-offset:330px"><div class="chat-list" id="cr-list">${t.messages.map(bubble)}</div>
        ${t.stage !== 'closed' ? html`<form class="chat-compose" id="cr-form"><textarea id="cr-text" rows="2" maxlength="2000" placeholder="${isGM() ? 'اكتب ردك كإدارة' : `اكتب ردك باسمك (${st.me.name.split(' ')[0]})`} — يصل للشخص فوراً داخل المحادثة ومع إشعار…" required></textarea><button class="btn btn-primary chat-send" aria-label="إرسال">➤</button></form>` : ''}</div>
      ${t.stage === 'closed' ? html`<div class="alert info small" style="margin-top:.7rem">🗄️ هذه المحادثة مؤرشفة — لا تظهر للطرف الآخر، وأي رسالة جديدة منه تبدأ محادثة جديدة. الإدارة فقط تستطيع إعادة فتحها.
        ${isGM() ? html`<div style="margin-top:.5rem"><button class="btn btn-sm btn-outline" data-act="reopen">🔓 إعادة فتح المحادثة</button></div>` : ''}</div>` : ''}
      ${t.stage !== 'closed' ? html`<div class="row wrap" style="margin-top:.7rem;gap:.5rem"><select class="input" id="cr-dept" style="max-width:260px">${t.depts.map((d) => html`<option value="${d.key}" ${d.key === t.dept ? 'selected' : ''}>${d.label} — ${d.emp}</option>`)}</select>
        <button class="btn btn-outline btn-sm" data-act="handback">↪️ إرجاع للموظف الإلكتروني</button>${!isGM() && t.level !== 'management' ? html`<button class="btn btn-sm btn-outline" data-act="tomgmt">🧑🏾‍💼 رفع للإدارة</button>` : ''}<span class="grow"></span><button class="btn btn-danger btn-sm" data-act="close">🗄️ إغلاق وأرشفة</button></div>` : ''}`);
    const list = $('#cr-list', c); list.scrollTop = list.scrollHeight;
    if (keepDraft && $('#cr-text', c)) $('#cr-text', c).value = keepDraft;
    $('#cr-form', c)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ta = $('#cr-text', c), v = ta.value.trim();
      if (!v) return;
      try { const r = await api.post(`/api/admin/chats/${id}/reply`, { text: v }); ta.value = ''; draw(r.thread); toast('تم إرسال الرد', 'success'); } catch (er) { errorToast(er); }
    });
  };
  const load = async () => { const d = await api.get(`/api/admin/chats/${id}`); cases = d.cases || []; fraud = d.fraud || null; draw(d.thread); refreshBadges(); };
  await load();
  bind(c, {
    case: async (el) => {
      const a = el.dataset.a;
      const msg = { reopen: 'ستعود القضية ومحادثاتها مفتوحة عند المدير، ويُبلَّغ الطرفان.', customer_right: 'سيُحكم لصالح صاحب الشكوى وتُحسب المخالفة على الطرف الآخر.', store_right: 'ستُقفل القضية لصالح الطرف الآخر ويُبلَّغ صاحب الشكوى.', joint: 'ستصل رسائل العميل والمتجر لبعض مباشرة (بدون أرقام)، وأنت تتابع.', unjoint: 'سيتوقف تبادل الرسائل المباشر.', close: 'ستُقفل القضية بدون قرار.' }[a];
      if (!(await confirmDialog({ title: el.textContent.trim(), message: msg, confirmText: 'تأكيد' }))) return;
      try { await api.post(`/api/admin/disputes/${el.dataset.id}/action`, { action: a }); lastKey = ''; await load(); toast('تم', 'success'); } catch (e) { errorToast(e); }
    },
    reopen: async () => { try { const r = await api.post(`/api/admin/chats/${id}/action`, { action: 'reopen' }); lastKey = ''; await load(); toast('أُعيد فتح المحادثة — ردك يصل للطرف مباشرة', 'success'); void r; } catch (e) { errorToast(e); } },
    tomgmt: async () => { if (!(await confirmDialog({ title: 'رفع المحادثة للإدارة', message: 'ستتحول المحادثة للمدير العام، ويُبلَّغ الشخص إن الإدارة استلمت محادثته.', confirmText: 'رفع للإدارة' }))) return; try { const r = await api.post(`/api/admin/chats/${id}/action`, { action: 'to_management' }); lastKey = ''; draw(r.thread); toast('رفعت المحادثة للإدارة', 'success'); } catch (e) { errorToast(e); } },
    handback: async () => { try { const r = await api.post(`/api/admin/chats/${id}/action`, { action: 'handback', dept: $('#cr-dept', c).value }); lastKey = ''; draw(r.thread); toast('رجعت المحادثة للموظف المختص', 'success'); } catch (e) { errorToast(e); } },
    close: async () => { if (!(await confirmDialog({ title: 'إغلاق المحادثة', message: 'ستُغلق المحادثة وتُؤرشف، ويبدأ الشخص محادثة جديدة فوراً. لا يستطيع العودة إليها — أنت فقط تستطيع إعادة فتحها.', confirmText: 'إغلاق وأرشفة' }))) return; try { const r = await api.post(`/api/admin/chats/${id}/action`, { action: 'close' }); lastKey = ''; draw(r.thread); } catch (e) { errorToast(e); } },
  });
  const off = api.on((ev, d) => { if (ev === 'chat' && (d.threadId === id || (d.caseId && cases.some((k) => k.id === d.caseId)))) load(); });
  routeCtl.signal.addEventListener('abort', off);
}

async function orderDrawer(id) {
  const dr = drawer({ title: 'تفاصيل الطلب', body: html`<div class="center"><div class="spinner"></div></div>` });
  const render = async () => {
    const { order: o } = await api.get(`/api/admin/orders/${id}`);
    const live = !['DELIVERED', 'CANCELLED', 'REJECTED', 'DELIVERY_FAILED'].includes(o.status);
    const disp = o.status === 'READY_FOR_PICKUP' || o.courier_id ? await api.get(`/api/admin/orders/${id}/eligible-couriers`).catch(() => null) : null;
    dr.setBody(html`<div class="card"><div class="row between"><h2 class="num">#${o.code}</h2>${statusBadge(o.status)}</div><p class="small muted">${fmtDateTime(o.created_at)} · ${PAYMENT_AR[o.payment_method]}${o.payment_ref ? ` (${o.payment_ref})` : ''}</p>
      <dl class="kv" style="margin-top:.8rem"><dt>المتجر</dt><dd>${o.store.name}</dd><dt>العميل</dt><dd>${o.customer.name} — <span class="num">${o.customer.phone}</span></dd><dt>العنوان</dt><dd>${o.address_label} — ${o.address_details}</dd>
        <dt>المندوب</dt><dd>${o.courier ? html`${o.courier.name} — <span class="num">${o.courier.phone}</span> ${o.courier_status === 'ARRIVED_AT_STORE' ? html`<span class="badge green">في المتجر</span>` : ''}` : '—'}</dd><dt>المسافة</dt><dd><span class="num">${o.distance_km}</span> كم</dd>
        <dt>المرحلة</dt><dd>${orderStageAr(o)}</dd>
        ${o.paid_by === 'wallet' ? html`<dt>الدفع</dt><dd><span class="badge green">💳 من محفظة العميل</span>${o.status === 'DELIVERY_FAILED' && can('finance.settle') ? html` <button class="btn btn-sm btn-outline" data-act="wrelease">↩️ إرجاع المبلغ للمحفظة</button>` : ''}</dd>` : ''}
        ${o.paid_by !== 'wallet' && o.payment_method === 'direct_store' ? html`<dt>الدفع للمتجر</dt><dd>${o.payment_status === 'confirmed' ? html`<span class="badge green">أكّده المتجر</span>` : html`<span class="badge amber">غير مؤكَّد</span>`}</dd>` : ''}
        ${o.cancel_stage ? html`<dt>مرحلة الإلغاء</dt><dd>${CANCEL_STAGE_AR[o.cancel_stage]} · بواسطة ${o.cancelled_by}</dd>` : ''}
        ${o.reject_reason || o.cancel_reason || o.failure_reason ? html`<dt>السبب</dt><dd class="red">${o.reject_reason || o.cancel_reason || o.failure_reason}</dd>` : ''}
        ${o.delivered_off_reason ? html`<dt>تسليم بعيد</dt><dd class="red">📍 المندوب كان على بُعد <span class="num">${o.delivered_off_km}</span> كم من العنوان — السبب: ${o.delivered_off_reason}</dd>` : o.delivered_off_km != null ? html`<dt>موقع التسليم</dt><dd class="small muted">على بُعد <span class="num">${o.delivered_off_km}</span> كم من العنوان</dd>` : ''}
        ${o.proof_photo ? html`<dt>صورة التسليم</dt><dd><a href="${o.proof_photo}" target="_blank" rel="noopener">📸 فتح الصورة</a></dd>` : ''}
        ${o.recipient_name ? html`<dt>المستلم</dt><dd>🎁 ${o.recipient_name} · <span class="num" dir="ltr">${o.recipient_phone}</span>${o.abroad ? ' · مغترب' : ''}</dd>` : ''}
        ${o.needs_review ? html`<dt>مالياً</dt><dd><span class="badge amber">بحاجة لمراجعة</span></dd>` : ''}
        ${o.statement_id ? html`<dt>كشف المتجر</dt><dd><a class="orange bold" href="#/statements?open=${o.statement_id}">#${o.statement_id}</a></dd>` : ''}</dl></div>
      ${disp ? html`<div class="card" style="margin-top:.8rem"><h4 style="margin-bottom:.4rem">عروض التوصيل</h4>
        ${disp.offers.length ? disp.offers.map((f) => html`<div class="sum-row small"><span>${f.name} · <span class="num">${f.distance_km ?? '—'}</span> كم</span><span>${{ offered: 'بانتظار الرد', accepted: '✓ قَبِل', rejected: 'اعتذر', expired: 'انتهت المهلة', withdrawn: 'سُحب' }[f.status]} · ${fmtTime(f.offered_at)}</span></div>`) : html`<p class="small muted">لم يُرسل أي عرض بعد</p>`}
        ${!o.courier_id ? html`<p class="small" style="margin-top:.4rem">مناديب مؤهلون الآن: <b class="num">${disp.couriers.length}</b> ${disp.couriers.length ? `(${disp.couriers.slice(0, 3).map((c) => c.name).join('، ')})` : '— لا أحد في وردية بموقع حديث وغير مشغول'}</p>` : ''}</div>` : ''}
      <div class="card" style="margin-top:.8rem"><h4>الأصناف</h4>${o.items.map((i) => html`<div class="sum-row small"><span><span class="num">${i.qty}</span>× ${i.name}${i.modifiers.length ? html` <span class="muted">(${i.modifiers.map((x) => x.name).join('، ')})</span>` : ''}</span><span>${money(i.line_total)}</span></div>`)}
        <hr><div class="sum-row small"><span>التوصيل (للعميل / للمندوب)</span><span>${money(o.delivery_fee)} / ${money(o.courier_fee)}</span></div><div class="sum-row small"><span>الخدمة</span><span>${money(o.service_fee)}</span></div>
        <div class="sum-row small"><span>الخصم ${o.promo_code ? `(${o.promo_code})` : ''}</span><span>−${money(o.discount)}</span></div><div class="sum-row small"><span>الإكرامية</span><span>${money(o.tip)}</span></div>
        <div class="sum-row small"><span>العمولة (<span class="num">${o.commission_pct}</span>%)</span><span>${money(o.commission_amount)}</span></div><div class="sum-row total"><span>الإجمالي</span><span>${money(o.total)}</span></div>
        ${o.rx_file ? html`<button class="btn btn-sm btn-outline" data-act="file" data-file="${o.rx_file}">℞ عرض الوصفة</button>` : ''}</div>
      <div class="card" style="margin-top:.8rem"><h4 style="margin-bottom:.6rem">سجل الحالة (Audit)</h4><ul class="timeline">${o.events.map((e) => html`<li class="done"><span class="dot">✓</span><b>${STATUS[e.to_status]?.[0] || e.to_status}</b> <span class="tiny muted">${fmtDateTime(e.created_at)} · ${{ customer: 'العميل', merchant: 'المتجر', courier: 'المندوب', staff: 'موظف', super_admin: 'المدير العام', system: 'النظام (تلقائي)' }[e.actor_role]}</span>${e.note ? html`<div class="tiny muted">${e.note}</div>` : ''}</li>`)}</ul></div>`);
    dr.setFoot(can('orders.intervene') && live ? html`<button class="btn btn-danger" data-act="cancel">إلغاء الطلب</button>${['PLACED', 'PREPARING', 'READY_FOR_PICKUP'].includes(o.status) ? html`<button class="btn btn-dark" data-act="reassign">إعادة تعيين المندوب</button>` : ''}${o.status === 'ON_THE_WAY' && o.courier_id ? html`<button class="btn btn-success" data-act="forcedeliver">🔓 تأكيد التسليم بدون باركود${o.handover_fails ? ` (${o.handover_fails} محاولات خاطئة)` : ''}</button>` : ''}` : html`<span class="small muted">${live ? '🔒 عرض فقط' : 'الطلب مكتمل'}</span>`);
  };
  await render();
  bindActions(dr.el, {
    file: (el) => viewFile(el.dataset.file, ''),
    wrelease: async () => {
      const reason = await confirmDialog({ title: '↩️ إرجاع المبلغ للمحفظة', message: 'الطلب ما اتسلّم — المبلغ المحجوز بيرجع لمحفظة العميل الآن.', confirmText: 'إرجاع', input: { label: 'السبب', required: true, placeholder: 'مثلاً: العميل ما رد والطلب رجع للمتجر' } });
      if (typeof reason === 'string' && reason.trim().length >= 2) { try { await api.post(`/api/admin/orders/${id}/wallet-release`, { reason: reason.trim() }); toast('رجع المبلغ للمحفظة', 'success'); render(); } catch (e) { errorToast(e); } }
    },
    cancel: async () => { const reason = await confirmDialog({ title: 'إلغاء إداري', message: 'سيتم إبلاغ العميل والمتجر والمندوب، واسترداد المخزون.', confirmText: 'إلغاء الطلب', danger: true, choices: ['طلب العميل عبر الدعم', 'لا يوجد مندوب متاح', 'مشكلة في المتجر', 'اشتباه احتيال'], input: { label: 'السبب', required: true, min: 3 } }); if (reason) { try { await api.post(`/api/admin/orders/${id}/cancel`, { reason }); toast('تم إلغاء الطلب', 'success'); render(); } catch (e) { errorToast(e); } } },
    forcedeliver: async () => {
      const reason = await confirmDialog({ title: '🔓 تأكيد التسليم بدون باركود', message: 'استخدمه فقط بعد ما تتصل بالعميل/المستلم وتتأكد إنه استلم الطلب (مثلاً جواله مقفول أو الرمز اتقفل). الطلب بيدخل قائمة المراجعة.', confirmText: 'تأكيد التسليم',
        choices: ['اتصلت بالعميل وأكد الاستلام', 'جوال العميل مقفول — أكد المستلم بالهاتف', 'الرمز اتقفل بعد محاولات خاطئة'], input: { label: 'كيف تأكدت؟', required: true, min: 5 } });
      if (reason) { try { await api.post(`/api/admin/orders/${id}/force-deliver`, { reason }); toast('تم تأكيد التسليم', 'success'); render(); } catch (e) { errorToast(e); } }
    },
    reassign: async () => {
      const { couriers } = await api.get(`/api/admin/orders/${id}/couriers`);
      const m = modal({ title: 'إعادة تعيين المندوب', body: html`<div class="col"><label class="pay-opt"><input type="radio" name="c" value="" checked><span class="grow"><b>إعادة الطلب لقائمة التوزيع</b><div class="tiny muted">يظهر لجميع المناديب المتصلين</div></span></label>
        ${couriers.map((k) => html`<label class="pay-opt"><input type="radio" name="c" value="${k.user_id}"><span class="grow"><b>${k.name}</b> ${k.online ? html`<span class="badge green">متصل</span>` : html`<span class="badge">غير متصل</span>`}<div class="tiny muted">${VEHICLE_AR[k.vehicle_type]} · مهام نشطة: <span class="num">${k.active_orders}</span></div></span></label>`)}</div>`,
      foot: html`<button class="btn btn-primary" id="ok">تأكيد</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => { const v = m.el.querySelector('[name=c]:checked').value; await api.post(`/api/admin/orders/${id}/reassign`, { courierId: v ? Number(v) : null }); m.close(); toast('تمت إعادة التعيين', 'success'); render(); }));
    },
  });
}

// ---------------- Phone book: customers, couriers and stores, each under the name the app knows them by ----------------
const PHONE_TABS = [['customer', '👥 العملاء', 'orders.view'], ['courier', '🛵 المناديب', 'couriers.view'], ['store', '🏪 المنشآت', 'merchants.view']];
const ACCOUNT_STATE = (x) => x.deleted_at ? html`<span class="badge">محذوف</span>`
  : x.status !== 'active' ? html`<span class="badge red">موقوف</span>`
  : x.approval_status === 'pending' ? html`<span class="badge amber">بانتظار التنشيط</span>`
  : x.approval_status === 'rejected' ? html`<span class="badge red">مرفوض</span>`
  : x.approval_status === 'suspended' ? html`<span class="badge red">موقوف</span>`
  : html`<span class="badge green">نشط</span>`;
async function pagePhones({ query }) {
  const c = shell('phones', 'أرقام الهواتف');
  const tabs = PHONE_TABS.filter(([, , perm]) => can(perm));
  if (!tabs.length) return denied(c);
  const tab = tabs.some(([k]) => k === query.tab) ? query.tab : tabs[0][0];
  const d = await api.get(`/api/admin/phones?${qs({ type: tab, q: query.q })}`);
  const manage = { customer: 'orders.intervene', courier: 'couriers.approve', store: 'merchants.approve' }[tab];
  const label = { customer: 'العميل', courier: 'المندوب', store: 'المنشأة' }[tab];
  const details = (x) => tab === 'customer'
    ? html`${x.city_name || 'بدون مدينة'} · <span class="num">${x.orders_count}</span> طلب · ${money(x.spent)}`
    : tab === 'courier'
      ? html`${x.city_name} · ${VEHICLE_AR[x.vehicle_type] || ''} ${x.plate ? html`<span class="num">${x.plate}</span>` : ''} · <span class="num">${x.orders_count}</span> توصيلة${x.online ? ' · 🟢 متصل' : ''}`
      : html`${VERTICAL_AR[x.vertical] || ''} · ${x.city_name} · المالك: ${x.owner_name} · <span class="num">${x.orders_count}</span> طلب${x.owner_stores > 1 ? html` · <span class="badge">${x.owner_stores} منشآت لنفس المالك</span>` : ''}`;
  const actions = (x) => {
    if (x.deleted_at) return '';
    const out = [];
    if (can(manage)) {
      const st = tab === 'customer' ? (x.status === 'active' ? 'approved' : 'suspended') : (x.status !== 'active' ? 'suspended' : x.approval_status);
      if (st === 'pending') out.push(html`<button class="btn btn-sm btn-success" data-act="activate" data-id="${x.ref_id}">تنشيط</button>`);
      if (st === 'approved') out.push(html`<button class="btn btn-sm btn-danger" data-act="suspend" data-id="${x.ref_id}" data-name="${x.name}">إيقاف</button>`);
      if (st === 'suspended' || st === 'rejected') out.push(html`<button class="btn btn-sm btn-success" data-act="enable" data-id="${x.ref_id}" data-name="${x.name}">تفعيل</button>`);
    }
    if (isGM()) out.push(html`<button class="btn btn-sm btn-ghost" data-act="remove" data-uid="${x.user_id}" data-name="${x.name}" data-stores="${x.owner_stores || 1}">حذف</button>`);
    if (tab !== 'customer') out.push(html`<button class="btn btn-sm btn-ghost" data-act="open" data-id="${x.ref_id}">التفاصيل</button>`);
    else if (can('orders.intervene')) out.push(html`<button class="btn btn-sm btn-ghost" data-act="resetpw" data-uid="${x.user_id}" data-name="${x.name}" title="كلمة مرور مؤقتة">🔑</button>`);
    return html`<div class="row wrap" style="gap:.3rem">${out}</div>`;
  };
  mount(c, html`<div class="tabs">${tabs.map(([k, t]) => html`<a href="#/phones?${qs({ tab: k, q: query.q })}" class="${tab === k ? 'active' : ''}">${t} <span class="n num">${d.counts[k] || 0}</span></a>`)}</div>
    <div class="filters"><input class="input search" name="q" placeholder="ابحث بالاسم أو رقم الهاتف…" value="${query.q || ''}" inputmode="search"><button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    <p class="tiny muted" style="margin:.3rem 0 .6rem">${query.q ? html`نتائج البحث: <b class="num">${d.rows.length}</b>` : html`<b class="num">${d.rows.length}</b> رقم`} — العميل باسمه، المندوب باسمه، والمنشأة باسمها.</p>
    <style>.pb-cards{display:none}@media (max-width:760px){.pb-table{display:none}.pb-cards{display:grid;gap:.6rem}}.pb-card{padding:.8rem}.pb-card .phone{font-size:1.05rem}</style>
    <div class="pb-cards">${d.rows.length ? d.rows.map((x) => html`<div class="card pb-card"><div class="row between"><b>${x.name}</b>${ACCOUNT_STATE(x)}</div>
      <a class="num phone" href="tel:${x.phone}" dir="ltr">${x.deleted_at ? '—' : x.phone}</a><div class="small muted" style="margin:.25rem 0 .5rem">${details(x)} · ${fmtDay(x.created_at)}</div>${actions(x)}</div>`)
      : html`<p class="muted center" style="padding:1.5rem">لا توجد أرقام${query.q ? ' تطابق البحث' : ''}.</p>`}</div>
    <div class="pb-table" id="px"></div>`);
  xtable(c.querySelector('#px'), {
    filename: `zolfood-${tab}-phones`, empty: `لا توجد أرقام${query.q ? ' تطابق البحث' : ''}.`, search: true,
    columns: [
      { key: 'name', label, render: (x) => html`<b>${x.name}</b>` },
      { key: 'phone', label: 'الرقم', render: (x) => html`<a class="num" href="tel:${x.phone}" dir="ltr">${x.deleted_at ? '—' : x.phone}</a>`, value: (x) => (x.deleted_at ? '' : x.phone) },
      { key: 'city_name', label: 'المدينة' },
      ...(tab === 'customer' ? [{ key: 'orders_count', label: 'الطلبات', type: 'int', sum: true }, { key: 'spent', label: 'إجمالي المشتريات', type: 'money', sum: true }]
        : tab === 'courier' ? [{ key: 'vehicle_type', label: 'المركبة', value: (x) => `${VEHICLE_AR[x.vehicle_type] || ''} ${x.plate || ''}`.trim() }, { key: 'orders_count', label: 'التوصيلات', type: 'int', sum: true }, { key: 'online', label: 'الاتصال', value: (x) => (x.online ? 'متصل' : '') }]
          : [{ key: 'vertical', label: 'القطاع', value: (x) => VERTICAL_AR[x.vertical] || '' }, { key: 'owner_name', label: 'المالك' }, { key: 'orders_count', label: 'الطلبات', type: 'int', sum: true }]),
      { key: 'created_at', label: 'التسجيل', type: 'date' },
      { key: 'status', label: 'الحالة', render: (x) => ACCOUNT_STATE(x), value: (x) => (x.deleted_at ? 'محذوف' : x.status) },
      { key: 'actions', label: '', render: (x) => actions(x), value: () => '', noExport: true },
    ],
    rows: d.rows,
  });
  wireFilters(c, '#/phones', { tab });
  const post = async (url, body, msg) => { try { await api.post(url, body); toast(msg, 'success'); refreshBadges(); router.run(); } catch (e) { errorToast(e); } };
  const base = { customer: '/api/admin/customers', courier: '/api/admin/couriers', store: '/api/admin/merchants' }[tab];
  bind(c, {
    open: (el) => (tab === 'courier' ? courierDrawer(Number(el.dataset.id)) : merchantDrawer(Number(el.dataset.id))),
    resetpw: (el) => resetPassword(Number(el.dataset.uid), el.dataset.name),
    activate: async (el) => { if (await confirmDialog({ title: `تنشيط ${label}`, message: 'سيتم اعتماد الحساب وتشغيله في التطبيق.', confirmText: 'تنشيط' })) await post(`${base}/${el.dataset.id}/approve`, {}, 'تم التنشيط'); },
    suspend: async (el) => {
      if (tab === 'customer') { if (await confirmDialog({ title: `إيقاف «${el.dataset.name}»`, message: 'لن يتمكن من تسجيل الدخول حتى تفعّله من جديد. رقمه يبقى محجوزاً له.', danger: true, confirmText: 'إيقاف' })) await post(`${base}/${el.dataset.id}/status`, { status: 'suspended' }, 'تم الإيقاف'); return; }
      const reason = await promptText(`إيقاف «${el.dataset.name}»`, 'سبب الإيقاف (يظهر له):'); if (reason) await post(`${base}/${el.dataset.id}/suspend`, { reason }, 'تم الإيقاف');
    },
    enable: async (el) => {
      if (!(await confirmDialog({ title: `تفعيل «${el.dataset.name}»`, message: 'سيعود الحساب للعمل في التطبيق.', confirmText: 'تفعيل' }))) return;
      await post(tab === 'customer' ? `${base}/${el.dataset.id}/status` : `${base}/${el.dataset.id}/reactivate`, tab === 'customer' ? { status: 'active' } : {}, 'تم التفعيل');
    },
    remove: async (el) => {
      const many = Number(el.dataset.stores) > 1;
      const msg = `تُحذف البيانات الشخصية (الاسم، الرقم، العناوين، المستندات) ولا يمكن التراجع، ويصبح الرقم متاحاً للتسجيل من جديد (مثلاً كموظف). الطلبات والحسابات المالية السابقة تبقى كسجل بدون البيانات الشخصية.${tab === 'store' ? ` الحذف يشمل حساب المالك${many ? ' وكل منشآته' : ''}، وتُغلق المنشأة.` : ''}`;
      if (await confirmDialog({ title: `حذف «${el.dataset.name}» نهائياً`, message: msg, danger: true, confirmText: 'حذف نهائياً' })) await post(`/api/admin/accounts/${el.dataset.uid}/delete`, {}, 'تم الحذف — الرقم متاح الآن');
    },
  });
}

// ---------------- Content: banners ----------------
const THEMES = { orange: 'برتقالي', black: 'أسود', sudanese: 'سوداني أصيل', fastfood: 'وجبات سريعة', pharmacy: 'صيدليات', supermarket: 'سوبر ماركت' };
const bannerPreview = (b) => html`<div class="banner-prev ${b.image ? 'has-img' : `grad-${b.theme}`}" style="${b.image ? raw(`background-image:url('${encodeURI(b.image)}')`) : ''}"><h3>${b.title || 'عنوان البانر'}</h3><p>${b.subtitle || ''}</p>${!b.image && b.emoji ? html`<span class="art">${b.emoji}</span>` : ''}</div>`;
async function pageBanners() {
  const c = shell('banners', 'الواجهة والصور المتغيرة', can('content.manage') ? html`<button class="btn btn-primary" id="addb">+ بانر جديد</button>` : '');
  if (!can('content.view')) return denied(c);
  const { banners } = await api.get('/api/admin/banners');
  mount(c, html`<p class="muted small" style="margin-bottom:1rem">كل قسم (المطاعم، الصيدليات، السوبر ماركت) له بانراته في أعلى صفحته ووسطها — البانر يظهر في قسمه فقط، بالترتيب الظاهر هنا.</p>
    <div class="grid grid-3">${banners.map((b, i) => html`<div class="card" style="${b.active ? '' : 'opacity:.55'}">${bannerPreview(b)}
      <div class="row between" style="margin-top:.6rem"><span class="small">${b.active ? html`<span class="badge green">ظاهر</span>` : html`<span class="badge">مخفي</span>`} ${b.city_name ? html`<span class="badge">${b.city_name}</span>` : html`<span class="badge">كل المدن</span>`} <span class="badge">${SECTION_AR[guessVertical(b)]}</span> <span class="badge">${b.placement === 'mid' ? 'وسط' : 'أعلى'}</span></span>
        <span class="tiny muted">${{ none: 'بدون رابط', store: 'متجر', vertical: 'قطاع', search: 'بحث' }[b.target_type]} ${b.target_value}</span></div>
      ${can('content.manage') ? html`<div class="row" style="margin-top:.6rem"><button class="btn btn-sm btn-outline" data-act="edit" data-id="${b.id}">تعديل</button><button class="btn btn-sm btn-ghost" data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="أعلى">▲</button><button class="btn btn-sm btn-ghost" data-act="down" data-i="${i}" ${i === banners.length - 1 ? 'disabled' : ''} aria-label="أسفل">▼</button><span class="grow"></span><button class="btn btn-sm btn-danger" data-act="del" data-id="${b.id}">حذف</button></div>` : ''}</div>`)}</div>`);
  const reorder = async (i, j) => { const ids = banners.map((b) => b.id); [ids[i], ids[j]] = [ids[j], ids[i]]; await api.post('/api/admin/banners/reorder', { ids }).catch(errorToast); router.run(); };
  bind(c, {
    edit: (el) => bannerForm(banners.find((b) => b.id === Number(el.dataset.id))),
    up: (el) => reorder(Number(el.dataset.i), Number(el.dataset.i) - 1),
    down: (el) => reorder(Number(el.dataset.i), Number(el.dataset.i) + 1),
    del: async (el) => { if (await confirmDialog({ title: 'حذف البانر', message: 'هل أنت متأكد؟', danger: true, confirmText: 'حذف' })) { await api.del(`/api/admin/banners/${el.dataset.id}`).catch(errorToast); router.run(); } },
  });
  $('#addb')?.addEventListener('click', () => bannerForm());
}
const guessVertical = (b) => b.vertical || (b.theme === 'pharmacy' || (b.target_type === 'vertical' && b.target_value === 'pharmacy') ? 'pharmacy' : b.theme === 'supermarket' || (b.target_type === 'vertical' && b.target_value === 'supermarket') ? 'supermarket' : 'restaurant');
const SECTION_AR = { restaurant: '🍽️ المطاعم', pharmacy: '💊 الصيدليات', supermarket: '🛒 السوبر ماركت', beauty: '💄 صحة وجمال', fashion: '👗 الأزياء' };
async function bannerForm(b = null) {
  const cur = { title: '', subtitle: '', image: '', emoji: '🍔🍟', theme: 'orange', target_type: 'none', target_value: '', city_id: null, active: true, placement: 'top', ...b, active: b ? !!b.active : true };
  cur.vertical = guessVertical(cur);
  const m = modal({
    title: b ? 'تعديل البانر' : 'بانر جديد', wide: true,
    body: html`<div id="bp"></div><form id="bf" class="grid grid-2" style="margin-top:1rem">
      <div class="field"><label>العنوان</label><input class="input" name="title" required minlength="2" maxlength="80" value="${cur.title}"></div>
      <div class="field"><label>النص الفرعي</label><input class="input" name="subtitle" maxlength="160" value="${cur.subtitle}"></div>
      <div class="field"><label>الثيم</label><select class="input" name="theme">${Object.entries(THEMES).map(([k, v]) => html`<option value="${k}" ${cur.theme === k ? 'selected' : ''}>${v}</option>`)}</select></div>
      <div class="field"><label>إيموجي العرض</label><input class="input" name="emoji" maxlength="24" value="${cur.emoji}"></div>
      <div class="field"><label>نوع الرابط</label><select class="input" name="target_type">${[['none', 'بدون'], ['store', 'متجر (رقم المتجر)'], ['vertical', 'قطاع'], ['search', 'كلمة بحث']].map(([k, v]) => html`<option value="${k}" ${cur.target_type === k ? 'selected' : ''}>${v}</option>`)}</select></div>
      <div class="field"><label>قيمة الرابط</label><input class="input" name="target_value" maxlength="80" value="${cur.target_value}" placeholder="مثال: سوداني أو restaurant أو 4"></div>
      <div class="field"><label>القسم</label><select class="input" name="vertical">${Object.entries(SECTION_AR).map(([k, v]) => html`<option value="${k}" ${cur.vertical === k ? 'selected' : ''}>${v}</option>`)}</select></div>
      <div class="field"><label>المكان</label><select class="input" name="placement"><option value="top" ${cur.placement !== 'mid' ? 'selected' : ''}>أعلى الصفحة</option><option value="mid" ${cur.placement === 'mid' ? 'selected' : ''}>وسط الصفحة</option></select></div>
      <div class="field"><label>المدينة</label><select class="input" name="city_id" data-type="number"><option value="">كل المدن</option>${st.meta.cities.map((x) => html`<option value="${x.id}" ${cur.city_id === x.id ? 'selected' : ''}>${x.name_ar}</option>`)}</select></div>
      <div class="field"><label>صورة الخلفية (اختياري)</label><div class="row"><label class="btn btn-outline btn-sm grow"><input type="file" accept="image/*" class="sr-only" id="bimg">📷 رفع صورة</label><button type="button" class="btn btn-sm btn-ghost" id="bclr">إزالة</button></div></div>
      <label class="check"><input type="checkbox" name="active" ${cur.active ? 'checked' : ''}> ظاهر للعملاء</label></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const f = m.el.querySelector('#bf');
  const prev = () => { const d = formData(f); mount(m.el.querySelector('#bp'), bannerPreview({ ...cur, ...d, image: cur.image })); };
  prev(); f.addEventListener('input', prev); f.addEventListener('change', prev);
  m.el.querySelector('#bimg').addEventListener('change', async (e) => { try { cur.image = (await api.post('/api/uploads', { dataUrl: await fileToDataUrl(e.target.files[0], { maxDim: 1600 }) })).url; prev(); } catch (err) { errorToast(err); } });
  m.el.querySelector('#bclr').addEventListener('click', () => { cur.image = ''; prev(); });
  m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!f.reportValidity()) return;
    const d = formData(f);
    const body = { ...d, image: cur.image, active: !!d.active, subtitle: d.subtitle || '', emoji: d.emoji || '', target_value: d.target_value || '', sort: b?.sort };
    if (b) await api.put(`/api/admin/banners/${b.id}`, body); else await api.post('/api/admin/banners', body);
    m.close(); toast('تم الحفظ', 'success'); router.run();
  }));
}

// ---------------- Products moderation ----------------
async function pageProducts({ query }) {
  const c = shell('products', 'المنتجات والقوائم عبر كل المتاجر');
  if (!can('content.view')) return denied(c);
  const { products } = await api.get(`/api/admin/products?${qs(query)}`);
  const edit = can('content.manage');
  mount(c, html`<div class="filters"><input class="input search" name="q" placeholder="بحث بالمنتج أو المتجر…" value="${query.q || ''}">
      <select class="input" name="vertical"><option value="">كل القطاعات</option>${Object.entries(VERTICAL_AR).map(([k, v]) => html`<option value="${k}" ${query.vertical === k ? 'selected' : ''}>${v}</option>`)}</select>
      <select class="input" name="stock"><option value="">كل المخزون</option><option value="out" ${query.stock === 'out' ? 'selected' : ''}>غير متوفر</option></select>
      <select class="input" name="featured"><option value="">الكل</option><option value="1" ${query.featured === '1' ? 'selected' : ''}>المميزة</option></select>
      ${query.storeId ? html`<a class="chip active" href="#/products">المتجر #${query.storeId} ✕</a>` : ''}<button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th></th><th>المنتج</th><th>المتجر</th><th>السعر</th><th>المخزون</th><th>متوفر</th><th>مميز</th><th>منشور</th><th></th></tr></thead><tbody>
    ${products.length ? products.map((p) => html`<tr><td style="width:56px">${media(p.image, { emoji: '🛍️' })}<style>td .media{width:44px;height:44px;border-radius:10px}</style></td><td><b>${p.name}</b>${p.requires_rx ? html` <span class="badge red">℞</span>` : ''}<div class="tiny muted">${p.category_name || ''}</div></td>
      <td>${p.store_name}<div class="tiny muted">${VERTICAL_AR[p.vertical]}</div></td><td>${money(p.price)}</td><td class="num">${p.stock_qty ?? '∞'}</td>
      ${['in_stock', 'featured', 'active'].map((k) => html`<td><label class="switch"><input type="checkbox" data-flag="${k}" data-id="${p.id}" ${p[k] ? 'checked' : ''} ${edit ? '' : 'disabled'}><span></span></label></td>`)}
      <td>${edit ? html`<button class="btn btn-sm btn-outline" data-act="price" data-id="${p.id}">السعر</button>` : ''}</td></tr>`) : html`<tr><td colspan="9"><div class="empty">لا توجد منتجات</div></td></tr>`}</tbody></table></div>`);
  wireFilters(c, '#/products', { storeId: query.storeId });
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const save = async (p, patch) => { const r = await api.put(`/api/admin/products/${p.id}`, { ...p, ...patch, in_stock: !!(patch.in_stock ?? p.in_stock), featured: !!(patch.featured ?? p.featured), active: !!(patch.active ?? p.active), requires_rx: !!p.requires_rx }); Object.assign(p, r.product); };
  c.querySelectorAll('[data-flag]').forEach((sw) => sw.addEventListener('change', async () => {
    try { await save(byId[sw.dataset.id], { [sw.dataset.flag]: sw.checked }); toast('تم التحديث', 'success'); } catch (e) { sw.checked = !sw.checked; errorToast(e); }
  }));
  bind(c, {
    price: async (el) => {
      const p = byId[el.dataset.id];
      const m = modal({ title: `تعديل سعر: ${p.name}`, body: html`<div class="field"><label>السعر الجديد (ج.س)</label><input class="input" type="number" min="0" id="np" value="${p.price}"></div><div class="field"><label>كمية المخزون (فارغ = غير محدود)</label><input class="input" type="number" min="0" id="nq" value="${p.stock_qty ?? ''}"></div>`,
        foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => { const q = m.el.querySelector('#nq').value; await save(p, { price: Number(m.el.querySelector('#np').value), stock_qty: q === '' ? null : Number(q) }); m.close(); toast('تم الحفظ', 'success'); router.run(); }));
    },
  });
}

// ---------------- Promos ----------------
async function pagePromos() {
  const c = shell('promos', 'أكواد الخصم والعروض', can('content.manage') ? html`<button class="btn btn-primary" id="addp">+ كود جديد</button>` : '');
  if (!can('content.view')) return denied(c);
  const { promos } = await api.get('/api/admin/promos');
  const TYPE = { percent: 'نسبة %', fixed: 'مبلغ ثابت', free_delivery: 'توصيل مجاني' };
  mount(c, html`<div class="table-wrap"><table class="table"><thead><tr><th>الكود</th><th>الوصف</th><th>النوع</th><th>القيمة</th><th>الحد الأدنى</th><th>النطاق</th><th>الاستخدام</th><th>الانتهاء</th><th>الحالة</th><th></th></tr></thead><tbody>
    ${promos.map((p) => html`<tr><td><b class="num orange">${p.code}</b></td><td class="small">${p.description}</td><td>${TYPE[p.type]}</td><td>${p.type === 'percent' ? html`<span class="num">${p.value}%</span>${p.max_discount ? html`<div class="tiny muted">حتى ${money(p.max_discount)}</div>` : ''}` : p.type === 'fixed' ? money(p.value) : '—'}</td>
      <td>${money(p.min_subtotal)}</td><td class="small">${p.city_name || 'كل المدن'}${p.vertical ? ` · ${VERTICAL_AR[p.vertical]}` : ''}</td><td class="num">${p.used_count}${p.usage_limit ? ` / ${p.usage_limit}` : ''} <span class="tiny muted">(${p.per_user_limit}/عميل)</span></td>
      <td class="small">${p.ends_at ? fmtDay(p.ends_at) : '—'}${p.ends_at && new Date(p.ends_at) < new Date() ? html` <span class="badge red">منتهي</span>` : ''}</td><td>${p.active ? html`<span class="badge green">مفعل</span>` : html`<span class="badge">موقوف</span>`}</td>
      <td>${can('content.manage') ? html`<div class="row"><button class="btn btn-sm btn-outline" data-act="edit" data-id="${p.id}">تعديل</button><button class="btn btn-sm btn-ghost" data-act="del" data-id="${p.id}" aria-label="حذف">🗑</button></div>` : ''}</td></tr>`)}</tbody></table></div>`);
  bind(c, {
    edit: (el) => promoForm(promos.find((p) => p.id === Number(el.dataset.id))),
    del: async (el) => { if (await confirmDialog({ title: 'حذف الكود', message: 'الأكواد المستخدمة سابقاً يتم إيقافها بدلاً من حذفها.', danger: true, confirmText: 'حذف' })) { await api.del(`/api/admin/promos/${el.dataset.id}`).catch(errorToast); router.run(); } },
  });
  $('#addp')?.addEventListener('click', () => promoForm());
}
function promoForm(p = null) {
  const v = { code: '', description: '', type: 'percent', value: 10, max_discount: null, min_subtotal: 0, city_id: null, vertical: null, usage_limit: null, per_user_limit: 1, starts_at: null, ends_at: null, active: 1, ...p };
  const dt = (s) => (s ? new Date(s).toISOString().slice(0, 16) : '');
  const m = modal({
    title: p ? `تعديل ${p.code}` : 'كود خصم جديد', wide: true,
    body: html`<form id="pf" class="grid grid-2">
      <div class="field"><label>الكود</label><input class="input" name="code" dir="ltr" required pattern="[A-Za-z0-9_\\-]{3,30}" value="${v.code}" style="text-transform:uppercase"></div>
      <div class="field"><label>الوصف</label><input class="input" name="description" maxlength="160" value="${v.description}"></div>
      <div class="field"><label>النوع</label><select class="input" name="type">${[['percent', 'نسبة مئوية'], ['fixed', 'مبلغ ثابت'], ['free_delivery', 'توصيل مجاني']].map(([k, t]) => html`<option value="${k}" ${v.type === k ? 'selected' : ''}>${t}</option>`)}</select></div>
      <div class="field"><label>القيمة (% أو ج.س)</label><input class="input" type="number" min="0" name="value" data-type="number" value="${v.value}" required></div>
      <div class="field"><label>الحد الأقصى للخصم (للنسبة)</label><input class="input" type="number" min="0" name="max_discount" data-type="number" value="${v.max_discount ?? ''}"></div>
      <div class="field"><label>الحد الأدنى للسلة</label><input class="input" type="number" min="0" name="min_subtotal" data-type="number" value="${v.min_subtotal}" required></div>
      <div class="field"><label>المدينة</label><select class="input" name="city_id" data-type="number"><option value="">كل المدن</option>${st.meta.cities.map((x) => html`<option value="${x.id}" ${v.city_id === x.id ? 'selected' : ''}>${x.name_ar}</option>`)}</select></div>
      <div class="field"><label>القطاع</label><select class="input" name="vertical"><option value="">كل القطاعات</option>${Object.entries(VERTICAL_AR).map(([k, t]) => html`<option value="${k}" ${v.vertical === k ? 'selected' : ''}>${t}</option>`)}</select></div>
      <div class="field"><label>حد الاستخدام الكلي</label><input class="input" type="number" min="1" name="usage_limit" data-type="number" value="${v.usage_limit ?? ''}" placeholder="غير محدود"></div>
      <div class="field"><label>مرات الاستخدام لكل عميل</label><input class="input" type="number" min="1" name="per_user_limit" data-type="number" value="${v.per_user_limit}" required></div>
      <div class="field"><label>يبدأ</label><input class="input" type="datetime-local" name="starts_at" value="${dt(v.starts_at)}"></div>
      <div class="field"><label>ينتهي</label><input class="input" type="datetime-local" name="ends_at" value="${dt(v.ends_at)}"></div>
      <label class="check"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> مفعل</label></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#pf'); if (!f.reportValidity()) return;
    const b = formData(f);
    const body = { ...b, code: b.code.toUpperCase(), active: !!b.active, description: b.description || '', value: b.type === 'free_delivery' ? 0 : b.value };
    if (p) await api.put(`/api/admin/promos/${p.id}`, body); else await api.post('/api/admin/promos', body);
    m.close(); toast('تم الحفظ', 'success'); router.run();
  }));
}

// ---------------- Statistics («الإحصاء») — owner only ----------------
async function pageStats({ query }) {
  const c = shell('stats', '📊 الإحصاء');
  if (!isGM()) return denied(c);
  const period = query.period || '30d';
  const withDemo = query.demo === '1';
  const d = await api.get(`/api/admin/stats?period=${period}&demo=${withDemo ? 1 : 0}`);
  const n = (x) => Number(x || 0).toLocaleString('en-US');
  const sumStores = ['total', 'approved', 'pending', 'rejected', 'suspended', 'openNow', 'newInPeriod', 'withOrders'].reduce((o, k) => ({ ...o, [k]: d.stores.reduce((a, s) => a + s[k], 0) }), {});
  const v = d.visitors.customer;
  const wa = d.whatsapp;
  const pct = Math.min(100, Math.round((wa.service / wa.freeLimit) * 100));
  const kpi = (icon, label, value, sub) => html`<div class="stat"><span class="k">${icon} ${label}</span><span class="v num">${n(value)}</span><span class="tiny muted">${sub}</span></div>`;
  // numbers go in a <span class="num"> inside a normal cell (a class on the <td> itself would break the table layout)
  const tbl = (head, rows, foot = null) => html`<div class="table-wrap"><table class="table stats-t"><thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((x, i) => (i === 0 ? html`<td><b>${x}</b></td>` : html`<td class="c"><span class="num">${typeof x === 'number' ? n(x) : x}</span></td>`))}</tr>`)}</tbody>${foot ? html`<tfoot><tr>${foot.map((x, i) => (i === 0 ? html`<td><b>${x}</b></td>` : html`<td class="c"><b class="num">${n(x)}</b></td>`))}</tr></tfoot>` : ''}</table></div>`;
  const storeRows = d.stores.map((s) => [s.title, s.total, s.approved, s.pending, s.rejected, s.suspended, s.openNow, s.newInPeriod, s.withOrders]);
  const courierRow = [['المناديب', d.couriers.total, d.couriers.approved, d.couriers.pending, d.couriers.rejected, d.couriers.suspended, d.couriers.onlineNow, d.couriers.newInPeriod, d.couriers.deliveredInPeriod]];
  const cityRows = d.cities.map((r) => [r.city + (r.active ? '' : ' (غير مفعّلة)'), r.customers, r.restaurants, r.pharmacies, r.supermarkets, r.couriers]);
  const cityFoot = ['المجموع', ...['customers', 'restaurants', 'pharmacies', 'supermarkets', 'couriers'].map((k) => d.cities.reduce((a, r) => a + r[k], 0))];
  const userRows = [['إجمالي حسابات العملاء', d.users.total], ['نشطة', d.users.active], ['موقوفة', d.users.suspended], ['رقم الجوال موثّق', d.users.verified],
    [`حسابات جديدة (${d.label})`, d.users.newInPeriod], [`عملاء طلبوا (${d.label})`, d.users.orderedInPeriod], [`عملاء فتحوا التطبيق (${d.label})`, d.users.seenInPeriod]];
  const appRows = d.visitors.byApp.map((a) => [a.label, a.visitors, a.newVisitors, a.returning, a.signedIn, a.views]);

  mount(c, html`
    <div class="row wrap between" style="gap:.6rem">
      <div class="tabs" style="margin:0">${[['today', 'اليوم'], ['7d', '7 أيام'], ['30d', '30 يوم'], ['month', 'هذا الشهر'], ['all', 'منذ البداية']].map(([k, t]) => html`<a href="#/stats?period=${k}${withDemo ? '&demo=1' : ''}" class="${period === k ? 'active' : ''}">${t}</a>`)}</div>
      <div class="row wrap" style="gap:.5rem">
        <label class="check small"><input type="checkbox" id="sdemo" ${withDemo ? '' : 'checked'}> استبعاد البيانات التجريبية ${d.demo.users || d.demo.stores ? html`<span class="tiny muted">(${n(d.demo.users)} حساب، ${n(d.demo.stores)} متجر)</span>` : ''}</label>
        <button class="btn btn-sm btn-outline" data-act="refresh">🔄 تحديث</button><button class="btn btn-sm btn-dark" data-act="csv">⬇️ تصدير Excel (CSV)</button></div></div>
    <p class="tiny muted" style="margin:.5rem 0 1rem">الفترة: <b>${d.label}</b> (<span class="num">${d.from === '0000-01-01' ? 'كل البيانات' : d.from}</span> ← <span class="num">${d.to}</span>) بتوقيت الخرطوم · آخر تحديث ${new Date(d.generatedAt).toLocaleTimeString('ar-EG')} · الأرقام من قاعدة البيانات مباشرة</p>

    <div class="grid grid-3 stack-sm stats-kpis">
      ${kpi('👥', 'زوار التطبيق', v.visitors, `${d.label} · ${n(v.views)} مشاهدة صفحة`)}
      ${kpi('📱', 'مستخدمو التطبيق', d.users.total, `+${n(d.users.newInPeriod)} جديد في ${d.label}`)}
      ${kpi('🍽️', 'المطاعم', d.stores[0].total, `${n(d.stores[0].approved)} منشور · ${n(d.stores[0].pending)} قيد المراجعة`)}
      ${kpi('💊', 'الصيدليات', d.stores[1].total, `${n(d.stores[1].approved)} منشورة · ${n(d.stores[1].pending)} قيد المراجعة`)}
      ${kpi('🛒', 'السوبر ماركت', d.stores[2].total, `${n(d.stores[2].approved)} منشور · ${n(d.stores[2].pending)} قيد المراجعة`)}
      ${kpi('🛵', 'المناديب', d.couriers.total, `${n(d.couriers.approved)} معتمد · ${n(d.couriers.onlineNow)} متصل الآن`)}
    </div>

    <h3 class="stats-h">👥 زوار التطبيق</h3>
    ${d.trackingSince ? html`<p class="tiny muted">بدأ عدّ الزوار يوم <span class="num">${d.trackingSince}</span> — الفترات قبل هذا التاريخ لا تحتوي زوار.</p>` : html`<div class="alert info small">بدأ عدّ الزوار الآن — ستظهر الأرقام مع أول زيارات للتطبيق.</div>`}
    ${tbl(['التطبيق', 'زوار فريدون', 'زوار جدد', 'زوار عائدون', 'منهم مسجّلون دخول', 'مشاهدات الصفحات'], appRows)}
    <details style="margin-top:.5rem"><summary class="small muted">📅 زوار تطبيق العملاء يوماً بيوم</summary>${tbl(['اليوم', 'زوار فريدون', 'مشاهدات'], d.visitors.daily.map((x) => [x.day, x.visitors, x.views]))}</details>

    <h3 class="stats-h">📱 مستخدمو التطبيق (العملاء)</h3>
    ${tbl(['البند', 'العدد'], userRows)}
    <details style="margin-top:.5rem"><summary class="small muted">كل الحسابات حسب النوع</summary>${tbl(['النوع', 'العدد'], d.accounts.map((a) => [{ customer: 'عملاء', merchant: 'أصحاب متاجر', courier: 'مناديب', staff: 'موظفو الإدارة', super_admin: 'المدير العام' }[a.role] || a.role, a.n]))}</details>

    <h3 class="stats-h">🏪 المطاعم والصيدليات والسوبر ماركت</h3>
    ${tbl(['النوع', 'الإجمالي', 'منشورة (معتمدة)', 'قيد المراجعة', 'مرفوضة', 'موقوفة', 'فاتحة الآن', `جديدة (${d.label})`, `عليها طلبات (${d.label})`], storeRows, ['المجموع', sumStores.total, sumStores.approved, sumStores.pending, sumStores.rejected, sumStores.suspended, sumStores.openNow, sumStores.newInPeriod, sumStores.withOrders])}

    <h3 class="stats-h">🛵 المناديب</h3>
    ${tbl(['', 'الإجمالي', 'معتمدون', 'قيد المراجعة', 'مرفوضون', 'موقوفون', 'متصلون الآن', `جدد (${d.label})`, `وصّلوا طلبات (${d.label})`], courierRow)}

    <h3 class="stats-h">🏙️ حسب المدينة <span class="tiny muted">(المنشورة والمعتمدين فقط)</span></h3>
    ${tbl(['المدينة', 'العملاء', 'المطاعم', 'الصيدليات', 'السوبر ماركت', 'المناديب'], cityRows, cityFoot)}
    ${d.customersWithoutCity ? html`<p class="tiny muted">${n(d.customersWithoutCity)} عميل لم يحدد مدينة أو عنواناً بعد (غير محسوبين في جدول المدن).</p>` : ''}

    <h3 class="stats-h">💬 رسائل واتساب — شهر <span class="num">${wa.month}</span></h3>
    <div class="card">
      <div class="row between wrap"><b>رسائل خدمة العملاء: <span class="num">${n(wa.service)}</span> من <span class="num">${n(wa.freeLimit)}</span> مجانية</b><span class="badge ${wa.billable ? 'red' : pct >= 80 ? 'amber' : 'green'}">${wa.billable ? `بدأ الاحتساب — ${n(wa.billable)} رسالة مدفوعة` : `متبقي ${n(wa.serviceFreeLeft)} مجانية`}</span></div>
      <div class="wa-bar"><i style="width:${pct}%" class="${pct >= 100 ? 'full' : pct >= 80 ? 'warn' : ''}"></i></div>
      <div class="grid grid-4 stack-sm adstats" style="margin-top:.7rem"><div><span>رسائل مدفوعة</span><b class="num">${n(wa.billable)}</b></div><div><span>التكلفة التقديرية</span><b class="num">$${wa.estimateUsd.toFixed(2)}</b></div>
        <div><span>أرسلها التطبيق (ردود)</span><b class="num">${n(wa.sentByApp.replies)}</b></div><div><span>رموز تحقق</span><b class="num">${n(wa.sentByApp.otp)}</b></div></div>
      ${wa.byCategory.length ? tbl(['النوع (حسب فوترة Meta)', 'الرسائل', 'منها مدفوعة'], wa.byCategory.map((x) => [x.label, x.n, x.billable])) : ''}
      <p class="tiny muted" style="margin-top:.5rem">العدد من بيانات الفوترة التي ترسلها Meta مع كل رسالة، فهو مطابق لفاتورتها. كل رقم له ${n(wa.freeLimit)} رسالة خدمة مجانية في الشهر، وبعدها حوالي ${wa.rates.service}$ للرسالة. يصلك تنبيه عند 800 وعند بدء الاحتساب. بدأ العدّ من تاريخ هذا التحديث، فرسائل الشهر قبل التفعيل غير محسوبة.</p>
    </div>

    <details class="card flat" style="margin-top:1rem"><summary><b>📖 كيف نحسب كل رقم؟</b></summary><ul class="small" style="margin-top:.5rem;line-height:1.9">
      <li><b>زوار التطبيق:</b> الأجهزة المختلفة التي فتحت تطبيق العملاء في الفترة. الجهاز يُحسب مرة واحدة في الفترة مهما فتح من صفحات. لا نخزّن اسماً ولا رقماً ولا عنوان IP — فقط رمز مجهول مشفّر. برامج الزحف والروبوتات مستبعدة.</li>
      <li><b>زوار جدد:</b> أجهزة فتحت التطبيق لأول مرة داخل الفترة. <b>عائدون:</b> زاروه قبل الفترة ورجعوا.</li>
      <li><b>مستخدمو التطبيق:</b> حسابات العملاء المسجّلة فقط (أصحاب المتاجر والمناديب والإدارة في جداولهم).</li>
      <li><b>منشورة:</b> منشآت معتمدة وظاهرة للعملاء. <b>فاتحة الآن:</b> منشورة وفي ساعات عملها الآن ولم يوقفها صاحبها.</li>
      <li><b>المناديب المتصلون الآن:</b> معتمدون، حسابهم نشط، ومفعّلون «متاح» في تطبيقهم.</li>
      <li><b>البيانات التجريبية:</b> حسابات ومتاجر التجربة التي أنشئت مع التثبيت الأول — مستبعدة افتراضياً حتى تعكس الأرقام الواقع فقط.</li>
      <li>كل «إجمالي» يساوي مجموع حالاته بالضبط (مثلاً: المطاعم = منشورة + قيد المراجعة + مرفوضة + موقوفة).</li></ul></details>`);

  $('#sdemo').addEventListener('change', (e) => router.go(`#/stats?period=${period}${e.target.checked ? '' : '&demo=1'}`));
  bind(c, {
    refresh: () => router.run(),
    csv: () => {
      const esc = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
      const block = (title, head, rows) => [[title], head, ...rows, []];
      const lines = [
        [`إحصاء زول فود — ${d.label} (${d.from === '0000-01-01' ? 'كل البيانات' : d.from} إلى ${d.to}) — ${withDemo ? 'شامل' : 'بدون'} البيانات التجريبية`], [],
        ...block('زوار التطبيق', ['التطبيق', 'زوار فريدون', 'زوار جدد', 'زوار عائدون', 'مسجّلون دخول', 'مشاهدات'], appRows),
        ...block('مستخدمو التطبيق', ['البند', 'العدد'], userRows),
        ...block('المنشآت', ['النوع', 'الإجمالي', 'منشورة', 'قيد المراجعة', 'مرفوضة', 'موقوفة', 'فاتحة الآن', 'جديدة', 'عليها طلبات'], [...storeRows, ['المجموع', ...Object.values(sumStores)]]),
        ...block('المناديب', ['', 'الإجمالي', 'معتمدون', 'قيد المراجعة', 'مرفوضون', 'موقوفون', 'متصلون الآن', 'جدد', 'وصّلوا طلبات'], courierRow),
        ...block('حسب المدينة', ['المدينة', 'العملاء', 'المطاعم', 'الصيدليات', 'السوبر ماركت', 'المناديب'], [...cityRows, cityFoot]),
        ...block(`رسائل واتساب ${wa.month}`, ['البند', 'العدد'], [['رسائل خدمة العملاء', wa.service], ['الحد المجاني', wa.freeLimit], ['مدفوعة', wa.billable], ['التكلفة التقديرية $', wa.estimateUsd]]),
        ...block('زوار تطبيق العملاء يومياً', ['اليوم', 'زوار فريدون', 'مشاهدات'], d.visitors.daily.map((x) => [x.day, x.visitors, x.views])),
      ];
      const csv = '﻿' + lines.map((r) => r.map(esc).join(',')).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `tawseela-stats-${d.to}-${period}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('تم تنزيل ملف الإحصاء', 'success');
    },
  });
}

// ---------------- WhatsApp support tickets (routed by Sarah) ----------------
async function pageSupportTickets(c, query) {
  const status = query.status || 'open';
  const d = await api.get(`/api/admin/support-tickets?status=${status}`);
  const CLS = { open: 'amber', handled: 'green', closed: '' };
  const wa = (n, code) => `https://wa.me/${n}?text=${encodeURIComponent(`مرحباً، معك فريق خدمة عملاء زول فود بخصوص طلبك ${code}`)}`;
  mount(c, html`<div class="tabs">${d.desk ? html`<a href="#/chats">← محادثات التطبيق</a>` : html`<a href="#/complaints">← الشكاوى</a>`}${[['open', 'جديدة'], ['handled', 'تم الرد'], ['closed', 'مغلقة'], ['all', 'الكل']].map(([k, t]) => html`<a href="#/complaints?tab=whatsapp&status=${k}" class="${status === k ? 'active' : ''}">${t} ${k !== 'all' ? html`<span class="n num">${d.counts[k] || 0}</span>` : ''}</a>`)}</div>
    <div class="alert info small">${d.desk ? '💬 رسائل واتساب حوّلها ليك الموظف الإلكتروني اللي إنت مسؤول عن قسمه. اضغط «رد عبر واتساب» ثم «تم الرد»، ولو احتاجت قرار الإدارة اضغط «رفع للإدارة».' : '💬 رسائل وصلت لواتساب زول فود، وسارة صنّفتها وحوّلتها للقسم المختص. ما يحتاج بشر يتحول للموظف البشري المسؤول عن نفس القسم، ولو ما في موظف أو طلب الشخص «الإدارة» تجيك إنت. اضغط «رد عبر واتساب» ثم «تم الرد».'}</div>
    <div class="col gap-lg" style="margin-top:1rem">${d.tickets.length ? d.tickets.map((t) => html`<div class="card">
      <div class="row between wrap"><div class="row wrap"><b class="num">${t.code}</b><span class="badge">${t.dept_ar}</span><span class="badge ${CLS[t.status]}">${t.status_ar}</span></div><span class="tiny muted">${timeAgo(t.created_at)}</span></div>
      <p class="small" style="white-space:pre-line;overflow-wrap:anywhere;margin:.5rem 0">${t.body}</p>
      ${t.transcript?.length > 1 ? html`<details class="small"><summary class="muted">💬 المحادثة (${t.transcript.length} رسالة)</summary><div class="wa-log">${t.transcript.map((m) => html`<div class="wa-msg ${m.dir}"><span>${m.body}</span><small>${m.dir === 'out' ? (m.by_layer?.startsWith('ai') ? '🤖 ذكي' : m.by_layer === 'rules' ? '⚡ فوري' : '') : ''} ${timeAgo(m.created_at)}</small></div>`)}</div></details>` : ''}
      <div class="tiny muted">${t.user_name ? `العميل: ${t.user_name} · ` : 'رقم غير مسجّل · '}<span class="num" dir="ltr">+${t.wa_phone}</span> · القسم: ${t.assignee_ar}${t.with_ar ? html` · <b>لدى: ${t.with_ar}</b>` : ''}</div>
      ${t.note ? html`<div class="alert small" style="margin-top:.4rem">${t.note}</div>` : ''}
      <div class="row wrap" style="margin-top:.6rem"><a class="btn btn-sm btn-success" target="_blank" rel="noopener" href="${wa(t.wa_phone, t.code)}">💬 رد عبر واتساب</a>
        ${t.status === 'open' ? html`<button class="btn btn-sm btn-primary" data-act="st" data-id="${t.id}" data-s="handled">✓ تم الرد</button>` : ''}
        ${d.desk && t.status === 'open' && t.human_level !== 'management' ? html`<button class="btn btn-sm btn-outline" data-act="mgmt" data-id="${t.id}">🧑🏾‍💼 رفع للإدارة</button>` : ''}
        ${t.status !== 'closed' ? html`<button class="btn btn-sm btn-ghost" data-act="st" data-id="${t.id}" data-s="closed">إغلاق</button>` : html`<button class="btn btn-sm btn-ghost" data-act="st" data-id="${t.id}" data-s="open">إعادة فتح</button>`}</div></div>`)
      : html`<div class="empty"><div class="big">💬</div>لا توجد رسائل في هذا القسم</div>`}</div>`);
  bind(c, {
    mgmt: async (el) => { if (await confirmDialog({ title: 'رفع الرسالة للإدارة', message: 'ستتحول للمدير العام ليرد عليها.', confirmText: 'رفع للإدارة' })) await busy(el, async () => { await api.post(`/api/admin/support-tickets/${el.dataset.id}/to-management`, {}); toast('رفعتها للإدارة', 'success'); refreshBadges(); router.run(); }); },
    st: async (el) => {
      let note = '';
      if (el.dataset.s === 'handled') { note = await confirmDialog({ title: 'تم الرد على العميل', message: 'ملاحظة داخلية مختصرة عن الرد (اختياري).', confirmText: 'حفظ', input: { label: 'الملاحظة', required: false } }); if (note === false) return; }
      await busy(el, async () => { await api.post(`/api/admin/support-tickets/${el.dataset.id}`, { status: el.dataset.s, note: note || '' }); toast('تم', 'success'); refreshBadges(); router.run(); });
    },
  });
}

// ---------------- Promotions (packages, slots, pay-on-results) ----------------
const ADS_CLS = { renewal_due: 'red', submitted: 'amber', scheduled: 'orange', active: 'green', paused: '', rejected: 'red', expired: '', cancelled: '' };
const adPreview = (b) => html`<div class="adprev ${b.image ? 'has-img' : `grad-${b.theme || 'orange'}`}" style="${b.image ? raw(`background-image:url('${encodeURI(b.image)}')`) : ''}"><span class="chip">إعلان</span><div><h3>${b.title}</h3><p>${b.subtitle || ''}</p></div><span class="cta">اطلب الآن ←</span></div>`;

async function pageAds({ query }) {
  const gm = isGM();
  const c = shell('ads', 'الإعلانات والتميز');
  if (!can('content.view')) return denied(c);
  const status = query.status || 'submitted';
  const d = await api.get(`/api/admin/ads?status=${status}`);
  const cfg = d.config, sm = d.summary, cnt = sm.counts;
  const manage = can('content.manage');
  const tabs = [['submitted', 'بانتظار التأكيد', cnt.submitted || 0], ['live', 'الجارية', (cnt.active || 0) + (cnt.scheduled || 0) + (cnt.paused || 0)], ['renewal_due', 'فواتير تجديد', cnt.renewal_due || 0], ['all', 'الكل', null], ...(gm ? [['sponsors', '🤝 الرعاة والمعلنين', d.sponsors.length]] : [])];
  const dis = gm ? '' : 'disabled';
  mount(c, html`
    <div class="alert info small">📣 ثلاث طرق للترويج: <b>باقات</b> (سعر أسبوعي ثابت) · <b>حجز مساحات</b> (عدد محدود لكل مدينة، والمركز الأول أغلى) · <b>ادفع على النتيجة</b> (نسبة من الطلبات القادمة من الإعلان، تُضاف لكشف التسوية). كل إعلان يظهر للعميل بعلامة «مميز» أو «إعلان».</div>
    <div class="grid grid-4 stack-sm" style="margin-top:1rem">
      <div class="stat accent"><span class="k">إيراد الإعلانات (30 يوم)</span><span class="v">${money(sm.total)}</span></div>
      <div class="stat"><span class="k">باقات ومساحات مدفوعة</span><span class="v">${money(sm.paidRevenue)}</span><span class="tiny muted"><span class="num">${sm.paidCampaigns}</span> حملة</span></div>
      <div class="stat"><span class="k">رسوم «ادفع على النتيجة»</span><span class="v">${money(sm.performanceFees)}</span><span class="tiny muted"><span class="num">${sm.performanceOrders}</span> طلب</span></div>
      <div class="stat dark"><span class="k">حملات نشطة الآن</span><span class="v num">${cnt.active || 0}</span></div></div>
    <div class="grid grid-3 stack-sm" style="margin-top:.6rem">
      <div class="stat"><span class="k">🤝 الرعاة (30 يوم)</span><span class="v">${money(sm.sponsorRevenue)}</span><span class="tiny muted"><span class="num">${sm.sponsorDeals}</span> عقد</span></div>
      <div class="stat"><span class="k">🔁 اشتراكات شهرية جارية</span><span class="v num">${sm.activeSubscriptions}</span></div>
      <div class="stat"><span class="k">${seal(16)} متاجر موثّقة</span><span class="v num">${sm.verifiedStores}</span></div></div>
    <div class="tabs" style="margin-top:1rem">${tabs.map(([k, t, n]) => html`<a href="#/ads?status=${k}" class="${status === k ? 'active' : ''}">${t} ${n !== null ? html`<span class="n num">${n}</span>` : ''}</a>`)}</div>
    ${status === 'sponsors' ? sponsorsTable(d.sponsors, gm) : html`<div class="table-wrap"><table class="table"><thead><tr><th>المتجر</th><th>النوع</th><th>الفترة</th><th>المبلغ</th><th>الحالة</th><th>الأداء</th><th></th></tr></thead><tbody>
      ${d.campaigns.length ? d.campaigns.map((a) => html`<tr>
        <td><b>${a.storeName}</b><div class="tiny muted">${a.cityName}</div></td>
        <td>${a.kind === 'badge' ? html`${seal(16)} متجر موثّق` : a.kind === 'package' ? a.packageAr : a.kind === 'slot' ? html`${a.placementAr}<div class="tiny muted">المركز <span class="num">${a.position}</span></div>` : html`🎯 ادفع على النتيجة <span class="tiny muted num">${a.pct}%</span>`}${a.months ? html`<div class="tiny muted">🔁 اشتراك <span class="num">${a.months}</span> شهر${a.renewalOf ? ' — تجديد' : ''}${a.autoRenew ? ' · تجديد تلقائي' : ''}</div>` : ''}</td>
        <td class="small">${a.kind === 'performance' ? html`منذ <span class="num">${a.startsAt}</span>` : html`<span class="num">${a.startsAt}</span><div class="tiny muted">حتى <span class="num">${a.endsAt}</span></div>`}</td>
        <td>${a.kind === 'performance' ? html`<span class="tiny muted">رسوم: </span>${money(a.fees)}` : html`${money(a.price)}${a.ref ? html`<div class="tiny muted num" dir="ltr">${a.ref}</div>` : ''}`}</td>
        <td><span class="badge ${ADS_CLS[a.status]}">${a.statusAr}</span>${a.note ? html`<div class="tiny muted">${a.note}</div>` : ''}</td>
        <td class="small">👁 <span class="num">${a.impressions}</span> · 👆 <span class="num">${a.clicks}</span> <span class="tiny muted">(${a.ctr}%)</span><div>🧾 <span class="num">${a.orders}</span> · ${money(a.ordersValue)}</div></td>
        <td><div class="row wrap gap-xs">
          ${a.receipt ? html`<button class="btn btn-sm btn-outline" data-act="rcpt" data-file="${a.receipt}">👁 الإيصال</button>` : ''}
          ${a.banner ? html`<button class="btn btn-sm btn-ghost" data-act="prev" data-id="${a.id}">🖼️ البانر</button>` : ''}
          ${manage && a.status === 'submitted' ? html`<button class="btn btn-sm btn-success" data-act="decide" data-a="approve" data-id="${a.id}">✓ تأكيد وتفعيل</button><button class="btn btn-sm btn-danger" data-act="decide" data-a="reject" data-id="${a.id}">✕ رفض</button>${gm && a.kind !== 'performance' ? html`<button class="btn btn-sm btn-ghost" data-act="decide" data-a="free" data-id="${a.id}">🎁 مجاناً</button>` : ''}` : ''}
          ${manage && ['active', 'scheduled'].includes(a.status) ? html`<button class="btn btn-sm btn-ghost" data-act="decide" data-a="pause" data-id="${a.id}">⏸ إيقاف</button>` : ''}
          ${manage && a.status === 'paused' ? html`<button class="btn btn-sm btn-ghost" data-act="decide" data-a="resume" data-id="${a.id}">▶ استئناف</button>` : ''}
          ${gm && ['active', 'scheduled', 'paused'].includes(a.status) ? html`<button class="btn btn-sm btn-ghost" data-act="decide" data-a="cancel" data-id="${a.id}">🗑 إلغاء</button>` : ''}</div></td></tr>`)
      : html`<tr><td colspan="7"><div class="empty">لا توجد حملات في هذا القسم</div></td></tr>`}</tbody></table></div>`}

    <h3 style="margin:1.4rem 0 .6rem">⚙️ إعدادات الإعلانات ${gm ? '' : html`<span class="tiny muted">(للمدير العام فقط)</span>`}</h3>
    <form id="adf" class="card" style="max-width:900px">
      ${!d.bank ? html`<div class="alert warn small">أضف حساب زول فود البنكي من <a class="orange bold" href="#/reg-fees">رسوم التسجيل والأكواد</a> قبل تفعيل الباقات — المتاجر بتحوّل له.</div>` : ''}
      <label class="check"><input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''} ${dis}> <b>تفعيل الباقات وحجز المساحات</b></label>
      <h4 style="margin:.8rem 0 .4rem">🎉 خصم الإطلاق</h4>
      <div class="grid grid-3 stack-sm">
        <div class="field"><label>نسبة الخصم %</label><input class="input" type="number" min="0" max="90" name="launch_pct" value="${cfg.launch.pct}" ${dis}><span class="hint">0 = بدون خصم</span></div>
        <div class="field"><label>مدة العرض (أيام)</label><input class="input" type="number" min="1" max="120" name="launch_days" value="${cfg.launch.days}" ${dis}></div>
        <div class="field"><label>الحالة</label><div class="small" style="padding-top:.5rem">${d.launch ? html`✅ ساري حتى نهاية <b class="num">${d.launch.until}</b>` : cfg.launch.from ? html`انتهى العرض` : html`يبدأ تلقائياً يوم تفعيل الإعلانات`}</div>
          ${cfg.launch.from ? html`<label class="check tiny"><input type="checkbox" name="launch_restart" ${dis}> ابدأ العرض من جديد اليوم</label>` : ''}</div></div>
      <p class="hint">الخصم يُحسب على أي حجز يتم خلال فترة العرض، والمتجر يحتفظ بالسعر المخفّض لكامل مدة الحملة.</p>
      <div class="card flat" style="margin-top:.8rem;border:1.5px solid var(--orange)">
      <h4 style="margin:0 0 .3rem">💰 الأسعار بالجنيه السوداني</h4>
      <p class="hint" style="margin-bottom:.6rem">اكتب السعر بالجنيه مباشرة. الحملات المحجوزة تحتفظ بسعرها، والسعر الجديد للحجوزات والتجديدات الجاية. خصم الإطلاق وخصومات الاشتراك تنطبق على الأسعار دي.</p>
      <b class="small">🎁 الباقات — لكل أسبوع</b>
      <div class="grid grid-3 stack-sm" style="margin:.3rem 0 .6rem">${Object.entries(d.packages).map(([k, p]) => html`<div class="field"><label>${p.icon} ${p.ar}</label><input class="input num" type="number" step="any" min="100" name="pkg_${k}" value="${cfg.sdg.packages[k]}" ${dis}><span class="hint">الشهر ≈ <b data-month="pkg_${k}">${moneyText(Math.round(cfg.sdg.packages[k] * 4 * (1 - cfg.subscription.monthOff / 100) / 100) * 100)}</b> (بعد خصم الاشتراك)</span></div>`)}</div>
      <b class="small">📅 المساحات — المركز الأول لكل أسبوع</b>
      <div class="grid grid-4 stack-sm" style="margin:.3rem 0 .6rem">${Object.entries(d.placements).map(([k, p]) => html`<div class="field"><label>${p.icon} ${p.ar}</label><input class="input num" type="number" step="any" min="100" name="price_${k}" value="${cfg.sdg.slots[k]}" ${dis}></div>`)}</div>
      <b class="small">${seal(16)} شارة «متجر موثّق» — لكل شهر</b>
      <div class="grid grid-3 stack-sm" style="margin-top:.3rem"><div class="field"><label>سعر التوثيق الشهري (ج.س)</label><input class="input num" type="number" step="any" min="100" name="badge_sdg" value="${cfg.sdg.badge}" ${dis}>
        <span class="hint">3 شهور = <b data-badge="3"></b> · 6 شهور = <b data-badge="6"></b></span></div></div></div>
      <h4 style="margin:.8rem 0 .4rem">📅 المساحات (لكل مدينة)</h4>
      <div class="grid grid-4 stack-sm">${Object.entries(d.placements).map(([k, p]) => html`<div class="card flat"><b>${p.icon} ${p.ar}</b>
        <div class="field" style="margin-top:.4rem"><label>عدد الأماكن</label><input class="input" type="number" min="1" max="20" name="cap_${k}" value="${cfg.slots[k].capacity}" ${dis}></div></div>`)}</div>
      <div class="grid grid-2 stack-sm" style="margin-top:.6rem">
        <div class="field"><label>تخفيض كل مركز أقل %</label><input class="input" type="number" min="0" max="30" name="positionStep" value="${cfg.positionStep}" ${dis}><span class="hint">مثال 15: المركز الثاني أرخص 15%، والثالث 30%… (الحد الأدنى نصف السعر)</span></div>
        <div class="field"><label>أقصى مدة حجز (أسابيع)</label><input class="input" type="number" min="1" max="52" name="maxWeeks" value="${cfg.maxWeeks}" ${dis}></div></div>
      <h4 style="margin:.8rem 0 .4rem">🎯 ادفع على النتيجة</h4>
      <div class="grid grid-3 stack-sm">
        <label class="check"><input type="checkbox" name="perf_enabled" ${cfg.performance.enabled ? 'checked' : ''} ${dis}> تفعيل الخدمة</label>
        <div class="field"><label>النسبة من قيمة الأصناف %</label><input class="input" type="number" step="0.5" min="0.5" max="30" name="perf_pct" value="${cfg.performance.pct}" ${dis}></div>
        <div class="field"><label>أقصى عدد متاجر في «مقترح لك»</label><input class="input" type="number" min="1" max="20" name="perf_homeMax" value="${cfg.performance.homeMax}" ${dis}></div></div>
      <label class="check"><input type="checkbox" name="perf_auto" ${cfg.performance.autoApprove ? 'checked' : ''} ${dis}> تفعيل تلقائي بدون مراجعة (المتجر يبدأ فوراً)</label>
      <h4 style="margin:.8rem 0 .4rem">🔁 الاشتراك الشهري (دخل ثابت)</h4>
      <p class="hint" style="margin-bottom:.4rem">الشهر = 4 أسابيع بسعر الباقة الأسبوعي ناقص الخصم. سعر الاشتراك ثابت حتى في المواسم، والمتجر المشترك مكانه محجوز ليه طول ما التجديد التلقائي شغّال.</p>
      <div class="grid grid-3 stack-sm">
        <div class="field"><label>خصم شهر واحد %</label><input class="input" type="number" min="0" max="60" name="sub_monthOff" value="${cfg.subscription.monthOff}" ${dis}></div>
        <div class="field"><label>خصم 3 شهور %</label><input class="input" type="number" min="0" max="60" name="sub_m3Off" value="${cfg.subscription.m3Off}" ${dis}></div>
        <div class="field"><label>خصم 6 شهور %</label><input class="input" type="number" min="0" max="60" name="sub_m6Off" value="${cfg.subscription.m6Off}" ${dis}></div>
        <div class="field"><label>فاتورة التجديد قبل النهاية بـ (أيام)</label><input class="input" type="number" min="1" max="14" name="sub_renewDays" value="${cfg.subscription.renewDays}" ${dis}></div>
        <div class="field"><label>مهلة الدفع بعد البداية (أيام)</label><input class="input" type="number" min="1" max="14" name="sub_graceDays" value="${cfg.subscription.graceDays}" ${dis}></div></div>
      <h4 style="margin:.8rem 0 .4rem">${seal(18)} شارة «متجر موثّق»</h4>
      <p class="small muted">السعر في «💰 الأسعار بالجنيه» فوق. قبل التفعيل بتراجع: السجل/الرخصة، الموقع، حساب التحويل باسم المتجر، والتزامه بالتسويات.</p>
      <h4 style="margin:.8rem 0 .4rem">🌙 أسعار المواسم (للحجز الأسبوعي)</h4>
      <p class="hint" style="margin-bottom:.4rem">أي أسبوع يلمس موسم بيزيد سعره بالنسبة دي (الأعلى بس لو اتنين). التواريخ الهجرية تقريبية — عدّلها لما تتأكد.</p>
      <div id="seasons">${cfg.seasons.map((x, i) => seasonRow(x, i, dis))}</div>
      ${gm ? html`<button type="button" class="btn btn-sm btn-outline" data-act="addseason">+ موسم</button>` : ''}
      <div class="grid grid-3 stack-sm" style="margin-top:.6rem">
        <label class="check"><input type="checkbox" name="pay_on" ${cfg.payday.on ? 'checked' : ''} ${dis}> 💵 أول الشهر (المرتبات)</label>
        <div class="field"><label>أول كم يوم</label><input class="input" type="number" min="1" max="15" name="pay_days" value="${cfg.payday.days}" ${dis}></div>
        <div class="field"><label>الزيادة %</label><input class="input" type="number" min="0" max="200" name="pay_pct" value="${cfg.payday.pct}" ${dis}></div></div>
      <h4 style="margin:.8rem 0 .4rem">🏙️ معامل السعر حسب المدينة</h4>
      <p class="hint" style="margin-bottom:.4rem">1 = السعر الأساسي. مثال: الخرطوم 1.5 (أغلى 50%)، المدن الصغيرة 0.6.</p>
      <div class="grid grid-4 stack-sm">${st.meta.cities.filter((x) => x.active).map((x) => html`<div class="field"><label>${x.name_ar}</label><input class="input" type="number" step="0.1" min="0.2" max="5" name="cf_${x.id}" value="${cfg.cityFactors[x.id] ?? 1}" ${dis}></div>`)}</div>
      ${gm ? html`<button class="btn btn-primary" style="margin-top:.8rem" id="adsave">حفظ إعدادات الإعلانات</button>` : ''}</form>`);
  bind(c, {
    addseason: () => { const box = $('#seasons'); box.insertAdjacentHTML('beforeend', String(seasonRow({ name: '', from: '', to: '', pct: 30, on: true }, box.children.length, ''))); },
    delseason: (el) => el.closest('.season-row').remove(),
    sponsor: (el) => sponsorDialog(d.sponsors.find((x) => x.id === Number(el.dataset.id)) || null),
    simg: (el) => modal({ title: 'صورة الإعلان', body: html`<img src="${el.dataset.src}" alt="" style="width:100%;border-radius:12px">` }),
    rcpt: (el) => viewFile(el.dataset.file, /\.pdf$/i.test(el.dataset.file) ? 'application/pdf' : 'image/*'),
    prev: (el) => { const a = d.campaigns.find((x) => x.id === Number(el.dataset.id)); modal({ title: `بانر ${a.storeName}`, body: adPreview(a.banner) }); },
    decide: async (el) => {
      const act = el.dataset.a, id = el.dataset.id;
      const a = d.campaigns.find((x) => x.id === Number(id));
      let note = '';
      if (['approve', 'free'].includes(act) && (a.kind === 'badge' || (a.package === 'platinum' && a.months > 0))) { if (!(await badgeChecklist(a, act === 'free'))) return; }
      else if (act === 'approve') { if (!(await confirmDialog({ title: 'تأكيد وتفعيل الحملة', message: a.price ? `تأكدت أن ${moneyText(a.price)} وصلت لحساب زول فود ورقم العملية مطابق، وراجعت البانر؟` : 'تفعيل الحملة؟', confirmText: 'نعم، فعّل' }))) return; }
      else if (act === 'reject') { note = await confirmDialog({ title: 'رفض طلب الترويج', message: 'السبب سيظهر للمتجر.', confirmText: 'رفض', danger: true, choices: ['المبلغ لم يصل لحساب زول فود', 'رقم العملية غير مطابق', 'محتوى البانر غير مناسب', 'الإيصال غير واضح'], input: { label: 'السبب', required: true, min: 3 } }); if (!note) return; }
      else if (act === 'cancel') { note = await confirmDialog({ title: 'إلغاء الحملة', message: 'سيتوقف ظهورها فوراً. أي استرداد يتم خارج التطبيق.', confirmText: 'إلغاء الحملة', danger: true, input: { label: 'السبب', required: true, min: 3 } }); if (!note) return; }
      else if (act === 'free') { note = await confirmDialog({ title: 'تفعيل مجاني', message: 'الحملة تتفعّل بدون دفع (مثلاً خلال فترة الإطلاق).', confirmText: 'تفعيل مجاناً', input: { label: 'ملاحظة', required: false } }); if (note === false || note === null) return; }
      const fake = act === 'reject' && a.price > 0 && a.status === 'submitted' ? await askFake('المتجر') : false;
      await busy(el, async () => { await api.post(`/api/admin/ads/${id}/decide`, { action: act, note: typeof note === 'string' ? note : '', fake }); toast('تم', 'success'); refreshBadges(); router.run(); });
    },
  });
  // live pound preview while the owner edits dollar prices or the rate
  const preview = () => {
    const f = $('#adf'), val = (n) => Number(f.querySelector(`[name="${n}"]`)?.value) || 0;
    const r100 = (n) => Math.round(n / 100) * 100;
    f.querySelectorAll('[data-month]').forEach((b) => { b.textContent = moneyText(r100(val(b.dataset.month) * 4 * (1 - val('sub_monthOff') / 100))); });
    f.querySelectorAll('[data-badge]').forEach((b) => { const m = Number(b.dataset.badge); b.textContent = moneyText(r100(val('badge_sdg') * m * (1 - val(m >= 6 ? 'sub_m6Off' : 'sub_m3Off') / 100))); });
  };
  $('#adf').addEventListener('input', preview);
  preview();
  $('#adf').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#adsave'), async () => {
      const f = $('#adf'); const g = (n) => f.querySelector(`[name="${n}"]`);
      const num = (n) => Number(g(n).value);
      const body = {
        launch: { pct: num('launch_pct'), days: num('launch_days') || 30, restart: !!g('launch_restart')?.checked },
        enabled: g('enabled').checked, positionStep: num('positionStep'), maxWeeks: num('maxWeeks'),
        sdg: { packages: Object.fromEntries(Object.keys(d.packages).map((k) => [k, Math.round(num(`pkg_${k}`))])), slots: Object.fromEntries(Object.keys(d.placements).map((k) => [k, Math.round(num(`price_${k}`))])), badge: Math.round(num('badge_sdg')) },
        slots: Object.fromEntries(Object.keys(d.placements).map((k) => [k, { capacity: num(`cap_${k}`) }])),
        performance: { enabled: g('perf_enabled').checked, pct: num('perf_pct'), homeMax: num('perf_homeMax'), autoApprove: g('perf_auto').checked },
        cityFactors: Object.fromEntries(st.meta.cities.filter((x) => x.active).map((x) => [x.id, num(`cf_${x.id}`) || 1])),
        subscription: { monthOff: num('sub_monthOff'), m3Off: num('sub_m3Off'), m6Off: num('sub_m6Off'), renewDays: num('sub_renewDays') || 5, graceDays: num('sub_graceDays') || 3 },
        payday: { on: g('pay_on').checked, days: num('pay_days') || 7, pct: num('pay_pct') },
        seasons: [...f.querySelectorAll('.season-row')].map((r) => ({ id: r.dataset.id || undefined, name: r.querySelector('[data-f=name]').value.trim(), from: r.querySelector('[data-f=from]').value, to: r.querySelector('[data-f=to]').value, pct: Number(r.querySelector('[data-f=pct]').value) || 0, on: r.querySelector('[data-f=on]').checked })).filter((x) => x.name && x.from && x.to),
      };
      await api.put('/api/admin/ads/config', body); toast('تم حفظ إعدادات الإعلانات', 'success'); router.run();
    });
  });
}

const seasonRow = (x, i, dis) => html`<div class="season-row row wrap" data-id="${x.id || ''}" style="gap:.4rem;align-items:end;margin-bottom:.4rem">
  <label class="check"><input type="checkbox" data-f="on" ${x.on !== false ? 'checked' : ''} ${dis}></label>
  <div class="field grow" style="min-width:120px"><label>الموسم</label><input class="input" data-f="name" maxlength="30" value="${x.name}" placeholder="مثلاً: رمضان" ${dis}></div>
  <div class="field"><label>من</label><input class="input" type="date" data-f="from" value="${x.from}" ${dis}></div>
  <div class="field"><label>إلى</label><input class="input" type="date" data-f="to" value="${x.to}" ${dis}></div>
  <div class="field" style="width:90px"><label>زيادة %</label><input class="input" type="number" min="0" max="200" data-f="pct" value="${x.pct}" ${dis}></div>
  ${dis ? '' : html`<button type="button" class="btn btn-sm btn-ghost" data-act="delseason">✕</button>`}</div>`;

/** Before switching the verified badge on, the reviewer ticks every check the customer is told about. */
function badgeChecklist(a, free = false) {
  return new Promise((resolve) => {
    let done = false;
    const items = ['السجل التجاري / الرخصة سارية وباسم المتجر', ...(a.vertical === 'pharmacy' ? ['ترخيص الصيدلي / الصيدلية ساري'] : []), 'موقع المتجر الحقيقي ورقم التواصل صحيحين', 'حساب التحويل باسم المتجر نفسه', 'المتجر ملتزم بالتسويات وما عليه مخالفات', ...(free ? [] : [`المبلغ ${a.price ? moneyText(a.price) : ''} وصل لحساب زول فود ورقم العملية مطابق`])];
    const m = modal({ title: html`${seal(20)} ${a.package === 'platinum' && a.months > 0 ? 'تفعيل البلاتينية + توثيق' : 'توثيق'} ${a.storeName}`, body: html`<p class="small muted" style="margin-bottom:.6rem">${a.package === 'platinum' && a.months > 0 ? 'الاشتراك الشهري في الباقة البلاتينية فيه شارة التوثيق هدية لمدة شهر، و' : ''}العميل بيشوف إن زول فود راجعت النقاط دي — علّم عليها كلها بعد ما تتأكد.</p>
      ${items.map((t, i) => html`<label class="check" style="margin:.35rem 0"><input type="checkbox" data-ck="${i}"> ${t}</label>`)}`,
    foot: html`<button class="btn btn-primary" id="bk-ok" disabled>${a.package === 'platinum' && a.months > 0 ? '✓ فعّل الباقة ووثّق المتجر' : '✓ وثّق المتجر'}</button><button class="btn btn-ghost" data-close>إلغاء</button>`, onClose: () => { if (!done) resolve(false); } });
    const ok = m.el.querySelector('#bk-ok');
    m.el.querySelectorAll('[data-ck]').forEach((c) => c.addEventListener('change', () => { ok.disabled = ![...m.el.querySelectorAll('[data-ck]')].every((x) => x.checked); }));
    ok.addEventListener('click', () => { done = true; m.close(); resolve(true); });
  });
}

/** 🤝 Sponsors that are not stores: contracts, banners, results. */
function sponsorsTable(list, gm) {
  return html`<div class="alert info small">🤝 معلنين من خارج المتاجر (شركات الاتصالات، البنوك، المحافظ، الطيران، شركات التحويل…). سجّل العقد هنا: البانر يظهر في المدة المحددة بعلامة «إعلان»، والمبلغ يدخل إيراد الإعلانات في الحسابات مرة واحدة.</div>
    ${gm ? html`<button class="btn btn-primary" style="margin:.6rem 0" data-act="sponsor" data-id="0">+ إضافة معلن / عقد رعاية</button>` : ''}
    <div class="table-wrap"><table class="table"><thead><tr><th>المعلن</th><th>المكان</th><th>الفترة</th><th>المبلغ</th><th>الحالة</th><th>الأداء</th><th></th></tr></thead><tbody>
    ${list.length ? list.map((x) => html`<tr><td><b>${x.advertiser}</b><div class="tiny muted">${x.contact || ''} · ${x.cityName}</div></td>
      <td class="small">${x.placement === 'banner' ? '🖼️ البانر العلوي' : '🎞️ بانر الوسط'}<div class="tiny muted">${x.title}</div></td>
      <td class="small"><span class="num">${x.starts_at}</span><div class="tiny muted">حتى <span class="num">${x.ends_at}</span></div></td>
      <td>${money(x.amount)}${x.pay_ref ? html`<div class="tiny muted num" dir="ltr">${x.pay_ref}</div>` : ''}${x.amount && !x.paid_at ? html`<div class="tiny red">بانتظار الدفع</div>` : ''}</td>
      <td>${x.live ? html`<span class="badge green">ظاهر الآن</span>` : html`<span class="badge">${{ active: 'مجدول / منتهي', paused: 'موقوف', cancelled: 'ملغي' }[x.status]}</span>`}</td>
      <td class="small">👁 <span class="num">${x.impressions}</span> · 👆 <span class="num">${x.clicks}</span> <span class="tiny muted">(${x.ctr}%)</span></td>
      <td><div class="row wrap gap-xs">${x.image ? html`<button class="btn btn-sm btn-ghost" data-act="simg" data-src="${x.image}">🖼️</button>` : ''}${gm ? html`<button class="btn btn-sm btn-outline" data-act="sponsor" data-id="${x.id}">تعديل</button>` : ''}</div></td></tr>`)
    : html`<tr><td colspan="7"><div class="empty">لا يوجد رعاة بعد — أول عقد مع شركة اتصالات أو بنك ممكن يعادل دخل عشرات المتاجر</div></td></tr>`}</tbody></table></div>`;
}
function sponsorDialog(x) {
  const today = new Date().toISOString().slice(0, 10);
  let img = null;
  const v = x || { advertiser: '', contact: '', city_id: null, placement: 'banner', title: '', subtitle: '', link: '', theme: 'black', starts_at: today, ends_at: '', amount: 0, pay_ref: '', status: 'active', note: '' };
  const m = modal({ title: x ? `تعديل — ${x.advertiser}` : '🤝 معلن / عقد رعاية جديد', wide: true, body: html`<form id="spf" class="grid grid-2 stack-sm">
    <div class="field"><label>اسم المعلن</label><input class="input" name="advertiser" maxlength="60" value="${v.advertiser}" required></div>
    <div class="field"><label>جهة التواصل (اختياري)</label><input class="input" name="contact" maxlength="80" value="${v.contact}"></div>
    <div class="field"><label>المدينة</label><select class="input" name="cityId"><option value="">كل المدن</option>${st.meta.cities.map((c) => html`<option value="${c.id}" ${v.city_id === c.id ? 'selected' : ''}>${c.name_ar}</option>`)}</select></div>
    <div class="field"><label>المكان</label><select class="input" name="placement"><option value="banner" ${v.placement === 'banner' ? 'selected' : ''}>🖼️ البانر العلوي</option><option value="banner_mid" ${v.placement === 'banner_mid' ? 'selected' : ''}>🎞️ بانر الوسط</option></select></div>
    <div class="field"><label>عنوان الإعلان</label><input class="input" name="title" maxlength="40" value="${v.title}" required></div>
    <div class="field"><label>سطر إضافي</label><input class="input" name="subtitle" maxlength="70" value="${v.subtitle}"></div>
    <div class="field"><label>رابط (اختياري، https فقط)</label><input class="input" name="link" dir="ltr" maxlength="300" value="${v.link}" placeholder="https://"></div>
    <div class="field"><label>صورة البانر (اختياري)</label><label class="btn btn-outline"><input type="file" accept="image/*" class="sr-only" id="sp-img"><span id="sp-lbl">${v.image ? '✅ عنده صورة — غيّرها' : '📎 رفع صورة'}</span></label></div>
    <div class="field"><label>من</label><input class="input" type="date" name="startsAt" value="${v.starts_at}" required></div>
    <div class="field"><label>إلى</label><input class="input" type="date" name="endsAt" value="${v.ends_at}" required></div>
    <div class="field"><label>قيمة العقد (ج.س)</label><input class="input" type="number" min="0" name="amount" value="${v.amount}" ${x?.paid_at ? 'disabled' : ''}><span class="hint">${x?.paid_at ? 'اتسجّلت في الحسابات' : 'يدخل الحسابات لما تكتب رقم العملية'}</span></div>
    <div class="field"><label>رقم عملية التحويل</label><input class="input" name="payRef" dir="ltr" maxlength="40" value="${v.pay_ref || ''}"></div>
    ${x ? html`<div class="field"><label>الحالة</label><select class="input" name="status">${[['active', 'شغّال'], ['paused', 'موقوف'], ['cancelled', 'ملغي']].map(([k, t]) => html`<option value="${k}" ${v.status === k ? 'selected' : ''}>${t}</option>`)}</select></div>` : ''}
    <div class="field"><label>ملاحظة</label><input class="input" name="note" maxlength="200" value="${v.note || ''}"></div></form>`,
  foot: html`<button class="btn btn-primary" id="sp-go">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
  m.el.querySelector('#sp-img').addEventListener('change', async (e) => { try { img = await fileToDataUrl(e.target.files[0], { maxDim: 1600, quality: 0.82 }); m.el.querySelector('#sp-lbl').textContent = '✅ تم اختيار الصورة'; } catch (err) { errorToast(err); } });
  m.el.querySelector('#sp-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#spf'); const g = (n) => f.querySelector(`[name="${n}"]`)?.value?.trim() ?? '';
    const body = { advertiser: g('advertiser'), contact: g('contact') || undefined, cityId: Number(g('cityId')) || undefined, placement: g('placement'), title: g('title'), subtitle: g('subtitle') || undefined,
      link: g('link') || undefined, startsAt: g('startsAt'), endsAt: g('endsAt'), amount: x?.paid_at ? x.amount : Number(g('amount')) || 0, payRef: g('payRef') || undefined, note: g('note') || undefined,
      ...(x ? { status: g('status') } : {}), ...(img ? { imageDataUrl: img } : {}) };
    if (x) await api.put(`/api/admin/sponsors/${x.id}`, body); else await api.post('/api/admin/sponsors', body);
    m.close(); toast('تم حفظ المعلن', 'success'); router.go('#/ads?status=sponsors');
  }));
}

// ---------------- Settings ----------------
/** ⭐ «زول» points and invite-a-friend (discounts paid by ZOL FOOD, capped at the delivery fee). */
async function loyaltyCard(c, dis) {
  const box = document.createElement('div'); c.appendChild(box);
  const { config: g, stats } = await api.get('/api/admin/loyalty');
  const num = (n, label, hint = '') => html`<div class="field"><label>${label}</label><input class="input" type="number" min="0" name="${n}" value="${g[n]}" ${dis}>${hint ? html`<span class="hint">${hint}</span>` : ''}</div>`;
  mount(box, html`<form id="loyf" class="card" style="max-width:640px;margin-top:1rem">
    <h3>⭐ نقاط زول ودعوة الأصدقاء</h3>
    <p class="hint" style="margin:.3rem 0 .8rem">العميل يكسب نقاط على كل طلب يتوصّل، ويستخدمها خصم على رسوم التوصيل (الخصم على حساب زول فود، وما بيزيد عن رسوم التوصيل). النقاط في الطلبات الملغية بترجع تلقائياً.</p>
    <label class="check"><input type="checkbox" name="enabled" ${g.enabled ? 'checked' : ''} ${dis}> <b>تفعيل النقاط</b></label>
    <div class="grid grid-3 stack-sm" style="margin-top:.5rem">${num('earnPer1000', 'نقاط لكل 1,000 ج.س')}${num('pointValue', 'قيمة النقطة (ج.س)')}${num('minRedeem', 'أقل رصيد للاستخدام')}</div>
    <p class="tiny muted" id="loyex"></p>
    <hr><label class="check"><input type="checkbox" name="referralEnabled" ${g.referralEnabled ? 'checked' : ''} ${dis}> <b>تفعيل «ادعُ صديق»</b></label>
    <div class="grid grid-2 stack-sm" style="margin-top:.5rem">${num('welcomePoints', 'هدية الصديق الجديد (نقطة)')}${num('inviterPoints', 'مكافأة الداعي بعد أول طلب (نقطة)')}</div>
    <div class="row wrap small muted" style="gap:1rem;margin-top:.5rem"><span>نقاط اتكسبت: <b class="num">${stats.earned}</b></span><span>نقاط اتصرفت: <b class="num">${stats.spent}</b></span><span>عملاء بدعوة: <b class="num">${stats.invited}</b></span><span>متاجر في المفضلة: <b class="num">${stats.favorites}</b></span></div>
    ${dis ? '' : html`<button class="btn btn-primary" style="margin-top:.7rem" id="loyok">حفظ</button>`}</form>`);
  const f = $('#loyf'), n = (k) => Number(f.querySelector(`[name="${k}"]`).value) || 0;
  const ex = () => { const per = n('earnPer1000') * n('pointValue'); $('#loyex').textContent = `مثال: طلب بـ 20,000 ج.س يكسب ${20 * n('earnPer1000')} نقطة = ${(20 * per).toLocaleString('en-US')} ج.س خصم (يعني ${((per / 1000) * 100).toFixed(1)}% من قيمة الطلبات ترجع للعميل).`; };
  ex(); f.addEventListener('input', ex);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#loyok'), async () => {
      await api.put('/api/admin/loyalty', { enabled: f.enabled.checked, referralEnabled: f.referralEnabled.checked, earnPer1000: n('earnPer1000'), pointValue: Math.max(1, n('pointValue')), minRedeem: n('minRedeem'), welcomePoints: n('welcomePoints'), inviterPoints: n('inviterPoints') });
      toast('تم حفظ إعدادات النقاط', 'success');
    });
  });
}

/** 🔐 Handover QR: the courier can only mark an order delivered after scanning the customer's code. */
async function handoverCard(c, dis) {
  const box = document.createElement('div');
  c.appendChild(box);
  const { required } = await api.get('/api/admin/handover');
  mount(box, html`<div class="card" style="max-width:640px;margin-top:1rem"><h3>🔐 باركود الاستلام</h3>
    <p class="hint" style="margin:.3rem 0 .8rem">لما يكون مفعّل: العميل (أو المستلم عبر رابط التتبع) يشوف باركود ورمز من 4 أرقام بعد ما المندوب يستلم الطلب، والمندوب ما يقدر يضغط «تم التسليم» إلا بعد ما يصوّر الباركود. 5 محاولات خاطئة تقفل الرمز، والإدارة تقدر تأكد التسليم يدوياً من تفاصيل الطلب.</p>
    <label class="check"><input type="checkbox" id="hvreq" ${required ? 'checked' : ''} ${dis}> <b>إلزام المندوب بمسح الباركود قبل التسليم</b></label></div>`);
  $('#hvreq').addEventListener('change', async (e) => { try { await api.post('/api/admin/handover', { required: e.target.checked }); toast('تم الحفظ', 'success'); } catch (er) { e.target.checked = !e.target.checked; errorToast(er); } });
}

/** ⚡ Busy-time delivery pricing: night, lunch/dinner peaks, and a temporary surge per city. */
// ---------------- Delivery prices by distance (general manager) ----------------
async function pricingCard(c) {
  const box = document.createElement('div');
  c.appendChild(box);
  let { config: g, examples } = await api.get('/api/admin/delivery-pricing');
  const lock = isGM() ? '' : 'disabled';
  const nf = (n) => Number(n).toLocaleString('en-US');
  const draw = () => {
    const tiers = [...g.tiers].sort((a, b) => a.upTo - b.upTo), shares = [...g.shares];
    mount(box, html`<form id="pricef" class="card" style="max-width:640px;margin-top:1rem">
      <h3>🛵 رسوم التوصيل حسب المسافة</h3>
      <p class="hint" style="margin:.3rem 0 .6rem">العميل يدفع سعر الشريحة اللي فيها مسافة طلبه (من المتجر لعنوانه)، وفوق آخر شريحة يُضاف سعر لكل كيلو. نصيب المندوب يتحدد حسب المسافة عشان كل مشوار يفضل مجزي بعد البنزين. التعديل للمدير العام فقط، ويسري على الطلبات الجديدة فقط.</p>
      <label class="check"><input type="checkbox" name="mode" ${g.mode === 'tiers' ? 'checked' : ''} ${lock}> <b>تشغيل التسعير بالشرائح</b> <span class="tiny muted">(لو أطفأته: «أساسي + لكل كم» من صفحة المدن، ونسبة المندوب الثابتة)</span></label>
      <div class="table-wrap" style="margin-top:.5rem"><table class="table"><thead><tr><th>حتى (كم)</th><th>الرسوم (ج.س)</th><th></th></tr></thead><tbody>
        ${tiers.map((t, i) => html`<tr><td><input class="input num" style="width:90px" type="number" step="0.5" min="0.5" data-tu="${i}" value="${t.upTo}" ${lock}></td><td><input class="input num" style="width:130px" type="number" step="500" min="0" data-tf="${i}" value="${t.fee}" ${lock}></td><td>${isGM() && tiers.length > 1 ? html`<button type="button" class="btn btn-sm btn-ghost" data-deltier="${i}">✕</button>` : ''}</td></tr>`)}</tbody></table></div>
      ${isGM() ? html`<button type="button" class="btn btn-sm btn-outline" id="addtier">+ شريحة</button>` : ''}
      <div class="field" style="margin-top:.6rem"><label>بعد آخر شريحة: لكل كيلو زيادة (ج.س)</label><input class="input num" style="max-width:160px" type="number" step="500" min="0" name="extraPerKm" value="${g.extraPerKm}" ${lock}></div>
      <hr><h4>نصيب المندوب من رسوم التوصيل</h4>
      <div class="table-wrap"><table class="table"><thead><tr><th>المسافة</th><th>نصيب المندوب %</th><th>زول فود %</th></tr></thead><tbody>
        ${shares.map((x, i) => html`<tr><td>${x.upTo == null ? html`فوق ${shares[i - 1]?.upTo ?? 0} كم` : html`${i ? `من ${shares[i - 1].upTo} ` : ''}حتى <input class="input num" style="width:80px;display:inline-block" type="number" step="0.5" min="0.5" data-su="${i}" value="${x.upTo}" ${lock}> كم`}</td>
          <td><input class="input num" style="width:80px" type="number" min="0" max="100" data-sp="${i}" value="${x.pct}" ${lock}></td><td class="num">${100 - x.pct}%</td></tr>`)}</tbody></table></div>
      <hr><h4>أمثلة بالأسعار الحالية</h4>
      <div class="table-wrap"><table class="table"><thead><tr><th>المسافة</th><th>العميل يدفع</th><th>المندوب</th><th>زول فود</th></tr></thead><tbody>
        ${examples.map((e) => html`<tr><td><span class="num">${e.km}</span> كم</td><td class="num">${nf(e.fee)}</td><td class="num">${nf(Math.round(e.fee * e.pct / 100))} (${e.pct}%)</td><td class="num">${nf(e.fee - Math.round(e.fee * e.pct / 100))}</td></tr>`)}</tbody></table></div>
      <p class="tiny muted">لا تشمل زيادة الذروة إن كانت مفعّلة، ولا الإكرامية (كاملة للمندوب).</p>
      ${isGM() ? html`<button class="btn btn-primary" style="margin-top:.6rem" id="priceok">حفظ أسعار التوصيل</button>` : ''}</form>`);
    const f = $('#pricef', box);
    const read = () => ({
      mode: f.querySelector('[name=mode]').checked ? 'tiers' : 'distance',
      tiers: tiers.map((t, i) => ({ upTo: Number(f.querySelector(`[data-tu="${i}"]`).value), fee: Number(f.querySelector(`[data-tf="${i}"]`).value) })),
      extraPerKm: Number(f.querySelector('[name=extraPerKm]').value) || 0,
      shares: shares.map((x, i) => ({ upTo: x.upTo == null ? null : Number(f.querySelector(`[data-su="${i}"]`).value), pct: Number(f.querySelector(`[data-sp="${i}"]`).value) })),
    });
    $('#addtier', box)?.addEventListener('click', () => { const cur = read(); const last = cur.tiers.sort((a, b) => a.upTo - b.upTo).at(-1); g = { ...g, ...cur, tiers: [...cur.tiers, { upTo: last.upTo + 3, fee: last.fee + 5000 }] }; draw(); });
    box.querySelectorAll('[data-deltier]').forEach((b) => b.addEventListener('click', () => { const cur = read(); cur.tiers.splice(Number(b.dataset.deltier), 1); g = { ...g, ...cur }; draw(); }));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#priceok', box), async () => {
        const r = await api.put('/api/admin/delivery-pricing', read());
        ({ config: g, examples } = await api.get('/api/admin/delivery-pricing')); void r;
        draw(); toast('تم حفظ أسعار التوصيل — تسري على الطلبات الجديدة', 'success');
      });
    });
  };
  draw();
}
async function surgeCard(c, dis) {
  const box = document.createElement('div');
  c.appendChild(box);
  const { config: g, cities } = await api.get('/api/admin/surge');
  const row = (k, r, label) => html`<label class="check" style="margin-top:.4rem"><input type="checkbox" name="${k}_on" ${r.on ? 'checked' : ''} ${dis}> <b>${label}</b></label>
    <div class="grid grid-3" style="align-items:end;margin-bottom:.4rem">
    <div class="field"><label>من</label><input class="input num" type="time" name="${k}_from" value="${r.from}" ${dis}></div>
    <div class="field"><label>إلى</label><input class="input num" type="time" name="${k}_to" value="${r.to}" ${dis}></div>
    <div class="field"><label>زيادة التوصيل %</label><input class="input" type="number" min="0" max="100" name="${k}_pct" value="${r.pct}" ${dis}></div></div>`;
  mount(box, html`<form id="surgef" class="card" style="max-width:640px;margin-top:1rem">
    <h3>⚡ رسوم الذروة والليل</h3>
    <p class="hint" style="margin:.3rem 0 .8rem">زيادة مؤقتة على رسوم التوصيل في أوقات الضغط. الزيادة تدخل في رسوم التوصيل وتتقسم بنفس نسبة المندوب حسب المسافة. العميل يشوف السبب قبل ما يطلب. لو انطبقت أكثر من قاعدة تُحسب الأعلى فقط.</p>
    ${row('night', g.night, '🌙 الليل')}
    ${g.peaks.map((p, i) => row(`peak${i}`, p, i === 0 ? '🍽️ الغداء' : '🌆 العشاء'))}
    <hr><h4 style="margin-bottom:.4rem">🌧️ زيادة طارئة لمدينة (مطر، عيد، نقص مناديب)</h4>
    <div class="table-wrap"><table class="table"><thead><tr><th>المدينة</th><th>الآن</th><th>الزيادة %</th><th>لمدة (ساعة)</th><th>السبب</th></tr></thead><tbody>
    ${cities.map((ct) => { const m = g.manual[String(ct.id)]; const live = m && Date.parse(m.until) > Date.now(); return html`<tr><td>${ct.name}</td>
      <td class="small">${ct.now ? html`<span class="badge amber">+${ct.now.pct}% · ${ct.now.reason}</span>` : html`<span class="muted">عادي</span>`}</td>
      <td><input class="input" style="width:80px" type="number" min="0" max="100" data-mc="${ct.id}" value="${live ? m.pct : 0}" ${dis}></td>
      <td><input class="input" style="width:80px" type="number" min="1" max="72" data-mh="${ct.id}" value="3" ${dis}></td>
      <td><input class="input" maxlength="40" data-mr="${ct.id}" value="${live ? m.reason : ''}" placeholder="مثلاً: مطر" ${dis}>${live ? html`<div class="tiny muted">ينتهي ${fmtDateTime(m.until)}</div>` : ''}</td></tr>`; })}</tbody></table></div>
    ${dis ? '' : html`<button class="btn btn-primary" style="margin-top:.6rem" id="surgeok">حفظ رسوم الذروة</button>`}</form>`);
  $('#surgef').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = $('#surgef'), val = (n) => f.querySelector(`[name="${n}"]`);
    const rule = (k) => ({ on: val(`${k}_on`).checked, from: val(`${k}_from`).value, to: val(`${k}_to`).value, pct: Number(val(`${k}_pct`).value) || 0 });
    busy($('#surgeok'), async () => {
      await api.put('/api/admin/surge', {
        night: rule('night'), peaks: g.peaks.map((p, i) => ({ ...rule(`peak${i}`), label: p.label })),
        manual: cities.map((ct) => ({ cityId: ct.id, pct: Number(f.querySelector(`[data-mc="${ct.id}"]`).value) || 0, hours: Number(f.querySelector(`[data-mh="${ct.id}"]`).value) || 3, reason: f.querySelector(`[data-mr="${ct.id}"]`).value.trim() || undefined })),
      });
      toast('تم حفظ رسوم الذروة', 'success');
    });
  });
}

/** 📦 «وصّل لي»: match each trip's transfer with ZOL FOOD's account, then the nearest courier is asked. */
async function pageErrands() {
  const c = shell('errands', '📦 مشاوير وصّل لي');
  const load = async () => {
    const { errands, config: cfg } = await api.get('/api/admin/errands');
    const pending = errands.filter((o) => o.status === 'PLACED' && o.payment_status === 'pending');
    mount(c, html`
      <div class="alert info small">العميل يحوّل رسوم المشوار لحساب زول فود ويرفق الإيصال. طابق رقم العملية والمبلغ مع كشف الحساب، ثم أكّد — والمشوار يروح لأقرب مندوب تلقائياً. نصيب المندوب (حسب المسافة) يدخل في أرباحه اليومية.</div>
      <form id="ecf" class="card row wrap" style="gap:1rem;align-items:end;margin:1rem 0">
        <label class="check"><input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''} ${can('content.manage') ? '' : 'disabled'}> الخدمة مفعّلة للعملاء</label>
        <div class="field" style="margin:0"><label>أقل سعر للمشوار (ج.س)</label><input class="input" type="number" min="0" name="minFee" value="${cfg.minFee}" ${can('content.manage') ? '' : 'disabled'}></div>
        ${can('content.manage') ? html`<button class="btn btn-outline" id="ecok">حفظ</button>` : ''}</form>
      <h3 style="margin-bottom:.5rem">بانتظار تأكيد التحويل (<span class="num">${pending.length}</span>)</h3>
      ${pending.length ? html`<div class="grid grid-2 stack-sm">${pending.map((o) => html`<div class="card">
        <div class="row between"><b class="num">${o.code}</b><b class="orange">${money(o.total)}</b></div>
        <div class="small" style="margin-top:.4rem">👤 ${o.customer_name} · <span class="num" dir="ltr">${o.customer_phone}</span> · ${o.city}</div>
        <div class="small">📦 ${o.errand_item} <span class="muted">(${{ small: "صغير", medium: "متوسط", large: "كبير" }[o.errand_size] || o.errand_size})</span></div>
        <div class="small">🅰️ ${o.pickup_label} — ${o.pickup_details}</div><div class="small">🅱️ ${o.address_label} — ${o.address_details}${o.recipient_name ? ` · المستلم ${o.recipient_name}` : ''}</div>
        <div class="small" style="margin-top:.3rem">رقم العملية: <b class="num">${o.payment_ref}</b> · <span class="muted">${fmtDateTime(o.created_at)}</span></div>
        <div class="row" style="gap:.4rem;margin-top:.6rem">${o.payment_receipt ? html`<button class="btn btn-sm btn-ghost" data-act="rcpt" data-f="${o.payment_receipt}">🧾 الإيصال</button>` : ''}
          ${can('finance.settle') ? html`<button class="btn btn-sm btn-primary" data-act="ok" data-id="${o.id}">✅ وصل التحويل</button><button class="btn btn-sm btn-danger" data-act="no" data-id="${o.id}">رفض</button>` : ''}</div></div>`)}</div>` : html`<div class="empty small">ما في مشاوير بانتظار التأكيد.</div>`}
      <h3 style="margin:1.2rem 0 .5rem">آخر المشاوير</h3>
      <div class="table-wrap"><table class="table"><thead><tr><th>الكود</th><th>العميل</th><th>من ← إلى</th><th>المبلغ</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody>
      ${errands.filter((o) => !pending.includes(o)).slice(0, 100).map((o) => html`<tr><td class="num">${o.code}</td><td>${o.customer_name}</td><td class="small">${o.pickup_label} ← ${o.address_label}</td><td class="num">${money(o.total)}</td><td>${statusBadge(o.status)}</td><td class="small">${fmtDateTime(o.created_at)}</td></tr>`)}</tbody></table></div>`);
    bind(c, {
      rcpt: (el) => viewFile(el.dataset.f, '', 'إيصال التحويل'),
      ok: (el) => busy(el, async () => { await api.post(`/api/admin/errands/${el.dataset.id}/decide`, { action: 'confirm' }); toast('تم التأكيد — بنبحث عن مندوب', 'success'); load(); }),
      no: async (el) => {
        const reason = await confirmDialog({ title: 'رفض التحويل', message: 'المشوار بيتلغى وبيتبلّغ العميل بالسبب.', confirmText: 'رفض', danger: true, input: { placeholder: 'السبب — مثلاً: المبلغ ما وصل الحساب' } });
        if (reason === false) return;
        const fake = await askFake('العميل');
        busy(el, async () => { await api.post(`/api/admin/errands/${el.dataset.id}/decide`, { action: 'reject', reason: typeof reason === 'string' ? reason : undefined, fake }); toast(fake ? '⛔ تم الرفض وتسجيل محاولة تزوير' : 'تم الرفض', 'info'); load(); });
      },
    });
    $('#ecf').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy($('#ecok'), async () => { await api.put('/api/admin/errands/config', { enabled: f.enabled.checked, minFee: Number(f.minFee.value) || 0 }); toast('تم الحفظ', 'success'); }); });
  };
  await load();
}

/** 💳 «محافظ العملاء»: match each top-up with ZOL FOOD's account; the balance appears only after the check. */
async function pageWalletTopups() {
  const c = shell('wallet-topups', '💳 محافظ العملاء');
  const load = async () => {
    const { topups, config: cfg, totals } = await api.get('/api/admin/wallet');
    const pending = topups.filter((t) => t.status === 'pending');
    const owner = isGM();
    mount(c, html`
      <div class="alert info small">العميل يحوّل لحساب زول فود ويرفق الإيصال ورقم العملية. طابقهم مع كشف الحساب ثم أكّد — الرصيد يظهر للعميل فوراً. الطلب المدفوع من المحفظة: زول فود تحوّل قيمته للمتجر في تسوية اليوم (الصرف اليومي). الإلغاء أو الرفض يرجّع المبلغ للمحفظة تلقائياً. الرصيد للطلبات فقط، ما بينسحب.</div>
      <div class="grid grid-3 stack-sm" style="margin:1rem 0">
        <div class="card"><div class="small muted">أرصدة العملاء (فلوس محفوظة لهم)</div><b class="num" style="font-size:1.4rem">${money(totals.customersBalance)}</b></div>
        <div class="card"><div class="small muted">محجوز لطلبات جارية</div><b class="num" style="font-size:1.4rem">${money(totals.reservedForOrders)}</b></div>
        <div class="card"><div class="small muted">الحالة</div><b>${cfg.enabled ? html`<span class="green">✓ الشحن مفتوح</span>` : html`<span class="amber">مقفول</span>`}</b>${!cfg.bank ? html`<div class="tiny muted">لسه ما اتكتب حساب زول فود</div>` : ''}</div></div>
      ${owner ? html`<form id="wcf" class="card col" style="gap:.6rem;margin-bottom:1rem">
        <h3>⚙️ إعدادات المحفظة <span class="tiny muted">(المدير العام فقط)</span></h3>
        <div class="grid grid-3 stack-sm"><div class="field"><label>البنك</label><input class="input" name="bankName" value="${cfg.bank?.name || ''}" placeholder="مثلاً: بنك الخرطوم"></div>
          <div class="field"><label>رقم حساب زول فود</label><input class="input num" dir="ltr" name="accountNo" value="${cfg.bank?.accountNo || ''}"></div>
          <div class="field"><label>اسم الحساب كما يظهر للعميل</label><input class="input" name="accountName" value="${cfg.bank?.accountName || ''}"></div></div>
        <div class="grid grid-2 stack-sm"><div class="field"><label>مبالغ الشحن السريعة (افصل بفاصلة)</label><input class="input num" dir="ltr" name="presets" value="${cfg.presets.join(', ')}"></div>
          <div class="field"><label>أقل مبلغ للشحن</label><input class="input num" type="number" name="min" value="${cfg.min}"></div></div>
        <label class="check"><input type="checkbox" name="enabled" ${cfg.switchedOn ? 'checked' : ''}> فتح شحن المحفظة للعملاء</label>
        <p class="tiny muted">استخدم حساب الشركة (زول فود) بعد اكتمال التسجيل — الفلوس دي أمانة للعملاء.</p>
        <button class="btn btn-primary" id="wcok" style="align-self:flex-start">حفظ</button></form>` : ''}
      <h3 style="margin-bottom:.5rem">بانتظار التأكيد (<span class="num">${pending.length}</span>)</h3>
      ${pending.length ? html`<div class="grid grid-2 stack-sm">${pending.map((t) => html`<div class="card">
        <div class="row between"><b>👤 ${t.customer_name}</b><b class="orange">${money(t.amount)}</b></div>
        <div class="small"><span class="num" dir="ltr">${t.customer_phone}</span> · <span class="muted">${fmtDateTime(t.created_at)}</span></div>
        <div class="small" style="margin-top:.3rem">رقم العملية: <b class="num" dir="ltr">${t.pay_ref}</b></div>
        <div class="tiny muted">إلى: ${t.bank_name || ''} <span class="num" dir="ltr">${t.account_no || ''}</span></div>
        <div class="row" style="gap:.4rem;margin-top:.6rem">${t.receipt ? html`<button class="btn btn-sm btn-ghost" data-act="rcpt" data-f="${t.receipt}">🧾 الإيصال</button>` : ''}
          ${can('finance.settle') ? html`<button class="btn btn-sm btn-primary" data-act="ok" data-id="${t.id}">✅ وصل التحويل</button><button class="btn btn-sm btn-danger" data-act="no" data-id="${t.id}">رفض</button>` : ''}</div></div>`)}</div>` : html`<div class="empty small">ما في طلبات شحن بانتظار التأكيد.</div>`}
      <h3 style="margin:1.2rem 0 .5rem">آخر طلبات الشحن</h3>
      <div class="table-wrap"><table class="table"><thead><tr><th>العميل</th><th>المبلغ</th><th>رقم العملية</th><th>الحالة</th><th>بواسطة</th><th>التاريخ</th></tr></thead><tbody>
      ${topups.filter((t) => t.status !== 'pending').slice(0, 150).map((t) => html`<tr><td>${t.customer_name}</td><td class="num">${money(t.amount)}</td><td class="num" dir="ltr">${t.pay_ref}</td><td>${t.status === 'approved' ? html`<span class="badge green">مؤكد</span>` : html`<span class="badge red" title="${t.reason || ''}">مرفوض</span>`}</td><td class="small">${t.decided_by_name || '—'}</td><td class="small">${fmtDateTime(t.decided_at || t.created_at)}</td></tr>`)}</tbody></table></div>`);
    bind(c, {
      rcpt: (el) => viewFile(el.dataset.f, '', 'إيصال الشحن'),
      ok: (el) => busy(el, async () => { await api.post(`/api/admin/wallet/topups/${el.dataset.id}/decide`, { action: 'approve' }); toast('تم الشحن — الرصيد ظهر للعميل', 'success'); load(); }),
      no: async (el) => {
        const reason = await confirmDialog({ title: 'رفض الشحن', message: 'ما بيتضاف أي رصيد، والعميل بيتبلّغ بالسبب.', confirmText: 'رفض', danger: true, input: { placeholder: 'السبب — مثلاً: المبلغ ما وصل الحساب' } });
        if (reason === false) return;
        const fake = await askFake('العميل');
        busy(el, async () => { await api.post(`/api/admin/wallet/topups/${el.dataset.id}/decide`, { action: 'reject', reason: typeof reason === 'string' ? reason : undefined, fake }); toast(fake ? '⛔ تم الرفض وتسجيل محاولة تزوير' : 'تم الرفض', 'info'); load(); });
      },
    });
    $('#wcf')?.addEventListener('submit', (e) => {
      e.preventDefault(); const f = e.target;
      const presets = String(f.presets.value).split(/[,،\s]+/).map((x) => Number(x)).filter((x) => x > 0);
      busy($('#wcok'), async () => {
        await api.put('/api/admin/wallet/config', { bankName: f.bankName.value.trim(), accountNo: f.accountNo.value.trim(), accountName: f.accountName.value.trim(), presets, min: Number(f.min.value) || 50000, enabled: f.enabled.checked });
        toast('تم الحفظ', 'success'); load();
      });
    });
  };
  await load();
}

async function pageSettings() {
  const c = shell('settings', 'إعدادات المنصة');
  if (!can('content.view')) return denied(c);
  const { settings: s } = await api.get('/api/admin/settings');
  const dis = can('content.manage') ? '' : 'disabled';
  mount(c, html`<form id="sf" class="card" style="max-width:640px">
    <div class="field"><label>رسوم الخدمة لكل طلب (ج.س)</label><input class="input" type="number" min="0" name="service_fee" data-type="number" value="${s.service_fee}" ${dis}><span class="hint">النموذج المعتمد: 0 — لا رسوم خدمة على العميل. ربح زول فود من 60% من رسوم التوصيل.</span></div>
    <div class="field"><label>أقصى مسافة توصيل (كم)</label><input class="input" type="number" min="1" max="200" name="max_delivery_km" data-type="number" value="${s.max_delivery_km}" ${dis}></div>
    <div class="field"><label>رقم هاتف الدعم (اختياري)</label><input class="input" name="support_phone" dir="ltr" inputmode="tel" placeholder="مثال: 0912xxxxxx" value="${s.support_phone}" ${dis}><span class="hint">الدعم الأساسي هو «تواصل مع الموظفين» وواتساب زول فود. إذا كتبت رقماً هنا يظهر للعملاء زر اتصال إضافي؛ اتركه فارغاً لإخفائه.</span></div>
    <div class="field"><label>مهلة قبول الطلب من المتجر (دقيقة) — بعدها يُلغى تلقائياً</label><input class="input" type="number" min="0" max="120" name="merchant_accept_timeout_min" data-type="number" value="${s.merchant_accept_timeout_min}" ${dis}><span class="hint">0 = بدون إلغاء تلقائي</span></div>
    <hr><h4 style="margin-bottom:.6rem">نظام المناديب</h4>
    <div class="field"><label>مهلة رد المندوب على عرض التوصيل (ثانية)</label><input class="input" type="number" min="15" max="600" name="offer_timeout_sec" data-type="number" value="${s.offer_timeout_sec}" ${dis}></div>
    <div class="field"><label>أقصى عمر مقبول لموقع GPS المندوب (ثانية)</label><input class="input" type="number" min="30" max="3600" name="gps_max_age_sec" data-type="number" value="${s.gps_max_age_sec}" ${dis}></div>
    <div class="field"><label>🎁 رسوم خدمة طلبات المغتربين %</label><input class="input" type="number" min="0" max="30" name="abroad_fee_pct" data-type="number" value="${s.abroad_fee_pct}" ${dis}><span class="hint">على قيمة الأصناف، للطلبات اللي يرسلها عميل برقم من خارج السودان لأهله. تتحصّل من المتجر في التسوية اليومية مثل رسوم الخدمة. 0 = بدون رسوم.</span></div>
    <div class="field"><label>💱 سعر الدولار المرجعي (جنيه)</label><input class="input" type="number" min="100" name="fx_usd_sdg" data-type="number" value="${s.fx_usd_sdg}" ${dis}><span class="hint">يُستخدم لعرض سعر تقريبي للمغترب بعملته (ريال، درهم، دينار… أو دولار) جنب الجنيه. العملات الخليجية مربوطة بالدولار فتتحسب تلقائياً. الدفع نفسه بالجنيه.</span></div>
    <div class="field"><label>نصيب المندوب الثابت % (يعمل فقط لو التسعير بالشرائح مقفول)</label><input class="input" type="number" min="0" max="100" name="courier_delivery_share_pct" data-type="number" value="${s.courier_delivery_share_pct}" ${isGM() ? dis : 'disabled'}><span class="hint">يطبَّق على رسوم التوصيل فقط، ولا يمس قيمة الطلب. التعديل للمدير العام فقط ويسري على الطلبات التي تُسلَّم بعده.</span></div>
    <div class="field"><label>تنبيه الإدارة إذا لم يقبل أي مندوب الطلب خلال (دقيقة)</label><input class="input" type="number" min="0" max="240" name="dispatch_alert_min" data-type="number" value="${s.dispatch_alert_min}" ${dis}><span class="hint">0 = بدون تنبيه</span></div>
    <p class="hint">رسوم التوصيل والحد الأدنى وسقف النقد تُضبط لكل مدينة من صفحة <a class="orange bold" href="#/cities">المدن</a> (العمولة على المتاجر = 0 في النموذج المعتمد). رسوم تسجيل المنشآت وأكوادها من صفحة <a class="orange bold" href="#/reg-fees">رسوم التسجيل والأكواد</a>.</p>
    ${can('content.manage') ? html`<button class="btn btn-primary" style="margin-top:.6rem" id="ok">حفظ الإعدادات</button>` : ''}</form>`);
  pricingCard(c).then(() => surgeCard(c, dis)).then(() => loyaltyCard(c, dis)).then(() => handoverCard(c, dis));
  $('#sf').addEventListener('submit', (e) => { e.preventDefault(); busy($('#ok'), async () => { await api.put('/api/admin/settings', { ...formData($('#sf')), courier_delivery_share_pct: s.courier_delivery_share_pct, ...(isGM() ? { courier_delivery_share_pct: Number($('#sf [name=courier_delivery_share_pct]').value) } : {}) }); toast('تم الحفظ', 'success'); }); });
}

// ---------------- Staff & RBAC ----------------
async function pageStaff() {
  const c = shell('staff', 'الموظفون والمشرفون والصلاحيات', isGM() ? html`<button class="btn btn-primary" id="adds">+ موظف / مشرف</button>` : '');
  if (!isGM()) return denied(c);
  const d = await api.get('/api/admin/staff');
  mount(c, html`<div class="alert info" style="margin-bottom:1rem">🛡️ لوحة الإدارة لك وحدك: لا يدخلها أي موظف أو مشرف إلا إذا أنشأته أنت أو اعتمدته بنفسك (يتطلب تأكيد هويتك). سحب الاعتماد يُخرجه فوراً من كل الأجهزة. صلاحية <b>staff.manage</b> للمدير العام فقط، وكل إجراء يُسجل في سجل النشاط.</div>
    <div class="table-wrap"><table class="table"><thead><tr><th>الاسم</th><th>الدور</th><th>المدن</th><th>الصلاحيات</th><th>الحالة</th><th></th></tr></thead><tbody>
    ${d.staff.map((u) => html`<tr><td><b>${u.name}</b><div class="tiny muted num">${u.phone}${u.email ? ` · ${u.email}` : ''}</div></td><td>${u.role === 'super_admin' ? html`<span class="badge solid">المدير العام</span>` : u.execDirector ? html`<span class="badge solid">⭐ المدير التنفيذي</span>` : html`<span class="badge dark">موظف</span>`}${u.officeId ? html`<div class="tiny muted">🏢 ${(d.offices || []).find((o) => o.id === u.officeId)?.name || ''}</div>` : ''}</td>
      <td class="small">${u.role === 'super_admin' || !u.cityIds.length ? 'كل المدن (29)' : u.cityIds.map(cityName).join('، ')}</td>
      <td>${u.role === 'super_admin' ? html`<span class="badge orange">كل الصلاحيات + الإدارة في المحادثات</span>` : html`<div class="row wrap gap-xs">${u.section && d.sections?.[u.section] ? html`<span class="badge dark">🗂️ قسم ${d.sections[u.section].title}</span>` : ''}${u.permissions.map((p) => html`<span class="badge">${PERM_AR[p] || p}</span>`)}${(u.chatDesks || []).map((k) => { const x = (d.desks || []).find((y) => y.key === k); return x ? html`<span class="badge blue">💬 ${x.title}</span>` : ''; })}</div>`}</td>
      <td>${u.status === 'active' ? html`<span class="badge green">نشط</span>` : html`<span class="badge red">موقوف</span>`}${u.role === 'staff' ? (u.owner_approved_at ? html` <span class="badge blue">معتمد للدخول</span>` : html` <span class="badge red">غير معتمد — لا يدخل</span>`) : ''}</td>
      <td>${u.role === 'staff' ? html`<div class="row"><button class="btn btn-sm btn-outline" data-act="edit" data-id="${u.id}">تعديل</button><button class="btn btn-sm btn-ghost" data-act="del" data-id="${u.id}" aria-label="حذف">🗑</button></div>` : ''}</td></tr>`)}</tbody></table></div>`);
  bind(c, {
    edit: (el) => staffForm(d, d.staff.find((u) => u.id === Number(el.dataset.id))),
    del: async (el) => { if (await confirmDialog({ title: 'حذف الموظف', message: 'إذا كان للموظف سجل نشاط سيتم إيقافه وسحب صلاحياته مع الاحتفاظ بالسجل.', danger: true, confirmText: 'حذف' })) { try { const r = await api.del(`/api/admin/staff/${el.dataset.id}`); toast(r.archived ? 'تم سحب الصلاحيات وأرشفة الحساب' : 'تم الحذف', 'success'); router.run(); } catch (e) { errorToast(e); } } },
  });
  $('#adds')?.addEventListener('click', () => staffForm(d));
}
function staffForm(d, u = null) {
  const v = { name: '', phone: '', email: '', permissions: [], cityIds: [], chatDesks: [], section: '', status: 'active', ...u };
  const groups = [['المدن', ['cities.view', 'cities.manage']], ['التجار', ['merchants.view', 'merchants.approve']], ['المناديب', ['couriers.view', 'couriers.approve']], ['المالية', ['finance.view', 'finance.settle']], ['الطلبات', ['orders.view', 'orders.intervene']], ['المحتوى', ['content.view', 'content.manage']]];
  const m = modal({
    title: u ? `تعديل: ${u.name}` : 'إضافة موظف / مشرف', wide: true,
    body: html`<form id="sf"><div class="grid grid-2">
      <div class="field"><label>الاسم الكامل</label><input class="input" name="name" required minlength="2" value="${v.name}"></div>
      <div class="field"><label>رقم الهاتف (اسم الدخول)</label><input class="input" name="phone" dir="ltr" required pattern="\\+?[0-9]{9,14}" value="${v.phone}"></div>
      <div class="field"><label>البريد الإلكتروني</label><input class="input" name="email" type="email" dir="ltr" value="${v.email || ''}"></div>
      <div class="field"><label>${u ? 'كلمة مرور جديدة (اتركها فارغة للإبقاء)' : 'كلمة المرور (8 أحرف على الأقل)'}</label><input class="input" name="password" type="password" minlength="8" ${u ? '' : 'required'}></div>
      ${u ? html`<div class="field"><label>الحالة</label><select class="input" name="status"><option value="active" ${v.status === 'active' ? 'selected' : ''}>نشط</option><option value="suspended" ${v.status === 'suspended' ? 'selected' : ''}>موقوف</option></select></div>
        <div class="field"><label>اعتماد الدخول للوحة الإدارة</label><select class="input" name="ownerApproved"><option value="1" ${v.owner_approved_at ? 'selected' : ''}>معتمد مني — يُسمح بالدخول</option><option value="0" ${!v.owner_approved_at ? 'selected' : ''}>غير معتمد — ممنوع من الدخول</option></select></div>` : ''}</div>
      <hr><div class="field"><label>🗂️ القسم المخصص للموظف</label>
        <select class="input" name="section" id="ssec"><option value="">بدون قسم محدد — يشوف كل ما تسمح به صلاحياته</option>${Object.entries(d.sections || {}).map(([k, x]) => html`<option value="${k}" ${v.section === k ? 'selected' : ''}>${x.title} — زميله الإلكتروني: ${x.ai.map((a) => `${a.avatar} ${a.name}`).join(' و')}</option>`)}</select>
        <p class="tiny muted">الموظف بيشوف القسم ده بس في لوحة الإدارة، وبيقدر يتكلم مع الموظف الإلكتروني في نفس المجال. اختيار القسم بيعبّي الصلاحيات المناسبة تلقائياً وتقدر تعدّلها.</p></div>
      <div class="grid grid-2"><div class="field"><label>🏢 المكتب (مكاتبنا)</label><select class="input" name="officeId" id="soff"><option value="">بدون مكتب</option>${(d.offices || []).map((o) => html`<option value="${o.id}" data-city="${(o.cityIds?.length ? o.cityIds : o.city_id ? [o.city_id] : []).join(',')}" ${String(v.officeId || '') === String(o.id) ? 'selected' : ''}>${o.name}${o.status === 'planned' ? ' (قريباً)' : ''}</option>`)}</select>
        <p class="tiny muted">مكتب مدينة بيحدد مدينة الموظف تلقائياً. المالية والتسويق مكانهم المكتب الرئيسي.</p></div>
        <div class="field"><label>⭐ المدير التنفيذي</label><label class="check"><input type="checkbox" name="execDirector" value="1" ${v.execDirector ? 'checked' : ''}> المدير التنفيذي — يشوف «مكاتبنا» وملفات كل الموظفين معاك</label>
        <p class="tiny muted">واحد بس في نفس الوقت. ما بيقدر يضيف موظفين، ولا يغيّر الحساب البنكي، ولا يعمل مكاتب جديدة.</p></div></div>
      <hr><div class="row between"><h4>مصفوفة الصلاحيات</h4><div class="chips">${Object.keys(d.templates).map((k) => html`<button type="button" class="chip" data-tpl="${k}">${{ supervisor: 'مشرف عام', finance: 'المالية', onboarding: 'الاعتمادات', operations: 'العمليات', content: 'المحتوى' }[k]}</button>`)}</div></div>
      <table class="matrix" style="margin-top:.5rem"><thead><tr><th>القسم</th><th>عرض</th><th>إدارة / تنفيذ</th></tr></thead><tbody>
        ${groups.map(([g, [view, manage]]) => html`<tr><td><b>${g}</b></td><td><label class="check" style="justify-content:center" title="${view}"><input type="checkbox" name="permissions" data-multi="1" value="${view}" ${v.permissions.includes(view) ? 'checked' : ''}> <span class="tiny muted">${PERM_AR[view]}</span></label></td>
          <td><label class="check" style="justify-content:center" title="${manage}"><input type="checkbox" name="permissions" data-multi="1" value="${manage}" ${v.permissions.includes(manage) ? 'checked' : ''}> <span class="tiny muted">${PERM_AR[manage]}</span></label></td></tr>`)}
        <tr><td><b>الموظفون</b></td><td colspan="2"><span class="badge dark">🔒 staff.manage — للمدير العام فقط</span></td></tr></tbody></table>
      <hr><h4>💬 محادثات الدعم — يستلم المحادثات المحوّلة من</h4>
      <p class="tiny muted">لما الموظف الإلكتروني يحتاج تدخّل بشري، أو يطلب الشخص التحدث مع «الإدارة»، تتحول المحادثة لهذا الموظف (داخل مدنه، والأقل انشغالاً أولاً). لو طلب الشخص الإدارة مرة تانية تجيك إنت. اتركها فارغة إذا ما بيرد على محادثات.</p>
      <div class="grid grid-3" style="gap:.3rem;margin:.4rem 0">${(d.desks || []).map((x) => html`<label class="check small"><input type="checkbox" name="chatDesks" data-multi="1" value="${x.key}" ${v.chatDesks.includes(x.key) ? 'checked' : ''}> ${x.avatar} ${x.title} <span class="tiny muted">(بعد ${x.name})</span></label>`)}</div>
      <hr><div class="row between"><h4>نطاق المدن</h4><label class="check"><input type="checkbox" id="allc" ${!v.cityIds.length ? 'checked' : ''}> كل المدن (29)</label></div>
      <div class="grid grid-4" id="cities" style="gap:.2rem;${!v.cityIds.length ? 'opacity:.4;pointer-events:none' : ''}">${st.meta.cities.map((x) => html`<label class="check small"><input type="checkbox" name="cityIds" data-multi="1" data-type="number" value="${x.id}" ${v.cityIds.includes(x.id) ? 'checked' : ''}> ${x.name_ar}</label>`)}</div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const f = m.el.querySelector('#sf');
  m.el.querySelector('#ssec')?.addEventListener('change', (e) => {
    const x = (d.sections || {})[e.target.value]; if (!x) return;
    f.querySelectorAll('[name=permissions]').forEach((i) => { i.checked = x.perms.includes(i.value); });
    f.querySelectorAll('[name=chatDesks]').forEach((i) => { i.checked = (x.desks || []).includes(i.value); });
  });
  m.el.querySelector('#soff')?.addEventListener('change', (e) => {
    const city = e.target.selectedOptions[0]?.dataset.city; if (!city) return;
    m.el.querySelector('#allc').checked = false; const box = m.el.querySelector('#cities'); box.style.opacity = '1'; box.style.pointerEvents = '';
    const set = city.split(',');
    f.querySelectorAll('[name=cityIds]').forEach((i) => { i.checked = set.includes(i.value); });
  });
  m.el.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => { const set = d.templates[b.dataset.tpl]; f.querySelectorAll('[name=permissions]').forEach((i) => { i.checked = set.includes(i.value); }); }));
  m.el.querySelector('#allc').addEventListener('change', (e) => { const box = m.el.querySelector('#cities'); box.style.opacity = e.target.checked ? '.4' : '1'; box.style.pointerEvents = e.target.checked ? 'none' : ''; });
  // "manage" implies "view"
  f.addEventListener('change', (e) => { if (e.target.name === 'permissions' && e.target.checked && !e.target.value.endsWith('.view')) { const vw = f.querySelector(`[value="${e.target.value.split('.')[0]}.view"]`); if (vw) vw.checked = true; } });
  m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!f.reportValidity()) return;
    const b = formData(f);
    const body = { name: b.name, phone: b.phone, email: b.email, password: b.password, status: b.status || undefined, ownerApproved: u ? b.ownerApproved === '1' : undefined, permissions: b.permissions || [], cityIds: m.el.querySelector('#allc').checked ? [] : (b.cityIds || []), chatDesks: b.chatDesks || [], section: b.section || '', officeId: b.officeId ? Number(b.officeId) : undefined, execDirector: !!b.execDirector };
    if (!body.permissions.length) throw new Error('يرجى اختيار صلاحية واحدة على الأقل');
    if (!m.el.querySelector('#allc').checked && !body.cityIds.length) throw new Error('اختر مدينة واحدة على الأقل أو "كل المدن"');
    if (u) await api.put(`/api/admin/staff/${u.id}`, body); else await api.post('/api/admin/staff', body);
    m.close(); toast('تم الحفظ', 'success'); router.run();
  }));
}

async function pageAudit({ query }) {
  const c = shell('audit', 'سجل نشاط الإدارة');
  // Details are stored as JSON: show them as readable «key: value» pairs, skipping empty values.
  const auditDetails = (raw) => {
    let o; try { o = JSON.parse(raw || '{}'); } catch { return raw || ''; }
    if (!o || typeof o !== 'object') return String(o ?? '');
    return Object.entries(o).filter(([, v]) => v !== null && v !== '' && v !== undefined)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
  };
  if (!isGM()) return denied(c);
  const { logs } = await api.get(`/api/admin/audit?${qs({ q: query.q })}`);
  mount(c, html`<div class="filters"><input class="input search" name="q" placeholder="بحث في الإجراءات أو الموظفين…" value="${query.q || ''}"><button class="btn btn-dark btn-sm" data-go>بحث</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>المنفّذ</th><th>الإجراء</th><th>الكيان</th><th>التفاصيل</th></tr></thead><tbody>
    ${logs.map((l) => html`<tr><td class="small">${fmtDateTime(l.created_at)}<div class="tiny muted">${timeAgo(l.created_at)}</div></td><td><b>${l.actor_name}</b></td><td><span class="badge ${/reject|suspend|cancel|delete|revoke|invalid/.test(l.action) ? 'red' : /approve|verified|settled|created/.test(l.action) ? 'green' : ''}">${l.action}</span></td>
      <td class="small">${l.entity} <span class="num">${l.entity_id ?? ''}</span></td><td class="tiny muted" style="max-width:380px;overflow-wrap:anywhere">${auditDetails(l.details)}</td></tr>`)}</tbody></table></div>`);
  wireFilters(c, '#/audit', {});
}

async function pageBackups() {
  const c = shell('backups', 'النسخ الاحتياطي لقاعدة البيانات', isGM() ? html`<button class="btn btn-primary" id="mk">+ نسخة الآن</button>` : '');
  if (!isGM()) return denied(c);
  const { backups } = await api.get('/api/admin/backups');
  mount(c, html`<div class="alert info" style="margin-bottom:1rem">💾 تُنشأ نسخة تلقائياً كل 24 ساعة ويُحتفظ بآخر 14 نسخة على مساحة التخزين. للأمان الكامل نزّل نسخة دورياً واحفظها خارج الخادم (جهازك أو Google Drive).</div>
    <div class="table-wrap"><table class="table"><thead><tr><th>النسخة</th><th>التاريخ</th><th>الحجم</th><th></th></tr></thead><tbody>
    ${backups.length ? backups.map((b) => html`<tr><td class="num small">${b.name}</td><td>${fmtDateTime(b.created_at)}</td><td class="num">${(b.size / 1048576).toFixed(2)} MB</td><td><button class="btn btn-sm btn-outline" data-act="dl" data-name="${b.name}">⬇️ تنزيل</button></td></tr>`) : html`<tr><td colspan="4"><div class="empty">لا توجد نسخ بعد</div></td></tr>`}</tbody></table></div>`);
  $('#mk')?.addEventListener('click', (e) => busy(e.currentTarget, async () => { await api.post('/api/admin/backups'); toast('تم إنشاء النسخة', 'success'); router.run(); }));
  bind(c, {
    dl: (el) => busy(el, async () => {
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(el.dataset.name)}`, { headers: { Authorization: `Bearer ${api.token}` } });
      if (!res.ok) throw new Error('تعذر تنزيل النسخة');
      const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = el.dataset.name; document.body.appendChild(a); a.click(); a.remove();
    }),
  });
}

async function pageAccount() {
  const c = shell('account', 'حسابي والإشعارات');
  mount(c, html`<div class="card" style="max-width:640px"><h3>${st.me.name}</h3><p class="small muted num" dir="ltr" style="text-align:end">${st.me.isOwner ? st.me.email : st.me.phone}</p><hr>
    ${pushRow()}<p class="hint" style="margin-top:.4rem">تصلك تنبيهات الاعتمادات الجديدة والطلبات المتأخرة على الجوال حتى لو كانت اللوحة مغلقة.</p><hr>
    ${st.me.isOwner ? html`<a class="btn btn-outline" href="#/security">🔐 الأمان وكلمة المرور والجلسات</a>` : html`<button class="btn btn-outline" data-act="pw2">🔑 تغيير كلمة المرور</button>`}</div>`);
  wirePushToggle(c, api, 'admin');
  bind(c, { pw2: () => changePasswordDialog(api) });
}

// ---------------- Owner security: login (email + MFA), setup, recovery, re-auth, security centre ----------------
const EVENT_AR = {
  login_success: ['✅', 'دخول ناجح'], login_failed: ['❌', 'كلمة مرور خاطئة'], password_ok: ['🔑', 'كلمة مرور صحيحة (بانتظار التحقق الثنائي)'], mfa_failed: ['⚠️', 'رمز تحقق ثنائي خاطئ'],
  lockout: ['🔒', 'قفل مؤقت بعد محاولات فاشلة'], logout: ['🚪', 'تسجيل خروج'], reauth: ['🛡️', 'تأكيد هوية لإجراء حساس'], reauth_failed: ['⚠️', 'فشل تأكيد الهوية'],
  session_revoked: ['⛔', 'إنهاء جلسة'], sessions_revoked_all: ['⛔', 'إنهاء جميع الجلسات'], password_changed: ['🔑', 'تغيير كلمة المرور'], password_reset: ['📧', 'إعادة تعيين كلمة المرور عبر البريد'],
  recovery_requested: ['📧', 'طلب استرداد كلمة المرور'], recovery_unavailable: ['📭', 'طلب استرداد (البريد غير مفعّل)'], reset_mfa_failed: ['⚠️', 'رمز خاطئ أثناء الاسترداد'],
  setup_completed: ['🏁', 'إعداد حساب المالك'], setup_failed: ['❌', 'محاولة إعداد برمز خاطئ'], recovery_codes_regenerated: ['🔁', 'إنشاء رموز استرداد جديدة'],
};
const codeHint = 'أدخل الرمز من تطبيق المصادقة (Google Authenticator / Microsoft Authenticator)، أو أحد رموز الاسترداد';

function reauthDialog() {
  return new Promise((resolve) => {
    let done = false;
    const owner = st.me?.role === 'super_admin';
    const m = modal({
      title: '🛡️ تأكيد الهوية',
      body: html`<p class="small muted" style="margin-bottom:.8rem">هذا إجراء حساس. أكّد هويتك للمتابعة — يبقى التأكيد صالحاً 10 دقائق.<br><span dir="ltr">Sensitive action — please confirm your identity.</span></p>
        <form id="raf"><div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required autocomplete="current-password"></div>
        ${owner ? html`<div class="field"><label>رمز التحقق</label><input class="input num" name="code" required dir="ltr" inputmode="numeric" autocomplete="one-time-code" placeholder="123456"><span class="hint">${codeHint}</span></div>` : ''}</form>`,
      foot: html`<button class="btn btn-primary" id="ra-ok">تأكيد</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    const f = m.el.querySelector('#raf');
    const go = (e) => busy(m.el.querySelector('#ra-ok'), async () => {
      e?.preventDefault();
      if (!f.reportValidity()) return;
      await api.post(owner ? '/api/owner/reauth' : '/api/auth/reauth', formData(f));
      done = true; m.close(); resolve(true);
    });
    m.el.querySelector('#ra-ok').addEventListener('click', go);
    f.addEventListener('submit', go);
    setTimeout(() => f.querySelector('input')?.focus(), 50);
  });
}
api.onReauth = reauthDialog;

function pageLogin({ query } = {}) {
  const tab = query?.tab === 'staff' ? 'staff' : 'owner';
  mount(root, html`<div class="auth-wrap"><div class="auth-card">${brand()}<h2 style="margin:1.2rem 0 .2rem">لوحة تحكم الإدارة</h2><p class="muted small" style="margin-bottom:1rem">دخول آمن — للمالك والموظفين المصرّح لهم فقط</p>
    <div id="setup-banner"></div>
    <div class="tabs" style="margin-bottom:1rem"><a href="#/login" class="${tab === 'owner' ? 'active' : ''}">👑 المالك</a><a href="#/login?tab=staff" class="${tab === 'staff' ? 'active' : ''}">🧑‍💼 الموظفون</a></div>
    <div id="lbox"></div></div></div>`);
  api.get('/api/owner/setup').then((s) => {
    if (s.needed) mount($('#setup-banner'), html`<div class="alert warn small" style="margin-bottom:1rem;display:block">لم يتم إعداد حساب المالك بعد. ${s.enabled ? html`<a class="orange bold" href="#/setup">ابدأ الإعداد الآمن ←</a>` : 'يجب تفعيل رمز الإعداد على الخادم أولاً.'}</div>`);
  }).catch(() => {});
  const box = $('#lbox');
  if (tab === 'staff') {
    mount(box, html`<form id="lf"><div class="field"><label>رقم الهاتف</label><input class="input" name="phone" dir="ltr" required autocomplete="username"></div><div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required autocomplete="current-password"></div><button class="btn btn-primary btn-lg btn-block" id="go">دخول</button></form>
      <p style="text-align:center;margin-top:.8rem"><a class="small orange bold" href="#" id="forgot">نسيت كلمة المرور؟</a></p>
`);
    $('#forgot').addEventListener('click', (e) => { e.preventDefault(); modal({ title: 'نسيت كلمة المرور؟', body: html`<p>تواصل مع مالك المنصة ليصدر لك كلمة مرور مؤقتة من صفحة «الموظفون والصلاحيات».</p>` }); });
    $('#lf').addEventListener('submit', (e) => { e.preventDefault(); busy($('#go'), async () => { api.setSession(await api.post('/api/auth/login', { ...formData($('#lf')), portal: 'admin', deviceId: deviceId() })); await boot(true); }); });
    return;
  }
  const passwordStep = () => {
    mount(box, html`<form id="of"><div class="field"><label>البريد الإلكتروني</label><input class="input" type="email" name="email" dir="ltr" required autocomplete="username"></div>
      <div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required autocomplete="current-password"></div>
      <button class="btn btn-primary btn-lg btn-block" id="go">متابعة</button></form>
      <p style="text-align:center;margin-top:.8rem"><a class="small orange bold" href="#" id="forgot">نسيت كلمة المرور؟</a></p>`);
    $('#forgot').addEventListener('click', (e) => { e.preventDefault(); recoverStep(); });
    $('#of').addEventListener('submit', (e) => { e.preventDefault(); busy($('#go'), async () => { const r = await api.post('/api/owner/login', formData($('#of'))); mfaStep(r.mfaToken); }); });
  };
  const mfaStep = (mfaToken) => {
    mount(box, html`<form id="mf"><div class="alert info small" style="margin-bottom:1rem;display:block">🔐 التحقق بخطوتين — Two-factor verification</div>
      <div class="field"><label>رمز التحقق</label><input class="input num" name="code" required dir="ltr" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" style="letter-spacing:.3em;text-align:center;font-size:1.2rem"><span class="hint">${codeHint}</span></div>
      <button class="btn btn-primary btn-lg btn-block" id="go">دخول</button></form><p style="text-align:center;margin-top:.8rem"><a class="small muted" href="#" id="back">← رجوع</a></p>`);
    $('[name=code]').focus();
    $('#back').addEventListener('click', (e) => { e.preventDefault(); passwordStep(); });
    $('#mf').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#go'), async () => {
        try {
          const r = await api.post('/api/owner/login/mfa', { mfaToken, code: $('[name=code]').value.trim() });
          api.setSession({ token: r.token, user: r.user });
          if (r.usedRecovery) toast(`دخلت برمز استرداد — تبقّى ${r.recoveryCodesLeft}. أنشئ رموزاً جديدة من صفحة الأمان.`, 'orange');
          await boot(true);
        } catch (err) { if (err.details?.code === 'MFA_EXPIRED') passwordStep(); throw err; }
      });
    });
  };
  const recoverStep = () => {
    mount(box, html`<form id="rf"><p class="small" style="margin-bottom:.8rem">أدخل بريد حساب المالك وسنرسل رابط إعادة تعيين صالحاً 30 دقيقة. ستحتاج أيضاً رمز تطبيق المصادقة أو رمز استرداد.</p>
      <div class="field"><label>البريد الإلكتروني</label><input class="input" type="email" name="email" dir="ltr" required></div><button class="btn btn-primary btn-block" id="go">إرسال الرابط</button></form>
      <p style="text-align:center;margin-top:.8rem"><a class="small muted" href="#" id="back">← رجوع</a></p>`);
    $('#back').addEventListener('click', (e) => { e.preventDefault(); passwordStep(); });
    $('#rf').addEventListener('submit', (e) => { e.preventDefault(); busy($('#go'), async () => { const r = await api.post('/api/owner/recover', formData($('#rf'))); mount(box, html`<div class="alert ok" style="display:block">${r.message}<br><span class="small" dir="ltr">${r.messageEn}</span></div><p style="text-align:center;margin-top:.8rem"><a class="small orange bold" href="#/login">← العودة لتسجيل الدخول</a></p>`); }); });
  };
  passwordStep();
}

function pageSetup() {
  mount(root, html`<div class="auth-wrap" style="align-items:start"><div class="auth-card" style="width:min(100%,560px)">${brand()}<h2 style="margin:1.2rem 0 .2rem">إعداد حساب المالك</h2>
    <p class="muted small" style="margin-bottom:1rem">يتم مرة واحدة فقط. بعد الإعداد لا يمكن لأي شخص إنشاء حساب مالك أو مدير عام آخر.</p><div id="sbox"></div></div></div>`);
  const box = $('#sbox');
  api.get('/api/owner/setup').then((s) => {
    if (!s.needed) { mount(box, html`<div class="alert ok" style="display:block">تم إعداد حساب المالك مسبقاً.</div><a class="btn btn-primary btn-block" style="margin-top:1rem" href="#/login">تسجيل الدخول</a>`); return; }
    mount(box, html`<form id="s1">
      <div class="field"><label>رمز الإعداد (من مزوّد الاستضافة)</label><input class="input" name="setupToken" dir="ltr" required autocomplete="off"><span class="hint">رمز سري لمرة واحدة محفوظ في إعدادات الخادم (OWNER_SETUP_TOKEN).</span></div>
      <div class="field"><label>اسمك</label><input class="input" name="name" required minlength="2"></div>
      <div class="field"><label>بريدك الإلكتروني الرسمي</label><input class="input" type="email" name="email" dir="ltr" required autocomplete="username"></div>
      <div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required minlength="12" autocomplete="new-password"><span class="hint">12 حرفاً على الأقل، وتحتوي 3 من: حرف صغير، حرف كبير، رقم، رمز. لا تستخدمها في أي موقع آخر.</span></div>
      <div class="field"><label>تأكيد كلمة المرور</label><input class="input" type="password" name="confirm" required minlength="12" autocomplete="new-password"></div>
      <button class="btn btn-primary btn-lg btn-block" id="go">متابعة: ربط تطبيق المصادقة</button></form>`);
    $('#s1').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#go'), async () => {
        const b = formData($('#s1'));
        if (b.password !== b.confirm) throw new Error('كلمتا المرور غير متطابقتين');
        const r = await api.post('/api/owner/setup/start', { setupToken: b.setupToken, name: b.name, email: b.email, password: b.password });
        mfaSetup(r);
      });
    });
  }).catch(errorToast);
  const mfaSetup = (r) => {
    mount(box, html`<h4 style="margin-bottom:.5rem">التحقق بخطوتين (إلزامي)</h4>
      <ol class="small" style="padding-inline-start:1.2rem;line-height:1.9"><li>ثبّت تطبيق <b>Google Authenticator</b> أو <b>Microsoft Authenticator</b> على جوالك.</li><li>امسح الرمز التالي من داخل التطبيق، أو اضغط «فتح في التطبيق» إذا كنت على الجوال.</li><li>أدخل الرمز المكوّن من 6 أرقام الذي يظهر في التطبيق.</li></ol>
      <div style="text-align:center;margin:.8rem 0"><img src="${r.qr}" alt="QR" style="width:220px;height:220px;border-radius:12px;border:1px solid var(--gray-100)"></div>
      <p class="small" style="text-align:center">أو أدخل المفتاح يدوياً:<br><b class="num" dir="ltr" style="letter-spacing:.12em;word-break:break-all">${r.secret.replace(/(.{4})/g, '$1 ').trim()}</b></p>
      <p style="text-align:center;margin:.6rem 0"><a class="btn btn-outline btn-sm" href="${r.otpauthUri}">📱 فتح في تطبيق المصادقة</a></p>
      <form id="s2"><div class="field"><label>الرمز من التطبيق</label><input class="input num" name="code" required dir="ltr" inputmode="numeric" maxlength="6" autocomplete="one-time-code" style="letter-spacing:.3em;text-align:center;font-size:1.2rem"></div>
      <button class="btn btn-primary btn-lg btn-block" id="go2">تأكيد وإنشاء الحساب</button></form>`);
    $('#s2').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#go2'), async () => {
        const f = await api.post('/api/owner/setup/finish', { setupId: r.setupId, code: $('[name=code]').value.trim() });
        recoveryCodesView(box, f.recoveryCodes, async () => { api.setSession({ token: f.token, user: f.user }); await boot(true); });
      });
    });
  };
}

function recoveryCodesView(box, codes, onDone) {
  mount(box, html`<div class="alert warn" style="display:block;margin-bottom:.8rem"><b>احفظ رموز الاسترداد الآن.</b> تُعرض مرة واحدة فقط. استخدم أي رمز منها (مرة واحدة) إذا فقدت جوالك أو تطبيق المصادقة.</div>
    <div class="card flat" style="display:grid;grid-template-columns:1fr 1fr;gap:.4rem;font-size:1.05rem;text-align:center" dir="ltr">${codes.map((c) => html`<b class="num">${c}</b>`)}</div>
    <div class="row" style="margin:.8rem 0;gap:.5rem"><button class="btn btn-outline btn-sm" id="cp">📋 نسخ</button><button class="btn btn-outline btn-sm" id="dl">⬇️ تنزيل ملف</button></div>
    <label class="check"><input type="checkbox" id="saved"> <span class="small">حفظت الرموز في مكان آمن (خارج هذا الجهاز)</span></label>
    <button class="btn btn-primary btn-lg btn-block" id="cont" disabled style="margin-top:.8rem">متابعة</button>`);
  const text = `ZOL FOOD owner recovery codes (${new Date().toISOString().slice(0, 10)})\n${codes.join('\n')}\n`;
  $('#cp', box).addEventListener('click', () => navigator.clipboard?.writeText(text).then(() => toast('تم النسخ', 'success')).catch(() => toast('انسخ الرموز يدوياً', 'error')));
  $('#dl', box).addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = 'tawseela-recovery-codes.txt'; a.click(); });
  $('#saved', box).addEventListener('change', (e) => { $('#cont', box).disabled = !e.target.checked; });
  $('#cont', box).addEventListener('click', (e) => busy(e.currentTarget, onDone));
}

function pageReset({ params }) {
  mount(root, html`<div class="auth-wrap"><div class="auth-card">${brand()}<h2 style="margin:1.2rem 0 .2rem">تعيين كلمة مرور جديدة</h2><p class="muted small" style="margin-bottom:1rem">حساب المالك</p>
    <form id="rf"><div class="field"><label>كلمة المرور الجديدة</label><input class="input" type="password" name="password" required minlength="12" autocomplete="new-password"><span class="hint">12 حرفاً على الأقل و3 أنواع أحرف</span></div>
    <div class="field"><label>تأكيد كلمة المرور</label><input class="input" type="password" name="confirm" required minlength="12" autocomplete="new-password"></div>
    <div class="field"><label>رمز التحقق</label><input class="input num" name="code" required dir="ltr" autocomplete="one-time-code"><span class="hint">${codeHint}</span></div>
    <button class="btn btn-primary btn-lg btn-block" id="go">حفظ</button></form></div></div>`);
  $('#rf').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#go'), async () => {
      const b = formData($('#rf'));
      if (b.password !== b.confirm) throw new Error('كلمتا المرور غير متطابقتين');
      await api.post('/api/owner/reset', { token: params.token, password: b.password, code: b.code });
      toast('تم تغيير كلمة المرور وإنهاء جميع الجلسات. سجّل الدخول الآن', 'success');
      location.hash = '#/login';
    });
  });
}

// ---- Moving to a new server (owner) ----
const HANDOVER_AR = { off: 'يعمل عادياً', readonly: 'للقراءة فقط (استعداد للنقل)', redirect: 'يحوّل الزوار للخادم الجديد' };
function migrationCard(m) {
  return html`<div class="card" style="margin-top:1rem"><h4>نقل الخادم</h4>
    <p class="small muted" style="margin-bottom:.6rem">لنقل التطبيق لخادم جديد بكل بياناته وإعداداته، بدون نسخ أي مفاتيح يدوياً.</p>
    <p class="small">رمز النقل: ${m.code.active ? html`<span class="badge amber">فعّال حتى ${fmtDateTime(m.code.expiresAt)}</span> <span class="tiny muted">استُخدم ${m.code.pulls} مرة</span>` : html`<span class="badge">لا يوجد</span>`}</p>
    <p class="small" style="margin:.3rem 0 .7rem">وضع هذا الخادم: <span class="badge ${m.handover.mode === 'off' ? 'green' : 'amber'}">${HANDOVER_AR[m.handover.mode]}</span>${m.handover.target ? html` <span class="tiny" dir="ltr">${m.handover.target}</span>` : ''}</p>
    <div class="row" style="gap:.5rem;flex-wrap:wrap">
      <button class="btn btn-outline btn-sm" data-act="migcode">🔑 إنشاء رمز نقل</button>
      ${m.code.active ? html`<button class="btn btn-ghost btn-sm red" data-act="migrevoke">إلغاء الرمز</button>` : ''}
      ${m.handover.mode === 'off' ? html`<button class="btn btn-outline btn-sm" data-act="migro">⏸️ قراءة فقط</button>` : html`<button class="btn btn-outline btn-sm" data-act="migoff">▶️ رجوع للعمل العادي</button>`}
      ${m.handover.mode !== 'redirect' ? html`<button class="btn btn-dark btn-sm" data-act="migredir">↪️ تحويل الزوار للخادم الجديد</button>` : ''}
      ${m.source ? html`<button class="btn btn-primary btn-sm" data-act="migsync">⬇️ مزامنة نهائية من الخادم القديم</button>` : ''}
    </div>${m.source ? html`<p class="tiny muted" style="margin-top:.5rem">هذا هو الخادم الجديد · الخادم القديم: <span dir="ltr">${m.source}</span></p>` : ''}</div>`;
}
function migrationActions() {
  const setMode = async (mode, target) => { await api.post('/api/owner/migration/handover', { mode, target }); toast('تم', 'success'); router.run(); };
  return {
    migcode: async () => {
      if (!(await confirmDialog({ title: 'إنشاء رمز نقل', message: 'الرمز يسمح لخادم جديد بنسخ كل البيانات والإعدادات خلال 3 ساعات. لا تعطِه لأي شخص، والصقه فقط في صفحة الخادم الجديد.', confirmText: 'إنشاء' }))) return;
      const r = await api.post('/api/owner/migration/code', {});
      modal({ title: 'رمز النقل', body: html`<div class="alert warn small" style="margin-bottom:.7rem">يظهر مرة واحدة. صالح حتى ${fmtDateTime(r.expiresAt)}.</div>
        <div class="card flat num" dir="ltr" style="word-break:break-all;font-size:.95rem;user-select:all" id="migc">${r.code}</div>`,
        foot: html`<button class="btn btn-primary" id="migcopy">نسخ الرمز</button><button class="btn btn-ghost" data-close>إغلاق</button>` })
        .el.querySelector('#migcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.code); toast('تم النسخ', 'success'); } catch { toast('انسخه يدوياً'); } });
      router.run();
    },
    migrevoke: async () => { await api.post('/api/owner/migration/code/revoke', {}); toast('تم إلغاء الرمز', 'success'); router.run(); },
    migro: async () => { if (await confirmDialog({ title: 'قراءة فقط', message: 'سيتوقف استقبال الطلبات والتعديلات في هذا الخادم حتى تنتهي المزامنة النهائية.', confirmText: 'تفعيل', danger: true })) await setMode('readonly'); },
    migoff: async () => setMode('off'),
    migredir: async () => {
      const m = modal({ title: 'تحويل الزوار للخادم الجديد', body: html`<p class="small" style="margin-bottom:.6rem">كل من يفتح العنوان القديم سيُحوَّل للجديد، ورسائل واتساب ستُمرَّر للجديد تلقائياً. استخدمه فقط بعد التأكد أن الخادم الجديد يعمل.</p>
        <div class="field"><label>عنوان الخادم الجديد</label><input class="input" id="migt" dir="ltr" placeholder="https://..." required></div>`,
        foot: html`<button class="btn btn-danger" id="migok">تحويل</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#migok').addEventListener('click', (e) => busy(e.currentTarget, async () => { await setMode('redirect', m.el.querySelector('#migt').value.trim()); m.close(); }));
    },
    waname: (el) => busy(el, async () => {
      const r = await api.post('/api/owner/whatsapp-number/name', { name: document.getElementById('waname').value.trim() });
      toast(`تم إرسال الطلب لـ Meta — الحالة: ${WA_NAME_STATUS[r.status?.newNameStatus] || r.status?.newNameStatus || 'قيد المعالجة'}`, 'success'); router.run();
    }),
    wareg: async () => {
      const m = modal({ title: 'تثبيت اسم واتساب الجديد', body: html`<p class="small" style="margin-bottom:.6rem">رمز الحماية هو رمز التحقق بخطوتين (6 أرقام) اللي حطيته للرقم في WhatsApp Manager. بيتبعت لـ Meta مباشرة وما بيتحفظ عندنا.</p>
        <div class="field"><label>رمز الحماية</label><input class="input" id="wapin" dir="ltr" inputmode="numeric" maxlength="6" autocomplete="off" required></div>`,
        foot: html`<button class="btn btn-primary" id="wapok">تثبيت</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#wapok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
        const r = await api.post('/api/owner/whatsapp-number/register', { pin: m.el.querySelector('#wapin').value.trim() });
        m.close(); toast(`تم — الاسم الظاهر الآن: ${r.status?.name || 'يتحدث خلال دقائق'}`, 'success'); router.run();
      }));
    },
    migsync: async () => {
      const m = modal({ title: 'مزامنة نهائية', body: html`<p class="small" style="margin-bottom:.6rem">ينسخ آخر نسخة من بيانات الخادم القديم إلى هنا ثم يعيد التشغيل. أنشئ رمز نقل جديداً في الخادم القديم والصقه هنا.</p>
        <div class="field"><label>رمز النقل</label><input class="input" id="migsc" dir="ltr" placeholder="mig_..." required></div>`,
        foot: html`<button class="btn btn-primary" id="migsok">مزامنة</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#migsok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
        const r = await api.post('/api/owner/migration/resync', { code: m.el.querySelector('#migsc').value.trim() });
        m.close(); toast(`تم نسخ ${r.files} ملف — الخادم يعيد التشغيل، سجّل الدخول مجدداً بعد لحظات`, 'success');
      }));
    },
  };
}

const WA_NAME_STATUS = { APPROVED: 'تمت الموافقة', AVAILABLE_WITHOUT_REVIEW: 'متاح بدون مراجعة', PENDING_REVIEW: 'قيد المراجعة', DECLINED: 'مرفوض', NON_EXISTS: 'غير موجود', NONE: '—' };
function cfgWa(r) {
  const w = r?.status;
  return w ? { ...w, newNameLabel: WA_NAME_STATUS[w.newNameStatus] || w.newNameStatus || '' } : null;
}

async function pageSecurity() {
  const c = shell('security', 'الأمان والجلسات');
  if (st.me.role !== 'super_admin') return denied(c);
  const d = await api.get('/api/owner/security');
  const mig = await api.get('/api/owner/migration').catch(() => null);
  const demo = await api.get('/api/owner/demo').catch(() => null);
  const off = await api.get('/api/owner/offsite').catch(() => null);
  const wa = cfgWa(await api.get('/api/owner/whatsapp-number').catch(() => null));
  const cfg = d.config;
  const flag = (on, yes, no) => (on ? html`<span class="badge green">✓ ${yes}</span>` : html`<span class="badge amber">${no}</span>`);
  mount(c, html`<div class="grid grid-4">
      <div class="stat"><span class="k">التحقق عبر واتساب للتسجيل</span><span class="v" style="font-size:1rem">${flag(cfg.whatsapp, 'مفعّل', 'بانتظار بيانات واتساب')}</span></div>
      <div class="stat"><span class="k">بريد الاسترداد والتنبيهات</span><span class="v" style="font-size:1rem">${flag(cfg.email, 'مفعّل', 'بانتظار مفتاح البريد')}</span></div>
      <div class="stat"><span class="k">تشفير كلمات المرور</span><span class="v" style="font-size:1rem">${cfg.passwordAlgorithm === 'argon2id' ? html`<span class="badge green">Argon2id</span>` : html`<span class="badge">scrypt</span>`}</span></div>
      <div class="stat"><span class="k">انتهاء الجلسة</span><span class="v" style="font-size:.95rem">${cfg.idleMin} د خمول · ${cfg.absoluteHours} س حد أقصى</span></div></div>
    <div class="grid grid-2 stack-sm" style="margin-top:1rem">
      <div class="card"><h4>حساب المالك</h4><p class="small muted" dir="ltr" style="text-align:end">${d.email}</p><hr>
        <p class="small">التحقق بخطوتين: <span class="badge green">مفعّل دائماً</span></p>
        <p class="small" style="margin:.4rem 0">رموز الاسترداد المتبقية: <b class="num ${d.recoveryCodesLeft <= 3 ? 'red' : ''}">${d.recoveryCodesLeft}</b> من 10</p>
        <div class="row" style="gap:.5rem;flex-wrap:wrap"><button class="btn btn-outline btn-sm" data-act="pw">🔑 تغيير كلمة المرور</button><button class="btn btn-outline btn-sm" data-act="codes">🔁 رموز استرداد جديدة</button></div></div>
      <div class="card"><h4>حماية فورية</h4><p class="small muted" style="margin-bottom:.6rem">إذا شككت في أي دخول، أنهِ الجلسات ثم غيّر كلمة المرور.</p>
        <div class="row" style="gap:.5rem;flex-wrap:wrap"><button class="btn btn-dark btn-sm" data-act="revall">⛔ إنهاء جلساتي الأخرى</button><button class="btn btn-danger btn-sm" data-act="revstaff">⛔ إنهاء كل الجلسات (مع الموظفين)</button></div></div></div>
    ${wa ? html`<div class="card" style="margin-top:1rem"><h4>💬 رقم واتساب</h4>
      <p class="small" style="margin:.3rem 0">الرقم <b class="num" dir="ltr">${wa.number}</b> · الجودة ${wa.quality === 'GREEN' ? html`<span class="badge green">ممتازة</span>` : html`<span class="badge amber">${wa.quality || '—'}</span>`}</p>
      <p class="small">الاسم الظاهر للعملاء: <b>${wa.name}</b>${wa.newName && wa.newName !== wa.name ? html` · الاسم الجديد المطلوب: <b>${wa.newName}</b> <span class="badge amber">${wa.newNameLabel}</span>` : ''}</p>
      <p class="tiny muted" style="margin:.4rem 0 .6rem">بعد ما Meta توافق على الاسم الجديد، لازم يُعاد تسجيل الرقم عشان يظهر للعملاء. اكتب رمز الحماية (6 أرقام) اللي حطيته للرقم — الرمز ما بيتحفظ.</p>
      ${wa.newName && wa.newName !== wa.name ? html`<button class="btn btn-primary btn-sm" data-act="wareg">تثبيت الاسم الجديد</button>`
        : html`<div class="row" style="gap:.5rem;flex-wrap:wrap;align-items:center"><input class="input" id="waname" value="ZOL FOOD" style="max-width:14rem" dir="ltr"><button class="btn btn-primary btn-sm" data-act="waname">طلب تغيير الاسم</button></div>`}</div>` : ''}
    ${demo && (demo.users || demo.stores) ? html`<div class="card" style="margin-top:1rem;border-color:var(--red)"><h4>🧹 البيانات التجريبية</h4>
      <p class="small" style="margin:.4rem 0">موجود حالياً: <b class="num">${demo.users}</b> حساب تجريبي · <b class="num">${demo.stores}</b> متجر · <b class="num">${demo.orders}</b> طلب${demo.realOrdersAtDemoStores ? html` (منها <b class="num">${demo.realOrdersAtDemoStores}</b> طلب تجربة من حسابات حقيقية على متاجر تجريبية)` : ''}.</p>
      <p class="tiny muted" style="margin-bottom:.6rem">احذفها يوم الإطلاق. الحسابات الحقيقية ما بتتأثر، وبتتأخذ نسخة احتياطية كاملة تلقائياً قبل الحذف.</p>
      <button class="btn btn-danger btn-sm" data-act="demopurge">حذف البيانات التجريبية</button></div>` : ''}
    <div class="card" style="margin-top:1rem;border-color:var(--red)"><h4>🔄 البدء من الصفر</h4>
      <p class="small" style="margin:.4rem 0">يحذف كل الطلبات والعمليات المالية والتسويات والكشوفات والإعلانات والشكاوى ومحادثات الدعم ومهام الموظفين الإلكترونيين والإحصائيات. <b>تبقى</b> كل الحسابات والمتاجر والمنتجات والإعدادات.</p>
      <p class="tiny muted" style="margin-bottom:.6rem">تتأخذ نسخة احتياطية كاملة تلقائياً قبل التصفير.</p>
      <button class="btn btn-danger btn-sm" data-act="opsreset">تصفير كل العمليات</button></div>
    ${off ? html`<div class="card" style="margin-top:1rem"><h4>☁️ نسخة احتياطية أسبوعية في بريدك</h4>
      <p class="small muted" style="margin:.3rem 0 .6rem">كل أسبوع تتبعت لبريدك نسخة كاملة مضغوطة ومشفّرة من البيانات. لو الخادم ضاع، البيانات بترجع منها بمفتاحك.</p>
      ${off.configured ? html`<p class="small">الحالة: <span class="badge green">مفعّل</span> · بصمة المفتاح <b class="num" dir="ltr">${off.fingerprint}</b></p>
        <p class="small" style="margin:.3rem 0">آخر نسخة: ${off.lastSentAt ? html`<b>${fmtDateTime(off.lastSentAt)}</b> <span class="tiny muted">(${(off.lastSize / 1048576).toFixed(1)} ميجا · ${off.lastIncluded === 'full' ? 'كاملة' : 'قاعدة البيانات فقط'})</span>` : html`<span class="muted">لسه ما اترسلت</span>`}</p>
        ${off.lastError ? html`<div class="alert warn small">آخر محاولة فشلت: ${off.lastError}</div>` : ''}`
        : html`<p class="small">الحالة: <span class="badge amber">غير مفعّل</span></p>`}
      ${!off.mail ? html`<div class="alert warn small" style="margin-top:.4rem">خدمة البريد غير مضبوطة.</div>` : ''}
      <div class="row" style="gap:.5rem;flex-wrap:wrap;margin-top:.6rem">
        ${off.configured ? html`<button class="btn btn-primary btn-sm" data-act="offsend">📤 أرسل نسخة الآن</button><button class="btn btn-ghost btn-sm" data-act="offkey">تغيير المفتاح</button>`
          : html`<button class="btn btn-primary btn-sm" data-act="offkey">🔑 تفعيل وإنشاء المفتاح</button>`}</div></div>` : ''}
    ${mig ? migrationCard(mig) : ''}
    <h3 style="margin:1.2rem 0 .6rem">الجلسات النشطة (${d.sessions.length})</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>المستخدم</th><th>الجهاز</th><th>IP</th><th>بدأت</th><th>آخر نشاط</th><th></th></tr></thead><tbody>
      ${d.sessions.map((s) => html`<tr><td><b>${s.name}</b> ${s.role === 'super_admin' ? html`<span class="badge orange">المالك</span>` : html`<span class="badge">موظف</span>`}</td><td class="small">${s.device}</td><td class="num small" dir="ltr">${s.ip || '—'}</td>
        <td class="small">${fmtDateTime(s.created_at)}</td><td class="small">${timeAgo(s.last_seen_at)}</td><td>${s.current ? html`<span class="badge green">هذا الجهاز</span>` : html`<button class="btn btn-sm btn-ghost red" data-act="rev" data-id="${s.id}">إنهاء</button>`}</td></tr>`)}</tbody></table></div>
    <h3 style="margin:1.2rem 0 .6rem">سجل الدخول والأمان</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>الحدث</th><th>المستخدم</th><th>الجهاز</th><th>IP</th></tr></thead><tbody>
      ${d.events.map((e) => { const [i, t] = EVENT_AR[e.kind] || ['•', e.kind]; return html`<tr class="${['login_failed', 'mfa_failed', 'lockout', 'reauth_failed', 'setup_failed', 'reset_mfa_failed'].includes(e.kind) ? 'warn-row' : ''}"><td class="small">${fmtDateTime(e.created_at)}</td><td>${i} ${t}</td><td class="small">${e.name || '—'}</td><td class="small">${e.device || '—'}</td><td class="num small" dir="ltr">${e.ip || '—'}</td></tr>`; })}</tbody></table></div>`);
  bind(c, {
    ...migrationActions(mig),
    offkey: async () => {
      if (off.configured && !(await confirmDialog({ title: 'تغيير المفتاح', message: 'النسخ القديمة في بريدك حتحتاج المفتاح القديم. متأكد؟', confirmText: 'تغيير', danger: true }))) return;
      const k = await api.post('/api/owner/offsite/key', {});
      const m = modal({ title: 'مفتاح النسخ الاحتياطي — يظهر مرة واحدة', body: html`<div class="alert warn small" style="margin-bottom:.7rem">اكتب المفتاح ده واحفظه في مكان آمن خارج الجوال والبريد (ورقة أو مدير كلمات مرور). بدونه النسخ ما بتتفتح، وما في أي طريقة لاسترجاعه.</div>
        <div class="card flat num" dir="ltr" style="font-size:1.1rem;letter-spacing:.04em;line-height:1.8;word-break:normal;overflow-wrap:normal;user-select:all;text-align:center">${k.key.split("-").map((g) => html`<span style="white-space:nowrap">${g}</span>`).reduce((a, g, i) => (i ? html`${a}-<wbr>${g}` : html`${g}`), "")}</div>
        <p class="tiny muted" style="margin-top:.5rem">بصمة المفتاح (للتأكد لاحقاً): <b dir="ltr">${k.fingerprint}</b></p>
        <label class="check" style="margin-top:.7rem"><input type="checkbox" id="offsaved"> <span class="small">حفظت المفتاح في مكان آمن</span></label>`,
        foot: html`<button class="btn btn-outline" id="offcopy">نسخ</button><button class="btn btn-primary" id="offdone">تم</button>` });
      m.el.querySelector('#offcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(k.key); toast('تم النسخ', 'success'); } catch { toast('انسخه يدوياً'); } });
      m.el.querySelector('#offdone').addEventListener('click', () => { if (!m.el.querySelector('#offsaved').checked) return toast('علّم إنك حفظت المفتاح أولاً'); m.close(); router.run(); return undefined; });
    },
    offsend: (el) => busy(el, async () => { const r = await api.post('/api/owner/offsite/send', {}); toast(`اترسلت نسخة (${(r.size / 1048576).toFixed(1)} ميجا) لبريدك`, 'success'); router.run(); }),
    demopurge: async () => {
      const phrase = await confirmDialog({ title: 'حذف البيانات التجريبية', message: `سيتم حذف ${demo.users} حساب و${demo.stores} متجر و${demo.orders} طلب نهائياً (مع نسخة احتياطية قبلها). للتأكيد اكتب: احذف البيانات التجريبية`, confirmText: 'حذف نهائي', danger: true, input: { label: 'عبارة التأكيد', required: true } });
      if (!phrase) return;
      try { const r = await api.post('/api/owner/demo/purge', { confirm: phrase.trim() }); toast(`تم الحذف: ${r.users} حساب، ${r.stores} متجر، ${r.orders} طلب`, 'success'); router.run(); } catch (e) { errorToast(e); }
    },
    opsreset: async () => {
      const phrase = await confirmDialog({ title: 'تصفير كل العمليات', message: 'سيتم حذف كل الطلبات والعمليات المالية والتسويات نهائياً (مع نسخة احتياطية قبلها). الحسابات والمتاجر باقية. للتأكيد اكتب: صفر كل العمليات', confirmText: 'تصفير', danger: true, input: { label: 'عبارة التأكيد', required: true } });
      if (!phrase) return;
      try { const r = await api.post('/api/owner/ops-reset', { confirm: phrase.trim() }); toast(`تم التصفير — حُذف ${r.counts.orders || 0} طلب`, 'success'); router.run(); } catch (e) { errorToast(e); }
    },
    rev: async (el) => { if (await confirmDialog({ title: 'إنهاء الجلسة', message: 'سيتم تسجيل خروج هذا الجهاز فوراً.', confirmText: 'إنهاء', danger: true })) { await api.post(`/api/owner/sessions/${el.dataset.id}/revoke`); toast('تم إنهاء الجلسة', 'success'); router.run(); } },
    revall: async () => { const r = await api.post('/api/owner/sessions/revoke-all', {}); toast(`تم إنهاء ${r.revoked} جلسة`, 'success'); router.run(); },
    revstaff: async () => { if (await confirmDialog({ title: 'إنهاء كل الجلسات', message: 'سيتم تسجيل خروج جميع الموظفين وأجهزتك الأخرى فوراً.', confirmText: 'إنهاء الكل', danger: true })) { const r = await api.post('/api/owner/sessions/revoke-all', { includeStaff: true }); toast(`تم إنهاء ${r.revoked} جلسة`, 'success'); router.run(); } },
    codes: async () => {
      if (!(await confirmDialog({ title: 'رموز استرداد جديدة', message: 'ستتوقف الرموز القديمة عن العمل فوراً.', confirmText: 'إنشاء' }))) return;
      const r = await api.post('/api/owner/recovery-codes', {});
      const m = modal({ title: 'رموز الاسترداد الجديدة', body: html`<div id="rcb"></div>` });
      recoveryCodesView(m.el.querySelector('#rcb'), r.recoveryCodes, async () => { m.close(); router.run(); });
    },
    pw: () => {
      const m = modal({ title: 'تغيير كلمة مرور المالك', body: html`<form id="opf"><div class="field"><label>كلمة المرور الجديدة</label><input class="input" type="password" name="next" required minlength="12" autocomplete="new-password"><span class="hint">12 حرفاً على الأقل و3 أنواع أحرف. ستنتهي جلساتك الأخرى.</span></div>
        <div class="field"><label>تأكيد</label><input class="input" type="password" name="confirm" required minlength="12" autocomplete="new-password"></div></form>`, foot: html`<button class="btn btn-primary" id="opok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#opok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
        const f = m.el.querySelector('#opf'); if (!f.reportValidity()) return;
        const b = formData(f); if (b.next !== b.confirm) throw new Error('كلمتا المرور غير متطابقتين');
        await api.post('/api/owner/password', { next: b.next }); m.close(); toast('تم تغيير كلمة المرور', 'success'); router.run();
      }));
    },
  });
}


// ---------------- Complaints ----------------
async function pageComplaints({ query }) {
  const c = shell('complaints', 'الشكاوى والنزاعات');
  if (query.tab === 'whatsapp' && (can('orders.view') || can('chats.desk'))) return pageSupportTickets(c, query);
  if (!can('orders.view')) return denied(c);
  const status = query.status ?? 'active';
  const { complaints } = await api.get(`/api/admin/complaints?${qs({ status })}`);
  const ST = { open: 'amber', investigating: 'blue', waiting_info: 'amber', resolved: 'green', rejected: 'red' };
  const PR = { low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' };
  mount(c, html`<div class="tabs">${[['active', 'المفتوحة'], ['resolved', 'المحلولة'], ['rejected', 'المرفوضة'], ['', 'الكل']].map(([k, t]) => html`<a href="#/complaints?${qs({ status: k })}" class="${status === k ? 'active' : ''}">${t}</a>`)}<a href="#/complaints?tab=whatsapp">💬 رسائل واتساب ${st.badges.support ? html`<span class="n num">${st.badges.support}</span>` : ''}</a></div>
    <div class="table-wrap" style="margin-top:1rem"><table class="table"><thead><tr><th>الرمز</th><th>العميل</th><th>الطلب / المتجر</th><th>التصنيف</th><th>الأولوية</th><th>الحالة</th><th>الوقت</th><th></th></tr></thead><tbody>
    ${complaints.length ? complaints.map((x) => html`<tr><td class="num">${x.code}</td><td>${x.customer_name}</td><td class="small"><span class="num">${x.order_code || '—'}</span><div class="tiny muted">${x.store_name || ''}</div></td><td>${x.category_ar}</td><td class="tiny">${PR[x.priority]}</td>
      <td><span class="badge ${ST[x.status]}">${x.status_ar}</span></td><td class="tiny">${timeAgo(x.created_at)}</td><td><button class="btn btn-sm btn-outline" data-act="open" data-id="${x.id}">عرض</button></td></tr>`) : html`<tr><td colspan="8" class="muted small">لا توجد شكاوى</td></tr>`}</tbody></table></div>`);
  bind(c, {
    open: (el) => {
      const x = complaints.find((k) => String(k.id) === el.dataset.id);
      const closed = ['resolved', 'rejected'].includes(x.status);
      const m = modal({ title: `الشكوى ${x.code}`, body: html`<p class="small"><b>${x.subject}</b></p><p class="small" style="white-space:pre-line;overflow-wrap:anywhere">${x.body}</p>
        <p class="tiny muted">${x.category_ar} · ${x.customer_name} · الطلب ${x.order_code || '—'} · ${fmtDateTime(x.created_at)}</p>${x.resolution ? html`<div class="alert info small">${x.resolution}</div>` : ''}
        ${!closed && can('orders.intervene') ? html`<div class="field" style="margin-top:.6rem"><label>القرار المرسل للعميل</label><textarea class="input" id="res" rows="3" maxlength="600"></textarea></div>` : ''}`,
      foot: !closed && can('orders.intervene') ? html`<button class="btn btn-primary" id="ok">تم الحل</button><button class="btn btn-danger" id="no">رفض الشكوى</button><button class="btn btn-ghost" data-close>إغلاق</button>` : html`<button class="btn btn-ghost" data-close>إغلاق</button>` });
      const go = async (st) => { const r = m.el.querySelector('#res').value.trim(); if (r.length < 3) return toast('اكتب القرار'); try { await api.post(`/api/admin/complaints/${x.id}/decide`, { status: st, resolution: r }); m.close(); toast('تم', 'success'); router.run(); } catch (e) { errorToast(e); } };
      m.el.querySelector('#ok')?.addEventListener('click', () => go('resolved'));
      m.el.querySelector('#no')?.addEventListener('click', () => go('rejected'));
    },
  });
}

const aiOffice = createAiOffice({ api, shell, bind, router: { go: (h) => router.go(h), run: () => router.run() }, isGM, denied });

// ---------------- Boot ----------------
const authed = (fn) => (ctx) => (st.me ? fn(ctx) : (location.hash = '#/login'));
const router = createRouter([
  ['/', authed(() => router.go('#/overview'))], ['/overview', authed(pageOverview)], ['/reports', authed(pageReports)], ['/assistant', authed(pageAssistant)], ['/cities', authed(pageCities)], ['/merchants', authed(pageMerchants)], ['/stats', authed(pageStats)], ['/reg-fees', authed(pageRegFees)], ['/couriers', authed(pageCouriers)],
  ['/finance', authed(pageFinance)], ['/settlements', authed(pageSettlements)], ['/payables', authed(() => router.go('#/statements'))],
  ['/fin', authed((ctx) => pageFin(ctx, { shell, can, denied, api, router, qs, statementDrawer }))],
  ['/errands', authed(pageErrands)],
  ['/wallet-topups', authed(pageWalletTopups)],
  ['/payouts', authed((ctx) => pagePayouts(ctx, { shell, can, denied, api, router, statementDrawer, viewFile, isGM }))],
  ['/store-accounts', authed((ctx) => pageStoreAccounts(ctx, { shell, can, denied, api, router, statementDrawer, viewFile }))],
  ['/finance-summary', authed(() => router.go('#/fin'))], ['/statements', authed(pageStatements)], ['/review', authed(pageReview)], ['/adjustments', authed(pageAdjustments)], ['/fraud', authed(pageFraud)], ['/ledger', authed(({ query }) => router.go(`#/fin?${qs({ tab: 'ledger', account: query.account })}`))], ['/orders', authed(pageOrders)], ['/customers', authed(({ query }) => router.go(`#/phones?${qs({ tab: 'customer', q: query.q })}`))], ['/phones', authed(pagePhones)],
  ['/offices', authed((ctx) => offices.list(ctx))], ['/offices-rank', authed((ctx) => offices.rank(ctx))], ['/offices-payroll', authed((ctx) => offices.payroll(ctx))], ['/offices/staff/:uid', authed((ctx) => offices.staff(ctx))], ['/offices/:id', authed((ctx) => offices.office(ctx))], ['/my-work', authed((ctx) => offices.myWork(ctx))],
  ['/banners', authed(pageBanners)], ['/products', authed(pageProducts)], ['/promos', authed(pagePromos)], ['/ads', authed(pageAds)], ['/settings', authed(pageSettings)], ['/staff', authed(pageStaff)], ['/audit', authed(pageAudit)], ['/backups', authed(pageBackups)], ['/account', authed(pageAccount)], ['/security', authed(pageSecurity)], ['/complaints', authed(pageComplaints)], ['/chats', authed(pageChats)], ['/chats/:id', authed(pageChatThread)], ['/ai', authed((ctx) => aiOffice.page({ ...ctx, params: { tab: 'overview' } }))], ['/ai/:tab', authed((ctx) => aiOffice.page(ctx))], ['/login', pageLogin], ['/setup', pageSetup], ['/reset/:token', pageReset],
], { onRoute: () => { routeCtl.abort(); routeCtl = new AbortController(); scrollTo(0, 0); document.querySelectorAll('.overlay').forEach((o) => o.remove()); document.body.style.overflow = ''; } });

const offices = createOffices({ api, st, shell, denied, router, isGM, isBoss, html, mount, bind: (el, a) => bind(el, a), refreshBadges });
let booted = false;
async function boot(fromAuth = false) {
  st.meta ||= await api.cached('/api/meta', 300_000, { persist: true });
  if (api.token) {
    try { st.me = (await api.get('/api/me')).user; } catch { st.me = null; }
    if (st.me && !['staff', 'super_admin'].includes(st.me.role)) { api.setSession(null); st.me = null; }
  }
  if (!st.me) {
    const open = ['#/login', '#/setup'].some((h) => location.hash.startsWith(h)) || location.hash.startsWith('#/reset/');
    if (!open) location.hash = '#/login'; else router.run();
    return;
  }
  if (st.me.mustChangePassword) { await changePasswordDialog(api, { force: true }); st.me.mustChangePassword = false; }
  syncPush(api, 'admin');
  await refreshBadges();
  if (!booted) {
    booted = true;
    api.on((ev, d) => {
      if (ev === 'badges' || ev === 'order' || ev === 'ai' || ev === 'chat') refreshBadges();
      if (ev === 'notification') { toast(`🔔 ${d.title}`, 'orange'); beep(1); refreshBadges(); }
    });
  }
  if (fromAuth || ['', '#/', '#/login'].includes(location.hash)) { if (location.hash === '#/overview') router.run(); else location.hash = '#/overview'; } else router.run();
}
boot();

registerSW('admin');
