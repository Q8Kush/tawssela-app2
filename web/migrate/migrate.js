const $ = (s) => document.querySelector(s);
const msg = (t, type) => { $('#msg').innerHTML = ''; const d = document.createElement('div'); d.className = `alert ${type}`; d.style.marginBottom = '.8rem'; d.textContent = t; $('#msg').append(d); };
fetch('/api/migration/status').then((r) => r.json()).then((s) => { $('#src').textContent = s.source || 'غير مضبوط'; if (!s.waiting) location.href = '/admin/'; }).catch(() => {});
$('#f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#go'); btn.disabled = true; btn.textContent = 'جاري نقل البيانات… لا تقفل الصفحة';
  try {
    const r = await fetch('/api/migration/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: $('#code').value.trim() }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذّر النقل');
    msg(`تم نقل ${d.files} ملف بنجاح. الخادم بيعيد التشغيل الآن، وبعد ثوانٍ حتفتح لوحة الإدارة.`, 'ok');
    let n = 0;
    const wait = setInterval(async () => {
      n += 1;
      try { const s = await fetch('/api/meta'); if (s.ok) { clearInterval(wait); location.href = '/admin/'; } } catch { /* restarting */ }
      if (n > 60) { clearInterval(wait); msg('اكتمل النقل. افتح /admin/ يدوياً.', 'info'); }
    }, 2000);
  } catch (err) {
    msg(err.message, 'danger'); btn.disabled = false; btn.textContent = 'نقل البيانات الآن';
  }
});
