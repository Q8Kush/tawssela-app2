// Transactional email through Resend's HTTPS API (https://resend.com). Key stays on the server.
export const mailConfigured = () => !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

let testSink = null;
export function setTestMailSink(fn) {
  if (process.env.NODE_ENV !== 'test') throw new Error('test sink is only available in tests');
  testSink = fn;
}

/** attachments: [{ filename, content: Buffer }] (Resend allows up to 40 MB per email). */
export async function sendMail({ to, subject, text, html, attachments }) {
  if (testSink) { testSink({ to, subject, text, html, attachments }); return true; }
  if (!mailConfigured()) { console.warn('[mail] not configured — email not sent:', subject); return false; }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text, ...(html ? { html } : {}),
        ...(attachments?.length ? { attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') })) } : {}) }),
      signal: AbortSignal.timeout(attachments?.length ? 120000 : 15000),
    });
    if (!res.ok) { console.error('[mail] send failed', res.status, (await res.text()).slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('[mail] network error', e.message); return false; }
}
