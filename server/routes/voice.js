// Voice for everyone: turns a short recording into text when the person's browser cannot do it itself.
import { v, parse } from '../lib/validate.js';
import { requireAuth } from '../lib/auth.js';
import { err, limit } from '../lib/security.js';
import { transcribe } from '../ai/llm.js';

const MIME = /^data:(audio\/(?:webm|ogg|mp4|mpeg|aac|wav|x-m4a|mp3))(?:;codecs=[\w.]+)?;base64,([A-Za-z0-9+/=]+)$/;

export function registerVoice(r) {
  r.post('/api/voice/transcribe', async (ctx) => {
    requireAuth(ctx);
    const b = parse({ audio: v.str({ min: 100, max: 1_900_000 }), lang: v.oneOf(['ar', 'en'], { optional: true }) }, ctx.body);
    const m = MIME.exec(b.audio);
    if (!m) throw err(400, 'صيغة الصوت غير مدعومة', 'Unsupported audio format');
    limit(`stt:${ctx.user.id}`, 40, 60 * 60e3, 'استخدمت الصوت كتير خلال ساعة — اكتب رسالتك أو حاول بعد شوية', 'Too many voice messages this hour.');
    try {
      return { text: await transcribe(m[2], m[1] === 'audio/x-m4a' ? 'audio/mp4' : m[1], b.lang || 'ar') };
    } catch (e) { throw err(e.message === 'stt_unavailable' ? 503 : 502, e.ar || 'تعذر تحويل الصوت', 'Could not transcribe'); }
  });
}
