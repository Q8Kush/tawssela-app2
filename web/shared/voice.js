// Voice for everyone (zero cost): talk to an AI employee and hear the answer.
// • Listening: the browser's own speech recognition when it has one (Chrome, Edge, Samsung, Safari); otherwise the
//   microphone is recorded, stops by itself after a pause, and the server transcribes it (free AI tier).
// • Speaking: the device's speech voices, split by sentence so long answers are never cut off, with the most natural
//   Arabic (or English) voice the device has.
// • Conversation mode: one tap starts a hands-free loop — listen → send → speak the reply → listen again — until the
//   person ends it; tapping the orb while the employee speaks interrupts and listens.
import { html } from './ui.js';

const EN = document.documentElement.lang === 'en';
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
export const canListen = () => !!SR || canRecord();
export const canSpeak = () => 'speechSynthesis' in window;

const LANGS = EN ? ['en-US', 'en-GB'] : ['ar-SD', 'ar-EG', 'ar-SA'];
let langIdx = 0;

// ---------------- listening ----------------

/** Browser speech recognition: one utterance. */
function listenSR({ onStart, onInterim, onFinal, onError, onEnd }) {
  const rec = new SR();
  rec.lang = LANGS[langIdx];
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '', ended = false;
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    onInterim?.((finalText + interim).trim());
  };
  rec.onerror = (e) => {
    if (e.error === 'language-not-supported' && langIdx < LANGS.length - 1) { langIdx += 1; return; }
    if (e.error !== 'no-speech' && e.error !== 'aborted') onError?.(e.error);
  };
  rec.onaudiostart = () => onStart?.();
  rec.onend = () => { if (ended) return; ended = true; noteListenEnded(); const t = finalText.trim(); if (t) onFinal?.(t); onEnd?.(!!t); };
  try { rec.start(); } catch (e) { onError?.(e.message); onEnd?.(false); }
  return () => { try { rec.stop(); } catch { /* ignore */ } };
}

const blobToDataUrl = (b) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(b); });

/** Record the microphone until a pause (or 25 s), then transcribe on the server. */
function listenRecorder({ api, onStart, onInterim, onFinal, onError, onEnd }) {
  let stopped = false, rec = null, stream = null, ctx = null, timer = null;
  const finish = () => { if (!stopped) { stopped = true; try { rec?.state === 'recording' && rec.stop(); } catch { /* ignore */ } } };
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      onStart?.();
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); ctx?.close?.(); clearInterval(timer); noteListenEnded();
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        if (blob.size < 2500) { onEnd?.(false); return; } // nothing said
        onInterim?.(EN ? '…understanding' : '…بفهم كلامك');
        try {
          const r = await api.post('/api/voice/transcribe', { audio: await blobToDataUrl(blob), lang: EN ? 'en' : 'ar' });
          const t = String(r.text || '').trim();
          if (t) onFinal?.(t);
          onEnd?.(!!t);
        } catch (e) { onError?.(e.message || 'transcribe'); onEnd?.(false); }
      };
      rec.start(250);
      onInterim?.('');
      // Silence detection: stop ~1.4 s after the person stops talking.
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        ctx = new AC();
        const an = ctx.createAnalyser(); an.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.fftSize);
        let heard = false, quietSince = Date.now();
        const t0 = Date.now();
        timer = setInterval(() => {
          an.getByteTimeDomainData(buf);
          let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          if (peak > 14) { heard = true; quietSince = Date.now(); }
          if ((heard && Date.now() - quietSince > 1400) || Date.now() - t0 > 25_000 || (!heard && Date.now() - t0 > 7000)) finish();
        }, 120);
      } else setTimeout(finish, 8000);
    } catch (e) { onError?.(e.name === 'NotAllowedError' ? 'not-allowed' : e.message); onEnd?.(false); }
  })();
  return finish;
}

/** Listen once. onInterim(text) while talking, onFinal(text) at the end, onEnd(gotText). Returns stop(). */
export function listen(opts) {
  if (SR && !opts.forceRecorder) return listenSR(opts);
  if (canRecord() && opts.api) return listenRecorder(opts);
  opts.onError?.('unsupported'); opts.onEnd?.(false);
  return () => {};
}

// ---------------- speaking ----------------

// Each employee keeps a consistent voice identity (own pitch and rate on the same voice).
const IDENTITY = { ahmed: [0.9, 0.98], khalid: [0.82, 1.0], noura: [1.12, 1.0], omar: [0.86, 0.95], maryam: [1.08, 0.98], sarah: [1.2, 1.02], youssef: [0.78, 0.93], lian: [1.16, 1.04], hind: [1.05, 0.98], sami: [0.92, 1.0] };
let voices = [];
function loadVoices() { voices = canSpeak() ? speechSynthesis.getVoices() : []; }
if (canSpeak()) { loadVoices(); speechSynthesis.addEventListener?.('voiceschanged', loadVoices); }
export const arabicVoiceAvailable = () => voices.some((v) => /^ar/i.test(v.lang));

// Women on the team speak with a woman's voice, men with a man's.
const FEMALE_STAFF = new Set(['noura', 'maryam', 'sarah', 'lian', 'hind']);
const FEMALE_VOICE = /female|woman|hoda|zariyah|salma|amany|iman|aysha|yasmine|amina|laila|layla|mariam|maryam|fatima|sana|rana|mouna|muna|hala|reem|noura|yasmin|samantha|zira|aria|jenny|libby|sonia|karen|moira|tessa|victoria|google (العربية|arabic)|google us english|google uk english female/i;
const MALE_VOICE = /\bmale\b|naayf|hamed|shakir|rami|jamal|\bali\b|hedi|kareem|laith|saleh|taim|ismael|majed|maged|tarik|tariq|omar|moaz|bassel|hamdan|fahed|david|mark|guy|ryan|daniel|alex|fred|google uk english male/i;
export const voiceGender = (v) => (!v ? '' : MALE_VOICE.test(v.name) ? 'm' : FEMALE_VOICE.test(v.name) ? 'f' : '');

/** The best voice for this speaker: right language, right gender, and the most natural (cloud/neural) quality. */
function pickVoice(who = '') {
  const pref = EN ? ['en-us', 'en-gb', 'en'] : ['ar-sd', 'ar-sa', 'ar-eg', 'ar-ae', 'ar'];
  const want = FEMALE_STAFF.has(who) ? 'f' : who ? 'm' : '';
  let best = null, bestScore = -1e9;
  for (const v of voices) {
    const lang = (v.lang || '').toLowerCase().replace('_', '-');
    const li = pref.findIndex((l) => lang.startsWith(l));
    if (li < 0) continue;
    const g = voiceGender(v);
    const score = (/natural|neural|online/i.test(v.name) ? 30 : /google|premium|enhanced|siri/i.test(v.name) ? 20 : 0)
      + (want && g ? (g === want ? 25 : -25) : 0) - li;
    if (score > bestScore) { bestScore = score; best = v; }
  }
  return best;
}

/** Text as it should be heard: no emojis, markdown, codes or bracketed notes; numbers read cleanly. */
export function speakable(t) {
  return String(t)
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\(?(تنفيذ آلي بقواعد[^)]*)\)?/g, '')
    .replace(/[*#_>`|•▸◂·]/g, ' ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/ج\.س/g, EN ? 'pounds' : 'جنيه')
    .replace(/\s+/g, ' ').trim();
}

let speaking = 0;
export const isSpeaking = () => speaking > 0 || (canSpeak() && speechSynthesis.speaking);
const keep = []; // Safari/Chrome drop utterances that get garbage-collected mid-speech: hold references until done
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let lastListenEnd = 0;
export const noteListenEnded = () => { lastListenEnd = Date.now(); };

/**
 * Speak text; resolves { started } when finished (or stopped). Long answers are split by sentence (Chrome stops after
 * ~15 s). started=false means the device stayed silent (no voice, blocked audio) so the caller can offer a tap-to-hear.
 */
export async function speak(text, who = 'ahmed') {
  if (!canSpeak()) return { started: false };
  const clean = speakable(text).slice(0, 2500);
  if (!clean) return { started: true };
  loadVoices();
  // Safari drops an utterance spoken in the same moment as cancel(); and right after the microphone closes the
  // phone is still switching its audio from recording to playback.
  if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); await wait(150); }
  const sinceMic = Date.now() - lastListenEnd;
  if (sinceMic < 450) await wait(450 - sinceMic);
  const parts = clean.match(/[^.!?؟\n،]{1,220}[.!?؟\n،]?/g) || [clean];
  const v = pickVoice(who);
  let [pitch, rate] = IDENTITY[who] || [1, 1];
  // A voice of the other gender sounds odd when pushed up or down: keep it natural.
  const g = voiceGender(v), want = FEMALE_STAFF.has(who) ? 'f' : 'm';
  if (g && g !== want) pitch = 1;
  speaking += 1;
  return new Promise((done) => {
    let i = 0, finished = false, started = false;
    const end = () => { if (!finished) { finished = true; speaking = Math.max(0, speaking - 1); keep.length = 0; done({ started }); } };
    const next = () => {
      if (finished) return;
      if (i >= parts.length) return end();
      const u = new SpeechSynthesisUtterance(parts[i++].trim());
      keep.push(u);
      if (v) u.voice = v;
      u.lang = v?.lang || (EN ? 'en-US' : 'ar-SA'); // ar-SA is the Arabic every phone knows
      u.pitch = pitch; u.rate = rate; u.volume = 1;
      u.onstart = () => { started = true; };
      u.onend = next;
      u.onerror = (e) => (e.error === 'interrupted' || e.error === 'canceled' ? end() : next());
      speechSynthesis.speak(u);
      speechSynthesis.resume?.();
    };
    next();
    // Silent device (no voice / audio blocked): give up after 2.5 s without a start, so the caller can react.
    setTimeout(() => { if (!started && !finished) { speechSynthesis.cancel(); end(); } }, 2500);
    // Safety net: never wait forever on a device that does not fire end events.
    setTimeout(end, Math.min(120_000, 6000 + clean.length * 110));
  });
}

// iOS/Safari only allow speech that starts from a tap: speak a silent utterance inside the tap to unlock audio.
let primed = false;
export function primeSpeech(force = false) {
  if (!canSpeak() || (primed && !force)) return;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); speechSynthesis.resume?.(); primed = true; } catch { /* ignore */ }
}
export const stopSpeaking = () => { if (canSpeak()) speechSynthesis.cancel(); };

const KEY = 'tw_ai_voice_replies';
export const autoSpeak = { get: () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }, set: (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ } } };

// ---------------- conversation mode ----------------

const T = EN
  ? { listen: 'Listening… speak now', think: 'Thinking…', speak: 'Speaking — tap to interrupt', idle: 'Tap to talk', end: 'End', noMic: 'Microphone access is blocked. Allow it from the address bar.', unsupported: 'Voice is not supported on this browser.', you: 'You', hear: 'Hear the reply', tapHear: 'Tap 🔊 to hear the reply', tip: 'If you hear nothing, check the silent switch and volume.', noSound: 'No sound — check the silent switch and the volume', waitMic: 'Opening the microphone…', allowMic: 'Allow the microphone in the browser prompt above ↑' }
  : { listen: 'بسمعك… اتكلم هسي', think: 'بيفكّر…', speak: 'بيتكلم — اضغط عشان تقاطعه', idle: 'اضغط واتكلم', end: 'إنهاء', noMic: 'المايك مقفول — اسمح بيه من شريط العنوان.', unsupported: 'المتصفح دا ما بيدعم الصوت.', you: 'إنت', hear: 'اسمع الرد', tapHear: 'اضغط 🔊 عشان تسمع الرد', tip: 'لو ما سمعت حاجة، شيل الجهاز من الوضع الصامت وارفع الصوت.', noSound: 'ما في صوت — شيل الوضع الصامت وارفع الصوت', waitMic: 'بيفتح المايك…', allowMic: 'اسمح بالمايك من الطلب اللي ظاهر فوق في المتصفح ↑' };

/**
 * Hands-free voice conversation in a bottom sheet.
 * ask(text) → Promise<{ text, who, name }|null>  (sends the words, resolves with the employee's reply)
 */
export function voiceConversation({ api, title, avatar = '🎧', ask, onClose }) {
  primeSpeech();
  const sheet = document.createElement('div');
  sheet.className = 'vc-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.innerHTML = String(html`<div class="vc-card">
    <div class="vc-head"><span class="vc-av">${avatar}</span><b class="grow">${title}</b><button type="button" class="btn btn-sm btn-ghost" data-vc-end>${T.end} ✕</button></div>
    <button type="button" class="vc-orb" data-vc-orb aria-label="${T.idle}"><span class="vc-ring"></span><span class="vc-mic">🎙️</span></button>
    <div class="vc-state" aria-live="polite">${T.idle}</div>
    <div class="vc-you" dir="auto" data-no-tr></div>
    <div class="vc-reply" dir="auto" data-no-tr></div>
    <button type="button" class="btn btn-outline btn-sm vc-hear" data-vc-hear hidden>🔊 ${T.hear}</button>
    <div class="vc-tip tiny muted" hidden>${T.tip}</div></div>`);
  document.body.appendChild(sheet);
  const $ = (s) => sheet.querySelector(s);
  let alive = true, state = 'idle', stopListen = null, lastReply = null;
  const set = (s, msg) => { state = s; sheet.dataset.state = s; $('.vc-state').textContent = msg || T[s] || ''; };
  const close = () => { if (!alive) return; alive = false; stopListen?.(); stopSpeaking(); sheet.remove(); onClose?.(); };

  const turn = () => {
    if (!alive) return;
    // Until the microphone really opens, say so: the browser may be waiting for the user to allow it.
    set('listen', T.waitMic);
    $('.vc-you').textContent = '';
    navigator.permissions?.query({ name: 'microphone' }).then((p) => { if (alive && state === 'listen' && p.state === 'prompt') $('.vc-state').textContent = T.allowMic; }).catch(() => {});
    stopListen = listen({
      api,
      onStart: () => { if (alive && state === 'listen') set('listen'); },
      onInterim: (t) => { if (t) $('.vc-you').textContent = t; },
      onError: (e) => { if (e === 'not-allowed' || e === 'service-not-allowed') { set('idle', T.noMic); } else if (e === 'unsupported') set('idle', T.unsupported); },
      onFinal: async (text) => {
        stopListen = null;
        $('.vc-you').textContent = `${T.you}: ${text}`;
        set('think');
        let r = null;
        try { r = await ask(text); } catch { r = null; }
        if (!alive) return;
        if (!r?.text) { set('idle'); return; }
        $('.vc-reply').textContent = `${r.name ? `${r.name}: ` : ''}${r.text}`;
        lastReply = r;
        set('speak');
        const { started } = await speak(r.text, r.who);
        if (!alive) return;
        if (!started) { // the phone blocked automatic sound: a tap always plays it
          $('[data-vc-hear]').hidden = false; $('.vc-tip').hidden = false;
          set('idle', T.tapHear);
          return;
        }
        if (state === 'speak') turn(); // keep the conversation going
      },
      onEnd: (got) => { if (!got && alive && state === 'listen') set('idle'); },
    });
  };
  $('[data-vc-orb]').addEventListener('click', () => {
    primeSpeech(true);
    if (state === 'speak') { stopSpeaking(); turn(); return; }
    if (state === 'listen') { stopListen?.(); return; }
    if (state === 'idle') turn();
  });
  $('[data-vc-end]').addEventListener('click', close);
  $('[data-vc-hear]').addEventListener('click', async () => {
    if (!lastReply) return;
    primeSpeech(true);
    $('[data-vc-hear]').hidden = true;
    set('speak');
    const { started } = await speak(lastReply.text, lastReply.who);
    if (!started) { $('[data-vc-hear]').hidden = false; set('idle', T.noSound); return; }
    $('.vc-tip').hidden = true;
    if (alive && state === 'speak') turn();
  });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });
  window.addEventListener('hashchange', close, { once: true });
  turn();
  return close;
}

/** Wait for a new reply in a chat that is answered asynchronously. getLast() → { id, mine, text, who, name, pending } */
export async function waitForReply(getLast, sinceId, timeoutMs = 45_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1500));
    const m = await getLast().catch(() => null);
    if (m && !m.mine && !m.pending && m.id !== sinceId && m.text) return m;
  }
  return null;
}

export const voiceLabel = EN ? 'Voice conversation' : 'محادثة صوتية';
