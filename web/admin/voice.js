// Browser voice for the AI Office (zero cost): speech recognition and speech synthesis built into the browser.
// Chrome/Edge send the audio to their own speech service; Arabic is supported, a true Sudanese voice is not guaranteed.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canListen = () => !!SR;
export const canSpeak = () => 'speechSynthesis' in window;

const LANGS = ['ar-SD', 'ar-EG', 'ar-SA'];
let langIdx = 0;

/** Listen once. Calls onInterim(text) while speaking and onFinal(text, confidence) at the end. Returns stop(). */
export function listen({ onInterim, onFinal, onError, onEnd }) {
  if (!SR) { onError?.('unsupported'); return () => {}; }
  const rec = new SR();
  rec.lang = LANGS[langIdx];
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '', conf = null;
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) { finalText += r[0].transcript; conf = r[0].confidence; } else interim += r[0].transcript;
    }
    onInterim?.((finalText + interim).trim());
  };
  rec.onerror = (e) => {
    if (e.error === 'language-not-supported' && langIdx < LANGS.length - 1) { langIdx += 1; onError?.('retry-lang'); return; }
    onError?.(e.error);
  };
  rec.onend = () => { if (finalText.trim()) onFinal?.(finalText.trim(), conf); onEnd?.(); };
  try { rec.start(); } catch (e) { onError?.(e.message); }
  return () => { try { rec.stop(); } catch { /* ignore */ } };
}

// Each employee keeps a consistent voice identity (same voice, own pitch and rate).
const IDENTITY = { ahmed: [0.9, 0.95], khalid: [0.8, 1.0], noura: [1.15, 1.0], omar: [0.85, 0.92], maryam: [1.1, 0.97], sarah: [1.25, 1.03], youssef: [0.75, 0.9], lian: [1.2, 1.05] };
let voices = [];
const loadVoices = () => { voices = canSpeak() ? speechSynthesis.getVoices() : []; };
if (canSpeak()) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
export const arabicVoiceAvailable = () => voices.some((v) => /^ar/i.test(v.lang));
function pickVoice() {
  for (const l of ['ar-SD', 'ar-EG', 'ar-SA', 'ar']) { const v = voices.find((x) => x.lang?.toLowerCase().startsWith(l.toLowerCase())); if (v) return v; }
  return null;
}
const clean = (t) => String(t).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/[•*#_>`|]/g, ' ').replace(/\(?(تنفيذ آلي بقواعد[^)]*)\)?/g, '').replace(/\s+/g, ' ').trim();

export function speak(text, who = 'ahmed') {
  if (!canSpeak()) return;
  const u = new SpeechSynthesisUtterance(clean(text).slice(0, 1500));
  const v = pickVoice();
  if (v) u.voice = v;
  u.lang = v?.lang || 'ar-SA';
  const [pitch, rate] = IDENTITY[who] || [1, 1];
  u.pitch = pitch; u.rate = rate;
  speechSynthesis.cancel(); // drop anything stuck in the queue (Safari)
  speechSynthesis.speak(u);
  speechSynthesis.resume?.();
}
// iOS/Safari only allow speech that starts from a user tap: speak a silent utterance inside the tap to unlock audio.
let primed = false;
export function primeSpeech() {
  if (!canSpeak() || primed) return;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); speechSynthesis.resume?.(); primed = true; } catch { /* ignore */ }
}
export const stopSpeaking = () => { if (canSpeak()) speechSynthesis.cancel(); };

const KEY = 'tw_ai_voice_replies';
export const autoSpeak = { get: () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }, set: (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ } } };
