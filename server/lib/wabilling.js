// WhatsApp monthly message counter — exact, from Meta's own billing data.
//
// Every status webhook Meta sends for a message we sent carries a `pricing` object:
//   { billable: true|false, pricing_model: 'PMP', category: 'service'|'utility'|'authentication'|'marketing', type: 'regular'|'free_tier'|… }
// We record it once per message id, so the counts match Meta's invoice (not an estimate). Since 1 Oct 2026 each
// business number gets 1,000 free service messages a month (reset at midnight in the WhatsApp account time zone);
// after that service replies are billable ("type": "regular"). The owner is alerted at 800 and when billing starts.
// We also count what the app itself sent (accepted by Meta) as a cross-check.
import { q, getSetting } from '../db.js';
import { notify } from './events.js';

export const FREE_SERVICE_PER_MONTH = 1000;
export const CATEGORY_AR = { service: 'خدمة العملاء (ردود)', utility: 'تحديثات (قوالب)', authentication: 'رموز تحقق', marketing: 'تسويق', unknown: 'غير محدد' };
// Rest of Africa rates (USD per delivered message) — editable by the owner in settings; used only for the estimate.
const DEFAULT_RATES = { service: 0.004, utility: 0.0046, authentication: 0.0046, marketing: 0.02588 };

/** Month key in the WhatsApp account's time zone (default UTC+3, the business number's zone). */
export function monthKey(ms = Date.now()) {
  const off = Number(getSetting('wa_billing_tz_offset', 3));
  return new Date(ms + off * 3600e3).toISOString().slice(0, 7);
}

/** Called for every status webhook of a message we sent. Idempotent per message id. */
export function recordPricing(st) {
  const p = st?.pricing;
  if (!st?.id || !p) return false;
  const ts = Number(st.timestamp) ? Number(st.timestamp) * 1000 : Date.now();
  const category = ['service', 'utility', 'authentication', 'marketing'].includes(p.category) ? p.category : (String(p.category || '').startsWith('authentication') ? 'authentication' : 'unknown');
  const billable = p.billable === true || p.type === 'regular' ? 1 : 0;
  const r = q.run('INSERT OR IGNORE INTO wa_billing(message_id, month, category, pricing_type, billable) VALUES (?,?,?,?,?)', st.id, monthKey(ts), category, String(p.type || ''), billable);
  if (r.changes) checkAlerts();
  return r.changes > 0;
}

/** Called after Meta accepts a message we sent (cross-check count). */
export function noteSent(kind) {
  q.run(`INSERT INTO wa_sent(month, kind, n) VALUES (?, ?, 1) ON CONFLICT(month, kind) DO UPDATE SET n = n + 1`, monthKey(), kind);
}

export function usage(month = monthKey()) {
  const rows = q.all('SELECT category, COUNT(*) AS n, SUM(billable) AS billable FROM wa_billing WHERE month = ? GROUP BY category', month);
  const by = Object.fromEntries(rows.map((r) => [r.category, { n: r.n, billable: r.billable || 0 }]));
  const service = by.service?.n || 0;
  const rates = { ...DEFAULT_RATES, ...(getSetting('wa_rates', null) || {}) };
  const estimate = rows.reduce((a, r) => a + (r.billable || 0) * (rates[r.category] || 0), 0);
  const sent = Object.fromEntries(q.all('SELECT kind, n FROM wa_sent WHERE month = ?', month).map((r) => [r.kind, r.n]));
  return {
    month, freeLimit: FREE_SERVICE_PER_MONTH,
    service, serviceFreeUsed: Math.min(service, FREE_SERVICE_PER_MONTH), serviceFreeLeft: Math.max(0, FREE_SERVICE_PER_MONTH - (by.service ? by.service.n - by.service.billable : 0)),
    billable: rows.reduce((a, r) => a + (r.billable || 0), 0), estimateUsd: Math.round(estimate * 100) / 100, rates,
    byCategory: Object.keys(CATEGORY_AR).filter((k) => by[k]).map((k) => ({ category: k, label: CATEGORY_AR[k], n: by[k].n, billable: by[k].billable })),
    sentByApp: { replies: sent.reply || 0, otp: sent.otp || 0, total: Object.values(sent).reduce((a, b) => a + b, 0) },
    history: q.all('SELECT month, COUNT(*) AS n, SUM(billable) AS billable FROM wa_billing GROUP BY month ORDER BY month DESC LIMIT 12'),
  };
}

function checkAlerts() {
  const m = monthKey();
  const u = usage(m);
  const owners = () => q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
  const once = (key, title, body) => {
    if (q.get('SELECT 1 FROM settings WHERE key = ?', key)) return;
    q.run("INSERT INTO settings(key, value) VALUES (?, 'true')", key);
    for (const o of owners()) notify(o.id, title, body, '#/stats');
  };
  if (u.service >= 800) once(`wa_alert_800_${m}`, '⚠️ اقتربت رسائل واتساب المجانية من الحد', `استُخدمت ${u.service} من ${FREE_SERVICE_PER_MONTH} رسالة خدمة مجانية هذا الشهر. بعدها تُحتسب كل رسالة (حوالي ${u.rates.service}$).`);
  if (u.billable > 0) once(`wa_alert_billing_${m}`, '💳 بدأ احتساب رسائل واتساب لهذا الشهر', 'انتهت الحصة المجانية وصارت الرسائل تُحتسب على حساب Meta. تأكد من وجود طريقة دفع حتى لا تتوقف الردود.');
}
