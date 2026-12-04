// Shared account helpers: password change / forced change, forgot-password help, terms consent, push notifications.
import { html, modal, toast, busy, formData } from './ui.js';

/** Change-password dialog. With force=true it cannot be dismissed until the password is changed. */
export function changePasswordDialog(api, { force = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title: force ? 'يجب تغيير كلمة المرور' : 'تغيير كلمة المرور',
      body: html`${force ? html`<div class="alert warn" style="margin-bottom:.8rem">تم تعيين كلمة مرور مؤقتة لحسابك. اختر كلمة مرور جديدة للمتابعة.</div>` : ''}
        <form id="cpf">
          <div class="field"><label>كلمة المرور الحالية${force ? ' (المؤقتة)' : ''}</label><input class="input" type="password" name="current" required autocomplete="current-password"></div>
          <div class="field"><label>كلمة المرور الجديدة</label><input class="input" type="password" name="next" required minlength="8" autocomplete="new-password"><span class="hint">8 أحرف على الأقل</span></div>
          <div class="field"><label>تأكيد كلمة المرور الجديدة</label><input class="input" type="password" name="confirm" required minlength="8" autocomplete="new-password"></div>
        </form>`,
      foot: html`<button class="btn btn-primary" id="cp-ok">حفظ كلمة المرور</button>${force ? '' : html`<button class="btn btn-ghost" data-close>إلغاء</button>`}`,
      // A forced change cannot be dismissed: closing re-opens the dialog.
      onClose: () => { if (!done) resolve(force ? changePasswordDialog(api, { force: true }) : false); },
    });
    if (force) {
      m.el.querySelector('[data-close]')?.remove();
      m.el.addEventListener('click', (e) => { if (e.target === m.el) e.stopImmediatePropagation(); }, true);
    }
    const f = m.el.querySelector('#cpf');
    m.el.querySelector('#cp-ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (!f.reportValidity()) return;
      const b = formData(f);
      if (b.next !== b.confirm) throw new Error('كلمتا المرور غير متطابقتين');
      const r = await api.post('/api/me/password', { current: b.current, next: b.next });
      // Other devices are signed out; this device continues with the fresh token.
      if (api.user) api.setSession({ token: r.token || api.token, user: { ...api.user, mustChangePassword: false } });
      done = true;
      m.el.remove(); document.body.style.overflow = '';
      toast('تم تغيير كلمة المرور', 'success');
      resolve(true);
    }));
  });
}

/** After login: force a change when the account has a temporary password. */
export async function enforcePasswordChange(api) {
  if (api.user?.mustChangePassword) await changePasswordDialog(api, { force: true });
}

/**
 * Forgot password: the user writes "نسيت كلمة المرور" from their registered WhatsApp number to Tawseela's business
 * number; Sarah (customer service) replies there with a one-time link to choose a new password.
 * Falls back to calling support when WhatsApp recovery is not configured.
 */
export async function forgotPasswordDialog(supportPhone, who = 'الدعم الفني') {
  let help = { whatsapp: '', text: 'نسيت كلمة المرور' };
  try { const r = await fetch('/api/auth/password-help'); if (r.ok) help = await r.json(); } catch { /* offline: show support only */ }
  const sup = supportPhone ? html`<div class="card flat row between" style="margin-top:.8rem"><span>☎️ رقم الدعم</span><b class="num" style="font-size:1.05rem">${supportPhone}</b></div>` : '';
  if (!help.whatsapp) {
    modal({
      title: 'نسيت كلمة المرور؟',
      body: html`<p style="margin-bottom:.4rem">تواصل مع ${who} وسيتم تعيين كلمة مرور مؤقتة لحسابك بعد التحقق من هويتك.</p>${sup}`,
      foot: html`${supportPhone ? html`<a class="btn btn-primary" href="tel:${supportPhone}">اتصال</a>` : ''}<button class="btn btn-ghost" data-close>إغلاق</button>`,
    });
    return;
  }
  const link = `https://wa.me/${help.whatsapp}?text=${encodeURIComponent(help.text)}`;
  modal({
    title: 'نسيت كلمة المرور؟',
    body: html`<div class="row" style="gap:.6rem;align-items:flex-start;margin-bottom:.7rem"><span style="font-size:1.8rem">🎧</span>
        <p style="margin:0">سارة من خدمة العملاء حتساعدك ترجع حسابك عن طريق واتساب، بنفس الرقم اللي سجلت بيه.</p></div>
      <ol style="padding-inline-start:1.2rem;line-height:1.9;margin:0 0 .6rem">
        <li>اضغط «استرجاع عبر واتساب» تحت.</li>
        <li>أرسل الرسالة الجاهزة من <b>رقمك المسجّل</b> في زول فود.</li>
        <li>بيوصلك رابط، افتحه واكتب كلمة مرور جديدة.</li>
      </ol>
      <div class="alert info small">الرابط بيتبعت بس لرقم الواتساب المسجل في الحساب، وصالح 15 دقيقة ولمرة واحدة.</div>`,
    foot: html`<a class="btn btn-primary" href="${link}" target="_blank" rel="noopener">استرجاع عبر واتساب</a><button class="btn btn-ghost" data-close>إغلاق</button>`,
  });
}

export const termsField = () => html`<label class="check" style="align-items:flex-start;margin:.4rem 0 .8rem"><input type="checkbox" name="acceptTerms" required>
  <span class="small">أوافق على <a class="orange bold" href="/legal/terms.html" target="_blank" rel="noopener">الشروط والأحكام</a> و<a class="orange bold" href="/legal/privacy.html" target="_blank" rel="noopener">سياسة الخصوصية</a></span></label>`;

// ---------------- Web Push ----------------
const urlB64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...b].map((c) => c.charCodeAt(0))); };
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

/** 'on' | 'off' | 'denied' | 'install' (iOS needs home-screen install) | 'unsupported' */
export async function pushStatus(portal) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIOS() && !standalone() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const reg = await navigator.serviceWorker.getRegistration(`/${portal}/`);
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === 'granted' ? 'on' : 'off';
  } catch { return 'off'; }
}

export async function enablePush(api, portal) {
  const st = await pushStatus(portal);
  if (st === 'install') throw new Error('على الآيفون: أضف التطبيق إلى الشاشة الرئيسية أولاً (زر المشاركة ← إضافة إلى الشاشة الرئيسية)، ثم افتحه من الأيقونة وفعّل الإشعارات');
  if (st === 'unsupported') throw new Error('هذا المتصفح لا يدعم الإشعارات');
  if (st === 'denied') throw new Error('الإشعارات محظورة لهذا الموقع. فعّلها من إعدادات المتصفح');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('لم يتم منح إذن الإشعارات');
  const reg = await navigator.serviceWorker.register(`/${portal}/sw.js`, { scope: `/${portal}/` });
  await navigator.serviceWorker.ready;
  const { publicKey } = await api.get('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(publicKey) });
  const j = sub.toJSON();
  await api.post('/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
  toast('تم تفعيل الإشعارات على هذا الجهاز 🔔', 'success');
  return true;
}

export async function disablePush(api, portal) {
  const reg = await navigator.serviceWorker.getRegistration(`/${portal}/`);
  const sub = await reg?.pushManager.getSubscription();
  if (sub) { await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  toast('تم إيقاف الإشعارات على هذا الجهاز');
}

/** Keep the server's subscription linked to the logged-in user (e.g. after switching accounts). */
export async function syncPush(api, portal) {
  try {
    if (!api.token || (await pushStatus(portal)) !== 'on') return;
    const reg = await navigator.serviceWorker.getRegistration(`/${portal}/`);
    const j = (await reg.pushManager.getSubscription()).toJSON();
    await api.post('/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
  } catch { /* ignore */ }
}

/** A toggle row: label + button reflecting the current state. Call wirePushToggle(el) after mounting. */
export const pushRow = () => html`<div class="row between" id="push-row"><span>🔔 إشعارات الجوال (حتى والتطبيق مغلق)</span><button class="btn btn-sm btn-outline" id="push-btn" type="button">…</button></div><p class="hint hidden" id="push-hint"></p>`;
export async function wirePushToggle(root, api, portal) {
  const btn = root.querySelector('#push-btn'), hint = root.querySelector('#push-hint');
  if (!btn) return;
  const paint = async () => {
    const st = await pushStatus(portal);
    btn.textContent = st === 'on' ? 'مفعّلة ✓ (إيقاف)' : 'تفعيل';
    btn.className = `btn btn-sm ${st === 'on' ? 'btn-outline' : 'btn-primary'}`;
    const msg = { install: 'على الآيفون: أضف التطبيق للشاشة الرئيسية أولاً ثم فعّل الإشعارات من داخله.', denied: 'الإشعارات محظورة — فعّلها من إعدادات المتصفح.', unsupported: 'المتصفح لا يدعم الإشعارات.' }[st];
    hint.textContent = msg || ''; hint.classList.toggle('hidden', !msg);
    btn.dataset.state = st;
  };
  btn.addEventListener('click', () => busy(btn, async () => { if (btn.dataset.state === 'on') await disablePush(api, portal); else await enablePush(api, portal); }).then(paint));
  await paint();
}

/**
 * «حذف حسابي»: shows what still blocks deletion (open orders, balances, cases), otherwise explains what is erased and
 * what is kept, and asks for the password + the word «حذف». Resolves true when the account was deleted.
 */
export async function deleteAccountDialog(api, { roleWord = 'حسابك' } = {}) {
  let blockers = [];
  try { ({ blockers } = await api.get('/api/me/deletion')); } catch (e) { toast(e.message || 'تعذر التحقق الآن', 'error'); return false; }
  if (blockers.length) {
    modal({ title: 'لا يمكن حذف الحساب الآن', body: html`<p class="small" style="margin-bottom:.6rem">لازم تكتمل هذه الأمور أولاً:</p><ul class="small" style="padding-inline-start:1.1rem;line-height:1.9">${blockers.map((b) => html`<li>${b}</li>`)}</ul>
      <p class="tiny muted" style="margin-top:.6rem">لو محتاج مساعدة، تواصل معنا من «تواصل مع الموظفين».</p>`, foot: html`<button class="btn btn-primary" data-close>حسناً</button>` });
    return false;
  }
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title: '⚠️ حذف الحساب نهائياً',
      body: html`<div class="alert danger small" style="margin-bottom:.7rem">هذا الإجراء نهائي ولا يمكن التراجع عنه.</div>
        <p class="small"><b>سيُحذف:</b> اسمك ورقم هاتفك وبريدك، عناوينك، ${roleWord === 'متجرك' ? 'مستندات المتجر وبيانات الحساب البنكي، وسيُخفى المتجر من التطبيق' : roleWord === 'حسابك كمندوب' ? 'مستنداتك وصورتك وموقعك' : 'الوصفات الطبية وموقعك الدقيق'}، والإشعارات والمحادثات، وستخرج من كل الأجهزة.</p>
        <p class="small" style="margin-top:.4rem"><b>سيبقى بدون بياناتك الشخصية:</b> سجل الطلبات والمبالغ، لأنه سجل مالي يحتاجه المتجر والمحاسبة.</p>
        <p class="small" style="margin-top:.4rem">بعد الحذف يمكنك التسجيل من جديد بنفس الرقم كحساب جديد.</p>
        <form id="daf" style="margin-top:.8rem">
          <div class="field"><label>كلمة المرور</label><input class="input" type="password" name="password" required autocomplete="current-password"></div>
          <div class="field"><label>للتأكيد اكتب كلمة: حذف</label><input class="input" name="confirm" required autocomplete="off"></div>
        </form>`,
      foot: html`<button class="btn btn-danger" id="da-ok">حذف حسابي نهائياً</button><button class="btn btn-ghost" data-close>إلغاء</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    const f = m.el.querySelector('#daf');
    m.el.querySelector('#da-ok').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (!f.reportValidity()) return;
      const b = formData(f);
      if (String(b.confirm).trim() !== 'حذف') throw new Error('اكتب كلمة «حذف» للتأكيد');
      await api.post('/api/me/delete', { password: b.password, confirm: b.confirm });
      done = true;
      m.el.remove(); document.body.style.overflow = '';
      api.setSession(null);
      toast('تم حذف حسابك. نتمنى نشوفك تاني 🌷', 'success');
      resolve(true);
    }));
  });
}
