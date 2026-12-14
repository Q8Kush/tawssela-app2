// «تواصل مع الموظفين»: the in-app support chat (customer, store, courier). Live through the 'chat' event, with a
// light polling fallback; the composer stays usable while the employee is typing.
import { html, mount, esc, toast, errorToast, timeAgo } from './ui.js';
import { canListen, canSpeak, listen, speak, stopSpeaking, primeSpeech, voiceConversation, waitForReply, voicePref, genderLabel, toggleVoiceGender } from './voice.js';

const linkify = (s) => esc(s).replace(/\n/g, '<br>');

/**
 * Render the chat into `el`. opts: { api, orderId, title }. Stops itself when the page changes.
 */
export function renderChat(el, { api, orderId = null, title = 'تواصل مع الموظفين' } = {}) {
  let thread = null, lastKey = '', timer = null, alive = true, sending = false;
  mount(el, html`<div class="chat">
    <div class="chat-head" id="ch-head"></div>
    <div class="chat-list" id="ch-list" aria-live="polite"><div class="chat-loading">⏳ جاري فتح المحادثة…</div></div>
    <div class="chat-choices" id="ch-choices"></div>
    ${canListen() || canSpeak() ? html`<div class="chat-voicebar">${canListen() ? html`<button class="btn btn-sm btn-primary" type="button" data-voice>🎙️ محادثة صوتية</button>` : ''}${canSpeak() ? html`<button class="btn btn-sm btn-ghost" type="button" id="ch-read" aria-pressed="false">🔈 الردود بالصوت</button><button class="btn btn-sm btn-ghost" type="button" id="ch-vg">${genderLabel(voicePref.get())}</button>` : ''}</div>` : ''}
    <form class="chat-compose" id="ch-form" autocomplete="off">
      ${canListen() ? html`<button class="btn btn-ghost chat-mic" type="button" id="ch-mic" aria-label="تكلم بدل الكتابة" title="تكلم بدل الكتابة">🎤</button>` : ''}
      <textarea id="ch-text" rows="1" maxlength="1500" placeholder="اكتب رسالتك هنا…" aria-label="رسالتك"></textarea>
      <button class="btn btn-primary chat-send" type="submit" aria-label="إرسال">➤</button>
    </form>
  </div>`);
  const $ = (s) => el.querySelector(s);
  const list = $('#ch-list'), text = $('#ch-text'), box = el.querySelector('.chat');
  // Fit the chat exactly between its top and the bottom bar (or the keyboard), so the typing box is always visible.
  const fit = () => {
    if (!box.isConnected) return;
    const vv = window.visualViewport;
    const viewBottom = vv ? vv.height + vv.offsetTop : innerHeight;
    const nav = [...document.querySelectorAll('.c-nav, .bottom-nav')].find((n) => n.getClientRects().length && !n.classList.contains('hidden') && getComputedStyle(n).position === 'fixed');
    const bottom = Math.min(viewBottom, nav ? nav.getBoundingClientRect().top : viewBottom);
    const top = box.getBoundingClientRect().top;
    box.style.height = `${Math.max(300, Math.floor(bottom - top - 8))}px`;
  };
  scrollTo(0, 0);
  requestAnimationFrame(fit);
  window.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('resize', fit);
  text.addEventListener('focus', () => setTimeout(() => { fit(); list.scrollTop = list.scrollHeight; }, 300));

  const head = (t) => html`<div class="chat-who"><span class="chat-av">${t.with.avatar}</span><div class="grow"><b>${t.with.name}</b><div class="tiny muted">${t.with.title}${t.deptAr ? ` · ${t.deptAr}` : ''}</div></div>
    <span class="badge ${t.stage === 'manager' ? 'amber' : t.stage === 'closed' ? 'dark' : 'green'}">${t.stageAr}</span></div>
    <div class="row chat-tools">${t.order ? html`<span class="tiny muted">🧾 الطلب <b class="num">${t.order.code}</b></span>` : ''}${t.complaint ? html`<span class="tiny muted">📝 الشكوى <b class="num">${t.complaint.code}</b></span>` : ''}
      <span class="grow"></span>${(t.stage !== 'manager' || t.atDesk) && t.stage !== 'closed' ? html`<button class="btn btn-sm btn-ghost" type="button" data-choice="manager">🧑🏾‍💼 تحدث مع الإدارة</button>` : ''}
      ${(t.stage === 'dept' || t.stage === 'manager') && t.messages.some((m) => m.sender === 'user') ? html`<button class="btn btn-sm btn-ghost" type="button" data-choice="resolved">✅ تم الحل — إنهاء المحادثة</button>` : ''}</div>`;
  const bubble = (m) => {
    if (m.sender === 'system') return `<div class="chat-sys">${linkify(m.body)}</div>`;
    const mine = m.sender === 'user';
    return `<div class="chat-msg ${mine ? 'mine' : 'theirs'} ${m.sender === 'staff' ? 'staff' : ''}">${mine ? '' : `<div class="chat-from">${esc(m.avatar || '💬')} ${esc(m.name || '')}${m.title ? ` <span>${esc(m.title)}</span>` : ''}</div>`}<div class="chat-body" data-no-tr>${linkify(m.body)}</div><div class="chat-at">${!mine && canSpeak() ? `<button type="button" class="chat-say" data-say="${esc(m.id)}" aria-label="اسمع الرد" title="اسمع الرد">🔊</button>` : ''}${esc(timeAgo(m.at))}</div></div>`;
  };
  function draw(t) {
    const last = t.messages.at(-1);
    const key = `${t.id}:${t.messages.length}:${last?.id}:${t.pending}:${t.stage}`;
    if (key === lastKey) return;
    lastKey = key;
    $('#ch-head').innerHTML = String(head(t));
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    list.innerHTML = t.messages.map(bubble).join('') + (t.pending ? `<div class="chat-msg theirs typing"><div class="chat-from">${esc(t.with.avatar)} ${esc(t.with.name)}</div><div class="chat-body"><span class="dots"><i></i><i></i><i></i></span></div></div>` : '')
      ;
    fit();
    if (nearBottom || last?.sender === 'user') list.scrollTop = list.scrollHeight;
    readNew(t);
    // quick replies: those of the latest team message only
    const lastTeam = [...t.messages].reverse().find((m) => m.sender !== 'user');
    const choices = (lastTeam && lastTeam === t.messages.at(-1) && lastTeam.meta?.choices) || (t.stage === 'reception' && t.messages.length <= 1 ? t.depts : []);
    $('#ch-choices').innerHTML = choices.length ? choices.map((c) => `<button type="button" class="chip" data-choice="${esc(c.id)}">${esc(c.label)}</button>`).join('') : '';
  }
  // «🔈 الردود بالصوت»: new replies from the team are read aloud (remembered on this device).
  const RKEY = 'tw_chat_read';
  let readOn = (() => { try { return localStorage.getItem(RKEY) === '1'; } catch { return false; } })();
  let spokenId = null, inConversation = false;
  const paintRead = () => { const b = $('#ch-read'); if (b) { b.textContent = readOn ? '🔊 الردود بالصوت: شغّال' : '🔈 الردود بالصوت'; b.setAttribute('aria-pressed', String(readOn)); b.classList.toggle('btn-primary', readOn); b.classList.toggle('btn-ghost', !readOn); } };
  const setRead = (on, say = true) => { readOn = on; try { localStorage.setItem(RKEY, on ? '1' : '0'); } catch { /* ignore */ } paintRead(); if (say) toast(on ? '🔊 الردود حتتقرأ ليك بالصوت' : 'الردود بقت مكتوبة بس'); };
  const sayMsg = async (m) => {
    const { started } = await speak(m.body, m.key || 'sarah');
    if (!started) toast('ما طلع صوت — شيل الجهاز من الوضع الصامت وارفع الصوت، أو اضغط 🔊 جنب الرد', 'error');
  };
  function readNew(t) {
    const team = t.messages.filter((m) => m.sender !== 'user' && m.sender !== 'system');
    const top = team.at(-1)?.id ?? 0;
    if (spokenId === null) { spokenId = top; return; } // don't read old history on open
    if (!readOn || inConversation) { spokenId = top; return; }
    const fresh = team.filter((m) => m.id > spokenId);
    spokenId = top;
    if (fresh.length) sayMsg({ ...fresh.at(-1), body: fresh.map((m) => m.body).join('\n') });
  }
  async function load(force = false) {
    if (alive && !el.isConnected) stop();
    if (!alive) return;
    try {
      const d = await api.get('/api/chat');
      if (!alive) return;
      if (!d.thread) { // first visit: open a conversation (shows the greeting and the departments)
        if (force) return;
        const o = await api.post('/api/chat', { choice: 'open', ...(orderId ? { orderId: Number(orderId) } : {}) }).catch(() => null);
        if (o?.thread) { thread = o.thread; draw(thread); }
        return;
      }
      thread = d.thread; draw(thread);
    } catch (e) { if (!thread) list.innerHTML = `<div class="chat-sys">تعذر فتح المحادثة — تحقق من الاتصال وحاول مجدداً.</div>`; }
  }
  async function send(payload) {
    if (sending) return;
    sending = true;
    try {
      const d = await api.post('/api/chat', { ...payload, ...(orderId ? { orderId: Number(orderId) } : {}) });
      thread = d.thread; draw(thread);
    } catch (e) { errorToast(e); } finally { sending = false; }
  }
  $('#ch-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = text.value.trim();
    if (!v) return text.focus();
    if (v.length > 1500) return toast('الرسالة طويلة جداً', 'error');
    text.value = ''; text.style.height = '';
    primeSpeech(true); // the send tap unlocks sound on iPhone for the coming reply
    if (!readOn && canSpeak() && /(بالصوت|صوتي|بصوت|اسمع|كلمني|اتكلم معاي|voice|speak)/i.test(v)) setRead(true);
    send({ text: v });
  });
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); $('#ch-form').requestSubmit(); } });
  text.addEventListener('input', () => { text.style.height = ''; text.style.height = `${Math.min(text.scrollHeight, 120)}px`; });
  // Voice: 🎤 dictates one message; «محادثة صوتية» is a hands-free conversation with the employee.
  const lastMsg = async () => {
    const d = await api.get('/api/chat'); const t = d.thread; const m = t?.messages.at(-1);
    if (t) { thread = t; draw(t); }
    return m && { id: m.id, mine: m.sender === 'user' || m.sender === 'system', pending: !!t.pending, text: m.body, who: m.key || 'sarah', name: m.name || t.with?.name };
  };
  let micStop = null;
  $('#ch-mic')?.addEventListener('click', () => {
    primeSpeech();
    const mic = $('#ch-mic');
    if (micStop) { micStop(); return; }
    stopSpeaking();
    mic.classList.add('rec'); text.placeholder = 'بسمعك… اتكلم';
    micStop = listen({
      api,
      onInterim: (t) => { if (t) text.value = t; },
      onFinal: (t) => { text.value = t; $('#ch-form').requestSubmit(); },
      onError: (err) => toast(err === 'not-allowed' || err === 'service-not-allowed' ? 'اسمح للمتصفح باستخدام المايك من أيقونة القفل جنب العنوان' : err === 'unsupported' ? 'المتصفح دا ما بيدعم الصوت' : 'ما قدرت أسمع كويس — حاول تاني', 'error'),
      onEnd: () => { micStop = null; mic.classList.remove('rec'); text.placeholder = 'اكتب رسالتك هنا…'; },
    });
  });
  paintRead();
  $('#ch-vg')?.addEventListener('click', () => { const r = toggleVoiceGender(); $('#ch-vg').textContent = genderLabel(r.gender); if (r.note) toast(r.note, 'info'); });
  $('#ch-read')?.addEventListener('click', () => { primeSpeech(true); setRead(!readOn); if (!readOn) stopSpeaking(); });
  el.addEventListener('click', (e) => {
    const sb = e.target.closest('[data-say]');
    if (sb) {
      primeSpeech(true);
      const m = thread?.messages.find((x) => String(x.id) === sb.dataset.say);
      if (m) { stopSpeaking(); sayMsg(m); }
      return;
    }
    if (e.target.closest('[data-voice]')) {
      inConversation = true;
      const w = thread?.with || {};
      voiceConversation({
        api, title: `${w.name || 'خدمة العملاء'}${w.title ? ` — ${w.title}` : ''}`, avatar: w.avatar || '🎧',
        ask: async (said) => {
          const before = (await lastMsg())?.id;
          await api.post('/api/chat', { text: said, ...(orderId ? { orderId: Number(orderId) } : {}) });
          return waitForReply(lastMsg, before, 45_000);
        },
        onClose: () => { inConversation = false; spokenId = thread?.messages.filter((m) => m.sender !== 'user' && m.sender !== 'system').at(-1)?.id ?? spokenId; },
      });
      return;
    }
    const b = e.target.closest('[data-choice]');
    if (!b || !el.contains(b)) return;
    const c = b.dataset.choice;
    send({ choice: c });
  });
  const off = api.on((ev) => { if (ev === 'chat') load(true); });
  const tick = () => { timer = setTimeout(async () => { await load(true); if (alive) tick(); }, thread?.pending ? 2500 : 8000); };
  const stop = () => { alive = false; clearTimeout(timer); off?.(); window.removeEventListener('resize', fit); window.visualViewport?.removeEventListener('resize', fit); window.removeEventListener('hashchange', onLeave); };
  const onLeave = () => { if (!el.isConnected || !location.hash.match(/#\/(chat|support)/)) stop(); };
  window.addEventListener('hashchange', onLeave);
  load().then(tick);
  return stop;
}
