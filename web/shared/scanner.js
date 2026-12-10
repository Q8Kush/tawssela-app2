// Handover scanner for the courier: opens the back camera and reads the customer's QR code («ZOL:<order>:<4 digits>»).
// Uses the browser's BarcodeDetector where it exists (Android Chrome), otherwise the jsQR decoder (iPhone Safari),
// and always offers typing the 4 digits by hand — for a broken camera, bad light or a cracked screen.
import { html, modal } from '/shared/ui.js';

let jsqrLoading = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  const add = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = () => (window.jsQR ? ok(window.jsQR) : no(new Error('jsQR'))); s.onerror = no; document.head.appendChild(s); });
  jsqrLoading ||= add('/vendor/jsQR.js').catch(() => add('https://unpkg.com/jsqr@1.4.0/dist/jsQR.js')).catch((e) => { jsqrLoading = null; throw e; });
  return jsqrLoading;
}

async function makeDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats?.();
      if (!formats || formats.includes('qr_code')) {
        const d = new window.BarcodeDetector({ formats: ['qr_code'] });
        return async (video) => (await d.detect(video))[0]?.rawValue || null;
      }
    } catch { /* fall through to jsQR */ }
  }
  const lib = await loadJsQR();
  const jsQR = typeof lib === 'function' ? lib : lib.default;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  return async (video) => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return null;
    const s = Math.min(1, 720 / Math.max(w, h)); // decode a smaller frame: fast on cheap phones
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    ctx.drawImage(video, 0, 0, c.width, c.height);
    return jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' })?.data || null;
  };
}

/**
 * Ask for the customer's handover code. Resolves to { value, via: 'qr' | 'code' } or null when closed.
 * `orderCode` lets the scanner tell the courier at once when the QR belongs to another order.
 */
export function scanHandover({ orderCode, recipient = '' } = {}) {
  return new Promise((resolve) => {
    let done = false, stream = null, timer = 0;
    const finish = (val) => { if (done) return; done = true; stop(); m.close(); resolve(val); };
    const stop = () => { clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); stream = null; };
    const m = modal({
      title: '📷 امسح باركود الاستلام',
      body: html`<p class="small muted" style="margin-bottom:.6rem">اطلب من ${recipient || 'العميل'} يفتح الطلب في جواله ويعرض لك «رمز الاستلام»، ووجّه الكاميرا على الباركود.</p>
        <div class="scan-box"><video id="sc-video" playsinline muted></video><div class="scan-frame"></div></div>
        <p class="small" id="sc-msg" style="margin:.5rem 0;text-align:center">⏳ جاري تشغيل الكاميرا…</p>
        <div class="field" style="margin-top:.4rem"><label>أو اكتب رمز الاستلام (4 أرقام)</label>
          <div class="row"><input class="input num grow" id="sc-code" inputmode="numeric" maxlength="4" autocomplete="one-time-code" placeholder="••••" style="letter-spacing:.5em;text-align:center;font-size:1.3rem">
          <button class="btn btn-primary" id="sc-ok" type="button">تأكيد</button></div></div>`,
      onClose: () => { stop(); if (!done) { done = true; resolve(null); } },
    });
    const msg = m.el.querySelector('#sc-msg');
    const noCam = (t) => { msg.textContent = t; m.el.querySelector('.scan-box').hidden = true; input.focus(); };
    const input = m.el.querySelector('#sc-code');
    const submit = () => {
      const v = input.value.replace(/\D/g, '');
      if (v.length !== 4) { msg.textContent = 'رمز الاستلام 4 أرقام'; msg.className = 'small red'; input.focus(); return; }
      finish({ value: v, via: 'code' });
    };
    m.el.querySelector('#sc-ok').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); });

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { noCam('الكاميرا غير متاحة في هذا المتصفح — اكتب الرمز بدلاً منها'); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      } catch {
        noCam('ما قدرنا نفتح الكاميرا (اسمح بالوصول للكاميرا من إعدادات المتصفح) — اكتب الرمز اللي تحت الباركود');
        return;
      }
      if (done) { stop(); return; }
      const video = m.el.querySelector('#sc-video');
      video.srcObject = stream;
      await video.play().catch(() => {});
      let detect;
      try { detect = await makeDetector(); } catch { stop(); noCam('قارئ الباركود ما اشتغل — اكتب الرمز اللي تحت الباركود'); return; }
      msg.textContent = 'وجّه الكاميرا على الباركود…';
      const tick = async () => {
        if (done) return;
        try {
          const raw = await detect(video);
          if (raw) {
            const mm = String(raw).trim().match(/^ZOL:([A-Z0-9]+):(\d{4})$/i);
            if (!mm) msg.textContent = '⚠️ ده ما باركود زول فود';
            else if (orderCode && mm[1].toUpperCase() !== String(orderCode).toUpperCase()) msg.textContent = `⚠️ الباركود ده لطلب تاني (${mm[1]}) — تأكد من العميل`;
            else { navigator.vibrate?.(80); finish({ value: raw.trim(), via: 'qr' }); return; }
            msg.className = 'small red';
          }
        } catch { /* a bad frame: keep going */ }
        timer = setTimeout(tick, 220);
      };
      tick();
    })();
  });
}
