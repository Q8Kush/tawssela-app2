// Authentication activity log + owner security alerts (in-app notification and email).
import { q } from '../db.js';
import { notify } from './events.js';
import { sendMail, mailConfigured } from './mailer.js';
import { deviceLabel } from './security.js';

export function logAuth(userId, kind, { ip = null, ua = null, ...details } = {}) {
  q.run('INSERT INTO auth_events(user_id, kind, ip, user_agent, details) VALUES (?,?,?,?,?)', userId ?? null, kind, ip, ua, JSON.stringify(details));
}

/** Alert the platform owner about a security-relevant event (always in-app; by email when configured). */
export function alertOwner(title, body, { ip, ua } = {}) {
  const owner = q.get("SELECT o.user_id, o.email FROM owner_auth o JOIN users u ON u.id = o.user_id WHERE u.status = 'active'");
  if (!owner) return;
  const where = [ip && `IP: ${ip}`, ua && `الجهاز: ${deviceLabel(ua)}`].filter(Boolean).join(' · ');
  notify(owner.user_id, `🔐 ${title}`, [body, where].filter(Boolean).join(' — '), '#/security');
  if (mailConfigured()) {
    const time = new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Khartoum' });
    sendMail({
      to: owner.email,
      subject: `تنبيه أمني من زول فود: ${title}`,
      text: `${title}\n\n${body}\n${where}\nالوقت: ${time} (الخرطوم)\n\nإذا لم تكن أنت، ادخل فوراً إلى لوحة الإدارة > الأمان وألغِ جميع الجلسات وغيّر كلمة المرور.\n\nSecurity alert from Tawseela: ${title}. If this wasn't you, sign in and revoke all sessions, then change your password.`,
    }).catch(() => {});
  }
}
