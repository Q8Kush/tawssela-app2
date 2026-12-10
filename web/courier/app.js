import { phoneOtpField, wirePhoneOtp, hasPendingVerification } from '/shared/otp.js';
// Courier / Rider app — availability, dispatch requests, step-by-step delivery, wallet & COD settlement view.
import { html, mount, $, $$, money, moneyText, fmtDateTime, toast, errorToast, confirmDialog, formData, busy, fileToDataUrl, createRouter,
  bindActions, raw, statusBadge, approvalBadge, brand, beep, PAYMENT_AR, VEHICLE_AR, stars } from '/shared/ui.js';
import { createApi } from '/shared/api.js';
import { prefButtons } from '/shared/prefs.js';
import { trackVisits } from '/shared/visit.js';
import { showMap, directionsUrl } from '/shared/map.js';
import { renderChat } from '/shared/chat.js';
import { scanHandover } from '/shared/scanner.js';
import { changePasswordDialog, enforcePasswordChange, forgotPasswordDialog, termsField, pushRow, wirePushToggle, syncPush, pushStatus, deleteAccountDialog } from '/shared/account.js';

const api = createApi('courier');
trackVisits('courier', api);
const view = $('#view');
const top = $('#top');
const st = { me: null, meta: null, watchId: null, lastSent: 0 };
let routeCtl = new AbortController();
const bind = (acts) => bindActions(view, acts, { signal: routeCtl.signal });

function header(title, sub = '') {
  top.classList.remove('hidden');
  const p = st.me?.profile;
  mount(top, html`<div class="row between"><div><h2>${title}</h2>${sub ? html`<div class="tiny" style="opacity:.7">${sub}</div>` : ''}</div>
    <div class="row">${p?.approval_status === 'approved' ? html`<span class="badge ${p.shift_id ? 'solid' : 'dark'}">${p.shift_id ? '● في وردية' : '○ خارج الوردية'}</span>` : ''}${raw(prefButtons())}</div></div>`);
}
/** This phone's id for the one-phone rule (random, kept in this app only; the server keeps a one-way hash of it). */
function deviceId() {
  try {
    let d = localStorage.getItem('tw_courier_device');
    if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 40); localStorage.setItem('tw_courier_device', d); }
    return d;
  } catch { return ''; }
}
async function refreshMe() { st.me = await api.get('/api/courier/me'); return st.me; }

// Location reporting while online (throttled to 15s).
function startTracking() {
  if (st.watchId !== null || !navigator.geolocation) return;
  st.watchId = navigator.geolocation.watchPosition((pos) => {
    if (Date.now() - st.lastSent < 15000) return;
    st.lastSent = Date.now();
    api.post('/api/courier/location', { lat: pos.coords.latitude, lng: pos.coords.longitude }).then(() => {
      // The home page warning was drawn from the last known position: turn it green as soon as a fresh one is in.
      const el = document.querySelector('[data-gps]');
      if (el && !el.classList.contains('ok')) { el.classList.replace('danger', 'ok'); el.textContent = '📡 موقعك محدّث الآن'; }
    }).catch(() => {});
  }, () => {
    const el = document.querySelector('[data-gps]');
    if (el) { el.classList.replace('ok', 'danger'); el.textContent = '📡 ما قدرنا نحدد موقعك — اسمح للتطبيق بالوصول للموقع (GPS) من إعدادات الجوال، وإلا لن تصلك عروض'; }
  }, { enableHighAccuracy: true, maximumAge: 10000 });
}
function stopTracking() { if (st.watchId !== null) navigator.geolocation.clearWatch(st.watchId); st.watchId = null; }

// ---------------- Home: shift + offers ----------------
const getGps = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation) return reject(new Error('الجهاز لا يدعم تحديد الموقع'));
  navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
    () => reject(new Error('يجب السماح بالوصول إلى الموقع (GPS) لبدء الوردية واستقبال الطلبات')), { enableHighAccuracy: true, timeout: 15000 });
});
const durationAr = (from) => { const m = Math.max(0, Math.round((Date.now() - new Date(String(from).replace(' ', 'T') + (String(from).includes('Z') ? '' : 'Z')).getTime()) / 60000)); return m < 60 ? `${m} دقيقة` : `${Math.floor(m / 60)} س ${m % 60} د`; };

async function pageHome() {
  await refreshMe();
  const { profile: p, today, city, shift, eligibility, earnings, position } = st.me;
  if (p.approval_status !== 'approved') return pageStatus();
  header(`أهلاً ${api.user?.name?.split(' ')[0] || ''} 👋`, `${city.name_ar} · ${VEHICLE_AR[p.vehicle_type]}`);
  const active = (await api.get('/api/courier/active')).order;
  const gpsOk = eligibility.gpsAgeSec !== null && eligibility.gpsAgeSec <= st.me.gpsMaxAgeSec;
  mount(view, html`
    <div class="online-card ${shift ? 'on' : ''}"><div class="grow"><h2>${shift ? 'ورديتك مفتوحة' : 'لا توجد وردية مفتوحة'}</h2>
      <p class="small" style="opacity:.85">${shift ? html`منذ ${durationAr(shift.started_at)} · <span class="num">${shift.deliveries}</span> توصيلة · ${money(shift.earnings)}` : 'افتح وردية لتصلك عروض التوصيل في مدينتك'}</p></div>
      <button class="btn ${shift ? 'btn-dark' : 'btn-primary'}" style="${shift ? '' : 'background:var(--gold);color:var(--on-gold)'}" data-act="${shift ? 'close' : 'open'}">${shift ? 'إغلاق الوردية' : 'بدء الوردية'}</button></div>
    ${shift ? html`<div class="alert ${gpsOk ? 'ok' : 'danger'}" data-gps style="margin-top:.8rem">${gpsOk ? html`📡 موقعك محدّث (قبل <span class="num">${eligibility.gpsAgeSec}</span> ث)` : '📡 موقعك غير محدّث — افتح التطبيق واسمح بالوصول للموقع، وإلا لن تصلك عروض'}</div>` : ''}
    <div id="push-nudge"></div>
    ${position.cashHeld > 0 ? html`<div class="alert warn" style="margin-top:.8rem">💵 لديك نقد من طلبات قديمة: ${money(position.cashHeld)} — سلّمه للإدارة.</div>` : ''}
    ${active ? html`<a class="alert dark" href="#/active" style="margin-top:.8rem;display:flex">🛵 مهمة جارية: <b class="num">#${active.code}</b> — ${active.store.name}<span class="grow"></span>متابعة ←</a>` : ''}
    <div class="grid grid-3" style="margin-top:.8rem;grid-template-columns:repeat(3,1fr)">
      <div class="stat"><span class="k">توصيلات اليوم</span><span class="v num">${today.trips}</span></div>
      <div class="stat"><span class="k">أرباح اليوم</span><span class="v" style="font-size:1.05rem">${money(today.earned)}</span></div>
      <div class="stat dark"><span class="k">أرباح لم تُصرف</span><span class="v" style="font-size:1.05rem">${money(earnings)}</span></div>
    </div>
    <div class="section"><div class="section-head"><h3>عروض التوصيل</h3><button class="btn btn-sm btn-ghost" data-act="reload">↻ تحديث</button></div><div id="offers"></div></div>`);
  pushStatus('courier').then((ps) => { const n = $('#push-nudge'); if (n && ps !== 'on' && ps !== 'unsupported') n.innerHTML = '<a class="alert info" href="#/account" style="margin-top:.8rem">🔔 فعّل إشعارات الجوال لتصلك العروض والتطبيق مغلق ←</a>'; });
  let timer = null;
  const loadOffers = async () => {
    const box = $('#offers');
    if (!box) return;
    if (!st.me.shift) { mount(box, html`<div class="empty"><div class="big">😴</div>ابدأ ورديتك لتصلك العروض</div>`); return; }
    const d = await api.get('/api/courier/offers');
    if (!d.offers.length) {
      mount(box, html`<div class="empty"><div class="big">📭</div>لا توجد عروض الآن${d.eligibility.ok ? html`<br><span class="small">ستصلك العروض تلقائياً عند جاهزية طلب قريب منك</span>` : html`<br><span class="small red">لن تصلك عروض: ${d.eligibility.reasons.join('، ')}</span>`}</div>`);
      return;
    }
    mount(box, html`${d.offers.map((r) => html`<div class="req">
      <div class="row between"><b class="num">#${r.code}</b><span class="badge solid">⏱️ <span class="num" data-cd="${r.secondsLeft}">${r.secondsLeft}</span> ث</span></div>
      <div class="route"><span>🏪</span><span><b>${r.store_name}</b><div class="tiny muted">${r.store_address}${r.toStoreKm !== null ? html` · يبعد <span class="num">${r.toStoreKm}</span> كم` : ''}</div></span>
        <span>🏠</span><span><b>${r.address_label}</b><div class="tiny muted">مسافة التوصيل <span class="num">${r.tripKm}</span> كم</div></span></div>
      <div class="row between"><div><div class="tiny muted">أجرتك (${st.me.sharePct}% من رسوم التوصيل + الإكرامية)</div><b class="orange" style="font-size:1.15rem">${money(r.payout)}</b></div>
        <div class="tiny muted" style="max-width:45%;text-align:left">${r.payment}</div></div>
      <div class="row" style="margin-top:.7rem"><button class="btn btn-primary grow" data-act="accept" data-id="${r.id}">قبول</button><button class="btn btn-ghost" data-act="reject" data-id="${r.id}">اعتذار</button></div>
    </div>`)}`);
    clearInterval(timer);
    timer = setInterval(() => {
      let any = false;
      $$('[data-cd]').forEach((el) => { const n = Math.max(0, Number(el.dataset.cd) - 1); el.dataset.cd = n; el.textContent = n; if (n > 0) any = true; });
      if (!any) { clearInterval(timer); loadOffers(); }
    }, 1000);
  };
  routeCtl.signal.addEventListener('abort', () => clearInterval(timer));
  await loadOffers();
  if (st.me.shift) startTracking();
  bind({
    reload: () => loadOffers(),
    open: (el) => busy(el, async () => { const g = await getGps(); await api.post('/api/courier/shift/open', g); startTracking(); toast('بدأت ورديتك ✓', 'success'); pageHome(); }),
    close: async (el) => {
      const [w, po] = await Promise.all([api.get('/api/courier/wallet'), api.get('/api/courier/payout')]);
      const owed = w.earnings;
      if (!(await confirmDialog({ title: '🌙 إقفال الوردية وطلب التسوية',
        message: `${shift.deliveries} توصيلة في الوردية دي — ${moneyText(shift.earnings)}.${owed > 0 ? ` بعد الإقفال بنطلب تسوية أرباحك (${moneyText(owed)}) والإدارة بتحوّلها لحسابك${po.account ? ` (${po.methods[po.method] || ''} …${String(po.account).slice(-4)})` : ''}.` : ''}${owed > 0 && !po.account ? ' ⚠️ ما أضفت حساب استلام — أضفه من «أرباحي» عشان التحويل يوصلك.' : ''} لن تصلك عروض بعد الإقفال.`,
        confirmText: owed > 0 ? 'إقفال وطلب التسوية' : 'إقفال الوردية' }))) return;
      busy(el, async () => {
        const r = await api.post('/api/courier/shift/close', { settle: true });
        stopTracking();
        if (r.statement) {
          toast(`✅ انتهت الوردية وطلبت التسوية: ${moneyText(Math.abs(r.statement.closing_balance))} — بيوصلك إشعار برقم العملية`, 'success');
          location.hash = '#/wallet';
        } else { toast(`انتهت الوردية: ${r.shift.deliveries} توصيلة — ${moneyText(r.shift.earnings)}`, 'success'); pageHome(); }
      });
    },
    accept: (el) => busy(el, async () => { await api.post(`/api/courier/offers/${el.dataset.id}/accept`); toast('تم قبول الطلب — توجّه إلى المتجر', 'success'); location.hash = '#/active'; }),
    reject: (el) => busy(el, async () => { await api.post(`/api/courier/offers/${el.dataset.id}/reject`); toast('تم الاعتذار عن العرض'); loadOffers(); }),
  });
  const off = api.on((ev, d) => {
    if (ev === 'offer') { if (!d.withdrawn && !d.expired) { beep(3); toast('🛵 عرض توصيل جديد', 'orange'); } loadOffers(); }
  });
  routeCtl.signal.addEventListener('abort', off);
}

// ---------------- Active delivery workflow ----------------
async function pageActive() {
  header('المهمة الحالية');
  const { order: o } = await api.get('/api/courier/active');
  if (!o) { mount(view, html`<div class="empty"><div class="big">🛵</div><h3>لا توجد مهمة جارية</h3><p class="small muted" style="margin:.4rem 0 1rem">اقبل عرضاً من صفحة العروض</p><a class="btn btn-primary" href="#/">العروض</a></div>`); return; }
  const stage = ['PICKED_UP'].includes(o.status) ? 3 : o.status === 'ON_THE_WAY' ? 4 : o.courier_status === 'ARRIVED_AT_STORE' ? 2 : 1;
  const stepTitle = ['', 'توجّه إلى المتجر', 'استلم الطلب', 'توجّه إلى العميل', 'سلّم الطلب'][stage];
  const legacyCod = o.payment_method === 'cod';
  mount(view, html`
    <div class="card" style="margin-top:1rem"><div class="row between"><b class="num">#${o.code}</b>${statusBadge(o.status)}</div>
      <div class="steps">${[1, 2, 3, 4].map((n) => html`<div class="${n <= stage ? 'on' : ''}"></div>`)}</div>
      <h2>الخطوة ${stage}: ${stepTitle}</h2>
      <div class="row between" style="margin-top:.6rem"><span class="small muted">أجرتك من هذا الطلب</span><b class="orange">${money(o.payout)}</b></div></div>
    <div class="map" id="amap" style="margin-top:.8rem"></div>
    ${stage <= 2 ? html`<div class="card" style="margin-top:.8rem"><div class="row"><span style="font-size:1.6rem">🏪</span><div class="grow"><b>${o.store.name}</b><div class="small muted">${o.store.address}</div></div></div>
      <div class="row" style="margin-top:.7rem"><a class="btn btn-outline grow" target="_blank" rel="noopener" href="${directionsUrl(o.store.lat, o.store.lng)}">🧭 الاتجاهات</a>${o.store.owner_contact ? html`<a class="btn btn-outline grow" href="tel:${o.store.owner_contact}">📞 المتجر</a>` : ''}</div>
      <div class="items" style="margin-top:.7rem;border-top:1px dashed var(--gray-200);padding-top:.6rem">${o.kind === 'errand' ? html`<div class="small"><b>📦 ${o.errand_item}</b>${o.errand_size ? html` <span class="tiny muted">(${{ small: 'صغير', medium: 'متوسط', large: 'كبير' }[o.errand_size]})</span>` : ''}</div>${o.store.pickup_name ? html`<div class="tiny muted">الاستلام من: ${o.store.pickup_name}</div>` : ''}${o.notes ? html`<div class="tiny">📝 ${o.notes}</div>` : ''}` : ''}${o.items.map((i) => html`<div class="small"><b class="num">${i.qty}×</b> ${i.name}</div>`)}</div></div>` : ''}
    ${stage >= 3 ? html`<div class="card" style="margin-top:.8rem"><div class="row"><span style="font-size:1.6rem">🏠</span><div class="grow">${o.recipient_name ? html`<span class="badge orange">🎁 طلب لشخص تاني</span><br><b>المستلم: ${o.recipient_name}</b><div class="tiny muted">طلبه ${o.customer.name}${o.abroad ? ' من خارج السودان' : ''}</div>` : html`<b>${o.customer.name}</b>`}<div class="small muted">${o.address_label} — ${o.address_details}</div>${o.notes ? html`<div class="small">💬 ${o.notes}</div>` : ''}</div></div>
      <div class="row" style="margin-top:.7rem"><a class="btn btn-outline grow" target="_blank" rel="noopener" href="${directionsUrl(o.lat, o.lng)}">🧭 الاتجاهات</a><a class="btn btn-outline grow" href="tel:${o.recipient_phone || o.customer.phone}">📞 ${o.recipient_name ? 'المستلم' : 'العميل'}</a></div></div>` : ''}
    <a class="btn btn-ghost btn-block" style="margin-top:.6rem" href="#/support?order=${o.id}">💬 مشكلة في المهمة؟ تواصل مع الموظفين</a>
    <div class="card ${legacyCod ? 'card-dark' : ''}" style="margin-top:.8rem">${legacyCod ? html`<div class="row between"><span>💵 حصّل من العميل نقداً (طلب بنظام قديم)</span><b style="font-size:1.3rem" class="orange">${money(o.cashToCollect)}</b></div>`
      : html`<div class="row between"><span>💳 العميل يدفع للمتجر مباشرة</span><b class="green">لا تحصّل أي مبلغ</b></div>`}</div>
    <div style="margin:1rem 0">
      ${stage === 1 ? html`<button class="btn btn-primary btn-lg btn-block" data-act="arrived">📍 وصلت إلى المتجر</button>` : ''}
      ${stage === 2 ? (o.status === 'READY_FOR_PICKUP' ? html`<button class="btn btn-primary btn-lg btn-block" data-act="pickup">📦 تأكيد استلام الطلب</button>`
        : html`<div class="alert warn">⏳ المتجر يحضّر الطلب — سيتفعّل زر الاستلام عندما يصبح جاهزاً</div><button class="btn btn-lg btn-block" disabled style="margin-top:.6rem">📦 تأكيد استلام الطلب</button>`) : ''}
      ${stage === 3 ? html`<button class="btn btn-primary btn-lg btn-block" data-act="depart">🛵 بدء التوصيل للعميل</button>` : ''}
      ${stage === 4 ? (o.handoverRequired ? (o.handoverLocked ? html`<div class="alert danger">🔒 تم قفل رمز الاستلام بعد 5 محاولات خاطئة — تواصل مع الإدارة لتأكيد التسليم</div>`
        : html`<button class="btn btn-success btn-lg btn-block" data-act="deliver">📷 امسح باركود ${o.recipient_name ? 'المستلم' : 'العميل'} للتسليم</button>
        <p class="tiny muted center" style="margin-top:.35rem">زر «تم التسليم» بيظهر بعد ما تصوّر الباركود من جوال ${o.recipient_name ? o.recipient_name : 'العميل'}</p>`)
        : html`<button class="btn btn-success btn-lg btn-block" data-act="deliver">✅ تأكيد التسليم</button>`) : ''}
      ${stage >= 3 ? html`<button class="btn btn-ghost btn-block" style="margin-top:.6rem" data-act="fail">⚠️ تعذّر التسليم</button>` : ''}
    </div>`);
  const me = st.me?.profile;
  try { st.amap?.map?.remove?.(); } catch { /* */ }
  showMap($('#amap'), [{ lat: o.store.lat, lng: o.store.lng, emoji: '🏪', label: o.store.name }, { lat: o.lat, lng: o.lng, emoji: '🏠', bg: 'brand', label: 'العميل' }, me?.lat ? { lat: me.lat, lng: me.lng, emoji: '🛵', label: 'موقعي' } : null].filter(Boolean)).then((c) => { st.amap = c; }).catch((e) => console.warn('[map]', e));
  const step = (path, msg) => (el) => busy(el, async () => { await api.post(`/api/courier/orders/${o.id}/${path}`); toast(msg, 'success'); pageActive(); });
  bind({
    arrived: step('arrived', 'تم تأكيد وصولك للمتجر'),
    pickup: step('pickup', 'تم استلام الطلب'),
    depart: step('depart', 'تم إبلاغ العميل أنك في الطريق'),
    deliver: async (el) => {
      // The customer's QR code (or its 4 digits) is the proof the order reached the right person.
      let handover = null;
      if (o.handoverRequired) {
        handover = await scanHandover({ orderCode: o.code, recipient: o.recipient_name || o.customer?.name });
        if (!handover) return;
      }
      const ok = await confirmDialog({ title: handover ? '✅ الرمز مقروء — تم التسليم؟' : 'تأكيد التسليم', message: legacyCod ? `تأكد من استلام ${moneyText(o.cashToCollect)} نقداً من العميل.` : 'تأكد من تسليم الطلب للعميل. لا تستلم أي مبلغ — العميل يدفع للمتجر.', confirmText: 'تم التسليم' });
      if (!ok) return;
      // Orders sent to someone else: a photo at the door is the sender's proof (optional, but asked for).
      let photo = null;
      if (o.recipient_name) {
        const want = await confirmDialog({ title: '📸 صورة التسليم', message: `الطلب مرسَل لـ ${o.recipient_name}. صوّر الطلب عند التسليم (من غير وجه المستلم إلا بإذنه) — الصورة بتوصل للي طلب.`, confirmText: 'التقط صورة', cancelText: 'تخطي' });
        if (want) {
          photo = await new Promise((done) => {
            const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', capture: 'environment' });
            inp.onchange = async () => { try { done(inp.files[0] ? await fileToDataUrl(inp.files[0], { maxDim: 1280, quality: 0.7 }) : null); } catch { done(null); } };
            inp.oncancel = () => done(null);
            inp.click();
          });
        }
      }
      const body = { ...(photo ? { photo } : {}), ...(handover ? { handover: handover.value, via: handover.via } : {}) };
      busy(el, async () => {
        try { await api.post(`/api/courier/orders/${o.id}/deliver`, body); }
        catch (e) {
          if (e.details?.code !== 'FAR_FROM_DROPOFF') { errorToast(e); pageActive(); return; }
          const why = await confirmDialog({ title: '📍 بعيد عن العنوان', message: e.message, confirmText: 'تأكيد التسليم', input: { label: 'السبب', required: true, min: 3 } });
          if (!why) return;
          await api.post(`/api/courier/orders/${o.id}/deliver`, { ...body, farReason: why });
        }
        toast('أحسنت! تم التسليم 🎉', 'success'); location.hash = '#/';
      });
    },
    fail: async () => {
      const reason = await confirmDialog({ title: 'تعذّر التسليم', message: 'سيتم إبلاغ العميل والمتجر والإدارة. أعد الطلب للمتجر حسب تعليمات الإدارة.', confirmText: 'تأكيد', danger: true,
        choices: ['العميل لا يرد على الهاتف', 'العنوان غير صحيح', 'العميل رفض الاستلام', 'ظرف طارئ في الطريق'], input: { label: 'السبب', required: true, min: 3 } });
      if (reason) { try { await api.post(`/api/courier/orders/${o.id}/fail`, { reason }); toast('تم تسجيل تعذّر التسليم'); location.hash = '#/'; } catch (e) { errorToast(e); } }
    },
  });
  const off = api.on((ev, d) => { if (ev === 'order' && d.id === o.id) { if (d.status === 'READY_FOR_PICKUP') { beep(2); toast('الطلب جاهز للاستلام', 'orange'); } if (d.status === 'CANCELLED') toast('تم إلغاء الطلب', 'error'); pageActive(); } });
  routeCtl.signal.addEventListener('abort', off);
}

// ---------------- Wallet ----------------
/** Where today's settlement stands: requested → transferred (confirm or report) → nothing pending. */
function settleCard(w) {
  const open = w.statements.find((s) => s.requested_at && !['settled', 'cancelled'].includes(s.status));
  const paid = w.statements.find((s) => s.status === 'settled' && s.closing_balance > 0 && !s.party_ack_at && !s.party_ack_issue && s.payments.some((p) => p.status === 'verified'));
  const shiftOpen = !!st.me?.shift;
  if (paid) {
    const p = paid.payments.filter((x) => x.status === 'verified').at(-1);
    return html`<div class="card" style="margin-top:1rem;border:2px solid var(--green,#16a34a)"><b>💸 تم تحويل أرباحك</b>
      <div class="small" style="margin:.35rem 0">${money(p.amount)}${p.reference ? html` — رقم العملية <b class="num" dir="ltr">${p.reference}</b>` : ''} · كشف #${paid.id}</div>
      <p class="tiny muted">افتح تطبيق البنك وتأكد إن المبلغ وصل.</p>
      <div class="row" style="margin-top:.5rem"><button class="btn btn-success grow" data-act="gotpay" data-id="${paid.id}">✅ استلمت</button><button class="btn btn-ghost" data-act="nopay" data-id="${paid.id}">⚠️ ما وصلني</button></div></div>`;
  }
  if (open) return html`<div class="card" style="margin-top:1rem;border:2px solid var(--amber,#f59e0b)"><b>⏳ طلبت التسوية — بانتظار التحويل</b>
    <div class="small" style="margin-top:.3rem">${money(Math.abs(open.remaining))} · ${open.orders_count} توصيلة · طلبتها ${fmtDateTime(open.requested_at)}</div>
    <p class="tiny muted" style="margin-top:.3rem">الإدارة اتبلّغت، وأول ما تحوّل بيجيك إشعار برقم العملية.</p></div>`;
  if (w.unstated && !shiftOpen) return html`<div class="card" style="margin-top:1rem"><b>💰 عندك ${w.unstated} توصيلة ما اتسوّت</b>
    <button class="btn btn-primary btn-block" style="margin-top:.5rem" data-act="reqsettle">اطلب التسوية الآن</button></div>`;
  return '';
}
const STMT = { pending_review: ['قيد مراجعة الإدارة', 'amber'], approved: ['معتمد — بانتظار الصرف', 'orange'], partially_settled: ['صُرف جزئياً', 'amber'], settled: ['تم الصرف', 'green'], cancelled: ['ملغي', 'dark'] };
async function pageWallet() {
  header('أرباحي');
  await refreshMe();
  const [w, po] = await Promise.all([api.get('/api/courier/wallet'), api.get('/api/courier/payout')]);
  mount(view, html`
    <div class="card card-dark" style="margin-top:1rem"><div class="small" style="opacity:.85">أرباح مستحقة لك من زول فود</div><div style="font-size:2rem;font-weight:800">${money(w.earnings)}</div>
      <div class="small" style="opacity:.85">أجرتك = ${w.sharePct}% من رسوم التوصيل + الإكرامية كاملة. لما تقفل ورديتك بتطلب التسوية، والإدارة بتحوّل أرباحك لحسابك ويصلك إشعار برقم العملية — ورصيدك يرجع صفر لورديتك الجاية. لو نسيت، التسوية بتتعمل تلقائياً عند إقفال اليوم (1 صباحاً). حقك ما مربوط بتحويلات المتاجر.</div></div>
    ${settleCard(w)}
    <div class="card" style="margin-top:1rem">
      <div class="row between"><b>🏦 حساب استلام أرباحك</b>${po.account ? html`<span class="badge green">مضاف</span>` : html`<span class="badge amber">مطلوب</span>`}</div>
      ${po.account && !st.editPayout ? html`<div class="small" style="margin-top:.4rem">${po.methods[po.method] || ''}: <b class="num">${po.account}</b> · ${po.name}</div><button class="btn btn-sm btn-outline" style="margin-top:.5rem" data-act="editpo">تعديل الحساب</button>`
        : html`<p class="tiny muted" style="margin:.3rem 0 .6rem">أضف الحساب اللي تستلم عليه أرباحك اليومية. تأكد من الرقم والاسم — التحويل يتم لهذا الحساب.</p>
        <form id="pof" class="stack"><div class="field"><label>نوع الحساب</label><select class="input" name="method" required>${Object.entries(po.methods).map(([k, t]) => html`<option value="${k}" ${po.method === k ? 'selected' : ''}>${t}</option>`)}</select></div>
          <div class="field"><label>رقم الحساب</label><input class="input num" name="account" inputmode="numeric" dir="ltr" required minlength="4" maxlength="34" value="${po.account}"></div>
          <div class="field"><label>الاسم كما في البنك</label><input class="input" name="name" required minlength="3" maxlength="60" value="${po.name}"></div>
          ${po.account ? html`<div class="field"><label>كلمة المرور (لتغيير الحساب)</label><input class="input" type="password" name="password" autocomplete="current-password" required><span class="hint">حماية لك: ما في زول يقدر يحوّل أرباحك لحساب تاني بدون كلمة مرورك.</span></div>` : ''}
          <button class="btn btn-primary btn-block">حفظ الحساب</button></form>`}</div>
    ${w.position.cashHeld > 0 ? html`<div class="alert warn" style="margin-top:.8rem">💵 نقد بحوزتك من طلبات بالنظام القديم: ${money(w.position.cashHeld)} — يُسلَّم للإدارة.</div>` : ''}
    <div class="section"><h3>كشوف الأرباح (التسويات)</h3>${w.statements.length ? w.statements.map((s) => html`<div class="card flat" style="margin-top:.5rem"><div class="row between"><b>كشف #${s.id}</b><span class="badge ${(STMT[s.status] || ['', ''])[1]}">${(STMT[s.status] || [s.status])[0]}</span></div>
      <div class="row between small" style="margin-top:.3rem"><span><span class="num">${s.orders_count}</span> توصيلة</span><b>${money(s.closing_balance)}</b></div>
      ${s.requested_at ? html`<div class="tiny muted">🛵 طلبت التسوية ${fmtDateTime(s.requested_at)}</div>` : ''}
      ${s.payments.map((p) => html`<div class="tiny muted">${fmtDateTime(p.recorded_at)} · ${money(p.amount)} · ${p.status === 'verified' ? html`✓ تم التحويل${p.reference ? html` — رقم العملية <b class="num" dir="ltr">${p.reference}</b>` : ''}` : p.status === 'rejected' ? 'مرفوض' : 'قيد التحقق'}</div>`)}
      ${s.party_ack_at ? html`<div class="tiny green">✅ أكدت الاستلام</div>` : s.party_ack_issue ? html`<div class="tiny red">⚠️ بلّغت: ${s.party_ack_issue}</div>` : ''}</div>`) : html`<p class="muted small">لا توجد كشوف بعد${w.unstated ? ` — لديك ${w.unstated} توصيلة بانتظار الكشف القادم` : ''}</p>`}</div>
    <div class="section"><h3>التوصيلات</h3>${w.trips.length ? w.trips.map((t) => html`<div class="card flat" style="margin-top:.5rem"><div class="row between"><b class="num">#${t.code}</b>${t.courier_statement_id ? html`<span class="badge">ضمن كشف #${t.courier_statement_id}</span>` : t.settlement_id ? html`<span class="badge green">مسوّاة (قديم)</span>` : html`<span class="badge amber">بانتظار الكشف</span>`}</div>
      <div class="row between small"><span>${t.store_name} · ${fmtDateTime(t.delivered_at)}</span><b class="green">+${money(t.earning)}</b></div></div>`) : html`<p class="muted small">لا توجد توصيلات بعد</p>`}</div>`);
  bind({
    editpo: () => { st.editPayout = true; pageWallet(); },
    reqsettle: (el) => busy(el, async () => { const r = await api.post('/api/courier/settlement/request'); toast(`✅ طلبت التسوية: ${moneyText(Math.abs(r.statement.closing_balance))}`, 'success'); pageWallet(); }),
    gotpay: (el) => busy(el, async () => { await api.post(`/api/courier/statements/${el.dataset.id}/ack`, { received: true }); toast('شكراً — تم تأكيد الاستلام ✅', 'success'); pageWallet(); }),
    nopay: async (el) => {
      const note = await confirmDialog({ title: '⚠️ التحويل ما وصل؟', message: 'بنبلّغ الإدارة فوراً عشان يراجعوا التحويل.', confirmText: 'إرسال البلاغ', danger: true,
        choices: ['المبلغ ما وصل حسابي', 'المبلغ وصل ناقص', 'وصل لحساب غلط'], input: { label: 'التفاصيل', required: true, min: 3 } });
      if (note) { try { await api.post(`/api/courier/statements/${el.dataset.id}/ack`, { received: false, note }); toast('تم إرسال البلاغ للإدارة', 'success'); pageWallet(); } catch (e) { errorToast(e); } }
    },
  });
  view.querySelector('#pof')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector('button'), async () => { await api.put('/api/courier/payout', { method: f.method.value, account: f.account.value, name: f.name.value, password: f.password?.value || undefined }); st.editPayout = false; toast('تم حفظ حساب الاستلام ✅', 'success'); pageWallet(); });
  });
}

async function pageAccount() {
  await refreshMe();
  const p = st.me.profile;
  header('حسابي');
  const { shifts } = await api.get('/api/courier/shifts');
  mount(view, html`<div class="card" style="margin-top:1rem"><div class="row"><div class="media" style="width:56px;height:56px;border-radius:50%;background:var(--orange)"><span class="emoji" style="font-size:1.6rem">🛵</span></div>
      <div class="grow"><h3>${api.user?.name}</h3><div class="small muted num">${api.user?.phone}</div>${p.rating ? html`<div>${stars(p.rating)} <span class="small num">${p.rating}</span></div>` : ''}</div></div>
    <hr><dl class="small" style="display:grid;grid-template-columns:120px 1fr;gap:.4rem;margin:0"><dt class="muted">المدينة</dt><dd style="margin:0">${st.me.city.name_ar}</dd><dt class="muted">المركبة</dt><dd style="margin:0">${VEHICLE_AR[p.vehicle_type]} ${p.plate}</dd><dt class="muted">الحالة</dt><dd style="margin:0">${approvalBadge(p.approval_status)}</dd></dl></div>
    <div class="card" style="margin-top:1rem">${pushRow()}<p class="hint" style="margin-top:.4rem">تصلك عروض التوصيل كإشعار حتى لو كان التطبيق مغلقاً.</p></div>
    <div class="section"><h3>سجل الورديات</h3>${shifts.length ? shifts.slice(0, 15).map((x) => html`<div class="sum-row small"><span>${fmtDateTime(x.started_at)} ${x.ended_at ? html`← ${fmtDateTime(x.ended_at)}` : html`<span class="badge green">مفتوحة</span>`}</span><span><span class="num">${x.deliveries}</span> · ${money(x.earnings)}</span></div>`) : html`<p class="muted small">لا توجد ورديات</p>`}</div>
    <a class="chat-entry" href="#/support"><span style="font-size:1.5rem">💬</span><div><b>تواصل مع الموظفين</b><small>المهام، الأرباح، التسويات، أو أي مشكلة</small></div><span class="go">ابدأ ←</span></a>
    <button class="btn btn-outline btn-block" style="margin-top:1rem" data-act="pw">🔑 تغيير كلمة المرور</button>
    <button class="btn btn-danger btn-block" style="margin-top:.6rem" data-act="logout">تسجيل الخروج</button>
    <button class="btn btn-ghost btn-block small muted" style="margin-top:.5rem" data-act="delacct">حذف حسابي</button>`);
  wirePushToggle(view, api, 'courier');
  bind({ delacct: async () => { stopTracking(); if (await deleteAccountDialog(api, { roleWord: 'حسابك كمندوب' })) location.hash = '#/login'; }, pw: () => changePasswordDialog(api), logout: async () => { try { if (st.me.shift) await api.post('/api/courier/shift/close'); } catch (e) { errorToast(e); return; } stopTracking(); api.setSession(null); location.hash = '#/login'; } });
}

// ---------------- Support chat with the team (open to pending couriers too) ----------------
async function pageSupport({ query }) {
  if (!api.token) { location.hash = '#/login'; return; }
  if (!st.me) await refreshMe();
  header('💬 تواصل مع الموظفين', 'المهام، الأرباح والتسويات، المستندات، أو أي مشكلة');
  if (st.me.profile.approval_status === 'approved') $('#nav').classList.remove('hidden');
  mount(view, html`${st.me.profile.approval_status !== 'approved' ? html`<a class="btn btn-ghost btn-sm" href="#/" style="margin-top:.6rem">→ رجوع</a>` : ''}<div id="chatbox" style="--chat-offset:${st.me.profile.approval_status === 'approved' ? 215 : 150}px"></div>`);
  renderChat($('#chatbox'), { api, orderId: query.order || null });
}

// ---------------- Onboarding status ----------------
function pageStatus() {
  const p = st.me.profile;
  header('حالة الطلب');
  $('#nav').classList.add('hidden');
  const msg = {
    pending: html`<div class="empty"><div class="big">⏳</div><h3>طلبك قيد المراجعة</h3><p class="small muted" style="margin-top:.4rem">يراجع فريق زول فود مستنداتك. سنرسل لك إشعاراً فور تفعيل حسابك.</p></div>`,
    suspended: html`<div class="empty"><div class="big">⛔</div><h3>حسابك موقوف مؤقتاً</h3><p class="small muted">${p.rejection_reason || ''}</p><p class="small">للاستفسار: <a href="#/support">💬 تواصل مع الموظفين</a>${st.meta.support ? html` أو اتصل <span class="num">${st.meta.support}</span>` : ''}</p></div>`,
    rejected: html`<div class="alert danger" style="margin-top:1rem">✕ تم رفض الطلب: <b>${p.rejection_reason}</b></div><h3 style="margin:1rem 0 .6rem">أعد رفع المستندات</h3>${docsForm(p)}`,
  }[p.approval_status];
  mount(view, html`${msg}<a class="chat-entry" href="#/support"><span style="font-size:1.5rem">💬</span><div><b>تواصل مع الموظفين</b><small>استفسار عن طلبك أو المستندات</small></div><span class="go">ابدأ ←</span></a><button class="btn btn-ghost btn-block" style="margin-top:1rem" data-act="logout">تسجيل الخروج</button>
    <button class="btn btn-ghost btn-block small muted" style="margin-top:.4rem" data-act="delacct">حذف حسابي</button>`);
  bind({ logout: () => { api.setSession(null); location.hash = '#/login'; }, delacct: async () => { if (await deleteAccountDialog(api, { roleWord: 'حسابك كمندوب' })) location.hash = '#/login'; } });
  if (p.approval_status === 'rejected') wireDocs(async (b) => { await api.post('/api/courier/resubmit', b); toast('تم إرسال المستندات', 'success'); await refreshMe(); pageStatus(); });
}

function docsForm(p = {}) {
  return html`<form id="df">
    <div class="field"><label>نوع المركبة</label><select class="input" name="vehicleType" id="veh">${Object.entries(VEHICLE_AR).map(([k, v]) => html`<option value="${k}" ${p.vehicle_type === k ? 'selected' : ''}>${v}</option>`)}</select></div>
    <div class="field" id="plate-f"><label>رقم اللوحة</label><input class="input" name="plate" value="${p.plate || ''}" maxlength="20"></div>
    ${[['idDoc', '🆔 صورة الهوية الوطنية', true], ['licenseDoc', '📄 رخصة القيادة', false], ['photo', '🤳 صورة شخصية واضحة', true]].map(([k, t, req]) => html`
      <div class="doc" style="margin-bottom:.5rem" id="d-${k}"><div class="thumb" id="t-${k}">📷</div><div class="grow"><b>${t}</b> ${req ? html`<span class="badge solid">مطلوب</span>` : html`<span class="badge" id="lic-badge">مطلوب للمركبات</span>`}</div>
        <label class="btn btn-sm btn-outline"><input type="file" accept="image/*${k !== 'photo' ? ',application/pdf' : ''}" class="sr-only" data-f="${k}">رفع</label></div>`)}
    <button class="btn btn-primary btn-lg btn-block" id="dsend" style="margin-top:.6rem">إرسال</button></form>`;
}
function wireDocs(onSubmit, extra = () => ({})) {
  const files = {};
  const sync = () => { const bike = $('#veh').value === 'bicycle'; $('#plate-f').classList.toggle('hidden', bike); $('#d-licenseDoc').classList.toggle('hidden', bike); };
  sync(); $('#veh').addEventListener('change', sync);
  $$('[data-f]').forEach((inp) => inp.addEventListener('change', async () => {
    try {
      files[inp.dataset.f] = await fileToDataUrl(inp.files[0], { allowPdf: inp.dataset.f !== 'photo', maxDim: 1600 });
      $(`#t-${inp.dataset.f}`).innerHTML = files[inp.dataset.f].startsWith('data:image') ? `<img src="${files[inp.dataset.f]}" alt="">` : '📄';
    } catch (e) { errorToast(e); }
  }));
  $('#df').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#dsend'), async () => {
      const b = { ...formData($('#df')), ...extra(), ...files };
      await onSubmit(b);
    });
  });
}

function pageLogin() {
  top.classList.add('hidden'); $('#nav').classList.add('hidden');
  let kicked = ''; try { kicked = sessionStorage.getItem('tw_signed_out_msg') || ''; sessionStorage.removeItem('tw_signed_out_msg'); } catch { /* storage off */ }
  mount(view, html`<div style="padding:1.5rem .25rem">${brand()}<h2 style="margin:1.4rem 0 .3rem">تطبيق المندوب</h2><p class="muted small" style="margin-bottom:1rem">وصّل الطلبات واكسب دخلاً إضافياً</p>
    ${kicked ? html`<div class="alert warn small" id="kicked" style="margin-bottom:1rem">📱 ${kicked}</div>` : ''}
    <p class="muted small" style="margin:-.4rem 0 1rem">🔒 حسابك يشتغل في جهاز واحد بس. الدخول من جهاز جديد يحتاج موافقة الإدارة.</p>
    <form id="lf"><div class="field"><label>رقم الهاتف</label><input class="input" name="phone" dir="ltr" required inputmode="tel"></div><div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required></div>
    <p style="text-align:left;margin:-.4rem 0 .8rem"><a class="small orange bold" href="#" id="forgot">نسيت كلمة المرور؟</a></p>
    <button class="btn btn-primary btn-lg btn-block" id="go">دخول</button></form>
    <p class="small" style="text-align:center;margin-top:1rem">مندوب جديد؟ <a class="orange bold" href="#/register">قدّم الآن</a></p>
    ${st.meta?.demo ? html`<div class="alert info small" style="margin-top:1rem">تجريبي: <span class="num">0933000001</span> / <span class="num">Demo@1234</span></div>` : ''}</div>`);
  $('#forgot').addEventListener('click', (e) => { e.preventDefault(); forgotPasswordDialog(st.meta.support, 'إدارة زول فود'); });
  $('#lf').addEventListener('submit', (e) => { e.preventDefault(); busy($('#go'), async () => {
    try { api.setSession(await api.post('/api/auth/login', { ...formData($('#lf')), portal: 'courier', deviceId: deviceId() })); }
    catch (er) {
      if (er.details?.code === 'DEVICE_PENDING') { $('#kicked')?.remove(); const box = document.createElement('div'); box.className = 'alert warn small'; box.id = 'kicked'; box.style.marginBottom = '1rem'; box.textContent = `📱 ${er.message}`; $('#lf').before(box); return; }
      throw er;
    }
    await boot(true);
  }); });
}

function pageRegister() {
  top.classList.add('hidden'); $('#nav').classList.add('hidden');
  mount(view, html`<div style="padding:1.5rem .25rem">${brand()}<h2 style="margin:1.4rem 0 .3rem">انضم كمندوب توصيل</h2><p class="muted small" style="margin-bottom:1rem">املأ بياناتك وارفع المستندات المطلوبة</p>
    <form id="rf"><div class="field"><label>الاسم الكامل</label><input class="input" name="name" required minlength="2"></div>
      ${phoneOtpField()}
      <div class="field"><label>كلمة المرور (8 أحرف على الأقل)</label><input class="input" type="password" name="password" required minlength="8"></div>
      <div class="field"><label>المدينة</label><select class="input" name="cityId" data-type="number">${st.meta.cities.filter((c) => c.active).map((c) => html`<option value="${c.id}">${c.name_ar}</option>`)}</select></div>
      ${termsField()}</form>
    ${docsForm()}<p class="small" style="text-align:center;margin-top:1rem">لديك حساب؟ <a class="orange bold" href="#/login">دخول</a></p></div>`);
  const otp = wirePhoneOtp($('#rf'), api, 'courier');
  wireDocs(async (b) => {
    const rf = $('#rf'); if (!rf.reportValidity()) throw new Error('يرجى تعبئة البيانات الأساسية');
    b.phoneVerification = otp.require();
    if (!b.idDoc || !b.photo) throw new Error('صورة الهوية والصورة الشخصية مطلوبتان');
    b.acceptTerms = !!b.acceptTerms;
    api.setSession(await api.post('/api/auth/register-courier', { ...b, deviceId: deviceId() }));
    otp.done();
    toast('تم إرسال طلبك بنجاح', 'success'); await boot(true);
  }, () => formData($('#rf')));
}

// ---------------- Boot ----------------
const authed = (fn) => async (ctx) => {
  if (!api.token) { location.hash = '#/login'; return; }
  if (!st.me) await refreshMe();
  if (st.me.profile.approval_status !== 'approved') { pageStatus(); return; }
  $('#nav').classList.remove('hidden');
  await fn(ctx);
};
const router = createRouter([
  ['/', authed(pageHome)], ['/active', authed(pageActive)], ['/wallet', authed(pageWallet)], ['/account', authed(pageAccount)], ['/support', pageSupport], ['/login', pageLogin], ['/register', pageRegister],
], { before: async () => { if (!st.meta) st.meta = await api.cached('/api/meta', 300_000, { persist: true }); }, onRoute: (p) => { routeCtl.abort(); routeCtl = new AbortController(); scrollTo(0, 0); $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === p)); } });

let booted = false;
async function boot(fromAuth = false) {
  st.meta ||= await api.cached('/api/meta', 300_000, { persist: true });
  if (api.token) {
    try {
      await refreshMe();
      const me = (await api.get('/api/me')).user;
      api.setSession({ token: api.token, user: me });
      await enforcePasswordChange(api);
      syncPush(api, 'courier');
    } catch { api.setSession(null); }
  }
  if (!booted) {
    booted = true;
    api.on((ev, d) => {
      if (ev === 'notification') {
        toast(`🔔 ${d.title}`, 'orange');
        if (/تفعيل|إيقاف|رفع/.test(d.title)) { st.me = null; router.run(); }
      }
    });
  }
  if (fromAuth) { if (location.hash === '#/') router.run(); else location.hash = '#/'; return; }
  // Back from WhatsApp after the phone reloaded the app: reopen the sign-up form to finish verification.
  if (!api.token && hasPendingVerification('courier') && location.hash !== '#/register') { location.hash = '#/register'; return; }
  if (!api.token && !['#/login', '#/register'].includes(location.hash)) { location.hash = '#/login'; return; }
  router.run();
}
boot();


if ('serviceWorker' in navigator) navigator.serviceWorker.register('/courier/sw.js', { scope: '/courier/' }).catch(() => {});
