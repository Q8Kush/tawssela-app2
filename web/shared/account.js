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

export function forgotPasswordDialog(supportPhone, who = 'الدعم الفني') {
  modal({
    title: 'نسيت كلمة المرور؟',
    body: html`<p style="margin-bottom:.8rem">تواصل مع ${who} وسيتم تعيين كلمة مرور مؤقتة لحسابك بعد التحقق من هويتك. عند الدخول بها سيُطلب منك اختيار كلمة مرور جديدة.</p>
      <div class="card flat row between"><span>☎️ رقم الدعم</span><b class="num" style="font-size:1.1rem">${supportPhone}</b></div>
`,
    foot: html`<a class="btn btn-primary" href="tel:${supportPhone}">اتصال</a><a class="btn btn-outline" href="https://wa.me/249${String(supportPhone).replace(/^0/, '')}" target="_blank" rel="noopener">واتساب</a><button class="btn btn-ghost" data-close>إغلاق</button>`,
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
