// Customer complaints / disputes and payment-receipt upload (direct-to-store payment model is unchanged: the customer
// still pays the store, the store still confirms; the receipt is supporting evidence for that confirmation).
import crypto from 'node:crypto';
import { q } from '../db.js';
import { bad, notFound, conflict, forbidden } from '../lib/http.js';
import { v, parse } from '../lib/validate.js';
import { requireRole, requirePerm, requireAuth, audit } from '../lib/auth.js';
import { saveDataUrl } from '../lib/files.js';
import { notify, publish } from '../lib/events.js';
import { limit } from '../lib/security.js';
import { CATEGORY_AR } from '../ai/tools.js';
import { listTickets, whatsappComplaintUpdate, ticketSees, ticketToHuman } from '../lib/wasupport.js';
import { openCase, managerAction } from '../lib/disputes.js';
import { archiveThread } from '../lib/appchat.js';

const customer = requireRole('customer');
const STATUS_AR = { open: 'مفتوحة', investigating: 'قيد المراجعة', waiting_info: 'بانتظار معلومات', resolved: 'تم الحل', rejected: 'مرفوضة' };
const ownOrder = (user, id) => {
  const o = q.get('SELECT * FROM orders WHERE id = ?', Number(id));
  if (!o) throw notFound('الطلب غير موجود');
  if (o.customer_id !== user.id) throw forbidden('هذا الطلب ليس لك');
  return o;
};
const view = (c) => ({ ...c, category_ar: CATEGORY_AR[c.category], status_ar: STATUS_AR[c.status] });

export function registerComplaints(r) {
  r.post('/api/customer/orders/:id/complaint', customer, ({ user, params, body }) => {
    limit(`complaint:${user.id}`, 5, 86_400_000);
    const o = ownOrder(user, params.id);
    const b = parse({ category: v.oneOf(Object.keys(CATEGORY_AR)), subject: v.str({ min: 3, max: 120 }), body: v.str({ min: 5, max: 2000 }) }, body);
    if (q.get("SELECT 1 FROM complaints WHERE order_id = ? AND status IN ('open','investigating','waiting_info')", o.id)) throw conflict('لديك شكوى مفتوحة على هذا الطلب، سنتواصل معك قريباً');
    const code = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const id = Number(q.run('INSERT INTO complaints(code, order_id, customer_id, store_id, courier_id, category, subject, body) VALUES (?,?,?,?,?,?,?,?)',
      code, o.id, user.id, o.store_id, o.courier_id, b.category, b.subject, b.body).lastInsertRowid);
    audit(user, 'complaint.created', 'complaint', id, { code, order: o.code, category: b.category });
    publish('admin', 'badges', {});
    try { openCase({ complaintId: id, orderId: o.id, customerId: user.id, kind: b.category === 'courier_behavior' && o.courier_id ? 'customer_courier' : b.category === 'payment' && o.payment_status !== 'confirmed' ? 'customer_store_payment' : 'customer_store', claim: `${b.subject}: ${b.body}` }); } catch (e) { console.error('[disputes] open from form', e); }
    return { complaint: view(q.get('SELECT * FROM complaints WHERE id = ?', id)) };
  });
  r.get('/api/customer/complaints', customer, ({ user }) => ({
    complaints: q.all('SELECT c.id, c.code, c.category, c.subject, c.status, c.resolution, c.created_at, c.resolved_at, o.code AS order_code FROM complaints c LEFT JOIN orders o ON o.id = c.order_id WHERE c.customer_id = ? ORDER BY c.id DESC LIMIT 50', user.id).map(view),
  }));

  r.post('/api/customer/orders/:id/receipt', customer, ({ user, params, body }) => {
    limit(`receipt:${user.id}`, 20, 3_600_000);
    const o = ownOrder(user, params.id);
    if (o.payment_method !== 'direct_store') throw bad('هذا الطلب لا يتطلب إيصال تحويل');
    if (['CANCELLED', 'REJECTED'].includes(o.status)) throw conflict('الطلب ملغي');
    if (o.payment_status === 'confirmed') throw conflict('أكّد المتجر استلام الدفع مسبقاً');
    const b = parse({ dataUrl: v.str({ min: 30, max: 12_000_000, trim: false }) }, body);
    const f = saveDataUrl(b.dataUrl, { visibility: 'private', field: 'receipt' });
    q.run("UPDATE orders SET payment_receipt = ?, payment_receipt_at = datetime('now') WHERE id = ?", f.fileName, o.id);
    q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, note) VALUES (?,?,?,?,?,?)', o.id, o.status, o.status, user.id, 'customer', 'رفع العميل إيصال التحويل');
    const owner = q.get('SELECT owner_id FROM stores WHERE id = ?', o.store_id)?.owner_id;
    if (owner) notify(owner, `إيصال تحويل للطلب ${o.code}`, 'راجع الإيصال وأكّد استلام المبلغ قبل التحضير', '#/');
    audit(user, 'order.receipt_uploaded', 'order', o.id, { code: o.code });
    publish(`store:${o.store_id}`, 'order', { id: o.id });
    return { ok: true, receipt: f.fileName };
  });

  // ---------- Admin ----------
  r.get('/api/admin/complaints', requirePerm('orders.view'), ({ query }) => {
    const where = ['1=1'], p = [];
    if (query.status === 'active') where.push("c.status IN ('open','investigating','waiting_info')");
    else if (query.status) { where.push('c.status = ?'); p.push(query.status); }
    return {
      complaints: q.all(`SELECT c.*, o.code AS order_code, u.name AS customer_name, s.name AS store_name FROM complaints c LEFT JOIN orders o ON o.id = c.order_id
        JOIN users u ON u.id = c.customer_id LEFT JOIN stores s ON s.id = c.store_id WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT 200`, ...p).map(view),
    };
  });
  // WhatsApp support tickets routed by Sarah (answered by staff on WhatsApp).
  // The owner sees every ticket; a staff member sees the ones handed to their desk (lib/desks.js).
  const deskOrView = (ctx) => {
    requireAuth(ctx);
    if (!['staff', 'super_admin'].includes(ctx.user.role)) throw forbidden();
    if (!ctx.user.permissions.includes('orders.view') && !ctx.user.permissions.includes('chats.desk')) throw forbidden('هذا الإجراء يتطلب الصلاحية: orders.view');
  };
  const ticketFor = (user, id) => {
    const t = q.get('SELECT * FROM support_tickets WHERE id = ?', Number(id));
    if (!t) throw notFound('الرسالة غير موجودة');
    if (!ticketSees(user, t)) throw forbidden('هذه الرسالة ليست محوّلة إليك');
    return t;
  };
  r.get('/api/admin/support-tickets', deskOrView, ({ user, query }) => ({
    tickets: listTickets(['open', 'handled', 'closed', 'all'].includes(query.status) ? query.status : 'open', user),
    counts: Object.fromEntries((user.role === 'super_admin' ? q.all('SELECT status, COUNT(*) AS n FROM support_tickets GROUP BY status') : q.all('SELECT status, COUNT(*) AS n FROM support_tickets WHERE desk_staff_id = ? GROUP BY status', user.id)).map((x) => [x.status, x.n])),
    desk: user.role !== 'super_admin',
  }));
  r.post('/api/admin/support-tickets/:id/to-management', deskOrView, ({ user, params }) => {
    const t = ticketFor(user, params.id);
    ticketToHuman(t.id, `${user.name.split(' ')[0]} رفعها للإدارة`, { management: true });
    audit(user, 'support.to_management', 'support_ticket', t.id, { code: t.code });
    return { ok: true };
  });
  r.post('/api/admin/support-tickets/:id', deskOrView, ({ user, params, body }) => {
    const b = parse({ status: v.oneOf(['handled', 'closed', 'open']), note: v.str({ max: 500, optional: true }) }, body);
    const t = ticketFor(user, params.id);
    q.run("UPDATE support_tickets SET status = ?, note = COALESCE(?, note), handled_by = ?, handled_at = datetime('now') WHERE id = ?", b.status, b.note || null, user.id, t.id);
    audit(user, `support.${b.status}`, 'support_ticket', t.id, { code: t.code, note: b.note || null });
    publish('admin', 'badges', {});
    return { ok: true };
  });
  r.post('/api/admin/complaints/:id/decide', requirePerm('orders.intervene'), ({ user, params, body }) => {
    const b = parse({ status: v.oneOf(['resolved', 'rejected']), resolution: v.str({ min: 3, max: 600 }) }, body);
    const c = q.get('SELECT * FROM complaints WHERE id = ?', Number(params.id));
    if (!c) throw notFound('الشكوى غير موجودة');
    if (['resolved', 'rejected'].includes(c.status)) throw conflict('الشكوى مقفولة');
    q.run("UPDATE complaints SET status = ?, resolution = ?, resolved_by = ?, resolved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?", b.status, b.resolution, user.id, c.id);
    notify(c.customer_id, b.status === 'resolved' ? `تم حل شكواك ${c.code}` : `تم إقفال شكواك ${c.code}`, b.resolution.slice(0, 200), '#/complaints');
    whatsappComplaintUpdate(c.id, `${b.status === 'resolved' ? '✅ تم حل شكواك' : 'تم إقفال شكواك'}:\n${b.resolution}`);
    // closing the complaint closes its mediation case and archives the conversations (a fresh one starts)
    try {
      const cs = q.get("SELECT id FROM dispute_cases WHERE complaint_id = ? AND status NOT IN ('resolved','closed')", c.id);
      if (cs) managerAction(user, cs.id, 'close');
      for (const t of q.all("SELECT * FROM chat_threads WHERE complaint_id = ? AND stage != 'closed'", c.id)) archiveThread(t, `${b.status === 'resolved' ? '✅ تم حل شكواك' : 'تم إقفال شكواك'} ${c.code}: ${b.resolution.slice(0, 300)}`, { rate: true });
    } catch (e) { console.error('[complaints] archive chat', e); }
    audit(user, `complaint.${b.status}`, 'complaint', c.id, { resolution: b.resolution });
    q.run("UPDATE ai_approvals SET status = 'expired' WHERE target_type = 'complaint' AND target_id = ? AND status = 'pending'", c.id);
    return { complaint: view(q.get('SELECT * FROM complaints WHERE id = ?', c.id)) };
  });
}
