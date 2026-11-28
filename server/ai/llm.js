// Provider-independent generative-AI adapter — DISABLED by default (zero additional cost requirement).
// Any OpenAI-compatible chat endpoint can be connected later without rebuilding: a paid provider, a self-hosted
// open-source model (e.g. Ollama exposes /v1/chat/completions), etc. Nothing is called unless the owner both sets the
// environment variables AND switches it on in the AI Office, and every call is capped by daily/monthly token budgets.
import { q, getSetting, setSetting } from '../db.js';

export function llmConfig() {
  return {
    baseUrl: (process.env.AI_BASE_URL || '').replace(/\/$/, ''),
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || '',
    dailyTokenCap: Number(process.env.AI_DAILY_TOKEN_CAP || 0),
    monthlyTokenCap: Number(process.env.AI_MONTHLY_TOKEN_CAP || 0),
  };
}
export const llmConfigured = () => { const c = llmConfig(); return !!(c.baseUrl && c.model && c.dailyTokenCap > 0 && c.monthlyTokenCap > 0); };
export const llmEnabled = () => llmConfigured() && getSetting('ai_llm_enabled', false) === true;
export function setLlmEnabled(on) { if (on && !llmConfigured()) throw Object.assign(new Error('not configured'), { status: 400, ar: 'لم يتم إعداد أي مزوّد ذكاء اصطناعي (مع حدود استخدام) — يبقى معطّلاً' }); setSetting('ai_llm_enabled', !!on); }

export function usage() {
  const day = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls, SUM(ok = 0) AS failed FROM ai_usage WHERE date(created_at) = date('now')");
  const month = q.get("SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0) AS t, COUNT(*) AS calls FROM ai_usage WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')");
  const c = llmConfig();
  return { configured: llmConfigured(), enabled: llmEnabled(), model: c.model || null, provider: c.baseUrl ? new URL(c.baseUrl).host : null,
    today: { tokens: day.t, calls: day.calls, failed: day.failed || 0, cap: c.dailyTokenCap || 0 }, month: { tokens: month.t, calls: month.calls, cap: c.monthlyTokenCap || 0 } };
}

let transport = null;
export function setLlmTransport(fn) { if (process.env.NODE_ENV === 'test') transport = fn; }

/** One chat completion. Throws when disabled, over budget, or the provider fails — callers must fall back safely. */
export async function chat({ employee, taskId = null, messages, maxTokens = 400 }) {
  if (!llmEnabled()) throw Object.assign(new Error('llm_disabled'), { ar: 'الذكاء الاصطناعي التوليدي غير مفعّل' });
  const u = usage();
  if (u.today.tokens >= u.today.cap || u.month.tokens >= u.month.cap) throw Object.assign(new Error('llm_budget'), { ar: 'تم بلوغ حد الاستخدام المسموح' });
  const c = llmConfig();
  const t0 = Date.now();
  try {
    const body = { model: c.model, messages, max_tokens: maxTokens, temperature: 0 };
    const res = transport ? await transport(body) : await (async () => {
      const r = await fetch(`${c.baseUrl}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`provider ${r.status}`);
      return r.json();
    })();
    const text = res.choices?.[0]?.message?.content || '';
    q.run('INSERT INTO ai_usage(employee, task_id, model, prompt_tokens, completion_tokens, ok, ms) VALUES (?,?,?,?,?,1,?)', employee, taskId, c.model, res.usage?.prompt_tokens || 0, res.usage?.completion_tokens || 0, Date.now() - t0);
    return text;
  } catch (e) {
    q.run('INSERT INTO ai_usage(employee, task_id, model, ok, error, ms) VALUES (?,?,?,0,?,?)', employee, taskId, c.model, String(e.message).slice(0, 300), Date.now() - t0);
    throw e;
  }
}
