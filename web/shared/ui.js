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
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function mount(el, tpl) { el.innerHTML = String(tpl); return el; }

// ---------- Formatting ----------
export const CURRENCY = 'ج.س';
export const money = (n) => html`<span class="num">${Number(n || 0).toLocaleString('en-US')}</span> ${CURRENCY}`;
export const moneyText = (n) => `${Number(n || 0).toLocaleString('en-US')} ${CURRENCY}`;
const toDate = (s) => (s instanceof Date ? s : new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z'));
const dtf = new Intl.DateTimeFormat('ar-SD-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Khartoum' });
const df = new Intl.DateTimeFormat('ar-SD-u-nu-latn', { day: 'numeric', month: 'short', timeZone: 'Africa/Khartoum' });
const tf = new Intl.DateTimeFormat('ar-SD-u-nu-latn', { timeStyle: 'short', timeZone: 'Africa/Khartoum' });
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

export const VERTICAL_AR = { restaurant: 'مطعم', pharmacy: 'صيدلية', supermarket: 'سوبر ماركت' };
export const VERTICAL_EMOJI = { restaurant: '🍽️', pharmacy: '💊', supermarket: '🛒' };
export const STATUS = {
  PLACED: ['بانتظار قبول المتجر', 'amber'], PREPARING: ['قيد التحضير', 'orange'], READY_FOR_PICKUP: ['جاهز للاستلام', 'blue'],
  PICKED_UP: ['تم الاستلام', 'dark'], ON_THE_WAY: ['في الطريق', 'dark'], DELIVERED: ['تم التوصيل', 'green'], REJECTED: ['مرفوض', 'red'], CANCELLED: ['ملغي', 'red'], DELIVERY_FAILED: ['تعذّر التوصيل', 'red'],
};
export const statusBadge = (s) => html`<span class="badge ${(STATUS[s] || ['', ''])[1]}">${(STATUS[s] || [s])[0]}</span>`;
export const APPROVAL = { pending: ['قيد المراجعة', 'amber'], approved: ['معتمد', 'green'], rejected: ['مرفوض', 'red'], suspended: ['موقوف', 'dark'] };
export const approvalBadge = (s) => html`<span class="badge ${(APPROVAL[s] || ['', ''])[1]}">${(APPROVAL[s] || [s])[0]}</span>`;
export const PAYMENT_AR = { direct_store: 'الدفع مباشرة للمتجر', cod: 'الدفع عند الاستلام (نظام قديم)', bankak: 'تحويل بنكك (نظام قديم)' };
export const COURIER_STATUS_AR = { COURIER_OFFERED: 'تم إرسال العرض لمندوب', COURIER_ACCEPTED: 'المندوب قبل وفي الطريق للمتجر', RIDER_ASSIGNED: 'تم تعيين مندوب', ARRIVED_AT_STORE: 'المندوب وصل المتجر' };
/** Human label for an order including the courier sub-status while it waits at the store. */
export function orderStageAr(o) {
  if (o.status === 'READY_FOR_PICKUP') return o.courier_status ? COURIER_STATUS_AR[o.courier_status] : 'جاهز — بانتظار مندوب';
  return (STATUS[o.status] || [o.status])[0];
}
export const STATEMENT_AR = { pending_review: ['قيد المراجعة', 'amber'], awaiting_confirmation: ['بانتظار تأكيد المتجر', 'blue'], approved: ['معتمد', 'orange'], partially_settled: ['مسدّد جزئياً', 'amber'], settled: ['مسدّد', 'green'], disputed: ['معترض عليه', 'red'], cancelled: ['ملغي / معدّل', 'dark'] };
export const statementBadge = (s) => html`<span class="badge ${(STATEMENT_AR[s] || ['', ''])[1]}">${(STATEMENT_AR[s] || [s])[0]}</span>`;
export const CANCEL_STAGE_AR = { before_acceptance: 'قبل قبول المتجر', after_acceptance: 'بعد قبول المتجر', waiting_courier: 'جاهز وبانتظار مندوب', after_courier_assignment: 'بعد تعيين المندوب', after_pickup: 'بعد الاستلام' };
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
// Global delegated handlers instead of inline event attributes (blocked by the Content Security Policy).
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-print],[data-href],[data-back],[data-reload]');
  if (!el) return;
  if (el.hasAttribute('data-print')) window.print();
  else if (el.hasAttribute('data-reload')) location.reload();
  else if (el.hasAttribute('data-back')) { if (history.length > 1) history.back(); else location.hash = el.dataset.back || '#/'; }
  else if (el.dataset.href) location.hash = el.dataset.href;
});

// ---------- Overlays ----------
const stack = [];
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });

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
    body: o.querySelector('.modal-body'),
    close() {
      if (!o.isConnected) return;
      o.remove();
      stack.splice(stack.indexOf(api), 1);
      if (!stack.length) document.body.style.overflow = '';
      onClose?.();
    },
    setBody(tpl) { api.body.innerHTML = String(tpl); },
    setFoot(tpl) { const f = o.querySelector('.modal-foot'); if (f) f.innerHTML = String(tpl); },
  };
  o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) api.close(); });
  stack.push(api);
  return api;
}
export const modal = (opts) => overlay('modal', opts);
export const sheet = (opts) => overlay('sheet', opts);
export const drawer = (opts) => overlay('drawer', opts);

/** Confirmation dialog, optionally collecting a (required) text reason. Resolves to true / string / false. */
export function confirmDialog({ title = 'تأكيد', message = '', confirmText = 'تأكيد', danger = false, input = null, choices = null }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title,
      body: html`<p class="muted" style="margin-bottom:.8rem">${message}</p>
        ${choices ? html`<div class="chips wrap" style="flex-wrap:wrap;margin-bottom:.6rem">${choices.map((c) => html`<button type="button" class="chip" data-choice="${c}">${c}</button>`)}</div>` : ''}
        ${input ? html`<div class="field"><label>${input.label}</label><textarea class="input" id="cd-input" placeholder="${input.placeholder || ''}" maxlength="300"></textarea><span class="error-text hidden" id="cd-err">هذا الحقل مطلوب</span></div>` : ''}`,
      foot: html`<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cd-ok">${confirmText}</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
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
export function createRouter(routes, { onRoute } = {}) {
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
export function bindActions(root, actions, { signal } = {}) {
  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = actions[el.dataset.act];
    if (fn) { e.preventDefault(); fn(el, e); }
  }, { signal });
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
export const brand = (light = false) => html`<div class="brand ${light ? 'light' : ''}"><span class="logo">🛵</span><span>توصيلة</span></div>`;
