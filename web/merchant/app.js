import { phoneOtpField, wirePhoneOtp, hasPendingVerification } from '/shared/otp.js';
// Merchant Partner Portal — live order queue, catalog & menu management, store operations, analytics, onboarding.
import { html, mount, $, $$, money, moneyText, fmtDay, statementBadge, fmtDateTime, timeAgo, toast, errorToast, modal, confirmDialog, formData, busy, fileToDataUrl, createRouter,
  bindActions, raw, media, logo, statusBadge, approvalBadge, stars, brand, beep, VERTICAL_AR, PAYMENT_AR, DOC_AR, isEmoji, registerSW } from '/shared/ui.js';
import { createApi } from '/shared/api.js';
import { seal } from '/shared/verified.js';
import { prefButtons } from '/shared/prefs.js';
import { trackVisits } from '/shared/visit.js';
import { pickLocation } from '/shared/map.js';
import { renderChat } from '/shared/chat.js';
import { changePasswordDialog, enforcePasswordChange, forgotPasswordDialog, termsField, pushRow, wirePushToggle, syncPush, deleteAccountDialog } from '/shared/account.js';

const api = createApi('merchant');
trackVisits('merchant', api);
const root = $('#root');
const st = { store: null, docs: [], meta: null, soundOn: localStorage.getItem('tw_m_sound') !== '0', city: null };
let routeCtl = new AbortController();
const bind = (el, acts) => bindActions(el, acts, { signal: routeCtl.signal });
const REQUIRED = { restaurant: ['commercial_registration', 'health_license'], supermarket: ['commercial_registration', 'health_license'], pharmacy: ['commercial_registration', 'health_license', 'pharmacy_permit'], beauty: ['commercial_registration'], fashion: ['commercial_registration'] };
// Fashion stores say who they dress; health & beauty and fashion stores start with ready-made sections they can edit.
const AUDIENCES = [['men', '👔 رجالي'], ['women', '👗 نسائي'], ['kids', '🧒 أطفال'], ['local', '🧕 أزياء سودانية'], ['all', '🛍️ رجالي ونسائي وأطفال']];
const REJECT_REASONS = ['المبلغ لم يصل لحسابنا', 'رقم العملية لا يطابق الإيصال', 'الإيصال غير واضح', 'المكونات غير متوفرة', 'المتجر مزدحم جداً', 'المتجر على وشك الإغلاق', 'المنتج غير متوفر في المخزون', 'عنوان التوصيل بعيد'];

// ---------------- Shell ----------------
function shell(active, content, title) {
  const s = st.store;
  const nav = [['orders', '📥', 'الطلبات المباشرة'], ['history', '🧾', 'سجل الطلبات'], ['catalog', '📋', 'القائمة والمنتجات'], ['statements', '📒', 'التسويات'], ['store', '⚙️', 'إعدادات المتجر'], ['reports', '📊', 'التقارير والمبيعات'], ['promote', '📣', 'روّج متجرك'], ['documents', '📄', 'المستندات والتراخيص'], ['support', '💬', 'تواصل مع الموظفين']];
  mount(root, html`<div class="shell" id="shell">
    <aside class="sidebar">${brand(true)}<div class="grp">بوابة التجار</div>
      ${nav.map(([k, i, t]) => html`<a class="nav ${active === k ? 'active' : ''}" href="#/${k}"><span class="i">${i}</span><span class="lbl">${t}</span>${k === 'orders' ? html`<span class="cnt hidden" id="new-count"></span>` : ''}${k === 'support' ? html`<span class="cnt hidden" id="chat-count"></span>` : ''}</a>`)}
      <div class="me-box">${logo(s.logo)}<style>.me-box .logo{width:36px;height:36px;border-radius:10px;margin-bottom:.4rem}</style><b style="color:#fff">${s.name}</b><div>${VERTICAL_AR[s.vertical]} · ${st.city?.name_ar || ''}</div>
        <button class="btn btn-sm btn-dark" style="margin-top:.6rem;width:100%;background:rgba(255,255,255,.08)" data-act="pw">🔑 تغيير كلمة المرور</button>
        <button class="btn btn-sm btn-dark" style="margin-top:.4rem;width:100%;background:rgba(255,255,255,.08)" data-act="logout">تسجيل الخروج</button>
        <button class="btn btn-sm btn-dark" style="margin-top:.4rem;width:100%;background:none;opacity:.6;font-size:.75rem" data-act="delacct">حذف حسابي</button></div>
    </aside>
    <div class="main">
      <div class="topbar"><button class="icon-btn mobile-only" data-act="menu" aria-label="القائمة">☰</button><h1 class="grow">${title}</h1>
        ${s.approval_status === 'approved' ? html`<div class="seg" role="group" aria-label="حالة المتجر">${[['open', '🟢 مفتوح'], ['busy', '🟠 مزدحم'], ['closed', '🔴 مغلق']].map(([k, t]) => html`<button class="${s.op_status === k ? 'active' : ''}" data-act="opstatus" data-v="${k}">${t}</button>`)}</div>` : approvalBadge(s.approval_status)}
        ${raw(prefButtons())}
        <button class="icon-btn" data-act="sound" title="التنبيه الصوتي" aria-label="التنبيه الصوتي">${st.soundOn ? '🔔' : '🔕'}</button>
      </div>
      <div id="dues-banner"></div>
      <div class="content" id="content">${content}</div>
    </div></div>`);
  renderDuesBanner();
  bindActions(root, {
    logout: () => { api.setSession(null); st.store = null; location.hash = '#/login'; },
    pw: () => changePasswordDialog(api),
    delacct: async () => { if (await deleteAccountDialog(api, { roleWord: 'متجرك' })) { st.store = null; location.hash = '#/login'; } },
    menu: () => $('#shell').classList.toggle('open'),
    sound: () => { st.soundOn = !st.soundOn; localStorage.setItem('tw_m_sound', st.soundOn ? '1' : '0'); if (st.soundOn) beep(1); router.run(); },
    opstatus: async (el) => {
      try { const r = await api.patch('/api/merchant/store', { op_status: el.dataset.v }); st.store = r.store; toast('تم تحديث حالة المتجر', 'success'); router.run(); } catch (e) { errorToast(e); }
    },
  }, { signal: routeCtl.signal });
  $('#shell').addEventListener('click', (e) => { if (e.target.id === 'shell') e.target.classList.remove('open'); });
  if (active !== 'support') api.get('/api/chat/unread').then(({ unread }) => { const b = $('#chat-count'); if (b && unread) { b.textContent = unread; b.classList.remove('hidden'); } }).catch(() => {});
  return $('#content');
}

// ---------------- Support chat with the team ----------------
function pageSupport({ query }) {
  const c = shell('support', '', '💬 تواصل مع الموظفين');
  mount(c, html`<p class="small muted">استفسار عن الطلبات، التسويات والمدفوعات، الإعلانات، المستندات، أو نزاع مع عميل أو مندوب — الموظف المختص يرد عليك فوراً، والحالات الصعبة تُحوَّل للمدير مباشرة.</p><div id="chatbox" style="--chat-offset:200px"></div>`);
  renderChat($('#chatbox', c), { api, orderId: query.order || null });
}

// ---------------- Live orders (kanban) ----------------
function itemsHtml(o) {
  return html`<div class="items">${o.items.map((i) => html`<div><b class="num">${i.qty}×</b> ${i.name}${i.modifiers.length ? html` <span class="muted small">(${i.modifiers.map((m) => m.name).join('، ')})</span>` : ''}
    ${i.exclusions ? html`<div class="small red">🚫 ${i.exclusions}</div>` : ''}${i.note ? html`<div class="small muted">📝 ${i.note}</div>` : ''}</div>`)}</div>`;
}
// Bank transfer check, at the bottom of the order: amount, transfer number, the receipt photo.
function paymentBlock(o) {
  // Paid from the customer's ZOL FOOD wallet: nothing to check; ZOL FOOD pays the store at the daily close.
  if (o.paid_by === 'wallet') return html`<div class="pay-check ok" style="margin-top:.6rem;padding:.6rem;border-radius:12px;border:1.5px dashed var(--green)">
    <div class="row between small"><b>💳 مدفوع من محفظة زول فود</b><span class="badge green">✓ مدفوع</span></div>
    <div class="row between small" style="margin-top:.3rem"><span>المبلغ</span><b>${money(o.total)}</b></div>
    <div class="tiny muted">ما في تحويل تراجعه — زول فود بتحوّل ليك قيمة الطلب في تسوية اليوم بعد التسليم.</div></div>`;
  const ok = o.payment_status === 'confirmed';
  return html`<div class="pay-check ${ok ? 'ok' : ''}" style="margin-top:.6rem;padding:.6rem;border-radius:12px;border:1.5px dashed ${ok ? 'var(--green)' : 'var(--amber)'}">
    <div class="row between small"><b>🏦 الدفع بالتحويل</b>${ok ? html`<span class="badge green">✓ المبلغ وصل</span>` : html`<span class="badge amber">راجع قبل القبول</span>`}</div>
    <div class="row between small" style="margin-top:.3rem"><span>المبلغ المطلوب</span><b>${money(o.total)}</b></div>
    <div class="row between small"><span>رقم العملية</span><b class="num" dir="ltr">${o.payment_ref || '—'}</b></div>
    ${o.pay_account_no ? html`<div class="tiny muted">حُوّل إلى: ${o.pay_bank_name || ''} <span class="num" dir="ltr">${o.pay_account_no}</span></div>` : ''}
    ${o.payment_receipt ? html`<button type="button" class="rcpt-thumb" data-act="rcpt" data-file="${o.payment_receipt}" style="display:block;width:100%;margin-top:.4rem;padding:0;border:0;background:none;cursor:zoom-in">
      ${/\.pdf$/.test(o.payment_receipt) ? html`<span class="btn btn-sm btn-outline btn-block">🧾 فتح الإيصال (PDF)</span>` : html`<img data-rcpt="${o.payment_receipt}" alt="إيصال التحويل" style="width:100%;max-height:220px;object-fit:contain;border-radius:10px;background:var(--gray-50);min-height:60px">`}</button>`
      : html`<div class="small red" style="margin-top:.3rem">لا يوجد إيصال مرفق</div>`}
  </div>`;
}
function orderCard(o) {
  const cls = o.status === 'PLACED' ? 'new' : o.status === 'PREPARING' ? 'prep' : 'ready';
  const prepLeft = o.status === 'PREPARING' && o.accepted_at ? Math.round((new Date(o.accepted_at).getTime() + o.prep_minutes * 60e3 - Date.now()) / 60e3) : null;
  return html`<div class="ocard ${cls}" id="o-${o.id}">
    <div class="row between"><b class="num">#${o.code}</b><span class="tiny muted">${timeAgo(o.created_at)}</span></div>
    <div class="small muted">${o.customer_name}${o.recipient_name ? html` · <b class="orange">🎁 لـ ${o.recipient_name}${o.abroad ? ' (مغترب)' : ''}</b>` : ''} · ${PAYMENT_AR[o.payment_method]}</div>${o.gift_note ? html`<div class="tiny">💌 ${o.gift_note}</div>` : ''}
    ${itemsHtml(o)}
    ${o.notes ? html`<div class="small" style="margin-bottom:.4rem">💬 ${o.notes}</div>` : ''}
    ${o.rx_file ? html`<button class="btn btn-sm btn-outline" data-act="rx" data-file="${o.rx_file}" style="margin-bottom:.4rem">℞ عرض الوصفة الطبية</button>` : ''}
    ${o.pharmacist_note ? html`<div class="small" style="margin-bottom:.4rem">👩‍⚕️ ${o.pharmacist_note}</div>` : ''}
    <div class="row between"><span class="small">قيمة الأصناف</span><b>${money(o.subtotal)}</b></div>
    ${o.payment_method === 'direct_store' ? paymentBlock(o) : ''}
    ${prepLeft !== null ? html`<div class="small ${prepLeft < 0 ? 'red' : 'orange'} bold" style="margin-top:.3rem">⏱️ ${prepLeft >= 0 ? `متبقي ${prepLeft} دقيقة` : `متأخر ${-prepLeft} دقيقة`}</div>` : ''}
    ${o.courier_name ? html`<div class="small" style="margin-top:.3rem">🛵 ${o.courier_name} ${o.courier_status === 'ARRIVED_AT_STORE' ? html`<span class="badge green">وصل المتجر</span>` : html`<span class="badge">في الطريق للمتجر</span>`}</div>`
      : o.status === 'READY_FOR_PICKUP' ? html`<div class="small muted" style="margin-top:.3rem">🔎 ${o.courier_status === 'COURIER_OFFERED' ? 'تم إرسال العرض لمندوب — بانتظار رده' : 'بانتظار مندوب متاح'}</div>`
      : o.status === 'PREPARING' ? html`<div class="small muted" style="margin-top:.3rem">🔎 ${o.courier_status === 'COURIER_OFFERED' ? 'تم إرسال الطلب لأقرب مندوب — بانتظار رده' : 'جاري البحث عن أقرب مندوب'}</div>` : ''}
    <div class="row wrap" style="margin-top:.7rem">
      ${o.status === 'PLACED' ? html`<button class="btn btn-primary grow" data-act="accept" data-id="${o.id}">✓ المبلغ وصل — قبول</button><button class="btn btn-danger" data-act="reject" data-id="${o.id}">رفض</button>` : ''}
      ${o.status === 'PREPARING' ? html`<button class="btn btn-success grow" data-act="ready" data-id="${o.id}">جاهز للاستلام</button>` : ''}
      ${['READY_FOR_PICKUP', 'PICKED_UP', 'ON_THE_WAY'].includes(o.status) ? statusBadge(o.status) : ''}
      <button class="btn btn-sm btn-ghost" data-act="print" data-id="${o.id}">🖨️</button>
      ${o.status !== 'PLACED' ? html`<a class="btn btn-sm btn-ghost" href="#/support?order=${o.id}" title="مشكلة مع العميل أو المندوب">⚖️ مشكلة؟</a>` : ''}
    </div></div>`;
}

async function pageOrders() {
  if (st.store.approval_status !== 'approved') return pageDocuments();
  const c = shell('orders', html`<div class="center"><div class="spinner"></div></div>`, 'الطلبات المباشرة');
  let orders = [];
  const rcptUrls = new Map();
  const render = () => {
    const cols = [['PLACED', '🆕 طلبات جديدة'], ['PREPARING', '👨‍🍳 قيد التحضير'], ['READY', '✅ جاهزة / مع المندوب']];
    const pick = (k) => orders.filter((o) => (k === 'READY' ? ['READY_FOR_PICKUP', 'PICKED_UP', 'ON_THE_WAY'].includes(o.status) : o.status === k));
    const newCount = pick('PLACED').length;
    const nc = $('#new-count'); if (nc) { nc.textContent = newCount; nc.classList.toggle('hidden', !newCount); }
    document.title = newCount ? `(${newCount}) طلب جديد — زول فود` : 'بوابة التجار — زول فود';
    mount(c, html`
      ${st.store.op_status !== 'open' ? html`<div class="alert ${st.store.op_status === 'closed' ? 'danger' : 'warn'}" style="margin-bottom:1rem">${st.store.op_status === 'closed' ? '🔴 متجرك مغلق ولا يظهر للعملاء كمتاح للطلب.' : '🟠 متجرك في وضع الازدحام — يمكن للعملاء الطلب مع تنبيههم بالتأخير.'}</div>` : ''}
      ${st.soundOn && !window.__audioUnlocked ? html`<div class="alert info" style="margin-bottom:1rem">🔔 اضغط في أي مكان على الصفحة لتفعيل التنبيه الصوتي للطلبات الجديدة.</div>` : ''}
      <div class="kanban">${cols.map(([k, t]) => html`<div><div class="colh"><span>${t}</span><span class="badge ${k === 'PLACED' && pick(k).length ? 'solid' : ''} num">${pick(k).length}</span></div>
        ${pick(k).length ? pick(k).map(orderCard) : html`<div class="card flat empty small">لا توجد طلبات</div>`}</div>`)}</div>`);
    // Receipt photos are private files: load them with the merchant's session (cached for this page).
    c.querySelectorAll('img[data-rcpt]').forEach(async (img) => {
      const f = img.dataset.rcpt;
      try { if (!rcptUrls.has(f)) rcptUrls.set(f, await api.fileUrl(f)); img.src = rcptUrls.get(f); } catch { img.alt = 'تعذّر تحميل الإيصال'; }
    });
  };
  const load = async () => { orders = (await api.get('/api/merchant/orders?scope=active')).orders; render(); };
  await load();
  // A customer who already transferred is waiting: ring every 30 s until the store checks its account.
  const waitingPay = () => orders.filter((o) => o.status === 'PLACED' && o.payment_method === 'direct_store' && o.payment_receipt && o.payment_status !== 'confirmed');
  const timer = setInterval(() => { render(); if (st.soundOn && waitingPay().length) beep(2); }, 30000);
  routeCtl.signal.addEventListener('abort', () => clearInterval(timer));
  bind(c, {
    accept: async (el) => {
      const o = orders.find((x) => x.id === Number(el.dataset.id));
      const m = modal({
        title: `قبول الطلب #${o.code}`,
        body: html`${o.payment_status !== 'confirmed' ? html`<label class="check" style="align-items:flex-start;margin-bottom:.8rem"><input type="checkbox" id="paidok"><span class="small"><b>راجعت حسابي:</b> المبلغ <b>${money(o.total)}</b> وصل برقم العملية <b class="num" dir="ltr">${o.payment_ref || '—'}</b></span></label>` : ''}
          <p class="muted small" style="margin-bottom:.6rem">كم دقيقة يحتاج الطلب للتحضير؟</p><div class="chips" style="flex-wrap:wrap">${[5, 10, 15, 20, 30, 45, 60].map((n) => html`<button class="chip orange ${n === st.store.prep_minutes ? 'active' : ''}" data-min="${n}"><span class="num">${n}</span> دقيقة</button>`)}</div>`,
        foot: html`<button class="btn btn-primary" id="ok">قبول وبدء التحضير</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      });
      let mins = [5, 10, 15, 20, 30, 45, 60].includes(st.store.prep_minutes) ? st.store.prep_minutes : 15;
      m.el.querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => { mins = Number(b.dataset.min); m.el.querySelectorAll('[data-min]').forEach((x) => x.classList.toggle('active', x === b)); }));
      m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
        const box = m.el.querySelector('#paidok');
        if (box && !box.checked) throw new Error('راجع الإيصال وتأكد إن المبلغ وصل حسابكم، وبعدها علّم المربع');
        await api.post(`/api/merchant/orders/${o.id}/accept`, { prepMinutes: mins, paymentConfirmed: !!box?.checked });
        m.close(); toast('تم قبول الطلب — جاري إرسال الطلب لأقرب مندوب', 'success'); load();
      }));
    },
    reject: async (el) => {
      const reason = await confirmDialog({ title: 'رفض الطلب', message: 'سيتم إبلاغ العميل بالسبب وإلغاء الطلب. لو المبلغ وصلكم فعلاً، أرجعوه للعميل.', confirmText: 'رفض الطلب', danger: true, choices: REJECT_REASONS, input: { label: 'سبب الرفض (يظهر للعميل)', required: true } });
      if (!reason) return;
      const o = orders.find((x) => x.id === Number(el.dataset.id));
      const fakeReceipt = o?.payment_status !== 'confirmed' && await confirmDialog({ title: 'هل التحويل ما وصل حسابكم أو الإيصال مزيف؟', message: 'لو راجعتم حسابكم والمبلغ ما وصل أو الإيصال مزوّر اضغط «نعم»: يُسجَّل ⛔ تحذير على العميل وتراجعه الإدارة. لا تستخدمه لأي سبب تاني.', confirmText: 'نعم، ما وصل / مزيف', cancelText: 'لا', danger: true }) === true;
      try { await api.post(`/api/merchant/orders/${el.dataset.id}/reject`, { reason, fakeReceipt }); toast(fakeReceipt ? '⛔ رُفض الطلب وبُلّغت الإدارة' : 'تم رفض الطلب'); load(); } catch (e) { errorToast(e); }
    },
    ready: (el) => busy(el, async () => { await api.post(`/api/merchant/orders/${el.dataset.id}/ready`); toast('الطلب جاهز — جارٍ إرسال العرض لأقرب مندوب', 'success'); await load(); }),
    paid: (el) => busy(el, async () => { await api.post(`/api/merchant/orders/${el.dataset.id}/payment-received`); toast('تم تأكيد استلام الدفع', 'success'); await load(); }),
    rcpt: async (el) => { try { const url = await api.fileUrl(el.dataset.file); modal({ title: 'إيصال التحويل من العميل', body: /\.pdf$/.test(el.dataset.file) ? html`<iframe class="viewer" src="${url}" title="الإيصال"></iframe>` : html`<img src="${url}" alt="الإيصال" style="width:100%;border-radius:12px">`, foot: html`<p class="tiny muted">تحقق من وصول المبلغ لحسابك فعلياً قبل تأكيد الاستلام.</p>`, wide: true }); } catch (e) { errorToast(e); } },
    rx: async (el) => { try { const url = await api.fileUrl(el.dataset.file); modal({ title: 'الوصفة الطبية', body: html`<img src="${url}" alt="الوصفة" style="width:100%;border-radius:12px">`, wide: true }); } catch (e) { errorToast(e); } },
    print: (el) => printTicket(orders.find((x) => x.id === Number(el.dataset.id))),
  });
  const off = api.on((ev, d) => {
    if (ev === 'order' && d.store_id === st.store.id) {
      if (d.status === 'PLACED' && !orders.some((o) => o.id === d.id)) { if (st.soundOn) beep(4); toast(`🆕 طلب جديد #${d.code}`, 'orange'); }
      if (d.remind === 'payment') { if (st.soundOn) beep(4); toast('⏰ عميل حوّل وينتظر تأكيدك — راجع حسابك وأكّد', 'orange'); }
      load();
    }
  });
  routeCtl.signal.addEventListener('abort', off);
}

function printTicket(o) {
  modal({
    title: `تذكرة المطبخ #${o.code}`,
    body: html`<div class="print-area" style="font-size:1rem"><h2 class="num">#${o.code}</h2><p class="small">${fmtDateTime(o.created_at)} · ${o.customer_name}</p>${itemsHtml(o)}${o.notes ? html`<p>💬 ${o.notes}</p>` : ''}<p class="bold">${PAYMENT_AR[o.payment_method]} — ${money(o.subtotal)}</p></div>`,
    foot: html`<button class="btn btn-primary" data-print>🖨️ طباعة</button><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
}

async function pageHistory() {
  const c = shell('history', html`<div class="center"><div class="spinner"></div></div>`, 'سجل الطلبات');
  const { orders } = await api.get('/api/merchant/orders?scope=history');
  mount(c, html`<div class="table-wrap"><table class="table"><thead><tr><th>رقم الطلب</th><th>التاريخ</th><th>العميل</th><th>الأصناف</th><th>المبلغ</th><th>العمولة</th><th>الحالة</th></tr></thead><tbody>
    ${orders.length ? orders.map((o) => html`<tr><td class="num bold">${o.code}</td><td class="small">${fmtDateTime(o.created_at)}</td><td>${o.customer_name}</td><td class="small">${o.items.map((i) => `${i.qty}× ${i.name}`).join('، ')}</td>
      <td>${money(o.subtotal)}</td><td class="small muted">${money(o.commission_amount)}</td><td>${statusBadge(o.status)}${o.reject_reason || o.cancel_reason ? html`<div class="tiny muted">${o.reject_reason || o.cancel_reason}</div>` : ''}<div><a class="tiny" href="#/support?order=${o.id}">⚖️ مشكلة؟</a></div></td></tr>`) : html`<tr><td colspan="7" class="empty">لا توجد طلبات سابقة</td></tr>`}
  </tbody></table></div>`);
}

// ---------------- Catalog ----------------
async function pageCatalog({ query }) {
  const c = shell('catalog', html`<div class="center"><div class="spinner"></div></div>`, 'القائمة والمنتجات');
  const d = await api.get('/api/merchant/catalog');
  const cat = query.cat ? Number(query.cat) : null;
  const list = d.products.filter((p) => (cat ? p.category_id === cat : true) && p.active);
  const archived = d.products.filter((p) => !p.active);
  mount(c, html`
    <div class="page-head"><div><h2>القائمة</h2><p><span class="num">${d.products.filter((p) => p.active).length}</span> منتج · <span class="num">${d.products.filter((p) => p.active && !p.in_stock).length}</span> غير متوفر</p></div>
      <div class="row"><button class="btn btn-outline" data-act="addcat">+ تصنيف</button><button class="btn btn-primary" data-act="addprod">+ منتج جديد</button></div></div>
    <div class="tabs"><a href="#/catalog" class="${!cat ? 'active' : ''}">الكل <span class="n">${d.products.filter((p) => p.active).length}</span></a>
      ${d.categories.map((k) => html`<a href="#/catalog?cat=${k.id}" class="${cat === k.id ? 'active' : ''}">${k.name} <span class="n">${d.products.filter((p) => p.category_id === k.id && p.active).length}</span></a>`)}</div>
    ${cat ? html`<div class="row" style="margin-bottom:.8rem"><button class="btn btn-sm btn-outline" data-act="editcat" data-id="${cat}">✏️ تعديل التصنيف</button><button class="btn btn-sm btn-danger" data-act="delcat" data-id="${cat}">حذف التصنيف</button></div>` : ''}
    <div class="table-wrap"><table class="table"><thead><tr><th></th><th>المنتج</th><th>التصنيف</th><th>السعر</th><th>المخزون</th><th>متوفر</th><th></th></tr></thead><tbody>
      ${list.length ? list.map((p) => html`<tr>
        <td style="width:56px">${media(p.image, { emoji: '🍽️' })}<style>td .media{width:48px;height:48px;border-radius:10px}td .media .emoji{font-size:1.4rem}</style></td>
        <td><b>${p.name}</b><div class="row wrap">${p.modifierGroups.length ? html`<span class="badge">${p.modifierGroups.length} مجموعة إضافات</span>` : ''}${p.featured ? html`<span class="badge orange">مميز</span>` : ''}${p.requires_rx ? html`<span class="badge red">℞ وصفة</span>` : ''}</div></td>
        <td class="small">${d.categories.find((k) => k.id === p.category_id)?.name || '—'}</td><td>${money(p.price)}${p.unit_label ? html`<div class="tiny muted">/ ${p.unit_label}</div>` : ''}</td>
        <td class="num">${p.stock_qty ?? '∞'}</td>
        <td><label class="switch"><input type="checkbox" ${p.in_stock ? 'checked' : ''} data-stock="${p.id}"><span></span></label></td>
        <td><div class="row"><button class="btn btn-sm btn-outline" data-act="editprod" data-id="${p.id}">تعديل</button><button class="btn btn-sm btn-ghost" data-act="delprod" data-id="${p.id}" aria-label="حذف">🗑</button></div></td></tr>`)
        : html`<tr><td colspan="7"><div class="empty"><div class="big">📋</div>لا توجد منتجات بعد — أضف أول منتج</div></td></tr>`}
    </tbody></table></div>
    ${archived.length ? html`<p class="small muted" style="margin-top:.8rem">📦 ${archived.length} منتج مؤرشف (محذوف مع الاحتفاظ به في الفواتير السابقة)</p>` : ''}`);
  c.querySelectorAll('[data-stock]').forEach((sw) => sw.addEventListener('change', async () => {
    try { await api.post(`/api/merchant/products/${sw.dataset.stock}/stock`, { in_stock: sw.checked }); toast(sw.checked ? 'المنتج متوفر الآن' : 'تم إيقاف المنتج مؤقتاً', 'success'); } catch (e) { sw.checked = !sw.checked; errorToast(e); }
  }));
  bind(c, {
    addcat: () => categoryForm(),
    editcat: (el) => categoryForm(d.categories.find((k) => k.id === Number(el.dataset.id))),
    delcat: async (el) => { if (await confirmDialog({ title: 'حذف التصنيف', message: 'ستبقى المنتجات بدون تصنيف.', danger: true, confirmText: 'حذف' })) { await api.del(`/api/merchant/categories/${el.dataset.id}`).catch(errorToast); location.hash = '#/catalog'; } },
    addprod: () => productForm(null, d.categories, cat),
    editprod: (el) => productForm(d.products.find((p) => p.id === Number(el.dataset.id)), d.categories),
    delprod: async (el) => { if (await confirmDialog({ title: 'حذف المنتج', message: 'سيتم حذف المنتج من القائمة.', danger: true, confirmText: 'حذف' })) { try { await api.del(`/api/merchant/products/${el.dataset.id}`); toast('تم الحذف'); router.run(); } catch (e) { errorToast(e); } } },
  });
}

function categoryForm(cat = null) {
  const m = modal({ title: cat ? 'تعديل التصنيف' : 'تصنيف جديد', body: html`<form id="cf"><div class="field"><label>اسم التصنيف</label><input class="input" name="name" required maxlength="60" value="${cat?.name || ''}"></div><div class="field"><label>الترتيب</label><input class="input" name="sort" type="number" min="0" data-type="number" value="${cat?.sort ?? 0}"></div></form>`,
    foot: html`<button class="btn btn-primary" id="ok">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
  m.el.querySelector('#ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#cf'); if (!f.reportValidity()) return;
    if (cat) await api.put(`/api/merchant/categories/${cat.id}`, formData(f)); else await api.post('/api/merchant/categories', formData(f));
    m.close(); toast('تم الحفظ', 'success'); router.run();
  }));
}

/** Product editor shared by merchant (own store). Includes the modifier-group builder. */
function productEditor({ product, categories, defaultCat, vertical, onSave, uploader }) {
  const p = product || { name: '', description: '', price: '', image: '', unit_label: '', stock_qty: null, in_stock: 1, featured: 0, requires_rx: 0, category_id: defaultCat, modifierGroups: [] };
  let image = p.image;
  let groups = (p.modifierGroups || []).map((g) => ({ name: g.name, min_select: g.min_select, max_select: g.max_select, options: g.options.map((o) => ({ name: o.name, price_delta: o.price_delta })) }));
  const m = modal({
    title: product ? `تعديل: ${p.name}` : 'منتج جديد', wide: true,
    body: html`<form id="pf"><div class="grid grid-2 stack-sm">
      <div><div class="field"><label>اسم المنتج</label><input class="input" name="name" required minlength="2" maxlength="100" value="${p.name}"></div>
        <div class="field"><label>الوصف</label><textarea class="input" name="description" maxlength="400">${p.description}</textarea></div>
        <div class="grid grid-2"><div class="field"><label>السعر (ج.س)</label><input class="input" name="price" type="number" min="0" required data-type="number" value="${p.price}"></div>
          <div class="field"><label>التصنيف</label><select class="input" name="category_id" data-type="number"><option value="">بدون</option>${categories.map((k) => html`<option value="${k.id}" ${k.id === p.category_id ? 'selected' : ''}>${k.name}</option>`)}</select></div></div>
        <div class="grid grid-2"><div class="field"><label>الوحدة</label><input class="input" name="unit_label" maxlength="40" placeholder="كيلو، علبة، لتر..." value="${p.unit_label}"></div>
          <div class="field"><label>كمية المخزون</label><input class="input" name="stock_qty" type="number" min="0" data-type="number" placeholder="غير محدود" value="${p.stock_qty ?? ''}"></div></div>
        <label class="check"><input type="checkbox" name="in_stock" ${p.in_stock ? 'checked' : ''}> متوفر للطلب</label>
        <label class="check"><input type="checkbox" name="featured" ${p.featured ? 'checked' : ''}> منتج مميز (يظهر في الواجهة)</label>
        ${vertical === 'pharmacy' ? html`<label class="check"><input type="checkbox" name="requires_rx" ${p.requires_rx ? 'checked' : ''}> يتطلب وصفة طبية</label>` : ''}
      </div>
      <div><div class="field"><label>صورة المنتج</label><div id="imgprev" style="height:150px;border-radius:14px;overflow:hidden"></div>
        <div class="row" style="margin-top:.5rem"><label class="btn btn-outline btn-sm grow"><input type="file" accept="image/*" class="sr-only" id="imgfile">📷 رفع صورة</label><button type="button" class="btn btn-sm btn-ghost" id="imgclear">إزالة</button></div>
        <input class="input" id="imgemoji" placeholder="أو إيموجي مثل 🍔" maxlength="8" style="margin-top:.4rem" value="${String(image).startsWith('emoji:') ? image.slice(6) : ''}"></div></div>
    </div></form>
    <hr><div class="row between"><h4>مجموعات الإضافات والخيارات</h4><button type="button" class="btn btn-sm btn-outline" id="addgrp">+ مجموعة</button></div>
    <p class="hint">مثال: "الحجم" (إلزامي، اختيار واحد) أو "إضافات" (اختياري، حتى 4)</p><div id="groups"></div>`,
    foot: html`<button class="btn btn-primary" id="save">حفظ المنتج</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const prev = () => mount(m.el.querySelector('#imgprev'), media(image, { emoji: '🍽️' }));
  prev();
  m.el.querySelector('#imgfile').addEventListener('change', async (e) => {
    try { const dataUrl = await fileToDataUrl(e.target.files[0], { maxDim: 1000 }); image = (await uploader(dataUrl)).url; prev(); } catch (err) { errorToast(err); }
  });
  m.el.querySelector('#imgclear').addEventListener('click', () => { image = ''; prev(); });
  m.el.querySelector('#imgemoji').addEventListener('input', (e) => { const v = e.target.value.trim(); image = v ? `emoji:${v}` : image.startsWith('emoji:') ? '' : image; prev(); });
  const gbox = m.el.querySelector('#groups');
  const renderGroups = () => mount(gbox, html`${groups.map((g, gi) => html`<div class="card flat" style="margin-top:.6rem"><div class="grid grid-4" style="align-items:end">
      <div class="field" style="grid-column:span 2"><label>اسم المجموعة</label><input class="input" data-g="${gi}" data-k="name" value="${g.name}"></div>
      <div class="field"><label>الحد الأدنى</label><input class="input" type="number" min="0" data-g="${gi}" data-k="min_select" value="${g.min_select}"></div>
      <div class="field"><label>الحد الأقصى</label><input class="input" type="number" min="1" data-g="${gi}" data-k="max_select" value="${g.max_select}"></div></div>
      ${g.options.map((o, oi) => html`<div class="row" style="margin-bottom:.4rem"><input class="input grow" placeholder="اسم الخيار" data-g="${gi}" data-o="${oi}" data-k="name" value="${o.name}"><input class="input" style="width:130px" type="number" min="0" placeholder="+ السعر" data-g="${gi}" data-o="${oi}" data-k="price_delta" value="${o.price_delta}"><button type="button" class="icon-btn" data-delopt="${gi}:${oi}" aria-label="حذف">✕</button></div>`)}
      <div class="row"><button type="button" class="btn btn-sm btn-ghost" data-addopt="${gi}">+ خيار</button><button type="button" class="btn btn-sm btn-danger" data-delgrp="${gi}">حذف المجموعة</button></div></div>`)}`);
  renderGroups();
  gbox.addEventListener('input', (e) => {
    const t = e.target; if (t.dataset.g === undefined) return;
    const g = groups[t.dataset.g];
    const val = ['min_select', 'max_select', 'price_delta'].includes(t.dataset.k) ? Number(t.value) : t.value;
    if (t.dataset.o !== undefined) g.options[t.dataset.o][t.dataset.k] = val; else g[t.dataset.k] = val;
  });
  gbox.addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.addopt) { groups[t.dataset.addopt].options.push({ name: '', price_delta: 0 }); renderGroups(); }
    if (t.dataset.delgrp) { groups.splice(Number(t.dataset.delgrp), 1); renderGroups(); }
    if (t.dataset.delopt) { const [gi, oi] = t.dataset.delopt.split(':').map(Number); groups[gi].options.splice(oi, 1); renderGroups(); }
  });
  m.el.querySelector('#addgrp').addEventListener('click', () => { groups.push({ name: '', min_select: 0, max_select: 1, options: [{ name: '', price_delta: 0 }] }); renderGroups(); });
  m.el.querySelector('#save').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = m.el.querySelector('#pf'); if (!f.reportValidity()) return;
    for (const g of groups) { if (!g.name.trim() || g.options.some((o) => !o.name.trim())) throw new Error('يرجى تعبئة أسماء المجموعات والخيارات'); }
    const b = formData(f);
    await onSave({ ...b, image, requires_rx: !!b.requires_rx, modifierGroups: groups });
    m.close(); toast('تم حفظ المنتج', 'success');
  }));
}

function productForm(product, categories, defaultCat) {
  productEditor({
    product, categories, defaultCat, vertical: st.store.vertical,
    uploader: (dataUrl) => api.post('/api/uploads', { dataUrl }),
    onSave: async (b) => { if (product) await api.put(`/api/merchant/products/${product.id}`, b); else await api.post('/api/merchant/products', b); router.run(); },
  });
}

// ---------------- Store settings ----------------
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
async function pageStore() {
  const s = st.store;
  let week = {}; try { week = s.week_hours ? JSON.parse(s.week_hours) : {}; } catch { week = {}; }
  const c = shell('store', '', 'إعدادات المتجر');
  let coords = { lat: s.lat, lng: s.lng };
  let logoVal = s.logo, cover = s.cover;
  mount(c, html`<form id="sf" class="grid grid-2 stack-sm">
    <div class="card"><h3 style="margin-bottom:.8rem">معلومات المتجر</h3>
      <div class="field"><label>اسم المتجر</label><input class="input" name="name" required minlength="2" maxlength="80" value="${s.name}"></div>
      <div class="field"><label>الوصف</label><textarea class="input" name="description" maxlength="300">${s.description}</textarea></div>
      <div class="field"><label>الوسوم (مفصولة بفاصلة)</label><input class="input" name="tags" maxlength="200" value="${s.tags}" placeholder="سوداني,فطور"></div>
      ${s.vertical === 'fashion' ? html`<div class="field"><label>نوع متجر الأزياء</label><select class="input" name="audience">${AUDIENCES.map(([k, t]) => html`<option value="${k}" ${s.audience === k ? 'selected' : ''}>${t}</option>`)}</select></div>` : ''}
      <div class="field"><label>العنوان</label><input class="input" name="address" required minlength="3" maxlength="200" value="${s.address}"></div>
      <div class="field"><label>رقم التواصل</label><input class="input" name="owner_contact" dir="ltr" maxlength="60" value="${s.owner_contact}"></div>
      <div class="field"><label>الموقع على الخريطة</label><button type="button" class="btn btn-outline" id="pick">📍 تحديد الموقع</button><span class="hint" id="coords"></span></div>
    </div>
    <div class="col gap-lg">
      <div class="card"><h3 style="margin-bottom:.8rem">التشغيل</h3>
        <div class="field"><label>حالة المتجر</label><select class="input" name="op_status"><option value="open" ${s.op_status === 'open' ? 'selected' : ''}>مفتوح</option><option value="busy" ${s.op_status === 'busy' ? 'selected' : ''}>مزدحم</option><option value="closed" ${s.op_status === 'closed' ? 'selected' : ''}>مغلق</option></select></div>
        <div class="grid grid-2"><div class="field"><label>يفتح</label><input class="input" type="time" name="open_time" value="${s.open_time}" required></div><div class="field"><label>يغلق</label><input class="input" type="time" name="close_time" value="${s.close_time}" required></div></div>
        <p class="hint" style="margin-top:-.5rem;margin-bottom:.6rem">اجعل وقت الفتح = وقت الإغلاق للعمل 24 ساعة</p>
        <details ${s.week_hours ? 'open' : ''} style="margin-bottom:.8rem"><summary class="small bold orange" style="cursor:pointer">📅 ساعات مختلفة لكل يوم / يوم إجازة أسبوعي</summary>
          <p class="hint" style="margin:.4rem 0">الأيام اللي ما تغيّرها بتاخد الساعات العادية فوق.</p>
          <div id="weekh">${DAYS.map((d, i) => { const w = week[i]; return html`<div class="row" style="gap:.4rem;margin-bottom:.35rem;align-items:center">
            <b class="small" style="width:4.5rem">${d}</b>
            <select class="input" data-wd="${i}" style="width:7.5rem;padding-inline:.4rem"><option value="same" ${!w ? 'selected' : ''}>عادي</option><option value="custom" ${w && !w.closed ? 'selected' : ''}>ساعات خاصة</option><option value="closed" ${w?.closed ? 'selected' : ''}>مغلق</option></select>
            <input class="input num" type="time" data-wf="${i}" value="${w?.from || s.open_time}" style="width:6.6rem;${w && !w.closed ? '' : 'display:none'}"><input class="input num" type="time" data-wt="${i}" value="${w?.to || s.close_time}" style="width:6.6rem;${w && !w.closed ? '' : 'display:none'}"></div>`; })}</div>
        </details>
        <div class="card flat" style="margin-bottom:.8rem"><b class="small">🏖️ إجازة / إغلاق مؤقت</b>
          <div class="grid grid-2" style="margin-top:.4rem"><div class="field"><label>مغلق لحدي تاريخ</label><input class="input num" type="date" name="closed_until" value="${s.closed_until || ''}"></div>
          <div class="field"><label>السبب (يظهر للعميل)</label><input class="input" name="closed_note" maxlength="60" value="${s.closed_note || ''}" placeholder="مثلاً: إجازة العيد"></div></div>
          ${s.closed_until ? html`<button type="button" class="btn btn-sm btn-ghost" id="endhol">إلغاء الإجازة</button>` : ''}</div>
        <div class="grid grid-2"><div class="field"><label>وقت التحضير الافتراضي (دقيقة)</label><input class="input" type="number" min="5" max="120" name="prep_minutes" data-type="number" value="${s.prep_minutes}"></div>
          <div class="field"><label>الحد الأدنى للطلب (ج.س)</label><input class="input" type="number" min="0" name="min_order" data-type="number" value="${s.min_order}"></div></div>
        <div class="field"><label>ملاحظة للعميل عند التحويل (اختياري)</label><textarea class="input" name="payment_info" maxlength="300" placeholder="مثال: اكتب رقم الطلب في ملاحظة التحويل">${s.payment_info}</textarea></div>
        <div class="field"><label>نص العرض الترويجي</label><input class="input" name="promo_text" maxlength="60" value="${s.promo_text}" placeholder="مثال: خصم 15%"></div>
        <label class="check"><input type="checkbox" name="free_delivery" ${s.free_delivery ? 'checked' : ''}> توصيل مجاني للعملاء (يتحمل المتجر رسوم المندوب)</label>
      </div>
      <div class="card" id="bankcard"><h3 style="margin-bottom:.4rem">🏦 حساب استلام الدفع</h3>
        <p class="hint" style="margin-bottom:.7rem">العميل يشوف الحساب ده عند الدفع ويحوّل ليكم المبلغ كاملاً (شامل التوصيل)، ويرفق صورة الإيصال ورقم العملية. زول فود والمندوب ما بيستلموا أي مبلغ.</p>
        ${s.bank_account_no ? html`<div class="card flat" style="margin-bottom:.7rem"><dl class="kv"><dt>البنك</dt><dd>${s.bank_name}</dd><dt>رقم الحساب</dt><dd class="num" dir="ltr">${s.bank_account_no}</dd><dt>اسم صاحب الحساب</dt><dd>${s.bank_account_name}</dd></dl></div>`
          : html`<div class="alert warn small" style="margin-bottom:.7rem">⚠️ ما أضفتو حساب لسه — العملاء ما بيقدروا يطلبوا منكم لحدي ما تضيفوه.</div>`}
        <button type="button" class="btn btn-outline btn-sm" id="editbank">${s.bank_account_no ? 'تغيير الحساب' : '+ إضافة الحساب'}</button></div>
      <div class="card"><h3 style="margin-bottom:.8rem">الهوية البصرية</h3>
        <div class="row"><div id="logoprev" style="width:64px;height:64px"></div><div class="grow"><label class="btn btn-sm btn-outline"><input type="file" accept="image/*" class="sr-only" id="logofile">رفع شعار</label> <input class="input" id="logoemoji" style="width:90px;display:inline-block" maxlength="8" placeholder="🍔" value="${isEmoji(s.logo) ? s.logo : ''}"></div></div>
        <div id="coverprev" style="height:120px;border-radius:14px;overflow:hidden;margin-top:.8rem"></div>
        <label class="btn btn-sm btn-outline" style="margin-top:.5rem"><input type="file" accept="image/*" class="sr-only" id="coverfile">رفع صورة الغلاف</label> <button type="button" class="btn btn-sm btn-ghost" style="margin-top:.5rem" id="coverrm">🗑️ إزالة الغلاف</button>
      </div>
      <div class="card">${pushRow()}<p class="hint" style="margin-top:.4rem">تصلك الطلبات الجديدة كإشعار على الجوال حتى لو كانت البوابة مغلقة.</p></div>
      <div class="card flat"><dl class="kv"><dt>المدينة</dt><dd>${st.city?.name_ar}</dd><dt>النوع</dt><dd>${VERTICAL_AR[s.vertical]}</dd><dt>العمولة</dt><dd><span class="num">${s.commission_pct ?? st.city?.commission_pct}</span>%</dd><dt>الحالة</dt><dd>${approvalBadge(s.approval_status)}</dd></dl></div>
    </div>
    <div style="grid-column:1/-1"><button class="btn btn-primary btn-lg" id="save">حفظ التغييرات</button></div>
  </form>`);
  const showC = () => { $('#coords').textContent = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`; };
  const prevs = () => { mount($('#logoprev'), logo(logoVal)); $('#logoprev .logo') && ($('#logoprev .logo').style.cssText = 'width:64px;height:64px;border-radius:16px'); mount($('#coverprev'), media(cover, { emoji: logoVal && isEmoji(logoVal) ? logoVal : '🏪' })); $('#coverprev .media').style.height = '100%'; };
  showC(); prevs();
  wirePushToggle(c, api, 'merchant');
  $('#pick').addEventListener('click', async () => { const r = await pickLocation(coords); if (r) { coords = { lat: r.lat, lng: r.lng }; showC(); } });
  $('#editbank').addEventListener('click', () => {
    const m = modal({ title: 'حساب استلام الدفع', body: html`<form id="bkf">
      <div class="field"><label>البنك / التطبيق</label><select class="input" name="bankName">${['بنكك (بنك الخرطوم)', 'فوري (بنك فيصل الإسلامي)', 'أوكاش (بنك أم درمان الوطني)', 'ماي كاشي (البنك الزراعي)', 'بنك آخر'].map((n) => html`<option ${s.bank_name === n ? 'selected' : ''}>${n}</option>`)}</select></div>
      <div class="field"><label>رقم الحساب</label><input class="input num" name="accountNo" dir="ltr" inputmode="numeric" required minlength="4" maxlength="30" pattern="[0-9 -]+" value="${s.bank_account_no}"></div>
      <div class="field"><label>اسم صاحب الحساب كاملاً (كما يظهر في البنك)</label><input class="input" name="accountName" required minlength="5" maxlength="80" value="${s.bank_account_name}"><span class="hint">العميل بيقارن الاسم ده بالاسم اللي بيظهر ليه وقت التحويل.</span></div>
      <div class="field"><label>كلمة مرور حسابك (للتأكيد)</label><input class="input" type="password" name="password" required autocomplete="current-password"></div>
      <div class="alert info small">لحمايتكم، أي تغيير في الحساب بيوصل تنبيه لإدارة زول فود.</div></form>`,
      foot: html`<button class="btn btn-primary" id="bkok">حفظ الحساب</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    m.el.querySelector('#bkok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = m.el.querySelector('#bkf'); if (!f.reportValidity()) return;
      const r = await api.post('/api/merchant/store/bank', formData(f));
      st.store = r.store; m.close(); toast('تم حفظ حساب استلام الدفع', 'success'); router.run();
    }));
  });
  const up = async (file) => (await api.post('/api/uploads', { dataUrl: await fileToDataUrl(file, { maxDim: 1200 }) })).url;
  $('#logofile').addEventListener('change', async (e) => { try { logoVal = await up(e.target.files[0]); prevs(); } catch (err) { errorToast(err); } });
  $('#coverfile').addEventListener('change', async (e) => { try { cover = await up(e.target.files[0]); prevs(); } catch (err) { errorToast(err); } });
  $('#coverrm').addEventListener('click', () => { cover = ''; prevs(); toast('اتشالت صورة الغلاف — اضغط حفظ عشان تتطبّق'); });
  $('#logoemoji').addEventListener('input', (e) => { if (e.target.value.trim()) { logoVal = e.target.value.trim(); prevs(); } });
  $$('[data-wd]').forEach((sel) => sel.addEventListener('change', () => { const i = sel.dataset.wd, show = sel.value === 'custom'; $(`[data-wf="${i}"]`).style.display = show ? '' : 'none'; $(`[data-wt="${i}"]`).style.display = show ? '' : 'none'; }));
  $('#endhol')?.addEventListener('click', () => { $('[name=closed_until]').value = ''; $('[name=closed_note]').value = ''; toast('اضغط «حفظ» عشان تلغي الإجازة', 'info'); });
  $('#sf').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#save'), async () => {
      const b = formData($('#sf'));
      const wh = {};
      for (let i = 0; i < 7; i++) { const mode = $(`[data-wd="${i}"]`).value; if (mode === 'closed') wh[i] = { closed: true }; else if (mode === 'custom') wh[i] = { from: $(`[data-wf="${i}"]`).value, to: $(`[data-wt="${i}"]`).value }; }
      if (Object.keys(wh).length === 7 && Object.values(wh).every((d) => d.closed)) throw new Error('ما ينفع كل الأيام تكون مغلقة — استخدم «حالة المتجر: مغلق» بدل كدا');
      b.week_hours = Object.keys(wh).length ? wh : null; b.closed_until = b.closed_until || null; b.closed_note = b.closed_note || '';
      const r = await api.patch('/api/merchant/store', { ...b, free_delivery: !!b.free_delivery, description: b.description || '', tags: b.tags || '', promo_text: b.promo_text || '', owner_contact: b.owner_contact || '', payment_info: b.payment_info || '', logo: logoVal, cover: cover || '', lat: coords.lat, lng: coords.lng });
      st.store = r.store; toast('تم حفظ إعدادات المتجر', 'success'); router.run();
    });
  });
}

// ---------------- Reports ----------------
async function pageReports() {
  const c = shell('reports', html`<div class="center"><div class="spinner"></div></div>`, 'التقارير والمبيعات');
  const [a, s] = await Promise.all([api.get('/api/merchant/analytics'), api.get('/api/merchant/store')]);
  const max = Math.max(1, ...a.week.map((d) => d.revenue));
  mount(c, html`
    <div class="grid grid-4">
      <div class="stat accent"><span class="ico">💰</span><span class="k">مبيعات اليوم</span><span class="v">${money(a.today.revenue)}</span></div>
      <div class="stat"><span class="ico">🧾</span><span class="k">طلبات اليوم</span><span class="v num">${a.today.orders}</span></div>
      <div class="stat"><span class="ico">⭐</span><span class="k">التقييم</span><span class="v">${a.rating ?? '—'} <span class="small muted">(${a.ratingCount})</span></span></div>
      <a class="stat dark" href="#/statements"><span class="ico">📒</span><span class="k">${s.balance > 0 ? 'رصيد مستحق لزول فود' : s.balance < 0 ? 'رصيد مستحق لكم من زول فود' : 'رصيد الحساب'}</span><span class="v">${money(Math.abs(s.balance))}</span></a>
    </div>
    <div class="grid grid-2 stack-sm" style="margin-top:1rem">
      <div class="card"><h3>المبيعات — آخر 7 أيام</h3><div class="bars">${a.week.map((d) => html`<div class="bar"><span class="num tiny">${d.revenue ? (d.revenue / 1000).toFixed(1) + 'k' : ''}</span><i style="height:${(d.revenue / max) * 100}%"></i><span>${d.date.slice(5)}</span></div>`)}</div>
        <p class="small muted" style="margin-top:.6rem">صافي الأسبوع بعد العمولة: <b>${money(a.week.reduce((x, d) => x + d.net, 0))}</b></p></div>
      <div class="card"><h3 style="margin-bottom:.6rem">ملخص 7 أيام</h3><dl class="kv"><dt>إجمالي الطلبات</dt><dd class="num">${a.totals.total || 0}</dd><dt>تم توصيلها</dt><dd class="num green">${a.totals.delivered || 0}</dd><dt>مرفوضة</dt><dd class="num red">${a.totals.rejected || 0}</dd><dt>ملغاة</dt><dd class="num">${a.totals.cancelled || 0}</dd></dl>
        <h4 style="margin:1rem 0 .5rem">الأكثر مبيعاً (30 يوم)</h4>${a.top.length ? a.top.map((t, i) => html`<div class="sum-row small"><span>${i + 1}. ${t.name}</span><span><span class="num">${t.qty}</span> قطعة · ${money(t.revenue)}</span></div>`) : html`<p class="muted small">لا توجد بيانات بعد</p>`}</div>
    </div>`);
}

// ---------------- Settlement statements (daily close) ----------------
const hh = (h) => `${String(h).padStart(2, '0')}:00`;
const owedNow = (x) => (x.closing_balance > 0 ? Math.max(0, x.remaining - x.pending_payments) : 0);
const canPay = (x) => x.closing_balance > 0 && ['awaiting_confirmation', 'approved', 'partially_settled'].includes(x.status) && owedNow(x) > 0;
// ---- Payment discipline: red points, fine, removal (owner's policy) ----
const rdots = (n, max) => html`<span class="rdots" role="img" aria-label="${n} من ${max} نقاط حمراء">${Array.from({ length: max }, (_, i) => html`<i class="${i < n ? 'on' : ''}"></i>`)}</span>`;
function disciplineCard(x) {
  if (!x) return '';
  const f = x.fine?.open ? x.fine : null;
  return html`<div class="card disc-card" style="margin-bottom:1rem">
    <div class="row between wrap"><h3>🔴 سجل الالتزام بالسداد</h3>${rdots(Math.min(x.points, x.fineAt), x.fineAt)}</div>
    <div class="row wrap small" style="gap:1rem;margin-top:.4rem"><span>النقاط الحالية: <b class="num">${x.points}</b> من <b class="num">${x.fineAt}</b></span><span>مجموع سجلك: <b class="num ${x.total > x.banOver - 4 ? 'red' : ''}">${x.total}</b> من <b class="num">${x.banOver}</b></span></div>
    ${x.banned ? html`<div class="alert danger" style="margin-top:.7rem">🚫 <b>تم إيقاف المنشأة نهائياً وإزالتها من التطبيق</b> لتجاوز سجلها ${x.banOver} نقطة حمراء. يمكنكم سداد المستحقات من هذه الصفحة، وللاستفسار تواصلوا مع الإدارة.</div>` : ''}
    ${f ? html`<div class="alert ${f.status === 'submitted' ? 'warn' : 'danger'}" style="margin-top:.7rem">⛔ <b>المتجر متوقف حتى دفع غرامة التأخير</b>
        <div>${f.status === 'awaiting_amount' ? 'ستحدد الإدارة مبلغ الغرامة ويصلكم إشعار بالمبلغ وطريقة الدفع.' : f.status === 'submitted' ? html`أرسلتم رقم العملية <b class="num" dir="ltr">${f.reference}</b> — بانتظار تأكيد زول فود.` : html`المبلغ: <b>${money(f.amount)}</b>${x.payTo ? html` — حوّل إلى <b>${x.payTo.name}</b> رقم <b class="num">${x.payTo.accountNo}</b> (${x.payTo.accountName})` : ''}. بعد التأكيد يعود المتجر وتُصفَّر النقاط.`}</div>
        ${f.status === 'due' ? html`<button class="btn btn-sm btn-primary" style="margin-top:.5rem" data-act="payfine">💳 دفعت الغرامة — أدخل رقم العملية</button>` : ''}</div>` : ''}
    <details style="margin-top:.6rem"><summary class="small bold" style="cursor:pointer">كيف تُحسب النقاط؟</summary>
      <ul class="small" style="margin:.4rem 0 0;padding-inline-start:1.1rem;line-height:1.9">
        <li>بعد إقفال اليوم (الساعة ١ صباحاً) يصلكم تنبيه صوتي كل <b class="num">${x.nagMinutes}</b> دقيقة حتى تدخلوا رقم عملية التحويل.</li>
        <li>يبدأ <b>عدّاد تنازلي</b> من لحظة الإقفال: إذا انتهى (<b class="num">${x.warnHours}</b> ساعة) بدون إدخال رقم التحويل: تحذير + <b class="red">نقطة حمراء</b>.</li>
        <li>بعد <b class="num">${x.holdHours}</b> ساعة من الإقفال بدون سداد: يتوقف المتجر مؤقتاً حتى السداد + نقطة حمراء عن كل يوم تأخير.</li>
        <li>عند <b class="num">${x.fineAt}</b> نقاط: يتوقف المتجر حتى دفع غرامة تحددها الإدارة، ثم تُصفَّر النقاط.</li>
        <li>إذا تجاوز مجموع سجلكم <b class="num">${x.banOver}</b> نقطة: إيقاف نهائي وإزالة من التطبيق.</li></ul></details>
    ${x.history.length ? html`<details style="margin-top:.4rem"><summary class="small bold" style="cursor:pointer">سجل النقاط (${x.history.length})</summary>
      <div class="col" style="gap:.3rem;margin-top:.4rem">${x.history.map((p) => html`<div class="row small" style="gap:.5rem"><i class="rdot ${p.cleared_at ? '' : 'on'}"></i><span class="grow">${p.kindAr}${p.statement_id && p.statement_id < 9000000 ? html` · كشف <span class="num">#${p.statement_id}</span>` : ''}</span><span class="muted tiny">${fmtDateTime(p.created_at)}${p.cleared_at ? ' · صُفّرت' : ''}</span></div>`)}</div></details>` : ''}
  </div>`;
}
/** Receipt (إشعار الدفع) + invoice from a pay form, as data URLs (images are resized; PDFs pass as they are). */
async function payDocs(f) {
  const conv = (file) => (file ? fileToDataUrl(file, { maxDim: 1600, allowPdf: true }) : null);
  const [receiptDataUrl, invoiceDataUrl] = await Promise.all([conv(f.receipt?.files?.[0]), conv(f.invoice?.files?.[0])]);
  return { ...(receiptDataUrl ? { receiptDataUrl } : {}), ...(invoiceDataUrl ? { invoiceDataUrl } : {}) };
}
function depositDialog(dp, payTo) {
  const m = modal({
    title: '🔐 تحويل التأمين',
    body: html`${payTo ? html`<p class="small">١. حوّل إلى <b>${payTo.name}</b> — <b class="num">${payTo.accountNo}</b> باسم <b>${payTo.accountName}</b>.</p>` : ''}
      <form id="df"><div class="field"><label>المبلغ المحوّل (ج.س)</label><input class="input num" type="number" name="amount" min="1" required value="${dp.deposit.short}"></div>
      <div class="field"><label>رقم العملية</label><input class="input num" name="reference" required minlength="4" maxlength="60" dir="ltr" autocomplete="off"></div>
      <div class="field"><label>📸 إشعار الدفع *</label><input class="input" type="file" name="receipt" accept="image/*,application/pdf" required></div></form>
      <p class="tiny muted">كل رقم عملية وكل إيصال يُستخدم مرة واحدة بس.</p>`,
    foot: html`<button class="btn btn-primary" id="ds">✓ أرسلت التحويل</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelector('#ds').addEventListener('click', (e) => { const f = m.el.querySelector('#df'); if (!f.reportValidity()) return; busy(e.currentTarget, async () => { const docs = await payDocs(f); await api.post('/api/merchant/deposit', { amount: Number(f.amount.value), reference: f.reference.value.trim(), receiptDataUrl: docs.receiptDataUrl }); m.close(); toast('تم الإرسال — بانتظار تأكيد زول فود', 'success'); router.run(); }); });
}
function refundSentDialog(id, amount) {
  const m = modal({
    title: '✓ رجّعت المبلغ للعميل',
    body: html`<p class="small">حوّلت <b>${money(amount)}</b> كاملة لحساب العميل؟ اكتب رقم العملية وأرفق الإيصال — العميل حيأكّد الاستلام.</p>
      <form id="rf"><div class="field"><label>رقم العملية</label><input class="input num" name="reference" required minlength="4" maxlength="60" dir="ltr" autocomplete="off"></div>
      <div class="field"><label>📸 إشعار التحويل *</label><input class="input" type="file" name="receipt" accept="image/*,application/pdf" required></div></form>`,
    foot: html`<button class="btn btn-primary" id="rs">إرسال</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelector('#rs').addEventListener('click', (e) => { const f = m.el.querySelector('#rf'); if (!f.reportValidity()) return; busy(e.currentTarget, async () => { const docs = await payDocs(f); await api.post(`/api/merchant/refunds/${id}/sent`, { reference: f.reference.value.trim(), receiptDataUrl: docs.receiptDataUrl }); m.close(); toast('تم — بانتظار تأكيد العميل', 'success'); router.run(); }); });
}
function fineDialog() {
  const m = modal({
    title: '💳 دفع غرامة التأخير',
    body: html`<p class="small">انسخ <b>رقم العملية</b> من تطبيق البنك بعد التحويل واكتبه هنا:</p>
      <form id="ff"><div class="field"><label>رقم العملية</label><input class="input num" name="reference" required minlength="4" maxlength="60" dir="ltr" autocomplete="off"></div>
      <div class="field"><label>📸 إشعار الدفع (صورة الإيصال من تطبيق البنك) *</label><input class="input" type="file" name="receipt" accept="image/*,application/pdf" required></div>
      <div class="field"><label>🧾 الفاتورة (صورة أو PDF) (اختياري)</label><input class="input" type="file" name="invoice" accept="image/*,application/pdf"></div></form>`,
    foot: html`<button class="btn btn-primary" id="fs">✓ أرسلت التحويل</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelector('#fs').addEventListener('click', () => { const f = m.el.querySelector('#ff'); if (!f.reportValidity()) return; busy(m.el.querySelector('#fs'), async () => { const docs = await payDocs(f); await api.post('/api/merchant/fine/pay', { reference: f.reference.value.trim(), ...docs }); m.close(); toast('تم إرسال رقم العملية — بانتظار تأكيد زول فود', 'success'); router.run(); }); });
}

// ---- Dues watcher: banner on every page + sound every N minutes while today's dues are unpaid ----
const dues = { data: null, timer: null };
const DUES_BEEP = 'tw_m_dues_beep';
function duesBeep(force = false) {
  const every = (dues.data?.nagMinutes || 20) * 60e3;
  const last = Number(localStorage.getItem(DUES_BEEP) || 0);
  if (!force && Date.now() - last < every) return;
  try { localStorage.setItem(DUES_BEEP, String(Date.now())); } catch { /* ignore */ }
  beep(3);
}
// Live countdown: every [data-until] element shows the time left (server clock), refreshed each second.
let clockSkew = 0;
const left = (iso) => Math.max(0, Date.parse(iso) - (Date.now() + clockSkew));
const hms = (ms) => { const t = Math.floor(ms / 1000); return [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
setInterval(() => {
  document.querySelectorAll('[data-until]').forEach((el) => {
    const ms = left(el.dataset.until);
    el.textContent = hms(ms);
    if (ms === 0 && !el.dataset.done) { el.dataset.done = '1'; setTimeout(refreshDues, 65e3); }
  });
}, 1000);
/** Where the oldest unpaid statement stands: before the red point, before the pause, or paused. */
function duesStage(d) {
  const o = d?.overdue?.length ? [...d.overdue].sort((x, y) => x.closedAt.localeCompare(y.closedAt))[0] : null;
  if (!o) return null;
  if (left(o.pointAt) > 0 && !o.pointGiven) return { o, stage: 'due', until: o.pointAt };
  if (o.holdAt && left(o.holdAt) > 0) return { o, stage: 'warn', until: o.holdAt };
  return { o, stage: 'held', until: null };
}
function countdownCard(d) {
  const x = duesStage(d);
  if (!x) return '';
  const owed = d.overdue.reduce((a, y) => a + y.amount, 0);
  return html`<div class="card countdown ${x.stage}" style="margin-bottom:1rem">
    <div class="small bold">${x.stage === 'due' ? '⏳ الوقت المتبقي قبل تسجيل نقطة حمراء' : x.stage === 'warn' ? '⚠️ سُجّلت نقطة حمراء — الوقت المتبقي قبل إيقاف المتجر' : '⛔ المتجر متوقف — ادفع لإعادة التشغيل'}</div>
    ${x.until ? html`<div class="cd-time num" data-until="${x.until}">${hms(left(x.until))}</div>` : ''}
    <div class="small">المطلوب <b>${money(owed)}</b> · العدّ بدأ من إقفال اليوم ${fmtDateTime(x.o.closedAt)}. أدخل رقم التحويل مع الإيصال والفاتورة قبل انتهاء العدّاد.</div></div>`;
}
function renderDuesBanner() {
  const el = document.getElementById('dues-banner');
  if (!el) return;
  const d = dues.data;
  const owed = d?.overdue?.reduce((a, x) => a + x.amount, 0) || 0;
  if (!d || (!owed && !d.fine && !d.banned)) { el.innerHTML = ''; return; }
  const x = duesStage(d);
  const stage = d.banned ? 'banned' : d.fine ? 'fine' : d.financeHold || x?.stage === 'held' ? 'held' : x?.stage || 'due';
  mount(el, html`<a class="dues-banner ${stage}" href="#/statements">
    <span class="grow">${stage === 'banned' ? '🚫 المنشأة موقوفة نهائياً' : stage === 'fine' ? '⛔ المتجر متوقف حتى دفع غرامة التأخير' : stage === 'held' ? '⛔ المتجر متوقف مؤقتاً — ادفع لإعادة التشغيل' : stage === 'warn' ? '⚠️ نقطة حمراء — ادفع قبل إيقاف المتجر' : '🔔 ادفع مستحقات اليوم قبل النقطة الحمراء'}
      ${owed ? html`<b class="num" style="margin-inline-start:.4rem">${money(owed)}</b>` : ''}</span>
    ${x?.until && ['due', 'warn'].includes(stage) ? html`<span class="cd-chip">⏳ <span class="num" data-until="${x.until}">${hms(left(x.until))}</span></span>` : ''}
    ${rdots(Math.min(d.points, d.fineAt), d.fineAt)}<span class="bold">ادفع ←</span></a>`);
  const cc = document.getElementById('dues-countdown');
  if (cc) mount(cc, countdownCard(d));
}
async function refreshDues() {
  if (!api.token) return;
  try { dues.data = await api.get('/api/merchant/dues'); } catch { return; }
  if (dues.data.serverNow) clockSkew = Date.parse(dues.data.serverNow) - Date.now();
  renderDuesBanner();
  if (dues.data.overdue?.length) duesBeep();
}
function startDuesWatch() {
  if (dues.timer) return;
  refreshDues();
  dues.timer = setInterval(refreshDues, 60e3);
}

async function pageStatements() {
  const c = shell('statements', html`<div class="center"><div class="spinner"></div></div>`, 'التسويات');
  const [d, dp, rf] = await Promise.all([api.get('/api/merchant/statements'), api.get('/api/merchant/deposit').catch(() => null), api.get('/api/merchant/refunds').catch(() => null)]);
  const { statements } = d;
  const openRefunds = (rf?.refunds || []).filter((x) => ['awaiting_account', 'due', 'customer_not_received'].includes(x.status));
  const due = statements.filter(canPay);
  const dueTotal = due.reduce((a, x) => a + owedNow(x), 0);
  const dir = (x) => (x.closing_balance > 0 ? 'مستحق لزول فود' : x.closing_balance < 0 ? 'مستحق لكم' : 'متوازن');
  mount(c, html`
    <div id="dues-countdown"></div>
    ${disciplineCard(d.discipline)}
    ${openRefunds.length ? html`<div class="card" style="margin-bottom:1rem;border:2px solid var(--red)"><h3 style="margin-bottom:.4rem">💸 مبالغ لازم ترجعوها للعملاء</h3>
      <p class="tiny muted">طلب مدفوع ما اتوصّل: رجّعوا المبلغ كامل لحساب العميل خلال المهلة وارفعوا الإيصال. التأخير = نقطة حمراء، وزول فود ممكن ترجعه للعميل وتضيفه على كشفكم.</p>
      ${openRefunds.map((x) => html`<div class="card flat" style="margin-top:.5rem"><div class="row between wrap"><b>الطلب ${x.code}</b><b class="orange">${money(x.amount)}</b></div>
        <div class="small"><span class="badge ${x.overdue || x.status === 'customer_not_received' ? 'red' : 'amber'}">${x.overdue ? '⛔ متأخر — ' : ''}${rf.statusAr[x.status]}</span></div>
        ${x.customer_account_no ? html`<div class="small" style="margin-top:.3rem">حوّل إلى <b>${x.customer_bank}</b> — <b class="num">${x.customer_account_no}</b> باسم <b>${x.customer_account_name}</b> <button class="btn btn-ghost btn-xs" data-act="copytxt" data-v="${x.customer_account_no}">📋</button>${x.due_at ? html`<div class="tiny muted">المهلة حتى ${fmtDateTime(x.due_at.replace(' ', 'T') + 'Z')}</div>` : ''}</div>` : html`<div class="tiny muted" style="margin-top:.3rem">بانتظار العميل يدخل رقم حسابه — يصلكم إشعار.</div>`}
        ${x.note ? html`<div class="tiny red">العميل: «${x.note}»</div>` : ''}
        <div class="row wrap" style="gap:.4rem;margin-top:.4rem">${x.customer_account_no ? html`<button class="btn btn-sm btn-primary" data-act="refsent" data-id="${x.id}" data-amt="${x.amount}">✓ رجّعت المبلغ</button>` : ''}${x.payment_status !== 'confirmed' && x.status !== 'customer_not_received' ? html`<button class="btn btn-sm btn-outline" data-act="refnot" data-id="${x.id}">التحويل ما وصلني أصلاً</button>` : ''}</div></div>`)}</div>` : ''}
    ${dp?.deposit && (dp.deposit.required || dp.deposit.balance) && dp.deposit.amount ? html`<div class="card ${dp.deposit.short ? '' : 'flat'}" style="margin-bottom:1rem;${dp.deposit.short ? 'border:2px solid var(--orange)' : ''}">
      <div class="row between wrap"><h3>🔐 التأمين</h3><span class="small">الرصيد <b class="num">${money(dp.deposit.balance)}</b> من ${money(dp.deposit.amount)}</span></div>
      ${dp.deposit.short ? html`<p class="small" style="margin-top:.3rem">${dp.deposit.required ? html`<b class="red">متجركم ما بيستقبل طلبات قبل ما يكتمل التأمين.</b> ` : ''}الناقص <b>${money(dp.deposit.short)}</b>${dp.deposit.pending ? html` — ${money(dp.deposit.pending)} قيد التأكيد` : ''}. التأمين محفوظ ليكم عند زول فود ويُسدَّد منه أي كشف يتأخر لحد الإيقاف، ويرجع ليكم كامل عند إنهاء التعامل.</p>
        <button class="btn btn-primary btn-sm" data-act="deposit" style="margin-top:.4rem">💸 حوّل التأمين</button>` : html`<p class="tiny muted">مكتمل ✓ — محفوظ ليكم ويُسدَّد منه أي كشف يتأخر لحد الإيقاف.</p>`}</div>` : ''}
    ${d.financeHold ? html`<div class="alert danger" style="margin-bottom:1rem">⛔ <b>استقبال الطلبات متوقف مؤقتاً</b> لتأخر تحويل التسوية. حوّل المبلغ وأدخل رقم العملية أدناه — يعود المتجر فوراً.</div>` : ''}
    ${dueTotal ? html`<div class="card" style="margin-bottom:1rem;background:var(--orange);color:var(--on-orange)">
        <div class="small">المطلوب تحويله لزول فود الآن</div><div style="font-size:1.8rem;font-weight:800">${money(dueTotal)}</div>
        ${d.payTo ? html`<div class="small" style="margin-top:.3rem">حوّل إلى: <b>${d.payTo.name}</b> — <b class="num">${d.payTo.accountNo}</b> (${d.payTo.accountName}) <button class="btn btn-sm" style="background:var(--on-orange);color:var(--orange)" data-act="copyacc">📋 نسخ الحساب</button></div>` : ''}
        <div class="row wrap" style="gap:.4rem;margin-top:.6rem">${due.map((x) => html`<button class="btn btn-sm" style="background:#fff;color:#111" data-act="pay" data-id="${x.id}">💸 ادفع كشف #${x.id} (${money(owedNow(x))})</button>`)}</div></div>` : ''}
    <div class="alert info" style="margin-bottom:1rem">${d.cycle === 'daily'
      ? html`العميل يدفع لكم المبلغ كاملاً. <b>كل يوم الساعة ${hh(d.closeHour)} صباحاً</b> بتوقيت الخرطوم يُقفل اليوم ويصدر كشف بما يخص زول فود (رسوم التوصيل والإكراميات وأي رسوم إعلان). حوّل المبلغ ثم اضغط «ادفع» وأدخل رقم العملية.${d.holdAfterHours ? html` <b>إذا لم يُحوَّل خلال ${d.holdAfterHours} ساعة من الإقفال يتوقف استقبال الطلبات مؤقتاً حتى التحويل.</b>` : ''} لديكم ملاحظة على كشف؟ اضغط «اعتراض» قبل الدفع.`
      : 'العميل يدفع لكم المبلغ كاملاً. في نهاية كل أسبوع يصدر كشف بما حصّلتموه نيابةً عن زول فود. راجع الكشف ثم أكّده أو اعترض عليه.'}</div>
    <div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>اليوم / الفترة</th><th>الطلبات</th><th>قيمة المبيعات</th><th>الرصيد</th><th>المسدّد</th><th>الحالة</th><th></th></tr></thead><tbody>
    ${statements.length ? statements.map((x) => html`<tr class="click" data-act="open" data-id="${x.id}"><td class="num">${x.id}</td><td class="small">${x.cycle === 'daily' ? fmtDay(x.period_start) : html`${fmtDay(x.period_start)} – ${fmtDay(new Date(new Date(x.period_end).getTime() - 1))}`}</td><td class="num">${x.orders_count}</td><td>${money(x.orders_value)}</td>
      <td><b>${money(Math.abs(x.closing_balance))}</b><div class="tiny muted">${dir(x)}</div></td><td>${money(x.verified_paid)}${x.pending_payments ? html`<div class="tiny amber">قيد التحقق ${money(x.pending_payments)}</div>` : ''}</td><td>${statementBadge(x.status)}</td>
      <td>${canPay(x) ? html`<button class="btn btn-sm btn-primary" data-act="pay" data-id="${x.id}">💸 ادفع</button>` : html`<button class="btn btn-sm btn-outline">عرض</button>`}</td></tr>`)
      : html`<tr><td colspan="8"><div class="empty">لا توجد كشوف بعد — يصدر أول كشف بعد إقفال اليوم</div></td></tr>`}</tbody></table></div>`);
  bind(c, {
    open: (el, e) => { if (e?.target?.closest('[data-act=pay]')) return; statementModal(Number(el.dataset.id), d); },
    pay: (el, e) => { e?.stopPropagation?.(); payDialog(statements.find((x) => x.id === Number(el.dataset.id)), d); },
    copyacc: async () => { try { await navigator.clipboard.writeText(d.payTo.accountNo); toast('تم نسخ رقم الحساب', 'success'); } catch { toast(d.payTo.accountNo); } },
    payfine: () => fineDialog(),
    copytxt: async (el) => { try { await navigator.clipboard.writeText(el.dataset.v); toast('تم النسخ', 'success'); } catch { toast(el.dataset.v); } },
    deposit: () => depositDialog(dp, d.payTo),
    refsent: (el) => refundSentDialog(Number(el.dataset.id), Number(el.dataset.amt)),
    refnot: async (el) => {
      const note = await confirmDialog({ title: 'التحويل ما وصل حسابكم؟', message: 'استخدمه بس لو المبلغ فعلاً ما ظهر في حسابكم. العميل حيتبلّغ ويقدر يشتكي بإيصاله، والإدارة بتراجع.', confirmText: 'إرسال', danger: true, input: { label: 'ملاحظة', required: true, min: 3 } });
      if (note === false) return;
      busy(el, async () => { await api.post(`/api/merchant/refunds/${el.dataset.id}/not-received`, { note }); toast('تم إبلاغ العميل والإدارة'); router.run(); });
    },
  });
  refreshDues();
}

/** «ادفع»: the store transferred in its bank app and enters the transfer number — Tawseela then matches it. */
function payDialog(s, d) {
  const amt = owedNow(s);
  const m = modal({
    title: `💸 تحويل كشف #${s.id}`,
    body: html`<div class="card flat" style="text-align:center"><div class="small muted">المبلغ</div><div style="font-size:1.7rem;font-weight:800" class="orange">${money(amt)}</div></div>
      ${d.payTo ? html`<p class="small" style="margin-top:.8rem">١. حوّل المبلغ إلى <b>${d.payTo.name}</b> — رقم الحساب <b class="num">${d.payTo.accountNo}</b> باسم <b>${d.payTo.accountName}</b>.</p>` : html`<p class="small">١. حوّل المبلغ لحساب زول فود المعتمد.</p>`}
      <p class="small">٢. انسخ <b>رقم العملية</b> من تطبيق البنك واكتبه هنا:</p>
      <form id="pf"><div class="field"><label>رقم العملية</label><input class="input num" name="reference" required minlength="4" maxlength="60" dir="ltr" autocomplete="off"></div>
      <div class="field"><label>📸 إشعار الدفع (صورة الإيصال من تطبيق البنك) *</label><input class="input" type="file" name="receipt" accept="image/*,application/pdf" required></div>
      <div class="field"><label>🧾 الفاتورة (صورة أو PDF) *</label><input class="input" type="file" name="invoice" accept="image/*,application/pdf" required></div></form>
      <p class="tiny muted">٣. أرفق <b>إشعار الدفع</b> و<b>الفاتورة</b> — تُحفظ في ملف منشأتكم المالي. بالإرسال تؤكدون صحة الكشف، وتراجع زول فود وصول المبلغ وتؤكده — ويصلكم إشعار.</p>`,
    foot: html`<button class="btn btn-primary" id="ps">✓ أرسلت التحويل</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const go = (e) => { e?.preventDefault(); const f = m.el.querySelector('#pf'); if (!f.reportValidity()) return; busy(m.el.querySelector('#ps'), async () => { const docs = await payDocs(f); await api.post(`/api/merchant/statements/${s.id}/pay`, { reference: f.reference.value.trim(), ...docs }); m.close(); toast('تم إرسال رقم العملية — بانتظار تأكيد زول فود', 'success'); router.run(); }); };
  m.el.querySelector('#ps').addEventListener('click', go);
  m.el.querySelector('#pf').addEventListener('submit', go);
}

async function statementModal(id, list = null) {
  const d = await api.get(`/api/merchant/statements/${id}`);
  const s = d.statement;
  const row = (k, v2) => html`<div class="sum-row small"><span>${k}</span><span>${v2}</span></div>`;
  const m = modal({
    title: `كشف التسوية #${s.id}`, wide: true,
    body: html`<div class="row between"><span class="small">${fmtDay(s.period_start)} – ${fmtDay(new Date(new Date(s.period_end).getTime() - 1))}</span>${statementBadge(s.status)}</div>
      <div class="grid grid-2 stack-sm" style="margin-top:.8rem">
        <div class="card flat"><h4 style="margin-bottom:.4rem">المبيعات (ملككم)</h4>${row('الطلبات المكتملة', s.orders_count)}${row('قيمة المنتجات', money(s.orders_value))}${row('طلبات ملغاة (لا تُحتسب)', s.cancelled_count)}${row('تعذّر توصيلها', s.failed_count)}</div>
        <div class="card flat"><h4 style="margin-bottom:.4rem">ما يخص زول فود</h4>${row('رسوم التوصيل', money(s.delivery_fees))}${s.subsidies ? row('منها توصيل مجاني على حسابكم', money(s.subsidies)) : ''}${row('رسوم الخدمة', money(s.service_fees))}${row('إكراميات المناديب', money(s.tips))}${row('العمولة حسب الاتفاق', money(s.commissions))}${s.ad_fees ? row('رسوم «ادفع على النتيجة» (طلبات جاءت من إعلانك)', money(s.ad_fees)) : ''}${row('خصومات أكواد زول فود (لصالحكم)', `−${moneyText(s.discounts)}`)}${s.adjustments_total ? row('تسويات', money(s.adjustments_total)) : ''}</div></div>
      <div class="card ${s.closing_balance > 0 ? '' : 'card-dark'}" style="margin-top:.8rem;${s.closing_balance > 0 ? 'background:var(--orange);color:var(--on-orange)' : ''}">
        <div class="small">${s.closing_balance > 0 ? 'المبلغ المستحق منكم لزول فود' : s.closing_balance < 0 ? 'المبلغ المستحق لكم من زول فود' : 'لا يوجد مبلغ مستحق'}</div><div style="font-size:1.6rem;font-weight:800">${money(Math.abs(s.closing_balance))}</div>
        <div class="small">المسدّد والمؤكَّد: ${money(s.verified_paid)} · المتبقي: ${money(Math.abs(s.remaining))}${s.previous_balance ? html` · أرصدة كشوف سابقة مفتوحة: ${money(s.previous_balance)}` : ''}</div></div>
      ${s.dispute_reason ? html`<div class="alert warn" style="margin-top:.6rem">ملاحظة: ${s.dispute_reason}</div>` : ''}
      <h4 style="margin:1rem 0 .4rem">الطلبات</h4><div class="table-wrap" style="max-height:240px;overflow:auto;box-shadow:none;border:1px solid var(--gray-100)"><table class="table"><thead><tr><th>الطلب</th><th>المنتجات</th><th>التوصيل</th><th>الخدمة</th><th>الإكرامية</th><th>العمولة</th><th>الخصم</th></tr></thead><tbody>
        ${d.orders.map((o) => html`<tr><td class="num">${o.code}</td><td>${money(o.subtotal)}</td><td>${money(o.courier_fee)}</td><td>${money(o.service_fee)}</td><td>${money(o.tip)}</td><td>${money(o.commission_amount)}</td><td>${money(o.discount)}</td></tr>`)}</tbody></table></div>
      ${d.adjustments.length ? html`<h4 style="margin:1rem 0 .4rem">التسويات</h4>${d.adjustments.map((a) => row(a.reason, money(a.amount)))}` : ''}
      ${s.payments.length ? html`<h4 style="margin:1rem 0 .4rem">الدفعات</h4>${s.payments.map((p) => row(`${fmtDateTime(p.recorded_at)} · ${p.reference || p.method}`, html`${money(p.amount)} ${p.status === 'verified' ? html`<span class="badge green">مؤكَّدة</span>` : p.status === 'rejected' ? html`<span class="badge red">مرفوضة</span>` : html`<span class="badge amber">قيد التحقق</span>`}`))}` : ''}`,
    foot: html`${canPay(s) ? html`<button class="btn btn-primary" id="py">💸 ادفع ${money(owedNow(s))}</button>` : ''}
      ${s.status === 'awaiting_confirmation' && !s.party_confirmed_at && s.cycle !== 'daily' ? html`<button class="btn btn-outline" id="cf">✓ تأكيد الكشف</button>` : ''}
      ${(s.status === 'awaiting_confirmation' || (s.cycle === 'daily' && s.status === 'approved' && !s.verified_paid && !s.pending_payments)) ? html`<button class="btn btn-danger" id="dp">اعتراض</button>` : ''}
      ${s.party_confirmed_at ? html`<span class="small green">أكّدتم الكشف ${fmtDateTime(s.party_confirmed_at)}</span>` : ''}<button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
  m.el.querySelector('#py')?.addEventListener('click', async () => { m.close(); payDialog(s, list || await api.get('/api/merchant/statements')); });
  m.el.querySelector('#cf')?.addEventListener('click', (e) => busy(e.currentTarget, async () => { await api.post(`/api/merchant/statements/${id}/confirm`); m.close(); toast('تم تأكيد الكشف', 'success'); router.run(); }));
  m.el.querySelector('#dp')?.addEventListener('click', async () => {
    const reason = await confirmDialog({ title: 'اعتراض على الكشف', message: 'اذكر سبب الاعتراض بالتفصيل وأرقام الطلبات المعنية.', confirmText: 'إرسال الاعتراض', danger: true, input: { label: 'سبب الاعتراض', required: true, min: 5 } });
    if (reason) { try { await api.post(`/api/merchant/statements/${id}/dispute`, { reason }); m.close(); toast('تم إرسال الاعتراض للإدارة'); router.run(); } catch (err) { errorToast(err); } }
  });
}

// ---------------- Promote your store («روّج متجرك») ----------------
const AD_STATUS_CLS = { renewal_due: 'red', submitted: 'amber', scheduled: 'orange', active: 'green', paused: '', rejected: 'red', expired: '', cancelled: '' };
const THEME_AR = { orange: 'برتقالي', black: 'أسود فاخر', sudanese: 'سوداني', fastfood: 'وجبات سريعة', pharmacy: 'صيدلية', supermarket: 'سوبر ماركت' };
const adBanner = (b, logoEmoji) => html`<div class="adprev ${b.image ? 'has-img' : `grad-${b.theme || 'orange'}`}" style="${b.image ? raw(`background-image:url('${encodeURI(b.image)}')`) : ''}">
  <span class="chip">إعلان</span><div><h3>${b.title || 'عنوان البانر'}</h3><p>${b.subtitle || ''}</p></div><span class="cta">اطلب الآن ←</span>${!b.image && logoEmoji && isEmoji(logoEmoji) ? html`<span class="art">${logoEmoji}</span>` : ''}</div>`;

async function pagePromote({ query }) {
  const d = await api.get('/api/merchant/promote');
  const tab = query.tab || 'packages';
  const c = shell('promote', '', '📣 روّج متجرك');
  const live = d.campaigns.filter((a) => ['active', 'scheduled', 'submitted', 'paused', 'renewal_due'].includes(a.status));
  const dueN = d.campaigns.filter((a) => a.status === 'renewal_due').length;
  const monthly = query.plan !== 'week';
  const plans = d.subscription?.plans || [1, 3, 6];
  const offOf = (m, badge) => (m >= 6 ? d.subscription.off.m6Off : m >= 3 ? d.subscription.off.m3Off : badge ? 0 : d.subscription.off.monthOff);
  const seasonsNote = (d.seasons?.length || d.payday?.on) ? html`<div class="alert small" style="margin-bottom:.8rem">📅 <b>أسعار المواسم</b> (للحجز بالأسبوع فقط — الاشتراك الشهري سعره ثابت):
    ${d.seasons.map((x) => html` <span class="season-tag">${x.name} +${x.pct}% · <span class="num">${x.from}</span></span>`)}${d.payday?.on ? html` <span class="season-tag">أول ${d.payday.days} أيام من كل شهر +${d.payday.pct}%</span>` : ''}</div>` : '';
  const tot = d.campaigns.reduce((a, x) => ({ v: a.v + x.impressions, k: a.k + x.clicks, o: a.o + x.orders, val: a.val + x.ordersValue }), { v: 0, k: 0, o: 0, val: 0 });
  const tabs = [['packages', '🎁 الباقات'], ['verified', `🛡️ ${d.words.badge}`], ['slots', '📅 احجز مساحة'], ['performance', '🎯 ادفع على النتيجة'], ['mine', `📊 حملاتي${dueN ? ` 🔴${dueN}` : live.length ? ` (${live.length})` : ''}`]];
  const launchNote = d.enabled && d.launch ? html`<div class="alert ok" style="margin-bottom:.8rem">🎉 <b>خصم الإطلاق ${d.launch.pct}%</b> على كل الباقات والمساحات — احجز قبل نهاية يوم <b class="num">${d.launch.until}</b> واحتفظ بالسعر المخفّض لكامل مدة حملتك.</div>` : '';
  const body = {
    packages: () => d.enabled ? html`${launchNote}
      <div class="plan-toggle"><a href="#/promote?tab=packages" class="${monthly ? 'on' : ''}">🔁 اشتراك شهري <span class="green">وفّر حتى ${d.subscription.off.m6Off}%</span></a><a href="#/promote?tab=packages&plan=week" class="${monthly ? '' : 'on'}">أسبوعي</a></div>
      <p class="muted small" style="margin-bottom:.8rem">${monthly ? `سعر شهري ثابت حتى في رمضان والأعياد، ومكانك محجوز ليك طول ما الاشتراك متجدد. قبل نهاية الشهر بتجيك فاتورة التجديد — تدفعها وتواصل، أو توقفها متى ما حبيت. 3 شهور خصم ${d.subscription.off.m3Off}% و6 شهور خصم ${d.subscription.off.m6Off}%.` : 'سعر أسبوعي — مناسب للعروض القصيرة. أسعار أسابيع المواسم أعلى.'}</p>
      ${monthly ? '' : seasonsNote}
      <div class="grid grid-3 stack-sm">${d.packages.map((p) => { const sp = d.subscription.packages.find((x) => x.key === p.key).prices; return html`<div class="card pkg pkg-${p.key}">
        <div class="pkg-head"><span class="pkg-ico">${p.icon}</span><h3>${p.ar}</h3>${p.key === 'gold' ? html`<span class="badge orange">الأكثر طلباً</span>` : ''}</div>
        ${monthly ? html`<div class="pkg-price">${money(sp[1])} <span class="tiny muted">/ شهر</span><div class="tiny muted">بدل <s>${money(p.weekPrice * 4)}</s> بالأسبوع</div></div>
          <div class="tiny" style="margin:.3rem 0">3 شهور: <b>${money(sp[3])}</b> · 6 شهور: <b>${money(sp[6])}</b></div>`
        : html`<div class="pkg-price">${money(p.weekPrice)} <span class="tiny muted">/ أسبوع</span>${p.fullPrice > p.weekPrice ? html`<div class="tiny muted">بدل <s>${money(p.fullPrice)}</s></div>` : ''}</div>`}
        <ul class="pkg-perks">${p.perks.map((x) => html`<li>✓ ${x}</li>`)}</ul>
        <button class="btn ${p.key === 'gold' ? 'btn-primary' : 'btn-dark'} btn-block" data-act="buy" data-kind="package" data-pkg="${p.key}" data-monthly="${monthly ? 1 : 0}" ${d.approved ? '' : 'disabled'}>${monthly ? 'اشترك في' : 'اختيار'} ${p.ar.replace('الباقة ', '')}</button></div>`; })}</div>`
      : html`<div class="alert info">الباقات وحجز المساحات ستكون متاحة قريباً. جرّب الآن «ادفع على النتيجة» إن كانت مفعّلة.</div>`,
    verified: () => {
      const b = d.badge;
      const pending = d.campaigns.find((a) => a.kind === 'badge' && !a.giftOf && ['submitted', 'scheduled', 'renewal_due'].includes(a.status));
      const nextDay = b.until ? new Date(Date.parse(`${b.until}T00:00:00Z`) + 864e5).toISOString().slice(0, 10) : null;
      const plansHtml = (start) => html`<div class="zv-plans">${plans.map((m) => html`<button type="button" class="zv-plan ${m === 1 ? 'on' : ''}" data-act="zvplan" data-m="${m}"><small>${m === 1 ? 'شهر' : `${m} شهور`}</small><b>${money(b.prices[m])}</b><small>${offOf(m, true) ? `خصم ${offOf(m, true)}%` : 'شهرياً'}</small></button>`)}</div>
          <button class="btn btn-primary btn-lg btn-block" data-act="buy" data-kind="badge" data-months="1" ${start ? raw(`data-start="${start}"`) : ''} id="zv-buy" ${d.enabled && d.approved ? '' : 'disabled'}>${seal(20)} ${start ? `اشترك — يبدأ ${start}` : 'اطلب التوثيق'}</button>`;
      return html`<div class="card zv-card">
        <div class="zv-hero">${seal(70)}</div>
        <h3 style="margin-top:.2rem">🛡️ شارة «${d.words.badge}»</h3>
        <p class="small" style="margin:.4rem 0">شارة برتقالية ذهبية بتظهر جنب اسم ${d.words.store} في كل مكان: في الصفحة الرئيسية، ${d.words.section}، البحث، وصفحة ${d.words.store} — ومعاها شريط «${d.words.badge} — من زول فود». العميل لما يضغط عليها يشوف إن زول فود راجعت ${d.words.store} بنفسها.</p>
        <div style="clear:both"></div>
        <ul class="zv-checks" style="margin:.6rem 0">
          <li>${seal(16)}<span>العميل يثق فيك أكثر ويطلب منك بدل ${d.vertical === 'pharmacy' ? 'صيدلية' : d.vertical === 'restaurant' ? 'مطعم' : 'متجر'} ما يعرفه — خصوصاً المغتربين اللي بيطلبوا لأهلهم</span></li>
          <li>${seal(16)}<span>الإدارة تراجع: السجل التجاري والرخصة${d.vertical === 'pharmacy' ? ' وترخيص الصيدلي' : ''}، موقع ${d.words.storeOf} الحقيقي، حساب التحويل باسم ${d.words.storeOf}، والتزامك بالتسويات</span></li>
          <li>${seal(16)}<span>تقييمك لازم يكون 3.5 ⭐ أو أكثر، والشارة بتسقط تلقائياً لو ${d.words.storeOf} ${d.vertical === 'pharmacy' ? 'أُوقفت' : 'أُوقف'}</span></li></ul>
        ${b.gift && !pending ? html`<div class="alert ok">🎁 ${seal(18)} شارتك <b>هدية مع الباقة البلاتينية</b> حتى <b class="num">${b.until}</b>. اشترك في التوثيق الآن عشان الشارة تستمر بدون انقطاع.</div>${plansHtml(nextDay)}`
        : b.verified ? html`<div class="alert ok">${seal(18)} ${d.words.store} ${d.vertical === 'pharmacy' ? 'موثّقة' : 'موثّق'}${b.since ? html` منذ <b class="num">${b.since}</b>` : ''} — جدّد اشتراكك من «حملاتي» لما تجيك الفاتورة.</div>`
        : pending ? html`<div class="alert warn">⏳ طلب التوثيق ${pending.statusAr}</div>`
        : !b.ratingOk ? html`<div class="alert danger">التوثيق يحتاج تقييم 3.5 ⭐ أو أكثر.</div>`
        : plansHtml(null)}
      </div>`;
    },
    slots: () => d.enabled ? html`${launchNote}${seasonsNote}<p class="muted small" style="margin-bottom:.8rem">مساحات محدودة في مدينتك. المركز الأول أغلى والأكثر ظهوراً. اضغط على خانة متاحة لحجزها.</p>
      <div class="row wrap" style="margin-bottom:.8rem">${d.placements.map((p) => html`<button class="btn btn-sm ${query.placement === p.key || (!query.placement && p.key === 'banner') ? 'btn-primary' : 'btn-outline'}" data-act="place" data-p="${p.key}">${p.icon} ${p.ar} <span class="tiny">(${p.capacity} أماكن)</span></button>`)}</div>
      <div id="avail"><div class="center"><div class="spinner"></div></div></div>`
      : html`<div class="alert info">حجز المساحات سيكون متاحاً قريباً.</div>`,
    performance: () => {
      const pf = d.performance;
      if (!pf.enabled && !pf.active) return html`<div class="alert info">خدمة «ادفع على النتيجة» ستكون متاحة قريباً.</div>`;
      const ex = 40000;
      return html`<div class="card perf">
        <h3>🎯 ادفع على النتيجة — لا طلب = لا دفع</h3>
        <ul class="pkg-perks" style="margin:.7rem 0">
          <li>✓ ${d.words.store} يظهر مجاناً في صف «مقترح لك 🔥» بالصفحة الرئيسية وفي أعلى ${d.words.section}</li>
          <li>✓ تدفع <b class="orange">${pf.active?.pct ?? pf.pct}%</b> من قيمة الأصناف <b>فقط</b> عن الطلبات التي جاءت من الإعلان وتم توصيلها</li>
          <li>✓ المبلغ يُضاف تلقائياً لكشف التسوية اليومي — بدون تحويل منفصل</li>
          <li>✓ تقدر توقف الخدمة في أي وقت بضغطة</li></ul>
        <div class="alert small">مثال: طلب أصنافه ${money(ex)} جاء من الإعلان ← تدفع ${money(Math.round(ex * (pf.active?.pct ?? pf.pct) / 100))} فقط. الطلبات العادية مجانية.</div>
        ${pf.active ? html`<div class="row between wrap" style="margin-top:.8rem"><span class="badge ${AD_STATUS_CLS[pf.active.status]}">${pf.active.statusAr}</span>
            <span class="small">👁 <b class="num">${pf.active.impressions}</b> · 👆 <b class="num">${pf.active.clicks}</b> · 🧾 <b class="num">${pf.active.orders}</b> طلب · رسوم <b>${money(pf.active.fees)}</b></span></div>
          <button class="btn btn-outline" style="margin-top:.8rem" data-act="perf" data-on="0">⏸ إيقاف الخدمة</button>`
        : html`<button class="btn btn-primary btn-lg" style="margin-top:.8rem" data-act="perf" data-on="1" ${d.approved ? '' : 'disabled'}>🚀 تفعيل «ادفع على النتيجة»</button>`}</div>`;
    },
    mine: () => d.campaigns.length ? html`<div class="col gap-lg">${d.campaigns.map((a) => html`<div class="card">
        <div class="row between wrap"><b>${a.kind === 'badge' ? html`${seal(18)} ${d.words.badge}${a.giftOf ? ' 🎁 هدية البلاتينية' : ''}` : a.kind === 'package' ? a.packageAr : a.kind === 'slot' ? `${a.placementAr} — المركز ${a.position}` : 'ادفع على النتيجة'}${a.renewalOf ? ' — تجديد' : ''}</b><span class="badge ${AD_STATUS_CLS[a.status]}">${a.statusAr}</span></div>
        <div class="small muted" style="margin-top:.2rem">${a.kind === 'performance' ? `منذ ${a.startsAt} · ${a.pct}% عن طلبات الإعلان` : html`<span class="num">${a.startsAt}</span> ← <span class="num">${a.endsAt}</span> · ${a.months ? html`اشتراك <span class="num">${a.months}</span> شهر` : html`<span class="num">${a.weeks}</span> أسبوع`} · ${money(a.price)}`}</div>
        ${a.status === 'renewal_due' ? html`<div class="alert warn small" style="margin-top:.5rem">🔁 فاتورة التجديد: حوّل <b>${money(a.price)}</b> قبل <b class="num">${a.startsAt}</b> عشان ${a.kind === 'badge' ? 'الشارة ما تقيف' : 'تحافظ على مكانك'} — مهلة إضافية ${d.subscription.off.graceDays} أيام بعدها.</div>
          <div class="row" style="margin-top:.4rem"><button class="btn btn-sm btn-primary" data-act="payren" data-id="${a.id}">💳 ادفع التجديد</button><button class="btn btn-sm btn-ghost" data-act="cancel" data-id="${a.id}">ما عايز أجدّد</button></div>` : ''}
        ${a.months && !a.renewalOf && ['active', 'scheduled'].includes(a.status) || a.months && a.renewalOf && ['active', 'scheduled'].includes(a.status) ? html`<label class="check small" style="margin-top:.4rem"><input type="checkbox" data-act="autoren" data-id="${a.id}" ${a.autoRenew ? 'checked' : ''}> 🔁 تجديد تلقائي (فاتورة قبل النهاية بأيام)</label>` : ''}
        ${a.banner ? html`<div style="margin-top:.6rem">${adBanner(a.banner, d.logo)}</div>` : ''}
        <div class="grid grid-4 stack-sm adstats" style="margin-top:.7rem"><div><span>مشاهدات</span><b class="num">${a.impressions}</b></div><div><span>ضغطات</span><b class="num">${a.clicks}</b> <span class="tiny muted">${a.ctr}%</span></div><div><span>طلبات من الإعلان</span><b class="num">${a.orders}</b></div><div><span>قيمتها</span><b>${money(a.ordersValue)}</b></div></div>
        ${a.note && ['rejected', 'cancelled', 'paused'].includes(a.status) ? html`<div class="alert danger small" style="margin-top:.5rem">${a.note}</div>` : ''}
        <div class="row" style="margin-top:.6rem">${a.status === 'submitted' && a.kind !== 'performance' ? html`<button class="btn btn-sm btn-ghost" data-act="cancel" data-id="${a.id}">إلغاء الطلب</button>` : ''}
          ${['expired', 'rejected', 'cancelled'].includes(a.status) && a.kind !== 'performance' ? html`<a class="btn btn-sm btn-outline" href="#/promote?tab=${a.kind === 'badge' ? 'verified' : a.kind === 'package' ? 'packages' : 'slots'}">🔁 احجز من جديد</a>` : ''}</div></div>`)}</div>`
      : html`<div class="empty"><div class="big">📣</div>لا توجد حملات بعد — ابدأ من «الباقات» أو «ادفع على النتيجة»</div>`,
  };
  mount(c, html`
    ${!d.approved ? html`<div class="alert warn">الترويج متاح بعد اعتماد متجرك.</div>` : ''}
    <div class="grid grid-4 stack-sm"><div class="stat accent"><span class="k">حملات جارية</span><span class="v num">${live.length}</span></div><div class="stat"><span class="k">مشاهدات</span><span class="v num">${tot.v}</span></div>
      <div class="stat"><span class="k">ضغطات</span><span class="v num">${tot.k}</span></div><div class="stat dark"><span class="k">طلبات من الإعلانات</span><span class="v num">${tot.o}</span></div></div>
    <div class="tabs" style="margin-top:1rem">${tabs.map(([k, t]) => html`<a href="#/promote?tab=${k}" class="${tab === k ? 'active' : ''}">${t}</a>`)}</div>
    ${body[tab] ? body[tab]() : ''}`);
  const loadAvail = async (placement) => {
    const el = $('#avail'); if (!el) return;
    const av = await api.get(`/api/merchant/promote/availability?placement=${placement}`);
    mount(el, html`<div class="table-wrap"><table class="table slots"><thead><tr><th>الأسبوع</th>${Array.from({ length: av.capacity }, (_, i) => html`<th>المركز ${i + 1}</th>`)}</tr></thead><tbody>
      ${av.weeks.map((w) => html`<tr><td class="small"><b class="num">${w.from}</b><div class="tiny muted">حتى <span class="num">${w.to}</span></div>${w.mine ? html`<div class="tiny green bold">✓ عندك حملة هنا</div>` : ''}</td>${w.positions.map((p) => p.mine ? html`<td><span class="badge green">حجزك</span></td>`
        : p.free ? html`<td><button class="slot-btn" data-act="buy" data-kind="slot" data-placement="${placement}" data-pos="${p.position}" data-start="${w.from}" ${d.approved ? '' : 'disabled'}>${money(p.price)}<span class="tiny">احجز</span></button></td>`
        : html`<td><span class="badge">محجوز</span></td>`)}</tr>`)}</tbody></table></div>
      <p class="tiny muted" style="margin-top:.4rem">السعر لكل أسبوع. تقدر تحجز أكثر من أسبوع متتالي من شاشة الدفع.</p>`);
  };
  if (tab === 'slots' && d.enabled) loadAvail(query.placement || 'banner').catch(errorToast);
  bind(c, {
    place: (el) => router.go(`#/promote?tab=slots&placement=${el.dataset.p}`),
    buy: (el) => promoCheckout(d, { kind: el.dataset.kind, package: el.dataset.pkg, placement: el.dataset.placement, position: Number(el.dataset.pos) || undefined, startsAt: el.dataset.start,
      months: el.dataset.kind === 'badge' ? Number(el.dataset.months) || 1 : el.dataset.monthly === '1' ? 1 : 0 }),
    zvplan: (el) => { $$('.zv-plan').forEach((b) => b.classList.toggle('on', b === el)); const b = $('#zv-buy'); if (b) b.dataset.months = el.dataset.m; },
    payren: (el) => payRenewalDialog(d, d.campaigns.find((a) => a.id === Number(el.dataset.id))),
    autoren: async (el) => {
      const on = el.checked;
      if (!on && !(await confirmDialog({ title: 'إيقاف التجديد التلقائي', message: 'بعد نهاية الاشتراك مكانك بيرجع متاح للمتاجر التانية.', confirmText: 'إيقاف التجديد', danger: true }))) { el.checked = true; return; }
      try { await api.post(`/api/merchant/promote/${el.dataset.id}/autorenew`, { on }); toast(on ? 'التجديد التلقائي شغّال' : 'تم إيقاف التجديد', 'success'); router.run(); } catch (e) { el.checked = !on; errorToast(e); }
    },
    perf: async (el) => {
      const on = el.dataset.on === '1';
      if (!on && !(await confirmDialog({ title: 'إيقاف «ادفع على النتيجة»', message: `${d.words.store} سيختفي من صف «مقترح لك». الطلبات السابقة تظل محسوبة.`, confirmText: 'إيقاف', danger: true }))) return;
      await busy(el, async () => { await api.post('/api/merchant/promote/performance', { on }); toast(on ? 'تم التفعيل — متجرك ظاهر الآن في «مقترح لك» 🚀' : 'تم الإيقاف', 'success'); router.run(); });
    },
    cancel: async (el) => { if (await confirmDialog({ title: d.campaigns.find((a) => a.id === Number(el.dataset.id))?.status === 'renewal_due' ? 'إلغاء التجديد' : 'إلغاء طلب الترويج', message: 'إذا حوّلت المبلغ، تواصل مع الإدارة لاسترداده.', confirmText: 'إلغاء الطلب', danger: true })) { await api.post(`/api/merchant/promote/${el.dataset.id}/cancel`).catch(errorToast); router.run(); } },
  });
}

function promoCheckout(d, sel) {
  const st0 = { weeks: 1, months: sel.months || 0, autoRenew: true, startsAt: sel.startsAt || d.today, title: '', subtitle: '', theme: 'orange', cover: false, receipt: null, quote: null };
  const title = sel.kind === 'badge' ? `شارة «${d.words.badge}» 🛡️` : sel.kind === 'package' ? `${d.packages.find((p) => p.key === sel.package).ar}${st0.months ? ' — اشتراك شهري' : ''}` : `${d.placements.find((p) => p.key === sel.placement).ar} — المركز ${sel.position}`;
  const m = modal({
    title: `📣 ${title}`, wide: true,
    body: html`<div id="pc"></div>`,
    foot: html`<button class="btn btn-primary" id="pc-go">إرسال طلب الترويج</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  const box = m.el.querySelector('#pc');
  const needsBanner = () => (sel.kind === 'package' ? sel.package === 'platinum' : ['banner', 'banner_mid'].includes(sel.placement));
  const draw = () => {
    const qt = st0.quote;
    mount(box, html`<div class="grid grid-2 stack-sm">
        <div class="field"><label>تاريخ البداية</label><input class="input" type="date" id="pc-start" min="${d.today}" value="${st0.startsAt}"></div>
        <div class="field"><label>المدة</label>${st0.months ? html`<select class="input" id="pc-months">${(d.subscription?.plans || [1, 3, 6]).map((m) => html`<option value="${m}" ${st0.months === m ? 'selected' : ''}>${m === 1 ? 'شهر' : `${m} شهور`}${m >= 3 ? ` (خصم ${m >= 6 ? d.subscription.off.m6Off : d.subscription.off.m3Off}%)` : ''}</option>`)}</select>`
          : html`<select class="input" id="pc-weeks">${[1, 2, 3, 4, 6, 8, 12].filter((w) => w <= d.maxWeeks).map((w) => html`<option value="${w}" ${st0.weeks === w ? 'selected' : ''}>${w === 1 ? 'أسبوع' : w === 2 ? 'أسبوعين' : `${w} أسابيع`}</option>`)}</select>`}</div></div>
      ${sel.kind === 'package' && sel.package === 'platinum' ? (st0.months ? html`<div class="alert ok small">🎁 الاشتراك الشهري في البلاتينية فيه شارة «${d.words.badge}» هدية لمدة شهر.</div>` : html`<div class="alert info small">🛡️ شارة «${d.words.badge}» هدية مع <b>الاشتراك الشهري</b> بس — الباقة الأسبوعية ما فيها شارة.</div>`) : ''}
      ${st0.months ? html`<label class="check small"><input type="checkbox" id="pc-auto" ${st0.autoRenew ? 'checked' : ''}> 🔁 تجديد تلقائي — تجيك فاتورة قبل النهاية بأيام ومكانك محجوز ليك</label>` : ''}
      ${needsBanner() ? html`<h4 style="margin:.6rem 0 .4rem">🎨 صمّم البانر</h4>
        <div class="grid grid-2 stack-sm"><div class="field"><label>العنوان (حتى 40 حرف)</label><input class="input" id="pc-title" maxlength="40" value="${st0.title}" placeholder="مثال: ${d.words.titleEx}"></div>
          <div class="field"><label>سطر إضافي (اختياري)</label><input class="input" id="pc-sub" maxlength="70" value="${st0.subtitle}" placeholder="مثال: ${d.words.subEx}"></div></div>
        <div class="row wrap" style="margin-bottom:.5rem">${d.themes.map((t) => html`<button type="button" class="theme-dot grad-${t} ${st0.theme === t && !st0.cover ? 'on' : ''}" data-theme="${t}" title="${THEME_AR[t]}"></button>`)}
          ${d.cover ? html`<label class="check small"><input type="checkbox" id="pc-cover" ${st0.cover ? 'checked' : ''}> استخدم صورة الغلاف</label>` : ''}</div>
        <div id="pc-prev">${adBanner({ title: st0.title, subtitle: st0.subtitle, theme: st0.theme, image: st0.cover ? d.cover : '' }, d.logo)}</div>` : ''}
      <div class="card flat" style="margin-top:.8rem">${qt ? html`<dl class="kv"><dt>الفترة</dt><dd><span class="num">${qt.starts_at}</span> ← <span class="num">${qt.ends_at}</span></dd>${qt.months ? html`<dt>شهرياً</dt><dd>${money(qt.monthPrice)}${qt.off ? html` <span class="badge green">خصم ${qt.off}%</span>` : ''}</dd>` : html`<dt>السعر الأسبوعي</dt><dd>${money(qt.weekPrice)}</dd>`}${qt.seasons?.length ? html`<dt>أسابيع المواسم</dt><dd>${qt.seasons.map((x) => html`<span class="season-tag">${x.name} +${x.pct}%</span> `)}</dd>` : ''}<dt>الإجمالي</dt><dd><b class="orange">${money(qt.price)}</b></dd></dl>` : html`<div class="small muted" id="pc-err">جاري حساب السعر…</div>`}</div>
      ${qt && qt.price > 0 ? html`${d.bank ? html`<div class="alert info small" style="margin-top:.6rem">حوّل <b>${money(qt.price)}</b> إلى حساب زول فود: <b>${d.bank.name}</b> — <b class="num" dir="ltr">${d.bank.accountNo}</b> باسم <b>${d.bank.accountName}</b></div>` : ''}
        <div class="grid grid-2 stack-sm"><div class="field"><label>رقم العملية</label><input class="input" id="pc-ref" dir="ltr" maxlength="40"></div>
        <div class="field"><label>صورة الإيصال</label><label class="btn btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" id="pc-rec"><span id="pc-reclbl">${st0.receipt ? '✅ تم اختيار الإيصال' : '📎 رفع الإيصال'}</span></label></div></div>
        <p class="tiny muted">تبدأ الحملة بعد تأكيد وصول المبلغ ومراجعة البانر من إدارة زول فود.</p>` : ''}`);
    const ref = box.querySelector('#pc-ref');
    box.querySelector('#pc-start').addEventListener('change', (e) => { st0.startsAt = e.target.value; requote(); });
    box.querySelector('#pc-weeks')?.addEventListener('change', (e) => { st0.weeks = Number(e.target.value); requote(); });
    box.querySelector('#pc-months')?.addEventListener('change', (e) => { st0.months = Number(e.target.value); requote(); });
    box.querySelector('#pc-auto')?.addEventListener('change', (e) => { st0.autoRenew = e.target.checked; });
    const prev = () => { const p = box.querySelector('#pc-prev'); if (p) mount(p, adBanner({ title: st0.title, subtitle: st0.subtitle, theme: st0.theme, image: st0.cover ? d.cover : '' }, d.logo)); };
    box.querySelector('#pc-title')?.addEventListener('input', (e) => { st0.title = e.target.value; prev(); });
    box.querySelector('#pc-sub')?.addEventListener('input', (e) => { st0.subtitle = e.target.value; prev(); });
    box.querySelector('#pc-cover')?.addEventListener('change', (e) => { st0.cover = e.target.checked; draw(); });
    box.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', () => { st0.theme = b.dataset.theme; st0.cover = false; draw(); }));
    box.querySelector('#pc-rec')?.addEventListener('change', async (e) => { try { st0.receipt = await fileToDataUrl(e.target.files[0], { allowPdf: true }); box.querySelector('#pc-reclbl').textContent = '✅ تم اختيار الإيصال'; } catch (err) { errorToast(err); } });
    if (ref) ref.value = st0.ref || '', ref.addEventListener('input', () => { st0.ref = ref.value; });
  };
  const payload = () => ({ kind: sel.kind, package: sel.package, placement: sel.placement, position: sel.position, ...(st0.months ? { months: st0.months, autoRenew: st0.autoRenew } : { weeks: st0.weeks }), startsAt: st0.startsAt,
    ...(needsBanner() ? { bannerTitle: st0.title, bannerSubtitle: st0.subtitle, bannerTheme: st0.theme, bannerUseCover: st0.cover } : {}) });
  const requote = async () => {
    st0.quote = null; draw();
    try { st0.quote = await api.post('/api/merchant/promote/quote', payload()); draw(); } catch (e) { const el = box.querySelector('#pc-err'); if (el) { el.textContent = e.message; el.classList.add('red'); } }
  };
  requote();
  m.el.querySelector('#pc-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!st0.quote) throw new Error('راجع التاريخ والمدة');
    if (needsBanner() && st0.title.trim().length < 3) throw new Error('اكتب عنوان البانر');
    if (st0.quote.price > 0) {
      if (String(st0.ref || '').trim().length < 4) throw new Error('اكتب رقم عملية التحويل');
      if (!st0.receipt) throw new Error('ارفع صورة إيصال التحويل');
    }
    await api.post('/api/merchant/promote', { ...payload(), ref: st0.ref || '', receiptDataUrl: st0.receipt || '' });
    m.close(); toast(sel.kind === 'badge' ? `تم إرسال طلب التوثيق — الإدارة بتراجع ${d.words.store} وتفعّل الشارة 🛡️` : 'تم إرسال طلب الترويج — سنفعّله بعد تأكيد الدفع ✅', 'success'); router.go('#/promote?tab=mine');
  }));
}

/** Pay a subscription renewal invoice: transfer number + receipt. */
function payRenewalDialog(d, a) {
  if (!a) return;
  let receipt = null;
  const m = modal({
    title: '🔁 دفع التجديد',
    body: html`<p class="small">${a.kind === 'badge' ? `شارة «${d.words.badge}»` : a.packageAr || a.placementAr} — <span class="num">${a.startsAt}</span> ← <span class="num">${a.endsAt}</span></p>
      ${d.bank ? html`<div class="alert info small" style="margin:.6rem 0">حوّل <b>${money(a.price)}</b> إلى حساب زول فود: <b>${d.bank.name}</b> — <b class="num" dir="ltr">${d.bank.accountNo}</b> باسم <b>${d.bank.accountName}</b></div>` : ''}
      <div class="grid grid-2 stack-sm"><div class="field"><label>رقم العملية</label><input class="input" id="rn-ref" dir="ltr" maxlength="40"></div>
      <div class="field"><label>صورة الإيصال</label><label class="btn btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" id="rn-rec"><span id="rn-lbl">📎 رفع الإيصال</span></label></div></div>`,
    foot: html`<button class="btn btn-primary" id="rn-go">إرسال</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
  });
  m.el.querySelector('#rn-rec').addEventListener('change', async (e) => { try { receipt = await fileToDataUrl(e.target.files[0], { allowPdf: true }); m.el.querySelector('#rn-lbl').textContent = '✅ تم اختيار الإيصال'; } catch (err) { errorToast(err); } });
  m.el.querySelector('#rn-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const ref = m.el.querySelector('#rn-ref').value.trim();
    if (ref.length < 4) throw new Error('اكتب رقم عملية التحويل');
    if (!receipt) throw new Error('ارفع صورة إيصال التحويل');
    await api.post(`/api/merchant/promote/${a.id}/pay`, { ref, receiptDataUrl: receipt });
    m.close(); toast('تم إرسال دفعة التجديد ✅', 'success'); router.run();
  }));
}

// ---------------- Documents / onboarding status ----------------
async function pageDocuments() {
  const d = await api.get('/api/merchant/store');
  st.store = d.store; st.docs = d.documents;
  const s = st.store;
  const c = shell('documents', '', 'المستندات والتراخيص');
  const banner = {
    pending: html`<div class="alert warn">⏳ طلبك قيد المراجعة من فريق زول فود. سنقوم بإشعارك فور اعتماد متجرك. يمكنك تجهيز القائمة في الأثناء.</div>`,
    rejected: html`<div class="alert danger">✕ تم رفض الطلب: <b>${s.rejection_reason}</b><br>يرجى تصحيح المستندات وإعادة الإرسال.</div>`,
    suspended: html`<div class="alert danger">⛔ تم إيقاف المتجر: ${s.rejection_reason || ''}. تواصل مع الإدارة.</div>`,
    approved: html`<div class="alert ok">✓ متجرك معتمد وظاهر للعملاء.</div>`,
  }[s.approval_status];
  const types = [...REQUIRED[s.vertical], 'tax_id'];
  const f = d.regFee;
  const feeCard = !f || f.status === 'not_required' || s.approval_status === 'approved' ? '' : html`<div class="card flat" style="margin-top:1rem" id="feecard">
    <div class="row between"><h4>💳 رسوم تسجيل المنشأة</h4><span class="badge ${f.cleared ? 'green' : f.status === 'rejected' ? 'red' : 'amber'}">${f.statusAr}</span></div>
    <dl class="kv" style="margin-top:.4rem"><dt>المبلغ المطلوب</dt><dd><b>${money(f.amount || 0)}</b>${f.base && f.amount < f.base ? html` <s class="muted">${money(f.base)}</s>` : ''}</dd>
      ${f.coupon ? html`<dt>كود التسجيل</dt><dd><span class="badge green">${f.coupon}</span></dd>` : ''}
      ${f.ref ? html`<dt>رقم العملية</dt><dd class="num" dir="ltr">${f.ref}</dd>` : ''}</dl>
    ${f.status === 'rejected' && f.note ? html`<div class="alert danger small">سبب رفض الإيصال: ${f.note}</div>` : ''}
    ${f.status === 'submitted' ? html`<p class="small muted">⏳ الإيصال وصل للإدارة، وسيتم تأكيده بعد مطابقته مع حساب زول فود.</p>` : ''}
    ${['pending_payment', 'rejected'].includes(f.status) ? html`
      ${f.bank ? html`<div class="alert info small">حوّل <b>${money(f.amount)}</b> إلى: <b>${f.bank.name}</b> — <b class="num" dir="ltr">${f.bank.accountNo}</b> باسم <b>${f.bank.accountName}</b></div>` : ''}
      <div class="grid grid-2 stack-sm"><div class="field"><label>رقم العملية</label><input class="input" id="fref" dir="ltr" maxlength="40"></div>
        <div class="field"><label>صورة الإيصال</label><label class="btn btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" id="frec"><span id="freclbl">📎 رفع الإيصال</span></label></div></div>
      <button class="btn btn-primary" id="fsend">إرسال إيصال الرسوم</button>
      <div class="field" style="margin-top:.8rem"><label>عندك كود تسجيل؟</label><div class="row"><input class="input grow" id="fcode" dir="ltr" maxlength="30"><button class="btn btn-outline" id="fapply">تطبيق الكود</button></div></div>` : ''}</div>`;
  mount(c, html`${banner}${feeCard}
    <div class="grid grid-2 stack-sm" style="margin-top:1rem">${types.map((t) => {
      const doc = st.docs.find((x) => x.doc_type === t);
      return html`<div class="doc"><div class="thumb">📄</div><div class="grow"><b>${DOC_AR[t]}</b> ${REQUIRED[s.vertical].includes(t) ? html`<span class="badge">مطلوب</span>` : html`<span class="badge">اختياري</span>`}
        <div class="small">${doc ? html`${doc.verify_status === 'verified' ? html`<span class="badge green">تم التحقق</span>` : doc.verify_status === 'invalid' ? html`<span class="badge red">غير صالح</span>` : html`<span class="badge amber">قيد المراجعة</span>`} ${doc.note ? html`<span class="red tiny">${doc.note}</span>` : ''}` : html`<span class="muted">لم يُرفع</span>`}</div></div>
        ${['pending', 'rejected'].includes(s.approval_status) ? html`<label class="btn btn-sm btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" data-doc="${t}">${doc ? 'استبدال' : 'رفع'}</label>` : doc ? html`<button class="btn btn-sm btn-ghost" data-act="view" data-file="${doc.file_name}" data-mime="${doc.mime}">عرض</button>` : ''}</div>`;
    })}</div>
    ${['pending', 'rejected'].includes(s.approval_status) ? html`<div id="pending" class="hidden card flat" style="margin-top:1rem"><p class="small" id="pending-list"></p><button class="btn btn-primary" style="margin-top:.6rem" id="resubmit">إرسال المستندات للمراجعة</button></div>` : ''}
    ${s.approval_status === 'pending' ? html`<p class="small muted" style="margin-top:1rem">💡 أثناء المراجعة يمكنك إعداد <a class="orange bold" href="#/catalog">القائمة والمنتجات</a> و<a class="orange bold" href="#/store">إعدادات المتجر</a>.</p>` : ''}`);
  let feeReceipt = null;
  $('#frec')?.addEventListener('change', async (e) => { try { feeReceipt = await fileToDataUrl(e.target.files[0], { allowPdf: true }); $('#freclbl').textContent = '✅ تم اختيار الإيصال'; } catch (err) { errorToast(err); } });
  $('#fsend')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const ref = $('#fref').value.trim();
    if (ref.length < 4) throw new Error('اكتب رقم العملية من الإيصال');
    if (!feeReceipt) throw new Error('ارفع صورة إيصال التحويل');
    await api.post('/api/merchant/registration-fee', { ref, receiptDataUrl: feeReceipt });
    toast('تم إرسال الإيصال للإدارة', 'success'); router.run();
  }));
  $('#fapply')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const code = $('#fcode').value.trim();
    if (!code) throw new Error('اكتب كود التسجيل');
    await api.post('/api/merchant/registration-fee/coupon', { code });
    toast('تم تطبيق الكود', 'success'); router.run();
  }));
  const staged = {};
  c.querySelectorAll('[data-doc]').forEach((inp) => inp.addEventListener('change', async () => {
    try {
      staged[inp.dataset.doc] = { type: inp.dataset.doc, dataUrl: await fileToDataUrl(inp.files[0], { allowPdf: true }), name: inp.files[0].name };
      $('#pending').classList.remove('hidden');
      $('#pending-list').textContent = `جاهز للإرسال: ${Object.keys(staged).map((k) => DOC_AR[k]).join('، ')}`;
    } catch (e) { errorToast(e); }
  }));
  $('#resubmit')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    await api.post('/api/merchant/documents', { documents: Object.values(staged) });
    toast('تم إرسال المستندات للمراجعة', 'success'); router.run();
  }));
  bind(c, { view: async (el) => { try { const url = await api.fileUrl(el.dataset.file); modal({ title: 'عرض المستند', wide: true, body: el.dataset.mime === 'application/pdf' ? html`<iframe class="viewer" src="${url}" title="مستند"></iframe>` : html`<img src="${url}" alt="مستند" style="width:100%">` }); } catch (err) { errorToast(err); } } });
}

// ---------------- Auth & registration ----------------
function pageLogin() {
  mount(root, html`<div class="auth-wrap"><div class="auth-card">${brand()}<h2 style="margin:1.2rem 0 .2rem">بوابة التجار</h2><p class="muted small" style="margin-bottom:1rem">للمطاعم والصيدليات والسوبر ماركت</p>
    <form id="lf"><div class="field"><label>رقم الهاتف</label><input class="input" name="phone" dir="ltr" required inputmode="tel"></div><div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required></div>
    <p style="text-align:left;margin:-.4rem 0 .8rem"><a class="small orange bold" href="#" id="forgot">نسيت كلمة المرور؟</a></p>
    <button class="btn btn-primary btn-lg btn-block" id="go">دخول</button></form>
    <p class="small" style="text-align:center;margin-top:1rem">شريك جديد؟ <a class="orange bold" href="#/register">سجّل متجرك الآن</a></p>
    </div></div>`);
  $('#forgot').addEventListener('click', (e) => { e.preventDefault(); forgotPasswordDialog(st.meta.support, 'إدارة زول فود'); });
  $('#lf').addEventListener('submit', (e) => { e.preventDefault(); busy($('#go'), async () => { api.setSession(await api.post('/api/auth/login', { ...formData($('#lf')), portal: 'merchant' })); await boot(true); }); });
}

function pageRegister() {
  let coords = null;
  const docs = {};
  const cities = st.meta.cities.filter((x) => x.active);
  mount(root, html`<div class="auth-wrap" style="align-items:start"><div class="auth-card" style="width:min(100%,720px)">${brand()}<h2 style="margin:1.2rem 0 .2rem">انضم كشريك في زول فود</h2><p class="muted small" style="margin-bottom:1rem">سجّل متجرك وارفع المستندات الرسمية، وسيقوم فريقنا بمراجعتها خلال 24 ساعة.</p>
    <form id="rf">
      <h4 style="margin-bottom:.5rem">1. بيانات المالك</h4>
      <div class="field"><label>الاسم الكامل</label><input class="input" name="name" required minlength="2"></div>${phoneOtpField()}
      <div class="field"><label>كلمة المرور (8 أحرف على الأقل)</label><input class="input" type="password" name="password" required minlength="8"></div>
      <h4 style="margin:.6rem 0 .5rem">2. بيانات المتجر</h4>
      <div class="grid grid-2 stack-sm"><div class="field"><label>اسم المتجر</label><input class="input" name="sname" required minlength="2"></div>
        <div class="field"><label>نوع النشاط</label><select class="input" name="vertical" id="vert"><option value="restaurant">مطعم</option><option value="pharmacy">صيدلية</option><option value="supermarket">سوبر ماركت</option><option value="beauty">صحة وجمال (تجميل، عطور، بخور، عناية)</option><option value="fashion">أزياء وملابس وأحذية</option></select></div></div>
      <div class="field" id="audbox" hidden><label>نوع متجر الأزياء</label><div class="chips" style="flex-wrap:wrap">${AUDIENCES.map(([k, t], i) => html`<label class="chip"><input type="radio" name="audience" value="${k}" ${i === 0 ? 'checked' : ''} style="margin-inline-end:.3rem">${t}</label>`)}</div>
        <span class="hint">بيظهر متجرك للعملاء تحت القسم ده، وبتبدأ بأقسام جاهزة (تيشيرتات، قمصان، أحذية…) تقدر تعدّلها.</span></div>
      <p class="hint" id="beautyhint" hidden>متجرك بيبدأ بأقسام جاهزة: مكياج، العناية بالبشرة والشعر، عطور، بخور ودخان، دلكة وخمرة وحنة… وتقدر تعدّلها من «المنيو والمنتجات».</p>
      <div class="grid grid-2 stack-sm"><div class="field"><label>المدينة</label><select class="input" name="cityId" data-type="number" id="city">${cities.map((c) => html`<option value="${c.id}">${c.name_ar}</option>`)}</select></div>
        <div class="field"><label>رقم التواصل للمتجر</label><input class="input" name="contact" dir="ltr"></div></div>
      <div class="field"><label>العنوان التفصيلي</label><input class="input" name="address" required minlength="3"></div>
      <div class="field"><label>وصف مختصر</label><textarea class="input" name="description" maxlength="300"></textarea></div>
      <div class="field"><label>موقع المتجر على الخريطة</label><button type="button" class="btn btn-outline" id="pick">📍 تحديد الموقع</button><span class="hint" id="coords">لم يتم التحديد</span></div>
      <h4 style="margin:.6rem 0 .5rem">3. المستندات الرسمية</h4><div id="docs" class="col"></div>
      <div id="regfee"></div>
      <div style="margin-top:1rem">${termsField()}</div>
      <button class="btn btn-primary btn-lg btn-block" id="go">إرسال طلب الانضمام</button>
    </form><p class="small" style="text-align:center;margin-top:1rem">لديك حساب؟ <a class="orange bold" href="#/login">دخول</a></p></div></div>`);
  const renderDocs = () => {
    const v = $('#vert').value;
    mount($('#docs'), html`${[...REQUIRED[v], 'tax_id'].map((t) => html`<div class="doc"><div class="thumb">${docs[t] ? '✅' : '📄'}</div><div class="grow"><b>${DOC_AR[t]}</b> ${REQUIRED[v].includes(t) ? html`<span class="badge solid">مطلوب</span>` : html`<span class="badge">اختياري</span>`}<div class="tiny muted">${docs[t]?.name || 'صورة أو PDF — حتى 5 ميجابايت'}</div></div>
      <label class="btn btn-sm btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" data-doc="${t}">${docs[t] ? 'تغيير' : 'رفع'}</label></div>`)}`);
    $$('#docs [data-doc]').forEach((inp) => inp.addEventListener('change', async () => {
      try { docs[inp.dataset.doc] = { type: inp.dataset.doc, dataUrl: await fileToDataUrl(inp.files[0], { allowPdf: true }), name: inp.files[0].name }; renderDocs(); } catch (e) { errorToast(e); }
    }));
  };
  renderDocs();
  const showKind = () => { const v = $('#vert').value; $('#audbox').hidden = v !== 'fashion'; $('#beautyhint').hidden = v !== 'beauty'; };
  $('#vert').addEventListener('change', showKind); showKind();
  // 4. Registration fee (only when the owner set one): coupon, Tawseela's bank account, transfer number + receipt.
  const fee = { cfg: null, price: null, receipt: null };
  const renderFee = () => {
    const c = fee.cfg; if (!c || !c.fee) { mount($('#regfee'), ''); return; }
    const p = fee.price || { baseFee: c.fee, finalFee: c.fee, discountPct: 0 };
    mount($('#regfee'), html`<h4 style="margin:.6rem 0 .5rem">4. رسوم تسجيل المنشأة</h4>
      <div class="card flat"><dl class="kv"><dt>رسوم التسجيل</dt><dd>${p.discountPct ? html`<s class="muted">${money(p.baseFee)}</s> ` : ''}<b class="orange">${money(p.finalFee)}</b></dd>
        ${p.coupon ? html`<dt>كود التسجيل</dt><dd><span class="badge green">${p.coupon}</span> خصم <span class="num">${p.discountPct}</span>%${p.couponEndsAt ? html` · صالح حتى <span class="num">${p.couponEndsAt}</span>` : ''}</dd>` : ''}</dl>
      <div class="field" style="margin-top:.6rem"><label>عندك كود تسجيل؟ (مثلاً شهر مجاني)</label><div class="row"><input class="input grow" id="rcode" dir="ltr" maxlength="30" placeholder="FREE-MONTH" value="${p.coupon || ''}"><button type="button" class="btn btn-outline" id="rapply">تطبيق الكود</button></div></div>
      ${p.finalFee > 0 ? html`${c.bank ? html`<div class="alert info small">حوّل <b>${money(p.finalFee)}</b> إلى حساب زول فود: <b>${c.bank.name}</b> — رقم الحساب <b class="num" dir="ltr">${c.bank.accountNo}</b> باسم <b>${c.bank.accountName}</b> <button type="button" class="btn btn-sm btn-ghost" id="rcopy">📋 نسخ الرقم</button></div>` : ''}
        <div class="grid grid-2 stack-sm"><div class="field"><label>رقم العملية (من إيصال التحويل)</label><input class="input" id="rref" dir="ltr" maxlength="40"></div>
        <div class="field"><label>صورة الإيصال</label><label class="btn btn-outline"><input type="file" accept="image/*,application/pdf" class="sr-only" id="rrec">${fee.receipt ? '✅ تم اختيار الإيصال' : '📎 رفع الإيصال'}</label></div></div>
        <p class="tiny muted">يمكنك الدفع الآن أو لاحقاً من صفحة «المستندات والتراخيص». لن يُعتمد المتجر قبل تأكيد وصول الرسوم.</p>`
      : html`<div class="alert ok small">✓ التسجيل مجاني لك — لا حاجة لأي تحويل.</div>`}</div>`);
    $('#rapply').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const code = $('#rcode').value.trim();
      if (!code) { fee.price = null; renderFee(); return; }
      fee.price = await api.post('/api/auth/store-registration/coupon', { code }); renderFee(); toast('تم تطبيق الكود', 'success');
    }));
    $('#rcopy')?.addEventListener('click', () => { navigator.clipboard?.writeText(c.bank.accountNo); toast('تم نسخ رقم الحساب'); });
    $('#rrec')?.addEventListener('change', async (e) => { try { fee.receipt = await fileToDataUrl(e.target.files[0], { allowPdf: true }); const ref = $('#rref').value; renderFee(); $('#rref').value = ref; } catch (err) { errorToast(err); } });
  };
  api.get('/api/auth/store-registration').then((c) => { fee.cfg = c; renderFee(); }).catch(() => {});
  const otp = wirePhoneOtp($('#rf'), api, 'merchant');
  $('#vert').addEventListener('change', renderDocs);
  $('#pick').addEventListener('click', async () => {
    const c = st.meta.cities.find((x) => x.id === Number($('#city').value));
    const r = await pickLocation(coords || { lat: c.lat, lng: c.lng });
    if (r) { coords = { lat: r.lat, lng: r.lng }; $('#coords').textContent = `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`; }
  });
  $('#rf').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#go'), async () => {
      const b = formData($('#rf'));
      const phoneVerification = otp.require();
      if (!coords) throw new Error('يرجى تحديد موقع المتجر على الخريطة');
      const missing = REQUIRED[b.vertical].filter((t) => !docs[t]);
      if (missing.length) throw new Error(`يرجى رفع: ${missing.map((t) => DOC_AR[t]).join('، ')}`);
      const r = await api.post('/api/auth/register-merchant', {
        name: b.name, phone: b.phone, password: b.password, acceptTerms: !!b.acceptTerms, phoneVerification,
        store: { name: b.sname, vertical: b.vertical, ...(b.vertical === 'fashion' ? { audience: $('#rf [name=audience]:checked')?.value || 'all' } : {}), cityId: b.cityId, address: b.address, description: b.description || '', contact: b.contact || '', lat: coords.lat, lng: coords.lng },
        documents: Object.values(docs).filter((d) => [...REQUIRED[b.vertical], 'tax_id'].includes(d.type)),
        ...(fee.price?.coupon ? { regCoupon: fee.price.coupon } : {}),
        ...(fee.receipt && $('#rref')?.value.trim() ? { regFeeRef: $('#rref').value.trim(), regFeeReceipt: fee.receipt } : {}),
      });
      api.setSession(r); otp.done(); toast('تم إرسال طلبك بنجاح', 'success'); await boot(true);
    });
  });
}

// ---------------- Boot ----------------
const authed = (fn) => (ctx) => { if (!api.token || !st.store) { location.hash = '#/login'; return undefined; } return fn(ctx); };
const router = createRouter([
  ['/', authed(() => router.go(st.store.approval_status === 'approved' ? '#/orders' : '#/documents'))], ['/orders', authed(pageOrders)], ['/history', authed(pageHistory)], ['/catalog', authed(pageCatalog)],
  ['/store', authed(pageStore)], ['/statements', authed(pageStatements)], ['/reports', authed(pageReports)], ['/promote', authed(pagePromote)], ['/documents', authed(pageDocuments)], ['/support', authed(pageSupport)], ['/login', pageLogin], ['/register', pageRegister],
], { before: async () => { if (!st.meta) st.meta = await api.cached('/api/meta', 300_000, { persist: true }); }, onRoute: () => { routeCtl.abort(); routeCtl = new AbortController(); scrollTo(0, 0); } });

document.addEventListener('pointerdown', () => { if (!window.__audioUnlocked) { window.__audioUnlocked = true; if (st.soundOn) beep(0); } }, { once: true });

let booted = false;
async function boot(fromAuth = false) {
  st.meta ||= await api.cached('/api/meta', 300_000, { persist: true });
  if (!api.token) {
    // Back from WhatsApp after the phone reloaded the app: reopen the sign-up form to finish verification.
    if (hasPendingVerification('merchant')) { if (location.hash !== '#/register') location.hash = '#/register'; }
    else if (!['#/login', '#/register'].includes(location.hash)) location.hash = '#/login';
    if (!booted) { booted = true; router.run(); }
    return;
  }
  try {
    const d = await api.get('/api/merchant/store');
    st.store = d.store; st.docs = d.documents; st.city = d.city;
  } catch (e) { errorToast(e); api.setSession(null); location.hash = '#/login'; return; }
  api.get('/api/me').then((r) => { api.setSession({ token: api.token, user: r.user }); enforcePasswordChange(api); syncPush(api, 'merchant'); }).catch(() => {});
  if (!booted) {
    booted = true;
    api.on((ev, d) => { if (ev === 'notification') {
      toast(`🔔 ${d.title}`, 'orange');
      if (/^(🔔|⚠️|⛔|🔴|🚫|💳)/u.test(d.title) && d.link === '#/statements') { duesBeep(true); refreshDues(); }
      else if (/غرامة|نقاط|تفعيل المنشأة/.test(d.title)) refreshDues();
      if (/اعتماد|إيقاف|رفض|تفعيل/.test(d.title)) api.get('/api/merchant/store').then((r) => { st.store = r.store; router.run(); });
    } });
    startDuesWatch();
  }
  if (fromAuth || ['#/login', '#/register', '', '#/'].includes(location.hash)) {
    const target = st.store.approval_status === 'approved' ? '#/orders' : '#/documents';
    if (location.hash === target) router.run(); else location.hash = target;
  } else router.run();
}
boot();

registerSW('merchant');
