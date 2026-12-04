// Self-service password recovery through WhatsApp, handled by Sarah (customer service) in the AI office.
//
// How it works:
//  1. The user taps "نسيت كلمة المرور" in the app, which opens WhatsApp with a ready message to our business number
//     (or they simply write to the business number themselves).
//  2. WhatsApp authenticates the sender's number and Meta delivers it to our signed webhook.
//  3. If that number belongs to a customer / merchant / courier account, Sarah replies on WhatsApp with a one-time
//     link (15 minutes) to choose a new password. Nothing is revealed to anyone else: the link only ever goes back to
//     the account's own WhatsApp number.
//  4. Setting the new password signs the account out everywhere and Sarah confirms it on WhatsApp.
// The security-critical steps are fixed rules (no AI model decides who gets a link). Each request is recorded as a
// completed task for Sarah in the AI office so the owner can see it.
import { q } from '../db.js';
import { randomToken, sha256 } from './security.js';
import { toWhatsAppNumber } from './whatsapp.js';
import { createTask, setTaskStatus, postMessage } from '../ai/engine.js';

export const RESET_POLICY = { ttlMin: 15, perPhoneHour: 3, maxAttempts: 5 };
const RESET_ROLES = ['customer', 'merchant', 'courier'];
const PORTAL_AR = { customer: 'تطبيق العميل', merchant: 'بوابة التاجر', courier: 'تطبيق المندوب' };

const sqlNow = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
const ts = (s) => Date.parse(`${String(s).replace(' ', 'T')}Z`);
const publicUrl = () => process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:8080');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

/** Does a free-text WhatsApp message ask for password help? */
export function isResetRequest(text) {
  const t = String(text || '').toLowerCase();
  return /نسيت|كلمة\s*(ال)?(سر|مرور)|كلمه\s*(ال)?(سر|مرور)|الباسورد|باسورد|باسوورد|رمز\s*الدخول|استرجاع\s*(ال)?حساب|password|forgot|reset/.test(t);
}

/** Accounts registered with this WhatsApp number (digits with country code). */
export function accountsForWhatsApp(from) {
  const tail = String(from).slice(-9);
  if (tail.length < 9) return [];
  return q.all('SELECT id, name, role, phone, status FROM users WHERE phone LIKE ?', `%${tail}`)
    .filter((u) => toWhatsAppNumber(u.phone) === from);
}

function record(title, body, refs) {
  try {
    const id = createTask({ title, description: body, assignee: 'sarah', requestedBy: 'system', kind: 'password_reset', refs, source: 'whatsapp' });
    postMessage({ thread: `task:${id}`, taskId: id, sender: 'sarah', kind: 'text', body });
    setTaskStatus(id, 'completed', { result: { summary: body } });
    return id;
  } catch (e) { console.error('[pwreset] office record failed', e.message); return null; }
}

/**
 * Handle a password-help message from WhatsApp number `from`. Returns the reply text Sarah sends back (or null).
 * Never throws.
 */
export function handleResetRequest(from) {
  const masked = `…${String(from).slice(-4)}`;
  const accounts = accountsForWhatsApp(from);
  const eligible = accounts.filter((u) => RESET_ROLES.includes(u.role));
  if (!eligible.length) {
    if (accounts.some((u) => u.role === 'staff')) {
      record('طلب استرجاع كلمة مرور لحساب إداري', `رقم ${masked} طلب استرجاع كلمة مرور حساب إداري — حُوّل للمدير العام.`, { phone: masked });
      return 'أهلاً، معاك سارة من خدمة عملاء زول فود 🎧\nحسابات لوحة الإدارة ما بتسترجع من هنا، الاسترجاع بيكون عن طريق المدير العام مباشرة. بلّغته بطلبك.';
    }
    return 'أهلاً، معاك سارة من خدمة عملاء زول فود 🎧\nالرقم ده ما مسجّل عندنا بأي حساب لسه.\n• لو أكدت رقمك قبل شوية وما كمّلت التسجيل: افتح التطبيق، اكتب اسمك وكلمة المرور واضغط زر التسجيل.\n• لو سجلت برقم تاني، أرسل لينا من واتساب الرقم داك.';
  }
  const active = eligible.filter((u) => u.status === 'active');
  if (!active.length) {
    record('طلب استرجاع لحساب موقوف', `رقم ${masked} طلب استرجاع كلمة مرور لحساب موقوف — لم يُرسل رابط.`, { phone: masked, users: eligible.map((u) => u.id) });
    return 'أهلاً، معاك سارة من خدمة عملاء زول فود 🎧\nحسابك موقوف حالياً، فما بقدر أرسل ليك رابط استرجاع. تواصل مع الدعم عشان نراجع الحساب.';
  }
  const recent = q.get("SELECT COUNT(*) AS n FROM password_resets WHERE wa_phone = ? AND julianday(created_at) > julianday('now', '-1 hour')", from).n;
  if (recent >= RESET_POLICY.perPhoneHour) {
    return 'أرسلت ليك روابط كتيرة في الساعة دي. استخدم آخر رابط وصلك، أو جرّب تاني بعد ساعة.';
  }
  const lines = [];
  for (const u of active) {
    // Only the newest link works: older unused links for this account are cancelled.
    q.run("UPDATE password_resets SET invalidated_at = datetime('now') WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL", u.id);
    const token = randomToken(32);
    const rid = Number(q.run('INSERT INTO password_resets(user_id, token_hash, wa_phone, expires_at) VALUES (?,?,?,?)', u.id, sha256(token), from, sqlNow(RESET_POLICY.ttlMin * 60e3)).lastInsertRowid);
    const taskId = record(`استرجاع كلمة مرور — ${PORTAL_AR[u.role]}`, `تحققت من أن الطلب جاء من رقم الحساب نفسه (${masked}) وأرسلت رابط تعيين كلمة مرور جديدة صالح ${RESET_POLICY.ttlMin} دقيقة ولمرة واحدة.`, { user_id: u.id, role: u.role, phone: masked });
    if (taskId) q.run('UPDATE password_resets SET ai_task_id = ? WHERE id = ?', taskId, rid);
    lines.push(`${active.length > 1 ? `• ${PORTAL_AR[u.role]}:\n` : ''}${publicUrl()}/reset/#${token}`);
  }
  console.log(`[pwreset] link sent to ${masked} for ${active.length} account(s)`);
  return `أهلاً ${firstName(active[0].name)}، معاك سارة من خدمة عملاء زول فود 🎧\nاتأكدت إن الرسالة جاية من رقمك المسجّل. افتح الرابط ده واكتب كلمة مرور جديدة:\n${lines.join('\n')}\n\nالرابط صالح ${RESET_POLICY.ttlMin} دقيقة ولمرة واحدة. ما تشاركه مع أي زول.\nلو ما طلبت ده، تجاهل الرسالة وكلمة مرورك ما حتتغير.`;
}

/** Look up a live reset link. Returns the row joined with the user, or null. */
export function findReset(token) {
  if (!token || typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const r = q.get('SELECT pr.*, u.name, u.role, u.phone, u.status FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token_hash = ?', sha256(token));
  if (!r || r.used_at || r.invalidated_at || ts(r.expires_at) <= Date.now() || r.attempts >= RESET_POLICY.maxAttempts) return null;
  if (!RESET_ROLES.includes(r.role) || r.status !== 'active') return null;
  return r;
}

export const resetPublicInfo = (r) => ({
  name: firstName(r.name), role: r.role, portal: r.role, portalName: PORTAL_AR[r.role],
  phone: `${String(r.phone).slice(0, 3)}•••${String(r.phone).slice(-3)}`,
  expiresInSec: Math.max(0, Math.round((ts(r.expires_at) - Date.now()) / 1000)),
});

/** Sarah's note in the office once the password was actually changed. */
export function recordResetDone(r) {
  if (!r.ai_task_id) return;
  try { postMessage({ thread: `task:${r.ai_task_id}`, taskId: r.ai_task_id, sender: 'sarah', kind: 'text', body: 'العميل غيّر كلمة المرور بنجاح، وتم تسجيل خروجه من كل الأجهزة.' }); } catch { /* best effort */ }
}

/** Generic help for other free-text messages, at most once per number every 6 hours. */
const helped = new Map();
export function helpReplyFor(from) {
  const last = helped.get(from) || 0;
  if (Date.now() - last < 6 * 3600e3) return null;
  helped.set(from, Date.now());
  if (helped.size > 5000) helped.delete(helped.keys().next().value);
  return 'أهلاً، معاك سارة من خدمة عملاء زول فود 🎧\nالرقم ده مخصص للتحقق من الحسابات.\n• لو نسيت كلمة المرور، اكتب: نسيت كلمة المرور\n• للطلبات والاستفسارات، استخدم التطبيق.';
}
