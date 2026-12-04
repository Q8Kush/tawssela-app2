// Choose a new password from the one-time link Sarah sent on WhatsApp. The token lives in the URL fragment
// (never sent to the server in a URL or a Referer) and is removed from the address bar right away.
import { html, mount, $, busy, formData } from '/shared/ui.js';

const box = $('#box');
const token = decodeURIComponent(location.hash.replace(/^#/, ''));
if (token) history.replaceState(null, '', location.pathname);

async function post(path, body) {
  let res;
  try { res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('تعذر الاتصال بالخادم، تحقق من الإنترنت'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ، حاول مرة أخرى');
  return data;
}

const agent = (msg) => html`<div class="agent"><span class="av">🎧</span><div><b>سارة</b> <span class="small muted">— خدمة عملاء زول فود</span><div class="small">${msg}</div></div></div>`;

function invalid(msg) {
  mount(box, html`${agent('ما قدرت أفتح الرابط ده.')}
    <div class="alert danger" style="margin-bottom:.9rem">${msg}</div>
    <p class="small" style="line-height:1.9">اطلب رابطاً جديداً: أرسل <b>نسيت كلمة المرور</b> من واتساب رقمك المسجّل إلى رقم زول فود، أو اضغط «نسيت كلمة المرور؟» في صفحة الدخول.</p>
    <a class="btn btn-outline btn-block" href="/customer/">الذهاب لتطبيق زول فود</a>`);
}

async function start() {
  if (!token) return invalid('الرابط ناقص.');
  let info;
  try { info = await post('/api/auth/password-reset/check', { token }); } catch (e) { return invalid(e.message); }
  mount(box, html`${agent(`أهلاً ${info.name}، اكتب كلمة مرور جديدة لحسابك.`)}
    <h1>كلمة مرور جديدة</h1>
    <p class="small muted" style="margin-bottom:.9rem">${info.portalName} · الرقم <span class="num" dir="ltr">${info.phone}</span></p>
    <form id="f" novalidate>
      <div class="field"><label for="pw">كلمة المرور الجديدة</label><input class="input" id="pw" type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password"><span class="hint">8 أحرف على الأقل، ويفضّل تخلط حروف وأرقام</span></div>
      <div class="field"><label for="pw2">تأكيد كلمة المرور</label><input class="input" id="pw2" type="password" name="confirm" required minlength="8" maxlength="72" autocomplete="new-password"></div>
      <div id="msg"></div>
      <button class="btn btn-primary btn-block" id="go" type="submit">حفظ كلمة المرور</button>
    </form>`);
  const f = $('#f');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#go'), async () => {
      const msg = $('#msg'); msg.innerHTML = '';
      const b = formData(f);
      const show = (t) => mount(msg, html`<div class="alert danger" style="margin-bottom:.8rem">${t}</div>`);
      if ((b.password || '').length < 8) return show('كلمة المرور لازم تكون 8 أحرف على الأقل');
      if (b.password !== b.confirm) return show('كلمتا المرور غير متطابقتين');
      try {
        const r = await post('/api/auth/password-reset', { token, password: b.password });
        mount(box, html`${agent('تمام، اتغيّرت كلمة المرور ✅')}
          <div class="alert ok" style="margin-bottom:.9rem">تم حفظ كلمة المرور الجديدة، واتسجّل خروجك من كل الأجهزة الأخرى. ادخل هسي بكلمة المرور الجديدة.</div>
          <a class="btn btn-primary btn-block" href="/${r.portal}/#/login">تسجيل الدخول</a>`);
      } catch (err) { show(err.message); }
    });
  });
}
start();
