// WhatsApp phone verification widget used by every registration form (customer, merchant, courier).
import { html } from './ui.js';

/** Markup for the phone + WhatsApp code block. Place inside the registration <form>. */
export const phoneOtpField = () => html`<div class="otp-box" data-otp>
  <div class="field"><label>رقم الهاتف (واتساب)</label>
    <div class="row" style="gap:.5rem"><input class="input grow" name="phone" dir="ltr" inputmode="tel" placeholder="09xxxxxxxx" required pattern="\\+?[0-9]{9,14}" autocomplete="tel" data-otp-phone>
      <button type="button" class="btn btn-dark" data-otp-send style="white-space:nowrap">إرسال الرمز</button></div>
    <span class="hint">سنرسل رمز تفعيل من 6 أرقام إلى واتساب على هذا الرقم · A 6-digit code will be sent to this number on WhatsApp</span></div>
  <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;clip-path:inset(50%)">
  <div class="field hidden" data-otp-step><label>رمز التحقق من واتساب</label>
    <div class="row" style="gap:.5rem"><input class="input grow num" dir="ltr" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="••••••" data-otp-code style="letter-spacing:.4em;text-align:center;font-size:1.2rem">
      <button type="button" class="btn btn-primary" data-otp-verify>تأكيد</button></div>
    <span class="hint" data-otp-hint></span></div>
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
  let token = null, verifiedPhone = null, otpId = null, timer = null, poll = null, left = 0, lastTried = '';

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
  const reset = () => { token = null; verifiedPhone = null; phoneEl.readOnly = false; sendBtn.classList.remove('hidden'); step.classList.add('hidden'); hideMsg(); stopTimers(); sendBtn.disabled = false; sendBtn.textContent = 'إرسال الرمز'; };

  api.get('/api/auth/otp/config').then((c) => {
    if (!c.enabled) { sendBtn.disabled = true; show('التسجيل متوقف مؤقتاً: خدمة التحقق عبر واتساب لم تُفعَّل بعد.\nRegistration is temporarily unavailable: WhatsApp verification is not configured yet.', 'warn'); }
  }).catch(() => {});

  phoneEl.addEventListener('input', () => { if (verifiedPhone && phoneEl.value.trim() !== verifiedPhone) reset(); });

  sendBtn.addEventListener('click', async () => {
    if (!phoneEl.reportValidity()) return;
    sendBtn.disabled = true; hideMsg();
    try {
      const r = await api.post('/api/auth/otp/send', { phone: phoneEl.value.trim(), role, website: box.querySelector('[name=website]').value });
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
          const s = await api.get(`/api/auth/otp/${otpId}/status?phone=${encodeURIComponent(phoneEl.value.trim())}`);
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

  const verify = async () => {
    const code = codeEl.value.replace(/\D/g, '');
    if (code.length !== 6) { show('أدخل الرمز المكوّن من 6 أرقام\nEnter the 6-digit code', 'warn'); return; }
    if (code === lastTried || verifyBtn.disabled) return; // don't burn an attempt on the same wrong code twice
    lastTried = code;
    verifyBtn.disabled = true;
    try {
      const r = await api.post('/api/auth/otp/verify', { phone: phoneEl.value.trim(), code, role });
      token = r.verificationToken; verifiedPhone = phoneEl.value.trim();
      stopTimers(); phoneEl.readOnly = true; step.classList.add('hidden'); sendBtn.classList.add('hidden');
      show('✓ تم تأكيد رقم الهاتف. أكمل بقية البيانات\n✓ Phone verified. Please complete the form.', 'ok');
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
    require() {
      if (!token || phoneEl.value.trim() !== verifiedPhone) {
        phoneEl.scrollIntoView({ block: 'center' });
        const e = new Error('يرجى تأكيد رقم الهاتف برمز واتساب أولاً'); e.en = 'Please verify your phone number with the WhatsApp code first.'; throw e;
      }
      return token;
    },
  };
}
