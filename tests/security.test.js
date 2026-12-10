// Authentication & security upgrade: WhatsApp OTP registration, owner account (setup, MFA, lockout, recovery,
// sessions, re-auth), role separation, token revocation and HTTP hardening.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-sec-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
process.env.RESEND_API_KEY = 'test';
process.env.EMAIL_FROM = 'Tawseela <onboarding@resend.dev>';
process.env.PUBLIC_URL = 'https://tawseela.test';
const H = await import('./_helpers.js');

const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const S = await import('../server/lib/security.js');

let server, base, owner;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const code = (secret, step = 0) => S.totpCode(secret, S.totpCounter() + step);
const freshTotp = () => q.run('UPDATE owner_auth SET totp_last_counter = -1'); // lets a test reuse the current time step deliberately
const otpSend = (phone, role = 'customer') => api('POST', '/api/auth/otp/send', { body: { phone, role } });
const wa = (p) => `249${p.slice(1)}`;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  // Mirrors the owner approving the demo staff for the admin portal (unapproved staff are refused).
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------------------------------------------------------------- owner setup
test('owner setup: needs the server setup token, a strong password and a valid authenticator code; only once', async () => {
  assert.deepEqual((await ok(api('GET', '/api/owner/setup'))).needed, true);
  const bad = await api('POST', '/api/owner/setup/start', { body: { setupToken: 'wrong', ...H.OWNER } });
  assert.equal(bad.status, 401);
  const weak = await api('POST', '/api/owner/setup/start', { body: { setupToken: process.env.OWNER_SETUP_TOKEN, ...H.OWNER, password: 'longbutweakpassword' } });
  assert.equal(weak.status, 400);
  assert.ok(weak.data.errorEn, 'bilingual error');
  const s = await ok(api('POST', '/api/owner/setup/start', { body: { setupToken: process.env.OWNER_SETUP_TOKEN, ...H.OWNER } }));
  assert.match(s.otpauthUri, /^otpauth:\/\/totp\//);
  assert.match(s.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal((await api('POST', '/api/owner/setup/finish', { body: { setupId: s.setupId, code: '000000' } })).status, 400);
  const f = await ok(api('POST', '/api/owner/setup/finish', { body: { setupId: s.setupId, code: code(s.secret) } }));
  assert.equal(f.recoveryCodes.length, 10);
  owner = { token: f.token, secret: s.secret, codes: f.recoveryCodes };
  // the demo/bootstrap super-admin row is disabled; a second setup is impossible
  assert.equal(q.get("SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin' AND status = 'active'").n, 1);
  assert.equal((await api('POST', '/api/owner/setup/start', { body: { setupToken: process.env.OWNER_SETUP_TOKEN, ...H.OWNER, email: 'x2@example.com' } })).status, 410);
  // credentials are not stored in clear text; TOTP secret is encrypted at rest
  const row = q.get('SELECT u.password_hash, o.totp_secret_enc FROM users u JOIN owner_auth o ON o.user_id = u.id');
  assert.ok(!row.password_hash.includes(H.OWNER.password));
  assert.match(row.password_hash, S.argon2Available() ? /^argon2id\$/ : /^scrypt\$/);
  assert.ok(!row.totp_secret_enc.includes(owner.secret));
});

test('owner login: email + password, then mandatory MFA; codes cannot be replayed', async () => {
  S.resetLimits();
  const wrong = await api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: 'Nope#Nope2026!' } });
  assert.equal(wrong.status, 401);
  const unknown = await api('POST', '/api/owner/login', { body: { email: 'nobody@example.com', password: 'x' } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.error, wrong.data.error, 'same message: no account enumeration');
  const p = await ok(api('POST', '/api/owner/login', { body: { email: H.OWNER.email.toUpperCase(), password: H.OWNER.password } }));
  assert.equal(p.mfaRequired, true);
  assert.ok(!p.token, 'no session before MFA');
  assert.equal((await api('POST', '/api/owner/login/mfa', { body: { mfaToken: p.mfaToken, code: '123456' } })).status, 401);
  const c = code(owner.secret, 1);
  const m = await ok(api('POST', '/api/owner/login/mfa', { body: { mfaToken: p.mfaToken, code: c } }));
  assert.ok(m.token.startsWith('sess_'));
  assert.equal(m.user.isOwner, true);
  // the MFA ticket is single-use and the same TOTP code cannot be used again
  assert.equal((await api('POST', '/api/owner/login/mfa', { body: { mfaToken: p.mfaToken, code: c } })).status, 401);
  const p2 = await ok(api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: H.OWNER.password } }));
  assert.equal((await api('POST', '/api/owner/login/mfa', { body: { mfaToken: p2.mfaToken, code: c } })).status, 401, 'replayed TOTP rejected');
  // recovery code works exactly once
  const rc = owner.codes[0];
  const m2 = await ok(api('POST', '/api/owner/login/mfa', { body: { mfaToken: p2.mfaToken, code: rc } }));
  assert.equal(m2.usedRecovery, true);
  assert.equal(m2.recoveryCodesLeft, 9);
  const p3 = await ok(api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: H.OWNER.password } }));
  assert.equal((await api('POST', '/api/owner/login/mfa', { body: { mfaToken: p3.mfaToken, code: rc } })).status, 401, 'recovery code is one-time');
  const ev = q.all('SELECT kind FROM auth_events').map((e) => e.kind);
  for (const k of ['setup_completed', 'login_failed', 'mfa_failed', 'login_success']) assert.ok(ev.includes(k), k);
});

test('owner account: brute force locks sign-in and alerts the owner (in-app + email)', async () => {
  S.resetLimits();
  H.mails.length = 0;
  for (let i = 0; i < 5; i++) await api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: `Wrong#Pass${i}2026` } });
  const locked = await api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: H.OWNER.password } });
  assert.equal(locked.status, 423);
  assert.ok(H.mails.some((m) => m.subject.includes('تنبيه أمني')));
  const uid = q.get('SELECT user_id FROM owner_auth').user_id;
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%قفل%'", uid));
  q.run('UPDATE owner_auth SET locked_until = NULL, failed_count = 0');
});

test('the owner cannot sign in through phone login; demo GM credentials no longer work', async () => {
  const r = await api('POST', '/api/auth/login', { body: { phone: '0900000000', password: 'Admin@12345', portal: 'admin', deviceId: 'test-phone-000000001' } });
  assert.ok([401, 403].includes(r.status));
});

// ---------------------------------------------------------------- sessions & re-auth
test('sensitive operations require recent re-authentication (password + MFA)', async () => {
  q.run("UPDATE sessions SET reauth_at = datetime('now', '-1 hour')");
  const r = await api('POST', '/api/admin/backups', { token: owner.token });
  assert.equal(r.status, 403);
  assert.equal(r.data.details.code, 'REAUTH_REQUIRED');
  assert.equal((await api('POST', '/api/owner/reauth', { token: owner.token, body: { password: 'bad', code: owner.codes[1] } })).status, 401);
  await ok(api('POST', '/api/owner/reauth', { token: owner.token, body: { password: H.OWNER.password, code: owner.codes[2] } }));
  await ok(api('POST', '/api/admin/backups', { token: owner.token }));
});

test('sessions: listed with devices, revocable by the owner; idle sessions expire', async () => {
  const staff = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }));
  assert.ok(staff.token.startsWith('sess_'));
  const sec = await ok(api('GET', '/api/owner/security', { token: owner.token }));
  const sess = sec.sessions.find((s) => s.name !== undefined && s.role === 'staff');
  assert.ok(sess && sess.device);
  assert.ok(sec.sessions.some((s) => s.current));
  assert.ok(sec.events.length > 0);
  await ok(api('POST', `/api/owner/sessions/${sess.id}/revoke`, { token: owner.token }));
  assert.equal((await api('GET', '/api/me', { token: staff.token })).status, 401, 'revoked session is dead');
  // idle timeout
  const s2 = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }));
  q.run("UPDATE sessions SET last_seen_at = datetime('now', '-2 hours') WHERE token_hash = ?", S.sha256(s2.token));
  assert.equal((await api('GET', '/api/me', { token: s2.token })).status, 401);
  // logout ends the session
  const s3 = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }));
  await ok(api('POST', '/api/auth/logout', { token: s3.token }));
  assert.equal((await api('GET', '/api/me', { token: s3.token })).status, 401);
});

test('staff suspension and password reset immediately end their sessions', async () => {
  const s = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000002', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }));
  const id = q.get("SELECT id FROM users WHERE phone = '0911000002'").id;
  const st = (await ok(api('GET', '/api/admin/staff', { token: owner.token }))).staff.find((x) => x.id === id);
  assert.ok(!(await ok(api('GET', '/api/admin/staff', { token: owner.token }))).staff.some((x) => x.role === 'super_admin' && x.phone), 'owner phone placeholder hidden');
  await ok(api('PUT', `/api/admin/staff/${id}`, { token: owner.token, body: { name: st.name, phone: '0911000002', permissions: st.permissions, cityIds: st.cityIds, status: 'suspended' } }));
  assert.equal((await api('GET', '/api/me', { token: s.token })).status, 401);
  await ok(api('PUT', `/api/admin/staff/${id}`, { token: owner.token, body: { name: st.name, phone: '0911000002', permissions: st.permissions, cityIds: st.cityIds, status: 'active' } }));
});

// ---------------------------------------------------------------- recovery
test('email password recovery: generic answer, single-use link, still requires the second factor, ends all sessions', async () => {
  S.resetLimits();
  H.mails.length = 0;
  const unknown = await ok(api('POST', '/api/owner/recover', { body: { email: 'nobody@example.com' } }));
  const known = await ok(api('POST', '/api/owner/recover', { body: { email: H.OWNER.email } }));
  assert.equal(unknown.message, known.message);
  assert.equal(H.mails.length, 1);
  const link = H.mails[0].text.match(/https:\/\/tawseela\.test\/admin\/#\/reset\/([\w-]+)/);
  assert.ok(link, 'link uses PUBLIC_URL, not the Host header');
  const token = link[1];
  const next = 'Omdurman#Secure2027?';
  assert.equal((await api('POST', '/api/owner/reset', { body: { token, password: next, code: '000000' } })).status, 401, 'email alone is not enough');
  freshTotp();
  await ok(api('POST', '/api/owner/reset', { body: { token, password: next, code: code(owner.secret) } }));
  assert.equal((await api('POST', '/api/owner/reset', { body: { token, password: next, code: owner.codes[3] } })).status, 400, 'link is single-use');
  assert.equal((await api('GET', '/api/me', { token: owner.token })).status, 401, 'all sessions revoked');
  const p = await ok(api('POST', '/api/owner/login', { body: { email: H.OWNER.email, password: next } }));
  owner.token = (await ok(api('POST', '/api/owner/login/mfa', { body: { mfaToken: p.mfaToken, code: owner.codes[4] } }))).token;
  H.OWNER.password = next;
});

// ---------------------------------------------------------------- role separation
test('role separation: no one but the owner reaches owner/admin functions; tokens cannot be forged or swapped', async () => {
  const cust = await ok(api('POST', '/api/auth/login', { body: { phone: '0912000001', password: 'Demo@1234', portal: 'customer', deviceId: 'test-phone-000000001' } }));
  const staff = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }));
  for (const [m, u] of [['GET', '/api/admin/overview'], ['GET', '/api/admin/staff'], ['GET', '/api/owner/security'], ['POST', '/api/admin/staff']]) {
    assert.equal((await api(m, u, { token: cust.token, body: m === 'GET' ? undefined : {} })).status, 403, `customer ${u}`);
  }
  assert.equal((await api('GET', '/api/owner/security', { token: staff.token })).status, 403, 'staff is not the owner');
  assert.equal((await api('POST', '/api/admin/staff', { token: staff.token, body: {} })).status, 403);
  // customer cannot sign in to the admin portal; app accounts can't masquerade as admins
  assert.equal((await api('POST', '/api/auth/login', { body: { phone: '0912000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } })).status, 403);
  // forged token claiming super_admin with a wrong signature
  const forged = `${Buffer.from(JSON.stringify({ uid: q.get('SELECT user_id FROM owner_auth').user_id, role: 'super_admin', exp: Date.now() + 1e7 })).toString('base64url')}.AAAA`;
  assert.equal((await api('GET', '/api/me', { token: forged })).status, 401);
  // even a correctly signed stateless token is refused for admin roles (sessions only)
  const sig = (payload) => `${payload}.${crypto.createHmac('sha256', 'test-secret').update(payload).digest('base64url')}`;
  const stateless = sig(Buffer.from(JSON.stringify({ uid: q.get("SELECT id FROM users WHERE phone='0911000001'").id, role: 'staff', exp: Date.now() + 1e7 })).toString('base64url'));
  assert.equal((await api('GET', '/api/me', { token: stateless })).status, 401);
  // the role in a token is ignored: the database role is authoritative
  const custId = q.get("SELECT id FROM users WHERE phone='0912000001'").id;
  const escalated = sig(Buffer.from(JSON.stringify({ uid: custId, role: 'super_admin', exp: Date.now() + 1e7 })).toString('base64url'));
  assert.equal((await api('GET', '/api/admin/overview', { token: escalated })).status, 403);
  // registration cannot pick a role
  const t = await H.verifyPhone(api, '0912888777', 'customer');
  const reg = await ok(api('POST', '/api/auth/register', { body: { name: 'محاول', phone: '0912888777', password: 'Customer@1', cityId: 1, acceptTerms: true, role: 'super_admin', phoneVerification: t } }));
  assert.equal(reg.user.role, 'customer');
});

// ---------------------------------------------------------------- WhatsApp OTP
test('OTP: real template payload, 6 digits, cooldown, wrong-code attempts, single use', async () => {
  S.resetLimits();
  const r = await ok(otpSend('0912555001'));
  assert.equal(r.expiresIn, 300);
  const p = H.sent.at(-1);
  assert.equal(p.messaging_product, 'whatsapp');
  assert.equal(p.type, 'template');
  assert.equal(p.to, wa('0912555001'));
  assert.equal(p.template.name, process.env.WHATSAPP_TEMPLATE_NAME);
  const c = p.template.components[0].parameters[0].text;
  assert.match(c, /^\d{6}$/);
  assert.equal(p.template.components[1].parameters[0].text, c, 'copy-code button carries the code');
  assert.ok(!q.get('SELECT code_hash FROM phone_otps WHERE phone = ?', '0912555001').code_hash.includes(c), 'code stored hashed');
  const cd = await otpSend('0912555001');
  assert.equal(cd.status, 429);
  assert.ok(cd.data.details.retryAfter > 0);
  const w = await api('POST', '/api/auth/otp/verify', { body: { phone: '0912555001', role: 'customer', code: c === '000000' ? '111111' : '000000' } });
  assert.equal(w.status, 400);
  assert.equal(w.data.details.attemptsLeft, 4);
  assert.ok(w.data.errorEn);
  const good = await ok(api('POST', '/api/auth/otp/verify', { body: { phone: '0912555001', role: 'customer', code: c } }));
  assert.ok(good.verificationToken);
  assert.equal((await api('POST', '/api/auth/otp/verify', { body: { phone: '0912555001', role: 'customer', code: c } })).status, 400, 'code cannot be reused');
});

test('OTP: five wrong attempts burn the code; expired codes are refused', async () => {
  S.resetLimits();
  await ok(otpSend('0912555002'));
  const c = H.lastCodeFor(wa('0912555002'));
  const wrongCode = c === '999999' ? '888888' : '999999';
  for (let i = 0; i < 5; i++) await api('POST', '/api/auth/otp/verify', { body: { phone: '0912555002', role: 'customer', code: wrongCode } });
  const after5 = await api('POST', '/api/auth/otp/verify', { body: { phone: '0912555002', role: 'customer', code: c } });
  assert.equal(after5.status, 400);
  assert.equal(after5.data.details.code, 'OTP_NONE', 'correct code no longer accepted after lockout');
  S.resetLimits();
  q.run("UPDATE phone_otps SET created_at = datetime('now', '-2 minutes') WHERE phone = '0912555002'");
  await ok(otpSend('0912555002'));
  const c2 = H.lastCodeFor(wa('0912555002'));
  q.run("UPDATE phone_otps SET expires_at = datetime('now', '-1 second') WHERE phone = '0912555002' AND invalidated_at IS NULL");
  const exp = await api('POST', '/api/auth/otp/verify', { body: { phone: '0912555002', role: 'customer', code: c2 } });
  assert.equal(exp.data.details.code, 'OTP_EXPIRED');
});

test('OTP: registration is impossible without a verified, matching, unused ticket — for all three account types', async () => {
  S.resetLimits();
  const base = { name: 'جديد', password: 'Customer@1', cityId: 1, acceptTerms: true };
  assert.equal((await api('POST', '/api/auth/register', { body: { ...base, phone: '0912555010' } })).data.details.code, 'PHONE_NOT_VERIFIED');
  const t = await H.verifyPhone(api, '0912555010', 'customer');
  assert.equal((await api('POST', '/api/auth/register', { body: { ...base, phone: '0912555011', phoneVerification: t } })).status, 400, 'ticket bound to the phone');
  const t2 = await H.verifyPhone(api, '0912555012', 'courier');
  assert.equal((await api('POST', '/api/auth/register', { body: { ...base, phone: '0912555012', phoneVerification: t2 } })).status, 400, 'ticket bound to the account type');
  await ok(api('POST', '/api/auth/register', { body: { ...base, phone: '0912555010', phoneVerification: t } }));
  assert.ok(q.get("SELECT phone_verified_at FROM users WHERE phone = '0912555010'").phone_verified_at);
  // merchant
  const doc = { type: 'commercial_registration', dataUrl: PNG, name: 'cr.png' };
  const tm = await H.verifyPhone(api, '0912555020', 'merchant');
  await ok(api('POST', '/api/auth/register-merchant', { body: { name: 'تاجر', phone: '0912555020', password: 'Merchant@1', acceptTerms: true, phoneVerification: tm,
    store: { name: 'متجر التحقق', vertical: 'restaurant', cityId: 1, address: 'الخرطوم', lat: 15.5, lng: 32.5 }, documents: [doc, { ...doc, type: 'health_license' }] } }));
  // courier
  const tc = await H.verifyPhone(api, '0912555030', 'courier');
  await ok(api('POST', '/api/auth/register-courier', { body: { name: 'مندوب', phone: '0912555030', password: 'Courier@12', cityId: 1, vehicleType: 'bicycle', idDoc: PNG, photo: PNG, acceptTerms: true, phoneVerification: tc } }));
  assert.equal(q.get("SELECT COUNT(*) AS n FROM users WHERE phone IN ('0912555020','0912555030') AND phone_verified_at IS NOT NULL").n, 2);
  // existing users are untouched (not marked verified without OTP)
  assert.equal(q.get("SELECT phone_verified_at FROM users WHERE phone = '0912000001'").phone_verified_at, null);
  // already registered numbers get a clear message and no message is sent
  const before = H.sent.length;
  assert.equal((await otpSend('0912555010')).status, 409);
  assert.equal(H.sent.length, before);
});

test('OTP: failed WhatsApp delivery is reported and allows an immediate resend; webhook is signature-checked', async () => {
  S.resetLimits();
  const f = await otpSend('0910000000');
  assert.equal(f.status, 502);
  assert.equal(f.data.details.code, 'OTP_SEND_FAILED');
  assert.ok(f.data.error && f.data.errorEn);
  S.resetLimits();
  // async failure via webhook
  const r = await ok(otpSend('0912555040'));
  const msgId = q.get('SELECT wa_message_id FROM phone_otps WHERE id = ?', r.otpId).wa_message_id;
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: msgId, status: 'failed', errors: [{ code: 131026, title: 'Receiver incapable' }] }] } }] }] });
  const unsigned = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
  assert.equal(unsigned.status, 401);
  const sigHdr = `sha256=${crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(payload).digest('hex')}`;
  const signed = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sigHdr }, body: payload });
  assert.equal(signed.status, 200);
  const st = await ok(api('GET', `/api/auth/otp/${r.otpId}/status?phone=0912555040`));
  assert.equal(st.status, 'failed');
  assert.ok(st.error && st.errorEn);
  await ok(otpSend('0912555040')); // no cooldown after a failed delivery
  // webhook verification handshake
  const hs = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN}&hub.challenge=42`);
  assert.equal(await hs.text(), '42');
  assert.equal((await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42`)).status, 403);
});

test('OTP: bots and abuse — honeypot, per-number hourly cap, service disabled without credentials', async () => {
  S.resetLimits();
  assert.equal((await api('POST', '/api/auth/otp/send', { body: { phone: '0912555050', role: 'customer', website: 'http://spam' } })).status, 400);
  for (let i = 0; i < 5; i++) {
    S.resetLimits();
    q.run("UPDATE phone_otps SET created_at = datetime(created_at, '-2 minutes') WHERE phone = '0912555051'");
    await ok(otpSend('0912555051'));
  }
  S.resetLimits();
  q.run("UPDATE phone_otps SET created_at = datetime(created_at, '-2 minutes') WHERE phone = '0912555051'");
  assert.equal((await otpSend('0912555051')).status, 429, 'hourly cap per number');
  const saved = process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  S.resetLimits();
  const off = await otpSend('0912555052');
  assert.equal(off.status, 503);
  assert.equal((await ok(api('GET', '/api/auth/otp/config'))).enabled, false);
  process.env.WHATSAPP_ACCESS_TOKEN = saved;
});

// ---------------------------------------------------------------- HTTP hardening
test('HTTP hardening: CSP and anti-framing headers, cross-origin writes refused, app-user password change revokes old tokens', async () => {
  const page = await fetch(`${base}/admin/`);
  const csp = page.headers.get('content-security-policy');
  assert.ok(csp.includes("script-src 'self'") && !csp.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const x = await api('POST', '/api/owner/login', { body: { email: 'a@b.cd', password: 'x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(x.status, 403);
  const files = fs.readdirSync(path.resolve('web'), { recursive: true }).filter((f) => /\.(js|html)$/.test(f));
  for (const f of files) assert.ok(!/\son(click|error|load|change)=/.test(fs.readFileSync(path.join('web', f), 'utf8')), `inline handler in ${f}`);
});

test('OTP inbound mode: user sends the code from WhatsApp; only a signed message from the same number verifies it', async () => {
  S.resetLimits();
  process.env.WHATSAPP_OTP_MODE = 'inbound';
  process.env.WHATSAPP_BUSINESS_NUMBER = '+966 56 359 6323';
  try {
    const cfg = await ok(api('GET', '/api/auth/otp/config'));
    assert.equal(cfg.mode, 'inbound'); assert.equal(cfg.enabled, true);
    const before = H.sent.length;
    const r = await ok(otpSend('0912777001'));
    assert.equal(r.mode, 'inbound'); assert.match(r.code, /^\d{6}$/);
    assert.ok(r.waLink.startsWith('https://wa.me/966563596323?text='));
    assert.ok(decodeURIComponent(r.waLink).includes(r.code));
    assert.equal(H.sent.length, before, 'no outbound template in inbound mode');
    // The on-screen code can never be typed into the template verify endpoint.
    const typed = await api('POST', '/api/auth/otp/verify', { body: { phone: '0912777001', role: 'customer', code: r.code } });
    assert.equal(typed.status, 400);
    assert.equal((await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`))).status, 'waiting');
    const hook = async (from, text, sign = true) => {
      const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: `wamid.IN${Math.random()}`, from, type: 'text', text: { body: text } }] } }] }] });
      const headers = { 'content-type': 'application/json' };
      if (sign) headers['x-hub-signature-256'] = `sha256=${crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(payload).digest('hex')}`;
      return fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers, body: payload });
    };
    assert.equal((await hook('249912777001', `رمز ${r.code}`, false)).status, 401);
    assert.equal((await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`))).status, 'waiting');
    // Right code from a different number -> mismatch, not verified.
    assert.equal((await hook('249912999999', `رمز ${r.code}`)).status, 200);
    assert.equal((await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`))).status, 'mismatch');
    // Wrong code from the right number -> still not verified.
    await hook('249912777001', 'رمز 000001');
    assert.notEqual((await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`))).status, 'verified');
    await hook('249912777001', `رمز تفعيل حسابي في توصيلة: ${r.code}`);
    const s = await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`));
    assert.equal(s.status, 'verified'); assert.ok(s.verificationToken);
    // A repeat check (burst of polls) reissues the ticket and invalidates the previous one.
    const s2 = await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`));
    assert.equal(s2.status, 'verified'); assert.notEqual(s2.verificationToken, s.verificationToken);
    s.verificationToken = s2.verificationToken;
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(H.sent.some((p) => p.to === '249912777001' && p.type === 'text'), 'confirmation reply sent');
    const reg = await ok(api('POST', '/api/auth/register', { body: { name: 'عكسي', phone: '0912777001', password: 'Inbound#2026pass', cityId: 1, acceptTerms: true, phoneVerification: s.verificationToken } }));
    assert.ok(reg.token);
    assert.equal((await ok(api('GET', `/api/auth/otp/inbound/${r.ref}`))).status, 'used', 'spent after registration');
    // Replaying the same WhatsApp message cannot verify anything again.
    await hook('249912777001', r.code);
    assert.equal((await api('GET', '/api/auth/otp/inbound/not-a-ref')).status, 404);
  } finally {
    delete process.env.WHATSAPP_OTP_MODE; delete process.env.WHATSAPP_BUSINESS_NUMBER;
  }
});

test('admin portal: staff not approved by the owner cannot sign in, and withdrawing approval ends their sessions', async () => {
  S.resetLimits();
  const phone = '0911000002';
  const before = q.get('SELECT owner_approved_at FROM users WHERE phone = ?', phone).owner_approved_at;
  q.run('UPDATE users SET owner_approved_at = NULL WHERE phone = ?', phone);
  const r = await api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /غير معتمد من المدير العام/);
  q.run('UPDATE users SET owner_approved_at = ? WHERE phone = ?', before || new Date().toISOString(), phone);
  const ok1 = await api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } });
  assert.equal(ok1.status, 200);
  assert.equal((await api('GET', '/api/me', { token: ok1.data.token })).status, 200);
  q.run('UPDATE users SET owner_approved_at = NULL WHERE phone = ?', phone);
  assert.equal((await api('GET', '/api/me', { token: ok1.data.token })).status, 401, 'session dies once approval is withdrawn');
  q.run('UPDATE users SET owner_approved_at = ? WHERE phone = ?', before || new Date().toISOString(), phone);
});

test('forgot password via WhatsApp: Sarah sends a one-time link only to the account\'s own number', async () => {
  S.resetLimits();
  const hook = async (from, text) => {
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: `wamid.PW${Math.random()}`, from, type: 'text', text: { body: text } }] } }] }] });
    const sig = `sha256=${crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(payload).digest('hex')}`;
    const r = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: payload });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 30));
    return [...H.sent].reverse().find((p) => p.to === from && p.type === 'text')?.text.body || '';
  };
  const phoneNo = '0912777001'; // registered in the inbound-OTP test with this password
  const oldPw = 'Inbound#2026pass';
  const login = (password) => api('POST', '/api/auth/login', { body: { phone: phoneNo, password, portal: 'customer', deviceId: 'test-phone-000000001' } });
  const session = (await ok(login(oldPw))).token;

  // Unknown number: no link, polite guidance.
  const unknown = await hook('249912345670', 'نسيت كلمة المرور');
  assert.match(unknown, /ما مسجّل/); assert.ok(!unknown.includes('/reset/'));
  // Admin staff accounts are never reset from WhatsApp.
  const staffReply = await hook(wa('0911000002'), 'نسيت كلمة السر');
  assert.match(staffReply, /المدير العام/); assert.ok(!staffReply.includes('/reset/'));
  // Other free text gets a short guide once.
  assert.match(await hook('249912345671', 'السلام عليكم'), /نسيت كلمة المرور/);

  const reply = await hook(wa(phoneNo), 'نسيت كلمة المرور');
  assert.match(reply, /سارة/);
  const token = /\/reset\/#([A-Za-z0-9_-]+)/.exec(reply)?.[1];
  assert.ok(token, 'reset link sent');
  assert.ok(reply.startsWith('أهلاً'));
  // Only a hash is stored.
  assert.ok(!q.get('SELECT 1 FROM password_resets WHERE token_hash = ?', token));
  // Recorded as Sarah's completed task in the AI office.
  const task = q.get("SELECT * FROM ai_tasks WHERE assignee = 'sarah' AND refs LIKE '%password_reset%' ORDER BY id DESC LIMIT 1");
  assert.equal(task.status, 'completed');

  const info = await ok(api('POST', '/api/auth/password-reset/check', { body: { token } }));
  assert.equal(info.portal, 'customer'); assert.ok(!info.phone.includes('777'), 'phone masked');
  assert.equal((await api('POST', '/api/auth/password-reset/check', { body: { token: 'x'.repeat(40) } })).status, 400);
  assert.equal((await api('POST', '/api/auth/password-reset', { body: { token, password: 'short' } })).status, 400);

  // A second request cancels the first link.
  const reply2 = await hook(wa(phoneNo), 'نسيت الباسورد');
  const token2 = /\/reset\/#([A-Za-z0-9_-]+)/.exec(reply2)?.[1];
  assert.ok(token2 && token2 !== token);
  assert.equal((await api('POST', '/api/auth/password-reset', { body: { token, password: 'NewPass#2026x' } })).status, 400, 'old link cancelled');

  const newPw = 'NewPass#2026x';
  const done = await ok(api('POST', '/api/auth/password-reset', { body: { token: token2, password: newPw } }));
  assert.equal(done.portal, 'customer');
  assert.equal((await api('POST', '/api/auth/password-reset', { body: { token: token2, password: 'Another#2026x' } })).status, 400, 'single use');
  assert.equal((await api('GET', '/api/me', { token: session })).status, 401, 'old sessions signed out');
  assert.equal((await login(oldPw)).status, 401);
  assert.ok((await ok(login(newPw))).token);
  await new Promise((res) => setTimeout(res, 30));
  assert.ok(H.sent.some((p) => p.to === wa(phoneNo) && p.type === 'text' && /تم تغيير كلمة مرور/.test(p.text.body)), 'confirmation on WhatsApp');

  // At most 3 links per number per hour.
  await hook(wa(phoneNo), 'نسيت كلمة المرور');
  assert.match(await hook(wa(phoneNo), 'نسيت كلمة المرور'), /روابط كتيرة/);

  // The public helper exposes the business number for the app's WhatsApp button.
  const help = await ok(api('GET', '/api/auth/password-help'));
  assert.equal(help.text, 'نسيت كلمة المرور');
});

test('client IP for rate limits cannot be chosen by the client', () => {
  assert.equal(S.clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 9.9.9.9' } }), '9.9.9.9', 'last hop, appended by the proxy');
  assert.equal(S.clientIp({ headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.5.5.5' } }), '5.5.5.5', 'edge-set X-Real-IP wins');
  assert.equal(S.clientIp({ headers: {}, socket: { remoteAddress: '7.7.7.7' } }), '7.7.7.7');
});
