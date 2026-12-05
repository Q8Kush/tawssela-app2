// «المكتب الإلكتروني» — a live office floor for the AI employees: each one sits at a desk with a monitor, a name
// plate and drawers (done today / open / tools). State comes from /api/ai/overview and refreshes in place every few
// seconds (no full re-render, so animations stay smooth). Everything shown is real task data — nothing is simulated.
import { html, mount, timeAgo } from '/shared/ui.js';

const clockFmt = new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-GB' : 'ar-SD-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Africa/Khartoum' });
const hourKhartoum = () => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Khartoum' }).format(new Date()));
const STATE_ICON = { working: '⌨️', waiting: '⏳', under_review: '🔍', suspended: '💤', error: '⚠️', active: '✅', offline: '🌙' };

function bubbleText(e) {
  if (e.state === 'suspended') return 'موقوف مؤقتاً بقرار المدير';
  if (e.state === 'error') return 'مهمة تعثّرت — قيد إعادة المحاولة';
  if (e.currentTask) return `يعمل على: ${e.currentTask.title}`;
  if (e.state === 'waiting') return `بانتظار ردك أو موافقتك (${e.pending})`;
  if (e.state === 'under_review') return 'عمله قيد مراجعة يوسف';
  if (e.lastDone) return `آخر إنجاز: ${e.lastDone.title}`;
  return 'جاهز لأي مهمة';
}

function desk(e, exec = false) {
  return html`<a class="desk s-${e.state}${exec ? ' exec' : ''}" data-key="${e.key}" href="#/ai/employees?key=${e.key}" style="--c:${e.color}" title="${e.name} — ${e.title}">
    <div class="bubble"><span class="ico">${STATE_ICON[e.state] || '✅'}</span><span class="txt">${bubbleText(e)}</span></div>
    <div class="scene">
      <div class="chair"></div>
      <div class="person"><span class="torso"></span><span class="head">${e.avatar}</span><span class="zz">z z</span></div>
      <div class="monitor"><div class="screen"><i></i><i></i><i></i><i></i></div><div class="stand"></div></div>
      <div class="extra">${exec ? '🏆' : e.key === 'maryam' ? '🧮' : e.key === 'youssef' ? '📁' : e.key === 'hind' ? '🔐' : e.key === 'lian' ? '🎯' : '☕'}<span class="steam"></span></div>
      <div class="desk-top"><span class="kb"></span><span class="paper"></span></div>
    </div>
    <div class="desk-front">
      <div class="plate"><b>${e.name}</b><small>${e.title}</small></div>
      <div class="drawers">
        <div class="ofc-drawer"><span class="knob"></span><span class="lbl">أنجز اليوم</span><b class="num" data-f="today">${e.today ?? 0}</b></div>
        <div class="ofc-drawer"><span class="knob"></span><span class="lbl">معلّقة</span><b class="num" data-f="pending">${e.pending ?? 0}</b></div>
        <div class="ofc-drawer"><span class="knob"></span><span class="lbl">الأدوات</span><b class="num" data-f="tools">${e.tools.length}</b></div>
      </div>
    </div>
    <div class="lamp" aria-hidden="true"></div>
    <div class="tag"><span class="dot"></span><span data-f="state">${e.stateAr}</span></div>
  </a>`;
}

function board(emps) {
  const c = (s) => emps.filter((e) => e.state === s).length;
  const done = emps.reduce((s, e) => s + (e.today || 0), 0);
  return html`<span>⌨️ يعمل الآن <b class="num">${c('working')}</b></span><span>✅ جاهز <b class="num">${c('active')}</b></span><span>⏳ بانتظارك <b class="num">${c('waiting')}</b></span><span>🏁 إنجازات اليوم <b class="num">${done}</b></span>`;
}

function ticker(emps) {
  const items = emps.filter((e) => e.lastDone).sort((a, b) => String(b.lastDone.at).localeCompare(String(a.lastDone.at))).slice(0, 8);
  if (!items.length) return html`<span class="muted">لا توجد إنجازات مسجلة بعد — أول مهمة تكتمل حتظهر هنا.</span>`;
  return html`${items.map((e) => html`<span class="tk"><b style="color:${e.color}">${e.avatar} ${e.name}</b> ${e.lastDone.title} <small class="muted">${timeAgo(e.lastDone.at)}</small></span>`)}`;
}

/** Render the office into el and keep it live. Returns a stop() function. */
export function renderOffice(el, overview, { api }) {
  const emps = overview.employees;
  const exec = emps.find((e) => e.key === 'ahmed');
  const team = emps.filter((e) => e.key !== 'ahmed');
  const night = (h) => h < 6 || h >= 19;
  mount(el, html`<section class="office" aria-label="المكتب الإلكتروني">
    <div class="office-wall ${night(hourKhartoum()) ? 'night' : ''}">
      <div class="ow-window"><span class="sky"></span><span class="orb"></span><span class="bars"></span></div>
      <div class="ow-sign"><b>زول فود</b><small>المكتب الإلكتروني · ${emps.length} موظفين</small></div>
      <div class="ow-clock"><b class="num" id="office-clock">${clockFmt.format(new Date())}</b><small>توقيت الخرطوم</small></div>
      <div class="ow-board" id="office-board">${board(emps)}</div>
    </div>
    <div class="office-floor">
      <div class="exec-zone"><span class="rug"></span>${exec ? desk(exec, true) : ''}</div>
      <div class="desks">${team.map((e) => desk(e))}</div>
      <span class="plant p1">🌱</span><span class="plant p2">🌿</span><span class="cooler">🚰</span>
    </div>
    <div class="office-ticker"><span class="live"><span class="dot"></span> مباشر</span><div class="tk-track" id="office-ticker">${ticker(emps)}</div></div>
  </section>`);

  const clock = setInterval(() => {
    const c = el.querySelector('#office-clock');
    if (!c) return stop();
    c.textContent = clockFmt.format(new Date());
  }, 1000);

  let busy = false;
  const refresh = async () => {
    if (busy || document.hidden) return;
    if (!el.isConnected || !location.hash.startsWith('#/ai/employees') || location.hash.includes('key=')) return stop();
    busy = true;
    try {
      const o = await api.get('/api/ai/overview');
      for (const e of o.employees) {
        const d = el.querySelector(`.desk[data-key="${e.key}"]`);
        if (!d) continue;
        const cls = `desk s-${e.state}${e.key === 'ahmed' ? ' exec' : ''}`;
        if (d.className !== cls) d.className = cls;
        d.querySelector('.bubble .txt').textContent = bubbleText(e);
        d.querySelector('.bubble .ico').textContent = STATE_ICON[e.state] || '✅';
        d.querySelector('[data-f=state]').textContent = e.stateAr;
        d.querySelector('[data-f=today]').textContent = e.today ?? 0;
        d.querySelector('[data-f=pending]').textContent = e.pending ?? 0;
        d.querySelector('[data-f=tools]').textContent = e.tools.length;
      }
      mount(el.querySelector('#office-board'), board(o.employees));
      mount(el.querySelector('#office-ticker'), ticker(o.employees));
      el.querySelector('.office-wall')?.classList.toggle('night', night(hourKhartoum()));
    } catch { /* keep the last picture; next tick retries */ } finally { busy = false; }
  };
  const poll = setInterval(refresh, 5000);
  function stop() { clearInterval(clock); clearInterval(poll); }
  return stop;
}
