// Platform owner account: one-time secure setup, email + password + mandatory TOTP MFA, recovery codes,
// email password recovery, lockout, session/device management, login activity and re-authentication.
import { q, tx } from '../db.js';
import { v, parse, password } from '../lib/validate.js';
import { forbidden } from '../lib/http.js';
import { requireAuth, requireFreshAuth, createSession, revokeSessions, sessionPolicy, audit } from '../lib/auth.js';
import {
  hashPassword, verifyPassword, burnPasswordCheck, needsRehash, hashAlgorithm, err, limit, randomToken, sha256, safeEqual,
  encrypt, decrypt, newTotpSecret, verifyTotp, otpauthUri, newRecoveryCodes, normRecovery, deviceLabel,
} from '../lib/security.js';
import { logAuth, alertOwner } from '../lib/authlog.js';
import { sendMail, mailConfigured } from '../lib/mailer.js';
import { waConfigured, numberStatus, registerNumber, requestDisplayName } from '../lib/whatsapp.js';
import { qrSvgDataUrl } from '../lib/qr.js';

const LOCK_AFTER = 5, LOCK_MIN = 15;
const email = v.str({ min: 5, max: 120, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ });
const strongPassword = v.str({ min: 12, max: 128, trim: false });
const sqlNow = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
const ts = (s) => Date.parse(`${String(s).replace(' ', 'T')}Z`);
const normEmail = (e) => String(e).trim().toLowerCase();

export const ownerExists = () => !!q.get('SELECT 1 FROM owner_auth');
const owner = () => q.get('SELECT o.*, u.name, u.status FROM owner_auth o JOIN users u ON u.id = o.user_id');
const requireOwner = (ctx) => {
  requireAuth(ctx);
  if (ctx.user.role !== 'super_admin' || !ctx.user.session) throw forbidden();
};

function checkPasswordStrength(pw, mail) {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (pw.length < 12 || classes < 3) throw err(400, 'كلمة مرور المالك يجب أن تكون 12 حرفاً على الأقل وتحتوي 3 من: حرف صغير، حرف كبير، رقم، رمز', 'Owner password must be at least 12 characters and include 3 of: lowercase, uppercase, digit, symbol.');
  if (mail && mail.split('@')[0].length >= 4 && pw.toLowerCase().includes(mail.split('@')[0].toLowerCase())) throw err(400, 'لا تستخدم جزءاً من بريدك في كلمة المرور', 'Do not use part of your email in the password.');
}

function issueToken(kind, { userId = null, payload = {}, ttlMs, ip = null }) {
  const token = randomToken(32);
  q.run('INSERT INTO owner_tokens(kind, token_hash, user_id, payload, ip, expires_at) VALUES (?,?,?,?,?,?)', kind, sha256(token), userId, JSON.stringify(payload), ip, sqlNow(ttlMs));
  return token;
}
function findToken(kind, token) {
  const t = token && q.get('SELECT * FROM owner_tokens WHERE kind = ? AND token_hash = ?', kind, sha256(token));
  if (!t || t.used_at || ts(t.expires_at) <= Date.now() || t.attempts >= 5) return null;
  t.payload = JSON.parse(t.payload);
  return t;
}
const useToken = (id) => q.run("UPDATE owner_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL", id).changes === 1;

/** Validate a TOTP or one-time recovery code for the owner; consumes it on success. Returns 'totp' | 'recovery' | null. */
function checkSecondFactor(o, code) {
  const secret = decrypt(o.totp_secret_enc);
  const c = String(code || '').trim();
  if (/^\d{6}$/.test(c.replace(/\s/g, ''))) {
    const counter = verifyTotp(secret, c, o.totp_last_counter);
    if (counter === null) return null;
    // Guarded update prevents replaying the same code (even concurrently).
    return q.run('UPDATE owner_auth SET totp_last_counter = ? WHERE user_id = ? AND totp_last_counter < ?', counter, o.user_id, counter).changes ? 'totp' : null;
  }
  const n = normRecovery(c);
  if (n.length !== 10) return null;
  const hashes = JSON.parse(o.recovery_hashes);
  const h = sha256(`rc:${n}`);
  const idx = hashes.findIndex((x) => safeEqual(x, h));
  if (idx < 0) return null;
  hashes.splice(idx, 1);
  q.run('UPDATE owner_auth SET recovery_hashes = ? WHERE user_id = ?', JSON.stringify(hashes), o.user_id);
  return 'recovery';
}

function registerFailure(o, ctx, kind) {
  const n = o.failed_count + 1;
  logAuth(o.user_id, kind, { ip: ctx.ip, ua: ctx.ua, failedCount: n });
  if (n >= LOCK_AFTER) {
    q.run('UPDATE owner_auth SET failed_count = 0, locked_until = ? WHERE user_id = ?', sqlNow(LOCK_MIN * 60e3), o.user_id);
    logAuth(o.user_id, 'lockout', { ip: ctx.ip, ua: ctx.ua });
    alertOwner('تم قفل حساب المالك مؤقتاً', `${LOCK_AFTER} محاولات دخول فاشلة متتالية. الحساب مقفل ${LOCK_MIN} دقيقة.`, ctx);
  } else q.run('UPDATE owner_auth SET failed_count = ? WHERE user_id = ?', n, o.user_id);
}
function assertNotLocked(o) {
  if (o.locked_until && ts(o.locked_until) > Date.now()) {
    const min = Math.ceil((ts(o.locked_until) - Date.now()) / 60e3);
    throw err(423, `تم قفل الدخول مؤقتاً بسبب محاولات فاشلة متكررة. حاول بعد ${min} دقيقة`, `Sign-in is temporarily locked after repeated failures. Try again in ${min} minutes.`);
  }
}

const publicUrl = () => process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:8080');
const ownerUser = (uid) => {
  const u = q.get('SELECT id, role, name, email FROM users WHERE id = ?', uid);
  return { id: u.id, role: u.role, name: u.name, email: u.email, phone: '', cityId: null, permissions: [], cityIds: [], isOwner: true, mustChangePassword: false };
};

function startSession(o, ctx, method) {
  const token = createSession({ id: o.user_id }, { ip: ctx.ip, ua: ctx.ua, kind: 'owner' });
  q.run('UPDATE owner_auth SET failed_count = 0, locked_until = NULL WHERE user_id = ?', o.user_id);
  // New-device detection: browser family + OS + /24 network.
  const fp = sha256(`${deviceLabel(ctx.ua)}|${String(ctx.ip).split('.').slice(0, 3).join('.')}`);
  const known = JSON.parse(o.known_devices || '[]');
  if (!known.includes(fp)) {
    if (known.length) alertOwner('دخول إلى حساب المالك من جهاز أو شبكة جديدة', 'إذا لم تكن أنت، ألغِ الجلسات فوراً وغيّر كلمة المرور.', ctx);
    q.run('UPDATE owner_auth SET known_devices = ? WHERE user_id = ?', JSON.stringify([fp, ...known].slice(0, 20)), o.user_id);
  }
  logAuth(o.user_id, 'login_success', { ip: ctx.ip, ua: ctx.ua, method });
  return token;
}

export function registerOwner(r) {
  // ---------------- One-time setup (requires OWNER_SETUP_TOKEN from the server environment) ----------------
  r.get('/api/owner/setup', () => ({ needed: !ownerExists(), enabled: !!process.env.OWNER_SETUP_TOKEN, passwordAlgorithm: hashAlgorithm() }));

  r.post('/api/owner/setup/start', (ctx) => {
    const { body, ip } = ctx;
    limit(`owner-setup:${ip}`, 5, 15 * 60e3);
    if (ownerExists()) throw err(410, 'تم إعداد حساب المالك مسبقاً. لا يمكن إنشاء حساب مالك آخر', 'The owner account is already set up. Another owner cannot be created.');
    const expected = process.env.OWNER_SETUP_TOKEN;
    if (!expected) throw err(503, 'الإعداد الأولي غير مفعّل على الخادم', 'Initial setup is not enabled on the server.');
    const b = parse({ setupToken: v.str({ min: 1, max: 200, trim: false }), name: v.str({ min: 2, max: 80 }), email, password: strongPassword }, body);
    if (!safeEqual(sha256(b.setupToken), sha256(expected))) {
      logAuth(null, 'setup_failed', { ip, ua: ctx.ua });
      throw err(401, 'رمز الإعداد غير صحيح', 'Invalid setup token.');
    }
    const mail = normEmail(b.email);
    checkPasswordStrength(b.password, mail);
    if (q.get('SELECT 1 FROM users WHERE lower(email) = ?', mail)) throw err(409, 'هذا البريد مستخدم لحساب آخر في التطبيق. استخدم بريداً مخصصاً للمالك', 'This email belongs to another account. Use a dedicated owner email.');
    const secret = newTotpSecret();
    const setupId = issueToken('setup', { payload: { name: b.name, email: mail, pw: hashPassword(b.password), secret: encrypt(secret) }, ttlMs: 15 * 60e3, ip });
    const uri = otpauthUri(secret, mail);
    return { setupId, secret, otpauthUri: uri, qr: qrSvgDataUrl(uri) };
  });

  r.post('/api/owner/setup/finish', (ctx) => {
    const { body, ip, ua } = ctx;
    limit(`owner-setup-finish:${ip}`, 10, 15 * 60e3);
    const b = parse({ setupId: v.str({ min: 10, max: 100 }), code: v.str({ min: 6, max: 10 }) }, body);
    const t = findToken('setup', b.setupId);
    if (!t) throw err(400, 'انتهت جلسة الإعداد، ابدأ من جديد', 'Setup session expired, please start again.');
    const secret = decrypt(t.payload.secret);
    const counter = verifyTotp(secret, b.code);
    if (counter === null) { q.run('UPDATE owner_tokens SET attempts = attempts + 1 WHERE id = ?', t.id); throw err(400, 'رمز تطبيق المصادقة غير صحيح. تأكد من ضبط ساعة الجوال', 'Incorrect authenticator code. Make sure your phone clock is correct.'); }
    const codes = newRecoveryCodes();
    const result = tx(() => {
      if (ownerExists()) throw err(410, 'تم إعداد حساب المالك مسبقاً', 'Owner already set up.');
      if (!useToken(t.id)) throw err(400, 'تم استخدام جلسة الإعداد مسبقاً', 'Setup session already used.');
      const uid = Number(q.run("INSERT INTO users(role, name, phone, email, password_hash, status) VALUES ('super_admin', ?, ?, ?, ?, 'active')",
        t.payload.name, `owner-${randomToken(6)}`, t.payload.email, t.payload.pw).lastInsertRowid);
      q.run('INSERT INTO owner_auth(user_id, email, totp_secret_enc, totp_last_counter, recovery_hashes) VALUES (?,?,?,?,?)',
        uid, t.payload.email, t.payload.secret, counter, JSON.stringify(codes.map((c) => sha256(`rc:${normRecovery(c)}`))));
      // Any pre-existing (demo/bootstrap) super-admin accounts lose access: only the provisioned owner holds ownership.
      for (const old of q.all("SELECT id FROM users WHERE role = 'super_admin' AND id != ?", uid)) {
        q.run("UPDATE users SET status = 'suspended', token_version = token_version + 1 WHERE id = ?", old.id);
        revokeSessions(old.id, 'owner_provisioned');
      }
      audit({ id: uid, name: t.payload.name }, 'owner.provisioned', 'user', uid, { email: t.payload.email, ip });
      logAuth(uid, 'setup_completed', { ip, ua });
      return uid;
    });
    const o = owner();
    const token = startSession(o, ctx, 'setup');
    return { token, user: ownerUser(result), recoveryCodes: codes };
  });

  // ---------------- Login: step 1 password, step 2 MFA ----------------
  r.post('/api/owner/login', (ctx) => {
    const { body, ip, ua } = ctx;
    const b = parse({ email, password: v.str({ min: 1, max: 128, trim: false }) }, body);
    const mail = normEmail(b.email);
    limit(`owner-login-ip:${ip}`, 10, 15 * 60e3, 'محاولات كثيرة من هذه الشبكة، حاول بعد 15 دقيقة', 'Too many attempts from this network. Try again in 15 minutes.');
    limit(`owner-login-email:${mail}`, 10, 15 * 60e3, 'محاولات كثيرة لهذا الحساب، حاول بعد 15 دقيقة', 'Too many attempts for this account. Try again in 15 minutes.');
    const o = q.get("SELECT o.*, u.password_hash, u.status FROM owner_auth o JOIN users u ON u.id = o.user_id WHERE o.email = ?", mail);
    const generic = () => err(401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة', 'Incorrect email or password.');
    if (!o) { burnPasswordCheck(b.password); logAuth(null, 'login_failed', { ip, ua, email: mail.slice(0, 3) + '…' }); throw generic(); }
    assertNotLocked(o);
    if (o.status !== 'active') throw generic();
    if (!verifyPassword(b.password, o.password_hash)) { registerFailure(o, ctx, 'login_failed'); throw generic(); }
    if (needsRehash(o.password_hash)) q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), o.user_id);
    logAuth(o.user_id, 'password_ok', { ip, ua });
    return { mfaRequired: true, mfaToken: issueToken('mfa', { userId: o.user_id, ttlMs: 5 * 60e3, ip }) };
  });

  r.post('/api/owner/login/mfa', (ctx) => {
    const { body, ip, ua } = ctx;
    limit(`owner-mfa-ip:${ip}`, 10, 15 * 60e3);
    const b = parse({ mfaToken: v.str({ min: 10, max: 100 }), code: v.str({ min: 6, max: 20 }) }, body);
    const t = findToken('mfa', b.mfaToken);
    if (!t) throw err(401, 'انتهت مهلة التحقق، سجّل الدخول من جديد', 'Verification timed out, please sign in again.', { code: 'MFA_EXPIRED' });
    const o = owner();
    if (!o || o.user_id !== t.user_id) throw err(401, 'انتهت مهلة التحقق', 'Verification expired.');
    assertNotLocked(o);
    const method = checkSecondFactor(o, b.code);
    if (!method) {
      q.run('UPDATE owner_tokens SET attempts = attempts + 1 WHERE id = ?', t.id);
      if (t.attempts === 0) alertOwner('رمز تحقق ثنائي خاطئ بعد كلمة مرور صحيحة', 'أحدهم أدخل كلمة مرور المالك الصحيحة لكنه فشل في التحقق الثنائي. إن لم تكن أنت، غيّر كلمة المرور فوراً.', ctx);
      registerFailure(o, ctx, 'mfa_failed');
      throw err(401, 'رمز التحقق غير صحيح', 'Incorrect verification code.', { code: 'MFA_WRONG' });
    }
    if (!useToken(t.id)) throw err(401, 'انتهت مهلة التحقق', 'Verification expired.');
    const token = startSession(o, ctx, method);
    const left = JSON.parse(owner().recovery_hashes).length;
    if (method === 'recovery') alertOwner('تم الدخول باستخدام رمز استرداد', `تبقّى ${left} رموز استرداد. أنشئ رموزاً جديدة من صفحة الأمان.`, ctx);
    return { token, user: ownerUser(o.user_id), recoveryCodesLeft: left, usedRecovery: method === 'recovery' };
  });

  r.post('/api/owner/reauth', (ctx) => {
    requireOwner(ctx);
    const { user, body, ip, ua } = ctx;
    limit(`owner-reauth:${user.id}`, 5, 15 * 60e3);
    const b = parse({ password: v.str({ min: 1, max: 128, trim: false }), code: v.str({ min: 6, max: 20 }) }, body);
    const o = q.get('SELECT o.*, u.password_hash FROM owner_auth o JOIN users u ON u.id = o.user_id WHERE o.user_id = ?', user.id);
    if (!verifyPassword(b.password, o.password_hash) || !checkSecondFactor(o, b.code)) {
      logAuth(user.id, 'reauth_failed', { ip, ua });
      throw err(401, 'كلمة المرور أو رمز التحقق غير صحيح', 'Incorrect password or verification code.');
    }
    q.run("UPDATE sessions SET reauth_at = datetime('now') WHERE id = ?", user.session.id);
    logAuth(user.id, 'reauth', { ip, ua });
    return { ok: true };
  });

  // ---------------- Password recovery by email (still requires the second factor) ----------------
  r.post('/api/owner/recover', async (ctx) => {
    const { body, ip, ua } = ctx;
    const b = parse({ email }, body);
    limit(`owner-recover:${ip}`, 3, 3600e3);
    const mail = normEmail(b.email);
    const o = q.get('SELECT * FROM owner_auth WHERE email = ?', mail);
    if (o && mailConfigured()) {
      limit(`owner-recover-acct:${o.user_id}`, 3, 3600e3);
      const token = issueToken('reset', { userId: o.user_id, ttlMs: 30 * 60e3, ip });
      const link = `${publicUrl()}/admin/#/reset/${token}`;
      await sendMail({
        to: o.email,
        subject: 'زول فود — إعادة تعيين كلمة مرور المالك',
        text: `طلب أحدهم إعادة تعيين كلمة مرور حساب المالك.\n\nالرابط صالح 30 دقيقة ولمرة واحدة، وسيُطلب منك رمز تطبيق المصادقة أو رمز استرداد:\n${link}\n\nإذا لم تطلب ذلك فتجاهل هذه الرسالة؛ كلمة مرورك لم تتغير.\n\nA password reset was requested for the Tawseela owner account. The link is valid for 30 minutes and requires your authenticator code. If this wasn't you, ignore this email.`,
      });
      logAuth(o.user_id, 'recovery_requested', { ip, ua });
    } else if (o) logAuth(o.user_id, 'recovery_unavailable', { ip, ua });
    // Same answer whether or not the email exists (no account enumeration).
    return { ok: true, message: 'إذا كان البريد مسجلاً لحساب المالك فستصلك رسالة خلال دقائق', messageEn: 'If this email belongs to the owner account, a message will arrive within minutes.' };
  });

  r.post('/api/owner/reset', (ctx) => {
    const { body, ip, ua } = ctx;
    limit(`owner-reset:${ip}`, 10, 15 * 60e3);
    const b = parse({ token: v.str({ min: 10, max: 100 }), password: strongPassword, code: v.str({ min: 6, max: 20 }) }, body);
    const t = findToken('reset', b.token);
    if (!t) throw err(400, 'رابط إعادة التعيين غير صالح أو منتهي', 'The reset link is invalid or has expired.');
    const o = owner();
    checkPasswordStrength(b.password, o.email);
    if (!checkSecondFactor(o, b.code)) {
      q.run('UPDATE owner_tokens SET attempts = attempts + 1 WHERE id = ?', t.id);
      logAuth(o.user_id, 'reset_mfa_failed', { ip, ua });
      throw err(401, 'رمز التحقق غير صحيح', 'Incorrect verification code.');
    }
    if (!useToken(t.id)) throw err(400, 'تم استخدام الرابط مسبقاً', 'This link was already used.');
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), o.user_id);
    q.run('UPDATE owner_auth SET failed_count = 0, locked_until = NULL WHERE user_id = ?', o.user_id);
    revokeSessions(o.user_id, 'password_reset');
    logAuth(o.user_id, 'password_reset', { ip, ua });
    alertOwner('تم تغيير كلمة مرور المالك عبر الاسترداد بالبريد', 'تم إنهاء جميع الجلسات. إذا لم تكن أنت تواصل مع الدعم فوراً.', ctx);
    return { ok: true };
  });

  // ---------------- Security centre (owner only) ----------------
  // The WhatsApp sending number: its display name and review status straight from Meta.
  r.get('/api/owner/whatsapp-number', async (ctx) => {
    requireOwner(ctx);
    try { return { status: await numberStatus() }; } catch (e) { throw err(502, `تعذر قراءة حالة الرقم من Meta: ${e.message}`, `Could not read the number from Meta: ${e.message}`); }
  });
  // Request a new display name from Meta (when editing it in WhatsApp Manager does not go through).
  r.post('/api/owner/whatsapp-number/name', async (ctx) => {
    requireOwner(ctx);
    const name = String(ctx.body?.name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 3 || name.length > 60) throw err(400, 'الاسم من 3 إلى 60 حرفاً', 'Name must be 3–60 characters');
    limit(`wa-name:${ctx.user.id}`, 5, 60 * 60e3, 'محاولات كثيرة، حاول بعد ساعة', 'Too many attempts. Try again in an hour.');
    try { await requestDisplayName(name); } catch (e) { throw err(400, `رفضت Meta الطلب: ${e.message}`, `Meta refused: ${e.message}`); }
    audit(ctx.user.id, 'whatsapp.name_request', 'phone', null, { name });
    let status = null; try { status = await numberStatus(); } catch { /* shown next time */ }
    return { ok: true, status };
  });
  // Re-register the number so an approved new display name shows to customers. The PIN is not stored.
  r.post('/api/owner/whatsapp-number/register', async (ctx) => {
    requireOwner(ctx);
    const pin = String(ctx.body?.pin || '');
    if (!/^\d{6}$/.test(pin)) throw err(400, 'رمز الحماية 6 أرقام', 'The PIN is 6 digits');
    limit(`wa-register:${ctx.user.id}`, 5, 60 * 60e3, 'محاولات كثيرة، حاول بعد ساعة', 'Too many attempts. Try again in an hour.');
    try { await registerNumber(pin); } catch (e) { throw err(400, `رفضت Meta التسجيل: ${e.message}`, `Meta refused: ${e.message}`); }
    audit(ctx.user.id, 'whatsapp.register', 'phone', null, {});
    let status = null; try { status = await numberStatus(); } catch { /* shown next time */ }
    return { ok: true, status };
  });
  r.get('/api/owner/security', (ctx) => {
    requireOwner(ctx);
    const o = owner();
    const sessions = q.all(`SELECT s.id, s.user_id, s.kind, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, u.name, u.role
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.revoked_at IS NULL AND julianday(s.expires_at) > julianday('now')
        AND (julianday('now') - julianday(s.last_seen_at)) * 1440 < ? ORDER BY s.last_seen_at DESC`, sessionPolicy().idleMin)
      .map((s) => ({ ...s, device: deviceLabel(s.user_agent || ''), current: s.id === ctx.user.session.id, user_agent: undefined }));
    const events = q.all(`SELECT e.id, e.kind, e.ip, e.user_agent, e.details, e.created_at, u.name FROM auth_events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.user_id IS NULL OR u.role IN ('super_admin','staff') ORDER BY e.id DESC LIMIT 100`)
      .map((e) => ({ ...e, device: e.user_agent ? deviceLabel(e.user_agent) : '', user_agent: undefined, details: JSON.parse(e.details) }));
    return {
      email: o.email, recoveryCodesLeft: JSON.parse(o.recovery_hashes).length, sessions, events,
      config: { email: mailConfigured(), whatsapp: waConfigured(), passwordAlgorithm: hashAlgorithm(), ...sessionPolicy() },
    };
  });

  r.post('/api/owner/sessions/:id/revoke', (ctx) => {
    requireOwner(ctx);
    const s = q.get('SELECT id, user_id FROM sessions WHERE id = ?', Number(ctx.params.id));
    if (!s) throw err(404, 'الجلسة غير موجودة', 'Session not found');
    q.run("UPDATE sessions SET revoked_at = datetime('now'), revoke_reason = 'revoked_by_owner' WHERE id = ? AND revoked_at IS NULL", s.id);
    logAuth(s.user_id, 'session_revoked', { ip: ctx.ip, ua: ctx.ua, by: ctx.user.id, sessionId: s.id });
    audit(ctx.user, 'session.revoked', 'user', s.user_id, { sessionId: s.id });
    return { ok: true };
  });
  r.post('/api/owner/sessions/revoke-all', (ctx) => {
    requireOwner(ctx);
    const b = parse({ includeStaff: v.bool({ optional: true }) }, ctx.body);
    let n = revokeSessions(ctx.user.id, 'revoke_all', { exceptId: ctx.user.session.id });
    if (b.includeStaff) for (const s of q.all("SELECT id FROM users WHERE role = 'staff'")) n += revokeSessions(s.id, 'revoke_all_by_owner');
    logAuth(ctx.user.id, 'sessions_revoked_all', { ip: ctx.ip, ua: ctx.ua, count: n, includeStaff: !!b.includeStaff });
    audit(ctx.user, 'session.revoked_all', 'user', ctx.user.id, { count: n, includeStaff: !!b.includeStaff });
    return { revoked: n };
  });

  r.post('/api/owner/password', requireOwner, requireFreshAuth, (ctx) => {
    const b = parse({ next: strongPassword }, ctx.body);
    const o = owner();
    checkPasswordStrength(b.next, o.email);
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.next), o.user_id);
    revokeSessions(o.user_id, 'password_changed', { exceptId: ctx.user.session.id });
    logAuth(o.user_id, 'password_changed', { ip: ctx.ip, ua: ctx.ua });
    alertOwner('تم تغيير كلمة مرور المالك', 'تم إنهاء جميع الجلسات الأخرى.', ctx);
    return { ok: true };
  });

  r.post('/api/owner/recovery-codes', requireOwner, requireFreshAuth, (ctx) => {
    const codes = newRecoveryCodes();
    q.run('UPDATE owner_auth SET recovery_hashes = ? WHERE user_id = ?', JSON.stringify(codes.map((c) => sha256(`rc:${normRecovery(c)}`))), ctx.user.id);
    logAuth(ctx.user.id, 'recovery_codes_regenerated', { ip: ctx.ip, ua: ctx.ua });
    return { recoveryCodes: codes };
  });
}
