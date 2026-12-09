// WhatsApp phone verification widget used by every registration form (customer, merchant, courier).
import { html, raw } from './ui.js';

// A WhatsApp verification in progress survives the trip to WhatsApp and back: phones often reload or kill the page
// while the user is in WhatsApp, so the private reference is kept on this device for up to 15 minutes.
const KEY = (role) => `tw_otp_pending_${role}`;
const KEEP_MS = 15 * 60e3;
function loadPending(role) {
  try {
    const p = JSON.parse(localStorage.getItem(KEY(role)) || 'null');
    if (p && p.ref && Date.now() - p.savedAt < KEEP_MS) return p;
    localStorage.removeItem(KEY(role));
  } catch { /* storage blocked */ }
  return null;
}
const savePending = (role, p) => { try { localStorage.setItem(KEY(role), JSON.stringify({ ...p, savedAt: p.savedAt || Date.now() })); } catch { /* storage blocked */ } };
const clearPending = (role) => { try { localStorage.removeItem(KEY(role)); } catch { /* storage blocked */ } };
/** True when this device has a WhatsApp verification in progress for this role (the app should reopen the sign-up form). */
export const hasPendingVerification = (role) => !!loadPending(role);

// Country of the phone number: Sudan by default; Sudanese abroad pick their country and type their usual number.
export const COUNTRIES = [['249', '🇸🇩 السودان'], ['966', '🇸🇦 السعودية'], ['971', '🇦🇪 الإمارات'], ['974', '🇶🇦 قطر'], ['965', '🇰🇼 الكويت'], ['968', '🇴🇲 عُمان'], ['973', '🇧🇭 البحرين'],
  ['20', '🇪🇬 مصر'], ['44', '🇬🇧 بريطانيا'], ['1', '🇺🇸 أمريكا / كندا'], ['49', '🇩🇪 ألمانيا'], ['353', '🇮🇪 أيرلندا'], ['61', '🇦🇺 أستراليا'], ['90', '🇹🇷 تركيا'], ['211', '🇸🇸 جنوب السودان'], ['251', '🇪🇹 إثيوبيا'], ['256', '🇺🇬 يوغندا'], ['254', '🇰🇪 كينيا']];
/** The number as the server expects it: Sudanese as typed (09…), others with the country code (+966…). */
export function composePhone(cc, raw) {
  const d = String(raw || '').replace(/[\s\-().]/g, '');
  if (!d || d.startsWith('+') || d.startsWith('00') || cc === '249') return d;
  return `+${cc}${d.replace(/^0+/, '')}`;
}
export const countrySelect = (attrs = '') => html`<select class="input cc-select" dir="ltr" aria-label="الدولة" ${attrs ? raw(attrs) : ''} style="width:6.4rem;flex:none;padding-inline:.5rem;text-align:left;direction:ltr;unicode-bidi:plaintext">${COUNTRIES.map(([cc, n]) => { const [flag, ...name] = n.split(' '); return html`<option value="${cc}" title="${name.join(' ')}">${flag} +${cc}</option>`; })}</select>`;
/** Phone field for sign-in forms (country + number); read it with readPhone(form). */
export const phoneLoginField = () => html`<div class="field"><label>رقم الهاتف</label><div class="row" style="gap:.5rem">${countrySelect('data-cc')}<input class="input grow" name="phone" dir="ltr" inputmode="tel" placeholder="09xxxxxxxx" required autocomplete="tel"></div>
  <span class="hint">برة السودان؟ اختار دولتك واكتب رقمك العادي.</span></div>`;
export const readPhone = (form) => composePhone(form.querySelector('[data-cc]')?.value || '249', form.querySelector('[name=phone]').value);

/** Markup for the phone + WhatsApp code block. Place inside the registration <form>. */
export const phoneOtpField = () => html`<div class="otp-box" data-otp>
  <div class="field"><label>رقم الهاتف (واتساب)</label>
    <div class="row" style="gap:.5rem">${countrySelect('data-otp-cc')}<input class="input grow" dir="ltr" inputmode="tel" placeholder="09xxxxxxxx" required pattern="[+0-9 ]{7,20}" autocomplete="tel" data-otp-phone><input type="hidden" name="phone">
      <button type="button" class="btn btn-dark" data-otp-send style="white-space:nowrap">إرسال الرمز</button></div>
    <span class="tiny muted" style="display:block;margin-top:.3rem">مغترب؟ اختار دولتك واكتب رقم واتسابك العادي — تقدر تطلب لأهلك في السودان.</span>
    <span class="hint">سنرسل رمز تفعيل من 6 أرقام إلى واتساب على هذا الرقم · A 6-digit code will be sent to this number on WhatsApp</span></div>
  <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;clip-path:inset(50%)">
  <div class="field hidden" data-otp-step><label>رمز التحقق من واتساب</label>
    <div class="row" style="gap:.5rem"><input class="input grow num" dir="ltr" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="••••••" data-otp-code style="letter-spacing:.4em;text-align:center;font-size:1.2rem">
      <button type="button" class="btn btn-primary" data-otp-verify>تأكيد</button></div>
    <span class="hint" data-otp-hint></span></div>
  <div class="field hidden" data-otp-inbound style="text-align:center">
    <label>أرسل هذا الرمز من واتساب على نفس الرقم · Send this code from WhatsApp on the same number</label>
    <div class="num" dir="ltr" data-otp-show style="font-size:1.8rem;letter-spacing:.35em;font-weight:800;margin:.4rem 0"></div>
    <a class="btn btn-primary btn-block" data-otp-wa target="_blank" rel="noopener" href="#">افتح واتساب وأرسل الرسالة · Open WhatsApp</a>
    <span class="hint" data-otp-wait style="display:block;margin-top:.5rem"></span></div>
  <div class="alert hidden small" data-otp-msg style="margin-bottom:.8rem"></div>
</div>`;

/**
 * Wire the widget. role: 'customer' | 'merchant' | 'courier'.
 * Returns { token(): string|null, phone(): string } — registration must send token as phoneVerification.
 */
export function wirePhoneOtp(root, api, role) {
  const box = root.querySelector('[data-otp]');
  const $ = (s) => box.querySelector(s);
  const phoneEl = $('[data-otp-phone]'), sendBtn = $('[data-otp-send]'), step = $('[data-otp-step]'), codeEl = $('[data-otp-code]'), verifyBtn = $('[data-otp-verify]'), hint = $('[data-otp-hint]'), msg = $('[data-otp-msg]');
  const inbound = $('[data-otp-inbound]'), showCode = $('[data-otp-show]'), waBtn = $('[data-otp-wa]'), waitHint = $('[data-otp-wait]');
  const ccEl = $('[data-otp-cc]'), hidden = box.querySelector('input[type=hidden][name=phone]');
  const full = () => composePhone(ccEl?.value || '249', phoneEl.value);
  const sync = () => { if (hidden) hidden.value = full(); };
  phoneEl.addEventListener('input', sync); ccEl?.addEventListener('change', () => { sync(); if (verifiedPhone && full() !== verifiedPhone) reset(); });
  let token = null, verifiedPhone = null, otpId = null, timer = null, poll = null, left = 0, lastTried = '', mode = 'template';

  const show = (text, type = 'info') => { msg.className = `alert ${type} small`; msg.textContent = text; msg.style.whiteSpace = 'pre-line'; };
  const hideMsg = () => { msg.className = 'alert hidden small'; };
  const fail = (e) => show(e.en ? `${e.message}\n${e.en}` : e.message, 'danger');
  const stopTimers = () => { clearInterval(timer); clearInterval(poll); };
  const countdown = (sec) => {
    left = sec; sendBtn.disabled = true;
    clearInterval(timer);
    const tick = () => {
      if (left <= 0) { clearInterval(timer); sendBtn.disabled = false; sendBtn.textContent = 'إعادة الإرسال'; hint.textContent = 'لم يصلك الرمز؟ يمكنك إعادة الإرسال الآن · Didn’t get it? You can resend now'; return; }
      sendBtn.textContent = `${left} ث`; hint.textContent = `الرمز صالح 5 دقائق · Code valid for 5 minutes — إعادة الإرسال بعد ${left} ثانية`; left -= 1;
    };
    tick(); timer = setInterval(tick, 1000);
  };
  const reset = () => { clearPending(role); token = null; verifiedPhone = null; phoneEl.readOnly = false; sendBtn.classList.remove('hidden'); step.classList.add('hidden'); inbound.classList.add('hidden'); hideMsg(); stopTimers(); sendBtn.disabled = false; sendBtn.textContent = 'إرسال الرمز'; };

  api.get('/api/auth/otp/config').then((c) => {
    mode = c.mode || 'template';
    if (mode === 'inbound') { sendBtn.textContent = 'تحقق عبر واتساب'; box.querySelector('.hint').textContent = 'ستُرسل رمزاً من واتساب على هذا الرقم إلى رقم زول فود · You will send a code from this WhatsApp number to Tawseela'; }
    if (!c.enabled) { sendBtn.disabled = true; show('التسجيل متوقف مؤقتاً: خدمة التحقق عبر واتساب لم تُفعَّل بعد.\nRegistration is temporarily unavailable: WhatsApp verification is not configured yet.', 'warn'); }
  }).catch(() => {});

  phoneEl.addEventListener('input', () => { if (verifiedPhone && full() !== verifiedPhone) reset(); });

  sendBtn.addEventListener('click', async () => {
    if (!phoneEl.reportValidity()) return;
    sendBtn.disabled = true; hideMsg();
    try {
      const r = await api.post('/api/auth/otp/send', { phone: full(), role, website: box.querySelector('[name=website]').value });
      if (r.mode === 'inbound') { startInbound(r); return; }
      otpId = r.otpId; lastTried = '';
      step.classList.remove('hidden'); codeEl.value = ''; codeEl.focus();
      show(`أرسلنا رمز التحقق إلى واتساب على الرقم ${r.to}\nWe sent a verification code to WhatsApp ${r.to}`, 'info');
      countdown(r.resendIn);
      // Watch delivery status reported by WhatsApp (failed delivery -> tell the user and allow resend at once).
      clearInterval(poll);
      let n = 0;
      poll = setInterval(async () => {
        if (++n > 20 || token) { clearInterval(poll); return; }
        try {
          const s = await api.get(`/api/auth/otp/${otpId}/status?phone=${encodeURIComponent(full())}`);
          if (s.status === 'failed') { clearInterval(poll); clearInterval(timer); sendBtn.disabled = false; sendBtn.textContent = 'إعادة الإرسال'; show(`${s.error}\n${s.errorEn}`, 'danger'); }
          if (s.status === 'delivered' || s.status === 'read') { clearInterval(poll); hint.textContent = '✓ تم تسليم الرسالة على واتساب · Delivered on WhatsApp'; }
        } catch { /* ignore */ }
      }, 4000);
    } catch (e) {
      sendBtn.disabled = false;
      if (e.details?.retryAfter) countdown(e.details.retryAfter);
      fail(e);
    }
  });

  const verified = (t) => {
    token = t; verifiedPhone = full();
    stopTimers(); phoneEl.readOnly = true; step.classList.add('hidden'); inbound.classList.add('hidden'); sendBtn.classList.add('hidden');
    show('✓ تم تأكيد رقم الهاتف. أكمل بقية البيانات\n✓ Phone verified. Please complete the form.', 'ok');
  };

  // Reverse verification: the user sends the shown code from their own WhatsApp; we poll until the webhook confirms it.
  // The attempt is saved on the device, checked again the moment the user comes back from WhatsApp, and resumed
  // automatically if the phone reloaded the page meanwhile.
  let check = null;
  const startInbound = (r, { resume = false } = {}) => {
    const p = resume ? r : {
      ref: r.ref, code: r.code, waLink: r.waLink, to: r.to, businessNumber: r.businessNumber, phone: full(),
      until: Date.now() + r.expiresIn * 1000, resendAt: Date.now() + r.resendIn * 1000,
    };
    if (!resume) savePending(role, p);
    phoneEl.value = p.phone; phoneEl.readOnly = true; sync();
    showCode.textContent = p.code; waBtn.href = p.waLink;
    inbound.classList.remove('hidden');
    show(resume
      ? `رجعت من واتساب؟ بنتأكد من رسالتك هسي…\nBack from WhatsApp? Checking your message now…`
      : `اضغط الزر وأرسل الرسالة كما هي من واتساب الرقم ${p.to} إلى ${p.businessNumber}\nTap the button and send the message as-is from WhatsApp ${p.to} to ${p.businessNumber}`, 'info');
    countdown(Math.max(0, Math.round((p.resendAt - Date.now()) / 1000)));
    clearInterval(poll);
    let busy = false;
    const run = async () => {
      // Phones throttle timers in the background and fire them in a burst on return: never overlap checks,
      // and ignore late answers once this attempt is verified or replaced.
      if (busy || token || check !== run) return;
      busy = true;
      const sec = Math.max(0, Math.round((p.until - Date.now()) / 1000));
      waitHint.textContent = `⏳ بانتظار رسالتك على واتساب… (${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}) · Waiting for your WhatsApp message`;
      try {
        const s = await api.get(`/api/auth/otp/inbound/${encodeURIComponent(p.ref)}`);
        if (token || check !== run) return;
        if (s.status === 'verified') { verified(s.verificationToken); return; }
        if (s.status === 'mismatch') show(`${s.error}\n${s.errorEn}`, 'danger');
        if (s.status === 'expired' || s.status === 'used') {
          clearPending(role); check = null;
          clearInterval(poll); clearInterval(timer); inbound.classList.add('hidden'); phoneEl.readOnly = false;
          sendBtn.disabled = false; sendBtn.textContent = 'طلب رمز جديد';
          show(s.status === 'used' ? 'الرقم ده اتسجّل بيه حساب خلاص. سجّل الدخول.\nThis number already has an account. Please sign in.' : s.error ? `${s.error}\n${s.errorEn}` : 'اطلب رمزاً جديداً · Request a new code', 'danger');
        }
      } catch (e) {
        if (e.status === 404) { clearPending(role); check = null; clearInterval(poll); reset(); }
      } finally { busy = false; }
    };
    check = run;
    poll = setInterval(run, 3000);
    if (resume) run();
  };
  // Check immediately when the user returns from WhatsApp (instead of waiting for a throttled timer).
  const onReturn = () => { if (document.visibilityState === 'visible' && check && box.isConnected) check(); };
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
  window.addEventListener('pageshow', onReturn);
  const pending = loadPending(role);
  if (pending) startInbound(pending, { resume: true });

  const verify = async () => {
    const code = codeEl.value.replace(/\D/g, '');
    if (code.length !== 6) { show('أدخل الرمز المكوّن من 6 أرقام\nEnter the 6-digit code', 'warn'); return; }
    if (code === lastTried || verifyBtn.disabled) return; // don't burn an attempt on the same wrong code twice
    lastTried = code;
    verifyBtn.disabled = true;
    try {
      const r = await api.post('/api/auth/otp/verify', { phone: full(), code, role });
      verified(r.verificationToken);
    } catch (e) {
      fail(e);
      if (e.details?.code !== 'OTP_WRONG') lastTried = '';
      if (['OTP_EXPIRED', 'OTP_LOCKED', 'OTP_NONE'].includes(e.details?.code)) { clearInterval(timer); sendBtn.disabled = false; sendBtn.textContent = 'إرسال رمز جديد'; }
    } finally { verifyBtn.disabled = false; }
  };
  verifyBtn.addEventListener('click', verify);
  codeEl.addEventListener('input', () => { if (codeEl.value.replace(/\D/g, '').length === 6) verify(); });
  codeEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); verify(); } });

  return {
    token: () => token,
    /** Call after the account was created: forget the saved verification on this device. */
    done() { clearPending(role); check = null; stopTimers(); },
    require() {
      if (!token || full() !== verifiedPhone) {
        phoneEl.scrollIntoView({ block: 'center' });
        const e = new Error('يرجى تأكيد رقم الهاتف برمز واتساب أولاً'); e.en = 'Please verify your phone number with the WhatsApp code first.'; throw e;
      }
      return token;
    },
  };
}
