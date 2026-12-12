// Generative-AI provider chain for the AI Office: Gemini → Groq → (optional custom/Ollama) → rules fallback.
// All are OpenAI-compatible chat endpoints. Keys live only in server environment variables. Every call is metered,
// capped (daily/monthly tokens), and a failing or rate-limited provider is cooled down so the next one takes over.
// If every provider fails, callers fall back to the deterministic rules engine — the office never stops.
import { q, getSetting, setSetting } from '../db.js';

const PREFS = {
  gemini: [/^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash-latest$/, /^gemini-flash-latest$/, /^gemini-[\d.]+-flash-lite$/, /^gemini-[\d.]+-pro$/],
  groq: [/^llama-3\.3-70b-versatile$/, /^openai\/gpt-oss-120b$/, /^meta-llama\/llama-4-maverick/, /^meta-llama\/llama-4-scout/, /^qwen\/qwen3-32b$/, /llama/],
};
const BAD = /(image|tts|audio|live|embed|vision|guard|whisper|preview-\d|exp|aqa|imagen|veo|robotics|computer|native)/i;

export function providers() {
  const list = [];
  if (process.env.GEMINI_API_KEY) list.push({ id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || null });
  if (process.env.GROQ_API_KEY) list.push({ id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL || null });
  // OpenRouter's free models (no card): a third free provider. Only «:free» models or the free router are allowed,
  // so a mistyped model can never be billed.
  if (process.env.OPENROUTER_API_KEY) {
    const m = process.env.OPENROUTER_MODEL || 'openrouter/free';
    if (m === 'openrouter/free' || m.endsWith(':free')) list.push({ id: 'openrouter', name: 'OpenRouter (نماذج مجانية)', baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY, model: m });
  }
  // Paid back-ups (only when the owner adds a key in Railway): used only after the free providers fail, under a cap.
  if (process.env.ANTHROPIC_API_KEY) list.push({ id: 'anthropic', name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5', paid: true });
  if (process.env.OPENAI_API_KEY) list.push({ id: 'openai', name: 'ChatGPT (OpenAI)', baseUrl: 'https://api.openai.com/v1', apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || 'gpt-5-mini', paid: true });
  if (process.env.AI_BASE_URL && process.env.AI_MODEL) list.push({ id: 'custom', name: 'Custom', baseUrl: process.env.AI_BASE_URL.replace(/\/$/, ''), apiKey: process.env.AI_API_KEY || '', model: process.env.AI_MODEL });
  return list;
}
const paidCaps = () => ({ daily: Number(process.env.PAID_DAILY_TOKEN_CAP || 200_000), monthly: Number(process.env.PAID_MONTHLY_TOKEN_CAP || 3_000_000) });
/** Tokens spent today / this month on the paid back-ups. */
export function paidUsage() {
  const like = "(model LIKE 'anthropic:%' OR model LIKE 'openai:%')";
  const d = q.get(`SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t FROM ai_usage WHERE ${like} AND date(created_at) = date('now')`).t;
  const m = q.get(`SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t FROM ai_usage WHERE ${like} AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')`).t;
  const c = paidCaps();
  return { today: d, month: m, dailyCap: c.daily, monthlyCap: c.monthly, ok: d < c.daily && m < c.monthly };
}
const caps = () => ({ daily: Number(process.env.AI_DAILY_TOKEN_CAP || 3_000_000), monthly: Number(process.env.AI_MONTHLY_TOKEN_CAP || 60_000_000) });
export const llmConfigured = () => providers().length > 0;
/** On by default once a provider key exists (owner chose the free providers); the owner can switch it off any time. */
export const llmEnabled = () => llmConfigured() && getSetting('ai_llm_enabled', true) !== false;
export function setLlmEnabled(on) {
  if (on && !llmConfigured()) throw Object.assign(new Error('not configured'), { status: 400, ar: 'لم يتم إعداد أي مزوّد ذكاء اصطناعي بعد — أضف مفتاح Gemini أو Groq على السيرفر' });
  setSetting('ai_llm_enabled', !!on);
}

// ---------- health state per provider (in memory) ----------
const state = new Map(); // id -> { models, coolUntil, fails, lastError, lastOkAt }
const modelCool = new Map(); // `${provider}:${model}` -> until (a rate-limited model is skipped instantly, not retried)
const cooling = (p, m) => (modelCool.get(`${p.id}:${m}`) || 0) > Date.now();
const st = (id) => { if (!state.has(id)) state.set(id, { models: null, coolUntil: 0, fails: 0, lastError: null, lastOkAt: null }); return state.get(id); };

export function usage() {
  const day = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls, SUM(ok = 0) AS failed FROM ai_usage WHERE date(created_at) = date('now')");
  const month = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls FROM ai_usage WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')");
  const byProvider = q.all("SELECT model, COUNT(*) AS calls, SUM(ok) AS ok, COALESCE(SUM(prompt_tokens + completion_tokens),0) AS tokens FROM ai_usage WHERE date(created_at) = date('now') GROUP BY model");
  const c = caps();
  return {
    configured: llmConfigured(), enabled: llmEnabled(), cost: providers().some((p) => p.paid) ? 'free first; paid back-up only when they fail, capped' : 'free tiers only — no paid service is enabled', paid: providers().some((p) => p.paid) ? paidUsage() : null,
    providers: providers().map((p) => { const s = st(p.id); const known = [...new Set([...(s.fast || []), ...(s.models || [])])]; return { id: p.id, name: p.name, paid: !!p.paid, model: p.model || s.fast?.[0] || s.models?.[0] || null, cooling: s.coolUntil > Date.now() || (known.length > 0 && known.every((m) => cooling(p, m))), coolUntil: s.coolUntil ? new Date(s.coolUntil).toISOString() : null, lastError: s.lastError, lastOkAt: s.lastOkAt }; }),
    provider: providers()[0]?.name || null, model: providers()[0] ? (providers()[0].model || st(providers()[0].id).models?.[0] || null) : null,
    today: { tokens: day.t, calls: day.calls, failed: day.failed || 0, cap: c.daily }, month: { tokens: month.t, calls: month.calls, cap: c.monthly }, byModel: byProvider,
  };
}

let transport = null; // tests only: (provider, body, path) => response JSON
export function setLlmTransport(fn) { if (process.env.NODE_ENV === 'test' || process.env.AI_TEST_TRANSPORT === '1') transport = fn; }
export function resetLlmState() { state.clear(); modelCool.clear(); }

/**
 * Speech to text with Gemini (free tier): used when a browser has no speech recognition of its own.
 * Audio is sent once to Google, never stored. Returns the words only.
 */
export async function transcribe(base64, mime, lang = 'ar') {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw Object.assign(new Error('stt_unavailable'), { ar: 'تحويل الصوت لنص غير متاح حالياً' });
  const u = usage();
  if (u.today.tokens >= u.today.cap || u.month.tokens >= u.month.cap) throw Object.assign(new Error('llm_budget'), { ar: 'تم بلوغ حد الاستخدام المسموح' });
  const known = st('gemini').models || [];
  const models = [...new Set([process.env.GEMINI_STT_MODEL, ...known.filter((m) => /flash/.test(m)), 'gemini-flash-latest'].filter(Boolean))].slice(0, 3);
  const prompt = lang === 'en'
    ? 'Transcribe this voice message exactly, in English. Output only the words spoken, nothing else. If nothing is said, output nothing.'
    : 'اكتب الكلام الموجود في الرسالة الصوتية دي حرفياً بالعربي، بنفس اللهجة (غالباً سودانية) وبدون تصحيح أو إضافة أو شرح. اكتب الكلام بس. لو ما في كلام ما تكتب أي حاجة.';
  let last;
  for (const model of models) {
    const t0 = Date.now();
    try {
      const body = { contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }], generationConfig: { temperature: 0, maxOutputTokens: 600 } };
      const res = transport
        ? await transport({ id: 'gemini' }, body, `/models/${model}:generateContent`)
        : await (async () => {
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw Object.assign(new Error(`gemini ${r.status}: ${j.error?.message || ''}`.slice(0, 200)), { httpStatus: r.status });
          return j;
        })();
      const text = (res.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
      const um = res.usageMetadata || {};
      q.run('INSERT INTO ai_usage(employee, task_id, model, prompt_tokens, completion_tokens, ok, ms) VALUES (?,?,?,?,?,1,?)', 'voice', null, `gemini:${model}:stt`, um.promptTokenCount || 0, um.candidatesTokenCount || 0, Date.now() - t0);
      return text.replace(/^["«]|["»]$/g, '').slice(0, 1500);
    } catch (e) { last = e; if (e.httpStatus && ![404, 429, 500, 502, 503].includes(e.httpStatus)) break; }
  }
  q.run('INSERT INTO ai_usage(employee, task_id, model, ok, error, ms) VALUES (?,?,?,0,?,0)', 'voice', null, 'gemini:stt', String(last?.message || 'failed').slice(0, 200));
  throw Object.assign(new Error('stt_failed'), { ar: 'ما قدرت أفهم التسجيل — حاول تاني أو اكتب رسالتك' });
}

async function http(p, path, body, timeoutMs = null) {
  if (transport) return transport(p, body, path);
  const r = await fetch(`${p.baseUrl}${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs || (body ? 20_000 : 10_000)),
  });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${p.id} ${r.status}: ${text.slice(0, 200)}`), { httpStatus: r.status });
  return JSON.parse(text);
}

/** Candidate chat models of a provider, best first, from its live model list (models change over time). */
async function modelsFor(p) {
  if (p.model) return [p.model];
  const s = st(p.id);
  if (s.models?.length) return s.models;
  const res = await http(p, '/models');
  const ids = (res.data || []).map((m) => String(m.id).replace(/^models\//, '')).filter((id) => !BAD.test(id));
  // Up to two models from each preference group (e.g. newest Flash, newest Flash-Lite, …), interleaved by group order.
  const out = [];
  for (const re of PREFS[p.id] || []) for (const id of ids.filter((x) => re.test(x)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 2)) if (!out.includes(id)) out.push(id);
  if (!out.length && ids.length) out.push(ids[0]);
  if (!out.length) throw new Error(`${p.id}: no models available`);
  s.models = out.slice(0, 6);
  return s.models;
}
async function modelFor(p) { return (await modelsFor(p))[0]; }

// Fast, non-reasoning models for live conversations (WhatsApp, office chat): ~1–2 s on the free tiers.
const FAST = {
  groq: [/^llama-3\.3-70b-versatile$/, /^llama-3\.1-8b-instant$/, /^meta-llama\/llama-4-scout/],
  gemini: [/^gemini-[\d.]+-flash-lite$/, /^gemini-flash-lite-latest$/, /^gemini-[\d.]+-flash$/],
};
async function fastModelsFor(p) {
  if (p.model) return [p.model];
  const s = st(p.id);
  if (!s.fast) {
    let ids = [];
    try { const res = await http(p, '/models', null, 6000); ids = (res.data || []).map((m) => String(m.id).replace(/^models\//, '')).filter((id) => !BAD.test(id)); } catch { /* fall back to the normal list */ }
    const out = [];
    for (const re of FAST[p.id] || []) for (const id of ids.filter((x) => re.test(x)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 1)) if (!out.includes(id)) out.push(id);
    s.fast = out.length ? out : (await modelsFor(p)).slice(0, 2);
  }
  return s.fast;
}

/** Merge system messages into the first one (Gemini accepts a single leading system message). */
function cleanMessages(msgs) {
  const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = msgs.filter((m) => m.role !== 'system');
  return sys ? [{ role: 'system', content: sys }, ...rest] : rest;
}
/** Turn tool calls/results into plain text turns (for a request sent without tool declarations). */
function flattenTools(msgs) {
  return msgs.map((m) => {
    if (m.role === 'tool') return { role: 'user', content: `(نتيجة أداة) ${String(m.content).slice(0, 3000)}` };
    if (m.role === 'assistant' && m.tool_calls?.length) return { role: 'assistant', content: `${m.content || ''}\n(استدعيت: ${m.tool_calls.map((c) => c.function?.name).join('، ')})`.trim() };
    return m;
  });
}

/** One provider, its first available model(s), with a short timeout. Throws on failure (and cools the model). */
async function tryProvider(p, { messages, tools, toolChoice = 'auto', maxTokens, fast, timeoutMs, employee, taskId, json = false }) {
  const s = st(p.id);
  const t0 = Date.now();
  const list = (fast ? await fastModelsFor(p) : await modelsFor(p)).filter((m) => !cooling(p, m));
  if (!list.length) throw new Error(`${p.id}: all models cooling`);
  let lastErr;
  for (const model of list.slice(0, fast ? 2 : 4)) {
    const body = { model, messages: cleanMessages(messages), max_tokens: maxTokens, temperature: 0.3, ...(tools?.length ? { tools, tool_choice: toolChoice } : {}), ...(json && !tools?.length ? { response_format: { type: 'json_object' } } : {}) };
    try {
      const reasoning = p.id === 'gemini' || /gpt-oss/.test(model);
      let res;
      try { res = await http(p, '/chat/completions', reasoning ? { ...body, reasoning_effort: 'low' } : body, timeoutMs); } catch (e) {
        if (e.httpStatus !== 400) throw e;
        // A provider rejected an option it does not support: retry once with the plainest valid request.
        const plain = { ...body };
        delete plain.response_format;
        if (plain.tool_choice === 'none') { delete plain.tools; delete plain.tool_choice; plain.messages = flattenTools(plain.messages); }
        res = await http(p, '/chat/completions', plain, timeoutMs);
      }
      const message = res.choices?.[0]?.message;
      if (!message) throw new Error(`${p.id}: empty response`);
      // a reply cut before any text (the model spent its tokens thinking) is a failure: the next model answers
      if (!String(message.content || '').trim() && !message.tool_calls?.length) throw new Error(`${p.id}: empty reply (${res.choices?.[0]?.finish_reason || '?'})`);
      q.run('INSERT INTO ai_usage(employee, task_id, model, prompt_tokens, completion_tokens, ok, ms) VALUES (?,?,?,?,?,1,?)', employee, taskId, `${p.id}:${model}`, res.usage?.prompt_tokens || 0, res.usage?.completion_tokens || 0, Date.now() - t0);
      s.fails = 0; s.lastError = null; s.lastOkAt = new Date().toISOString();
      return { message, provider: p.id, providerName: p.name, model, ms: Date.now() - t0 };
    } catch (e) {
      lastErr = e;
      // rate-limited / overloaded / timed out: skip this model for a while instead of waiting on it again
      const rate = e.httpStatus === 429;
      // the free daily quota is used up (not a per-minute burst): stop knocking for an hour
      const quota = rate && /quota|per day|daily|RPD|TPD/i.test(String(e.message));
      if (quota) s.coolUntil = Math.max(s.coolUntil || 0, Date.now() + 60 * 60_000);
      modelCool.set(`${p.id}:${model}`, Date.now() + (quota ? 60 * 60_000 : rate ? 90_000 : e.name === 'TimeoutError' || e.httpStatus >= 500 ? 30_000 : 10_000));
      if (e.httpStatus === 404) { s.models = null; s.fast = null; }
      if (e.httpStatus && ![429, 500, 502, 503, 404].includes(e.httpStatus)) break;
    }
  }
  s.fails += 1; s.lastError = String(lastErr?.message || 'failed').slice(0, 200);
  q.run('INSERT INTO ai_usage(employee, task_id, model, ok, error, ms) VALUES (?,?,?,0,?,?)', employee, taskId, `${p.id}:?`, s.lastError, Date.now() - t0);
  throw lastErr || new Error(`${p.id}: failed`);
}

/**
 * One chat completion with tool support. Tries providers in order; a provider that errors or rate-limits is cooled
 * down (exponential, max 15 min) and the next is used. Returns { message, provider, model }.
 */
export async function chat({ employee, taskId = null, messages, tools = null, maxTokens = 1200, fast = false, timeoutMs = null, toolChoice = 'auto', json = false }) {
  if (!llmEnabled()) throw Object.assign(new Error('llm_disabled'), { ar: 'الذكاء الاصطناعي غير مفعّل' });
  const u = usage();
  if (u.today.tokens >= u.today.cap || u.month.tokens >= u.month.cap) throw Object.assign(new Error('llm_budget'), { ar: 'تم بلوغ حد الاستخدام المسموح' });
  const opts = { messages, tools, toolChoice, maxTokens, fast, timeoutMs: timeoutMs || (fast ? 8_000 : 15_000), employee, taskId, json };
  const all = providers().filter((p) => !p.paid);
  const live = all.filter((p) => st(p.id).coolUntil <= Date.now());
  const pool = live.length ? live : all; // never give up without trying at least once
  const paid = providers().filter((p) => p.paid && st(p.id).coolUntil <= Date.now());
  const errors = [];
  if (fast && pool.length) {
    // Live conversation: ask every free provider at once and take the first good answer.
    try { return await Promise.any(pool.map((p) => tryProvider(p, opts).catch((e) => { errors.push(`${p.id}: ${String(e.message).slice(0, 120)}`); throw e; }))); } catch { /* all failed */ }
  } else if (!fast) {
    for (const p of pool) {
      try { return await tryProvider(p, opts); } catch (e) {
        const s = st(p.id);
        if (s.fails >= 3) s.coolUntil = Date.now() + Math.min(5 * 60_000, 20_000 * 2 ** Math.min(4, s.fails - 3));
        errors.push(`${p.id}: ${String(e.message).slice(0, 120)}`);
      }
    }
  }
  // the free providers failed: the paid back-ups answer, one at a time, within their cap
  if (paid.length && paidUsage().ok) {
    for (const p of paid) {
      try { return await tryProvider(p, opts); } catch (e) { errors.push(`${p.id}: ${String(e.message).slice(0, 120)}`); }
    }
  }
  throw Object.assign(new Error(`all_providers_failed: ${errors.join(' | ')}`), { ar: 'كل مزوّدي الذكاء الاصطناعي غير متاحين الآن' });
}

/** Startup check (logs only): one tiny request per configured provider so the owner can confirm keys work. */
export async function selfTest() {
  for (const p of providers()) {
    let lastErr = null, ok = false;
    try {
      const list = await modelsFor(p);
      console.log(`[ai] provider ${p.id}: candidate models ${list.join(', ')}`);
      for (const model of list) {
        try {
          const r = await http(p, '/chat/completions', { model, messages: [{ role: 'user', content: 'رد بكلمة واحدة: تمام' }], max_tokens: 200 });
          st(p.id).lastOkAt = new Date().toISOString();
          st(p.id).models = [model, ...list.filter((m) => m !== model)];
          console.log(`[ai] provider ${p.id} OK — model ${model} — reply: ${String(r.choices?.[0]?.message?.content || '').slice(0, 30)}`);
          ok = true; break;
        } catch (e) { lastErr = e; console.log(`[ai] provider ${p.id} model ${model} unavailable (${e.httpStatus || ''})`); }
      }
    } catch (e) { lastErr = e; }
    if (!ok) console.log(`[ai] provider ${p.id} FAILED — ${String(lastErr?.message || '').slice(0, 160)}`);
  }
}

/** The JSON an employee was asked for — tolerant of code fences, extra words, or a plain-text answer. */
export function parseJsonReply(raw) {
  const t = String(raw || '').replace(/^```(json)?|```$/gm, '').trim();
  if (!t) return null;
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ } }
  const m = /"reply"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(t); // cut JSON: keep the reply that did arrive
  if (m) { try { return { reply: JSON.parse(`"${m[1]}"`) }; } catch { return { reply: m[1] }; } }
  if (a < 0 && /[\u0600-\u06FF]/.test(t)) return { reply: t }; // answered in plain text
  return null;
}

/** Is there room for low-priority work (the employees' exam) without taking free capacity from real customers? */
export function spareCapacity() {
  const u = usage();
  const live = providers().filter((p) => !p.paid && st(p.id).coolUntil <= Date.now());
  if (!live.length) return { ok: false, why: 'مزوّدي الذكاء الاصطناعي المجانيين في فترة راحة (خلص الحد المسموح مؤقتاً)' };
  if (u.today.tokens > u.today.cap * 0.5) return { ok: false, why: `استهلاك اليوم وصل ${Math.round((u.today.tokens / u.today.cap) * 100)}% من الحد — باقي الحد محجوز للعملاء الحقيقيين` };
  const recent = q.get("SELECT COUNT(*) AS n, SUM(ok = 0) AS bad FROM (SELECT ok FROM ai_usage ORDER BY id DESC LIMIT 20)");
  if (recent.n >= 10 && recent.bad / recent.n > 0.5) return { ok: false, why: 'أغلب طلبات الذكاء الاصطناعي الأخيرة فشلت (الحد المجاني خلص مؤقتاً)' };
  return { ok: true };
}
