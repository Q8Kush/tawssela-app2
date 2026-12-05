// Phone verification by WhatsApp OTP for every new registration (customer, merchant, courier) + Meta webhook.
import { recordPricing } from '../lib/wabilling.js';
import { handleSupportMessage, isSupportText } from '../lib/wasupport.js';
import crypto from 'node:crypto';
import { q } from '../db.js';
import { v, parse, phone } from '../lib/validate.js';
import { err, hmac, randomToken, sha256, limit, safeEqual } from '../lib/security.js';
import { isResetRequest, handleResetRequest } from '../lib/pwreset.js';
import { waConfigured, toWhatsAppNumber, sendOtpMessage, verifyWebhookSignature, waConfig, otpMode, businessNumber, sendText, noteReplyStatus } from '../lib/whatsapp.js';

export const OTP_POLICY = {
  ttlSec: 300, // code valid for 5 minutes
  maxAttempts: 5, // wrong guesses per code
  resendSec: 60, // cooldown between sends to the same number
  perPhoneHour: 5,
  perIpHour: Number(process.env.OTP_IP_HOURLY || 60), // shared mobile IPs (CGNAT): per-phone limits do the real work
  ticketMin: 15, // after verification, registration must complete within 15 minutes
};
const ROLES = ['customer', 'merchant', 'courier'];
const sqlNow = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
const ts = (s) => Date.parse(`${String(s).replace(' ', 'T')}Z`);
const codeHash = (phoneNo, code, nonce) => `${nonce}:${hmac(`otp|${phoneNo}|${code}|${nonce}`)}`;
const mask = (p) => `${p.slice(0, 4)}•••${p.slice(-3)}`;

/** Consume a verification ticket inside the registration transaction. Throws if invalid, expired or already used. */
export function consumePhoneTicket(phoneNo, role, token) {
  if (!token || typeof token !== 'string') throw err(400, 'يجب تأكيد رقم الهاتف عبر رمز واتساب أولاً', 'Please verify your phone number with the WhatsApp code first.', { code: 'PHONE_NOT_VERIFIED' });
  const r = q.run(`UPDATE phone_otps SET ticket_used_at = datetime('now')
    WHERE ticket_hash = ? AND phone = ? AND role = ? AND verified_at IS NOT NULL AND ticket_used_at IS NULL AND julianday(ticket_expires_at) > julianday('now')`, sha256(token), phoneNo, role);
  if (r.changes !== 1) throw err(400, 'انتهت صلاحية تأكيد رقم الهاتف، يرجى طلب رمز جديد', 'Phone verification expired, please request a new code.', { code: 'PHONE_NOT_VERIFIED' });
}

export function registerOtp(r) {
  r.get('/api/auth/otp/config', () => ({ enabled: waConfigured(), mode: otpMode(), ttlSec: OTP_POLICY.ttlSec, resendSec: OTP_POLICY.resendSec, channel: 'whatsapp' }));

  r.post('/api/auth/otp/send', async ({ body, ip }) => {
    const b = parse({ phone, role: v.oneOf(ROLES), website: v.str({ max: 200, optional: true }) }, body);
    // Honeypot: real users never fill the hidden "website" field.
    if (b.website) throw err(400, 'تعذّر معالجة الطلب', 'Request rejected.');
    limit(`otp-ip-min:${ip}`, 10, 60e3);
    limit(`otp-ip-hour:${ip}`, OTP_POLICY.perIpHour, 3600e3);
    if (!waConfigured()) throw err(503, 'التسجيل متوقف مؤقتاً: خدمة التحقق عبر واتساب لم تُفعّل بعد', 'Registration is temporarily unavailable: WhatsApp verification is not configured yet.', { code: 'OTP_UNAVAILABLE' });
    if (q.get('SELECT 1 FROM users WHERE phone = ?', b.phone)) throw err(409, 'رقم الهاتف مسجل مسبقاً، يمكنك تسجيل الدخول', 'This phone number is already registered. Please sign in.');
    const wa = toWhatsAppNumber(b.phone);
    if (!wa) throw err(400, 'رقم الهاتف غير صالح', 'Invalid phone number.');

    const last = q.get('SELECT * FROM phone_otps WHERE phone = ? ORDER BY id DESC LIMIT 1', b.phone);
    if (last && last.delivery_status !== 'failed') {
      const wait = OTP_POLICY.resendSec - Math.floor((Date.now() - ts(last.created_at)) / 1000);
      if (wait > 0) throw err(429, `يمكنك طلب رمز جديد بعد ${wait} ثانية`, `You can request a new code in ${wait} seconds.`, { retryAfter: wait });
    }
    const hourCount = q.get("SELECT COUNT(*) AS n FROM phone_otps WHERE phone = ? AND julianday(created_at) > julianday('now', '-1 hour')", b.phone).n;
    if (hourCount >= OTP_POLICY.perPhoneHour) throw err(429, 'تجاوزت الحد المسموح من الرموز لهذا الرقم، حاول بعد ساعة', 'Too many codes for this number. Try again in an hour.');
    const globalCap = Number(process.env.OTP_HOURLY_CAP || 300);
    if (q.get("SELECT COUNT(*) AS n FROM phone_otps WHERE julianday(created_at) > julianday('now', '-1 hour')").n >= globalCap) {
      console.error('[otp] global hourly cap reached — possible abuse');
      throw err(429, 'الخدمة مشغولة حالياً، حاول بعد قليل', 'Service busy, please try again shortly.');
    }

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const nonce = randomToken(9);
    q.run("UPDATE phone_otps SET invalidated_at = datetime('now') WHERE phone = ? AND invalidated_at IS NULL AND verified_at IS NULL", b.phone);
    if (otpMode() === 'inbound') {
      // Reverse verification: the user sends this code from their own WhatsApp to our business number.
      const ref = randomToken(24);
      q.run("INSERT INTO phone_otps(phone, wa_phone, role, code_hash, ip, expires_at, created_at, method, ref_hash, delivery_status) VALUES (?,?,?,?,?,?,?, 'inbound', ?, 'awaiting_user')",
        b.phone, wa, b.role, codeHash(b.phone, code, nonce), ip, sqlNow(OTP_POLICY.ttlSec * 1000), sqlNow(), sha256(ref));
      const text = `رمز تفعيل حسابي في زول فود: ${code}`;
      return {
        mode: 'inbound', ref, code, to: mask(b.phone), expiresIn: OTP_POLICY.ttlSec, resendIn: OTP_POLICY.resendSec,
        businessNumber: `+${businessNumber()}`, waLink: `https://wa.me/${businessNumber()}?text=${encodeURIComponent(text)}`,
      };
    }
    const id = Number(q.run('INSERT INTO phone_otps(phone, wa_phone, role, code_hash, ip, expires_at, created_at) VALUES (?,?,?,?,?,?,?)',
      b.phone, wa, b.role, codeHash(b.phone, code, nonce), ip, sqlNow(OTP_POLICY.ttlSec * 1000), sqlNow()).lastInsertRowid);
    const sent = await sendOtpMessage(wa, code);
    if (!sent.ok) {
      q.run("UPDATE phone_otps SET delivery_status = 'failed', delivery_error = ?, invalidated_at = datetime('now') WHERE id = ?", sent.raw || sent.en, id);
      throw err(sent.config ? 503 : 502, sent.ar, sent.en, { code: 'OTP_SEND_FAILED' });
    }
    q.run("UPDATE phone_otps SET wa_message_id = ?, delivery_status = 'sent' WHERE id = ?", sent.messageId, id);
    return { otpId: id, to: mask(b.phone), expiresIn: OTP_POLICY.ttlSec, resendIn: OTP_POLICY.resendSec };
  });

  // Inbound mode: the browser polls with its private ref until WhatsApp reports the user's message.
  r.get('/api/auth/otp/inbound/:ref', ({ params, ip }) => {
    limit(`otp-poll:${ip}`, 120, 60e3);
    const o = q.get("SELECT * FROM phone_otps WHERE ref_hash = ? AND method = 'inbound'", sha256(params.ref));
    if (!o) throw err(404, 'غير موجود', 'Not found');
    if (o.verified_at) {
      // A ticket that was handed out but never used (lost response, page refresh) may be reissued to the
      // holder of the private ref; once registration consumes it, the ref is spent.
      if (o.ticket_used_at) return { status: 'used' };
      const ticket = randomToken(24);
      const r2 = q.run('UPDATE phone_otps SET ticket_hash = ?, ticket_expires_at = ? WHERE id = ? AND ticket_used_at IS NULL', sha256(ticket), sqlNow(OTP_POLICY.ticketMin * 60e3), o.id);
      if (r2.changes !== 1) return { status: 'used' };
      return { status: 'verified', verificationToken: ticket, expiresIn: OTP_POLICY.ticketMin * 60 };
    }
    if (o.delivery_status === 'mismatch') {
      return { status: 'mismatch', error: 'وصلتنا الرسالة من رقم واتساب مختلف عن الرقم الذي أدخلته. أرسلها من نفس الرقم.', errorEn: 'The message came from a different WhatsApp number than the one you entered. Send it from the same number.' };
    }
    if (o.invalidated_at || ts(o.expires_at) <= Date.now()) return { status: 'expired', error: 'انتهت مهلة التحقق (5 دقائق)، اطلب رمزاً جديداً', errorEn: 'Verification timed out (5 minutes). Request a new code.' };
    return { status: 'waiting' };
  });

  // Delivery status from Meta's webhook, so the app can tell the user when WhatsApp could not deliver.
  r.get('/api/auth/otp/:id/status', ({ params, query }) => {
    const o = q.get('SELECT phone, delivery_status, delivery_error FROM phone_otps WHERE id = ?', Number(params.id));
    if (!o || o.phone !== query.phone) throw err(404, 'غير موجود', 'Not found');
    return {
      status: o.delivery_status,
      ...(o.delivery_status === 'failed' ? { error: 'لم تصل رسالة واتساب إلى هذا الرقم. تأكد أن الرقم مفعّل على واتساب ثم أعد الإرسال.', errorEn: 'WhatsApp could not deliver the message. Make sure this number uses WhatsApp, then resend.' } : {}),
    };
  });

  r.post('/api/auth/otp/verify', ({ body, ip }) => {
    const b = parse({ phone, code: v.str({ min: 4, max: 10 }), role: v.oneOf(ROLES) }, body);
    limit(`otpv-ip:${ip}`, 20, 600e3);
    limit(`otpv-phone:${b.phone}`, 10, 600e3);
    // Inbound codes are shown on screen, so they can only be proven by a real WhatsApp message, never typed here.
    const o = q.get("SELECT * FROM phone_otps WHERE phone = ? AND role = ? AND method <> 'inbound' AND invalidated_at IS NULL AND verified_at IS NULL ORDER BY id DESC LIMIT 1", b.phone, b.role);
    if (!o) throw err(400, 'لا يوجد رمز فعّال لهذا الرقم، اطلب رمزاً جديداً', 'No active code for this number. Please request a new one.', { code: 'OTP_NONE' });
    if (ts(o.expires_at) <= Date.now()) {
      q.run("UPDATE phone_otps SET invalidated_at = datetime('now') WHERE id = ?", o.id);
      throw err(400, 'انتهت صلاحية الرمز (5 دقائق)، اطلب رمزاً جديداً', 'The code has expired (5 minutes). Please request a new one.', { code: 'OTP_EXPIRED' });
    }
    if (o.attempts >= OTP_POLICY.maxAttempts) {
      q.run("UPDATE phone_otps SET invalidated_at = datetime('now') WHERE id = ?", o.id);
      throw err(429, 'تجاوزت عدد المحاولات المسموح، اطلب رمزاً جديداً', 'Too many wrong attempts. Please request a new code.', { code: 'OTP_LOCKED' });
    }
    const [nonce] = o.code_hash.split(':');
    const code = b.code.replace(/\D/g, '');
    if (!safeEqual(codeHash(b.phone, code, nonce), o.code_hash)) {
      // Atomic increment; the code is burned once attempts are exhausted.
      q.run('UPDATE phone_otps SET attempts = attempts + 1 WHERE id = ?', o.id);
      const left = OTP_POLICY.maxAttempts - o.attempts - 1;
      if (left <= 0) q.run("UPDATE phone_otps SET invalidated_at = datetime('now') WHERE id = ?", o.id);
      throw err(400, left > 0 ? `الرمز غير صحيح، تبقّت ${left} محاولات` : 'الرمز غير صحيح وتم إلغاؤه، اطلب رمزاً جديداً',
        left > 0 ? `Incorrect code, ${left} attempts left.` : 'Incorrect code. It has been cancelled; please request a new one.', { code: 'OTP_WRONG', attemptsLeft: Math.max(0, left) });
    }
    const ticket = randomToken(24);
    // verified_at IS NULL guard makes verification single-use even under concurrent requests.
    const r2 = q.run("UPDATE phone_otps SET verified_at = datetime('now'), ticket_hash = ?, ticket_expires_at = ? WHERE id = ? AND verified_at IS NULL AND invalidated_at IS NULL",
      sha256(ticket), sqlNow(OTP_POLICY.ticketMin * 60e3), o.id);
    if (r2.changes !== 1) throw err(400, 'تم استخدام هذا الرمز مسبقاً', 'This code has already been used.', { code: 'OTP_USED' });
    return { verificationToken: ticket, expiresIn: OTP_POLICY.ticketMin * 60 };
  });

  // ---- Meta webhook: subscription handshake + message status updates (delivered / read / failed) ----
  r.get('/api/webhooks/whatsapp', ({ query, res }) => {
    const vt = waConfig().verifyToken;
    if (query['hub.mode'] === 'subscribe' && vt && safeEqual(query['hub.verify_token'] || '', vt)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(String(query['hub.challenge'] || ''));
      return;
    }
    throw err(403, 'رمز التحقق غير صحيح', 'Invalid verify token');
  });
  r.post('/api/webhooks/whatsapp', ({ body, req }) => {
    if (!verifyWebhookSignature(body.__raw, req.headers['x-hub-signature-256'])) throw err(401, 'توقيع غير صالح', 'Invalid signature');
    const replies = [];
    for (const entry of body.entry || []) {
      for (const ch of entry.changes || []) {
        // Account events (display-name review, quality, limits): log the decision so the owner can see it.
        if (ch.field && ch.field !== 'messages') {
          const v0 = ch.value || {};
          console.log(`[whatsapp] event ${ch.field}: ${JSON.stringify({ decision: v0.decision, name: v0.requested_verified_name, reason: v0.rejection_reason, event: v0.event, limit: v0.current_limit }).slice(0, 300)}`);
        }
        // Inbound verification messages from users (reverse OTP).
        for (const m of ch.value?.messages || []) {
          const from = String(m.from || '').replace(/\D/g, '');
          const text0 = m.text?.body || m.button?.text || '';
          // A customer in a support conversation (or quoting an order code like TW123456) is not sending a verification code.
          const found = isSupportText(from, text0) ? null : /(\d{6})/.exec(text0);
          console.log(`[whatsapp] inbound message from …${from.slice(-4)} (${found ? 'has code' : 'no code'})`);
          if (!from) continue;
          if (!found) {
            // Not a verification code: password help and every other message go to Sarah's support desk (menu → department).
            const reply = isResetRequest(text0) && !isSupportText(from, text0) ? handleResetRequest(from) : handleSupportMessage(from, text0);
            if (reply) replies.push([from, reply]);
            continue;
          }
          const code = found[1];
          const pending = q.all("SELECT * FROM phone_otps WHERE method = 'inbound' AND verified_at IS NULL AND invalidated_at IS NULL AND julianday(expires_at) > julianday('now') AND julianday(created_at) > julianday('now', '-15 minutes')");
          const match = pending.find((o) => safeEqual(codeHash(o.phone, code, o.code_hash.split(':')[0]), o.code_hash));
          if (!match) { replies.push([from, 'لم نتعرف على هذا الرمز أو انتهت صلاحيته. اطلب رمزاً جديداً من التطبيق.\nCode not recognised or expired — request a new one in the app.']); continue; }
          if (match.wa_phone !== from) {
            q.run("UPDATE phone_otps SET delivery_status = 'mismatch', attempts = attempts + 1 WHERE id = ?", match.id);
            replies.push([from, 'هذا الرمز لرقم آخر. أرسله من نفس رقم الواتساب الذي أدخلته في التطبيق.\nThis code belongs to another number — send it from the WhatsApp number you entered.']);
            continue;
          }
          const ok = q.run("UPDATE phone_otps SET verified_at = datetime('now'), delivery_status = 'verified', wa_message_id = ? WHERE id = ? AND verified_at IS NULL", String(m.id || ''), match.id).changes === 1;
          if (ok) replies.push([from, '✅ تم تأكيد رقمك في زول فود.\nارجع للتطبيق هسي، اكتب اسمك وكلمة المرور واضغط زر التسجيل عشان يكتمل حسابك.\nYour number is verified — return to the app and tap Create account to finish.']);
        }
        for (const st of ch.value?.statuses || []) {
          if (!st.id || !['sent', 'delivered', 'read', 'failed'].includes(st.status)) continue;
          try { recordPricing(st); } catch (e) { console.error('[wabilling]', e.message); } // exact monthly count from Meta's billing data
          if (noteReplyStatus(st)) continue;
          const e = st.errors?.[0];
          q.run("UPDATE phone_otps SET delivery_status = ?, delivery_error = COALESCE(?, delivery_error) WHERE wa_message_id = ? AND delivery_status != 'read'",
            st.status, e ? `${e.code}: ${e.title || e.message || ''}`.slice(0, 300) : null, st.id);
          if (st.status === 'failed') q.run("UPDATE phone_otps SET invalidated_at = COALESCE(invalidated_at, datetime('now')) WHERE wa_message_id = ? AND verified_at IS NULL", st.id);
        }
      }
    }
    // Replies are free inside the 24h window the user just opened; never block the webhook on them.
    // Support replies may be a string, a promise (smart/employee answers) or a list sent in order.
    const flat = async (x) => { const v = await x; if (Array.isArray(v)) { const out = []; for (const y of v) out.push(...await flat(y)); return out; } return v ? [v] : []; };
    for (const [to, text] of replies) (async () => { for (const t of await flat(text)) await sendText(to, t).catch(() => {}); })().catch(() => {});
    return { ok: true };
  });
}
