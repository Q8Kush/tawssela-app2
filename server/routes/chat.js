// In-app support chat: customers, stores and couriers ↔ the AI team ↔ the manager.
import { q } from '../db.js';
import { notFound, bad, forbidden } from '../lib/http.js';
import { v, parse } from '../lib/validate.js';
import { requireRole, requirePerm, requireAuth, audit } from '../lib/auth.js';
import { casesForThread, managerAction } from '../lib/disputes.js';
import { blockedContact } from '../lib/fraud.js';
import { sendFromUser, myThread, rateThread, unreadFor, listThreads, chatCounts, staffThread, staffReply, staffAction, staffSees, reload } from '../lib/appchat.js';

const member = requireRole('customer', 'merchant', 'courier');
// The owner sees every conversation; a staff member sees the conversations handed to their desk (see appchat.pickDesk).
const staffPerm = (ctx) => {
  requireAuth(ctx);
  if (!['staff', 'super_admin'].includes(ctx.user.role)) throw forbidden();
  if (!ctx.user.permissions.includes('orders.view') && !ctx.user.permissions.includes('chats.desk')) throw forbidden('هذا الإجراء يتطلب الصلاحية: orders.view');
};
const mine = (user, id) => { const t = reload(Number(id)); if (!t) throw notFound('المحادثة غير موجودة'); if (!staffSees(user, t)) throw forbidden('هذه المحادثة ليست محوّلة إليك'); return t; };

export function registerChat(r) {
  r.get('/api/chat', member, ({ user, query }) => ({ thread: myThread(user, { after: Number(query.after) || 0 }) }));
  r.get('/api/chat/unread', member, ({ user }) => ({ unread: unreadFor(user.id) }));
  r.post('/api/chat', member, ({ user, body }) => {
    const b = parse({ text: v.str({ max: 1500, optional: true }), choice: v.str({ max: 40, optional: true }), orderId: v.int({ min: 1, optional: true }) }, body);
    if (b.orderId) {
      const o = q.get('SELECT customer_id, courier_id, store_id FROM orders WHERE id = ?', b.orderId);
      const mine = o && (o.customer_id === user.id || o.courier_id === user.id || q.get('SELECT 1 FROM stores WHERE id = ? AND owner_id = ?', o.store_id, user.id));
      if (!mine) b.orderId = null;
    }
    const rate = /^rate:([1-5])(?::(\d+))?$/.exec(b.choice || '');
    if (rate) {
      const target = rate[2] ? Number(rate[2]) : q.get("SELECT id FROM chat_threads WHERE user_id = ? AND stage = 'closed' ORDER BY closed_at DESC LIMIT 1", user.id)?.id;
      if (target) rateThread(user, target, Number(rate[1]));
      return { thread: myThread(user) };
    }
    if (!b.text?.trim() && !b.choice) throw bad('اكتب رسالتك');
    blockedContact(user.id, 'محادثة الدعم'); // a blocked account reaching out: the management is alerted
    sendFromUser(user, { text: b.text || '', choice: b.choice || '', orderId: b.orderId || null });
    return { thread: myThread(user) };
  });

  // ---- manager / staff ----
  r.get('/api/admin/chats', staffPerm, ({ user, query }) => ({
    threads: listThreads({ stage: ['manager', 'dept', 'reception', 'closed', 'open', 'all'].includes(query.stage) ? query.stage : 'manager', role: ['customer', 'merchant', 'courier'].includes(query.role) ? query.role : '', viewer: user }),
    counts: chatCounts(user),
    desk: user.role !== 'super_admin',
  }));
  r.get('/api/admin/chats/:id', staffPerm, ({ user, params }) => {
    mine(user, params.id);
    const t = staffThread(Number(params.id));
    if (!t) throw notFound('المحادثة غير موجودة');
    const f = q.get(`SELECT u.fraud_blocked_at, u.fraud_block_reason, (SELECT COUNT(*) FROM fraud_events e WHERE e.user_id = u.id) AS strikes FROM users u WHERE u.id = ?`, t.user.id);
    return { thread: t, cases: casesForThread(t.id), fraud: f && (f.fraud_blocked_at || f.strikes) ? { blockedAt: f.fraud_blocked_at, reason: f.fraud_block_reason, strikes: f.strikes } : null };
  });
  r.post('/api/admin/disputes/:id/action', requirePerm('orders.intervene'), ({ user, params, body }) => {
    const b = parse({ action: v.oneOf(['customer_right', 'store_right', 'joint', 'unjoint', 'close', 'reopen']) }, body);
    const c = managerAction(user, Number(params.id), b.action);
    if (!c) throw notFound('القضية غير موجودة');
    audit(user, `dispute.${b.action}`, 'dispute_case', c.id, { code: c.code });
    return { ok: true };
  });
  r.post('/api/admin/chats/:id/reply', staffPerm, ({ user, params, body }) => {
    mine(user, params.id);
    const b = parse({ text: v.str({ min: 1, max: 2000 }) }, body);
    if (q.get("SELECT 1 FROM chat_threads WHERE id = ? AND stage = 'closed'", Number(params.id))) throw bad('المحادثة مؤرشفة — اضغط «إعادة فتح المحادثة» أولاً');
    const t = staffReply(user, Number(params.id), b.text);
    if (!t) throw notFound('المحادثة غير موجودة');
    audit(user, 'chat.reply', 'chat_thread', t.id, { code: t.code });
    return { thread: t };
  });
  r.post('/api/admin/chats/:id/action', staffPerm, ({ user, params, body }) => {
    mine(user, params.id);
    const b = parse({ action: v.oneOf(['close', 'handback', 'reopen', 'to_management']), dept: v.str({ max: 30, optional: true }) }, body);
    if (b.action === 'reopen' && user.role !== 'super_admin') throw forbidden('إعادة فتح المحادثات للإدارة فقط');
    const t = staffAction(user, Number(params.id), b.action, b.dept || '');
    if (!t) throw notFound('المحادثة غير موجودة');
    audit(user, `chat.${b.action}`, 'chat_thread', t.id, { code: t.code, dept: b.dept || null });
    return { thread: t };
  });
}
