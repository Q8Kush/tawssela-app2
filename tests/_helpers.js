// Shared test helpers: environment for security features, owner provisioning (setup + MFA), WhatsApp OTP capture.
process.env.NODE_ENV = 'test';
process.env.OWNER_SETUP_TOKEN ||= 'test-owner-setup-token-0123456789';
process.env.WHATSAPP_ACCESS_TOKEN ||= 'test-token';
process.env.WHATSAPP_PHONE_NUMBER_ID ||= '1234567890';
process.env.WHATSAPP_TEMPLATE_NAME ||= 'tawseela_otp';
process.env.WHATSAPP_APP_SECRET ||= 'test-app-secret';
process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ||= 'test-verify-token';

export const OWNER = { name: 'مالك توصيلة', email: 'owner@example.com', password: 'Khartoum#Secure2026!' };
export const sent = []; // captured WhatsApp payloads
export const mails = []; // captured emails

export async function installSinks() {
  const { setTestTransport } = await import('../server/lib/whatsapp.js');
  const { setTestMailSink } = await import('../server/lib/mailer.js');
  let n = 0;
  setTestTransport((payload) => {
    sent.push(payload);
    if (payload.to.endsWith('0000000')) return { ok: false, ar: 'هذا الرقم غير مسجل في واتساب', en: 'Not on WhatsApp', raw: '131026' };
    return { ok: true, messageId: `wamid.TEST${++n}` };
  });
  setTestMailSink((m) => mails.push(m));
}
export const lastCodeFor = (waNumber) => [...sent].reverse().find((p) => p.to === waNumber)?.template?.components[0].parameters[0].text;

/** Provision the owner through the real setup flow; returns { token, secret, recoveryCodes }. */
export async function provisionOwner(api) {
  const { totpCode, totpCounter } = await import('../server/lib/security.js');
  const s = await api('POST', '/api/owner/setup/start', { body: { setupToken: process.env.OWNER_SETUP_TOKEN, ...OWNER } });
  if (s.status !== 200) throw new Error(JSON.stringify(s.data));
  const f = await api('POST', '/api/owner/setup/finish', { body: { setupId: s.data.setupId, code: totpCode(s.data.secret, totpCounter()) } });
  if (f.status !== 200) throw new Error(JSON.stringify(f.data));
  return { token: f.data.token, secret: s.data.secret, recoveryCodes: f.data.recoveryCodes };
}

/** Run the WhatsApp OTP flow for a phone and return the verification token. */
export async function verifyPhone(api, phone, role) {
  (await import('../server/lib/security.js')).resetLimits(); // per-IP OTP limits would otherwise trip in a fast test run
  const s = await api('POST', '/api/auth/otp/send', { body: { phone, role } });
  if (s.status !== 200) throw new Error(JSON.stringify(s.data));
  const { toWhatsAppNumber } = await import('../server/lib/whatsapp.js');
  const v = await api('POST', '/api/auth/otp/verify', { body: { phone, role, code: lastCodeFor(toWhatsAppNumber(phone)) } });
  if (v.status !== 200) throw new Error(JSON.stringify(v.data));
  return v.data.verificationToken;
}
