// Customer app — discovery, storefronts, cart, checkout, live tracking, history, account.
import { html, raw, mount, $, $$, money, moneyText, fmtDateTime, toast, errorToast, isSudanPhone, sheet, modal, confirmDialog, formData, busy, fileToDataUrl,
  createRouter, debounce, bindActions, media, logo, statusBadge, stars, brand, VERTICAL_AR, PAYMENT_AR, VEHICLE_AR, orderStageAr, registerSW } from '/shared/ui.js';
import { createApi } from '/shared/api.js';
import { qrSvg } from '/shared/qr.js';
import { seal, ribbon, verifiedInfo, badgeName } from '/shared/verified.js';
import { setTheme, isDark } from '/shared/prefs.js';
import { isEn } from '/shared/i18n.js';
import { trackVisits } from '/shared/visit.js';
import { pickLocation, showMap } from '/shared/map.js';
import { renderChat } from '/shared/chat.js';
import { phoneOtpField, wirePhoneOtp, hasPendingVerification, phoneLoginField, readPhone } from '/shared/otp.js';
import { changePasswordDialog, enforcePasswordChange, forgotPasswordDialog, termsField, pushRow, wirePushToggle, syncPush, deleteAccountDialog } from '/shared/account.js';

const api = createApi('customer');
trackVisits('customer', api);
const view = $('#view');
const top = $('#top');
const state = { meta: null, cityId: Number(localStorage.getItem('tw_city')) || null, addressId: Number(localStorage.getItem('tw_addr')) || null, addresses: [], home: null };
let cleanup = [];
const onLeave = (fn) => cleanup.push(fn);
let routeCtl = new AbortController();
const bind = (root, acts) => bindActions(root, acts, { signal: routeCtl.signal });

// ---------------- Cart (single-store) ----------------
const cart = {
  data: (() => { try { return JSON.parse(localStorage.getItem('tw_cart')) || { storeId: null, items: [] }; } catch { return { storeId: null, items: [] }; } })(),
  save() { localStorage.setItem('tw_cart', JSON.stringify(this.data)); renderCartBar(); },
  count() { return this.data.items.reduce((s, i) => s + i.qty, 0); },
  total() { return this.data.items.reduce((s, i) => s + i.unitPrice * i.qty, 0); },
  qtyOf(productId) { return this.data.items.filter((i) => i.productId === productId).reduce((s, i) => s + i.qty, 0); },
  clear() { this.data = { storeId: null, items: [] }; this.save(); },
  async add(store, line) {
    if (this.data.storeId && this.data.storeId !== store.id && this.data.items.length) {
      const ok = await confirmDialog({ title: 'بدء سلة جديدة؟', message: `سلتك تحتوي على منتجات من "${this.data.storeName}". إضافة هذا المنتج ستفرغ السلة الحالية.`, confirmText: 'إفراغ السلة والإضافة', danger: true });
      if (!ok) return false;
      this.data = { storeId: null, items: [] };
    }
    this.data.storeId = store.id; this.data.storeName = store.name; this.data.vertical = store.vertical; this.data.logo = store.logo;
    const key = `${line.productId}|${[...(line.optionIds || [])].sort().join(',')}|${line.exclusions || ''}|${line.note || ''}`;
    const ex = this.data.items.find((i) => i.key === key);
    if (ex) ex.qty += line.qty; else this.data.items.push({ ...line, key });
    this.save();
    return true;
  },
  setQty(key, qty) {
    const i = this.data.items.find((x) => x.key === key);
    if (!i) return;
    if (qty <= 0) this.data.items = this.data.items.filter((x) => x.key !== key); else i.qty = Math.min(99, qty);
    if (!this.data.items.length) this.data.storeId = null;
    this.save();
  },
  decProduct(productId) {
    const lines = this.data.items.filter((i) => i.productId === productId);
    if (lines.length) this.setQty(lines[lines.length - 1].key, lines[lines.length - 1].qty - 1);
  },
};

function renderCartBar() {
  const el = $('#cartbar');
  const badge = $('#nav-cart-dot');
  if (badge) { badge.textContent = cart.count() || ''; badge.hidden = !cart.count(); }
  // The cart lives in the bottom menu; the big «عرض السلة» bar shows only while shopping inside a store.
  const hide = !location.hash.startsWith('#/store/');
  if (!cart.count() || hide) { el.innerHTML = ''; return; }
  mount(el, html`<button class="cart-bar" data-href="#/cart"><span class="count num">${cart.count()}</span><span class="grow" style="text-align:start">عرض السلة<br><span class="tiny" style="opacity:.85;font-weight:600">${cart.data.storeName}</span></span><span>${money(cart.total())}</span></button>`);
}

// ---------------- Helpers ----------------
const city = () => state.meta?.cities.find((c) => c.id === state.cityId);
// ❤️ favourite stores (ids cached for the session)
const fav = { ids: null };
async function favIds() { if (!api.token) return []; if (!fav.ids) { try { fav.ids = (await api.get('/api/customer/favorites')).ids; } catch { fav.ids = []; } } return fav.ids; }
const currentAddress = () => state.addresses.find((a) => a.id === state.addressId && a.city_id === state.cityId);
const pointQs = () => { const a = currentAddress(); return a ? `&lat=${a.lat}&lng=${a.lng}` : ''; };
const requireLogin = () => { if (!api.token) { sessionStorage.setItem('tw_after_login', location.hash); location.hash = '#/login'; return false; } return true; };

// ---- Install the app (PWA): small button in the top bar, hidden once installed ----
let installPrompt = null;
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canOfferInstall = () => { try { return !isStandalone() && localStorage.getItem('tw_installed') !== '1'; } catch { return !isStandalone(); } };
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => { try { localStorage.setItem('tw_installed', '1'); } catch { /* ignore */ } top.querySelector('.install-btn')?.remove(); toast('تم تثبيت زول فود على جهازك 🎉', 'success'); });
async function installApp() {
  if (installPrompt) {
    installPrompt.prompt();
    const r = await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    if (r?.outcome === 'accepted') top.querySelector('.install-btn')?.remove();
    return;
  }
  const steps = isIOS()
    ? [['1', 'اضغط زر المشاركة', 'المربع الذي فيه سهم ⬆️ أسفل متصفح Safari'], ['2', 'اختر «إضافة إلى الشاشة الرئيسية»', 'مرّر القائمة للأسفل حتى تظهر'], ['3', 'اضغط «إضافة»', 'ستجد أيقونة زول فود على شاشتك مثل أي تطبيق']]
    : [['1', 'افتح قائمة المتصفح', 'النقاط الثلاث ⋮ أعلى الشاشة'], ['2', 'اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»', ''], ['3', 'اضغط «تثبيت»', 'ستجد أيقونة زول فود على شاشتك مثل أي تطبيق']];
  sheet({ title: '📲 تحميل تطبيق زول فود', body: html`<p class="small muted" style="margin-bottom:.8rem">ثبّت زول فود على جوالك: أسرع، يفتح بضغطة، وتوصلك الإشعارات. مجاني وبدون متجر تطبيقات.</p>
    <div class="col">${steps.map(([n, t, d]) => html`<div class="row" style="align-items:flex-start;gap:.7rem"><span class="install-step">${n}</span><div><b>${t}</b>${d ? html`<div class="tiny muted">${d}</div>` : ''}</div></div>`)}</div>` });
}

// ---- Footer (home page): contact on WhatsApp — Sarah routes the customer to the right department ----
function siteFooter() {
  const wa = state.meta?.whatsapp;
  const year = new Date().getFullYear();
  return html`<footer class="site-footer">
    <div class="f-contact">
      <div class="f-txt"><b>للاستفسار أو الشكوى تواصل معنا</b><span>نحوّلك للقسم المختص</span></div>
      ${wa ? html`<a class="wa-btn" href="https://wa.me/${wa}?text=${encodeURIComponent('مرحباً زول فود')}" target="_blank" rel="noopener" aria-label="تواصل معنا عبر واتساب">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5v-8Zm4 3.5a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 8 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 12 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 16 9Z"/></svg><span>واتساب</span></a>`
      : html`<a class="wa-btn" href="tel:${state.meta?.support || ''}">📞 <span>اتصل بنا</span></a>`}
    </div>
    ${(() => { const oc = state.meta?.officeContacts?.[state.cityId]; const tel = oc?.support || oc?.phone; return tel ? html`<div class="f-office">🏢 ${oc.office}: <a href="tel:${tel}" dir="ltr">📞 ${tel}</a>${oc.whatsapp ? html` · <a href="https://wa.me/${oc.whatsapp.replace(/^0/, '249').replace(/[^0-9]/g, '')}" target="_blank" rel="noopener" dir="ltr">💬 ${oc.whatsapp}</a>` : ''}</div>` : ''; })()}
    <div class="f-links"><a href="#/chat">💬 محادثة الموظفين</a>${canOfferInstall() ? html`<a href="#" data-act="install">📲 تحميل التطبيق</a>` : ''}<a href="/merchant/#/register">سجّل متجرك</a><a href="/courier/#/register">انضم كمندوب</a><a href="/merchant/#/promote">أعلن معنا</a><a href="/legal/terms.html">الشروط</a><a href="/legal/privacy.html">الخصوصية</a></div>
    <div class="f-bottom">© ${year} زول فود — جميع الحقوق محفوظة</div>
  </footer>`;
}

function renderTop({ search = true, title = null, back = null } = {}) {
  top.classList.remove('hidden');
  const a = currentAddress();
  mount(top, html`
    ${title ? html`<div class="row between"><div class="row">${back ? html`<button class="icon-btn" ${back === true ? raw('data-back="#/"') : html`data-href="${back}"`} aria-label="رجوع">→</button>` : ''}<h2>${title}</h2></div></div>` : html`
    <a href="#/" class="top-brand" aria-label="زول فود">${brand()}</a>
    <div class="row between">
      <button class="loc-btn grow" data-act="location"><span class="pin">📍</span><span class="grow" style="min-width:0"><div class="t1">التوصيل إلى ▾</div><div class="t2 ellipsis">${a ? `${a.label} — ${a.details}` : (city()?.name_ar || 'تحديد الموقع')}</div></span></button>
      <div class="row">
        ${api.token ? '' : html`<a class="btn btn-sm btn-dark" href="#/login">دخول</a>`}
      </div>
    </div>`}
    ${search ? html`<form class="searchbar" data-search><span>🔍</span><input name="q" placeholder="ابحث عن مطعم، أكلة، دواء أو أي منتج..." autocomplete="off" aria-label="بحث"></form>` : ''}`);
  const f = top.querySelector('[data-search]');
  f?.addEventListener('submit', (e) => { e.preventDefault(); const qv = new FormData(f).get('q').trim(); if (qv) location.hash = `#/search?q=${encodeURIComponent(qv)}`; });
  if (api.token) api.cached('/api/notifications').then((d) => { const dot = $('#nav-acct-dot'); if (dot) { dot.textContent = d.unread || ''; dot.hidden = !d.unread; } }).catch(() => {});
  document.documentElement.style.setProperty('--top-h', `${top.offsetHeight}px`);
}
window.addEventListener('scroll', () => top.classList.toggle('scrolled', scrollY > 4), { passive: true });

// ---- Promotions: label, view/tap counting, and remembering the ad a customer came from (24h) ----
const AD_KEY = 'tw_ad_attr';
const adAttr = () => { try { return JSON.parse(localStorage.getItem(AD_KEY) || '{}'); } catch { return {}; } };
function adCampaignFor(storeId) {
  const x = adAttr()[storeId];
  return x && Date.now() - x.at < 24 * 3600e3 ? x.cid : null;
}
function trackAds(rootEl) {
  let seen; try { seen = new Set(JSON.parse(sessionStorage.getItem('tw_ad_seen') || '[]')); } catch { seen = new Set(); }
  const ids = [...new Set([...rootEl.querySelectorAll('[data-ad]')].map((e) => Number(e.dataset.ad)))].filter((id) => id && !seen.has(id));
  const sps = [...new Set([...rootEl.querySelectorAll('[data-sponsor]')].map((e) => Number(e.dataset.sponsor)))].filter((id) => id && !seen.has(`s${id}`));
  if (!ids.length && !sps.length) return;
  ids.forEach((id) => seen.add(id)); sps.forEach((id) => seen.add(`s${id}`));
  try { sessionStorage.setItem('tw_ad_seen', JSON.stringify([...seen].slice(-200))); } catch { /* private mode */ }
  api.post('/api/ads/track', { impressions: ids, sponsors: sps }).catch(() => {});
}
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-ad]');
  if (el) {
    const cid = Number(el.dataset.ad), sid = Number(el.dataset.store);
    if (cid && sid) { const a = adAttr(); a[sid] = { cid, at: Date.now() }; try { localStorage.setItem(AD_KEY, JSON.stringify(a)); } catch { /* ignore */ } api.post('/api/ads/track', { click: cid }).catch(() => {}); }
  }
  // Install buttons in the page body (account page card, footer link); the top-bar button has its own handler.
  const fv = e.target.closest?.('.st-fav[data-act="fav"]');
  if (fv) {
    e.preventDefault(); e.stopPropagation();
    if (!api.token) { toast('سجّل دخول عشان تحفظ المفضلة', 'info'); location.hash = '#/login'; return; }
    const id = Number(location.hash.match(/#\/store\/(\d+)/)?.[1]);
    const on = fv.textContent.trim() !== '❤️';
    fv.textContent = on ? '❤️' : '🤍';
    api.post(`/api/customer/favorites/${id}`, { on }).then((r) => { fav.ids = r.ids; toast(on ? 'تمت الإضافة للمفضلة ❤️' : 'اتشال من المفضلة', 'success'); }).catch((er) => { fv.textContent = on ? '🤍' : '❤️'; errorToast(er); });
    return;
  }
  if (e.target.closest?.('[data-act="family"]')) { e.preventDefault(); e.stopPropagation(); familyGuide(); return; }
  const inst = e.target.closest?.('button.install-card, .site-footer [data-act="install"]');
  if (inst) { e.preventDefault(); e.stopPropagation(); installApp(); return; }
  const b = e.target.closest?.('[data-act="banner"]');
  if (b) {
    const t = b.dataset.type, v = b.dataset.value;
    if (t === 'store' && v) location.hash = `#/store/${v}`;
    else if (t === 'vertical' && v) location.hash = `#/v/${v}`;
    else if (t === 'search' && v) location.hash = `#/search?q=${encodeURIComponent(v)}`;
    else if (t === 'url' && /^https:\/\//i.test(v)) window.open(v, '_blank', 'noopener');
    if (b.dataset.sponsor) api.post('/api/ads/track', { sponsorClick: Number(b.dataset.sponsor) }).catch(() => {});
  }
  if (e.target.closest?.('[data-act="zv-info"]')) { const s0 = state.store; if (s0) verifiedInfo(s0.name, s0.verifiedSince, s0.vertical); return; }
}, true);

/** «اطلب لأهلك»: how ordering for family in Sudan works, and a start that turns the recipient form on at checkout. */
function familyGuide() {
  const abroad = api.token && !isSudanPhone(api.user?.phone);
  const m = sheet({
    title: '🎁 اطلب لأهلك في السودان',
    body: html`<ol class="small" style="line-height:2;padding-inline-start:1.2rem;margin:0">
      <li>${api.token ? (abroad ? 'حسابك برقم من برة السودان — جاهز ✓' : 'تقدر تطلب لأي شخص من حسابك') : html`سجّل حساب <b>برقم واتسابك</b> (اختار دولتك: السعودية، الإمارات…)`}</li>
      <li>اختار مدينة أهلك، وضيف عنوان بيتهم وحدده على الخريطة</li>
      <li>اختار المطعم أو الصيدلية أو السوبر ماركت وعبّي السلة</li>
      <li>عند الدفع اكتب اسم المستلم ورقمه السوداني، ورسالة لو حبيت 💌</li>
      <li>حوّل المبلغ للمتجر من <b>بنكك</b> أو <b>فوري</b> بالجنيه — وتشوف السعر التقريبي بعملتك</li>
      <li>أرسل لأهلك <b>رابط التتبع</b> من واتساب، والمندوب بيتصل بيهم ويصوّر التسليم ليك 📸</li></ol>
      <p class="tiny muted" style="margin-top:.6rem">على طلبات المغتربين رسوم خدمة بسيطة تظهر قبل التأكيد.</p>`,
    foot: html`${api.token ? html`<button class="btn btn-primary btn-block" data-go>ابدأ الطلب</button>` : html`<a class="btn btn-primary btn-block" href="#/register" data-close>إنشاء حساب</a><a class="btn btn-ghost btn-block" href="#/login" data-close>عندي حساب</a>`}`,
  });
  m.el.querySelector('[data-go]')?.addEventListener('click', () => {
    try { const r = JSON.parse(localStorage.getItem('tw_recipient') || '{}'); localStorage.setItem('tw_recipient', JSON.stringify({ ...r, on: true })); } catch { /* ignore */ }
    m.close(); location.hash = '#/v/restaurant';
  });
}

const adSpaceCard = () => html`<a class="scard ad-space-card" href="/merchant/#/promote"><div class="cover"><span>⭐</span><b>مكان مميز متاح</b><small>أعلن متجرك هنا</small></div><div class="body"><h4>هل عندك متجر؟</h4><div class="meta"><span class="orange bold">اعرض متجرك هنا ←</span></div></div></a>`;

// The customer's choice for store lists: one column («list») or a grid, remembered on this device.
const storeView = () => { try { return localStorage.getItem('tw_store_view') === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } };
function storeCard(s) {
  return html`<a class="scard" href="#/store/${s.id}" ${s.ad ? raw(`data-ad="${Number(s.ad)}" data-store="${Number(s.id)}"`) : ''}>
    ${media(s.cover, { cls: 'cover', emoji: s.logo })}
    ${s.promoText ? html`<span class="badge solid promo">${s.promoText}</span>` : ''}
    ${s.adLabel ? html`<span class="badge adtag ${s.adLabel === 'إعلان' ? '' : 'gold'}">${s.adLabel}</span>` : ''}
    ${!s.open ? html`<div class="closed">${s.closedReason || 'مغلق'}</div>` : ''}
    ${logo(s.logo)}
    <div class="body with-logo">
      <div class="row between"><h4 class="ellipsis grow">${s.name}${s.verified ? seal(15, { title: badgeName(s.vertical) }) : ''}</h4>${s.rating ? html`<span class="small bold">⭐ <span class="num">${s.rating}</span></span>` : html`<span class="badge">جديد</span>`}</div>
      <div class="meta"><span>🕒 <span class="num">${s.etaMinutes}</span> د</span><span>🛵 ${s.deliveryFee ? money(s.deliveryFee) : html`<b class="green">توصيل مجاني</b>`}</span>${s.busy ? html`<span class="badge amber">مزدحم</span>` : ''}</div>
      <div class="meta"><span class="ellipsis">${s.tags.join(' · ')}</span></div>
    </div></a>`;
}

// ---------------- Home ----------------
const QUICK = [['🍲', 'سوداني', 'restaurant'], ['🥣', 'فطور', 'restaurant'], ['🍔', 'برجر', 'restaurant'], ['🌯', 'شاورما', 'restaurant'], ['🍕', 'بيتزا', 'restaurant'],
  ['🍗', 'فرايد تشيكن', 'restaurant'], ['🍖', 'مشويات', 'restaurant'], ['🐟', 'أسماك', 'restaurant'], ['💊', 'صيدلية', 'pharmacy'], ['🛒', 'بقالة', 'supermarket']];
const THEME_BG = { orange: 'grad-orange', black: 'grad-black', sudanese: 'grad-sudanese', fastfood: 'grad-fastfood', pharmacy: 'grad-pharmacy', supermarket: 'grad-supermarket' };

// The home page is one section at a time (owner, Dec 2026): restaurants when the app opens, then pharmacies or
// supermarkets from the tabs — each with only its own stores and its own banners (top and middle).
const SECTIONS = [['restaurant', '🍽️', 'المطاعم', 'مطعم'], ['pharmacy', '💊', 'الصيدليات', 'صيدلية'], ['supermarket', '🛒', 'السوبر ماركت', 'متجر'], ['beauty', '💄', 'صحة وجمال', 'متجر'], ['fashion', '👗', 'الأزياء', 'متجر']];
async function pageHome({ query } = {}) {
  renderTop();
  if (!state.cityId) return chooseCity(true);
  if (query?.s && SECTIONS.some(([k]) => k === query.s)) { if (state.vertical !== query.s) state.audience = null; state.vertical = query.s; }
  const v = state.vertical || 'restaurant';
  if (v === 'fashion' && query && 'a' in query) state.audience = query.a || null;
  const aud = v === 'fashion' ? state.audience : null;
  view.innerHTML = '<div class="skeleton" style="height:46px;margin-top:.6rem;border-radius:16px"></div><div class="skeleton" style="height:150px;margin-top:.8rem"></div><div class="skeleton" style="height:120px;margin-top:1rem"></div>';
  const d = await api.cached(`/api/home?cityId=${state.cityId}&vertical=${v}${aud ? `&audience=${aud}` : ''}${pointQs()}`);
  state.home = d;
  const [, , title, unit] = SECTIONS.find(([k]) => k === v);
  const mid = d.midBanners || [];
  const midSlider = slider('slides2', mid, d.adSpaces?.bannerMid, `بانر في وسط صفحة ${title} — يشوفه كل عميل وهو يتصفّح`, 'mid');
  const featured = d.sections.find((x) => x.key === 'featured');
  const list = d.stores || [];
  const MID_AT = Math.min(4, list.length);
  mount(view, html`
    <nav class="sec-tabs" aria-label="الأقسام">${SECTIONS.map(([k, e, t]) => html`<a href="#/?s=${k}" class="${k === v ? 'active' : ''}" data-sec="${k}"><span>${e}</span>${t}<small class="num">${d.counts[k] || 0}</small></a>`)}</nav>
    ${d.surge ? html`<div class="alert warn small" style="margin-top:.8rem">⚡ ${d.surge.reason} — رسوم التوصيل أعلى بـ <span class="num">${d.surge.pct}%</span> حالياً</div>` : ''}
    ${!d.city.active ? html`<div class="alert warn" style="margin-top:1rem">⏳ خدمة التوصيل غير متاحة حالياً في ${d.city.name_ar}. قريباً جداً! يمكنك اختيار مدينة أخرى.</div>` : ''}
    ${slider('slides', d.banners, d.adSpaces?.banner, `اعرض متجرك لكل عملاء المدينة في أعلى صفحة ${title}`)}
    ${d.audiences ? html`<div class="aud-tabs">${[{ key: '', name: 'الكل', emoji: '🛍️' }, ...d.audiences].map((a) => html`<a href="#/?s=fashion&a=${a.key}" class="${(aud || '') === a.key ? 'active' : ''}"><span>${a.emoji}</span>${a.name}</a>`)}</div>` : ''}
    ${d.tags?.length ? html`<div class="section"><div class="chips">${d.tags.map((t) => html`<a class="chip" href="#/v/${v}?tag=${encodeURIComponent(t)}">${t}</a>`)}</div></div>` : ''}
    <div id="favrow"></div>
    ${featured?.stores.length || d.adSpaces?.featured ? html`<div class="section sponsored"><div class="section-head"><h3>مميز ⭐</h3></div><div class="hscroll">${(featured?.stores || []).map(storeCard)}${d.adSpaces?.featured ? adSpaceCard() : ''}</div></div>` : ''}
    <div class="row between" style="margin:1.1rem 0 .6rem"><div><h3>${aud ? `${title} — ${d.audiences.find((a) => a.key === aud)?.name || ''}` : `كل ${title}`}</h3><span class="small muted"><span class="num">${list.length}</span> ${unit}</span></div>
      <div class="view-toggle" role="group" aria-label="طريقة العرض">
        <button type="button" data-view="list" class="${storeView() === 'list' ? 'active' : ''}" aria-label="عرض قائمة (عمود)" title="قائمة"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/></svg></button>
        <button type="button" data-view="grid" class="${storeView() === 'grid' ? 'active' : ''}" aria-label="عرض شبكة" title="شبكة"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg></button></div></div>
    ${list.length ? html`<div class="slist ${storeView() === 'grid' ? 'as-grid' : ''}">${list.slice(0, MID_AT).map(storeCard)}</div>
      ${midSlider}
      ${list.length > MID_AT ? html`<div class="slist ${storeView() === 'grid' ? 'as-grid' : ''}" style="margin-top:1rem">${list.slice(MID_AT).map(storeCard)}</div>` : ''}`
    : html`${midSlider}${d.city.active ? html`<div class="empty"><div class="big">🏪</div>ما في ${title} في المدينة دي لسه<br><a class="btn btn-sm btn-outline" style="margin-top:.8rem" href="/merchant/#/register">عندك متجر؟ سجّله في زول فود</a></div>` : ''}`}
    ${siteFooter()}
  `);
  view.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => {
    try { localStorage.setItem('tw_store_view', btn.dataset.view); } catch { /* private mode */ }
    view.querySelectorAll('.slist').forEach((x) => x.classList.toggle('as-grid', btn.dataset.view === 'grid'));
    view.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === btn));
  }));
  const act = view.querySelector('.sec-tabs a.active'); // keep the chosen section in view when the tab row scrolls
  if (act) act.parentElement.scrollLeft += act.getBoundingClientRect().left - act.parentElement.getBoundingClientRect().left - (act.parentElement.clientWidth - act.clientWidth) / 2;
  trackAds(view);
  rowArrows(view);
  if (api.token) api.get(`/api/customer/favorites?cityId=${state.cityId}`).then((f) => {
    fav.ids = f.ids;
    const box = $('#favrow');
    const mine = f.stores.filter((x) => !x.vertical || x.vertical === v);
    if (box && mine.length) { mount(box, html`<div class="section"><div class="section-head"><h3>❤️ مفضلتك</h3></div><div class="hscroll">${mine.map(storeCard)}</div></div>`); rowArrows(box); }
  }).catch(() => {});
  rotate('slides', d.banners.length + (d.adSpaces?.banner ? 1 : 0));
  rotate('slides2', mid.length + (d.adSpaces?.bannerMid ? 1 : 0));
}
/** A banner strip: sponsored/own banners, then an «advertise here» slide when places are free. */
function slider(id, list, free, pitch, cls = '') {
  if (!list.length && !free) return '';
  return html`<div class="hero-slider ${cls}"><div class="slides" id="${id}">${list.map((b) => html`
      <div class="slide ${b.image ? 'has-img' : THEME_BG[b.theme]}" style="${b.image ? raw(`background-image:url('${encodeURI(b.image)}')`) : ''}" data-act="banner" data-type="${b.target_type}" data-value="${b.target_value}" ${b.ad ? raw(`data-ad="${Number(b.ad)}" data-store="${Number(b.target_value)}"`) : ''} ${b.sponsor ? raw(`data-sponsor="${Number(b.sponsor)}"`) : ''}>
        ${b.sponsored ? html`<span class="ad-chip">إعلان</span>` : ''}
        <div><h2>${b.title}</h2><p>${b.subtitle}</p></div>
        ${b.target_type === 'url' ? html`<span class="cta">اعرف أكثر ←</span>` : b.target_type !== 'none' ? html`<span class="cta">اطلب الآن ←</span>` : html`<span></span>`}
        ${!b.image && b.emoji ? html`<span class="art">${b.emoji}</span>` : ''}
      </div>`)}${free ? html`<a class="slide ad-space" href="/merchant/#/promote"><div><h2>مساحتك الإعلانية هنا 📣</h2><p>${pitch}</p></div><span class="cta">أعلن معنا ←</span></a>` : ''}</div><div class="dots" data-dots="${id}">${[...list, ...(free ? [1] : [])].map((_, i) => html`<i class="${i === 0 ? 'on' : ''}"></i>`)}</div></div>`;
}
function rotate(id, slideCount) {
  const slides = document.getElementById(id);
  if (!slides || slideCount < 2) return;
  let i = 0;
  const dots = $$(`[data-dots="${id}"] i`);
  const go = (n) => { i = (n + slideCount) % slideCount; const el = slides.children[i]; slides.scrollTo({ left: el.offsetLeft - slides.offsetLeft - (slides.clientWidth - el.clientWidth) / 2, behavior: 'smooth' }); };
  slides.addEventListener('scroll', debounce(() => {
    const center = slides.scrollLeft + slides.clientWidth / 2;
    let best = 0, dist = Infinity;
    [...slides.children].forEach((c, k) => { const dd = Math.abs(c.offsetLeft - slides.offsetLeft + c.clientWidth / 2 - center); if (dd < dist) { dist = dd; best = k; } });
    i = best; dots.forEach((dt, k) => dt.classList.toggle('on', k === best));
  }, 80), { passive: true });
  let paused = false;
  slides.addEventListener('pointerdown', () => { paused = true; setTimeout(() => { paused = false; }, 6000); });
  const t = setInterval(() => {
    const r = slides.getBoundingClientRect(); // only rotate while on screen
    if (!paused && document.visibilityState === 'visible' && r.bottom > 0 && r.top < innerHeight) go(i + 1);
  }, id === 'slides' ? 4500 : 5200);
  onLeave(() => clearInterval(t));
}

// ---------------- Vertical listing ----------------
async function pageVertical({ params, query }) {
  if (!state.cityId) return chooseCity(true); // opened from a shared link before choosing a city
  renderTop();
  const v = params.vertical;
  if (SECTIONS.some(([k]) => k === v) && !query.tag && !query.section && !query.sort && !query.free) { location.replace(`#/?s=${v}`); return; }
  const titles = { restaurant: 'المطاعم 🍽️', pharmacy: 'الصيدليات 💊', supermarket: 'السوبر ماركت 🛒', beauty: 'صحة وجمال 💄', fashion: 'الأزياء 👗', all: 'كل المتاجر' };
  const sort = query.sort || 'recommended';
  const tags = v === 'restaurant' ? ['سوداني', 'فطور', 'وجبات سريعة', 'برجر', 'شاورما', 'بيتزا', 'مشويات', 'أسماك', 'فرايد تشيكن'] : [];
  const base = `#/v/${v}`;
  view.innerHTML = '<div class="skeleton" style="height:150px;margin-top:1rem"></div>';
  let stores;
  if (query.section && state.home) stores = state.home.sections.find((s) => s.key === query.section)?.stores || [];
  else stores = (await api.cached(`/api/stores?cityId=${state.cityId}${v !== 'all' ? `&vertical=${v}` : ''}${query.tag ? `&tag=${encodeURIComponent(query.tag)}` : ''}&sort=${sort}${query.free ? '&free=1' : ''}${pointQs()}`)).stores;
  const qs = (o) => '?' + new URLSearchParams(Object.fromEntries(Object.entries({ tag: query.tag, sort, free: query.free, ...o }).filter(([, x]) => x))).toString();
  mount(view, html`
    <div class="row between" style="margin:.9rem 0 .6rem"><div><h2>${query.section ? state.home?.sections.find((s) => s.key === query.section)?.title : titles[v]}</h2><span class="small muted"><span class="num">${stores.length}</span> متجر</span></div>
      <div class="view-toggle" role="group" aria-label="طريقة العرض">
        <button type="button" data-view="list" class="${storeView() === 'list' ? 'active' : ''}" aria-label="عرض قائمة (عمود)" title="قائمة"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/></svg></button>
        <button type="button" data-view="grid" class="${storeView() === 'grid' ? 'active' : ''}" aria-label="عرض شبكة" title="شبكة"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg></button></div></div>
    ${!query.section ? html`
      ${tags.length ? html`<div class="chips" style="margin-bottom:.55rem"><a class="chip ${!query.tag ? 'active' : ''}" href="${base}${qs({ tag: '' })}">الكل</a>${tags.map((t) => html`<a class="chip ${query.tag === t ? 'active' : ''}" href="${base}${qs({ tag: t })}">${t}</a>`)}</div>` : ''}
      <div class="chips" style="margin-bottom:1rem">${[['recommended', 'المقترح'], ['eta', 'الأسرع'], ['rating', 'الأعلى تقييماً'], ['distance', 'الأقرب'], ['fee', 'أقل رسوم']].map(([k, t]) => html`<a class="chip orange ${sort === k ? 'active' : ''}" href="${base}${qs({ sort: k })}">${t}</a>`)}<a class="chip orange ${query.free ? 'active' : ''}" href="${base}${qs({ free: query.free ? '' : '1' })}">🎁 توصيل مجاني</a></div>` : ''}
    <div class="slist ${storeView() === 'grid' ? 'as-grid' : ''}" id="slist">${stores.length ? stores.map(storeCard) : html`<div class="empty"><div class="big">🔎</div>لا توجد متاجر مطابقة</div>`}</div>`);
  view.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('tw_store_view', b.dataset.view); } catch { /* private mode */ }
    $('#slist')?.classList.toggle('as-grid', b.dataset.view === 'grid');
    view.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  trackAds(view);
}

// ---------------- Search ----------------
async function pageSearch({ query }) {
  renderTop();
  const input = top.querySelector('input[name=q]');
  if (input) { input.value = query.q || ''; if (!query.q) input.focus(); }
  if (!query.q) {
    mount(view, html`<div class="section"><h3 style="margin-bottom:.6rem">عمليات بحث شائعة</h3><div class="chips" style="flex-wrap:wrap">${['فول', 'كسرة', 'عصيدة', 'شية', 'قراصة', 'برجر', 'شاورما', 'بيتزا', 'بنادول', 'حليب', 'مانجو', 'أرز'].map((t) => html`<a class="chip" href="#/search?q=${encodeURIComponent(t)}">${t}</a>`)}</div></div>`);
    return;
  }
  view.innerHTML = '<div class="center"><div class="spinner"></div></div>';
  let d;
  if (!state.cityId) return chooseCity(true);
  try { d = await api.cached(`/api/search?cityId=${state.cityId}&q=${encodeURIComponent(query.q)}${pointQs()}`); } catch (e) { mount(view, html`<div class="empty">${e.message}</div>`); return; }
  mount(view, html`
    <div class="section"><h3>المتاجر (<span class="num">${d.stores.length}</span>)</h3>
      ${d.stores.length ? html`<div class="hscroll" style="margin-top:.6rem">${d.stores.map(storeCard)}</div>` : html`<p class="muted small" style="margin-top:.4rem">لا توجد متاجر مطابقة</p>`}</div>
    <div class="section"><h3>المنتجات والأطباق (<span class="num">${d.products.length}</span>)</h3>
      ${d.products.map((p) => html`<a class="prod-row ${p.in_stock ? '' : 'oos'}" href="#/store/${p.store_id}?p=${p.id}">
        <div class="grow"><h4>${p.name}</h4><div class="small muted">${p.store_name} · ${VERTICAL_AR[p.vertical]}</div><div class="bold orange" style="margin-top:.3rem">${money(p.price)} ${p.unit_label ? html`<span class="tiny muted">/ ${p.unit_label}</span>` : ''}</div>${!p.in_stock ? html`<span class="badge red">نفدت الكمية</span>` : ''}</div>
        ${media(p.image, { emoji: '🛍️' })}</a>`)}
      ${!d.products.length ? html`<p class="muted small" style="margin-top:.4rem">لا توجد منتجات مطابقة</p>` : ''}</div>`);
}

// ---------------- Store ----------------
async function pageStore({ params, query }) {
  top.classList.add('hidden');
  document.documentElement.style.setProperty('--top-h', '0px');
  view.innerHTML = '<div class="skeleton" style="height:190px;margin:0 -1rem"></div>';
  const [d] = await Promise.all([api.cached(`/api/stores/${params.id}?x=1${pointQs()}`), favIds()]);
  const s = d.store;
  state.store = s; // the verified ribbon explains itself from here
  const byCat = d.categories.map((c) => ({ ...c, products: d.products.filter((p) => p.category_id === c.id) })).filter((c) => c.products.length);
  const uncategorized = d.products.filter((p) => !d.categories.some((c) => c.id === p.category_id));
  if (uncategorized.length) byCat.push({ id: 0, name: 'أخرى', products: uncategorized });
  const productsById = Object.fromEntries(d.products.map((p) => [p.id, p]));

  const actionFor = (p) => {
    if (!p.in_stock || !s.open) return '';
    const q = cart.data.storeId === s.id ? cart.qtyOf(p.id) : 0;
    if (p.modifierGroups.length) return html`<button class="add-btn" data-act="open" data-id="${p.id}" aria-label="إضافة">+</button>`;
    return q ? html`<div class="stepper" data-pid="${p.id}"><button data-act="inc" data-id="${p.id}" aria-label="زيادة">+</button><span class="num">${q}</span><button data-act="dec" data-id="${p.id}" aria-label="إنقاص">−</button></div>`
      : html`<button class="add-btn" data-act="inc" data-id="${p.id}" aria-label="إضافة">+</button>`;
  };
  const productHtml = (p) => {
    const price = html`<span class="bold">${money(p.price)}</span>${p.unit_label ? html` <span class="tiny muted">/ ${p.unit_label}</span>` : ''}`;
    const flags = html`${p.requires_rx ? html`<span class="badge red">℞ يتطلب وصفة</span>` : ''}${!p.in_stock ? html`<span class="badge red">نفدت الكمية</span>` : ''}${p.featured ? html`<span class="badge orange">مميز</span>` : ''}${p.stock_qty !== null && p.stock_qty > 0 && p.stock_qty <= 5 ? html`<span class="badge amber">متبقي ${p.stock_qty}</span>` : ''}`;
    if (['supermarket', 'beauty', 'fashion'].includes(s.vertical)) {
      return html`<div class="pcard ${p.in_stock ? '' : 'oos'}" id="p-${p.id}" data-name="${p.name}">${media(p.image, { emoji: { beauty: '💄', fashion: '👕' }[s.vertical] || '🛒' })}<div class="act" data-slot="${p.id}">${actionFor(p)}</div>
        <div class="small bold" style="line-height:1.35;margin-top:.2rem">${p.name}</div><div class="small">${price}</div><div class="row wrap">${flags}</div></div>`;
    }
    return html`<div class="prod-row ${p.in_stock ? '' : 'oos'}" id="p-${p.id}" data-name="${p.name}" data-act="${p.in_stock && s.open ? 'open' : 'na'}" data-id="${p.id}">
      <div class="grow"><h4>${p.name}</h4><p class="small muted" style="margin:.2rem 0 .35rem">${p.description}</p><div>${price}</div><div class="row wrap" style="margin-top:.3rem">${flags}</div></div>
      <div style="position:relative">${media(p.image, { emoji: s.vertical === 'pharmacy' ? '💊' : '🍽️' })}<div style="position:absolute;bottom:-8px;inset-inline-end:-4px" data-slot="${p.id}">${actionFor(p)}</div></div></div>`;
  };

  mount(view, html`
    <div class="st-cover">${media(s.cover, { emoji: s.logo })}<button class="icon-btn st-back" data-back="#/" aria-label="رجوع">→</button><button class="icon-btn st-fav" data-act="fav" aria-label="المفضلة">${(fav.ids || []).includes(s.id) ? '❤️' : '🤍'}</button></div>
    <div class="st-head">
      ${logo(s.logo)}
      <div class="row between" style="margin-top:.5rem"><h1 style="font-size:1.35rem">${s.name}</h1>${s.open ? (s.busy ? html`<span class="badge amber">مزدحم — قد يتأخر الطلب</span>` : html`<span class="badge green">مفتوح</span>`) : html`<span class="badge red">مغلق</span>`}</div>
      ${s.verified ? ribbon(s.vertical) : ''}
      <p class="small muted">${s.description}</p>
      ${s.promoText ? html`<div class="alert info" style="margin-top:.6rem">🏷️ ${s.promoText}</div>` : ''}
      ${!s.open ? html`<div class="alert danger" style="margin-top:.6rem">⛔ ${s.closedReason}. يمكنك تصفح القائمة والطلب لاحقاً.</div>` : ''}
      ${s.week ? html`<details style="margin-top:.5rem"><summary class="small muted" style="cursor:pointer">🕒 ساعات العمل ${s.week[s.today]?.hours ? html`اليوم ${s.week[s.today].hours.from === s.week[s.today].hours.to ? html`<span class="num">24</span> ساعة` : html`من <span class="num">${s.week[s.today].hours.from}</span> إلى <span class="num">${s.week[s.today].hours.to}</span>`}` : 'اليوم: مغلق'}</summary>
        <div class="card flat" style="margin-top:.4rem">${s.week.map((w, i) => html`<div class="sum-row small ${i === s.today ? 'bold' : ''}"><span>${w.day}</span><span>${!w.hours ? html`<span class="red">مغلق</span>` : w.hours.from === w.hours.to ? html`<span class="num">24</span> ساعة` : html`من <span class="num">${w.hours.from}</span> إلى <span class="num">${w.hours.to}</span>`}</span></div>`)}</div></details>` : ''}
      <div class="metrics">
        <div><b>⭐ <span class="num">${s.rating ?? '—'}</span></b><span>${s.ratingCount} تقييم</span></div>
        <div><b class="num">${s.etaMinutes}</b><span>دقيقة</span></div>
        <div><b>${s.deliveryFee ? html`<span class="num">${s.deliveryFee.toLocaleString('en-US')}</span>` : html`<span class="green">مجاني</span>`}</b><span>التوصيل</span></div>
        <div><b class="num">${s.minOrder.toLocaleString('en-US')}</b><span>الحد الأدنى</span></div>
      </div>
      <div class="searchbar"><span>🔍</span><input id="in-store" placeholder="ابحث في ${s.name}..." aria-label="بحث داخل المتجر"></div>
    </div>
    <div class="cat-tabs"><div class="chips" id="cat-chips">${byCat.map((c, i) => html`<button class="chip ${i === 0 ? 'active' : ''}" data-act="cat" data-id="${c.id}">${c.name}</button>`)}</div></div>
    <div id="menu">${byCat.map((c) => html`<section class="section" id="cat-${c.id}" data-cat="${c.id}"><h3 style="margin-bottom:.4rem">${c.name}</h3>
      ${['supermarket', 'beauty', 'fashion'].includes(s.vertical) ? html`<div class="prod-grid">${c.products.map(productHtml)}</div>` : c.products.map(productHtml)}</section>`)}</div>
    ${d.reviews.length ? html`<div class="section"><h3>آراء العملاء</h3>${d.reviews.map((r) => html`<div class="card flat" style="margin-top:.5rem"><div class="row between"><b class="small">${r.name}</b>${stars(r.rating)}</div>${r.comment ? html`<p class="small muted">${r.comment}</p>` : ''}</div>`)}</div>` : ''}
  `);

  const refreshSlot = (pid) => { const slot = view.querySelector(`[data-slot="${pid}"]`); if (slot) slot.innerHTML = String(actionFor(productsById[pid])); };
  bind(view, {
    na: (el) => { const p = productsById[el.dataset.id]; toast(!s.open ? `${s.closedReason || 'المتجر مغلق حالياً'} — يمكنك الطلب عندما يفتح` : (p && !p.in_stock ? 'هذا الصنف غير متوفر حالياً' : 'غير متاح الآن')); },
    open: (el) => { const p = productsById[el.dataset.id]; if (p) openProductSheet(s, p, () => refreshSlot(p.id)); },
    inc: async (el) => {
      const p = productsById[el.dataset.id];
      if (p.stock_qty !== null && cart.qtyOf(p.id) + 1 > p.stock_qty) return toast(`الكمية المتوفرة ${p.stock_qty} فقط`, 'error');
      if (await cart.add(s, { productId: p.id, name: p.name, qty: 1, unitPrice: p.price, optionIds: [], modifiers: [], image: p.image })) refreshSlot(p.id);
    },
    dec: (el) => { cart.decProduct(Number(el.dataset.id)); refreshSlot(Number(el.dataset.id)); },
    cat: (el) => { const sec = $(`#cat-${el.dataset.id}`); if (sec) scrollTo({ top: sec.offsetTop - 120, behavior: 'smooth' }); },
  });
  // highlight active category while scrolling
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) $$('#cat-chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.id === en.target.dataset.cat));
  }, { rootMargin: '-140px 0px -60% 0px' });
  $$('#menu section').forEach((sec) => io.observe(sec));
  onLeave(() => io.disconnect());
  $('#in-store').addEventListener('input', debounce((e) => {
    const t = e.target.value.trim();
    $$('#menu [data-name]').forEach((el) => el.classList.toggle('hidden', !!t && !el.dataset.name.includes(t)));
    $$('#menu section').forEach((sec) => sec.classList.toggle('hidden', !!t && !sec.querySelector('[data-name]:not(.hidden)')));
  }, 150));
  if (query.p && productsById[query.p]) {
    const el = $(`#p-${query.p}`);
    if (el) setTimeout(() => { scrollTo({ top: el.getBoundingClientRect().top + scrollY - 140, behavior: 'smooth' }); el.style.background = 'var(--orange-50)'; }, 200);
    if (productsById[query.p].modifierGroups.length && productsById[query.p].in_stock && s.open) openProductSheet(s, productsById[query.p], () => refreshSlot(Number(query.p)));
  }
}

function openProductSheet(store, p, onAdded) {
  let qty = 1;
  const sh = sheet({
    body: html`
      ${media(p.image, { emoji: store.logo, cls: '' })}
      <style>.sheet-panel .modal-body > .media:first-child{height:190px;border-radius:18px}</style>
      <h2 style="margin-top:.8rem">${p.name}</h2><p class="muted small">${p.description}</p><div class="bold orange" style="margin:.4rem 0">${money(p.price)}</div>
      <form id="pf">
        ${p.modifierGroups.map((g) => html`<div class="section"><div class="row between"><h4>${g.name}</h4><span class="badge ${g.min_select ? 'solid' : ''}">${g.min_select ? 'مطلوب' : `اختياري${g.max_select > 1 ? ` · حتى ${g.max_select}` : ''}`}</span></div>
          ${g.options.map((o, i) => html`<label class="opt"><input type="${g.max_select === 1 ? 'radio' : 'checkbox'}" name="g${g.id}" value="${o.id}" data-price="${o.price_delta}" ${g.min_select && g.max_select === 1 && i === 0 ? 'checked' : ''}><span class="grow">${o.name}</span>${o.price_delta ? html`<span class="small bold">+${money(o.price_delta)}</span>` : html`<span class="tiny muted">مجاناً</span>`}</label>`)}
          <div class="error-text hidden" data-err="${g.id}">يرجى اختيار ${g.min_select} على الأقل</div></div>`)}
        ${store.vertical === 'restaurant' ? html`<div class="field section"><label>بدون (استثناءات)</label><input class="input" name="exclusions" placeholder="مثال: بدون بصل، بدون شطة" maxlength="200"></div>` : ''}
        <div class="field"><label>${store.vertical === 'restaurant' ? 'ملاحظات للمطبخ' : 'ملاحظة'}</label><input class="input" name="note" placeholder="اختياري" maxlength="200"></div>
      </form>`,
    foot: html`<div class="stepper light"><button data-q="1" aria-label="زيادة">+</button><span class="num" id="pq">1</span><button data-q="-1" aria-label="إنقاص">−</button></div><button class="btn btn-primary btn-lg grow" id="padd">إضافة <span id="ptotal"></span></button>`,
  });
  const form = sh.el.querySelector('#pf');
  const selected = () => p.modifierGroups.flatMap((g) => [...form.querySelectorAll(`[name=g${g.id}]:checked`)].map((i) => ({ g, o: g.options.find((o) => o.id === Number(i.value)) })));
  const update = () => {
    for (const g of p.modifierGroups) {
      const checked = form.querySelectorAll(`[name=g${g.id}]:checked`);
      if (g.max_select > 1) form.querySelectorAll(`[name=g${g.id}]`).forEach((i) => { i.disabled = !i.checked && checked.length >= g.max_select; });
    }
    const unit = p.price + selected().reduce((a, x) => a + x.o.price_delta, 0);
    sh.el.querySelector('#ptotal').innerHTML = String(money(unit * qty));
    sh.el.querySelector('#pq').textContent = qty;
    return unit;
  };
  form.addEventListener('change', update);
  sh.el.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => { qty = Math.max(1, Math.min(99, qty + Number(b.dataset.q))); update(); }));
  update();
  sh.el.querySelector('#padd').addEventListener('click', async () => {
    let bad = false;
    for (const g of p.modifierGroups) {
      const n = form.querySelectorAll(`[name=g${g.id}]:checked`).length;
      const err = form.querySelector(`[data-err="${g.id}"]`);
      err.classList.toggle('hidden', n >= g.min_select);
      if (n < g.min_select) bad = true;
    }
    if (bad) return;
    if (p.stock_qty !== null && cart.qtyOf(p.id) + qty > p.stock_qty) return toast(`الكمية المتوفرة ${p.stock_qty} فقط`, 'error');
    const sel = selected();
    const fd = formData(form);
    const ok = await cart.add(store, { productId: p.id, name: p.name, qty, unitPrice: update(), optionIds: sel.map((x) => x.o.id), modifiers: sel.map((x) => x.o.name), exclusions: fd.exclusions || '', note: fd.note || '', image: p.image });
    if (ok) { sh.close(); toast('تمت الإضافة إلى السلة ✓', 'success'); onAdded?.(); }
  });
}

// ---------------- Cart ----------------
function pageCart() {
  renderTop({ search: false, title: 'السلة', back: true });
  const c = cart.data;
  if (!c.items.length) {
    mount(view, html`<div class="empty"><div class="big">🛒</div><h3>سلتك فارغة</h3><p class="muted small" style="margin:.4rem 0 1rem">ابدأ بإضافة أطباقك المفضلة</p><a class="btn btn-primary" href="#/">تصفح المتاجر</a></div>`);
    return;
  }
  mount(view, html`
    <a class="card flat row" href="#/store/${c.storeId}" style="margin-top:.8rem">${logo(c.logo)}<style>.card .logo{width:44px;height:44px;border-radius:12px}</style><div class="grow"><b>${c.storeName}</b><div class="tiny muted">${VERTICAL_AR[c.vertical]} · أضف المزيد ←</div></div></a>
    <div class="section">${c.items.map((i) => html`<div class="prod-row" style="cursor:default">
      <div class="grow"><h4>${i.name}</h4>${i.modifiers?.length ? html`<div class="tiny muted">${i.modifiers.join('، ')}</div>` : ''}${i.exclusions ? html`<div class="tiny red">🚫 ${i.exclusions}</div>` : ''}${i.note ? html`<div class="tiny muted">📝 ${i.note}</div>` : ''}
        <div class="row between" style="margin-top:.4rem"><b>${money(i.unitPrice * i.qty)}</b><div class="stepper"><button data-act="q" data-key="${i.key}" data-d="1">+</button><span class="num">${i.qty}</span><button data-act="q" data-key="${i.key}" data-d="-1">${i.qty === 1 ? '🗑' : '−'}</button></div></div></div>
      ${media(i.image, { emoji: '🛍️' })}</div>`)}</div>
    <div class="card flat"><div class="sum-row"><span>المجموع الفرعي</span><b>${money(cart.total())}</b></div><p class="tiny muted">رسوم التوصيل والخدمة والخصومات تُحسب في الخطوة التالية</p></div>
    <div class="row" style="margin-top:1rem"><button class="btn btn-ghost" data-act="clear">إفراغ السلة</button><a class="btn btn-primary btn-lg grow" href="#/checkout">متابعة الدفع · ${money(cart.total())}</a></div>`);
  bind(view, {
    q: (el) => { const it = cart.data.items.find((x) => x.key === el.dataset.key); cart.setQty(el.dataset.key, it.qty + Number(el.dataset.d)); pageCart(); },
    clear: async () => { if (await confirmDialog({ title: 'إفراغ السلة', message: 'هل تريد حذف جميع المنتجات؟', confirmText: 'إفراغ', danger: true })) { cart.clear(); pageCart(); } },
  });
}

// ---------------- Checkout ----------------
async function loadAddresses() {
  if (!api.token) { state.addresses = []; return; }
  state.addresses = (await api.cached('/api/customer/addresses', 60_000, { persist: true })).addresses;
  if (!currentAddress()) {
    const a = state.addresses.find((x) => x.city_id === state.cityId);
    state.addressId = a?.id || null;
    if (a) localStorage.setItem('tw_addr', a.id);
  }
}

async function addressForm(existing = null) {
  const c = state.meta.cities.find((x) => x.id === (existing?.city_id || state.cityId)) || state.meta.cities[0];
  return new Promise((resolve) => {
    let saved = null;
    let coords = existing ? { lat: existing.lat, lng: existing.lng } : null;
    // Saved details are «address from the map — what the customer added»; split them back for editing.
    const [oldMap, ...oldExtra] = String(existing?.details || '').split(' — ');
    const m = modal({
      title: existing ? 'تعديل العنوان' : 'عنوان جديد',
      body: html`<form id="af">
        <div class="field"><label>المدينة</label><select class="input" name="cityId" data-type="number">${state.meta.cities.filter((x) => x.active).map((x) => html`<option value="${x.id}" ${x.id === c.id ? 'selected' : ''}>${x.name_ar}</option>`)}</select></div>
        <button type="button" class="btn ${coords ? 'btn-outline' : 'btn-primary'} btn-block btn-lg" id="af-map">📍 ${coords ? 'تعديل الموقع على الخريطة' : 'حدد موقعك على الخريطة'}</button>
        <span class="hint" id="af-coords"></span>
        <div class="field" style="margin-top:.7rem"><label>العنوان</label><input class="input" name="area" maxlength="160" required placeholder="بيتكتب تلقائياً من الخريطة — أو اكتب الحي والشارع" value="${existing ? (oldExtra.length ? oldMap : existing.details) : ''}"></div>
        <div class="field"><label>تفاصيل للمندوب</label><input class="input" name="extra" maxlength="120" placeholder="مثلاً: عمارة 12، الطابق التاني، البوابة الخضراء" value="${oldExtra.join(' — ')}"></div>
        <div class="field"><label>اسم العنوان</label><div class="chips">${['البيت', 'العمل', 'الأهل'].map((l) => html`<button type="button" class="chip" data-label="${l}">${l}</button>`)}</div><input class="input" name="label" required maxlength="40" value="${existing?.label || 'البيت'}" style="margin-top:.4rem"></div>
      </form>`,
      foot: html`<button class="btn btn-primary" id="af-save">حفظ العنوان</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      onClose: () => resolve(saved),
    });
    const f = m.el.querySelector('#af');
    const showC = () => { m.el.querySelector('#af-coords').textContent = coords ? '✓ تم تحديد الموقع على الخريطة' : 'حدّد الموقع عشان المندوب يوصل بالضبط'; };
    showC();
    m.el.querySelectorAll('[data-label]').forEach((b) => b.addEventListener('click', () => { f.label.value = b.dataset.label; }));
    f.cityId.addEventListener('change', () => { coords = null; showC(); });
    const pick = async () => {
      const city = state.meta.cities.find((x) => x.id === Number(f.cityId.value)) || c;
      const r = await pickLocation({ ...(coords || { lat: city.lat, lng: city.lng }), cityId: city.id, title: 'حدد موقع العنوان' });
      if (!r) return;
      coords = { lat: r.lat, lng: r.lng };
      if (r.address) f.area.value = r.address;
      m.el.querySelector('#af-map').textContent = '📍 تعديل الموقع على الخريطة';
      m.el.querySelector('#af-map').classList.replace('btn-primary', 'btn-outline');
      showC();
      if (!f.extra.value) f.extra.focus();
    };
    m.el.querySelector('#af-map').addEventListener('click', pick);
    m.el.querySelector('#af-save').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (!coords) { await pick(); if (!coords) throw new Error('حدد الموقع على الخريطة'); }
      if (!f.reportValidity()) return;
      const fd = formData(f);
      const details = [fd.area.trim(), fd.extra.trim()].filter(Boolean).join(' — ');
      if (details.length < 3) throw new Error('اكتب العنوان');
      const b = { label: fd.label, cityId: fd.cityId, details, ...coords };
      const r = existing ? await api.put(`/api/customer/addresses/${existing.id}`, b) : await api.post('/api/customer/addresses', b);
      saved = r.address; m.close();
    }));
  });
}

async function pageCheckout() {
  renderTop({ search: false, title: 'إتمام الطلب', back: '#/cart' });
  if (!requireLogin()) return;
  if (!cart.data.items.length) { location.hash = '#/cart'; return; }
  await loadAddresses();
  const st = { promo: sessionStorage.getItem('tw_promo') || '', tip: 0, pay: 'direct_store', rx: null, quote: null, error: null, receipt: null, payWith: 'transfer' };
  // «اطلب لأهلك»: a customer with a number outside Sudan always orders for someone in Sudan.
  const abroad = !isSudanPhone(api.user?.phone);
  let lastRc = {}; try { lastRc = JSON.parse(localStorage.getItem('tw_recipient') || '{}'); } catch { /* none */ }
  st.forOther = abroad || !!lastRc.on;
  const [L, W] = await Promise.all([api.get('/api/customer/loyalty').catch(() => null), api.get('/api/customer/wallet').catch(() => null)]);
  const walletOn = !!W?.config?.enabled;
  if (walletOn && W.balance > 0) st.payWith = 'wallet';
  st.usePoints = !!(L?.enabled && L.balance >= L.minRedeem);
  const items = () => cart.data.items.map((i) => ({ productId: i.productId, qty: i.qty, optionIds: i.optionIds, exclusions: i.exclusions, note: i.note }));
  const vertical = cart.data.vertical;
  const storeInfo = await api.get(`/api/stores/${cart.data.storeId}`).then((d) => d.store).catch(() => ({ cityId: state.cityId, paymentInfo: '' }));
  const sc = storeInfo.cityId;
  const eligible = () => state.addresses.filter((a) => a.city_id === sc);
  if (!eligible().some((a) => a.id === state.addressId)) state.addressId = eligible()[0]?.id || null;

  mount(view, html`
    <div class="section"><div class="section-head"><h3>📍 عنوان التوصيل</h3><button class="btn btn-sm btn-outline" data-act="addaddr">+ عنوان جديد</button></div><div id="addr"></div></div>
    ${L?.enabled && L.balance >= L.minRedeem ? html`<div class="section"><label class="card flat row" style="gap:.6rem;cursor:pointer;border-color:var(--orange)"><input type="checkbox" id="usepts" ${st.usePoints ? 'checked' : ''}><span class="grow">⭐ استخدم نقاطي — عندك <b class="num">${L.balance}</b> نقطة (حتى <b>${money(L.balance * L.pointValue)}</b> خصم على التوصيل)</span></label></div>` : ''}
    <div class="section"><h3 style="margin-bottom:.5rem">🎁 ${abroad ? 'الطلب لأهلك في السودان' : 'الطلب لشخص تاني؟'}</h3><div class="card flat col">
      ${abroad ? html`<p class="small muted">رقمك من خارج السودان، فاكتب بيانات الشخص اللي بيستلم الطلب. المندوب بيتصل بيه عند الوصول، وإنت بتتابع الطلب لحظة بلحظة وتشوف صورة التسليم.</p>`
        : html`<label class="check"><input type="checkbox" id="forother" ${st.forOther ? 'checked' : ''}> الطلب هدية أو لشخص تاني (أهلك، صاحبك…)</label>`}
      <div id="rcbox" class="col" ${st.forOther ? '' : 'hidden'}>
        <div class="grid grid-2 stack-sm"><div class="field"><label>اسم المستلم</label><input class="input" id="rcname" maxlength="60" value="${lastRc.name || ''}" placeholder="مثلاً: الحاجة آمنة"></div>
        <div class="field"><label>رقم جوال المستلم (سوداني)</label><input class="input num" id="rcphone" dir="ltr" inputmode="tel" maxlength="15" value="${lastRc.phone || ''}" placeholder="09xxxxxxxx"></div></div>
        <div class="field"><label>رسالة مع الطلب (اختياري)</label><input class="input" id="rcnote" maxlength="200" placeholder="مثلاً: كل سنة وإنتي طيبة يا أمي 🧡"></div>
        <p class="tiny muted">العنوان فوق لازم يكون عنوان المستلم — ضيف «عنوان جديد» وحدّد بيته على الخريطة.</p></div></div></div>
    <div class="section"><h3 style="margin-bottom:.5rem">💳 طريقة الدفع</h3>
      ${walletOn && storeInfo.bank ? html`<div class="col" style="gap:.5rem;margin-bottom:.6rem">
        <label class="pay-opt"><input type="radio" name="paywith" value="wallet" ${st.payWith === 'wallet' ? 'checked' : ''}><span class="grow"><b>💳 من محفظتي</b><div class="tiny muted">رصيدك <b class="num">${moneyText(W.balance)}</b> — بدون تحويل ولا إيصال</div></span><a class="small orange bold" href="#/wallet">شحن</a></label>
        <label class="pay-opt"><input type="radio" name="paywith" value="transfer" ${st.payWith === 'transfer' ? 'checked' : ''}><span class="grow"><b>🏦 تحويل بنكي للمتجر</b><div class="tiny muted">تحوّل للمتجر وترفق الإيصال</div></span></label></div>` : ''}
      ${storeInfo.bank ? html`<div class="card flat" id="transferBox" style="border-color:var(--orange)" ${st.payWith === 'wallet' ? 'hidden' : ''}>
        <p class="small" style="margin-bottom:.6rem"><b>1.</b> حوّل <b class="orange" id="payamt">المبلغ الإجمالي</b> للحساب ده:</p>
        <dl class="kv"><dt>البنك</dt><dd>${storeInfo.bank.name}</dd>
          <dt>رقم الحساب</dt><dd><span class="row" style="gap:.4rem;justify-content:flex-start"><b class="num" dir="ltr" style="font-size:1.1rem">${storeInfo.bank.accountNo}</b><button type="button" class="btn btn-sm btn-ghost" data-act="copyacc">📋 نسخ</button></span></dd>
          <dt>اسم المستلم</dt><dd><b>${storeInfo.bank.accountName}</b></dd></dl>
        <p class="tiny muted" style="margin:.3rem 0 .7rem">تأكد إن الاسم الظاهر ليك في التطبيق البنكي وقت التحويل هو نفس الاسم ده.${storeInfo.paymentInfo ? ` ${storeInfo.paymentInfo}` : ''}</p>
        <p class="small" style="margin-bottom:.4rem"><b>2.</b> اكتب رقم العملية من الإيصال:</p>
        <input class="input num" id="payref" dir="ltr" inputmode="numeric" placeholder="رقم العملية" maxlength="40" required>
        <p class="small" style="margin:.7rem 0 .4rem"><b>3.</b> أرفق صورة الإيصال (لقطة شاشة من التطبيق البنكي):</p>
        <label class="btn btn-outline btn-block"><input type="file" accept="image/*,application/pdf" id="rcptfile" class="sr-only">📷 إرفاق صورة الإيصال</label><div id="rcptprev" style="margin-top:.5rem"></div>
        <p class="tiny muted" style="margin-top:.6rem">المتجر بيراجع وصول المبلغ لحسابه، وبعدها يبدأ التحضير ويطلب المندوب. زول فود والمندوب ما بيستلموا أي مبلغ. الدفع عند الاستلام غير متاح حالياً.</p>
      </div>` : html`<div class="alert warn">هذا المتجر لم يضف حساب استلام الدفع بعد، فلا يمكن الطلب منه حالياً. جرّب متجراً آخر.</div>`}</div>
    ${vertical === 'pharmacy' ? html`<div class="section"><h3 style="margin-bottom:.5rem">℞ الوصفة الطبية</h3><div class="card flat col"><p class="small muted" id="rx-hint">إرفاق الوصفة اختياري إلا إذا كانت السلة تحتوي على أدوية تتطلب وصفة.</p>
      <label class="btn btn-outline"><input type="file" accept="image/*" id="rxfile" class="sr-only">📷 إرفاق صورة الوصفة</label><div id="rxprev"></div>
      <textarea class="input" id="pnote" placeholder="ملاحظة للصيدلي (اختياري): الحساسية، البديل المقبول..." maxlength="300"></textarea></div></div>` : ''}
    <div class="section"><h3 style="margin-bottom:.5rem">🏷️ كود الخصم</h3><div class="row"><input class="input grow" id="promo" dir="ltr" placeholder="WELCOME" value="${st.promo}" style="text-transform:uppercase"><button class="btn btn-dark" data-act="promo">تطبيق</button></div><div id="promo-msg" class="small" style="margin-top:.3rem"></div></div>
    <div class="section"><h3 style="margin-bottom:.5rem">💝 إكرامية للمندوب</h3><div class="chips">${[0, 500, 1000, 2000].map((t) => html`<button class="chip orange ${t === 0 ? 'active' : ''}" data-act="tip" data-v="${t}">${t ? moneyText(t) : 'بدون'}</button>`)}</div></div>
    <div class="section"><h3 style="margin-bottom:.5rem">📝 تعليمات التوصيل</h3><textarea class="input" id="notes" placeholder="مثال: الباب الأخضر، اتصل عند الوصول" maxlength="300"></textarea></div>
    <div class="section card" id="summary"></div>
    <button class="btn btn-primary btn-lg btn-block" id="place" disabled>تأكيد الطلب</button><div style="height:1rem"></div>`);

  const renderAddr = () => {
    const el = $('#addr');
    const list = eligible();
    if (!list.length) { mount(el, html`<div class="alert warn">أضف عنواناً في مدينة المتجر لإتمام الطلب</div>`); return; }
    mount(el, html`<div class="col">${list.map((a) => html`<label class="pay-opt"><input type="radio" name="addr" value="${a.id}" ${a.id === state.addressId ? 'checked' : ''}><span class="grow"><b>${a.label}</b><div class="tiny muted">${a.details}</div></span></label>`)}</div>`);
    el.querySelectorAll('[name=addr]').forEach((r) => r.addEventListener('change', () => { state.addressId = Number(r.value); localStorage.setItem('tw_addr', r.value); refresh(); }));
  };
  const renderSummary = () => {
    const q = st.quote;
    const el = $('#summary');
    if (st.error) { mount(el, html`<div class="alert danger">⚠️ ${st.error}</div>`); $('#place').disabled = true; return; }
    if (!q) { mount(el, html`<div class="center" style="padding:1rem"><div class="spinner"></div></div>`); return; }
    mount(el, html`<h3 style="margin-bottom:.5rem">ملخص الطلب</h3>
      ${q.lines.map((l) => html`<div class="sum-row small"><span><span class="num">${l.qty}</span>× ${l.name}${l.modifiers.length ? html` <span class="muted">(${l.modifiers.map((m) => m.name).join('، ')})</span>` : ''}</span><span>${money(l.lineTotal)}</span></div>`)}
      <hr><div class="sum-row"><span>المجموع الفرعي</span><span>${money(q.subtotal)}</span></div>
      <div class="sum-row"><span>رسوم التوصيل <span class="tiny muted">(<span class="num">${q.distanceKm}</span> كم)</span></span><span>${q.deliveryFee ? money(q.deliveryFee) : html`<b class="green">مجاني</b>`}</span></div>
      ${q.surge && q.deliveryFee ? html`<div class="tiny" style="margin:-.2rem 0 .3rem;color:var(--amber)">⚡ تشمل زيادة <span class="num">${q.surge.pct}%</span> — ${q.surge.reason}</div>` : ''}
      ${q.serviceFee - (q.abroadFee || 0) ? html`<div class="sum-row"><span>رسوم الخدمة</span><span>${money(q.serviceFee - (q.abroadFee || 0))}</span></div>` : ''}
      ${q.abroadFee ? html`<div class="sum-row"><span>🎁 رسوم خدمة طلبات المغتربين</span><span>${money(q.abroadFee)}</span></div>` : ''}
      ${q.tip ? html`<div class="sum-row"><span>إكرامية المندوب</span><span>${money(q.tip)}</span></div>` : ''}
      ${q.discount - (q.pointsDiscount || 0) ? html`<div class="sum-row green"><span>الخصم (${q.promoCode})</span><span>−${money(q.discount - (q.pointsDiscount || 0))}</span></div>` : ''}
      ${q.pointsDiscount ? html`<div class="sum-row green"><span>⭐ خصم النقاط (<span class="num">${q.pointsUsed}</span> نقطة)</span><span>−${money(q.pointsDiscount)}</span></div>` : ''}
      <div class="sum-row total"><span>الإجمالي${st.payWith === 'wallet' ? ' (من محفظتك)' : ' (يُدفع للمتجر)'}</span><span class="orange">${money(q.total)}</span></div>
      ${q.fx ? html`<div class="sum-row small"><span class="muted">تقريباً بعملتك</span><b>≈ <span class="num">${q.fx.amount.toLocaleString('en-US')}</span> ${q.fx.label}</b></div><p class="tiny muted">السعر التقريبي حسب سعر الصرف المرجعي — التحويل للمتجر بالجنيه السوداني.</p>` : ''}
      <p class="tiny muted" style="margin-top:.4rem">⏱️ الوصول المتوقع خلال <span class="num">${q.etaMinutes}</span> دقيقة${q.busy ? ' — المتجر مزدحم حالياً' : ''}</p>`);
    const pm = $('#promo-msg');
    if (st.promo) mount(pm, q.promoError ? html`<span class="red">✗ ${q.promoError}</span>` : q.promoCode ? html`<span class="green">✓ تم تطبيق الكود — وفّرت ${moneyText(q.discount)}</span>` : '');
    if (q.requiresRx) { const h = $('#rx-hint'); if (h) { h.textContent = '⚠️ السلة تحتوي على أدوية تتطلب وصفة طبية — إرفاق الوصفة إلزامي.'; h.className = 'small red bold'; } }
    if ($('#payamt')) mount($('#payamt'), money(q.total));
    $('#place').disabled = !storeInfo.bank;
    const low = st.payWith === 'wallet' && W && W.balance < q.total;
    if (low) $('#place').disabled = true;
    $('#place').innerHTML = String(st.payWith === 'wallet' ? (low ? html`رصيد المحفظة ما بيكفي (${money(W.balance)}) — اشحن أو حوّل للمتجر` : html`ادفع من محفظتي · ${money(q.total)}`) : html`حوّلت المبلغ — تأكيد الطلب · ${money(q.total)}`);
  };
  const refresh = debounce(async () => {
    st.quote = null; st.error = null; renderSummary();
    if (!state.addressId) { st.error = 'يرجى اختيار عنوان التوصيل'; renderSummary(); return; }
    try {
      st.quote = (await api.post('/api/customer/quote', { storeId: cart.data.storeId, items: items(), addressId: state.addressId, promoCode: st.promo || null, tip: st.tip, paymentMethod: st.pay, forOther: st.forOther, usePoints: st.usePoints })).quote;
    } catch (e) {
      st.error = e.message;
      if (e.details?.issues) st.error += ' — يرجى تعديل السلة';
    }
    renderSummary();
  }, 200);
  renderAddr(); refresh();

  $('#forother')?.addEventListener('change', (e) => { st.forOther = e.target.checked; $('#rcbox').hidden = !st.forOther; refresh(); });
  view.querySelectorAll('[name=paywith]').forEach((r) => r.addEventListener('change', () => { st.payWith = r.value; const tb = $('#transferBox'); if (tb) tb.hidden = st.payWith === 'wallet'; renderSummary(); }));
  $('#usepts')?.addEventListener('change', (e) => { st.usePoints = e.target.checked; refresh(); });
  $('#rcptfile')?.addEventListener('change', async (e) => {
    try {
      const f = e.target.files[0]; if (!f) return;
      st.receipt = await fileToDataUrl(f, { allowPdf: true, maxDim: 1280, quality: 0.72 });
      mount($('#rcptprev'), /^data:application\/pdf/.test(st.receipt) ? html`<span class="green small bold">✓ تم إرفاق الإيصال (PDF)</span>`
        : html`<div class="row"><img src="${st.receipt}" alt="الإيصال" style="width:70px;height:70px;object-fit:cover;border-radius:10px"><span class="green small bold">✓ تم إرفاق الإيصال</span></div>`);
    } catch (err) { st.receipt = null; $('#rcptprev').innerHTML = ''; errorToast(err); }
  });
  $('#rxfile')?.addEventListener('change', async (e) => {
    try {
      const dataUrl = await fileToDataUrl(e.target.files[0]);
      $('#rxprev').innerHTML = '<div class="spinner"></div>';
      st.rx = (await api.post('/api/customer/prescriptions', { dataUrl })).fileName;
      mount($('#rxprev'), html`<div class="row"><img src="${dataUrl}" alt="الوصفة" style="width:70px;height:70px;object-fit:cover;border-radius:10px"><span class="green small bold">✓ تم رفع الوصفة</span></div>`);
    } catch (err) { $('#rxprev').innerHTML = ''; errorToast(err); }
  });
  bind(view, {
    addaddr: async () => { const a = await addressForm(); if (a) { await loadAddresses(); state.addressId = a.id; localStorage.setItem('tw_addr', a.id); renderAddr(); refresh(); } },
    copyacc: async () => { try { await navigator.clipboard.writeText(storeInfo.bank.accountNo); toast('تم نسخ رقم الحساب', 'success'); } catch { toast('انسخ الرقم يدوياً'); } },
    promo: () => { st.promo = $('#promo').value.trim().toUpperCase(); sessionStorage.setItem('tw_promo', st.promo); refresh(); },
    tip: (el) => { st.tip = Number(el.dataset.v); view.querySelectorAll('[data-act=tip]').forEach((b) => b.classList.toggle('active', b === el)); refresh(); },
  });
  $('#place').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (st.quote?.requiresRx && !st.rx) throw new Error('يرجى إرفاق صورة الوصفة الطبية');
    const byWallet = st.payWith === 'wallet';
    const ref = byWallet ? '' : $('#payref')?.value.trim() || '';
    if (!byWallet && ref.length < 4) { $('#payref')?.focus(); throw new Error('اكتب رقم عملية التحويل من الإيصال'); }
    if (!byWallet && !st.receipt) throw new Error('أرفق صورة إيصال التحويل');
    let recipient;
    if (st.forOther) {
      recipient = { name: $('#rcname').value.trim(), phone: $('#rcphone').value.replace(/[\s-]/g, ''), note: $('#rcnote').value.trim() || undefined };
      if (recipient.name.length < 2) { $('#rcname').focus(); throw new Error('اكتب اسم المستلم'); }
      if (!isSudanPhone(recipient.phone)) { $('#rcphone').focus(); throw new Error('اكتب رقم جوال سوداني للمستلم (09… أو 01…)'); }
    }
    try { localStorage.setItem('tw_recipient', JSON.stringify(st.forOther ? { on: !abroad, name: recipient.name, phone: recipient.phone } : {})); } catch { /* ignore */ }
    let waitNote = 0;
    const d = await api.postReliably('/api/customer/orders', {
      ...(recipient ? { recipient } : {}),
      storeId: cart.data.storeId, items: items(), addressId: state.addressId, promoCode: st.quote?.promoCode || null, tip: st.tip, paymentMethod: st.pay, usePoints: st.usePoints,
      ...(byWallet ? { payWith: 'wallet' } : { paymentRef: ref, receiptDataUrl: st.receipt }), ...(adCampaignFor(cart.data.storeId) ? { adCampaignId: adCampaignFor(cart.data.storeId) } : {}), notes: $('#notes').value.trim(), rxFile: st.rx, pharmacistNote: $('#pnote')?.value.trim() || '',
    }, { onWait: (msg) => { if (Date.now() - waitNote > 20000) { waitNote = Date.now(); toast(msg, 'info'); } } });
    cart.clear(); sessionStorage.removeItem('tw_promo');
    toast('تم إرسال طلبك بنجاح 🎉', 'success');
    window.zolSound?.();
    location.hash = `#/order/${d.order.id}`;
  }));
}

// ---------------- Orders ----------------
async function pageOrders() {
  renderTop({ search: false, title: 'طلباتي' });
  if (!requireLogin()) return;
  view.innerHTML = '<div class="center"><div class="spinner"></div></div>';
  const { orders } = await api.get('/api/customer/orders');
  const active = orders.filter((o) => !['DELIVERED', 'CANCELLED', 'REJECTED'].includes(o.status));
  const past = orders.filter((o) => !active.includes(o));
  const card = (o) => html`<a class="card flat row" href="#/order/${o.id}" style="margin-top:.6rem">${logo(o.logo)}<style>.card .logo{width:48px;height:48px;border-radius:12px}</style>
    <div class="grow"><div class="row between"><b>${o.store_name}</b>${statusBadge(o.status)}</div><div class="tiny muted"><span class="num">${o.code}</span> · ${fmtDateTime(o.created_at)}</div>
    <div class="row between small" style="margin-top:.2rem"><span><span class="num">${o.item_count}</span> صنف</span><b>${money(o.total)}</b></div></div></a>`;
  mount(view, html`
    ${active.length ? html`<div class="section"><h3>الطلبات الحالية</h3>${active.map(card)}</div>` : ''}
    <div class="section"><h3>الطلبات السابقة</h3>${past.length ? past.map(card) : html`<div class="empty"><div class="big">🧾</div>لا توجد طلبات سابقة</div>`}</div>`);
}

const TRACK_STEPS = [
  ['PLACED', 'تم استلام طلبك', 'المتجر بيراجع وصول التحويل'], ['PREPARING', 'المتجر يجهّز طلبك', ''], ['READY_FOR_PICKUP', 'الطلب جاهز', 'بانتظار استلام المندوب'],
  ['PICKED_UP', 'المندوب استلم الطلب', ''], ['ON_THE_WAY', 'في الطريق إليك', ''], ['DELIVERED', 'تم التوصيل', 'بالهناء والشفاء!'],
];
const ERRAND_STEPS = [
  ['PLACED', 'تم طلب المشوار', 'زول فود بتراجع وصول التحويل'], ['READY_FOR_PICKUP', 'تأكد الدفع', 'بنبحث عن أقرب مندوب'],
  ['PICKED_UP', 'المندوب استلم الغرض', ''], ['ON_THE_WAY', 'في الطريق للتسليم', ''], ['DELIVERED', 'تم التسليم', '📦 وصل بالسلامة'],
];

// Live "mm:ss" since the customer's transfer (corrected for the server clock).
setInterval(() => document.querySelectorAll('[data-elapsed]').forEach((el) => {
  const t = Math.max(0, Math.floor((Date.now() - Number(el.dataset.skew || 0) - Date.parse(el.dataset.elapsed)) / 1000));
  el.textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}), 1000);

/** A paid order that will not be delivered: give the account to refund to, then confirm the money came back. */
function refundCard(r) {
  const sg = r.suggest || {};
  return html`<div class="card" style="margin-top:.8rem;border:2px solid var(--orange)"><div class="row between wrap"><b>💸 استرداد مبلغك</b><b class="orange">${money(r.amount)}</b></div>
    <div class="small" style="margin:.3rem 0"><span class="badge amber">${r.statusAr}</span></div>
    ${r.status === 'awaiting_account' || r.status === 'due' ? html`<p class="tiny muted">${r.status === 'due' ? html`المتجر عنده مهلة لحد ${fmtDateTime(r.dueAt.replace(' ', 'T') + 'Z')} يرجّع المبلغ كامل. لو تأخر، زول فود بترجّعه ليك. تقدر تعدّل الحساب:` : 'أدخل الحساب اللي داير المبلغ يرجع ليه — بعدها المتجر عنده مهلة يرجّعه ويرفع الإيصال.'}</p>
      <form id="refacc" class="stack" onsubmit="return false">
        <div class="field"><label>البنك</label><select class="input" name="bank">${['بنكك', 'فوري'].map((b) => html`<option ${(r.bank || sg.bank) === b ? 'selected' : ''}>${b}</option>`)}</select></div>
        <div class="field"><label>رقم الحساب</label><input class="input num" name="accountNo" dir="ltr" required minlength="6" maxlength="30" pattern="[0-9 ]+" value="${r.accountNo || sg.accountNo || ''}"></div>
        <div class="field"><label>اسم صاحب الحساب</label><input class="input" name="accountName" required minlength="5" maxlength="80" value="${r.accountName || sg.accountName || ''}"></div>
        <button class="btn btn-primary btn-sm" data-act="refacc">${r.status === 'due' ? 'تحديث الحساب' : 'إرسال الحساب'}</button></form>` : ''}
    ${r.status === 'sent' || r.status === 'paid_by_zol' ? html`<p class="small">${r.status === 'sent' ? 'المتجر' : 'زول فود'} حوّل ليك — رقم العملية <b class="num">${r.storeRef || r.zolRef}</b>. اتأكد من حسابك:</p>
      ${r.status === 'sent' ? html`<div class="row wrap" style="gap:.4rem"><button class="btn btn-success btn-sm" data-act="refok">✓ وصلني</button><button class="btn btn-outline btn-sm" data-act="refno">ما وصلني</button></div>` : ''}` : ''}
    ${r.status === 'customer_not_received' || r.status === 'store_not_received' ? html`<p class="tiny muted">الإدارة بتراجع الحالة وحنبلّغك. ${r.status === 'store_not_received' ? 'لو متأكد إنك حوّلت، قدّم شكوى ومعاك إيصالك.' : ''}</p>` : ''}
    ${r.status === 'confirmed' ? html`<p class="small green">وصلك المبلغ ✓</p>` : ''}</div>`;
}

async function pageOrder({ params }) {
  renderTop({ search: false, title: 'تتبع الطلب', back: '#/orders' });
  if (!requireLogin()) return;
  let mapCtl = null;
  const load = async () => {
    const { order: o } = await api.get(`/api/customer/orders/${params.id}`);
    const STEPS = o.kind === 'errand' ? ERRAND_STEPS : TRACK_STEPS;
    const idx = STEPS.findIndex(([s]) => s === o.status);
    const failed = ['CANCELLED', 'REJECTED', 'DELIVERY_FAILED'].includes(o.status);
    const isErr = o.kind === 'errand';
    const rated = isErr || o.reviews.some((r) => r.target_type === 'store');
    const eta = o.prep_minutes ? Math.max(0, Math.round((new Date(o.accepted_at).getTime() + (o.prep_minutes + o.distance_km * 2.4 + 5) * 60e3 - Date.now()) / 60e3)) : null;
    mount(view, html`
      <div class="track-hero">
        <div class="tiny" style="opacity:.7">طلب رقم <span class="num">${o.code}</span></div>
        <h2 style="margin:.3rem 0">${failed ? ({ REJECTED: 'تعذر على المتجر قبول طلبك', DELIVERY_FAILED: 'تعذّر توصيل الطلب', CANCELLED: 'تم إلغاء الطلب' }[o.status]) : o.status === 'READY_FOR_PICKUP' ? orderStageAr(o) : isErr && o.status === 'PLACED' ? 'بانتظار تأكيد تحويلك' : STEPS[idx]?.[1]}</h2>
        <p class="small" style="opacity:.85;max-width:70%">${failed ? (o.reject_reason || o.cancel_reason || o.failure_reason || '') : o.status === 'DELIVERED' ? 'بالهناء والشفاء! 🧡' : isErr && o.status === 'PLACED' ? 'فريق زول فود بيطابق تحويلك مع الحساب — عادة خلال دقائق، وبعدها نرسل أقرب مندوب' : eta !== null ? `الوصول المتوقع خلال ${eta} دقيقة تقريباً` : 'سنخبرك فور قبول المتجر'}</p>
        ${failed && o.payment_status === 'confirmed' && !o.refund ? html`<p class="small" style="color:var(--gold-soft);margin-top:.4rem">دفعت للمتجر مسبقاً؟ تواصل مع الدعم لمتابعة الاسترداد مع المتجر</p>` : ''}
        ${!failed ? html`<div class="progress" style="margin-top:.9rem;background:rgba(255,255,255,.15)"><i style="width:${((idx + 1) / STEPS.length) * 100}%"></i></div>` : ''}
      </div>
      ${o.refund ? refundCard(o.refund) : ''}
      ${o.courier && !failed && o.status !== 'DELIVERED' ? html`<div class="card row" style="margin-top:.8rem"><div class="media" style="width:48px;height:48px;border-radius:50%"><span class="emoji" style="font-size:1.6rem">🛵</span></div>
        <div class="grow"><b>${o.courier.name}</b><div class="tiny muted">${VEHICLE_AR[o.courier.vehicle_type]} · ${o.courier.plate || ''} ${o.courier.rating ? html`· ⭐ <span class="num">${o.courier.rating}</span>` : ''}</div></div>
        <a class="btn btn-primary btn-sm" href="tel:${o.courier.phone}">📞 اتصال</a></div>` : ''}
      ${o.recipient_name ? html`<div class="card" style="margin-top:.8rem;border:1.5px solid var(--orange)">
        <div class="row between" style="gap:.5rem"><div><b>🎁 الطلب لـ ${o.recipient_name}</b><div class="tiny muted" style="margin-top:.15rem">📞 <span class="num" dir="ltr">${o.recipient_phone}</span></div></div>
        ${o.track_token ? html`<button class="btn btn-primary btn-sm" data-act="sharetrack">📤 أرسل رابط التتبع</button>` : ''}</div>
        ${o.gift_note ? html`<p class="small" style="margin-top:.4rem">💌 ${o.gift_note}</p>` : ''}
        ${o.proof_photo ? html`<p class="small bold" style="margin-top:.6rem">📸 صورة التسليم</p><img src="${o.proof_photo}" alt="صورة التسليم" style="width:100%;border-radius:12px;margin-top:.3rem" loading="lazy">` : o.status === 'DELIVERED' ? '' : html`<p class="tiny muted" style="margin-top:.4rem">أرسل الرابط لـ ${o.recipient_name} عشان يتابع الطلب. المندوب بيتصل بيه عند الوصول، وبيصوّر التسليم ليك.</p>`}</div>` : ''}
      ${o.handover ? (o.handover.forRecipient ? html`<div class="card handover-card" style="margin-top:.8rem"><b>🔐 رمز الاستلام: <span class="num" dir="ltr">${o.handover.code}</span></b>
        <p class="small muted" style="margin:.3rem 0 0">الباركود بيظهر لـ ${o.recipient_name} في رابط التتبع. المندوب ما بيقدر يأكد التسليم إلا لما يصوّر الباركود من جوالهم (أو ياخد الرمز ده منهم).</p>
        <p class="handover-warn">⚠️ أرسل الرمز لـ ${o.recipient_name} فقط، ووصّيهم ما يعطوه للمندوب إلا بعد ما يستلموا الطلب في يدهم.</p>
        ${o.track_token ? html`<button class="btn btn-primary btn-sm" style="margin-top:.5rem" data-act="sharetrack">📤 أرسل رابط التتبع لـ ${o.recipient_name}</button>` : ''}</div>`
        : html`<div class="card handover-card" style="margin-top:.8rem"><b>🔐 رمز الاستلام</b>
        <p class="tiny muted" style="margin:.2rem 0 0">لما يصل المندوب، اعرض له الباركود ده يصوّره — بعدها بس بيقدر يأكد التسليم.</p>
        <div class="qr">${raw(qrSvg(o.handover.qr, { size: 240 }))}</div>
        <div class="handover-digits num">${o.handover.code}</div>
        ${o.handover.locked ? html`<p class="handover-warn">🔒 تم قفل الرمز بعد محاولات خاطئة — تواصل مع الدعم</p>` : html`<p class="handover-warn">⚠️ لا تعطِ المندوب الرمز ولا تخليه يصوّر الباركود إلا بعد ما تستلم الطلب في يدك.</p>`}</div>`) : ''}
      ${o.payment_wait ? html`<div class="card pay-wait" style="margin-top:.8rem;border:1.5px solid var(--amber)">
        <div class="row between" style="gap:.6rem;align-items:center"><b>⏳ المتجر بيتحقق من وصول تحويلك</b><span class="num" data-elapsed="${o.payment_wait.since}" data-skew="${Date.now() - Date.parse(o.payment_wait.serverNow)}"></span></div>
        <p class="small muted" style="margin:.35rem 0 0">عادة خلال 3 إلى 5 دقائق. لو المتجر اتأخر، فريق زول فود بيتصل بيه فوراً. لو ما أكّد خلال ${o.payment_wait.minutes} دقيقة، الطلب بيتلغى تلقائياً والمتجر ملزم يرجّع لك المبلغ.</p></div>` : ''}
      ${!failed && o.status !== 'DELIVERED' ? html`<div class="map" id="tmap" style="margin-top:.8rem"></div>` : ''}
      <div class="section card"><ul class="timeline">${STEPS.map(([s, t, sub], i) => {
        const ev = o.events.find((e) => e.to_status === s);
        const cls = failed ? (ev ? 'done' : '') : i < idx ? 'done' : i === idx ? (s === 'DELIVERED' ? 'done' : 'current') : '';
        return html`<li class="${cls}"><span class="dot">${cls === 'done' ? '✓' : ''}</span><b>${s === 'ON_THE_WAY' && o.recipient_name ? `في الطريق لـ ${o.recipient_name}` : t}</b>${ev ? html` <span class="tiny muted">${fmtDateTime(ev.created_at)}</span>` : ''}${sub && i === idx ? html`<div class="tiny muted">${sub}</div>` : ''}</li>`;
      })}${failed ? html`<li class="failed"><span class="dot">✕</span><b>${{ REJECTED: 'رفض المتجر الطلب', DELIVERY_FAILED: 'تعذّر التوصيل' }[o.status] || 'تم الإلغاء'}</b><div class="tiny muted">${o.reject_reason || o.cancel_reason || o.failure_reason}</div></li>` : ''}</ul></div>
      ${o.status === 'DELIVERED' && !rated ? html`<div class="section card" id="rate"><h3>كيف كانت تجربتك؟</h3>
        <p class="small muted" style="margin:.3rem 0">قيّم ${o.store.name}</p><div class="rate-stars" data-k="store">${[5, 4, 3, 2, 1].map((n) => html`<button data-n="${n}" aria-label="${n}">★</button>`)}</div>
        ${o.courier ? html`<p class="small muted" style="margin:.6rem 0 .3rem">قيّم المندوب ${o.courier.name}</p><div class="rate-stars" data-k="courier">${[5, 4, 3, 2, 1].map((n) => html`<button data-n="${n}" aria-label="${n}">★</button>`)}</div>` : ''}
        <textarea class="input" id="rcomment" placeholder="اكتب رأيك (اختياري)" style="margin-top:.6rem" maxlength="300"></textarea>
        <button class="btn btn-primary btn-block" style="margin-top:.6rem" data-act="rate">إرسال التقييم</button></div>` : ''}
      <div class="section card"><div class="row between"><h3>${isErr ? '📦 مشوار وصّل لي' : o.store.name}</h3><span class="small muted">${isErr ? 'تحويل لحساب زول فود' : PAYMENT_AR[o.payment_method]}</span></div>
        ${isErr ? html`<div class="small" style="margin:.3rem 0">${o.payment_status === 'confirmed' ? html`<span class="badge green">✓ وصل تحويلك لزول فود</span>` : o.payment_status === 'rejected' ? html`<span class="badge red">التحويل غير مطابق</span>` : html`<span class="badge amber">زول فود بيراجع وصول تحويلك</span>`} <span class="tiny muted">رقم العملية: <span class="num" dir="ltr">${o.payment_ref}</span></span></div>
          <div class="small" style="margin:.5rem 0">📦 <b>${o.errand_item}</b></div>
          <div class="small">🅰️ الاستلام: ${o.pickup_label} — ${o.pickup_details}${o.pickup_name ? ` · ${o.pickup_name}` : ''}</div><div class="small">🅱️ التسليم: ${o.address_label} — ${o.address_details}</div>` : ''}
        ${o.paid_by === 'wallet' ? html`<div class="small" style="margin:.3rem 0"><span class="badge green">💳 مدفوع من محفظتك</span></div>` : o.payment_method === 'direct_store' ? html`<div class="small" style="margin:.3rem 0">${o.payment_status === 'confirmed' ? html`<span class="badge green">✓ أكّد المتجر استلام الدفع</span>` : html`<span class="badge amber">المتجر بيراجع وصول تحويلك</span>`}${o.payment_ref ? html` <span class="tiny muted">رقم العملية: <span class="num" dir="ltr">${o.payment_ref}</span></span>` : ''}</div>
          ${o.payment_status !== 'confirmed' && !failed ? html`<div class="row between small" style="margin:.3rem 0;gap:.5rem"><span class="muted">${o.payment_receipt ? '✓ رفعت إيصال التحويل — بانتظار تأكيد المتجر' : 'حوّلت المبلغ؟ ارفع صورة الإيصال ليراها المتجر'}</span>
            <label class="btn btn-sm btn-outline" style="cursor:pointer">${o.payment_receipt ? 'تغيير الإيصال' : '📎 رفع الإيصال'}<input type="file" accept="image/*,application/pdf" id="rcpt" hidden></label></div>` : ''}` : ''}
        ${o.items.map((i) => html`<div class="sum-row small"><span><span class="num">${i.qty}</span>× ${i.name}${i.modifiers.length ? html` <span class="muted">(${i.modifiers.map((m) => m.name).join('، ')})</span>` : ''}${i.exclusions ? html` <span class="red">— ${i.exclusions}</span>` : ''}</span><span>${money(i.line_total)}</span></div>`)}
        <hr><div class="sum-row small"><span>${isErr ? 'رسوم المشوار' : 'التوصيل'}</span><span>${money(o.delivery_fee)}</span></div>${isErr ? '' : html`<div class="sum-row small"><span>الخدمة</span><span>${money(o.service_fee)}</span></div>`}
        ${o.tip ? html`<div class="sum-row small"><span>الإكرامية</span><span>${money(o.tip)}</span></div>` : ''}${o.discount ? html`<div class="sum-row small green"><span>الخصم</span><span>−${money(o.discount)}</span></div>` : ''}
        <div class="sum-row total"><span>الإجمالي</span><span>${money(o.total)}</span></div>
        ${o.fx ? html`<div class="sum-row small"><span class="muted">تقريباً بعملتك</span><span>≈ <span class="num">${o.fx.amount.toLocaleString('en-US')}</span> ${o.fx.label}</span></div>` : ''}
        <p class="tiny muted">📍 ${o.address_label} — ${o.address_details}</p></div>
      <div class="row wrap" style="margin-bottom:1rem">
        ${o.status === 'PLACED' ? html`<button class="btn btn-danger" data-act="cancel">إلغاء الطلب</button>` : ''}
        ${o.status === 'DELIVERED' && !isErr ? html`<button class="btn btn-outline" data-act="receipt">🧾 الفاتورة</button>` : ''}
        ${['DELIVERED', 'CANCELLED', 'REJECTED'].includes(o.status) && !isErr ? html`<button class="btn btn-dark" data-act="reorder">🔁 إعادة الطلب</button>` : ''}
        ${state.meta.support ? html`<a class="btn btn-ghost" href="tel:${state.meta.support}">☎️ اتصال بالدعم</a>` : ''}
        ${o.status !== 'PLACED' ? html`<button class="btn btn-ghost" data-act="complain">📝 تقديم شكوى</button>` : ''}
        <a class="btn btn-ghost" href="#/chat?order=${o.id}">💬 محادثة الدعم</a>
      </div>`);
    $('#rcpt')?.addEventListener('change', async (e) => {
      if (!e.target.files[0]) return;
      try { const dataUrl = await fileToDataUrl(e.target.files[0]); await api.post(`/api/customer/orders/${o.id}/receipt`, { dataUrl }); toast('تم رفع الإيصال، سيراجعه المتجر', 'success'); load(); } catch (er) { errorToast(er); }
    });
    // The map loads in the background: buttons never wait for it, and a map failure never breaks the page.
    try { mapCtl?.map?.remove?.(); } catch { /* already gone */ }
    mapCtl = null;
    const el = $('#tmap');
    if (el) {
      const markers = [{ lat: o.store.lat, lng: o.store.lng, emoji: isErr ? '📦' : '🏪', label: o.store.name }, { lat: o.lat, lng: o.lng, emoji: '🏠', bg: 'brand', label: isErr ? 'التسليم' : 'عنوانك' }];
      if (o.courier?.lat) markers.push({ lat: o.courier.lat, lng: o.courier.lng, emoji: '🛵', bg: 'brand', label: o.courier.name });
      showMap(el, markers).then((c) => { if (!el.isConnected) { try { c?.map?.remove?.(); } catch { /* */ } return; } mapCtl = c; mapCtl.base = markers.slice(0, 2); }).catch((e) => console.warn('[map]', e));
    }
    const rating = {};
    $$('.rate-stars').forEach((g) => g.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      rating[g.dataset.k] = Number(b.dataset.n);
      g.querySelectorAll('button').forEach((x) => x.classList.toggle('on', Number(x.dataset.n) <= rating[g.dataset.k]));
    })));
    view.__actions = {
      refacc: (btn) => {
        const f = view.querySelector('#refacc');
        if (!f.reportValidity()) return;
        busy(btn, async () => { await api.post(`/api/customer/orders/${o.id}/refund-account`, { bank: f.bank.value, accountNo: f.accountNo.value.trim(), accountName: f.accountName.value.trim() }); toast('تم — المتجر اتبلّغ يرجّع ليك المبلغ', 'success'); load(); });
      },
      refok: (btn) => busy(btn, async () => { await api.post(`/api/customer/orders/${o.id}/refund-answer`, { received: true }); toast('شكراً — تم إغلاق الاسترداد', 'success'); load(); }),
      refno: async (btn) => {
        const note = await confirmDialog({ title: 'المبلغ ما وصلك؟', message: 'اتأكد من حسابك أولاً. حنبلّغ المتجر والإدارة فوراً.', confirmText: 'إرسال', danger: true, input: { label: 'وش المشكلة؟', required: true, min: 3 } });
        if (note === false) return;
        busy(btn, async () => { await api.post(`/api/customer/orders/${o.id}/refund-answer`, { received: false, note }); toast('تم إبلاغ المتجر والإدارة'); load(); });
      },
      cancel: async () => {
        const reason = await confirmDialog({ title: 'إلغاء الطلب', message: 'يمكنك إلغاء الطلب قبل قبول المتجر فقط.', confirmText: 'إلغاء الطلب', danger: true, choices: ['غيرت رأيي', 'طلبت بالخطأ', 'الوقت طويل'], input: { label: 'سبب الإلغاء', required: true } });
        if (reason) { try { await api.post(`/api/customer/orders/${o.id}/cancel`, { reason }); toast('تم إلغاء الطلب'); load(); } catch (e) { errorToast(e); } }
      },
      rate: (btn) => busy(btn, async () => {
        if (!rating.store) throw new Error('يرجى اختيار تقييم المتجر');
        await api.post(`/api/customer/orders/${o.id}/rate`, { storeRating: rating.store, courierRating: rating.courier || null, storeComment: $('#rcomment').value.trim() });
        toast('شكراً على تقييمك 🧡', 'success'); load();
      }),
      receipt: () => receipt(o),
      sharetrack: async () => {
        const url = `${location.origin}/t/#${o.track_token}`;
        const text = `${o.recipient_name}، طلبت ليك من ${o.store.name} عن طريق زول فود 🎁 تابع الطلب من هنا:`;
        try { if (navigator.share) { await navigator.share({ title: 'زول فود', text, url }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
        const wa = `https://wa.me/${String(o.recipient_phone).replace(/^0/, '249').replace(/^\+|^00/, '')}?text=${encodeURIComponent(`${text}\n${url}`)}`;
        window.open(wa, '_blank', 'noopener');
      },
      complain: () => complaintForm(o, load),
      reorder: async () => {
        try {
          const r = await api.get(`/api/customer/orders/${o.id}/reorder`);
          const store = { id: o.store.id, name: o.store.name, vertical: o.store.vertical, logo: o.store.logo };
          const prods = (await api.get(`/api/stores/${store.id}`)).products;
          let first = true;
          for (const it of r.items) {
            const p = prods.find((x) => x.id === it.productId);
            if (!p) continue;
            const unit = p.price + p.modifierGroups.flatMap((g) => g.options).filter((op) => it.optionIds.includes(op.id)).reduce((a, op) => a + op.price_delta, 0);
            if (first && cart.data.storeId && cart.data.storeId !== store.id) { if (!(await cart.add(store, { productId: p.id, name: p.name, qty: it.qty, unitPrice: unit, optionIds: it.optionIds, modifiers: it.modifiers.map((m) => m.name), exclusions: it.exclusions, note: it.note, image: p.image }))) return; first = false; continue; }
            first = false;
            await cart.add(store, { productId: p.id, name: p.name, qty: it.qty, unitPrice: unit, optionIds: it.optionIds, modifiers: it.modifiers.map((m) => m.name), exclusions: it.exclusions, note: it.note, image: p.image });
          }
          if (r.skipped) toast(`${r.skipped} صنف غير متوفر حالياً`);
          location.hash = '#/cart';
        } catch (e) { errorToast(e); }
      },
    };
    bind(view, view.__actions); // re-bound on every refresh (one listener per page; newer closures win)
  };
  await load();
  const off = api.on((ev, d) => {
    if (ev === 'order' && d.id === Number(params.id)) { load(); if (d.status === 'DELIVERED') { toast('تم توصيل طلبك 🎉', 'success'); window.zolSound?.(); } }
    if (ev === 'courier_location' && d.orderId === Number(params.id) && mapCtl?.base) mapCtl.update([...mapCtl.base, { lat: d.lat, lng: d.lng, emoji: '🛵', bg: 'brand', label: 'المندوب' }]);
  });
  onLeave(off);
}

const COMPLAINT_CATS = { late: 'تأخير في التوصيل', missing_items: 'أصناف ناقصة', wrong_order: 'طلب خاطئ', quality: 'جودة الطلب', payment: 'مشكلة في الدفع', courier_behavior: 'سلوك المندوب', store_behavior: 'سلوك المتجر', other: 'أخرى' };
function complaintForm(o, done) {
  const m = modal({ title: `شكوى على الطلب ${o.code}`, body: html`<form id="cf"><div class="field"><label>نوع المشكلة</label><select class="input" name="category">${Object.entries(COMPLAINT_CATS).map(([k, t]) => html`<option value="${k}">${t}</option>`)}</select></div>
    <div class="field"><label>عنوان مختصر</label><input class="input" name="subject" maxlength="120" required minlength="3"></div>
    <div class="field"><label>التفاصيل</label><textarea class="input" name="body" rows="4" maxlength="2000" required minlength="5"></textarea></div></form>
    <p class="tiny muted">ستراجع خدمة العملاء شكواك وتتابعها معك. لن نعدك بأي تعويض قبل المراجعة.</p>`,
  foot: html`<button class="btn btn-primary" id="cfgo">إرسال الشكوى</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
  m.el.querySelector('#cfgo').addEventListener('click', async () => {
    const f = m.el.querySelector('#cf');
    if (!f.reportValidity()) return;
    try { const r = await api.post(`/api/customer/orders/${o.id}/complaint`, { category: f.category.value, subject: f.subject.value, body: f.body.value }); m.close(); toast(`استلمنا شكواك (${r.complaint.code})`, 'success'); done?.(); } catch (e) { errorToast(e); }
  });
}

async function pageChat({ query }) {
  renderTop({ search: false, title: '💬 تواصل مع الموظفين', back: '#/account' });
  if (!requireLogin()) return;
  mount(view, html`<div id="chatbox" style="--chat-offset:150px"></div>`);
  const stop = renderChat($('#chatbox'), { api, orderId: query.order || null });
  cleanup.push(stop);
}

async function pageComplaints() {
  renderTop({ search: false, title: 'شكاواي', back: '#/account' });
  if (!requireLogin()) return;
  const { complaints } = await api.get('/api/customer/complaints');
  mount(view, html`${complaints.length ? complaints.map((c) => html`<div class="card section"><div class="row between"><b>${c.subject}</b><span class="badge ${c.status === 'resolved' ? 'green' : c.status === 'rejected' ? 'red' : 'amber'}">${c.status_ar}</span></div>
    <div class="tiny muted">${c.code} · ${c.category_ar} · طلب <span class="num">${c.order_code || '—'}</span> · ${fmtDateTime(c.created_at)}</div>${c.resolution ? html`<p class="small" style="margin-top:.4rem">${c.resolution}</p>` : ''}</div>`) : html`<div class="empty"><div class="big">📝</div><h3>لا توجد شكاوى</h3><p class="muted small">يمكنك تقديم شكوى من صفحة أي طلب.</p></div>`}`);
}

function receipt(o) {
  modal({
    title: 'فاتورة ضريبية مبسطة',
    body: html`<div class="receipt print-area">${brand()}<p class="tiny muted" style="margin:.4rem 0">زول فود للخدمات اللوجستية — السودان</p><hr>
      <div class="line"><span>رقم الطلب</span><b class="num">${o.code}</b></div><div class="line"><span>التاريخ</span><span>${fmtDateTime(o.delivered_at || o.created_at)}</span></div>
      <div class="line"><span>المتجر</span><span>${o.store.name}</span></div><div class="line"><span>العميل</span><span>${o.customer.name}</span></div><div class="line"><span>الدفع</span><span>${PAYMENT_AR[o.payment_method]}${o.payment_ref ? ` (${o.payment_ref})` : ''}</span></div><hr>
      ${o.items.map((i) => html`<div class="line"><span><span class="num">${i.qty}</span>× ${i.name}</span><span>${money(i.line_total)}</span></div>`)}<hr>
      <div class="line"><span>المجموع الفرعي</span><span>${money(o.subtotal)}</span></div><div class="line"><span>التوصيل</span><span>${money(o.delivery_fee)}</span></div>
      <div class="line"><span>رسوم الخدمة</span><span>${money(o.service_fee)}</span></div>${o.tip ? html`<div class="line"><span>الإكرامية</span><span>${money(o.tip)}</span></div>` : ''}
      ${o.discount ? html`<div class="line"><span>الخصم</span><span>−${money(o.discount)}</span></div>` : ''}<hr><div class="line bold" style="font-size:1.1rem"><span>الإجمالي</span><span>${money(o.total)}</span></div>
      <p class="tiny muted" style="margin-top:.8rem;text-align:center">شكراً لاختيارك زول فود 🧡</p></div>`,
    foot: html`<button class="btn btn-primary" data-print>🖨️ طباعة / حفظ PDF</button><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
}

// ---------------- Account, notifications, auth ----------------
async function pageAccount() {
  renderTop({ search: false, title: 'حسابي' });
  if (!api.token) {
    mount(view, html`${canOfferInstall() ? html`<button class="install-card" data-act="install" style="margin-top:.8rem"><span>📲</span><div><b>حمّل تطبيق زول فود على جوالك</b><small>أسرع، يفتح بضغطة، وتوصلك الإشعارات — مجاناً</small></div><span class="go">تحميل</span></button>` : ''}<div class="empty"><div class="big">👤</div><h3>مرحباً بك في زول فود</h3><p class="muted small" style="margin:.4rem 0 1rem">سجّل دخولك لتتبع طلباتك وحفظ عناوينك</p><a class="btn btn-primary" href="#/login">تسجيل الدخول</a> <a class="btn btn-outline" href="#/register">حساب جديد</a></div>
      <div class="section card flat col"><a href="/merchant/" class="row between"><span>🏪 سجّل متجرك كشريك</span><span>←</span></a><hr><a href="/courier/" class="row between"><span>🛵 انضم كمندوب توصيل</span><span>←</span></a></div>`);
    return;
  }
  await loadAddresses();
  const me = (await api.get('/api/me')).user;
  mount(view, html`
    <div class="card card-dark row profile-card" style="margin-top:.8rem">
      <label class="avatar-pick" aria-label="تغيير صورة البروفايل"><span class="avatar" id="avatar">👤</span><span class="avatar-cam">📷</span><input type="file" accept="image/*" id="avatarFile" class="sr-only"></label>
      <div class="grow"><h3>${me.name}</h3><span class="small num" style="opacity:.75">${me.phone}</span></div><button class="btn btn-sm btn-primary" data-act="edit">تعديل</button></div>
    <a class="wallet-entry" href="#/wallet" id="walletEntry"><span class="we-ico">💳</span><div class="grow"><b>محفظتي</b><small>ادفع طلباتك بضغطة</small></div><span class="we-bal" id="walletBal"></span><span class="go">←</span></a>
    <div id="loyal"></div>
    ${canOfferInstall() ? html`<button class="install-card" data-act="install"><span>📲</span><div><b>حمّل تطبيق زول فود على جوالك</b><small>أسرع، يفتح بضغطة، وتوصلك الإشعارات — مجاناً</small></div><span class="go">تحميل</span></button>` : ''}
    <h4 class="set-head">نشاطي</h4>
    <div class="card flat col set-group">
      <a href="#/addresses" class="row between"><span>📍 العناوين</span><span class="tiny muted"><span class="num">${state.addresses.length}</span> ${state.addresses.length === 1 ? 'عنوان' : 'عناوين'} ←</span></a><hr>
      <a href="#/orders" class="row between"><span>🧾 طلباتي</span><span class="muted">←</span></a><hr>
      <a href="#/complaints" class="row between"><span>📝 شكاواي</span><span class="muted">←</span></a>
    </div>
    <h4 class="set-head">⚙️ الإعدادات</h4>
    <div class="card flat col set-group">
      <a href="#/notifications" class="row between"><span>🔔 الإشعارات</span><span class="row" style="gap:.4rem"><span class="nbadge" id="acct-notif" hidden></span><span class="muted">←</span></span></a><hr>
      ${pushRow()}<hr>
      <button class="row between set-row" data-act="theme"><span>${isDark() ? '☀️ الوضع النهاري' : '🌙 الوضع الليلي'}</span><span class="tiny muted">${isDark() ? 'الليلي مفعّل' : 'النهاري مفعّل'}</span></button><hr>
      <button class="row between set-row" data-act="sound"><span>${window.zolSoundOn?.() === false ? '🔇 أصوات التطبيق' : '🔊 أصوات التطبيق'}</span><span class="tiny muted">${window.zolSoundOn?.() === false ? 'مقفولة' : 'شغّالة'}</span></button><hr>
      <button class="row between set-row" data-act="lang"><span>🌎 اللغة</span><span class="tiny muted">${isEn ? 'English' : 'العربية'} ←</span></button><hr>
      <button class="row between set-row" data-act="city"><span>🏙️ المدينة</span><span class="tiny muted">${city()?.name_ar || '—'} ←</span></button><hr>
      <button class="row between set-row" data-act="pw"><span>🔑 تغيير كلمة المرور</span><span class="muted">←</span></button>
    </div>
    <h4 class="set-head">💬 المساعدة</h4>
    <div class="card flat col set-group">
      <a href="#/chat" class="row between"><span>💬 تواصل مع الموظفين</span><span class="tiny muted">نرد عليك فوراً ←</span></a>
      ${state.meta.whatsapp ? html`<hr><a href="https://wa.me/${state.meta.whatsapp}" target="_blank" rel="noopener" class="row between"><span>🟢 واتساب زول فود</span><span class="muted">←</span></a>` : ''}
      ${state.meta.support ? html`<hr><a href="tel:${state.meta.support}" class="row between"><span>☎️ اتصال بالدعم</span><span class="num small muted">${state.meta.support}</span></a>` : ''}
    </div>
    <h4 class="set-head">عن زول فود</h4>
    <div class="card flat col set-group">
      <a href="/merchant/" class="row between"><span>🏪 سجّل متجرك كشريك</span><span class="muted">←</span></a><hr>
      <a href="/courier/" class="row between"><span>🛵 انضم كمندوب توصيل</span><span class="muted">←</span></a><hr>
      <a href="/legal/terms.html" class="row between"><span>📄 الشروط والأحكام</span><span class="muted">←</span></a><hr>
      <a href="/legal/privacy.html" class="row between"><span>🔒 سياسة الخصوصية</span><span class="muted">←</span></a>
    </div>
    <button class="btn btn-danger btn-block" data-act="logout">تسجيل الخروج</button>
    <button class="btn btn-ghost btn-block small muted" style="margin-top:.5rem" data-act="delacct">حذف حسابي</button><div style="height:1rem"></div>`);
  wirePushToggle(view, api, 'customer');
  showAvatar(me.avatar);
  $('#avatarFile')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const dataUrl = await fileToDataUrl(f, { maxDim: 512, quality: 0.8 });
      const r = await api.put('/api/me/avatar', { dataUrl });
      api.setSession({ token: api.token, user: r.user }); showAvatar(r.user.avatar); toast('تم تحديث الصورة', 'success');
    } catch (err) { errorToast(err); }
  });
  const we = $('#walletEntry'); if (we) we.hidden = true; // shown once the wallet is open (or the customer has a balance)
  api.get('/api/customer/wallet').then((w) => { const b = $('#walletBal'); if (b) b.textContent = moneyText(w.balance); if (we && (w.config.enabled || w.balance > 0)) we.hidden = false; }).catch(() => {});
  api.cached('/api/notifications').then((d) => { const n = $('#acct-notif'); if (n && d.unread) { n.textContent = d.unread; n.hidden = false; } }).catch(() => {});
  // ⭐ points and invite a friend (shown when the owner has switched them on)
  api.get('/api/customer/loyalty').then((L) => {
    const box = $('#loyal');
    if (!box || (!L.enabled && !L.referralEnabled)) return;
    const link = L.refCode ? `${location.origin}/customer/#/register?ref=${L.refCode}` : '';
    mount(box, html`
      ${L.enabled ? html`<div class="section card" style="border:1.5px solid var(--orange)"><div class="row between"><h3>⭐ نقاط زول</h3><b class="orange" style="font-size:1.3rem"><span class="num">${L.balance}</span> نقطة</b></div>
        <p class="small muted" style="margin:.3rem 0">= <b>${money(L.balance * L.pointValue)}</b> خصم · تكسب <span class="num">${L.earnPer1000}</span> نقطة على كل 1,000 ج.س، وتستخدمها من <span class="num">${L.minRedeem}</span> نقطة خصم على التوصيل.</p>
        ${L.history.length ? html`<details><summary class="small orange bold" style="cursor:pointer">سجل النقاط</summary>${L.history.map((h) => html`<div class="sum-row small"><span>${h.reason}</span><b class="${h.points > 0 ? 'green' : 'red'} num">${h.points > 0 ? '+' : ''}${h.points}</b></div>`)}</details>` : ''}</div>` : ''}
      ${L.referralEnabled ? html`<div class="section card"><h3>🎁 ادعُ صحابك</h3>
        <p class="small muted" style="margin:.3rem 0 .6rem">صاحبك بياخد <b class="num">${L.welcomePoints}</b> نقطة هدية لما يسجّل بكودك، وإنت بتاخد <b class="num">${L.inviterPoints}</b> نقطة بعد ما يوصله أول طلب.${L.invited ? ` دعوت ${L.invited} حتى الآن 👏` : ''}</p>
        <div class="row" style="gap:.5rem"><b class="num grow" style="font-size:1.2rem;letter-spacing:.1em">${L.refCode}</b><button class="btn btn-primary btn-sm" data-act="invite">📤 شارك الدعوة</button></div></div>` : ''}`);
    box.querySelector('[data-act="invite"]')?.addEventListener('click', async () => {
      const text = `جرّب زول فود 🛵 — توصيل أكل وصيدليات وسوبر ماركت. سجّل بكودي ${L.refCode} وخد ${L.welcomePoints} نقطة هدية:`;
      try { if (navigator.share) { await navigator.share({ title: 'زول فود', text, url: link }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
      window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${link}`)}`, '_blank', 'noopener');
    });
  }).catch(() => {});
  bind(view, {
    pw: () => changePasswordDialog(api),
    theme: () => { setTheme(isDark() ? 'light' : 'dark'); pageAccount(); },
    sound: () => { const on = window.zolSoundOn?.() === false; window.zolSoundSet?.(on); if (on) window.zolSound?.(); pageAccount(); },
    lang: () => { try { localStorage.setItem('tw_lang', isEn ? 'ar' : 'en'); } catch { /* ignore */ } location.reload(); },
    logout: () => { api.setSession(null); toast('تم تسجيل الخروج'); location.hash = '#/'; },
    delacct: async () => { if (await deleteAccountDialog(api)) location.hash = '#/'; },
    city: () => chooseCity(),
    edit: () => {
      const m = modal({ title: 'تعديل الملف الشخصي', body: html`<form id="pf"><div class="field"><label>الاسم</label><input class="input" name="name" value="${me.name}" required minlength="2"></div></form>
`,
      foot: html`<button class="btn btn-primary" id="sv">حفظ</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
      m.el.querySelector('#sv').addEventListener('click', (e) => busy(e.currentTarget, async () => {
        const r = await api.patch('/api/me', { name: m.el.querySelector('[name=name]').value });
        api.setSession({ token: api.token, user: r.user });
        m.close(); toast('تم الحفظ', 'success'); pageAccount();
      }));
    },
  });
}

// Profile photo: a private file, loaded with the customer's own session.
function showAvatar(name) {
  const el = $('#avatar'); if (!el) return;
  if (!name) { el.textContent = '👤'; el.style.backgroundImage = ''; return; }
  api.fileUrl(name).then((u) => { el.textContent = ''; el.style.backgroundImage = `url("${u}")`; }).catch(() => {});
}

// «العناوين»: every saved address in one place — add, edit, delete.
async function pageAddresses() {
  renderTop({ search: false, title: '📍 العناوين', back: '#/account' });
  if (!requireLogin()) return;
  await loadAddresses();
  mount(view, html`
    <div class="addr-list">${state.addresses.length ? state.addresses.map((a) => html`<div class="addr-card">
      <span class="addr-ico">${/بيت|منزل/.test(a.label) ? '🏠' : /عمل|شغل|مكتب/.test(a.label) ? '💼' : '📍'}</span>
      <div class="grow"><b>${a.label}</b> <span class="tiny muted">${state.meta.cities.find((c) => c.id === a.city_id)?.name_ar || ''}</span><div class="small muted">${a.details}</div></div>
      <button class="icon-btn" data-act="editaddr" data-id="${a.id}" aria-label="تعديل">✏️</button><button class="icon-btn" data-act="deladdr" data-id="${a.id}" aria-label="حذف">🗑</button></div>`)
    : html`<div class="empty"><div class="big">📍</div>لسه ما حفظت أي عنوان</div>`}</div>
    <button class="btn btn-primary btn-lg btn-block" data-act="add" style="margin-top:1rem">＋ إضافة عنوان جديد</button>`);
  bind(view, {
    add: async () => { if (await addressForm()) pageAddresses(); },
    editaddr: async (el) => { if (await addressForm(state.addresses.find((a) => a.id === Number(el.dataset.id)))) pageAddresses(); },
    deladdr: async (el) => { if (await confirmDialog({ title: 'حذف العنوان', message: 'هل أنت متأكد؟', danger: true, confirmText: 'حذف' })) { await api.del(`/api/customer/addresses/${el.dataset.id}`).catch(errorToast); pageAddresses(); } },
  });
}

async function pageNotifications() {
  renderTop({ search: false, title: 'الإشعارات', back: true });
  if (!requireLogin()) return;
  const d = await api.get('/api/notifications');
  api.post('/api/notifications/read').catch(() => {});
  mount(view, d.notifications.length ? html`${d.notifications.map((n) => html`<a class="card flat" href="${n.link || '#/'}" style="display:block;margin-top:.6rem;${n.is_read ? '' : 'border-color:var(--orange)'}"><div class="row between"><b>${n.title}</b><span class="tiny muted">${fmtDateTime(n.created_at)}</span></div><p class="small muted">${n.body}</p></a>`)}`
    : html`<div class="empty"><div class="big">🔔</div>لا توجد إشعارات</div>`);
}

function chooseCity(force = false) {
  const m = modal({
    title: 'اختر مدينتك',
    body: html`<div class="grid grid-2">${state.meta.cities.map((c) => html`<button class="btn ${c.id === state.cityId ? 'btn-primary' : 'btn-outline'}" data-city="${c.id}" ${c.active ? '' : 'disabled'}>${c.name_ar}${c.active ? '' : html` <span class="tiny">(قريباً)</span>`}</button>`)}</div>`,
  });
  m.el.querySelectorAll('[data-city]').forEach((b) => b.addEventListener('click', () => {
    state.cityId = Number(b.dataset.city); localStorage.setItem('tw_city', state.cityId);
    const a = state.addresses.find((x) => x.city_id === state.cityId);
    state.addressId = a?.id || null;
    m.close(); router.run();
  }));
  if (force) m.el.querySelector('[data-close]')?.remove();
}

function openLocation() {
  if (!api.token || !state.addresses.length) return chooseCity();
  const m = modal({
    title: 'التوصيل إلى',
    body: html`<div class="col">${state.addresses.map((a) => html`<label class="pay-opt"><input type="radio" name="a" value="${a.id}" ${a.id === state.addressId ? 'checked' : ''}><span class="grow"><b>${a.label}</b> <span class="tiny muted">${state.meta.cities.find((c) => c.id === a.city_id)?.name_ar}</span><div class="tiny muted">${a.details}</div></span></label>`)}</div>
      <div class="row" style="margin-top:.8rem"><button class="btn btn-outline grow" id="lnew">+ عنوان جديد</button><button class="btn btn-ghost grow" id="lcity">تغيير المدينة</button></div>`,
  });
  m.el.querySelectorAll('[name=a]').forEach((r) => r.addEventListener('change', () => {
    const a = state.addresses.find((x) => x.id === Number(r.value));
    state.addressId = a.id; state.cityId = a.city_id;
    localStorage.setItem('tw_addr', a.id); localStorage.setItem('tw_city', a.city_id);
    m.close(); router.run();
  }));
  m.el.querySelector('#lnew').addEventListener('click', async () => { m.close(); const a = await addressForm(); if (a) { await loadAddresses(); state.addressId = a.id; state.cityId = a.city_id; localStorage.setItem('tw_addr', a.id); localStorage.setItem('tw_city', a.city_id); router.run(); } });
  m.el.querySelector('#lcity').addEventListener('click', () => { m.close(); chooseCity(); });
}

function authPage(mode) {
  return ({ query } = {}) => {
    if (query?.ref) { sessionStorage.setItem('tw_ref', String(query.ref).slice(0, 20)); if (api.token) toast('إنت مسجّل أصلاً — كود الدعوة للحسابات الجديدة', 'info'); }
    top.classList.add('hidden');
    const isReg = mode === 'register';
    mount(view, html`<div style="padding:calc(1.5rem + var(--safe-top)) .25rem 1.5rem">${brand()}
      <h2 style="margin:1.5rem 0 .3rem">${isReg ? 'إنشاء حساب جديد' : 'أهلاً بعودتك 👋'}</h2><p class="muted small" style="margin-bottom:1.2rem">${isReg ? 'سجّل لتطلب من أفضل المطاعم والصيدليات والسوبر ماركت' : 'سجّل الدخول برقم هاتفك'}</p>
      <form id="af">
        ${isReg ? html`<div class="field"><label>الاسم الكامل</label><input class="input" name="name" required minlength="2" autocomplete="name"></div>` : ''}
        ${isReg ? phoneOtpField() : phoneLoginField()}
        <div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required minlength="${isReg ? 8 : 1}" autocomplete="${isReg ? 'new-password' : 'current-password'}">${isReg ? html`<span class="hint">8 أحرف على الأقل</span>` : ''}</div>
        ${isReg ? html`<div class="field"><label>المدينة</label><select class="input" name="cityId" data-type="number">${state.meta.cities.filter((c) => c.active).map((c) => html`<option value="${c.id}" ${c.id === state.cityId ? 'selected' : ''}>${c.name_ar}</option>`)}</select><span class="hint">لو إنت برة السودان: اختار مدينة أهلك اللي بتطلب ليهم.</span></div>` : ''}
        ${isReg ? html`<div class="field"><label>كود دعوة (اختياري)</label><input class="input num" name="refCode" dir="ltr" maxlength="20" style="text-transform:uppercase" value="${sessionStorage.getItem('tw_ref') || ''}" placeholder="ZOL…"></div>` : ''}
        ${isReg ? termsField() : html`<p style="text-align:left;margin:-.4rem 0 .8rem"><a class="small orange bold" href="#" id="forgot">نسيت كلمة المرور؟</a></p>`}
        <button class="btn btn-primary btn-lg btn-block" id="go">${isReg ? 'إنشاء الحساب' : 'تسجيل الدخول'}</button>
      </form>
      <p class="small" style="text-align:center;margin-top:1rem">${isReg ? html`لديك حساب؟ <a class="orange bold" href="#/login">سجّل الدخول</a>` : html`ليس لديك حساب؟ <a class="orange bold" href="#/register">أنشئ حساباً</a>`}</p>
      
      <p style="text-align:center;margin-top:.8rem"><a class="small muted" href="#/">← متابعة التصفح كزائر</a></p></div>`);
    const f = $('#af');
    const otp = isReg ? wirePhoneOtp(f, api, 'customer') : null;
    $('#forgot')?.addEventListener('click', (e) => { e.preventDefault(); forgotPasswordDialog(state.meta.support); });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#go'), async () => {
        const b = formData(f);
        const r = isReg ? await api.post('/api/auth/register', { ...b, refCode: (b.refCode || '').trim().toUpperCase() || undefined, acceptTerms: !!b.acceptTerms, phoneVerification: otp.require() }) : await api.post('/api/auth/login', { ...b, phone: readPhone(f), portal: 'customer' });
        api.setSession(r);
        otp?.done();
        await enforcePasswordChange(api);
        syncPush(api, 'customer');
        if (r.user.cityId && !state.cityId) { state.cityId = r.user.cityId; localStorage.setItem('tw_city', state.cityId); }
        await loadAddresses();
        toast(`أهلاً ${r.user.name} 👋`, 'success');
        const back = sessionStorage.getItem('tw_after_login'); sessionStorage.removeItem('tw_after_login');
        location.hash = back && !back.includes('login') ? back : '#/';
      });
    });
  };
}

/** Desktop: rows of stores scroll sideways with ‹ › buttons (a mouse has no sideways swipe). */
function rowArrows(root) {
  if (!matchMedia('(min-width: 900px)').matches) return;
  root.querySelectorAll('.section').forEach((sec) => {
    const row = sec.querySelector(':scope > .hscroll');
    const head = sec.querySelector(':scope > .section-head');
    if (!row || !head || row.scrollWidth <= row.clientWidth + 4 || head.querySelector('.row-arrows')) return;
    const box = document.createElement('span');
    box.className = 'row-arrows';
    box.innerHTML = '<button type="button" class="icon-btn" data-dir="1" aria-label="السابق">›</button><button type="button" class="icon-btn" data-dir="-1" aria-label="التالي">‹</button>';
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-dir]'); if (!b) return;
      row.scrollBy({ left: Number(b.dataset.dir) * row.clientWidth * 0.9, behavior: 'smooth' }); // › moves right, ‹ moves left
    });
    head.appendChild(box);
  });
}

// ---------------- «وصّل لي» ----------------
async function pageErrand() {
  renderTop({ search: false, title: '📦 مشوار وصّل لي', back: '#/services' });
  if (!requireLogin()) return;
  await loadAddresses();
  const cfg = await api.get('/api/customer/errands/config');
  const st = { size: 'small', quote: null, receipt: null, error: null };
  const abroad = !isSudanPhone(api.user?.phone);
  const opts = (sel) => state.addresses.map((a) => html`<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${a.label} — ${a.details}</option>`);
  const draw = () => {
    if (!cfg.enabled) { mount(view, html`<div class="empty">خدمة «وصّل لي» متوقفة مؤقتاً.</div>`); return; }
    mount(view, html`
      <div class="card" style="margin-top:.8rem;background:linear-gradient(135deg,var(--orange-50),var(--surface))"><b>📦 المندوب يستلم من مكان ويسلّم في مكان تاني</b>
        <p class="small muted" style="margin-top:.3rem">مستندات، مفاتيح، شنطة، أكل من البيت، غرض نسيته… الغرض لازم يكون جاهز للاستلام. ممنوع النقود والممنوعات والأشياء الخطرة.</p></div>
      ${state.addresses.length < 2 ? html`<div class="alert warn small" style="margin-top:.8rem">ضيف عنوانين على الأقل (مكان الاستلام ومكان التسليم) من «عنوان جديد».</div>` : ''}
      <div class="section"><div class="section-head"><h3>🅰️ من وين نستلم؟</h3><button class="btn btn-sm btn-outline" data-act="addaddr">+ عنوان جديد</button></div>
        <select class="input" id="from">${opts(st.from)}</select>
        <div class="grid grid-2 stack-sm" style="margin-top:.5rem"><div class="field"><label>اسم الشخص عند الاستلام</label><input class="input" id="pname" maxlength="60" placeholder="لو غيرك"></div>
          <div class="field"><label>رقمه (اختياري)</label><input class="input num" id="pphone" dir="ltr" inputmode="tel" maxlength="20" placeholder="09xxxxxxxx"></div></div></div>
      <div class="section"><h3 style="margin-bottom:.5rem">🅱️ وين نسلّم؟</h3><select class="input" id="to">${opts(st.to)}</select>
        <label class="check" style="margin-top:.5rem"><input type="checkbox" id="forother" ${abroad ? 'checked disabled' : ''}> المستلم شخص تاني</label>
        <div id="rcbox" ${abroad ? '' : 'hidden'} style="margin-top:.4rem"><div class="grid grid-2 stack-sm"><div class="field"><label>اسم المستلم</label><input class="input" id="rcname" maxlength="60"></div>
          <div class="field"><label>رقم المستلم (سوداني)</label><input class="input num" id="rcphone" dir="ltr" inputmode="tel" maxlength="15" placeholder="09xxxxxxxx"></div></div></div></div>
      <div class="section"><h3 style="margin-bottom:.5rem">📦 شنو الحاجة؟</h3>
        <input class="input" id="item" maxlength="120" placeholder="مثلاً: ظرف مستندات، مفتاح البيت، شنطة ملابس">
        <div class="chips" style="margin-top:.6rem">${cfg.sizes.map((z) => html`<button class="chip ${st.size === z.key ? 'on' : ''}" data-act="size" data-k="${z.key}">${z.ar}</button>`)}</div>
        <textarea class="input" id="notes" maxlength="300" placeholder="ملاحظات للمندوب (اختياري)" style="margin-top:.6rem"></textarea></div>
      <div class="section card" id="sum"></div>
      <div class="section" id="pay"></div>
      <button class="btn btn-primary btn-lg btn-block" id="go" style="margin-bottom:1.2rem">اطلب المشوار</button>`);
    wire();
  };
  const ids = () => ({ pickupAddressId: Number($('#from').value), addressId: Number($('#to').value), size: st.size });
  const refresh = async () => {
    st.quote = null; st.error = null;
    const p = ids();
    if (!p.pickupAddressId || !p.addressId) { st.error = 'اختار مكان الاستلام والتسليم'; }
    else { try { st.quote = (await api.post('/api/customer/errands/quote', p)).quote; } catch (e) { st.error = e.message; } }
    const q = st.quote;
    mount($('#sum'), q ? html`<div class="sum-row"><span>المسافة</span><span><span class="num">${q.distanceKm}</span> كم · حوالي <span class="num">${q.etaMinutes}</span> دقيقة</span></div>
      ${q.surge ? html`<div class="tiny" style="color:var(--amber)">⚡ تشمل زيادة <span class="num">${q.surge.pct}%</span> — ${q.surge.reason}</div>` : ''}
      <div class="sum-row total"><span>رسوم المشوار</span><span class="orange">${money(q.total)}</span></div>` : html`<p class="small ${st.error ? 'red' : 'muted'}">${st.error || 'جارٍ الحساب…'}</p>`);
    mount($('#pay'), q?.bank ? html`<h3 style="margin-bottom:.5rem">💳 الدفع — تحويل لحساب زول فود</h3><div class="card flat" style="border-color:var(--orange)">
      <p class="small" style="margin-bottom:.6rem"><b>1.</b> حوّل <b class="orange">${money(q.total)}</b> للحساب ده:</p>
      <dl class="kv"><dt>البنك</dt><dd>${q.bank.name || ''}</dd><dt>رقم الحساب</dt><dd><b class="num" dir="ltr" style="font-size:1.1rem">${q.bank.accountNo}</b> <button type="button" class="btn btn-sm btn-ghost" data-act="copyacc">📋 نسخ</button></dd><dt>اسم المستلم</dt><dd><b>${q.bank.accountName || ''}</b></dd></dl>
      <p class="small" style="margin:.6rem 0 .4rem"><b>2.</b> اكتب رقم العملية:</p><input class="input num" id="payref" dir="ltr" maxlength="40" placeholder="رقم العملية">
      <p class="small" style="margin:.6rem 0 .4rem"><b>3.</b> أرفق صورة الإيصال:</p><label class="btn btn-outline btn-block" style="cursor:pointer">${st.receipt ? '✓ تم إرفاق الإيصال — تغيير' : '📎 إرفاق صورة الإيصال'}<input type="file" accept="image/*,application/pdf" id="rcptfile" hidden></label>
      <p class="tiny muted" style="margin-top:.5rem">فريق زول فود بيطابق التحويل، وبعدها بنرسل أقرب مندوب فوراً.</p></div>` : q ? html`<div class="alert warn small">الدفع غير متاح حالياً — تواصل مع الدعم.</div>` : '');
    $('#rcptfile')?.addEventListener('change', async (e) => { try { const f = e.target.files[0]; if (!f) return; st.receipt = await fileToDataUrl(f); const ref = $('#payref').value; await refresh(); $('#payref').value = ref; } catch (er) { errorToast(er); } });
  };
  const wire = () => {
    bind(view, {
      size: (el) => { st.size = el.dataset.k; $$('[data-act="size"]').forEach((b) => b.classList.toggle('on', b === el)); refresh(); },
      addaddr: async () => { const a = await addressForm(); if (a) { await loadAddresses(); const from = $('#from').value, to = $('#to').value; draw(); $('#from').value = from || a.id; $('#to').value = to && to !== from ? to : a.id; refresh(); } },
      copyacc: () => { navigator.clipboard?.writeText(st.quote.bank.accountNo).then(() => toast('تم نسخ رقم الحساب', 'success')).catch(() => {}); },
    });
    $('#from').addEventListener('change', refresh); $('#to').addEventListener('change', refresh);
    if (state.addresses.length > 1 && $('#from').value === $('#to').value) $('#to').selectedIndex = 1;
    $('#forother')?.addEventListener('change', (e) => { $('#rcbox').hidden = !e.target.checked; });
    $('#go').addEventListener('click', () => busy($('#go'), async () => {
      if (!st.quote) throw new Error(st.error || 'اختار مكان الاستلام والتسليم');
      const item = $('#item').value.trim(); if (item.length < 2) { $('#item').focus(); throw new Error('اكتب شنو الحاجة اللي بتتوصّل'); }
      const ref = $('#payref')?.value.trim(); if (!ref || ref.length < 4) { $('#payref')?.focus(); throw new Error('اكتب رقم عملية التحويل'); }
      if (!st.receipt) throw new Error('أرفق صورة إيصال التحويل');
      let recipient;
      if ($('#forother').checked) {
        recipient = { name: $('#rcname').value.trim(), phone: $('#rcphone').value.replace(/[\s-]/g, '') };
        if (recipient.name.length < 2 || !isSudanPhone(recipient.phone)) throw new Error('اكتب اسم المستلم ورقمه السوداني');
      }
      const pphone = $('#pphone').value.trim();
      const d = await api.postReliably('/api/customer/errands', { ...ids(), item, notes: $('#notes').value.trim() || undefined, pickupName: $('#pname').value.trim() || undefined, pickupPhone: pphone || undefined, recipient, paymentRef: ref, receiptDataUrl: st.receipt });
      toast('تم طلب المشوار — بنأكد التحويل ونرسل مندوب', 'success');
      location.hash = `#/order/${d.order.id}`;
    }));
    refresh();
  };
  draw();
}

// ---------------- «وصّل لي»: the two services that are not a store — a trip from anywhere to anywhere, and ordering for family ----------------
function pageServices() {
  renderTop({ search: false, title: '📦 وصّل لي' });
  mount(view, html`
    <p class="svc-lead">خدمات زول فود غير المطاعم والمتاجر — اختار اللي محتاجه:</p>
    <div class="svc-list">
      ${state.meta.errands ? html`<a class="svc-card" href="#/errand"><span class="svc-ico">📦</span><div class="grow"><b>مشوار — وصّل لي أي حاجة</b><small>مستندات، مفاتيح، شنطة، أكل من البيت… المندوب يستلم من مكان ويسلّم في مكان</small></div><span class="svc-go">←</span></a>` : ''}
      <button class="svc-card" data-act="family"><span class="svc-ico">🎁</span><div class="grow"><b>اطلب لأهلك في السودان</b><small>من السعودية، الخليج أو أي مكان — إنت تدفع، وهم يستلموا لحد البيت</small></div><span class="svc-go">←</span></button>
    </div>`);
}

// ---------------- «محفظتي» ----------------
// Like the wallets customers already know in Sudan: transfer once to ZOL FOOD, the team confirms it, then every order is one tap.
async function pageWallet() {
  renderTop({ search: false, title: 'محفظتي', back: '#/account' });
  if (!requireLogin()) return;
  mount(view, html`<div class="center" style="padding:3rem"><div class="spinner"></div></div>`);
  let w;
  try { w = await api.get('/api/customer/wallet'); } catch (e) { mount(view, html`<div class="empty"><div class="big">📡</div>${e.message}</div>`); return; }
  const c = w.config;
  const kindIcon = { wallet_topup: '⬇️', wallet_hold: '🛍️', wallet_release: '↩️' };
  mount(view, html`
    <section class="wallet-card">
      <div class="wc-top"><span class="wc-label">رصيدك المتاح</span><span class="wc-brand">محفظة زول فود</span></div>
      <div class="wc-amount"><b class="num">${Number(w.balance).toLocaleString('en-US')}</b><span>ج.س</span></div>
      <p class="wc-hint">اشحن محفظتك مرة، وادفع طلباتك بضغطة واحدة.</p>
      ${c.enabled ? html`<button class="wc-btn" data-act="topup">＋ شحن المحفظة</button>` : html`<div class="wc-soon">⏳ شحن المحفظة بيتفتح قريباً</div>`}
    </section>
    ${w.pending.length ? html`<div class="w-note warn">⏳ ${w.pending.map((p) => html`شحن <b class="num">${moneyText(p.amount)}</b> (عملية <span class="num" dir="ltr">${p.pay_ref}</span>) قيد المراجعة`)}<br><small>بنطابق التحويل مع حساب زول فود — عادةً خلال دقائق، وبيوصلك إشعار.</small></div>` : ''}
    ${w.rejected.map((r) => html`<div class="w-note danger">✗ ما قدرنا نأكد شحن <b class="num">${moneyText(r.amount)}</b>: ${r.reason || 'التحويل غير مطابق'} — <a href="#/chat">تواصل معنا</a></div>`)}
    <h3 class="w-title">كيف تشحن محفظتك؟</h3>
    <ol class="w-steps">
      <li><span class="n">1</span><div><b>اختر المبلغ</b><small>ابتداءً من ${moneyText(c.min)}</small></div></li>
      <li><span class="n">2</span><div><b>حوّل لحساب زول فود</b><small>من بنكك أو فوري أو أي تطبيق بنكي، وأرفق الإيصال ورقم العملية.</small></div></li>
      <li><span class="n">3</span><div><b>اطلب وادفع من رصيدك</b><small>بعد ما نأكد التحويل يظهر المبلغ في رصيدك، وتدفع منه طلباتك مباشرة.</small></div></li>
    </ol>
    <p class="w-fine">الرصيد للطلبات داخل زول فود فقط. لو اتلغى طلب أو رفضه المتجر، المبلغ بيرجع لمحفظتك تلقائياً.</p>
    <h3 class="w-title">حركة المحفظة</h3>
    ${w.moves.length ? html`<div class="w-moves">${w.moves.map((m) => html`<div class="w-move"><span class="ico">${kindIcon[m.kind] || '•'}</span><div class="grow"><b>${m.title}${m.orderCode ? html` <span class="num muted">#${m.orderCode}</span>` : ''}</b><small>${fmtDateTime(m.at)}</small></div><b class="num ${m.amount > 0 ? 'green' : ''}">${m.amount > 0 ? '+' : '−'}${Number(Math.abs(m.amount)).toLocaleString('en-US')}</b></div>`)}</div>`
    : html`<p class="w-empty">لسه ما في أي حركة — أول شحن بيظهر هنا.</p>`}
    <div style="height:1.2rem"></div>`);
  bind(view, { topup: () => topupDialog(c).then((done) => { if (done) pageWallet(); }) });
}

function topupDialog(c) {
  return new Promise((resolve) => {
    const st = { amount: c.presets[0] || c.min, receipt: null };
    const m = modal({
      title: 'شحن المحفظة',
      onClose: () => resolve(false),
      body: html`<div class="w-dialog">
        <p class="w-step-t"><span class="n">1</span> اختر المبلغ</p>
        <div class="w-amounts">${c.presets.map((a, i) => html`<button type="button" class="w-amt ${i === 0 ? 'active' : ''}" data-v="${a}"><b class="num">${Number(a).toLocaleString('en-US')}</b><small>ج.س</small></button>`)}</div>
        <input class="input num" id="tamt" dir="ltr" inputmode="numeric" placeholder="أو اكتب مبلغ تاني" style="margin-top:.5rem">
        <p class="w-step-t"><span class="n">2</span> حوّل <b class="orange" id="tsum"></b> لحساب زول فود</p>
        <div class="w-acct"><div><small>البنك</small><b>${c.bank.name}</b></div>
          <div><small>رقم الحساب</small><span class="row" style="gap:.4rem;justify-content:flex-start"><b class="num" dir="ltr">${c.bank.accountNo}</b><button type="button" class="btn btn-sm btn-ghost" id="tcopy">📋 نسخ</button></span></div>
          <div><small>اسم الحساب</small><b>${c.bank.accountName}</b></div></div>
        <p class="tiny muted" style="margin-top:.4rem">تأكد إن الاسم الظاهر في تطبيقك البنكي وقت التحويل هو نفس الاسم ده.</p>
        <p class="w-step-t"><span class="n">3</span> رقم العملية وصورة الإيصال</p>
        <input class="input num" id="tref" dir="ltr" inputmode="numeric" maxlength="40" placeholder="رقم العملية من الإيصال">
        <label class="btn btn-outline btn-block" style="margin-top:.5rem"><input type="file" accept="image/*,application/pdf" id="tfile" class="sr-only">📷 إرفاق صورة الإيصال</label><div id="tprev" style="margin-top:.4rem"></div>
      </div>`,
      foot: html`<button class="btn btn-primary btn-lg btn-block" id="tsend">أرسل للمراجعة</button>`,
    });
    const el = m.el;
    const sum = () => { el.querySelector('#tsum').textContent = moneyText(st.amount); };
    sum();
    el.querySelectorAll('.w-amt').forEach((b) => b.addEventListener('click', () => { st.amount = Number(b.dataset.v); el.querySelector('#tamt').value = ''; el.querySelectorAll('.w-amt').forEach((x) => x.classList.toggle('active', x === b)); sum(); }));
    el.querySelector('#tamt').addEventListener('input', (e) => { const v = Number(String(e.target.value).replace(/[^\d]/g, '')); if (v) { st.amount = v; el.querySelectorAll('.w-amt').forEach((x) => x.classList.remove('active')); sum(); } });
    el.querySelector('#tcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(c.bank.accountNo); toast('تم نسخ رقم الحساب', 'success'); } catch { toast('انسخ الرقم يدوياً'); } });
    el.querySelector('#tfile').addEventListener('change', async (e) => {
      try {
        const f = e.target.files[0]; if (!f) return;
        st.receipt = await fileToDataUrl(f, { allowPdf: true, maxDim: 1280, quality: 0.72 });
        mount(el.querySelector('#tprev'), /^data:application\/pdf/.test(st.receipt) ? html`<span class="green small bold">✓ تم إرفاق الإيصال (PDF)</span>`
          : html`<div class="row"><img src="${st.receipt}" alt="الإيصال" style="width:64px;height:64px;object-fit:cover;border-radius:10px"><span class="green small bold">✓ تم إرفاق الإيصال</span></div>`);
      } catch (err) { st.receipt = null; errorToast(err); }
    });
    el.querySelector('#tsend').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (!(st.amount >= c.min)) throw new Error(`أقل مبلغ للشحن ${moneyText(c.min)}`);
      const ref = el.querySelector('#tref').value.trim();
      if (ref.length < 4) { el.querySelector('#tref').focus(); throw new Error('اكتب رقم عملية التحويل من الإيصال'); }
      if (!st.receipt) throw new Error('أرفق صورة إيصال التحويل');
      await api.postReliably('/api/customer/wallet/topups', { amount: st.amount, paymentRef: ref, receiptDataUrl: st.receipt });
      toast('✅ وصلنا طلب الشحن — بنأكده ويوصلك إشعار', 'success');
      m.close(); resolve(true);
    }));
  });
}

// ---------------- Boot ----------------
bindActions(top, { location: openLocation, install: installApp });
const router = createRouter([
  ['/', pageHome], ['/v/:vertical', pageVertical], ['/search', pageSearch], ['/store/:id', pageStore], ['/cart', pageCart], ['/checkout', pageCheckout], ['/errand', pageErrand],
  ['/orders', pageOrders], ['/order/:id', pageOrder], ['/account', pageAccount], ['/wallet', pageWallet], ['/services', pageServices], ['/addresses', pageAddresses], ['/complaints', pageComplaints], ['/chat', pageChat], ['/notifications', pageNotifications], ['/login', authPage('login')], ['/register', authPage('register')],
], {
  before: async () => { if (!state.meta) state.meta = await api.cached('/api/meta', 300_000, { persist: true }); },
  onRoute: (p) => {
    cleanup.forEach((fn) => { try { fn(); } catch { /* ignore */ } }); cleanup = [];
    routeCtl.abort(); routeCtl = new AbortController();
    scrollTo(0, 0);
    document.documentElement.dataset.route = p.split('/')[1] || 'home'; // lets the desktop layout size each page
    const navOf = (x) => (x.startsWith('/errand') ? '/services' : x.startsWith('/checkout') ? '/cart' : x.startsWith('/order/') ? '/orders' : /^\/(wallet|complaints|chat|notifications|addresses)/.test(x) ? '/account' : x);
    const np = navOf(p);
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === np || (a.dataset.nav !== '/' && np.startsWith(a.dataset.nav))));
    renderCartBar();
  },
});

async function boot() {
  try {
    // settings/cities and the saved addresses load together; both answer instantly from the last visit
    [state.meta] = await Promise.all([api.cached('/api/meta', 300_000, { persist: true }), loadAddresses().catch(() => {})]);
  } catch (e) { mount(view, html`<div class="empty"><div class="big">📡</div>${e.message}<br><button class="btn btn-primary" style="margin-top:1rem" data-reload>إعادة المحاولة</button></div>`); return; }
  if (!state.cityId && api.user?.cityId) state.cityId = api.user.cityId;
  if (state.cityId && !state.meta.cities.find((c) => c.id === state.cityId)) state.cityId = null;
  api.on((ev, d) => { if (ev === 'notification') { api.forget('/api/notifications'); } if (ev === 'notification') toast(`🔔 ${d.title}`, 'orange'); });
  // Back from WhatsApp after the phone reloaded the app: reopen the sign-up form to finish verification.
  if (!api.token && hasPendingVerification('customer') && location.hash !== '#/register') location.hash = '#/register'; // hashchange renders it
  else router.run();
  if (api.token) api.get('/api/me').then((d) => { api.setSession({ token: api.token, user: d.user }); enforcePasswordChange(api); syncPush(api, 'customer'); }).catch(() => {});
  registerSW('customer');
}
boot();
