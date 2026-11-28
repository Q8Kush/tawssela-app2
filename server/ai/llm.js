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
  if (process.env.AI_BASE_URL && process.env.AI_MODEL) list.push({ id: 'custom', name: 'Custom', baseUrl: process.env.AI_BASE_URL.replace(/\/$/, ''), apiKey: process.env.AI_API_KEY || '', model: process.env.AI_MODEL });
  return list;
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
const state = new Map(); // id -> { model, coolUntil, fails, lastError, lastOkAt }
const st = (id) => { if (!state.has(id)) state.set(id, { model: null, coolUntil: 0, fails: 0, lastError: null, lastOkAt: null }); return state.get(id); };

export function usage() {
  const day = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls, SUM(ok = 0) AS failed FROM ai_usage WHERE date(created_at) = date('now')");
  const month = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls FROM ai_usage WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')");
  const byProvider = q.all("SELECT model, COUNT(*) AS calls, SUM(ok) AS ok, COALESCE(SUM(prompt_tokens + completion_tokens),0) AS tokens FROM ai_usage WHERE date(created_at) = date('now') GROUP BY model");
  const c = caps();
  return {
    configured: llmConfigured(), enabled: llmEnabled(), cost: 'free tiers only — no paid service is enabled',
    providers: providers().map((p) => { const s = st(p.id); return { id: p.id, name: p.name, model: p.model || s.model, cooling: s.coolUntil > Date.now(), coolUntil: s.coolUntil ? new Date(s.coolUntil).toISOString() : null, lastError: s.lastError, lastOkAt: s.lastOkAt }; }),
    provider: providers()[0]?.name || null, model: providers()[0] ? (providers()[0].model || st(providers()[0].id).model) : null,
    today: { tokens: day.t, calls: day.calls, failed: day.failed || 0, cap: c.daily }, month: { tokens: month.t, calls: month.calls, cap: c.monthly }, byModel: byProvider,
  };
}

let transport = null; // tests only: (provider, body, path) => response JSON
export function setLlmTransport(fn) { if (process.env.NODE_ENV === 'test' || process.env.AI_TEST_TRANSPORT === '1') transport = fn; }
export function resetLlmState() { state.clear(); }

async function http(p, path, body) {
  if (transport) return transport(p, body, path);
  const r = await fetch(`${p.baseUrl}${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(body ? 45_000 : 15_000),
  });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${p.id} ${r.status}: ${text.slice(0, 200)}`), { httpStatus: r.status });
  return JSON.parse(text);
}

/** Pick the best available chat model of a provider from its live model list (models change over time). */
async function modelFor(p) {
  if (p.model) return p.model;
  const s = st(p.id);
  if (s.model) return s.model;
  const res = await http(p, '/models');
  const ids = (res.data || []).map((m) => String(m.id).replace(/^models\//, '')).filter((id) => !BAD.test(id));
  const prefs = PREFS[p.id] || [];
  for (const re of prefs) {
    const hits = ids.filter((id) => re.test(id)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hits.length) { s.model = hits[0]; return s.model; }
  }
  if (!ids.length) throw new Error(`${p.id}: no models available`);
  s.model = ids[0];
  return s.model;
}

/**
 * One chat completion with tool support. Tries providers in order; a provider that errors or rate-limits is cooled
 * down (exponential, max 15 min) and the next is used. Returns { message, provider, model }.
 */
export async function chat({ employee, taskId = null, messages, tools = null, maxTokens = 1200 }) {
  if (!llmEnabled()) throw Object.assign(new Error('llm_disabled'), { ar: 'الذكاء الاصطناعي غير مفعّل' });
  const u = usage();
  if (u.today.tokens >= u.today.cap || u.month.tokens >= u.month.cap) throw Object.assign(new Error('llm_budget'), { ar: 'تم بلوغ حد الاستخدام المسموح' });
  const errors = [];
  for (const p of providers()) {
    const s = st(p.id);
    if (s.coolUntil > Date.now()) { errors.push(`${p.id}: cooling`); continue; }
    const t0 = Date.now();
    let model = null;
    try {
      model = await modelFor(p);
      const body = { model, messages, max_tokens: maxTokens, temperature: 0.3, ...(tools?.length ? { tools, tool_choice: 'auto' } : {}) };
      let res;
      try { res = await http(p, '/chat/completions', p.id === 'gemini' ? { ...body, reasoning_effort: 'low' } : body); } catch (e) {
        if (p.id === 'gemini' && e.httpStatus === 400 && /reasoning/i.test(e.message)) res = await http(p, '/chat/completions', body); else throw e;
      }
      const message = res.choices?.[0]?.message;
      if (!message) throw new Error(`${p.id}: empty response`);
      q.run('INSERT INTO ai_usage(employee, task_id, model, prompt_tokens, completion_tokens, ok, ms) VALUES (?,?,?,?,?,1,?)', employee, taskId, `${p.id}:${model}`, res.usage?.prompt_tokens || 0, res.usage?.completion_tokens || 0, Date.now() - t0);
      s.fails = 0; s.lastError = null; s.lastOkAt = new Date().toISOString();
      return { message, provider: p.id, providerName: p.name, model };
    } catch (e) {
      s.fails += 1;
      s.lastError = String(e.message).slice(0, 200);
      const rate = e.httpStatus === 429;
      if (e.httpStatus === 404 && s.model) s.model = null; // model retired: rediscover next time
      s.coolUntil = Date.now() + Math.min(15 * 60_000, (rate ? 60_000 : 20_000) * 2 ** Math.min(4, s.fails - 1));
      q.run('INSERT INTO ai_usage(employee, task_id, model, ok, error, ms) VALUES (?,?,?,0,?,?)', employee, taskId, `${p.id}:${model || '?'}`, s.lastError, Date.now() - t0);
      errors.push(`${p.id}: ${s.lastError}`);
    }
  }
  throw Object.assign(new Error(`all_providers_failed: ${errors.join(' | ')}`), { ar: 'كل مزوّدي الذكاء الاصطناعي غير متاحين الآن' });
}

/** Startup check (logs only): one tiny request per configured provider so the owner can confirm keys work. */
export async function selfTest() {
  for (const p of providers()) {
    try {
      const model = await modelFor(p);
      const r = await http(p, '/chat/completions', { model, messages: [{ role: 'user', content: 'رد بكلمة واحدة: تمام' }], max_tokens: 20 });
      st(p.id).lastOkAt = new Date().toISOString();
      console.log(`[ai] provider ${p.id} OK — model ${model} — reply: ${String(r.choices?.[0]?.message?.content || '').slice(0, 30)}`);
    } catch (e) {
      console.log(`[ai] provider ${p.id} FAILED — ${String(e.message).slice(0, 160)}`);
    }
  }
}
