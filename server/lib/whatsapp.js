// WhatsApp Business Cloud API (Meta, official): sends authentication-template OTP messages and verifies webhooks.
// Credentials stay on the server (environment variables) and are never sent to browsers.
import { noteSent } from './wabilling.js';
import crypto from 'node:crypto';

export const waConfig = () => ({
  token: process.env.WHATSAPP_ACCESS_TOKEN || '',
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  template: process.env.WHATSAPP_TEMPLATE_NAME || '',
  lang: process.env.WHATSAPP_TEMPLATE_LANG || 'ar',
  apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
  appSecret: process.env.WHATSAPP_APP_SECRET || '',
  verifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
  // Authentication templates have a "copy code" button that also takes the code (Meta requirement). Set to 0 if your template has no button.
  button: process.env.WHATSAPP_TEMPLATE_HAS_BUTTON !== '0',
});
// OTP modes:
//  - 'template': we send the code with an approved authentication template (outbound).
//  - 'inbound' : the user sends a one-time code from their WhatsApp to our business number (reverse verification).
//                User-initiated messages need no template; the sender number is authenticated by WhatsApp and
//                reaches us through the signed webhook.
export const otpMode = () => (process.env.WHATSAPP_OTP_MODE === 'inbound' ? 'inbound' : 'template');
export const businessNumber = () => String(process.env.WHATSAPP_BUSINESS_NUMBER || '').replace(/\D/g, '');
export const waConfigured = () => {
  const c = waConfig();
  if (otpMode() === 'inbound') return !!(c.token && c.phoneNumberId && c.appSecret && businessNumber());
  return !!(c.token && c.phoneNumberId && c.template);
};

/** Convert a local Sudanese number (09xxxxxxxx / 01xxxxxxxx) or an international one to WhatsApp format (digits, country code, no +). */
export function toWhatsAppNumber(phone) {
  let p = String(phone).replace(/[\s-]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  else if (/^0[19]\d{8}$/.test(p)) p = `249${p.slice(1)}`;
  if (!/^\d{10,15}$/.test(p)) return null;
  return p;
}

// Test transport hook — only honoured when NODE_ENV=test (automated tests). Production always calls Meta.
let testTransport = null;
export function setTestTransport(fn) {
  if (process.env.NODE_ENV !== 'test') throw new Error('test transport is only available in tests');
  testTransport = fn;
}

/** Map Meta error codes to clear user messages. */
function describeError(e) {
  const code = e?.code;
  if (code === 131026) return { ar: 'هذا الرقم غير مسجل في واتساب أو لا يمكنه استلام الرسائل', en: 'This number is not on WhatsApp or cannot receive messages.' };
  if (code === 131047 || code === 131051) return { ar: 'تعذّر تسليم الرسالة لهذا الرقم', en: 'The message could not be delivered to this number.' };
  if (code === 130429 || code === 131056 || code === 4 || code === 80007) return { ar: 'خدمة واتساب مشغولة حالياً، حاول بعد دقيقة', en: 'WhatsApp is rate-limiting right now, try again in a minute.' };
  if (code === 190 || code === 10 || code === 200) return { ar: 'خدمة التحقق عبر واتساب غير متاحة مؤقتاً', en: 'WhatsApp verification is temporarily unavailable.', config: true };
  if (code === 132001 || code === 132000) return { ar: 'خدمة التحقق عبر واتساب غير متاحة مؤقتاً', en: 'WhatsApp verification is temporarily unavailable.', config: true };
  return { ar: 'تعذّر إرسال رمز التحقق عبر واتساب، حاول مرة أخرى', en: 'Could not send the WhatsApp verification code, please try again.' };
}

/** Send a 6-digit code using the approved authentication template. Returns { ok, messageId } or { ok:false, ar, en, raw }. */
export async function sendOtpMessage(waNumber, code) {
  const c = waConfig();
  const components = [{ type: 'body', parameters: [{ type: 'text', text: code }] }];
  if (c.button) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] });
  const payload = { messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber, type: 'template', template: { name: c.template, language: { code: c.lang }, components } };
  if (testTransport) return testTransport(payload);
  try {
    const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.messages?.[0]?.id) { try { noteSent('otp'); } catch { /* counter only */ } return { ok: true, messageId: data.messages[0].id }; }
    const d = describeError(data.error);
    console.error('[whatsapp] send failed', res.status, data.error?.code, data.error?.message);
    return { ok: false, ...d, raw: `${data.error?.code || res.status}: ${data.error?.message || 'unknown'}`.slice(0, 300) };
  } catch (e) {
    console.error('[whatsapp] network error', e.message);
    return { ok: false, ar: 'تعذّر الاتصال بخدمة واتساب، حاول مرة أخرى', en: 'Could not reach WhatsApp, please try again.', raw: e.message };
  }
}

/** Free-form text reply (allowed only inside the 24h window the user opened by messaging us). Best effort. */
export async function sendText(waNumber, text) {
  const c = waConfig();
  const payload = { messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber, type: 'text', text: { body: text, preview_url: false } };
  if (testTransport) { const r = await testTransport(payload); if (r?.ok) try { noteSent('reply'); } catch { /* counter only */ } return r; }
  try {
    const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    const id = data.messages?.[0]?.id;
    if (res.ok && id) {
      try { noteSent('reply'); } catch { /* counter only */ }
      trackReply(id, waNumber);
      console.log(`[whatsapp] reply accepted by Meta to …${String(waNumber).slice(-4)} (id …${id.slice(-8)})`);
      return { ok: true, messageId: id };
    }
    console.error('[whatsapp] reply failed', res.status, JSON.stringify(data).slice(0, 300));
    return { ok: false };
  } catch (e) { console.error('[whatsapp] reply error', e.message); return { ok: false }; }
}

// Recent confirmation replies (in memory, last 200) so their delivery outcome can be logged from status webhooks.
const replies = new Map();
function trackReply(id, to) {
  replies.set(id, String(to).slice(-4));
  if (replies.size > 200) replies.delete(replies.keys().next().value);
}
/** Log the delivery outcome of a reply we sent (sent / delivered / read / failed). Returns true when it was one of ours. */
export function noteReplyStatus(st) {
  const last4 = replies.get(st.id);
  if (!last4) return false;
  const e = st.errors?.[0];
  const line = `[whatsapp] reply to …${last4}: ${st.status}${e ? ` — ${e.code}: ${e.title || e.message || ''} ${e.error_data?.details || ''}` : ''}`;
  (st.status === 'failed' ? console.error : console.log)(line.slice(0, 400));
  if (st.status === 'read' || st.status === 'failed') replies.delete(st.id);
  return true;
}

/** Verify Meta's X-Hub-Signature-256 header over the raw request body. */
export function verifyWebhookSignature(raw, header) {
  const secret = waConfig().appSecret;
  if (!secret || !raw || !header?.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  const a = Buffer.from(header), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Make sure our app receives this WhatsApp account's webhooks (incoming messages for reverse verification).
 * Idempotent; runs once at startup when WHATSAPP_WABA_ID is set. Logs the outcome, never throws.
 */
export async function ensureWabaSubscription() {
  const c = waConfig();
  const waba = String(process.env.WHATSAPP_WABA_ID || '').replace(/\D/g, '');
  if (!waba || !c.token || testTransport) return null;
  try {
    const url = `https://graph.facebook.com/${c.apiVersion}/${waba}/subscribed_apps`;
    const post = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000) });
    const pj = await post.json().catch(() => ({}));
    const get = await fetch(url, { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000) });
    const gj = await get.json().catch(() => ({}));
    const apps = (gj.data || []).map((a) => a.whatsapp_business_api_data?.name || a.whatsapp_business_api_data?.id || '?');
    console.log(`[whatsapp] WABA ${waba} subscribe: ${post.status} ${JSON.stringify(pj).slice(0, 200)}; subscribed apps: ${JSON.stringify(apps)}`);
    // Read-only health check of the sending number: tells whether Meta currently allows it to send messages.
    const ph = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}?fields=display_phone_number,verified_name,name_status,quality_rating,platform_type,status,account_mode,messaging_limit_tier,health_status`, { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000) });
    const pjh = await ph.json().catch(() => ({}));
    const h = pjh.health_status || {};
    const blocks = (h.entities || []).flatMap((x) => (x.errors || []).map((er) => `${x.entity_type}: ${er.error_code} ${er.error_description || ''} ${er.possible_solution || ''}`));
    console.log(`[whatsapp] number ${ph.status} ${JSON.stringify({ number: pjh.display_phone_number, name: pjh.verified_name, nameStatus: pjh.name_status, quality: pjh.quality_rating, platform: pjh.platform_type, status: pjh.status, mode: pjh.account_mode, tier: pjh.messaging_limit_tier, canSend: h.can_send_message, error: pjh.error?.message }).slice(0, 400)}`);
    // Voice calling (SIP) is not used by ZOL FOOD, so its "not configured" notices are not problems.
    for (const b of blocks) (/ 13802[45] /.test(b) ? console.log : console.error)(`[whatsapp] health: ${b}`.slice(0, 400));
    return post.ok;
  } catch (e) {
    console.error('[whatsapp] WABA subscribe failed', e.message);
    return false;
  }
}

/** The sending number as Meta sees it now: current and requested display name, review status, quality. */
export async function numberStatus() {
  const c = waConfig();
  if (!c.token || !c.phoneNumberId || testTransport) return null;
  const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}?fields=display_phone_number,verified_name,name_status,new_display_name,new_name_status,quality_rating,messaging_limit_tier`,
    { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
  return {
    number: j.display_phone_number || '', name: j.verified_name || '', nameStatus: j.name_status || '',
    newName: j.new_display_name || '', newNameStatus: j.new_name_status || '', quality: j.quality_rating || '', tier: j.messaging_limit_tier || '',
  };
}

/**
 * Re-register the number with WhatsApp so an approved display-name change takes effect (Meta's documented last step).
 * The 6-digit PIN is the number's two-step verification PIN; it is passed straight to Meta and never stored or logged.
 */
export async function registerNumber(pin) {
  const c = waConfig();
  if (!c.token || !c.phoneNumberId) throw new Error('WhatsApp is not configured');
  const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}/register`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }), signal: AbortSignal.timeout(20000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) throw new Error(j.error?.error_user_msg || j.error?.message || `HTTP ${res.status}`);
  return true;
}

/** Ask Meta to change the number's display name (same as editing it in WhatsApp Manager). Review and re-registration follow. */
export async function requestDisplayName(name) {
  const c = waConfig();
  if (!c.token || !c.phoneNumberId) throw new Error('WhatsApp is not configured');
  const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}?new_display_name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(20000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.success === false) throw new Error(j.error?.error_user_msg || j.error?.message || `HTTP ${res.status}`);
  return true;
}
