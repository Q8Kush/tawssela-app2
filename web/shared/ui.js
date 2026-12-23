// Shared UI toolkit: safe HTML templating, overlays, toasts, formatting, router, file helpers.

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (s) => String(s).replace(/[&<>"'`]/g, (c) => ESC[c]);
export const raw = (s) => new Safe(String(s));
const render = (v) => (v === null || v === undefined || v === false ? '' : v instanceof Safe ? v.s : Array.isArray(v) ? v.map(render).join('') : esc(String(v)));
/** Tagged template: every interpolation is HTML-escaped unless wrapped with raw() or produced by html``. */
export function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += render(v) + strings[i + 1]; });
  return new Safe(out);
}

// ---- Screen edges: keep every header and button clear of the status bar / notch / Dynamic Island on any device ----
// Some iPhones, when the app runs from the home screen, report a too-small (or zero) top safe area, so the header
// slid under the clock and its back button could not be tapped. When the page really covers the status bar
// (home-screen app, portrait, content as tall as the screen) the top inset is at least the real status-bar height.
(function safeEdges() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  try {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top,0px)';
    const fix = () => {
      if (!probe.isConnected) (document.body || document.documentElement).append(probe);
      const env = probe.getBoundingClientRect().height || 0;
      const ua = navigator.userAgent || '';
      const ios = /iPhone|iPod/.test(ua) || (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
      const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
      const portrait = window.innerHeight > window.innerWidth;
      const fullScreen = window.innerHeight >= Math.max(screen.height, screen.width) - 2; // the page is drawn under the status bar
      let min = 0;
      if (ios && standalone && portrait && fullScreen) {
        const h = Math.max(screen.height, screen.width); // CSS points
        min = h >= 874 ? 62 : h >= 852 ? 59 : h >= 812 ? 50 : /iPad|Macintosh/.test(ua) ? 24 : 20;
      }
      const top = Math.max(env, min);
      if (top !== env) document.documentElement.style.setProperty('--safe-top', `${top}px`);
      else document.documentElement.style.removeProperty('--safe-top');
    };
    const run = () => requestAnimationFrame(fix);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true }); else run();
    window.addEventListener('resize', run);
    window.addEventListener('orientationchange', () => setTimeout(run, 300));
    window.addEventListener('pageshow', run);
  } catch { /* never block the app over this */ }
})();

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function mount(el, tpl) { el.innerHTML = String(tpl); return el; }

// ---------- Formatting ----------
const EN = document.documentElement.getAttribute('lang') === 'en';
export const LOCALE = EN ? 'en-GB' : 'ar-SD-u-nu-latn';
export const CURRENCY = EN ? 'SDG' : 'ج.س';
export const money = (n) => html`<span class="num">${Number(n || 0).toLocaleString('en-US')}</span> ${CURRENCY}`;
export const moneyText = (n) => `${Number(n || 0).toLocaleString('en-US')} ${CURRENCY}`;
const toDate = (s) => (s instanceof Date ? s : new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z'));
const dtf = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Khartoum' });
const df = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', timeZone: 'Africa/Khartoum' });
const tf = new Intl.DateTimeFormat(LOCALE, { timeStyle: 'short', timeZone: 'Africa/Khartoum' });
export const fmtDateTime = (s) => (s ? dtf.format(toDate(s)) : '—');
export const fmtDay = (s) => (s ? df.format(toDate(s)) : '—');
export const fmtTime = (s) => (s ? tf.format(toDate(s)) : '—');
export function timeAgo(s) {
  const m = Math.round((Date.now() - toDate(s).getTime()) / 60000);
  if (m < 1) return 'الآن';
  if (m < 60) return `قبل ${m} د`;
  const h = Math.round(m / 60);
  if (h < 24) return `قبل ${h} س`;
  return fmtDay(s);
}

export const VERTICAL_AR = { restaurant: 'مطعم', pharmacy: 'صيدلية', supermarket: 'سوبر ماركت', beauty: 'صحة وجمال', fashion: 'أزياء' };
export const VERTICAL_EMOJI = { restaurant: '🍽️', pharmacy: '💊', supermarket: '🛒' };
export const STATUS = {
  PLACED: ['بانتظار قبول المتجر', 'amber'], PREPARING: ['قيد التحضير', 'orange'], READY_FOR_PICKUP: ['جاهز للاستلام', 'blue'],
  PICKED_UP: ['تم الاستلام', 'dark'], ON_THE_WAY: ['في الطريق', 'dark'], DELIVERED: ['تم التوصيل', 'green'], REJECTED: ['مرفوض', 'red'], CANCELLED: ['ملغي', 'red'], DELIVERY_FAILED: ['تعذّر التوصيل', 'red'],
};
export const statusBadge = (s) => html`<span class="badge ${(STATUS[s] || ['', ''])[1]}">${(STATUS[s] || [s])[0]}</span>`;
export const APPROVAL = { pending: ['قيد المراجعة', 'amber'], approved: ['معتمد', 'green'], rejected: ['مرفوض', 'red'], suspended: ['موقوف', 'dark'] };
export const approvalBadge = (s) => html`<span class="badge ${(APPROVAL[s] || ['', ''])[1]}">${(APPROVAL[s] || [s])[0]}</span>`;
export const PAYMENT_AR = { platform_bank: 'تحويل لحساب زول فود', direct_store: 'تحويل بنكي للمتجر', cod: 'الدفع عند الاستلام (نظام قديم)', bankak: 'تحويل بنكك (نظام قديم)' };
export const COURIER_STATUS_AR = { COURIER_OFFERED: 'تم إرسال العرض لمندوب', COURIER_ACCEPTED: 'المندوب قبل وفي الطريق للمتجر', RIDER_ASSIGNED: 'تم تعيين مندوب', ARRIVED_AT_STORE: 'المندوب وصل المتجر' };
/** Human label for an order including the courier sub-status while it waits at the store. */
export function orderStageAr(o) {
  if (o.status === 'READY_FOR_PICKUP') return o.courier_status ? COURIER_STATUS_AR[o.courier_status] : 'جاهز — بانتظار مندوب';
  return (STATUS[o.status] || [o.status])[0];
}
export const STATEMENT_AR = { pending_review: ['قيد المراجعة', 'amber'], awaiting_confirmation: ['بانتظار تأكيد المتجر', 'blue'], approved: ['معتمد', 'orange'], partially_settled: ['مسدّد جزئياً', 'amber'], settled: ['مسدّد', 'green'], disputed: ['معترض عليه', 'red'], cancelled: ['ملغي / معدّل', 'dark'] };
export const statementBadge = (s) => html`<span class="badge ${(STATEMENT_AR[s] || ['', ''])[1]}">${(STATEMENT_AR[s] || [s])[0]}</span>`;
export const CANCEL_STAGE_AR = { before_acceptance: 'قبل قبول المتجر', after_acceptance: 'بعد قبول المتجر', waiting_courier: 'جاهز وبانتظار مندوب', after_courier_assignment: 'بعد تعيين المندوب', after_pickup: 'بعد الاستلام' };
/** A Sudanese mobile number (09…/01…, +249…); anything else is a customer abroad. */
export const isSudanPhone = (p) => { const d = String(p || '').replace(/[\s-]/g, ''); return /^0[19]\d{8}$/.test(d) || /^(\+|00)?249\d{9}$/.test(d); };
export const VEHICLE_AR = { motorcycle: 'دراجة نارية', car: 'سيارة', bicycle: 'دراجة هوائية' };
export const DOC_AR = { commercial_registration: 'السجل التجاري', health_license: 'الترخيص الصحي / البلدي', pharmacy_permit: 'ترخيص الصيدلة', tax_id: 'الرقم الضريبي' };

/** Render image fields: "emoji:🍔", "grad:sudanese", or a URL. */
export function media(src, { cls = '', emoji = '🍽️', alt = '' } = {}) {
  const s = String(src || '');
  if (s.startsWith('emoji:')) return html`<div class="media ${cls}"><span class="emoji">${s.slice(6)}</span></div>`;
  if (s.startsWith('grad:')) return html`<div class="media ${cls} grad-${s.slice(5)}"><span class="emoji">${emoji}</span></div>`;
  if (s) return html`<div class="media ${cls}"><img src="${s}" alt="${alt}" loading="lazy" data-fallback="${emoji}"></div>`;
  return html`<div class="media ${cls}"><span class="emoji">${emoji}</span></div>`;
}
export const isEmoji = (s) => s && !/^(https?:|\/|data:|emoji:|grad:)/.test(s);
export const logo = (s, cls = 'logo') => (isEmoji(s) ? html`<div class="media ${cls}"><span class="emoji">${s}</span></div>` : media(s, { cls }));

// ---------- Toasts ----------
export function toast(msg, type = '') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), type === 'error' ? 5000 : 3200);
}
export const errorToast = (e) => toast(e?.en ? `${e.message}\n${e.en}` : (e?.message || 'حدث خطأ'), 'error');

document.addEventListener('error', (e) => {
  const img = e.target;
  if (img?.tagName === 'IMG' && img.dataset.fallback !== undefined) img.replaceWith(Object.assign(document.createElement('span'), { className: 'emoji', textContent: img.dataset.fallback }));
}, true);
// «Back» (→) walks the app's own trail of pages, never out of the app and never into a page that would bounce
// the customer forward again (the same page, sign-in, or a finished checkout) — a cart → sign-in → cart trip used
// to send «back» from the cart to the cart.
const SKIP_BACK = /^#\/(login|register|checkout|reset)/;
const pathOf = (h) => String(h || '#/').split('?')[0];
const trail = [location.hash || '#/'];
window.addEventListener('hashchange', () => {
  const h = location.hash || '#/';
  if (trail.length > 1 && trail[trail.length - 2] === h) trail.pop(); // went back to the previous page
  else if (trail[trail.length - 1] !== h) trail.push(h);
  if (trail.length > 60) trail.splice(0, trail.length - 60);
});
function backTarget(fallback) {
  const here = pathOf(location.hash);
  for (let i = trail.length - 2; i >= 0; i--) {
    const h = trail[i];
    if (pathOf(h) !== here && !SKIP_BACK.test(h)) { trail.length = i + 2; return h; } // keep the target just below the current page
  }
  return fallback || '#/';
}
// Global delegated handlers instead of inline event attributes (blocked by the Content Security Policy).
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-print],[data-href],[data-back],[data-reload]');
  if (!el) return;
  if (el.hasAttribute('data-print')) window.print();
  else if (el.hasAttribute('data-reload')) location.reload();
  else if (el.hasAttribute('data-back')) location.hash = backTarget(el.dataset.back);
  else if (el.dataset.href) location.hash = el.dataset.href;
});

// ---------- Overlays ----------
const stack = [];
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });
// Leaving a page (back button, link, swipe) closes its dialogs: a dialog left over a new page would block every tap.
window.addEventListener('hashchange', () => { for (const m of [...stack]) if (m.hash !== location.hash) m.close(); });

function overlay(kind, { title = '', body = '', foot = '', wide = false, onClose } = {}) {
  const o = document.createElement('div');
  o.className = `overlay ${kind === 'modal' ? 'ov-modal' : kind}`;
  const head = title ? html`<div class="modal-head"><h3>${title}</h3><button class="icon-btn" data-close aria-label="إغلاق">✕</button></div>` : '';
  const inner = html`${head}<div class="modal-body">${body}</div>${foot ? html`<div class="modal-foot">${foot}</div>` : ''}`;
  o.innerHTML = String(kind === 'sheet' ? html`<div class="sheet-panel"><div class="sheet-grip"></div>${inner}</div>`
    : kind === 'drawer' ? html`<div class="drawer-panel">${inner}</div>` : html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${inner}</div>`);
  document.body.appendChild(o);
  document.body.style.overflow = 'hidden';
  const api = {
    el: o,
    hash: location.hash,
    body: o.querySelector('.modal-body'),
    close() {
      if (!o.isConnected) return;
      o.remove();
      stack.splice(stack.indexOf(api), 1);
      if (!stack.length) document.body.style.overflow = '';
      onClose?.();
    },
    setBody(tpl) { api.body.innerHTML = String(tpl); },
    setFoot(tpl) {
      let f = o.querySelector('.modal-foot');
      if (!f) { f = document.createElement('div'); f.className = 'modal-foot'; api.body.after(f); } // panels opened without a footer still get their action buttons
      f.innerHTML = String(tpl);
    },
  };
  o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) api.close(); });
  stack.push(api);
  return api;
}
export const modal = (opts) => overlay('modal', opts);
export const sheet = (opts) => overlay('sheet', opts);
export const drawer = (opts) => overlay('drawer', opts);

/** Confirmation dialog, optionally collecting a (required) text reason. Resolves to true / string / false. */
export function confirmDialog({ title = 'تأكيد', message = '', confirmText = 'تأكيد', cancelText = 'إلغاء', danger = false, input = null, choices = null }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title,
      body: html`<p class="muted" style="margin-bottom:.8rem">${message}</p>
        ${choices ? html`<div class="chips wrap" style="flex-wrap:wrap;margin-bottom:.6rem">${choices.map((c) => html`<button type="button" class="chip" data-choice="${c}">${c}</button>`)}</div>` : ''}
        ${input ? html`<div class="field"><label>${input.label}</label><textarea class="input" id="cd-input" placeholder="${input.placeholder || ''}" maxlength="300"></textarea><span class="error-text hidden" id="cd-err">هذا الحقل مطلوب</span></div>` : ''}`,
      foot: html`<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cd-ok">${confirmText}</button><button class="btn btn-ghost" data-close>${cancelText}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    m.el.querySelectorAll('[data-choice]').forEach((b) => b.addEventListener('click', () => {
      m.el.querySelectorAll('[data-choice]').forEach((x) => x.classList.toggle('active', x === b));
      const t = m.el.querySelector('#cd-input'); if (t) t.value = b.dataset.choice;
    }));
    m.el.querySelector('#cd-ok').addEventListener('click', () => {
      let val = true;
      if (input) {
        val = m.el.querySelector('#cd-input').value.trim();
        if (input.required && val.length < (input.min || 2)) { m.el.querySelector('#cd-err').classList.remove('hidden'); return; }
      }
      done = true; m.close(); resolve(val);
    });
    setTimeout(() => m.el.querySelector('#cd-input')?.focus(), 50);
  });
}

// ---------- Forms ----------
/** Collect named fields of a form into an object. Checkboxes → boolean, data-type=number → Number, empty → null. */
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (out[el.name] ||= []); if (el.checked) out[el.name].push(el.dataset.type === 'number' ? Number(el.value) : el.value); } else out[el.name] = el.checked; continue; }
    if (el.type === 'radio') { if (el.checked) out[el.name] = el.dataset.type === 'number' ? Number(el.value) : el.value; continue; }
    const v = el.value.trim();
    out[el.name] = v === '' ? null : el.dataset.type === 'number' ? Number(v) : v;
  }
  return out;
}
/** Wrap an async action on a button with a loading state + error toast. */
export async function busy(btn, fn) {
  if (btn?.disabled) return;
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:18px;height:18px;border-width:2px"></span>'; }
  try { return await fn(); } catch (e) { errorToast(e); return undefined; } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

/** Read a file into a data URL. Images are downscaled/compressed to JPEG; PDFs pass through. */
export function fileToDataUrl(file, { maxDim = 1400, quality = 0.82, allowPdf = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('لم يتم اختيار ملف'));
    if (file.type === 'application/pdf') {
      if (!allowPdf) return reject(new Error('يرجى اختيار صورة'));
      if (file.size > 5 * 1048576) return reject(new Error('الحد الأقصى لحجم الملف 5 ميجابايت'));
      const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); return undefined;
    }
    if (!/^image\//.test(file.type)) return reject(new Error('نوع الملف غير مدعوم'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذر قراءة الصورة')); };
    img.src = url;
  });
}

// ---------- Router (hash based) ----------
export function createRouter(routes, { onRoute, before } = {}) {
  const compiled = routes.map(([pattern, fn]) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/?]+)'; }) + '/?$');
    return { re, keys, fn };
  });
  async function run() {
    const full = location.hash.slice(1) || '/';
    const [p, qs] = full.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    for (const r of compiled) {
      const m = p.match(r.re);
      if (m) {
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        onRoute?.(p);
        // e.g. load the app's settings again if the first attempt failed (weak network), instead of crashing a page.
        if (before) { try { await before(); } catch (e) { errorToast(e); return; } }
        try { await r.fn({ params, query, path: p }); } catch (e) { console.error(e); errorToast(e); }
        return;
      }
    }
    location.hash = '#/';
  }
  window.addEventListener('hashchange', run);
  return { run, go: (h) => { if (location.hash === h) run(); else location.hash = h; } };
}

export const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/** Delegated click actions: <button data-act="name" data-id="1"> → actions.name(el, event). */
/**
 * Buttons with data-act="name" call actions[name](el, event).
 * Safe to call again on every re-render of the same container (pages that refresh themselves): the click listener is
 * attached ONCE per container and only the action table is swapped — otherwise each refresh would add one more
 * listener and a single tap would run the action many times (e.g. a stack of identical dialogs that seems "stuck").
 * While an action is running its button ignores further taps, and a failure is shown instead of silently freezing.
 */
export function bindActions(root, actions, { signal } = {}) {
  if (root.__twBound && !root.__twBound.signal.aborted) {
    // Same container, same page: newer closures replace older ones of the same name; other actions are kept.
    root.__twActions = { ...root.__twActions, ...actions };
    return;
  }
  root.__twActions = { ...actions };
  const ctl = new AbortController();
  root.__twBound = { signal: ctl.signal };
  signal?.addEventListener('abort', () => { ctl.abort(); if (root.__twBound?.signal === ctl.signal) { root.__twBound = null; root.__twActions = null; } }, { once: true });
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = root.__twActions?.[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    if (el.__twRunning) return; // ignore double taps while the first one is still working
    el.__twRunning = true;
    el.setAttribute('aria-busy', 'true');
    try { await fn(el, e); } catch (err) { console.error(err); errorToast(err); } finally { el.__twRunning = false; el.removeAttribute('aria-busy'); }
  }, { signal: ctl.signal });
}

/** Short alert tone for incoming orders (WebAudio; no asset needed). */
let audioCtx;
export function beep(times = 3) {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = i % 2 ? 660 : 880;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.4, audioCtx.currentTime + i * 0.35 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + i * 0.35 + 0.3);
      o.connect(g).connect(audioCtx.destination);
      o.start(audioCtx.currentTime + i * 0.35); o.stop(audioCtx.currentTime + i * 0.35 + 0.32);
    }
  } catch { /* audio unavailable */ }
}

export const stars = (n) => html`<span class="orange" aria-label="${n} من 5">${'★'.repeat(Math.round(n || 0))}<span style="color:var(--gray-200)">${'★'.repeat(5 - Math.round(n || 0))}</span></span>`;
/** ZOL FOOD wordmark: «zol» with the gold smile, and the Arabic name. Coloured with each app's own brand colour. */
/** The ZOL FOOD logo: speed lines + «Z» box riding a scooter, with the wordmark. Colours come from CSS (--logo-*). */
export const BRAND_INNER = '<svg class="zol-mark" viewBox="0 0 108 66" aria-hidden="true"><g fill="none" stroke-linecap="round" stroke-linejoin="round"><path class="zm-l" d="M3 15.5h9M1 23.5h9"/><rect class="zm-b" x="17" y="5" width="30" height="26" rx="6"/><path class="zm-z" d="M26 12H38L26 24H38"/><path class="zm-i" d="M30 51H75Q83 51 87.2 39M81 9.5L93 51M81 9.5H90"/><circle class="zm-i" cx="30" cy="51" r="9"/><circle class="zm-i" cx="93" cy="51" r="10"/></g></svg><span class="zol-text" aria-hidden="true"><span class="zol-en">ZOL FOOD</span><span class="zol-ar">زول فود</span></span>';
export const brand = (light = false) => html`<div class="brand ${light ? 'light' : ''}" role="img" aria-label="زول فود ZOL FOOD">${raw(BRAND_INNER)}</div>`;

// ---------- Show / hide password (eye button) ----------
// Every password field in every portal gets a small eye button automatically, including fields added later.
const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.6 5.1A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.9 8.3 2 12 2 12s3.6 7 10 7a10.6 10.6 0 0 0 5.4-1.5M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
export function addPasswordToggle(input) {
  if (!input || input.dataset.pwToggle) return;
  input.dataset.pwToggle = '1';
  const wrap = document.createElement('span');
  wrap.className = 'pw-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pw-eye';
  btn.setAttribute('aria-label', 'إظهار كلمة المرور');
  btn.title = 'إظهار كلمة المرور';
  btn.innerHTML = EYE;
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the keyboard open on phones
  btn.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF : EYE;
    const label = show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
    btn.setAttribute('aria-label', label); btn.title = label;
    btn.setAttribute('aria-pressed', String(show));
  });
  wrap.appendChild(btn);
}
function scanPasswords(root) {
  if (root.matches?.('input[type=password]')) addPasswordToggle(root);
  root.querySelectorAll?.('input[type=password]:not([data-pw-toggle])').forEach(addPasswordToggle);
}
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  const start = () => {
    scanPasswords(document.body);
    new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) scanPasswords(n); })
      .observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
}

// ---------------- Weak / no network ----------------
// A bar at the top while the phone is offline (the app keeps showing the last saved screens), a note when it comes
// back, and a one-time notice when a screen is shown from the saved copy because the server could not be reached.
(function netWatch() {
  if (typeof window === 'undefined' || window.__twNet) return;
  window.__twNet = true;
  const bar = () => {
    let b = document.getElementById('net-bar');
    if (!navigator.onLine) {
      if (!b) {
        b = Object.assign(document.createElement('div'), { id: 'net-bar', role: 'status' });
        b.textContent = document.documentElement.lang === 'en' ? '📴 No internet — showing your last saved screens' : '📴 ما في إنترنت — بنعرض آخر بيانات محفوظة، وأي حاجة ترسلها بنكمّلها أول ما النت يرجع';
        document.body.appendChild(b);
      }
    } else if (b) { b.remove(); toast(document.documentElement.lang === 'en' ? 'Back online ✓' : 'رجع الإنترنت ✓', 'success'); }
  };
  window.addEventListener('offline', bar);
  window.addEventListener('online', bar);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar); else bar();
  let told = 0;
  window.addEventListener('tw:stale', () => { if (Date.now() - told > 60000) { told = Date.now(); toast(document.documentElement.lang === 'en' ? 'Weak connection — showing saved data' : 'الشبكة ضعيفة — بنعرض آخر بيانات محفوظة', 'info'); } });
})();

/**
 * Register the portal's service worker and move to a new release as soon as it is installed: an open page keeps
 * its old code in memory, so the page reloads itself — at once if the person is not typing in a form or dialog,
 * otherwise at their next screen change — so old code never meets new data.
 */
export function registerSW(portal) {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register(`/${portal}/sw.js`, { scope: `/${portal}/` }).catch(() => {});
  let done = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || done) return; // first install: nothing old is running
    done = true;
    const busy = () => document.querySelector('.overlay') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (!busy()) return location.reload();
    window.addEventListener('hashchange', () => location.reload(), { once: true });
  });
}
