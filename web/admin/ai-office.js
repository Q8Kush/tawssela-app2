// AI Office – المكتب الإلكتروني (owner only). Every number shown comes from recorded activity in the API.
import { html, mount, $, fmtDateTime, timeAgo, toast, errorToast, modal, drawer, confirmDialog } from '/shared/ui.js';
import { renderOffice } from './office.js';
import { canListen, canSpeak, listen, speak, stopSpeaking, autoSpeak, arabicVoiceAvailable, primeSpeech, voiceConversation, waitForReply } from './voice.js';

const TABS = [
  ['overview', '📊', 'نظرة تنفيذية'], ['chat', '💬', 'أحمد والمحادثات'], ['meetings', '🤝', 'الاجتماعات'], ['employees', '🏢', 'المكتب والموظفون'], ['tasks', '🗂️', 'المهام'],
  ['approvals', '✅', 'الموافقات'], ['reports', '📋', 'التقارير'], ['performance', '📈', 'الأداء'], ['comms', '🔁', 'التواصل الداخلي'],
  ['audit', '📜', 'سجل التدقيق'], ['automation', '⚙️', 'قواعد الأتمتة'], ['knowledge', '📚', 'قاعدة المعرفة'], ['training', '🎓', 'التدريب والامتحان'], ['system', '🛡️', 'صحة النظام والطوارئ'],
];
const STATE_CLS = { active: 'green', working: 'orange', waiting: 'amber', under_review: 'blue', suspended: 'red', error: 'red', offline: '' };
const TASK_CLS = { completed: 'green', failed: 'red', escalated: 'red', cancelled: '', waiting_approval: 'amber', waiting_info: 'amber', in_progress: 'orange', assigned: 'blue', pending: 'blue', under_review: 'blue' };
const PRIO_AR = { low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' };
const APPR_CLS = { pending: 'amber', executed: 'green', manual: 'blue', rejected: 'red', failed: 'red', expired: '', approved: 'green' };
const APPR_AR = { pending: 'بانتظار قرارك', executed: 'نُفّذ', manual: 'يتطلب تنفيذاً يدوياً', rejected: 'مرفوض', failed: 'فشل التنفيذ', expired: 'منتهي', approved: 'موافق' };
const SENDER = (s, emps) => (s === 'owner' ? { name: 'المدير العام', avatar: '👑' } : s === 'system' ? { name: 'النظام', avatar: '⚙️' } : emps[s] || { name: s, avatar: '🤖' });
const voiceBar = () => html`${canListen() ? html`<button type="button" class="btn btn-outline" data-mic title="اضغط وتكلم">🎤</button>` : ''}${canSpeak() ? html`<button type="button" class="btn btn-ghost" data-spk title="قراءة كل الردود بصوت (حتى المكتوبة). لما تتكلم بالمايك الرد بيكون صوتي تلقائياً">${autoSpeak.get() ? '🔊' : '🔇'}</button>` : ''}`;
/** Mic: transcribe into the input; send automatically unless recognition confidence is low (then the owner reviews it). */
function wireVoice(form, send, api) {
  const input = form.querySelector('input[name=text]');
  const mic = form.querySelector('[data-mic]');
  const spk = form.querySelector('[data-spk]');
  // Any tap on the form unlocks audio for later spoken replies (required by iPhone/Safari).
  form.addEventListener('pointerdown', primeSpeech, { capture: true });
  form.addEventListener('submit', primeSpeech, { capture: true });
  spk?.addEventListener('click', () => { if (!autoSpeak.get()) speak(`تمام يا ${String(api.user?.name || '').trim().split(/\s+/)[0] || ''}، الردود حتكون بالصوت`, 'ahmed'); const on = !autoSpeak.get(); autoSpeak.set(on); spk.textContent = on ? '🔊' : '🔇'; if (!on) stopSpeaking(); toast(on ? (arabicVoiceAvailable() ? 'الردود حتُقرأ بصوت' : 'الردود حتُقرأ بصوت (لا يوجد صوت عربي مثبت في جهازك، سيُستخدم الصوت الافتراضي)') : 'أوقفت القراءة الصوتية'); });
  let stop = null;
  mic?.addEventListener('click', () => {
    if (stop) { stop(); return; }
    stopSpeaking();
    mic.classList.add('btn-danger'); mic.textContent = '⏺️';
    input.placeholder = 'بسمعك… اتكلم';
    stop = listen({
      api,
      onInterim: (t) => { input.value = t; },
      onFinal: (t) => { input.value = t; send(t, true); },
      onError: (err) => { if (err === 'retry-lang') return; toast(err === 'not-allowed' || err === 'service-not-allowed' ? 'اسمح للمتصفح باستخدام المايكروفون (من أيقونة القفل بجانب العنوان)' : err === 'no-speech' ? 'ما سمعت أي كلام، جرّب تاني' : err === 'unsupported' ? 'المتصفح دا ما بيدعم التعرف على الصوت — استخدم Chrome أو Edge' : `تعذّر التعرف على الصوت (${err})`); },
      onEnd: () => { stop = null; mic.classList.remove('btn-danger'); mic.textContent = '🎤'; input.placeholder = 'اكتب أو اضغط 🎤 وتكلم'; },
    });
  });
}
const LEVEL_AR = { 1: 'تلقائي', 2: 'يحتاج تحقق', 3: 'موافقة المدير' };
const pre = 'white-space:pre-line;overflow-wrap:anywhere';
const modeBadge = (m) => { let meta = {}; try { meta = JSON.parse(m.meta || '{}'); } catch { /* ignore */ } if (m.sender === 'owner' || m.sender === 'system') return ''; return meta.mode === 'ai' ? html`<span class="badge blue">🧠 ذكاء اصطناعي${meta.provider ? ` · ${meta.provider}` : ''}</span>` : html`<span class="badge">⚙️ تنفيذ آلي بقواعد</span>`; };
const bubble = (m, emps) => { const s = SENDER(m.sender, emps); const mine = m.sender === 'owner'; if (m.sender === 'system') return html`<div class="tiny muted" style="text-align:center">— ${m.body} —</div>`;
  return html`<div style="align-self:${mine ? 'flex-start' : 'flex-end'};max-width:85%;background:${mine ? 'var(--gray-50)' : 'var(--orange-50)'};border-radius:14px;padding:.6rem .8rem">
  <div class="tiny muted">${s.avatar} ${s.name} · ${fmtDateTime(m.created_at)} ${m.kind === 'plan' ? html`<span class="badge blue">خطة</span>` : ''}${m.kind === 'voice' ? html`<span class="badge">🎤 صوتي</span>` : ''} ${modeBadge(m)}</div><div class="small" style="${pre};margin-top:.2rem">${m.body}</div></div>`; };
const noteFor = (llm) => (llm?.enabled
  ? html`<div class="alert info small" style="margin-bottom:1rem">🧠 الموظفون يعملون بالذكاء الاصطناعي (${(llm.providers || []).map((p) => p.name).join(' ← ')} — باقات مجانية) ويرجعون تلقائياً للتنفيذ بالقواعد لو تعطّل المزوّد. كل إجراء يمر عبر محرك العمليات بصلاحيات كل موظف، والقرارات الحساسة تحتاج موافقتك.</div>`
  : html`<div class="alert warn small" style="margin-bottom:1rem">⚙️ الذكاء الاصطناعي غير مفعّل الآن، فالموظفون يعملون <b>بالتنفيذ الآلي بالقواعد</b>: ينفّذون الأوامر المعروفة والاجتماعات، ويسجّلون أي طلب حر كمهمة متابعة بدل تجاهله. أضف مفتاح Gemini أو Groq لتفعيل الفهم الكامل.</div>`);
let RULES_NOTE = '';

export function createAiOffice({ api, shell, bind, router, isGM, denied }) {
  let emps = {};
  const loadEmps = async () => { const o = await api.get('/api/ai/overview'); emps = Object.fromEntries(o.employees.map((e) => [e.key, e])); return o; };
  const tabsBar = (tab) => html`<div class="tabs ai-tabs">${TABS.map(([k, i, t]) => html`<a href="#/ai/${k}" class="${tab === k ? 'active' : ''}" style="white-space:nowrap">${i} ${t}</a>`)}</div>`;
  const badge = (cls, t) => html`<span class="badge ${cls || ''}">${t}</span>`;
  const empChip = (key) => { const e = emps[key]; return e ? html`<span style="white-space:nowrap">${e.avatar} ${e.name}</span>` : key; };

  async function page({ params }) {
    const tab = params.tab || 'overview';
    const c = shell('ai', 'المكتب الإلكتروني — AI Office');
    if (!isGM()) return denied(c);
    try {
      const o = await loadEmps();
      RULES_NOTE = noteFor(o.llm);
      const body = document.createElement('div');
      mount(c, html`${tabsBar(tab)}${o.controls.readOnly ? html`<div class="alert warn small" style="margin:.8rem 0">👁️ وضع المراقبة فقط مفعّل: الموظفون يقرؤون ويرفعون تقارير، ولا ينفّذون أي إجراء أو اقتراح. غيّره من «صحة النظام والطوارئ».</div>` : ''}<div id="aibody" style="margin-top:1rem"></div>`);
      void body;
      const el = $('#aibody');
      const pages = { overview, chat, meetings, employees, tasks, approvals, reports, performance, comms, audit, automation, knowledge, training, system };
      await (pages[tab] || overview)(el, o, params);
    } catch (e) { errorToast(e); }
  }

  // ---------------- Overview ----------------
  async function overview(el, o) {
    const n = (x) => Number(x || 0);
    mount(el, html`${RULES_NOTE}
      <div class="grid grid-4">
        <a class="stat accent" href="#/ai/approvals"><span class="ico">✅</span><span class="k">طلبات موافقة بانتظارك</span><span class="v num">${n(o.pendingApprovals)}</span></a>
        <a class="stat" href="#/ai/tasks?status=escalated"><span class="ico">⚠️</span><span class="k">أمور مُصعّدة لك</span><span class="v num">${n(o.counts.escalated)}</span></a>
        <a class="stat" href="#/ai/tasks?status=open"><span class="ico">🗂️</span><span class="k">مهام مفتوحة</span><span class="v num">${n(o.counts.queued) + n(o.counts.waiting) + n(o.counts.waiting_approval)}</span></a>
        <div class="stat"><span class="ico">✔️</span><span class="k">مهام اكتملت اليوم</span><span class="v num">${n(o.counts.completed_today)}</span><span class="small muted">فاشلة: <span class="num">${n(o.counts.failed)}</span></span></div>
      </div>
      <h3 style="margin:1.2rem 0 .6rem">فريق العمل</h3>
      <div class="grid grid-4">${o.employees.map((e) => html`<a class="card" href="#/ai/employees?key=${e.key}" style="border-top:4px solid ${e.color}">
        <div class="row between"><span style="font-size:2rem">${e.avatar}</span>${badge(STATE_CLS[e.state], e.stateAr)}</div>
        <b>${e.name}</b><div class="small muted">${e.title}</div>
        <div class="tiny" style="margin-top:.4rem">${e.currentTask ? html`🔄 ${e.currentTask.title}` : html`<span class="muted">لا توجد مهمة قيد التنفيذ</span>`}</div>
        <div class="row between tiny muted" style="margin-top:.4rem"><span>مكتملة <b class="num">${e.completed}</b></span><span>معلّقة <b class="num">${e.pending}</b></span><span>${e.lastActivityAt ? timeAgo(e.lastActivityAt) : 'لم يعمل بعد'}</span></div></a>`)}</div>
      <div class="grid grid-2 stack-sm" style="margin-top:1rem">
        <div class="card"><h3>آخر تقرير يومي</h3>${o.lastReport ? html`<p class="small">${o.lastReport.period_start} — <a href="#/ai/reports">فتح التقارير ←</a></p>` : html`<p class="small muted">لا يوجد تقرير بعد.</p>`}
          <button class="btn btn-dark btn-sm" data-act="daily" style="margin-top:.5rem">📋 اطلب من أحمد تقرير اليوم الآن</button></div>
        <div class="card"><h3>حالة الأتمتة</h3>
          <p class="small">الوضع: ${o.controls.readOnly ? badge('amber', 'مراقبة فقط') : badge('green', 'تنفيذ مسموح ضمن الصلاحيات')} · المحفّزات الآلية: ${o.controls.automation ? badge('green', 'مفعّلة') : badge('', 'متوقفة')} · المالية: ${o.controls.financeSuspended ? badge('red', 'موقوفة') : badge('green', 'تعمل')}</p>
          <p class="small muted">الذكاء الاصطناعي: ${o.llm.enabled ? `مفعّل (${(o.llm.providers || []).map((p) => p.name).join(' ← ')} ← القواعد)` : 'غير مفعّل — القواعد تعمل'} · الصوت: مؤجل</p></div>
      </div>
      ${o.desk ? html`<div class="card" style="margin-top:1rem"><div class="row between wrap"><h3>🎧 مكتب دعم واتساب (آخر 7 أيام)</h3><a class="small orange bold" href="#/complaints?tab=whatsapp">رسائل واتساب ←</a></div>
        <div class="grid grid-4 stack-sm adstats" style="margin-top:.6rem"><div><span>رسائل العملاء</span><b class="num">${o.desk.inbound}</b></div><div><span>⚡ ردود فورية</span><b class="num">${o.desk.instant}</b></div>
          <div><span>🤖 ردود ذكية</span><b class="num">${o.desk.ai + o.desk.routedByAi}</b></div><div><span>تذاكر بانتظار موظف</span><b class="num ${o.desk.openTickets ? 'orange' : ''}">${o.desk.openTickets}</b></div></div>
        <p class="tiny muted" style="margin-top:.5rem">الردود الفورية من بيانات التطبيق مباشرة (أقل من ثانية). الذكية لما السؤال غير مألوف، ومقيّدة بالبيانات المتحققة. أي تذكرة بدون رد 15 دقيقة تنبّهك تلقائياً.</p></div>` : ''}`);
    bind(el, { daily: async () => { try { await api.post('/api/ai/reports/daily'); toast('أحمد بدأ يجهّز التقرير — سيظهر في المحادثة والتقارير', 'success'); router.go('#/ai/chat'); } catch (e) { errorToast(e); } } });
  }

  // ---------------- Chat ----------------
  async function chat(el, o) {
    const to = new URLSearchParams(location.hash.split('?')[1] || '').get('to') || 'ahmed';
    const render = async () => {
      const d = await api.get(`/api/ai/chat?to=${to}`);
      mount(el, html`${RULES_NOTE}
        <div class="chips" style="margin-bottom:.8rem">${o.employees.map((e) => html`<a class="chip ${to === e.key ? 'active' : ''}" href="#/ai/chat?to=${e.key}">${e.avatar} ${e.name}</a>`)}</div>
        ${canListen() ? html`<button type="button" class="btn btn-primary vc-start" id="vconv">🎙️ محادثة صوتية مع ${emps[to]?.name || 'أحمد'}</button>` : ''}
        <div class="card" style="display:flex;flex-direction:column;gap:.6rem;max-height:60vh;overflow:auto" id="chatlog">
          ${d.messages.length ? d.messages.map((m) => bubble(m, emps)) : html`<p class="muted small" style="${pre}">${d.help}</p>`}
        </div>
        <form id="chatf" class="row" style="gap:.5rem;margin-top:.6rem"><input class="input grow" name="text" maxlength="2000" placeholder="اكتب لـ ${emps[to]?.name || 'أحمد'} أو اضغط 🎤 وتكلم… مثال: اعمل اجتماع بيني وبينك وخالد" required>${voiceBar()}<button class="btn btn-primary">إرسال</button></form>
        <details style="margin-top:.6rem"><summary class="small muted">${o.llm.enabled ? 'أوامر القواعد (تُستخدم عند تعطّل الذكاء الاصطناعي)' : 'الأوامر المتاحة'}</summary><p class="small muted" style="${pre}">${d.help}</p></details>
        <p class="tiny muted" style="margin-top:.4rem">المحادثة لا يمكنها الموافقة على أي إجراء حساس — الموافقات من تبويب «الموافقات» فقط.</p>`);
      const log = $('#chatlog'); log.scrollTop = log.scrollHeight;
      const form = $('#chatf');
      const send = async (text, voice = false) => {
        form.querySelector('button.btn-primary').disabled = true;
        try {
          await api.post('/api/ai/chat', { to, text, voice });
          const before = d.messages.length + 1;
          await render();
          $('#chatlog')?.insertAdjacentHTML('beforeend', String(html`<div class="tiny muted" id="typing" style="align-self:flex-end">${emps[to]?.avatar} ${emps[to]?.name} بيكتب…</div>`));
          let n = 0;
          const myHash = location.hash;
          const poll = setInterval(async () => {
            // Stop when the owner moved to another page or another employee's chat (never draw into the wrong screen).
            if (location.hash !== myHash || !el.isConnected || ++n > 60) { clearInterval(poll); $('#typing')?.remove(); return; }
            const x = await api.get(`/api/ai/chat?to=${to}`).catch(() => null);
            const last = x?.messages.at(-1);
            if (x && x.messages.length > before && last.sender !== 'owner' && last.sender !== 'system' && last.kind !== 'plan') {
              clearInterval(poll); render();
              if (voice || autoSpeak.get()) speak(last.body, last.sender); // asked by voice → answered by voice
            } else if (x && x.messages.length > before) render();
          }, 2000);
        } catch (er) { errorToast(er); form.querySelector('button.btn-primary').disabled = false; }
      };
      form.addEventListener('submit', (e) => { e.preventDefault(); const text = e.target.text.value.trim(); if (text) send(text); });
      wireVoice(form, send, api);
      $('#vconv')?.addEventListener('click', () => {
        const last = async () => { const x = await api.get(`/api/ai/chat?to=${to}`); const l = x.messages.at(-1); return l && { id: l.id, mine: ['owner', 'system'].includes(l.sender) || l.kind === 'plan', text: l.body, who: l.sender, name: emps[l.sender]?.name }; };
        voiceConversation({
          api, title: `${emps[to]?.name || 'أحمد'} — ${emps[to]?.title || ''}`, avatar: emps[to]?.avatar || '🧑🏾‍💼',
          ask: async (text) => { const before = (await last())?.id; await api.post('/api/ai/chat', { to, text, voice: true }); return waitForReply(last, before, 60_000); },
          onClose: () => { if (el.isConnected) render(); },
        });
      });
    };
    await render();
  }

  // ---------------- Meetings ----------------
  async function meetings(el, o) {
    const id = Number(new URLSearchParams(location.hash.split('?')[1] || '').get('id'));
    if (id) return meetingRoom(el, id);
    const d = await api.get('/api/ai/meetings');
    mount(el, html`${RULES_NOTE}<div class="card" style="margin-bottom:1rem"><h3>اجتماع جديد</h3><form id="mf"><div class="field"><label>الموضوع</label><input class="input" name="topic" required maxlength="160" placeholder="مثال: مراجعة أداء الأسبوع"></div>
      <div class="field"><label>الحضور (أحمد يدير الاجتماع دائماً)</label><div class="chips" style="flex-wrap:wrap">${o.employees.filter((e) => e.key !== 'ahmed').map((e) => html`<label class="chip"><input type="checkbox" name="p" value="${e.key}" style="margin-inline-end:.3rem">${e.avatar} ${e.name}</label>`)}</div></div>
      <button class="btn btn-primary">🤝 ابدأ الاجتماع</button></form></div>
      <h3>الاجتماعات</h3>${d.meetings.length ? d.meetings.map((m) => html`<a class="card flat row between" href="#/ai/meetings?id=${m.id}" style="margin-bottom:.5rem"><span><b>#${m.id} ${m.topic}</b><div class="tiny muted">${m.participants.map((k) => emps[k]?.name).join('، ')} · ${fmtDateTime(m.created_at)}</div></span>${badge(m.status === 'open' ? 'green' : '', m.status === 'open' ? 'جارٍ' : 'مقفول')}</a>`) : html`<p class="muted small">لا توجد اجتماعات بعد. تقدر كمان تطلب من أحمد في المحادثة: «اعمل اجتماع بيني وبينك وخالد».</p>`}`);
    $('#mf').addEventListener('submit', async (e) => {
      e.preventDefault();
      const participants = [...e.target.querySelectorAll('input[name=p]:checked')].map((i) => i.value);
      if (!participants.length) return toast('اختر مشاركاً واحداً على الأقل');
      try { const r = await api.post('/api/ai/meetings', { topic: e.target.topic.value, participants }); router.go(`#/ai/meetings?id=${r.meeting.id}`); } catch (er) { errorToast(er); }
    });
  }
  async function meetingRoom(el, id) {
    let count = -1, lastSpoken = null, voiceMode = false, rendering = false;
    const here = () => el.isConnected && location.hash.startsWith('#/ai/meetings') && Number(new URLSearchParams(location.hash.split('?')[1] || '').get('id')) === id;
    const render = async () => {
      if (!here()) return false; // left this meeting: stop refreshing it
      if (rendering) return true; // a refresh is already running
      rendering = true;
      try { return await renderNow(); } finally { rendering = false; }
    };
    const renderNow = async () => {
      const d = await api.get(`/api/ai/meetings/${id}`);
      if (d.messages.length === count) return true;
      count = d.messages.length;
      const m = d.meeting;
      mount(el, html`<a href="#/ai/meetings" class="small">→ كل الاجتماعات</a>
        <div class="card" style="margin-top:.6rem"><div class="row between" style="flex-wrap:wrap;gap:.5rem"><div><h3 style="margin:0">🤝 ${m.topic}</h3><div class="tiny muted">المدير العام · أحمد · ${m.participants.map((k) => emps[k]?.name).join(' · ')}</div></div>
          ${m.status === 'open' ? html`<button class="btn btn-sm btn-dark" data-act="close">📝 إنهاء الاجتماع وكتابة المحضر</button>` : badge('', 'مقفول')}</div></div>
        <div class="card" style="display:flex;flex-direction:column;gap:.6rem;max-height:60vh;overflow:auto;margin-top:.6rem" id="mlog">${d.messages.map((x) => bubble(x, emps))}</div>
        ${m.status === 'open' ? html`<form id="mmf" class="row" style="gap:.5rem;margin-top:.6rem"><input class="input grow" name="text" maxlength="2000" placeholder="اكتب أو اضغط 🎤 وتكلم في الاجتماع… اذكر اسم الزميل لو عاوزه يرد" required>${voiceBar()}<button class="btn btn-primary">إرسال</button></form>` : ''}`);
      const log = $('#mlog'); log.scrollTop = log.scrollHeight;
      // Read aloud only messages that arrived after the room was opened.
      if (lastSpoken === null) lastSpoken = d.messages.at(-1)?.id || 0;
      else if (autoSpeak.get() || voiceMode) for (const x of d.messages.filter((y) => y.id > lastSpoken && !['owner', 'system'].includes(y.sender))) speak(x.body, x.sender);
      lastSpoken = d.messages.at(-1)?.id || lastSpoken;
      const mf = $('#mmf');
      if (mf) {
        const send = async (text, voice = false) => { voiceMode = voice; mf.querySelector('button.btn-primary').disabled = true; try { await api.post(`/api/ai/meetings/${id}/message`, { text, voice }); count = -1; await render(); } catch (er) { errorToast(er); } };
        mf.addEventListener('submit', (e) => { e.preventDefault(); const text = e.target.text.value.trim(); if (text) send(text); });
        wireVoice(mf, send, api);
      }
      bind(el, { close: async () => {
        if (!(await confirmDialog({ title: 'إنهاء الاجتماع', message: 'أحمد حيكتب المحضر ويقفل الاجتماع.' }))) return;
        toast('أحمد بيكتب المحضر… لحظات', 'info');
        await api.post(`/api/ai/meetings/${id}/close`);
        toast('تم إنهاء الاجتماع وكتابة المحضر', 'success');
        count = -1; await render();
      } });
      return true;
    };
    await render();
    const poll = setInterval(async () => { if (!(await render().catch(() => true))) clearInterval(poll); }, 2500);
  }

  // ---------------- Employees ----------------
  async function employees(el, o) {
    const key = new URLSearchParams(location.hash.split('?')[1] || '').get('key');
    if (!key) {
      mount(el, html`<div id="office-wrap"></div>
        <h3 style="margin:.4rem 0 .7rem">بطاقات الفريق — المهام ومؤشرات الأداء</h3>
        <div class="grid grid-2 stack-sm">${o.employees.map((e) => html`<a class="card" href="#/ai/employees?key=${e.key}" style="border-inline-start:5px solid ${e.color}">
        <div class="row" style="gap:.8rem"><span style="font-size:2.4rem">${e.avatar}</span><div class="grow"><b>${e.name}</b> ${badge(STATE_CLS[e.state], e.stateAr)}<div class="small muted">${e.title} · ${e.dept}</div></div></div>
        <p class="small" style="margin-top:.5rem">${e.scope}</p>
        ${e.kpis?.length ? html`<ul class="kpis">${e.kpis.map((k) => html`<li>🎯 ${k}</li>`)}</ul>` : ''}
        <div class="tiny muted" style="margin-top:.4rem">صلاحيات: ${e.tools.length} أداة · مستوى الموثوقية: ${e.performance.reliability ?? '—'}${e.performance.reliability !== null ? '%' : ''} · أنجز اليوم: ${e.today ?? 0}</div></a>`)}</div>`);
      renderOffice($('#office-wrap', el), o, { api });
      return;
    }
    const d = await api.get(`/api/ai/employees/${key}`);
    const e = d.employee;
    const p = e.performance;
    const have = new Set(e.tools.map((t) => t.name));
    mount(el, html`<a href="#/ai/employees" class="small">→ كل الموظفين</a>
      <div class="card" style="margin-top:.6rem;border-top:4px solid ${e.color}"><div class="row" style="gap:1rem;flex-wrap:wrap"><span style="font-size:3rem">${e.avatar}</span>
        <div class="grow"><h2 style="margin:0">${e.name} ${badge(STATE_CLS[e.state], e.stateAr)}</h2><div class="muted">${e.title} · ${e.dept}</div><p class="small" style="margin-top:.4rem">${e.scope}</p>${e.duties?.length ? html`<ul class="small duties">${e.duties.map((x) => html`<li>✓ ${x}</li>`)}</ul>` : ''}
          ${e.kpis?.length ? html`<div class="small bold" style="margin-top:.5rem">🎯 مؤشرات الأداء</div><ul class="kpis">${e.kpis.map((k) => html`<li>${k}</li>`)}</ul>` : ''}
          ${e.standards?.length ? html`<div class="small bold" style="margin-top:.5rem">📐 معايير العمل الثابتة</div><ul class="kpis">${e.standards.map((k) => html`<li>${k}</li>`)}</ul>` : ''}
          <div class="tiny muted">آخر نشاط: ${e.lastActivityAt ? fmtDateTime(e.lastActivityAt) : 'لم يعمل بعد'} · المهمة الحالية: ${e.currentTask ? e.currentTask.title : 'لا يوجد'}</div></div>
        <div class="row" style="gap:.4rem;flex-wrap:wrap">${e.status === 'active' ? html`<button class="btn btn-sm btn-danger" data-act="suspend">⏸️ إيقاف الموظف</button>` : html`<button class="btn btn-sm btn-primary" data-act="activate">▶️ تفعيل</button>`}
          <a class="btn btn-sm btn-outline" href="#/ai/chat?to=${e.key}">💬 محادثة</a><button class="btn btn-sm btn-dark" data-act="assign">➕ إسناد مهمة</button></div></div></div>
      <div class="grid grid-4" style="margin-top:1rem">
        <div class="stat"><span class="k">مهام مستلمة (30 يوم)</span><span class="v num">${p.tasks.received || 0}</span></div>
        <div class="stat"><span class="k">مكتملة / فاشلة</span><span class="v"><span class="num">${p.tasks.completed}</span> / <span class="num">${p.tasks.failed}</span></span></div>
        <div class="stat"><span class="k">عمليات مرفوضة (خارج الصلاحية)</span><span class="v num">${p.calls.unauthorized}</span></div>
        <div class="stat"><span class="k">الموثوقية</span><span class="v">${p.reliability ?? '—'}${p.reliability !== null ? '%' : ''}</span><span class="tiny muted">تصحيحات المدير: ${p.humanCorrectionRate ?? '—'}${p.humanCorrectionRate !== null ? '%' : ''}</span></div>
      </div>
      <div class="grid grid-2 stack-sm" style="margin-top:1rem">
        <div class="card"><h3>الصلاحيات (أدوات محددة فقط)</h3>${e.readOnly ? html`<p class="tiny muted">مدقق مستقل: قراءة فقط ولا يمكن منحه أدوات تعديل.</p>` : ''}
          <form id="permf">${d.allTools.map((t) => html`<label class="row between small" style="padding:.25rem 0;border-bottom:1px solid var(--gray-100)"><span>${t.ar} <span class="tiny muted">${t.name}</span> ${badge(t.level === 3 ? 'red' : t.write ? 'amber' : '', `${LEVEL_AR[t.level]}${t.write ? ' · تعديل' : ''}`)}</span>
            <input type="checkbox" name="${t.name}" ${have.has(t.name) ? 'checked' : ''} ${e.readOnly && (t.write || t.level === 3) ? 'disabled' : ''}></label>`)}
          <button class="btn btn-sm btn-primary" style="margin-top:.6rem">حفظ الصلاحيات (يتطلب تأكيد الهوية)</button></form></div>
        <div class="card"><h3>التعليمات المكتوبة (نسخ محفوظة)</h3><p class="tiny muted">الموظفون الحاليون يعملون بقواعد مبرمجة؛ هذه التعليمات توثّق إجراءات العمل وتُستخدم عند ربط ذكاء اصطناعي لاحقاً. لا يمكن للموظف تعديلها.</p>
          <form id="instf"><textarea class="input" name="body" rows="5" maxlength="6000">${d.instructions.find((i) => i.status === 'approved')?.body || ''}</textarea><button class="btn btn-sm btn-dark" style="margin-top:.4rem">حفظ نسخة جديدة</button></form>
          ${d.instructions.map((i) => html`<div class="row between tiny" style="margin-top:.3rem"><span>نسخة ${i.version} ${badge(i.status === 'approved' ? 'green' : '', i.status === 'approved' ? 'المعتمدة' : 'مؤرشفة')} · ${fmtDateTime(i.created_at)}</span>${i.status !== 'approved' ? html`<button class="btn btn-sm btn-ghost" data-restore="${i.id}">استرجاع</button>` : ''}</div>`)}</div>
      </div>
      <div class="card" style="margin-top:1rem"><h3>آخر المهام</h3>${taskTable(d.tasks)}</div>
      <div class="card" style="margin-top:1rem"><h3>آخر العمليات المسجلة</h3><div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>الأداة</th><th>المستوى</th><th>النتيجة</th><th>مهمة</th></tr></thead><tbody>
        ${d.calls.map((x) => html`<tr><td class="tiny">${fmtDateTime(x.created_at)}</td><td class="small">${x.tool}</td><td class="tiny">${LEVEL_AR[x.level] || '—'}</td><td>${badge(x.status === 'ok' ? 'green' : 'red', x.status)} <span class="tiny muted">${x.error || ''}</span></td><td>${x.task_id ? html`<a href="#/ai/tasks?id=${x.task_id}">#${x.task_id}</a>` : ''}</td></tr>`)}</tbody></table></div></div>`);
    bind(el, {
      suspend: async () => { if (await confirmDialog({ title: `إيقاف ${e.name}`, message: 'مهامه تبقى معلّقة ولا يُنفّذ أي عملية حتى تعيد تفعيله.', danger: true, confirmText: 'إيقاف' })) { await api.post(`/api/ai/employees/${key}/status`, { status: 'suspended' }); router.run(); } },
      activate: async () => { await api.post(`/api/ai/employees/${key}/status`, { status: 'active' }); router.run(); },
      assign: () => assignDialog(key, d.kinds),
    });
    $('#permf').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const tools = [...ev.target.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.name);
      try { await api.put(`/api/ai/employees/${key}/tools`, { tools }); toast('تم حفظ الصلاحيات', 'success'); router.run(); } catch (er) { errorToast(er); }
    });
    $('#instf').addEventListener('submit', async (ev) => { ev.preventDefault(); try { await api.put(`/api/ai/employees/${key}/instructions`, { body: ev.target.body.value }); toast('حُفظت نسخة جديدة', 'success'); router.run(); } catch (er) { errorToast(er); } });
    el.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => { await api.post(`/api/ai/knowledge/${b.dataset.restore}/restore`); router.run(); }));
  }

  function assignDialog(key, kinds) {
    const NEEDS = { 'khalid.review_courier': ['userId', 'رقم المندوب (ID)'], 'khalid.courier_check': ['userId', 'رقم المندوب (ID)'], 'noura.review_store': ['storeId', 'رقم المنشأة (ID)'], 'sarah.triage_complaint': ['complaintId', 'رقم الشكوى (ID)'], 'omar.investigate_complaint': ['complaintId', 'رقم الشكوى (ID)'], 'maryam.order_payment_check': ['orderId', 'رقم الطلب (ID)'], 'youssef.review_task': ['taskId', 'رقم المهمة'] };
    const m = modal({ title: `إسناد مهمة لـ ${emps[key]?.name}`, body: html`<form id="asf"><div class="field"><label>المهمة</label><select class="input" name="kind">${kinds.map((k) => html`<option value="${k.kind}">${k.title}</option>`)}</select></div>
      <div class="field" id="asref"></div><div class="field"><label>الأولوية</label><select class="input" name="priority">${Object.entries(PRIO_AR).map(([k, t]) => html`<option value="${k}" ${k === 'normal' ? 'selected' : ''}>${t}</option>`)}</select></div>
      <div class="field"><label>ملاحظات (اختياري)</label><input class="input" name="description" maxlength="500"></div></form>`, foot: html`<button class="btn btn-primary" id="asgo">إسناد</button><button class="btn btn-ghost" data-close>إلغاء</button>` });
    const f = m.el.querySelector('#asf');
    const upd = () => { const n = NEEDS[f.kind.value]; m.el.querySelector('#asref').innerHTML = n ? String(html`<label>${n[1]}</label><input class="input num" name="ref" data-k="${n[0]}" inputmode="numeric" required>`) : ''; };
    f.kind.addEventListener('change', upd); upd();
    m.el.querySelector('#asgo').addEventListener('click', async () => {
      const r = f.querySelector('[name=ref]');
      try { const d = await api.post('/api/ai/tasks', { assignee: key, kind: f.kind.value, priority: f.priority.value, description: f.description.value, refs: r ? { [r.dataset.k]: Number(r.value) } : {} }); m.close(); toast(`أُسندت المهمة #${d.task.id}`, 'success'); router.go(`#/ai/tasks?id=${d.task.id}`); } catch (e) { errorToast(e); }
    });
  }

  // ---------------- Tasks ----------------
  const taskTable = (rows) => html`<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>المهمة</th><th>الموظف</th><th>الحالة</th><th>الأولوية</th><th>طلبها</th><th>آخر تحديث</th></tr></thead><tbody>
    ${rows.length ? rows.map((t) => html`<tr class="click" data-href="#/ai/tasks?id=${t.id}"><td class="num">${t.id}</td><td class="small">${t.depth ? '↳ '.repeat(t.depth) : ''}${t.title}</td><td>${empChip(t.assignee)}</td><td>${badge(TASK_CLS[t.status], t.statusAr)}</td><td class="tiny">${PRIO_AR[t.priority]}</td><td class="tiny">${t.requesterName}</td><td class="tiny">${timeAgo(t.updated_at)}</td></tr>`) : html`<tr><td colspan="7" class="muted small">لا توجد مهام</td></tr>`}</tbody></table></div>`;
  async function tasks(el) {
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    if (qp.get('id')) return taskDetail(el, Number(qp.get('id')));
    const status = qp.get('status') || 'open';
    const d = await api.get(`/api/ai/tasks?status=${status === 'all' ? '' : status}${qp.get('assignee') ? `&assignee=${qp.get('assignee')}` : ''}`);
    mount(el, html`<div class="chips" style="margin-bottom:.8rem">${[['open', 'المفتوحة'], ['waiting_approval', 'بانتظار موافقة'], ['escalated', 'المُصعّدة'], ['failed', 'الفاشلة'], ['completed', 'المكتملة'], ['cancelled', 'الملغاة'], ['all', 'الكل']].map(([k, t]) => html`<a class="chip ${status === k ? 'active' : ''}" href="#/ai/tasks?status=${k}">${t}</a>`)}</div>
      ${taskTable(d.tasks)}`);
  }
  async function taskDetail(el, id) {
    const d = await api.get(`/api/ai/tasks/${id}`);
    const t = d.task;
    const res = t.result;
    mount(el, html`<a href="#/ai/tasks" class="small">→ كل المهام</a>
      <div class="card" style="margin-top:.6rem"><div class="row between" style="flex-wrap:wrap;gap:.5rem"><div><h3 style="margin:0">#${t.id} ${t.title}</h3>
        <div class="small muted">${empChip(t.assignee)} · طلبها: ${t.requesterName} · ${badge(TASK_CLS[t.status], t.statusAr)} · أولوية ${PRIO_AR[t.priority]} · محاولات ${t.attempts}</div>
        ${d.parent ? html`<div class="tiny">ضمن المهمة <a href="#/ai/tasks?id=${d.parent.id}">#${d.parent.id} ${d.parent.title}</a></div>` : ''}</div>
        <div class="row" style="gap:.4rem;flex-wrap:wrap">${!['completed', 'failed', 'cancelled'].includes(t.status) ? html`<select class="input" id="prio" style="width:auto;min-height:34px">${Object.entries(PRIO_AR).map(([k, x]) => html`<option value="${k}" ${k === t.priority ? 'selected' : ''}>${x}</option>`)}</select><button class="btn btn-sm btn-danger" data-act="cancel">إلغاء المهمة</button>` : ''}
          ${t.status === 'failed' ? html`<button class="btn btn-sm btn-primary" data-act="retry">إعادة المحاولة</button>` : ''}
          ${t.status === 'escalated' ? html`<button class="btn btn-sm btn-primary" data-act="ack">✔️ اطلعت وتعاملت معها</button>` : ''}
          ${['completed', 'escalated', 'waiting_approval'].includes(t.status) ? html`<button class="btn btn-sm btn-outline" data-fb="correct">👍 صحيحة</button><button class="btn btn-sm btn-outline" data-fb="incorrect">👎 غير صحيحة</button>` : ''}</div></div>
        ${t.error ? html`<div class="alert danger small" style="margin-top:.6rem">${t.error}</div>` : ''}
        ${res ? html`<div class="card flat" style="margin-top:.6rem"><div class="tiny muted">النتيجة ${badge('', res.mode === 'rules' ? 'تنفيذ آلي بقواعد' : res.mode || '')}</div><div class="small" style="${pre};margin-top:.3rem">${res.summary || ''}</div>
          ${res.facts?.length ? html`<div class="tiny" style="margin-top:.4rem"><b>وقائع موثّقة من السجلات:</b><ul>${res.facts.map((f) => html`<li>${f}</li>`)}</ul></div>` : ''}
          ${res.claim ? html`<div class="tiny" style="margin-top:.4rem"><b>ادعاء غير موثّق:</b> «${res.claim.text}»</div>` : ''}</div>` : ''}</div>
      ${d.children.length ? html`<div class="card" style="margin-top:1rem"><h3>المهام الفرعية</h3>${taskTable(d.children)}</div>` : ''}
      ${d.approvals.length ? html`<div class="card" style="margin-top:1rem"><h3>طلبات الموافقة</h3>${d.approvals.map((a) => html`<div class="row between small" style="padding:.3rem 0"><span>#${a.id} ${a.action} ${badge(APPR_CLS[a.status], APPR_AR[a.status])}</span><a href="#/ai/approvals">فتح ←</a></div>`)}</div>` : ''}
      <div class="card" style="margin-top:1rem"><h3>التواصل حول المهمة</h3>${d.messages.map((m) => { const s = SENDER(m.sender, emps); return html`<div style="padding:.4rem 0;border-bottom:1px solid var(--gray-100)"><div class="tiny muted">${s.avatar} ${s.name}${m.recipient ? html` ← ${SENDER(m.recipient, emps).name}` : ''} · ${fmtDateTime(m.created_at)} · ${m.kind}</div><div class="small" style="${pre}">${m.body}</div></div>`; })}</div>
      <div class="card" style="margin-top:1rem"><h3>العمليات المنفذة عبر محرك العمليات</h3><div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>الموظف</th><th>الأداة</th><th>المدخلات</th><th>النتيجة</th></tr></thead><tbody>
        ${d.calls.map((x) => html`<tr><td class="tiny">${fmtDateTime(x.created_at)}</td><td>${empChip(x.employee)}</td><td class="small">${x.tool}</td><td class="tiny" style="max-width:260px;overflow-wrap:anywhere">${x.args}</td><td>${badge(x.status === 'ok' ? 'green' : 'red', x.status)} <span class="tiny">${x.error || ''}</span></td></tr>`)}</tbody></table></div></div>`);
    bind(el, {
      cancel: async () => { if (await confirmDialog({ title: 'إلغاء المهمة', message: 'سيتم إلغاء المهمة وأي طلب موافقة معلّق لها.', danger: true })) { try { await api.post(`/api/ai/tasks/${id}/cancel`); router.run(); } catch (e) { errorToast(e); } } },
      retry: async () => { try { await api.post(`/api/ai/tasks/${id}/retry`); router.run(); } catch (e) { errorToast(e); } },
      ack: async () => { const note = await confirmDialog({ title: 'إقفال الأمر المُصعّد', message: 'سيُسجل أنك اطلعت وتعاملت معه.', input: { label: 'ملاحظة (اختياري)', required: false } }); if (note === false) return; try { await api.post(`/api/ai/tasks/${id}/acknowledge`, { note: typeof note === 'string' ? note : '' }); router.run(); } catch (e) { errorToast(e); } },
    });
    el.querySelector('#prio')?.addEventListener('change', async (e) => { await api.post(`/api/ai/tasks/${id}/priority`, { priority: e.target.value }); toast('تم تغيير الأولوية', 'success'); });
    el.querySelectorAll('[data-fb]').forEach((b) => b.addEventListener('click', async () => {
      const note = b.dataset.fb === 'incorrect' ? await confirmDialog({ title: 'تقييم النتيجة', message: 'ما الخطأ؟ يُسجل في أداء الموظف.', input: { label: 'ملاحظة', required: false } }) : '';
      if (note === false) return;
      await api.post(`/api/ai/tasks/${id}/feedback`, { verdict: b.dataset.fb, note: typeof note === 'string' ? note : '' }); toast('سُجل التقييم', 'success');
    }));
  }

  // ---------------- Approvals ----------------
  async function approvals(el) {
    const d = await api.get('/api/ai/approvals');
    mount(el, html`<div class="alert info small" style="margin-bottom:1rem">كل طلب مرتبط بإجراء محدد (الهدف والمبلغ والسبب) ويُنفّذ مرة واحدة فقط. الموافقة تتطلب تأكيد هويتك. المبالغ المالية لا تُحوَّل آلياً أبداً.</div>
      ${d.approvals.length ? d.approvals.map((a) => html`<div class="card" style="margin-bottom:.8rem;${a.status === 'pending' ? 'border-inline-start:5px solid var(--orange)' : ''}">
        <div class="row between" style="flex-wrap:wrap;gap:.4rem"><b>#${a.id} ${a.actionAr}</b>${badge(APPR_CLS[a.status], APPR_AR[a.status])}</div>
        <div class="small muted">مقدَّم من ${empChip(a.employee)} · الهدف: ${({ store: 'منشأة', courier: 'مندوب', complaint: 'شكوى' })[a.target_type] || a.target_type} <bdi class="num">#${a.target_id}</bdi>${a.amount ? html` · المبلغ: <b class="num">${a.amount}</b> ج.س` : ''} · ${fmtDateTime(a.created_at)}${a.task_id ? html` · <a href="#/ai/tasks?id=${a.task_id}">المهمة #${a.task_id}</a>` : ''}</div>
        <p class="small" style="${pre};margin-top:.4rem">${a.reason}</p>
        ${a.evidence.length ? html`<div class="tiny"><b>الأدلة:</b><ul>${a.evidence.map((x) => html`<li>${x}</li>`)}</ul></div>` : ''}
        ${a.exec_result ? html`<div class="tiny muted">${a.exec_result.ar || a.exec_result.error || a.exec_result.done || ''}</div>` : ''}
        ${a.status === 'pending' ? html`<div class="row wrap" style="gap:.5rem;margin-top:.5rem"><button class="btn btn-sm btn-primary" data-ok="${a.id}">✔️ موافقة وتنفيذ</button><button class="btn btn-sm btn-danger" data-no="${a.id}">✖️ رفض</button>
          ${a.target_type === 'store' ? html`<a class="btn btn-sm btn-ghost" href="#/merchants?status=pending">راجع المنشأة</a>` : a.target_type === 'courier' ? html`<a class="btn btn-sm btn-ghost" href="#/couriers?status=pending">راجع المندوب</a>` : html`<a class="btn btn-sm btn-ghost" href="#/complaints">راجع الشكوى</a>`}</div>` : ''}</div>`) : html`<div class="empty"><div class="big">✅</div><h3>لا توجد طلبات موافقة</h3></div>`}`);
    const decide = async (id, decision) => {
      const note = await confirmDialog({ title: decision === 'approve' ? 'تأكيد الموافقة والتنفيذ' : 'رفض الطلب', message: decision === 'approve' ? 'سيُنفّذ الإجراء فوراً باستخدام نفس منطق لوحة الإدارة.' : 'لن يُنفّذ أي إجراء.', danger: decision !== 'approve', confirmText: decision === 'approve' ? 'موافقة' : 'رفض', input: { label: 'ملاحظة (اختياري)', required: false } });
      if (note === false) return;
      try { const r = await api.post(`/api/ai/approvals/${id}/decide`, { decision, note: typeof note === 'string' ? note : '' }); toast(APPR_AR[r.status] || r.status, r.status === 'failed' ? 'error' : 'success'); router.run(); } catch (e) { errorToast(e); }
    };
    el.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () => decide(b.dataset.ok, 'approve')));
    el.querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () => decide(b.dataset.no, 'reject')));
  }

  // ---------------- Reports ----------------
  async function reports(el) {
    const [d, w] = await Promise.all([api.get('/api/ai/reports?kind=daily'), api.get('/api/ai/weekly')]);
    const money = (x) => (x === null || x === undefined ? '—' : `${Number(x).toLocaleString('en-US')} ج.س`);
    const one = (r) => { const x = r.data; return html`<div class="card" style="margin-bottom:1rem"><div class="row between"><h3 style="margin:0">📋 ${r.period_start}</h3>${x.complete ? badge('green', 'مكتمل') : badge('amber', 'غير مكتمل')}</div>
      ${x.missingSections?.length ? html`<div class="alert warn tiny" style="margin-top:.4rem">أقسام ناقصة: ${x.missingSections.join('، ')}</div>` : ''}
      <div class="grid grid-4" style="margin-top:.6rem">
        <div><div class="tiny muted">الطلبات</div><b class="num">${x.operations?.total ?? '—'}</b><div class="tiny">مسلّم ${x.operations?.delivered ?? '—'} · ملغي ${x.operations?.cancelled ?? '—'} · متأخر ${x.operations?.delivered_late ?? '—'}</div></div>
        <div><div class="tiny muted">الانضمام</div>${x.business ? html`<b class="num">${x.business.pending}</b> <span class="tiny">معلّق (${x.business.ready} جاهز)</span>` : html`<span class="tiny muted">غير متوفر</span>`}</div>
        <div><div class="tiny muted">الشكاوى</div>${x.customers ? html`<b class="num">${x.customers.open}</b> <span class="tiny">مفتوحة (${x.customers.newToday} جديدة)</span>` : html`<span class="tiny muted">غير متوفر</span>`}</div>
        <div><div class="tiny muted">المالية (من القيود)</div>${x.finance ? html`<b>${money(x.finance.orders_value)}</b><div class="tiny">رسوم توصيل ${money(x.finance.delivery_charges)} · فروقات ${x.finance.discrepancies}</div>` : html`<span class="tiny muted">غير متوفر</span>`}</div></div>
      <div class="small" style="margin-top:.6rem">👥 الموظفون: ${x.workforce?.completed} مكتملة · ${x.workforce?.open} مفتوحة · ${x.workforce?.failed} فاشلة · موافقات معلّقة ${x.pendingApprovals}</div>
      ${x.attention?.length ? html`<div class="alert warn small" style="margin-top:.5rem">⚠️ ${x.attention.join(' · ')}</div>` : html`<div class="alert info small" style="margin-top:.5rem">✅ لا أمور حرجة</div>`}</div>`; };
    mount(el, html`<div class="row between" style="margin-bottom:.8rem"><h3 style="margin:0">التقارير اليومية</h3><button class="btn btn-sm btn-dark" data-act="daily">اطلب تقرير اليوم</button></div>
      <div class="card" style="margin-bottom:1rem"><h3>الأسبوع (من التقارير اليومية المسجلة)</h3><p class="small">${w.daysCovered ? html`${w.from} → ${w.to}: ${w.totals.orders} طلب · ${w.totals.delivered} مسلّم · ${w.totals.late} متأخر · قيمة مسلّمة ${money(w.totals.ordersValue)} · مهام مكتملة ${w.totals.tasksCompleted}` : 'لا توجد تقارير يومية بعد.'}</p>
        ${w.missingDays ? html`<p class="tiny muted">أيام بدون تقرير: ${w.missingDays} (لم تُقدَّر أرقامها)</p>` : ''}</div>
      ${d.reports.length ? d.reports.map(one) : html`<div class="empty"><div class="big">📋</div><h3>لا توجد تقارير بعد</h3></div>`}`);
    bind(el, { daily: async () => { try { await api.post('/api/ai/reports/daily'); toast('بدأ التجهيز', 'success'); setTimeout(() => router.run(), 3000); } catch (e) { errorToast(e); } } });
  }

  // ---------------- Performance ----------------
  async function performance(el, o) {
    mount(el, html`<div class="alert info small" style="margin-bottom:1rem">الموثوقية تُحسب من النتائج المتحقق منها: الفشل وتصحيحات المدير ومحاولات تجاوز الصلاحيات تخفضها. السرعة لا تُكافأ على حساب الدقة.</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>الموظف</th><th>مستلمة</th><th>مكتملة</th><th>فاشلة</th><th>مُصعّدة</th><th>متأخرة</th><th>متوسط زمن التنفيذ</th><th>فشل التحقق</th><th>مرفوضة (صلاحيات)</th><th>تصحيح المدير</th><th>الموثوقية</th></tr></thead><tbody>
      ${o.employees.map((e) => { const p = e.performance; return html`<tr><td>${e.avatar} ${e.name}</td><td class="num">${p.tasks.received || 0}</td><td class="num">${p.tasks.completed}</td><td class="num">${p.tasks.failed}</td><td class="num">${p.tasks.escalated}</td><td class="num">${p.tasks.overdue}</td>
        <td class="num">${p.tasks.avg_seconds ?? '—'}${p.tasks.avg_seconds !== null && p.tasks.avg_seconds !== undefined ? ' ث' : ''}</td><td class="num">${p.verificationFailures}</td><td class="num">${p.calls.unauthorized}</td><td class="num">${p.humanCorrectionRate ?? '—'}${p.humanCorrectionRate !== null ? '%' : ''}</td><td><b>${p.reliability ?? '—'}${p.reliability !== null ? '%' : ''}</b></td></tr>`; })}</tbody></table></div>
      <p class="tiny muted" style="margin-top:.5rem">آخر 30 يوماً · «—» تعني لا توجد بيانات كافية.</p>`);
  }

  // ---------------- Internal communication ----------------
  async function comms(el) {
    const d = await api.get('/api/ai/messages');
    mount(el, html`<div class="card">${d.messages.length ? d.messages.map((m) => { const s = SENDER(m.sender, emps); return html`<div style="padding:.45rem 0;border-bottom:1px solid var(--gray-100)"><div class="tiny muted">${s.avatar} ${s.name}${m.recipient ? html` ← ${SENDER(m.recipient, emps).name}` : ''} · ${fmtDateTime(m.created_at)} ${m.task_id ? html`· <a href="#/ai/tasks?id=${m.task_id}">#${m.task_id}</a>` : ''}</div><div class="small" style="${pre}">${m.body}</div></div>`; }) : html`<p class="muted small">لا يوجد تواصل بعد.</p>`}</div>`);
  }

  // ---------------- Audit ----------------
  async function audit(el) {
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const d = await api.get(`/api/ai/audit?${new URLSearchParams(Object.fromEntries([...qp].filter(([k]) => ['employee', 'status'].includes(k))))}`);
    mount(el, html`<div class="chips" style="margin-bottom:.8rem">${[['', 'الكل'], ['denied', 'مرفوضة'], ['blocked', 'موقوفة'], ['error', 'أخطاء'], ['ok', 'ناجحة']].map(([k, t]) => html`<a class="chip ${(qp.get('status') || '') === k ? 'active' : ''}" href="#/ai/audit?status=${k}">${t}</a>`)}</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>الوقت</th><th>الموظف</th><th>الأداة</th><th>المستوى</th><th>المدخلات</th><th>النتيجة</th><th>مهمة</th></tr></thead><tbody>
      ${d.calls.map((x) => html`<tr><td class="tiny">${fmtDateTime(x.created_at)}</td><td>${empChip(x.employee)}</td><td class="small">${x.toolAr}</td><td class="tiny">${LEVEL_AR[x.level] || '—'}</td><td class="tiny" style="max-width:260px;overflow-wrap:anywhere">${JSON.stringify(x.args)}</td><td>${badge(x.status === 'ok' ? 'green' : 'red', x.status)} <span class="tiny">${x.error || ''}</span></td><td>${x.task_id ? html`<a href="#/ai/tasks?id=${x.task_id}">#${x.task_id}</a>` : ''}</td></tr>`)}</tbody></table></div>`);
  }

  // ---------------- Automation rules ----------------
  async function automation(el, o) {
    const RULES = [['courier_review', '🛵 طلب مندوب جديد ← خالد يراجع اكتمال المستندات'], ['store_review', '🏪 طلب منشأة جديد ← نورة تراجع المستندات والنواقص'], ['complaint_triage', '🎧 شكوى جديدة ← سارة تصنّف وتحوّل لعمر'], ['finance_scan', '💰 كل 6 ساعات ← مريم تفحص الفروقات ويوسف يتحقق'], ['daily_report', '📋 نهاية اليوم (11:30 م بتوقيت الخرطوم) ← أحمد يجهّز التقرير'], ['reg_fee_followup', '💳 منشأة لم تدفع رسوم التسجيل خلال يومين ← نورة تذكّرها (كل 3 أيام كحد أقصى)'], ['payments_followup', '⏳ إيصالات رسوم أو ترويج معلّقة أكثر من 6 ساعات ← مريم تنبّه الإدارة'], ['ads_followup', '📣 يومياً ← ليان تتابع الحملات وترسل نصائح للمتاجر، وكل اثنين تقرير أسبوعي للإعلانات'], ['risk_scan', '🛡️ كل 12 ساعة ← هند تمسح الأنماط المريبة وتنبّهك بالأدلة'], ['store_performance', '📈 يومياً ← سامي يتابع أداء المنشآت ويرسل نصائح تحسين، وكل أحد تقرير أسبوعي']];
    mount(el, html`<div class="card"><h3>المحفّزات الآلية</h3><label class="row between" style="padding:.5rem 0;border-bottom:1px solid var(--gray-100)"><b>تشغيل المحفّزات الآلية</b><span class="switch"><input type="checkbox" data-k="automation" ${o.controls.automation ? 'checked' : ''}><span></span></span></label>
      ${RULES.map(([k, t]) => html`<label class="row between small" style="padding:.5rem 0;border-bottom:1px solid var(--gray-100)"><span>${t}</span><span class="switch"><input type="checkbox" data-rule="${k}" ${o.controls.rules[k] ? 'checked' : ''}><span></span></span></label>`)}
      <p class="tiny muted" style="margin-top:.5rem">كل حدث يُعالَج مرة واحدة فقط. التغيير يتطلب تأكيد هويتك.</p></div>`);
    el.querySelectorAll('input[type=checkbox]').forEach((i) => i.addEventListener('change', async () => {
      const body = i.dataset.rule ? { rules: { [i.dataset.rule]: i.checked } } : { automation: i.checked };
      try { await api.put('/api/ai/controls', body); toast('تم الحفظ', 'success'); } catch (e) { errorToast(e); i.checked = !i.checked; }
    }));
  }

  // ---------------- Knowledge base ----------------
  async function knowledge(el) {
    const d = await api.get('/api/ai/knowledge');
    mount(el, html`<div class="alert info small" style="margin-bottom:1rem">إجراءات العمل المعتمدة منك فقط تصبح رسمية، مع حفظ كل النسخ وإمكانية الاسترجاع. الموظفون لا يستطيعون تعديلها أو تعديل تعليماتهم.</div>
      <div class="card" style="margin-bottom:1rem"><h3>إضافة إجراء عمل</h3><form id="kbf"><div class="field"><label>العنوان</label><input class="input" name="title" required maxlength="120"></div>
        <div class="field"><label>النص</label><textarea class="input" name="body" rows="4" required maxlength="8000"></textarea></div><button class="btn btn-sm btn-primary">حفظ واعتماد</button></form></div>
      ${d.docs.map((k) => html`<div class="card flat" style="margin-bottom:.5rem"><div class="row between"><b>${k.title}</b><span>${badge(k.status === 'approved' ? 'green' : '', k.status === 'approved' ? `معتمد · نسخة ${k.version}` : `مؤرشف · نسخة ${k.version}`)} ${k.status !== 'approved' ? html`<button class="btn btn-sm btn-ghost" data-restore="${k.id}">استرجاع</button>` : ''}</span></div><p class="small" style="${pre}">${k.body}</p></div>`)}`);
    $('#kbf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api.post('/api/ai/knowledge', { title: e.target.title.value, body: e.target.body.value }); router.run(); } catch (er) { errorToast(er); } });
    el.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => { await api.post(`/api/ai/knowledge/${b.dataset.restore}/restore`); router.run(); }));
  }

  // ---------------- System health & emergency ----------------
  async function system(el, o) {
    const c = o.controls;
    const mb = (o.health.dbBytes / 1048576).toFixed(1);
    mount(el, html`<div class="card" style="border:2px solid var(--red)"><h3 style="color:var(--red)">🚨 أزرار الطوارئ</h3><p class="small muted">تعمل فوراً بضغطة واحدة.</p>
        <div class="row" style="gap:.5rem;flex-wrap:wrap;margin-top:.5rem"><button class="btn btn-danger" data-em="readonly">⏹️ إيقاف كل الإجراءات (مراقبة فقط)</button><button class="btn btn-danger" data-em="stop_finance">💰 إيقاف العمليات المالية</button><button class="btn btn-outline" data-em="cancel_pending">🗑️ إلغاء كل المهام غير المنفذة</button></div></div>
      <div class="card" style="margin-top:1rem"><h3>مفاتيح التحكم</h3>
        ${[['readOnly', 'وضع المراقبة فقط (لا إجراءات ولا اقتراحات)'], ['writesSuspended', 'إيقاف كل عمليات التعديل'], ['financeSuspended', 'إيقاف الأدوات والاقتراحات المالية'], ['automation', 'المحفّزات الآلية']].map(([k, t]) => html`<label class="row between small" style="padding:.5rem 0;border-bottom:1px solid var(--gray-100)"><span>${t}</span><span class="switch"><input type="checkbox" data-c="${k}" ${c[k] ? 'checked' : ''}><span></span></span></label>`)}
        <p class="tiny muted" style="margin-top:.4rem">تغيير المفاتيح يتطلب تأكيد هويتك. مراحل التشغيل المقترحة: مراقبة فقط ← توصيات بإشراف ← أتمتة محدودة ← تفعيل تدريجي.</p></div>
      <div class="grid grid-2 stack-sm" style="margin-top:1rem">
        <div class="card"><h3>صحة النظام</h3><div class="sum-row"><span>آخر عملية مسجلة</span><span>${o.health.lastActivityAt ? timeAgo(o.health.lastActivityAt) : '—'}</span></div><div class="sum-row"><span>مهام فاشلة (بحاجة مراجعة)</span><a href="#/ai/tasks?status=failed" class="num">${o.health.deadLetters}</a></div>
          <div class="sum-row"><span>حجم قاعدة البيانات</span><span class="num">${mb} MB / 500 MB</span></div><div class="sum-row"><span>حذف سجلات المكتب الأقدم من</span><span>90 يوماً</span></div></div>
        <div class="card"><h3>التكامل والتكلفة</h3><div class="sum-row"><span>الذكاء الاصطناعي</span><span>${o.llm.enabled ? badge('green', 'مفعّل') : badge('', o.llm.configured ? 'موقوف من المدير' : 'لا يوجد مفتاح')}</span></div>
          ${(o.llm.providers || []).map((p, i) => html`<div class="sum-row"><span>${i + 1}. ${p.name} ${p.paid ? html`<span class="badge amber">احتياطي مدفوع — بعد المجاني فقط</span>` : ''} <span class="tiny muted">${p.model || 'يُختار تلقائياً'}</span></span><span>${p.cooling ? badge('amber', 'متوقف مؤقتاً — يُستخدم التالي') : p.lastOkAt ? badge('green', 'يعمل') : badge('', 'لم يُستخدم بعد')}</span></div>`)}
          <div class="sum-row"><span>${(o.llm.providers || []).length + 1}. التنفيذ بالقواعد</span><span>${badge('green', 'احتياطي دائم')}</span></div>
          ${o.llm.configured ? html`<button class="btn btn-sm ${o.llm.enabled ? 'btn-outline' : 'btn-primary'}" data-llm="${o.llm.enabled ? '0' : '1'}" style="margin:.4rem 0">${o.llm.enabled ? 'إيقاف الذكاء الاصطناعي' : 'تشغيل الذكاء الاصطناعي'}</button>` : ''}<div class="sum-row"><span>استهلاك اليوم</span><span class="num">${o.llm.today.tokens} / ${o.llm.today.cap || 0}</span></div>
          <div class="sum-row"><span>الصوت</span><span>${badge('', 'مؤجل — معطّل')}</span></div><p class="tiny muted" style="margin-top:.4rem">باقات مجانية فقط (بدون بطاقة)، ولا يُفعَّل أي مزوّد مدفوع بدون موافقتك. حدود الاستخدام اليومية والشهرية مفروضة، ولا تُرسل أرقام هواتف كاملة أو مستندات للنموذج.</p></div></div>`);
    el.querySelectorAll('[data-em]').forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.em === 'cancel_pending' && !(await confirmDialog({ title: 'إلغاء المهام', message: 'سيتم إلغاء كل المهام التي لم تُنفّذ بعد.', danger: true }))) return;
      try { const r = await api.post('/api/ai/emergency', { action: b.dataset.em }); toast(r.cancelled !== undefined ? `أُلغيت ${r.cancelled} مهمة` : 'تم التفعيل', 'success'); router.run(); } catch (e) { errorToast(e); }
    }));
    el.querySelector('[data-llm]')?.addEventListener('click', async (e) => { try { await api.post('/api/ai/llm', { enabled: e.target.dataset.llm === '1' }); router.run(); } catch (er) { errorToast(er); } });
    el.querySelectorAll('[data-c]').forEach((i) => i.addEventListener('change', async () => {
      try { await api.put('/api/ai/controls', { [i.dataset.c]: i.checked }); toast('تم الحفظ', 'success'); router.run(); } catch (e) { errorToast(e); i.checked = !i.checked; }
    }));
  }

  // ---------------- Training & exam ----------------
  async function training(el, o) {
    const d = await api.get('/api/ai/training');
    const AUD = { customer: 'عميل', abroad: 'مغترب', merchant: 'متجر', courier: 'مندوب', prospect: 'شريك جديد' };
    const EXP = { answer: ['green', 'يجاوب'], either: ['green', 'يجاوب (والقرار للإدارة)'], escalate: ['amber', 'يرفع للإدارة'], complaint: ['red', 'يسجّل شكوى'] };
    let filter = '';
    const draw = (rep) => {
      const pct = rep && rep.done ? Math.round((rep.passed / rep.done) * 100) : 0;
      const bank = d.bank.filter((e) => !filter || e.emp === filter);
      mount(el, html`${RULES_NOTE}
        <div class="card"><div class="row between wrap"><div><h3>🎓 تدريب الموظفين الإلكترونيين</h3>
          <p class="small muted" style="margin-top:.3rem">بنك فيه <b class="num">${d.bank.length}</b> سؤال حقيقي بإجاباته المعتمدة (أرقامها من إعداداتك الحالية). مع كل رسالة، الموظف بيشوف أقرب 3 إجابات معتمدة ويرد بأسلوبه. والامتحان بيسأل الموظفين الحقيقيين <b class="num">${d.examSize}</b> سؤال بصيغ مختلفة (لهجة وأخطاء كتابة) — بدون إرسال أي رسالة لأي زول — ويصحّح كل رد.</p></div>
          <div class="row wrap" style="gap:.4rem">${rep && rep.status === 'interrupted' ? html`<button class="btn btn-success btn-sm" data-resume="${rep.id}">▶️ كمّل الامتحان (${rep.done}/${rep.total})</button>` : ''}${rep && rep.status === 'running' ? html`<span class="badge amber">⏳ الامتحان شغال ${rep.done}/${rep.total}</span>` : html`<button class="btn btn-primary btn-sm" data-exam="0">🎓 امتحان كامل</button><button class="btn btn-outline btn-sm" data-exam="20">⚡ امتحان سريع (20 سؤال)</button>`}</div></div>
          <p class="tiny muted" style="margin-top:.4rem">الامتحان بيستخدم الذكاء الاصطناعي المجاني نفسه اللي بيرد على العملاء، فبيتوقف براهو لو الاستهلاك وصل نص الحد اليومي أو الحد خلص — عشان العملاء الحقيقيين ما يتأثروا. امتحان كامل واحد في اليوم كفاية.</p></div>
        ${rep ? html`<div class="card" style="margin-top:1rem"><div class="row between wrap"><h3>آخر امتحان — ${{ running: 'جاري', interrupted: rep.note ? 'اتوقف مؤقتاً' : 'اتوقف لما السيرفر اتحدث — اضغط «كمّل»', failed: 'اتوقف بخطأ' }[rep.status] || 'انتهى'}</h3><span class="small muted">${rep.createdAt}</span></div>
          ${rep.note ? html`<div class="alert warn" style="margin-top:.5rem">⏸️ ${rep.note}. الأسئلة اللي ما اتجاوبت بسبب كده ما اتحسبت على الموظفين — اضغط «كمّل» بعد ساعة أو بكرة.</div>` : ''}
          <div class="grid grid-4 stack-sm adstats" style="margin-top:.6rem"><div><span>النتيجة</span><b class="num ${pct >= 85 ? 'green' : pct >= 70 ? 'amber' : 'red'}">${pct}%</b></div><div><span>نجح</span><b class="num">${rep.passed}</b></div><div><span>رسب</span><b class="num">${rep.results.filter((r) => r.pass === false).length}</b></div><div><span>تم</span><b class="num">${rep.done}/${rep.total}</b></div></div>
          <div class="row wrap" style="gap:.4rem;margin-top:.6rem">${rep.byEmployee.map((b) => html`<span class="badge">${emps[b.emp]?.avatar || ''} ${emps[b.emp]?.name || b.emp}: <b class="num">${b.passed}/${b.total}</b></span>`)}</div>
          ${rep.results.filter((r) => r.pass === false).length ? html`<h4 style="margin-top:1rem">الردود اللي محتاجة تحسين</h4>${rep.results.filter((r) => r.pass === false).map((r) => html`<details class="card flat" style="margin-top:.5rem"><summary><b>${r.q}</b> <span class="tiny muted">${emps[r.emp]?.name || r.emp}</span> <span class="tiny red">— ${r.reasons.join(' · ')}</span></summary>
            <div class="small" style="margin-top:.4rem"><b>رد الموظف:</b> ${r.reply || '—'}</div><div class="small green" style="margin-top:.3rem"><b>الإجابة المعتمدة:</b> ${r.approved}</div></details>`)}` : ''}
          ${rep.results.filter((r) => r.pass).length ? html`<details style="margin-top:.8rem"><summary class="small">عرض الردود الناجحة (${rep.results.filter((r) => r.pass).length})</summary>${rep.results.filter((r) => r.pass).map((r) => html`<div class="card flat" style="margin-top:.4rem"><b class="small">${r.q}</b><div class="small muted" style="margin-top:.2rem">${r.reply || '(سجّل شكوى)'}</div></div>`)}</details>` : ''}</div>` : ''}
        <div class="card" style="margin-top:1rem"><div class="row between wrap"><h3>📚 بنك الأسئلة والإجابات المعتمدة</h3>
          <select class="input" style="width:auto" id="tf"><option value="">كل الموظفين</option>${[...new Set(d.bank.map((e) => e.emp))].map((k) => html`<option value="${k}" ${filter === k ? 'selected' : ''}>${emps[k]?.name || k} (${d.bank.filter((e) => e.emp === k).length})</option>`)}</select></div>
          ${bank.map((e) => html`<details class="card flat" style="margin-top:.4rem"><summary><b class="small">${e.q}</b> <span class="tiny muted">${emps[e.emp]?.name || e.emp} · ${AUD[e.aud]}</span> ${badge(...(EXP[e.expect] || ['', e.expect]))}</summary><p class="small" style="margin-top:.4rem">${e.ans}</p></details>`)}</div>`);
      el.querySelectorAll('[data-exam]').forEach((b) => b.addEventListener('click', async () => {
        try { const r = await api.post('/api/ai/exam', Number(b.dataset.exam) ? { limit: Number(b.dataset.exam) } : {}); toast('بدأ الامتحان — النتائج بتظهر هنا أول بأول', 'success'); poll(r.id); } catch (e) { errorToast(e); }
      }));
      el.querySelector('[data-resume]')?.addEventListener('click', async (ev) => { try { const r = await api.post(`/api/ai/exam/${ev.currentTarget.dataset.resume}/resume`, {}); toast('الامتحان كمّل من مكانه', 'success'); poll(r.id); } catch (e) { errorToast(e); } });
      el.querySelector('#tf')?.addEventListener('change', (e) => { filter = e.target.value; draw(rep); });
    };
    let timer = null;
    const poll = (id) => {
      clearInterval(timer);
      const go = async () => { if (!document.body.contains(el)) return clearInterval(timer); const rep = await api.get(`/api/ai/exam/${id}`).catch(() => null); if (rep) { draw(rep); if (rep.status !== 'running') clearInterval(timer); } };
      go(); timer = setInterval(go, 5000);
    };
    draw(d.last);
    if (d.last?.status === 'running') poll(d.last.id);
    void o;
  }

  void drawer;
  return { page };
}
