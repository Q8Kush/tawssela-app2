// «مكاتبنا» (owner, 24 Dec 2026): ZOL FOOD's offices inside the admin portal. A head office (المكتب الرئيسي) serves every
// city with the departments that must stay central (finance: one company bank account; content & marketing: one brand),
// and each city has its own office for the work on the ground (operations, customer service, partners). Every staff
// member belongs to one office and one department (users.office_id + users.admin_section).
// Only the general manager (owner) and the executive director see this: offices, their departments, who works in each,
// and every employee's file — performance, every action, attendance, assignments and reviews — plus a read-only look at
// the employee's own screen («شوف بعينه»), a stand-in during leave, a daily report by Ahmed per office and a ranking.
// Every opening of an employee's file or screen is written to the activity log.
import { q, tx } from '../db.js';
import { config } from '../config.js';
import { SECTIONS } from './sections.js';
import { lateCheck } from './payroll.js';

export const DEPTS = {
  ops: { ...SECTIONS.ops, icon: '🧾' },
  support: { ...SECTIONS.support, icon: '🎧' },
  partners: { ...SECTIONS.partners, icon: '🤝' },
  money: { ...SECTIONS.money, icon: '💰' },
  content: { ...SECTIONS.content, icon: '📣' },
};
export const DEPT_KEYS = Object.keys(DEPTS);
export const HQ_DEPTS = ['money', 'content'];
export const CITY_DEPTS = ['ops', 'support', 'partners'];

const OFF = () => config.timezoneOffsetHours;
export const sdDay = (ms = Date.now()) => new Date(ms + OFF() * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const LD = (col) => `date(${col}, '+${OFF()} hours')`;
const parseJson = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

// ---------------- who may see «مكاتبنا» ----------------
export const isOfficeBoss = (u) => !!u && (u.role === 'super_admin' || (u.role === 'staff' && !!u.execDirector && !u.readOnly));

// ---------------- cities of an office ----------------
// An office can serve several cities (owner, 24 Dec 2026: Khartoum, Bahri and Omdurman are one office — «مكتب الخرطوم الكبرى»).
export const CAPITAL = ['khartoum', 'bahri', 'omdurman'];
export const CAPITAL_NAME = 'مكتب الخرطوم الكبرى';
export function officeCityIds(o) {
  if (!o || o.kind !== 'city') return [];
  const ids = q.all('SELECT city_id FROM office_cities WHERE office_id = ? ORDER BY city_id', o.id).map((r) => r.city_id);
  return ids.length ? ids : o.city_id ? [o.city_id] : [];
}
export function setOfficeCities(officeId, ids) {
  q.run('DELETE FROM office_cities WHERE office_id = ?', officeId);
  for (const c of ids) q.run('INSERT INTO office_cities(office_id, city_id) VALUES (?,?)', officeId, c);
  q.run('UPDATE offices SET city_id = ?, kind = ? WHERE id = ?', ids[0] || null, ids.length ? 'city' : 'hq', officeId);
}
const capitalCities = () => q.all(`SELECT id, active FROM cities WHERE slug IN (${CAPITAL.map(() => '?').join(',')}) ORDER BY sort, id`, ...CAPITAL);

// ---------------- the offices made on first start ----------------
/** Head office + one office per working city, with Khartoum, Bahri and Omdurman together in one office. Once. */
export function ensureOffices() {
  if (q.get('SELECT 1 FROM offices LIMIT 1')) { mergeCapitalOnce(); return 0; }
  return tx(() => {
    let n = 0, sort = 1;
    q.run("INSERT INTO offices(name, kind, depts, sort) VALUES ('المكتب الرئيسي', 'hq', ?, 0)", JSON.stringify(HQ_DEPTS)); n++;
    const cap = capitalCities();
    if (cap.length) {
      const id = Number(q.run("INSERT INTO offices(name, kind, depts, status, sort) VALUES (?, 'city', ?, ?, ?)", CAPITAL_NAME, JSON.stringify(CITY_DEPTS), cap.some((c) => c.active) ? 'active' : 'planned', sort++).lastInsertRowid);
      setOfficeCities(id, cap.map((c) => c.id)); n++;
    }
    const cities = q.all(`SELECT id, name_ar, active FROM cities WHERE active = 1 AND slug NOT IN (${CAPITAL.map(() => '?').join(',')}) ORDER BY sort, id`, ...CAPITAL);
    for (const c of cities) {
      const id = Number(q.run("INSERT INTO offices(name, kind, depts, status, sort) VALUES (?, 'city', ?, ?, ?)", `مكتب ${c.name_ar}`, JSON.stringify(CITY_DEPTS), 'active', sort++).lastInsertRowid);
      setOfficeCities(id, [c.id]); n++;
    }
    q.run("INSERT OR IGNORE INTO settings(key, value) VALUES ('offices_capital_merged', 'true')");
    return n;
  });
}
/** Offices made before the change: one office per city → Khartoum, Bahri and Omdurman become one office (their staff move with it). */
export function mergeCapitalOnce() {
  if (q.get("SELECT 1 FROM settings WHERE key = 'offices_capital_merged'")) return 0;
  return tx(() => {
    // every office's own city goes into office_cities
    for (const o of q.all('SELECT id, city_id FROM offices WHERE city_id IS NOT NULL')) q.run('INSERT OR IGNORE INTO office_cities(office_id, city_id) VALUES (?,?)', o.id, o.city_id);
    const cap = capitalCities();
    const offices = q.all(`SELECT DISTINCT o.* FROM offices o JOIN office_cities oc ON oc.office_id = o.id WHERE oc.city_id IN (${cap.map(() => '?').join(',') || 'NULL'}) ORDER BY o.sort, o.id`, ...cap.map((c) => c.id));
    let moved = 0;
    if (offices.length) {
      const keep = offices.find((o) => o.city_id === cap[0]?.id) || offices[0];
      for (const o of offices) {
        if (o.id === keep.id) continue;
        q.run('UPDATE users SET office_id = ? WHERE office_id = ?', keep.id, o.id);
        q.run('UPDATE staff_tasks SET office_id = ? WHERE office_id = ?', keep.id, o.id);
        if (!keep.manager_id && o.manager_id) q.run('UPDATE offices SET manager_id = ? WHERE id = ?', o.manager_id, keep.id);
        q.run('DELETE FROM office_cities WHERE office_id = ?', o.id);
        q.run('DELETE FROM offices WHERE id = ?', o.id);
        moved++;
      }
      setOfficeCities(keep.id, cap.map((c) => c.id));
      q.run("UPDATE offices SET name = ?, status = CASE WHEN ? THEN 'active' ELSE status END WHERE id = ?", CAPITAL_NAME, cap.some((c) => c.active) ? 1 : 0, keep.id);
    }
    q.run("INSERT OR IGNORE INTO settings(key, value) VALUES ('offices_capital_merged', 'true')");
    return moved;
  });
}

// ---------------- attendance (automatic, from working in the portal) ----------------
const seen = new Map(); // userId -> last write (ms)
/** Called on every request of a staff member's own session: first/last time of the day and active minutes. */
export function notePresence(u) {
  if (!u || u.role !== 'staff' || u.readOnly) return;
  const now = Date.now();
  if (now - (seen.get(u.id) || 0) < 60e3) return; // at most once a minute
  seen.set(u.id, now);
  const day = sdDay(now);
  const t = new Date(now).toISOString().replace('T', ' ').slice(0, 19);
  const row = q.get('SELECT last_at FROM staff_presence WHERE user_id = ? AND day = ?', u.id, day);
  if (!row) {
    q.run('INSERT INTO staff_presence(user_id, day, first_at, last_at, active_min) VALUES (?,?,?,?,1)', u.id, day, t, t);
    lateCheck(u, t).catch((e) => console.error('[late]', e.message)); // lateness: recorded and warned, never deducted
    return;
  }
  const gap = (now - Date.parse(`${row.last_at.replace(' ', 'T')}Z`)) / 60e3;
  // a gap of up to 10 minutes counts as working time (reading a page); longer means away
  q.run('UPDATE staff_presence SET last_at = ?, active_min = active_min + ? WHERE user_id = ? AND day = ?', t, gap <= 10 ? Math.max(1, Math.round(gap)) : 1, u.id, day);
}
const hm = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const localMin = (utc) => { const d = new Date(Date.parse(`${utc.replace(' ', 'T')}Z`) + OFF() * 3600e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const workDays = (o) => String(o?.work_days ?? '6,0,1,2,3,4').split(',').filter((x) => x !== '').map(Number);
const isWorkDay = (o, day) => workDays(o).includes(new Date(`${day}T12:00:00Z`).getUTCDay());

/** Attendance of one staff member over the last `days` days, against their office's hours. */
export function attendance(userId, days = 30) {
  const u = q.get('SELECT office_id, created_at FROM users WHERE id = ?', userId);
  const o = u?.office_id ? q.get('SELECT * FROM offices WHERE id = ?', u.office_id) : null;
  const start = o?.work_start || '08:00', end = o?.work_end || '16:00';
  const today = sdDay();
  // days before the employee joined are not counted
  const joined = u?.created_at ? sdDay(Date.parse(`${u.created_at.replace(' ', 'T')}Z`)) : today;
  const from = [addDays(today, -(days - 1)), joined].sort().at(-1);
  const rows = new Map(q.all('SELECT * FROM staff_presence WHERE user_id = ? AND day >= ? ORDER BY day', userId, from).map((r) => [r.day, r]));
  const leave = q.all('SELECT from_day, to_day FROM staff_covers WHERE user_id = ? AND cancelled_at IS NULL AND to_day >= ?', userId, from);
  const onLeave = (d) => leave.some((l) => l.from_day <= d && l.to_day >= d);
  const list = [];
  for (let d = today; d >= from; d = addDays(d, -1)) {
    const r = rows.get(d);
    const work = isWorkDay(o, d);
    const lateMin = r ? Math.max(0, localMin(r.first_at) - hm(start)) : 0;
    const status = r ? (lateMin > 15 ? 'late' : 'present') : onLeave(d) ? 'leave' : !work ? 'off' : d === today && (Date.now() + OFF() * 3600e3) % 864e5 / 60e3 < hm(start) + 15 ? 'not_yet' : 'absent';
    list.push({ day: d, status, firstAt: r?.first_at || null, lastAt: r?.last_at || null, activeMin: r?.active_min || 0, lateMin: status === 'late' ? lateMin : 0 });
  }
  const count = (s) => list.filter((x) => x.status === s).length;
  const due = list.filter((x) => ['present', 'late', 'absent'].includes(x.status)).length;
  return {
    hours: { start, end, days: workDays(o) }, days: list,
    summary: { present: count('present'), late: count('late'), absent: count('absent'), leave: count('leave'),
      rate: due ? Math.round(((count('present') + count('late')) / due) * 100) : null, avgActiveMin: Math.round(list.reduce((a, x) => a + x.activeMin, 0) / Math.max(1, count('present') + count('late'))) },
  };
}

// ---------------- what each employee did ----------------
export const ACTION_AR = {
  'merchant.approved': 'اعتمد متجر', 'merchant.rejected': 'رفض متجر', 'merchant.suspended': 'أوقف متجر', 'merchant.reactivated': 'أعاد تفعيل متجر', 'merchant.updated': 'عدّل بيانات متجر',
  'merchant.reg_fee_confirm': 'أكّد رسوم تسجيل', 'merchant.reg_fee_reject': 'رفض إيصال رسوم تسجيل',
  'courier.approved': 'اعتمد مندوب', 'courier.rejected': 'رفض مندوب', 'courier.suspended': 'أوقف مندوب', 'courier.reactivated': 'أعاد تفعيل مندوب',
  'order.cancelled': 'ألغى طلب', 'order.reassigned': 'أعاد تعيين طلب', 'order.force_delivered': 'أكّد توصيل طلب يدوياً', 'order.financial_review': 'راجع طلب مالياً',
  'statement.approved': 'اعتمد كشف تسوية', 'statement.sent': 'أرسل كشف تسوية', 'statement.payment_verified': 'أكّد وصول دفعة', 'statement.payment_rejected': 'رفض دفعة', 'statement.payment_fake': 'رفض دفعة كمزيفة', 'statement.payment_not_received': 'سجّل «المبلغ ما وصل»',
  'payout.courier': 'حوّل أرباح مندوب', 'payout.store': 'حوّل مستحقات متجر', 'finance.settled': 'نفّذ تسوية مندوب', 'finance.reconcile': 'طابق كشف البنك',
  'wallet.topup_approved': 'أكّد شحن محفظة', 'wallet.topup_rejected': 'رفض شحن محفظة', 'deposit.verified': 'أكّد تأمين متجر', 'store.fine_paid': 'أكّد دفع غرامة', 'store.fine_set': 'فرض غرامة على متجر', 'store.fine_waived': 'أعفى متجر من غرامة',
  'chat.reply': 'ردّ في محادثة دعم', 'support.to_management': 'حوّل حالة للإدارة', 'complaint.resolved': 'قفل شكوى', 'complaint.created': 'فتح شكوى',
  'banner.created': 'أضاف بانر', 'banner.updated': 'عدّل بانر', 'banner.deleted': 'حذف بانر', 'promo.created': 'أنشأ كود خصم', 'promo.updated': 'عدّل كود خصم', 'promo.deleted': 'حذف كود خصم',
  'ads.approve': 'فعّل حملة إعلانية', 'ads.reject': 'رفض حملة إعلانية', 'ads.pause': 'أوقف حملة مؤقتاً', 'product.moderated': 'راجع منتج', 'settings.updated': 'عدّل إعدادات المنصة',
  'errand.confirm': 'أكّد تحويل مشوار', 'errand.reject': 'رفض تحويل مشوار', 'refund.paid_by_zol': 'رجّع مبلغ عميل', 'city.updated': 'عدّل بيانات مدينة', 'user.password_changed': 'غيّر كلمة مروره',
  'office.task_done': 'أنجز تكليف', 'office.viewas': 'فتح شاشة موظف للمشاهدة', 'office.view_staff': 'فتح ملف موظف',
};
// The headline numbers of each department: [label, actions counted].
const DEPT_MEASURES = {
  ops: [['طلبات تدخّل فيها', /^order\./], ['مشاوير راجعها', /^errand\./]],
  support: [['ردود في محادثات الدعم', /^chat\.reply$/], ['حالات حوّلها للإدارة', /^support\.to_management$/], ['شكاوى تعامل معها', /^complaint\./]],
  partners: [['متاجر اعتمدها', /^merchant\.approved$/], ['مناديب اعتمدهم', /^courier\.approved$/], ['طلبات رفضها', /^(merchant|courier)\.rejected$/]],
  money: [['دفعات أكّدها', /^statement\.payment_verified$|^deposit\.verified$|^store\.fine_paid$|^merchant\.reg_fee_confirm$|^wallet\.topup_approved$/], ['تحويلات صرفها', /^payout\.|^finance\.settled$/], ['كشوف اعتمدها', /^statement\.(approved|sent)$/], ['إيصالات رفضها', /payment_(rejected|fake|not_received)$|reg_fee_reject$|topup_rejected$/]],
  content: [['بانرات وإعلانات', /^(banner|ads|sponsor)\./], ['أكواد خصم', /^promo\./], ['منتجات وإعدادات', /^(product|settings)\./]],
};
const quiet = /^(office\.|user\.password|session\.|rx\.)/;

/** Numbers + the recent actions of one staff member. */
export function performance(user, days = 30) {
  const since = `-${days} days`;
  const rows = q.all(`SELECT action, created_at FROM audit_logs WHERE actor_id = ? AND created_at >= datetime('now', ?) ORDER BY id DESC`, user.id, since).filter((r) => !quiet.test(r.action));
  const today = sdDay();
  const isToday = (r) => sdDay(Date.parse(`${r.created_at.replace(' ', 'T')}Z`)) === today;
  const measures = (DEPT_MEASURES[user.admin_section] || []).map(([label, re]) => ({ label, today: rows.filter((r) => re.test(r.action) && isToday(r)).length, total: rows.filter((r) => re.test(r.action)).length }));
  const extra = {};
  if (user.admin_section === 'support' || parseJson(user.chat_desks || '[]', []).length) {
    extra.chatsOpen = q.get("SELECT COUNT(*) AS n FROM chat_threads WHERE desk_staff_id = ? AND stage = 'manager' AND human_level = 'desk'", user.id).n;
    extra.chatsDone = q.get("SELECT COUNT(*) AS n FROM chat_threads WHERE desk_staff_id = ? AND stage = 'closed' AND closed_at >= datetime('now', ?)", user.id, since).n;
    extra.ticketsOpen = q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE desk_staff_id = ? AND status = 'open'", user.id).n;
    extra.ticketsDone = q.get("SELECT COUNT(*) AS n FROM support_tickets WHERE handled_by = ? AND handled_at >= datetime('now', ?)", user.id, since).n;
  }
  const byDay = {};
  for (const r of rows) { const d = sdDay(Date.parse(`${r.created_at.replace(' ', 'T')}Z`)); byDay[d] = (byDay[d] || 0) + 1; }
  return { actionsToday: rows.filter(isToday).length, actions7: rows.filter((r) => Date.parse(`${r.created_at.replace(' ', 'T')}Z`) > Date.now() - 7 * 864e5).length, actions30: rows.length, measures, extra, byDay, lastActionAt: rows[0]?.created_at || null };
}

export function activity(userId, { limit = 100, before = null } = {}) {
  const rows = q.all(`SELECT id, action, entity, entity_id, details, created_at FROM audit_logs WHERE actor_id = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`, ...[userId, ...(before ? [Number(before)] : []), Math.min(200, limit)]);
  return rows.map((r) => ({ ...r, label: ACTION_AR[r.action] || r.action, details: parseJson(r.details, {}) }));
}

// ---------------- leave & stand-ins ----------------
/** Today's active stand-ins: who covers whom. */
export function activeCovers(day = sdDay()) {
  return q.all('SELECT * FROM staff_covers WHERE cancelled_at IS NULL AND from_day <= ? AND to_day >= ?', day, day);
}
/** Add the work of colleagues on leave to a stand-in's access (permissions, cities, desks, extra sections). */
export function applyCover(u) {
  if (!u || u.role !== 'staff' || u.readOnly) return u;
  const covers = q.all('SELECT user_id FROM staff_covers WHERE cover_id = ? AND cancelled_at IS NULL AND from_day <= ? AND to_day >= ?', u.id, sdDay(), sdDay());
  if (!covers.length) return u;
  u.coveringFor = [];
  for (const c of covers) {
    const a = q.get("SELECT id, name, admin_section, chat_desks, status FROM users WHERE id = ? AND role = 'staff'", c.user_id);
    if (!a || a.status !== 'active' && a.status !== 'suspended') continue;
    const perms = q.all('SELECT permission FROM staff_permissions WHERE user_id = ?', a.id).map((r) => r.permission);
    const cities = q.all('SELECT city_id FROM staff_cities WHERE user_id = ?', a.id).map((r) => r.city_id);
    for (const p of perms) if (!u.permissions.includes(p)) u.permissions.push(p);
    if (u.cityIds.length) { if (!cities.length) u.cityIds = []; else for (const ci of cities) if (!u.cityIds.includes(ci)) u.cityIds.push(ci); }
    for (const d of parseJson(a.chat_desks || '[]', [])) if (!u.chatDesks.includes(d)) u.chatDesks.push(d);
    if (u.chatDesks.length && !u.permissions.includes('chats.desk')) u.permissions.push('chats.desk');
    if (a.admin_section && a.admin_section !== u.section) (u.extraSections ||= []).includes(a.admin_section) || u.extraSections.push(a.admin_section);
    u.coveringFor.push({ id: a.id, name: a.name, section: a.admin_section });
  }
  return u;
}
/** Staff on leave today (their human-desk cases go to their stand-in). */
export const onLeaveToday = () => new Set(activeCovers().map((c) => c.user_id));

// ---------------- offices ----------------
const staffRow = (u) => ({ id: u.id, name: u.name, phone: u.phone, avatar: u.avatar || null, status: u.status, section: u.admin_section || null, officeId: u.office_id || null, execDirector: !!u.exec_director, createdAt: u.created_at });
const STAFF_COLS = 'id, name, phone, avatar, status, admin_section, office_id, exec_director, chat_desks, created_at';
export function listStaff(where = '1=1', ...params) {
  return q.all(`SELECT ${STAFF_COLS} FROM users WHERE role = 'staff' AND deleted_at IS NULL AND ${where} ORDER BY name`, ...params);
}
function todayState(u) {
  const p = q.get('SELECT first_at, last_at, active_min FROM staff_presence WHERE user_id = ? AND day = ?', u.id, sdDay());
  const online = p && Date.now() - Date.parse(`${p.last_at.replace(' ', 'T')}Z`) < 10 * 60e3;
  const leave = q.get('SELECT c.to_day, x.name AS cover FROM staff_covers c JOIN users x ON x.id = c.cover_id WHERE c.user_id = ? AND c.cancelled_at IS NULL AND c.from_day <= ? AND c.to_day >= ?', u.id, sdDay(), sdDay());
  return { online: !!online, firstAt: p?.first_at || null, activeMin: p?.active_min || 0, onLeave: leave ? { until: leave.to_day, cover: leave.cover } : null };
}
const openTasks = (uid) => q.get("SELECT COUNT(*) AS n, SUM(CASE WHEN due_at IS NOT NULL AND due_at < datetime('now') THEN 1 ELSE 0 END) AS late FROM staff_tasks WHERE user_id = ? AND status = 'open'", uid);

/** Numbers of an office's city (or all cities for the head office) for a Khartoum day. */
export function officeNumbers(o, day = sdDay()) {
  const ids = officeCityIds(o);
  const city = ids.length ? ids : null;
  const inList = city ? `(${ids.map(() => '?').join(',')})` : '';
  const cw = city ? `AND city_id IN ${inList}` : '';
  const cp = city ? ids : [];
  const orders = q.get(`SELECT COUNT(*) AS total, SUM(status = 'DELIVERED') AS delivered, SUM(status IN ('CANCELLED','REJECTED')) AS cancelled,
      SUM(CASE WHEN status = 'DELIVERED' THEN delivery_fee ELSE 0 END) AS fees, SUM(CASE WHEN status = 'DELIVERED' THEN subtotal ELSE 0 END) AS gmv
    FROM orders WHERE ${LD('created_at')} = ? ${cw}`, day, ...cp);
  const stores = q.get(`SELECT COUNT(*) AS n FROM stores WHERE approval_status = 'approved' ${cw}`, ...cp).n;
  const pendingStores = q.get(`SELECT COUNT(*) AS n FROM stores WHERE approval_status = 'pending' ${cw}`, ...cp).n;
  const couriers = q.get(`SELECT COUNT(*) AS n, SUM(online) AS online FROM courier_profiles WHERE approval_status = 'approved' ${cw}`, ...cp);
  const complaints = q.get(`SELECT COUNT(*) AS n FROM complaints c WHERE c.status IN ('open','investigating','waiting_info') ${city ? `AND EXISTS (SELECT 1 FROM orders o WHERE o.id = c.order_id AND o.city_id IN ${inList})` : ''}`, ...cp).n;
  return { orders: orders.total || 0, delivered: orders.delivered || 0, cancelled: orders.cancelled || 0, fees: orders.fees || 0, gmv: orders.gmv || 0,
    stores, pendingStores, couriers: couriers.n || 0, couriersOnline: couriers.online || 0, complaints };
}

/** The staff who work for an office: its own members, and — for a city office — the head office's central departments too. */
export function officeMembers(o) {
  return listStaff('office_id = ?', o.id).map((u) => ({ ...staffRow(u), today: todayState(u), tasks: openTasks(u.id) }));
}
export function officeCard(o) {
  const members = officeMembers(o);
  const manager = o.manager_id ? q.get('SELECT id, name FROM users WHERE id = ?', o.manager_id) : null;
  const ids = officeCityIds(o);
  const cities = ids.map((id) => q.get('SELECT id, name_ar, active FROM cities WHERE id = ?', id)).filter(Boolean);
  return { id: o.id, name: o.name, kind: o.kind, cityId: o.city_id, cityIds: ids, city: cities.map((c) => c.name_ar).join('، ') || null, cities, status: o.status, depts: parseJson(o.depts, []), manager,
    address: o.address, phone: o.phone, supportPhone: o.support_phone || '', whatsapp: o.whatsapp || '', workStart: o.work_start, workEnd: o.work_end, workDays: workDays(o),
    staff: members.length, online: members.filter((m) => m.today.online).length, onLeave: members.filter((m) => m.today.onLeave).length, numbers: officeNumbers(o) };
}
export function officeDetail(o) {
  const card = officeCard(o);
  const members = officeMembers(o);
  const depts = card.depts.map((k) => ({ key: k, title: DEPTS[k]?.title || k, icon: DEPTS[k]?.icon || '🗂️',
    ai: (DEPTS[k]?.ai || []), staff: members.filter((m) => m.section === k) }));
  const central = o.kind === 'city' ? listStaff("office_id IN (SELECT id FROM offices WHERE kind = 'hq')").filter((u) => HQ_DEPTS.includes(u.admin_section)).map((u) => ({ ...staffRow(u), today: todayState(u) })) : [];
  const unassigned = members.filter((m) => !m.section || !card.depts.includes(m.section));
  const report = q.get('SELECT day, body, created_at FROM office_reports WHERE office_id = ? ORDER BY day DESC LIMIT 1', o.id) || null;
  return { ...card, deptsDetail: depts, central, unassigned, report };
}

export function staffFile(userId) {
  const u = q.get(`SELECT ${STAFF_COLS}, email, owner_approved_at FROM users WHERE id = ? AND role = 'staff'`, userId);
  if (!u) return null;
  const office = u.office_id ? q.get('SELECT id, name, kind FROM offices WHERE id = ?', u.office_id) : null;
  const cities = q.all('SELECT c.id, c.name_ar FROM staff_cities s JOIN cities c ON c.id = s.city_id WHERE s.user_id = ?', u.id);
  const tasks = q.all('SELECT t.*, x.name AS by_name FROM staff_tasks t LEFT JOIN users x ON x.id = t.created_by WHERE t.user_id = ? ORDER BY (t.status = \'open\') DESC, t.id DESC LIMIT 60', u.id);
  const reviews = q.all('SELECT r.*, x.name AS by_name FROM staff_reviews r LEFT JOIN users x ON x.id = r.created_by WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 60', u.id);
  const covers = q.all(`SELECT c.*, a.name AS user_name, b.name AS cover_name FROM staff_covers c JOIN users a ON a.id = c.user_id JOIN users b ON b.id = c.cover_id
    WHERE (c.user_id = ? OR c.cover_id = ?) AND c.cancelled_at IS NULL AND c.to_day >= ? ORDER BY c.from_day`, u.id, u.id, sdDay());
  const sessions = q.all("SELECT created_at, last_seen_at, user_agent FROM sessions WHERE user_id = ? AND kind = 'admin' ORDER BY id DESC LIMIT 10", u.id);
  const dev = q.get('SELECT staff_device_label, staff_device_at FROM users WHERE id = ?', u.id);
  const deviceReqs = q.all("SELECT id, label, ip, created_at FROM staff_device_requests WHERE user_id = ? AND status = 'pending' ORDER BY id DESC", u.id);
  return { ...staffRow(u), email: u.email, office, cities, deptTitle: DEPTS[u.admin_section]?.title || null, ai: DEPTS[u.admin_section]?.ai || [],
    today: todayState(u), performance: performance(u), attendance: attendance(u.id), tasks, reviews, covers, activity: activity(u.id, { limit: 60 }),
    lastLogins: sessions.map((s) => ({ at: s.created_at, lastSeen: s.last_seen_at })),
    device: dev?.staff_device_label ? { label: dev.staff_device_label, at: dev.staff_device_at } : null, deviceReqs };
}

// ---------------- ranking ----------------
/** Offices ranked over the last `days` days: orders delivered, completion, complaints, attendance and assignments on time. */
export function ranking(days = 30) {
  const offices = q.all("SELECT * FROM offices WHERE status = 'active' ORDER BY sort, id");
  const from = addDays(sdDay(), -(days - 1));
  const rows = offices.map((o) => {
    const ids = officeCityIds(o);
    const ord = q.get(`SELECT COUNT(*) AS total, SUM(status = 'DELIVERED') AS delivered, SUM(status IN ('CANCELLED','REJECTED')) AS cancelled,
        SUM(CASE WHEN status = 'DELIVERED' THEN delivery_fee ELSE 0 END) AS fees FROM orders WHERE ${LD('created_at')} >= ? ${ids.length ? `AND city_id IN (${ids.map(() => '?').join(',')})` : ''}`, from, ...ids);
    const members = listStaff('office_id = ?', o.id);
    const att = members.map((m) => attendance(m.id, days).summary.rate).filter((x) => x !== null);
    const t = members.length ? q.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'done' AND (due_at IS NULL OR done_at <= due_at) THEN 1 ELSE 0 END) AS ok FROM staff_tasks
      WHERE user_id IN (${members.map((m) => m.id).join(',')}) AND created_at >= datetime('now', ?)`, `-${days} days`) : { n: 0, ok: 0 };
    const rev = members.length ? q.get(`SELECT AVG(score) AS s FROM staff_reviews WHERE kind = 'review' AND user_id IN (${members.map((m) => m.id).join(',')})`).s : null;
    const completion = ord.total ? Math.round(((ord.delivered || 0) / ord.total) * 100) : null;
    const attendanceRate = att.length ? Math.round(att.reduce((a, x) => a + x, 0) / att.length) : null;
    const tasksOnTime = t.n ? Math.round(((t.ok || 0) / t.n) * 100) : null;
    return { id: o.id, name: o.name, kind: o.kind, staff: members.length, orders: ord.total || 0, delivered: ord.delivered || 0, cancelled: ord.cancelled || 0, fees: ord.fees || 0,
      completion, attendance: attendanceRate, tasksOnTime, review: rev ? Math.round(rev * 10) / 10 : null };
  });
  // score: completion 35%, attendance 25%, assignments on time 20%, reviews 20% (missing parts are left out, not zero)
  for (const r of rows) {
    // an office with no staff is not ranked; the head office is judged on its people, not on the cities' orders
    if (!r.staff) { r.score = null; continue; }
    const parts = [[r.kind === 'hq' ? null : r.completion, 0.35], [r.attendance, 0.25], [r.tasksOnTime, 0.2], [r.review === null ? null : r.review * 20, 0.2]].filter(([v]) => v !== null);
    const w = parts.reduce((a, [, x]) => a + x, 0);
    r.score = w ? Math.round(parts.reduce((a, [v, x]) => a + v * x, 0) / w) : null;
  }
  rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.delivered - a.delivered);
  return rows;
}

// ---------------- Ahmed's daily report per office ----------------
const nf = (n) => Number(n || 0).toLocaleString('en-US');
/** A short daily report for one office, written from the numbers (no paid AI). Stored once per day; `force` rewrites it. */
export function officeReport(o, { day = sdDay(), force = false } = {}) {
  const have = q.get('SELECT * FROM office_reports WHERE office_id = ? AND day = ?', o.id, day);
  if (have && !force) return have;
  const n = officeNumbers(o, day);
  const members = officeMembers(o);
  const lines = [`📋 تقرير أحمد — ${o.name} — ${day}`];
  const needs = [];
  if (o.kind === 'city' || o.kind === 'hq') {
    lines.push(`🧾 الطلبات: ${nf(n.orders)} — اتوصّل ${nf(n.delivered)}، اتلغى ${nf(n.cancelled)}${n.orders ? ` (نسبة الإكمال ${Math.round((n.delivered / n.orders) * 100)}%)` : ''}`);
    lines.push(`💵 رسوم التوصيل المكتملة: ${nf(n.fees)} ج.س — المتاجر المعتمدة ${nf(n.stores)}، المناديب ${nf(n.couriers)} (متصل الآن ${nf(n.couriersOnline)})`);
    if (n.pendingStores) needs.push(`${n.pendingStores} متجر منتظر الاعتماد`);
    if (n.complaints) needs.push(`${n.complaints} شكوى مفتوحة`);
    if (n.orders >= 5 && n.cancelled / n.orders > 0.15) needs.push(`الإلغاء عالي (${Math.round((n.cancelled / n.orders) * 100)}%) — راجع السبب`);
  }
  if (!members.length) lines.push('👥 ما في موظفين في المكتب ده لسه.');
  else {
    const late = [], absent = [], leave = [], work = [];
    for (const m of members) {
      const a = attendance(m.id, 1).days[0];
      if (m.today.onLeave) leave.push(`${m.name} (البديل: ${m.today.onLeave.cover})`);
      else if (a.status === 'absent') absent.push(m.name);
      else if (a.status === 'late') late.push(`${m.name} (${a.lateMin} دقيقة)`);
      const perf = performance({ id: m.id, admin_section: m.section, chat_desks: '[]' }, 1);
      work.push(`• ${m.name} — ${DEPTS[m.section]?.title || 'بدون قسم'}: ${perf.actionsToday} إجراء اليوم${perf.measures.filter((x) => x.today).map((x) => `، ${x.label} ${x.today}`).join('')}${m.tasks?.n ? `، تكليفات مفتوحة ${m.tasks.n}${m.tasks.late ? ` (متأخر ${m.tasks.late})` : ''}` : ''}`);
      if (m.tasks?.late) needs.push(`${m.name}: ${m.tasks.late} تكليف فات موعده`);
    }
    lines.push(`👥 الحضور: ${members.length - absent.length - leave.length} من ${members.length}${late.length ? ` — متأخر: ${late.join('، ')}` : ''}${absent.length ? ` — غايب: ${absent.join('، ')}` : ''}${leave.length ? ` — إجازة: ${leave.join('، ')}` : ''}`);
    lines.push('🛠️ الشغل:', ...work);
  }
  lines.push(needs.length ? `⚠️ يحتاج قرارك: ${needs.join(' · ')}` : '✅ ما في حاجة محتاجة قرارك.');
  const body = lines.join('\n');
  q.run(`INSERT INTO office_reports(office_id, day, body, data) VALUES (?,?,?,?) ON CONFLICT(office_id, day) DO UPDATE SET body = excluded.body, data = excluded.data, created_at = datetime('now')`,
    o.id, day, body, JSON.stringify({ numbers: n, needs }));
  return q.get('SELECT * FROM office_reports WHERE office_id = ? AND day = ?', o.id, day);
}
/** End of the working day (~17:00 Khartoum): write every active office's report and tell the owner and the executive director. */
export async function dailyOfficeReports() {
  const day = sdDay();
  const offices = q.all("SELECT * FROM offices WHERE status = 'active'");
  if (!offices.length || q.get('SELECT 1 FROM office_reports WHERE day = ? AND office_id = ?', day, offices[0].id)) return 0;
  const bosses = q.all("SELECT id FROM users WHERE status = 'active' AND (role = 'super_admin' OR (role = 'staff' AND exec_director = 1))");
  const ev = await import('./events.js');
  let n = 0;
  for (const o of offices) {
    const r = officeReport(o, { day });
    const needs = parseJson(r.data, {}).needs || [];
    for (const b of bosses) ev.notify(b.id, `📋 تقرير أحمد — ${o.name}`, needs.length ? `يحتاج قرارك: ${needs.slice(0, 3).join(' · ')}` : 'اليوم ماشي تمام', `#/offices/${o.id}`);
    n++;
  }
  return n;
}

/** The office that serves a city, with its contact numbers (for the customer, courier and merchant apps). */
export function cityContacts() {
  const out = {};
  for (const o of q.all("SELECT id, name, phone, support_phone, whatsapp FROM offices WHERE kind = 'city' AND status = 'active'")) {
    if (!o.phone && !o.support_phone && !o.whatsapp) continue;
    for (const c of officeCityIds({ ...o, kind: 'city' })) out[c] = { office: o.name, phone: o.phone || '', support: o.support_phone || '', whatsapp: o.whatsapp || '' };
  }
  return out;
}
