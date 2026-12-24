// «مكاتبنا» — offices, departments and employee files. Only the general manager and the executive director.
import { q, tx } from '../db.js';
import { v, parse } from '../lib/validate.js';
import { requireAuth, requireRole, requireFreshAuth, audit, createViewSession, revokeSessions } from '../lib/auth.js';
import { publish } from '../lib/events.js';
import { forbidden, notFound, bad } from '../lib/http.js';
import { notify } from '../lib/events.js';
import { payrollConfig, setPayrollConfig, payrollMonth, approveMonth, staffDetail, isMonthApproved, salaryFor } from '../lib/payroll.js';
import { setOfficeCities, cityContacts } from '../lib/offices.js';
import { DEPTS, DEPT_KEYS, isOfficeBoss, officeCard, officeDetail, staffFile, activity, ranking, officeReport, sdDay, attendance } from '../lib/offices.js';

const boss = (ctx) => { requireAuth(ctx); if (!isOfficeBoss(ctx.user)) throw forbidden('قسم «مكاتبنا» للمدير العام والمدير التنفيذي فقط'); };
const ownerOnly = requireRole('super_admin');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const officeShape = {
  name: v.str({ min: 2, max: 60 }), cityIds: v.arr(v.int({ min: 1 }), { max: 29, optional: true }), depts: v.arr(v.oneOf(DEPT_KEYS), { min: 1, max: 5 }),
  managerId: v.int({ min: 1, optional: true }), address: v.str({ max: 200, optional: true }),
  phone: v.str({ max: 20, optional: true, pattern: /^\+?[0-9 ]{0,20}$/ }), supportPhone: v.str({ max: 20, optional: true, pattern: /^\+?[0-9 ]{0,20}$/ }), whatsapp: v.str({ max: 20, optional: true, pattern: /^\+?[0-9 ]{0,20}$/ }),
  workStart: v.str({ pattern: TIME, optional: true }), workEnd: v.str({ pattern: TIME, optional: true }), workDays: v.arr(v.int({ min: 0, max: 6 }), { max: 7, optional: true }),
  status: v.oneOf(['active', 'planned', 'closed'], { optional: true }),
};
const getOffice = (id) => { const o = q.get('SELECT * FROM offices WHERE id = ?', Number(id)); if (!o) throw notFound('المكتب غير موجود'); return o; };
const getStaff = (id) => { const u = q.get("SELECT id, name, role, status, exec_director FROM users WHERE id = ? AND role = 'staff' AND deleted_at IS NULL", Number(id)); if (!u) throw notFound('الموظف غير موجود'); return u; };
// the executive director works on the other employees, not on himself (the owner does that)
const notSelf = (ctx, u) => { if (ctx.user.role !== 'super_admin' && ctx.user.id === u.id) throw forbidden('ملفك بيتابعه المدير العام'); };
const viewLog = new Map();
/** The cities an office serves: real cities, none of them already served by another office. */
function checkCities(ids, officeId) {
  const out = [...new Set(ids || [])];
  for (const c of out) {
    if (!q.get('SELECT 1 FROM cities WHERE id = ?', c)) throw bad('مدينة غير صالحة');
    const other = q.get('SELECT o.name FROM office_cities oc JOIN offices o ON o.id = oc.office_id WHERE oc.city_id = ? AND oc.office_id IS NOT ?', c, officeId);
    if (other) throw bad(`${q.get('SELECT name_ar FROM cities WHERE id = ?', c).name_ar} تابعة لـ ${other.name} — شيلها من هناك أول`);
  }
  return out;
}
/** Pending «new computer» requests this manager may decide (the executive director's own go to the owner). */
const deviceRequests = (user) => q.all(`SELECT r.id, r.user_id, r.label, r.ip, r.created_at, u.name, u.staff_device IS NOT NULL AS has_device, u.staff_device_label AS current_label, u.exec_director
  FROM staff_device_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' AND u.status = 'active' ORDER BY r.id DESC`)
  .filter((r) => r.user_id !== user.id && (user.role === 'super_admin' || !r.exec_director));

export function registerOffices(r) {
  r.get('/api/offices', boss, ({ user }) => ({
    offices: q.all("SELECT * FROM offices WHERE status != 'closed' ORDER BY sort, id").map(officeCard),
    closed: q.all("SELECT id, name FROM offices WHERE status = 'closed' ORDER BY sort, id"),
    depts: Object.fromEntries(Object.entries(DEPTS).map(([k, d]) => [k, { title: d.title, icon: d.icon, ai: d.ai }])),
    cities: q.all('SELECT id, name_ar, active FROM cities ORDER BY sort, id'),
    staff: q.all("SELECT id, name, office_id, admin_section, exec_director FROM users WHERE role = 'staff' AND deleted_at IS NULL AND status = 'active' ORDER BY name"),
    isOwner: user.role === 'super_admin', today: sdDay(),
    devices: deviceRequests(user),
  }));
  r.get('/api/offices/rank', boss, ({ query }) => ({ days: Number(query.days) || 30, rows: ranking(Math.min(90, Math.max(7, Number(query.days) || 30))) }));

  r.post('/api/offices', ownerOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse(officeShape, body);
    const cities = checkCities(b.cityIds, null);
    const id = tx(() => {
      const nid = Number(q.run(`INSERT INTO offices(name, kind, depts, manager_id, address, phone, support_phone, whatsapp, work_start, work_end, work_days, status, sort, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM offices), ?)`, b.name, cities.length ? 'city' : 'hq', JSON.stringify(b.depts), b.managerId || null,
      b.address || '', b.phone || '', b.supportPhone || '', b.whatsapp || '', b.workStart || '08:00', b.workEnd || '16:00', (b.workDays || [6, 0, 1, 2, 3, 4]).join(','), b.status || 'active', user.id).lastInsertRowid);
      setOfficeCities(nid, cities);
      return nid;
    });
    audit(user, 'office.created', 'office', id, { name: b.name, cityIds: cities, depts: b.depts });
    return { id };
  });
  r.put('/api/offices/:id', ownerOnly, requireFreshAuth, ({ user, params, body }) => {
    const o = getOffice(params.id);
    const b = parse(officeShape, body);
    const cities = checkCities(b.cityIds, o.id);
    if (b.managerId && !q.get("SELECT 1 FROM users WHERE id = ? AND role = 'staff'", b.managerId)) throw bad('مدير المكتب لازم يكون موظف');
    tx(() => {
      q.run(`UPDATE offices SET name = ?, depts = ?, manager_id = ?, address = ?, phone = ?, support_phone = ?, whatsapp = ?, work_start = ?, work_end = ?, work_days = ?, status = COALESCE(?, status) WHERE id = ?`,
        b.name, JSON.stringify(b.depts), b.managerId || null, b.address || '', b.phone || '', b.supportPhone || '', b.whatsapp || '',
        b.workStart || o.work_start, b.workEnd || o.work_end, (b.workDays || String(o.work_days).split(',').map(Number)).join(','), b.status || null, o.id);
      setOfficeCities(o.id, cities);
    });
    audit(user, 'office.updated', 'office', o.id, { name: b.name, depts: b.depts, status: b.status, managerId: b.managerId || null });
    return { ok: true };
  });
  r.post('/api/offices/:id/report', boss, ({ params }) => ({ report: officeReport(getOffice(params.id), { force: true }) }));

  // ---------- employee file ----------
  r.get('/api/offices/staff/:uid', boss, ({ user, params }) => {
    const f = staffFile(Number(params.uid));
    if (!f) throw notFound('الموظف غير موجود');
    const key = `${user.id}:${f.id}`;
    if (Date.now() - (viewLog.get(key) || 0) > 10 * 60e3) { viewLog.set(key, Date.now()); audit(user, 'office.view_staff', 'user', f.id, { name: f.name }); }
    return { staff: f };
  });
  r.get('/api/offices/staff/:uid/activity', boss, ({ params, query }) => ({ activity: activity(getStaff(params.uid).id, { limit: 100, before: query.before || null }) }));
  r.get('/api/offices/staff/:uid/attendance', boss, ({ params, query }) => ({ attendance: attendance(getStaff(params.uid).id, Math.min(90, Math.max(7, Number(query.days) || 30))) }));

  r.post('/api/offices/staff/:uid/tasks', boss, (ctx) => {
    const u = getStaff(ctx.params.uid); notSelf(ctx, u);
    const b = parse({ title: v.str({ min: 3, max: 120 }), details: v.str({ max: 1500, optional: true }), priority: v.oneOf(['low', 'normal', 'high'], { optional: true }), dueAt: v.str({ max: 25, optional: true }) }, ctx.body);
    const due = b.dueAt ? new Date(b.dueAt) : null;
    if (due && Number.isNaN(due.getTime())) throw bad('موعد التسليم غير صالح');
    const office = q.get('SELECT office_id FROM users WHERE id = ?', u.id)?.office_id || null;
    const id = Number(q.run('INSERT INTO staff_tasks(user_id, office_id, title, details, priority, due_at, created_by) VALUES (?,?,?,?,?,?,?)', u.id, office, b.title, b.details || '', b.priority || 'normal',
      due ? due.toISOString().replace('T', ' ').slice(0, 19) : null, ctx.user.id).lastInsertRowid);
    audit(ctx.user, 'office.task_created', 'staff_task', id, { to: u.name, title: b.title });
    notify(u.id, `📌 تكليف جديد: ${b.title}`, `من ${ctx.user.name}${due ? ` — التسليم ${b.dueAt.replace('T', ' ')}` : ''}`, '#/my-work');
    return { id };
  });
  r.put('/api/offices/tasks/:id', boss, (ctx) => {
    const t = q.get('SELECT * FROM staff_tasks WHERE id = ?', Number(ctx.params.id));
    if (!t) throw notFound('التكليف غير موجود');
    const b = parse({ status: v.oneOf(['open', 'cancelled']) }, ctx.body);
    q.run('UPDATE staff_tasks SET status = ?, done_at = NULL WHERE id = ?', b.status, t.id);
    audit(ctx.user, b.status === 'cancelled' ? 'office.task_cancelled' : 'office.task_reopened', 'staff_task', t.id, { title: t.title });
    if (b.status === 'open') notify(t.user_id, `📌 التكليف اتفتح تاني: ${t.title}`, `من ${ctx.user.name}`, '#/my-work');
    return { ok: true };
  });

  r.post('/api/offices/staff/:uid/reviews', boss, (ctx) => {
    const u = getStaff(ctx.params.uid); notSelf(ctx, u);
    const b = parse({ kind: v.oneOf(['review', 'warning', 'bonus', 'note']), score: v.int({ min: 1, max: 5, optional: true }), period: v.str({ pattern: /^\d{4}-\d{2}$/, optional: true }),
      amount: v.int({ min: 0, max: 1e9, optional: true }), note: v.str({ max: 1500, optional: true }) }, ctx.body);
    if (b.kind === 'review' && !b.score) throw bad('التقييم محتاج درجة من 1 لـ 5');
    if (b.kind !== 'review' && !b.note) throw bad('اكتب السبب أو الملاحظة');
    const id = Number(q.run('INSERT INTO staff_reviews(user_id, kind, period, score, amount, note, created_by) VALUES (?,?,?,?,?,?,?)', u.id, b.kind, b.period || sdDay().slice(0, 7),
      b.kind === 'review' ? b.score : null, b.kind === 'bonus' ? b.amount || null : null, b.note || '', ctx.user.id).lastInsertRowid);
    audit(ctx.user, `office.${b.kind}`, 'staff_review', id, { to: u.name, score: b.score || null, amount: b.amount || null });
    const msg = { review: `⭐ تقييمك لشهر ${b.period || sdDay().slice(0, 7)}: ${b.score}/5`, warning: '⚠️ وصلك إنذار من الإدارة', bonus: '🎁 وصلتك مكافأة من الإدارة' }[b.kind];
    if (msg) notify(u.id, msg, b.note || '', '#/my-work'); // private notes stay with the management
    return { id };
  });

  r.post('/api/offices/staff/:uid/covers', boss, (ctx) => {
    const u = getStaff(ctx.params.uid);
    const b = parse({ coverId: v.int({ min: 1 }), fromDay: v.str({ pattern: DAY }), toDay: v.str({ pattern: DAY }), reason: v.str({ max: 200, optional: true }) }, ctx.body);
    const c = getStaff(b.coverId);
    if (c.id === u.id) throw bad('البديل لازم يكون موظف تاني');
    if (b.toDay < b.fromDay) throw bad('تاريخ النهاية قبل البداية');
    if (b.toDay < sdDay()) throw bad('الفترة دي انتهت');
    if (q.get('SELECT 1 FROM staff_covers WHERE user_id = ? AND cancelled_at IS NULL AND from_day <= ? AND to_day >= ?', c.id, b.toDay, b.fromDay)) throw bad(`${c.name} نفسه في إجازة في الفترة دي`);
    if (q.get('SELECT 1 FROM staff_covers WHERE user_id = ? AND cancelled_at IS NULL AND from_day <= ? AND to_day >= ?', u.id, b.toDay, b.fromDay)) throw bad('في إجازة مسجّلة للموظف في نفس الفترة');
    const id = Number(q.run('INSERT INTO staff_covers(user_id, cover_id, from_day, to_day, reason, created_by) VALUES (?,?,?,?,?,?)', u.id, c.id, b.fromDay, b.toDay, b.reason || '', ctx.user.id).lastInsertRowid);
    audit(ctx.user, 'office.cover_set', 'staff_cover', id, { absent: u.name, cover: c.name, from: b.fromDay, to: b.toDay });
    notify(c.id, `🔁 انت البديل لـ ${u.name}`, `من ${b.fromDay} لحد ${b.toDay} — شغل قسمه بيظهر ليك في نفس الفترة`, '#/my-work');
    notify(u.id, '🌴 إجازتك اتسجّلت', `من ${b.fromDay} لحد ${b.toDay} — البديل: ${c.name}`, '#/my-work');
    return { id };
  });
  r.delete('/api/offices/covers/:id', boss, (ctx) => {
    const c = q.get('SELECT * FROM staff_covers WHERE id = ? AND cancelled_at IS NULL', Number(ctx.params.id));
    if (!c) throw notFound('غير موجود');
    q.run("UPDATE staff_covers SET cancelled_at = datetime('now') WHERE id = ?", c.id);
    audit(ctx.user, 'office.cover_cancelled', 'staff_cover', c.id, {});
    return { ok: true };
  });

  // ---------- one computer per employee (the office computer) ----------
  r.post('/api/offices/devices/:id/decide', boss, (ctx) => {
    const req = q.get("SELECT r.*, u.name, u.exec_director FROM staff_device_requests r JOIN users u ON u.id = r.user_id WHERE r.id = ? AND r.status = 'pending'", Number(ctx.params.id));
    if (!req) throw notFound('الطلب غير موجود أو اتقرر');
    if (req.user_id === ctx.user.id || (req.exec_director && ctx.user.role !== 'super_admin')) throw forbidden('الطلب ده بيقرر فيه المدير العام');
    const b = parse({ approve: v.bool() }, ctx.body);
    tx(() => {
      q.run("UPDATE staff_device_requests SET status = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?", b.approve ? 'approved' : 'rejected', ctx.user.id, req.id);
      if (b.approve) {
        q.run("UPDATE users SET staff_device = ?, staff_device_label = ?, staff_device_at = datetime('now') WHERE id = ?", req.device, req.label, req.user_id);
        q.run("UPDATE staff_device_requests SET status = 'rejected', decided_by = ?, decided_at = datetime('now') WHERE user_id = ? AND status = 'pending'", ctx.user.id, req.user_id);
      }
    });
    if (b.approve) revokeSessions(req.user_id, 'device_changed'); // the old computer is signed out
    audit(ctx.user, b.approve ? 'office.device_approved' : 'office.device_rejected', 'user', req.user_id, { name: req.name, device: req.label });
    notify(req.user_id, b.approve ? '💻 جهازك اتعتمد' : '⛔ طلب الدخول من الجهاز الجديد اترفض', b.approve ? `${req.label} — سجّل دخولك من الجهاز ده` : 'الدخول بيكون من كمبيوتر المكتب المعتمد بس', '#/account');
    publish('admin', 'badges', {});
    return { ok: true };
  });
  r.post('/api/offices/staff/:uid/device/reset', boss, (ctx) => {
    const u = getStaff(ctx.params.uid); notSelf(ctx, u);
    if (u.exec_director && ctx.user.role !== 'super_admin') throw forbidden();
    q.run('UPDATE users SET staff_device = NULL, staff_device_label = NULL, staff_device_at = NULL WHERE id = ?', u.id);
    revokeSessions(u.id, 'device_reset');
    audit(ctx.user, 'office.device_reset', 'user', u.id, { name: u.name });
    return { ok: true };
  });

  // «شوف بعينه»: a 30-minute read-only session on the employee's account, opened in its own tab
  r.post('/api/offices/staff/:uid/viewas', boss, requireFreshAuth, (ctx) => {
    const u = getStaff(ctx.params.uid); notSelf(ctx, u);
    if (u.status !== 'active') throw bad('حساب الموظف موقوف');
    if (u.exec_director && ctx.user.role !== 'super_admin') throw forbidden();
    const token = createViewSession(u, ctx.user, { ip: ctx.ip, ua: ctx.ua });
    audit(ctx.user, 'office.viewas', 'user', u.id, { name: u.name });
    return { token, name: u.name, minutes: 30 };
  });

  // ---------- «الرواتب»: base ÷ 26 a day, absences deducted, lateness warned (never deducted) ----------
  const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
  const monthOf = (m) => (MONTH.test(m || '') ? m : sdDay().slice(0, 7));
  r.get('/api/offices/payroll', boss, ({ query }) => ({ ...payrollMonth(monthOf(query.month)), today: sdDay() }));
  r.get('/api/offices/payroll/staff/:uid', boss, ({ params, query }) => {
    const d = staffDetail(params.uid, monthOf(query.month));
    if (!d) throw notFound('الموظف غير موجود');
    return d;
  });
  r.put('/api/offices/payroll/config', ownerOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse({ baseSalary: v.int({ min: 1000, max: 1e9 }), divisor: v.int({ min: 20, max: 31 }), graceMin: v.int({ min: 0, max: 60 }), unreasonableMin: v.int({ min: 30, max: 480 }),
      leavePerMonth: v.num({ min: 0, max: 5 }), holidays: v.arr(v.str({ pattern: DAY }), { max: 60 }) }, body);
    const c = setPayrollConfig(b);
    audit(user, 'payroll.config', 'settings', null, b);
    return { config: c };
  });
  r.put('/api/offices/payroll/salary/:uid', ownerOnly, requireFreshAuth, ({ user, params, body }) => {
    const u = getStaff(params.uid);
    const b = parse({ baseSalary: v.int({ min: 0, max: 1e9, optional: true }) }, body);
    q.run('UPDATE users SET base_salary = ? WHERE id = ?', b.baseSalary || null, u.id);
    audit(user, 'payroll.salary', 'user', u.id, { name: u.name, baseSalary: b.baseSalary || null });
    return { ok: true };
  });
  r.put('/api/offices/payroll/mark/:uid', boss, (ctx) => {
    const u = getStaff(ctx.params.uid); notSelf(ctx, u);
    const b = parse({ day: v.str({ pattern: DAY }), kind: v.oneOf(['', 'present', 'excused', 'sick', 'leave', 'absent', 'late_ok']), note: v.str({ max: 200, optional: true }) }, ctx.body);
    if (isMonthApproved(b.day.slice(0, 7))) throw bad('رواتب الشهر ده اتعتمدت — ما بتقدر تغيّر أيامه');
    if (b.kind === 'sick' && !b.note) throw bad('اكتب بيانات الشهادة الطبية');
    if (b.kind) q.run('INSERT INTO staff_day_marks(user_id, day, kind, note, by_id) VALUES (?,?,?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET kind = excluded.kind, note = excluded.note, by_id = excluded.by_id, created_at = datetime(\'now\')', u.id, b.day, b.kind, b.note || '', ctx.user.id);
    else q.run('DELETE FROM staff_day_marks WHERE user_id = ? AND day = ?', u.id, b.day);
    audit(ctx.user, 'payroll.day_mark', 'user', u.id, { name: u.name, day: b.day, kind: b.kind || 'auto', note: b.note || '' });
    return { ok: true };
  });
  r.post('/api/offices/payroll/approve', ownerOnly, requireFreshAuth, ({ user, body }) => {
    const b = parse({ month: v.str({ pattern: MONTH }) }, body);
    let p;
    try { p = approveMonth(b.month, user); } catch (e) { throw bad(e.message); }
    audit(user, 'payroll.approved', 'payroll', null, { month: b.month, total: p.total, staff: p.rows.length });
    for (const row of p.rows) notify(row.userId, `🧾 كشف راتب ${b.month} جاهز`, `صافي الراتب ${row.net.toLocaleString('en-US')} ج.س`, '#/my-work');
    return { ok: true, total: p.total };
  });
  r.get('/api/me/payslips', requireAuth, ({ user }) => {
    if (user.role !== 'staff') throw forbidden();
    const slips = q.all('SELECT month, data, approved_at FROM payroll_runs ORDER BY month DESC LIMIT 24').map((r) => ({ ...JSON.parse(r.data).find((x) => x.userId === user.id), month: r.month, approvedAt: r.approved_at })).filter((x) => x.userId);
    const u = q.get('SELECT id, name, office_id, admin_section, created_at, base_salary FROM users WHERE id = ?', user.id);
    const month = sdDay().slice(0, 7);
    const cur = salaryFor(u, month);
    return { slips, current: { month, absent: cur.absent, late: cur.late, unreasonable: cur.unreasonable, leaveDays: cur.leaveDays, leaveAvail: cur.leaveAvail, sick: cur.sick, warnings: cur.warnings, base: cur.base, rate: cur.rate, netSoFar: cur.net }, config: { divisor: payrollConfig().divisor, graceMin: payrollConfig().graceMin, unreasonableMin: payrollConfig().unreasonableMin, leavePerMonth: payrollConfig().leavePerMonth } };
  });

  // ---------- the employee's own side: assignments, reviews, leave ----------
  r.get('/api/me/work', requireAuth, ({ user }) => {
    if (user.role !== 'staff') throw forbidden();
    return {
      tasks: q.all("SELECT t.id, t.title, t.details, t.priority, t.due_at, t.status, t.done_note, t.done_at, t.created_at, x.name AS by_name FROM staff_tasks t LEFT JOIN users x ON x.id = t.created_by WHERE t.user_id = ? AND t.status != 'cancelled' ORDER BY (t.status = 'open') DESC, t.id DESC LIMIT 40", user.id),
      reviews: q.all("SELECT r.id, r.kind, r.period, r.score, r.amount, r.note, r.created_at, r.auto_key, x.name AS by_name FROM staff_reviews r LEFT JOIN users x ON x.id = r.created_by WHERE r.user_id = ? AND r.kind != 'note' ORDER BY r.id DESC LIMIT 30", user.id),
      leave: q.all('SELECT c.from_day, c.to_day, x.name AS cover FROM staff_covers c JOIN users x ON x.id = c.cover_id WHERE c.user_id = ? AND c.cancelled_at IS NULL AND c.to_day >= ? ORDER BY c.from_day', user.id, sdDay()),
      covering: q.all('SELECT c.from_day, c.to_day, x.name AS for_name FROM staff_covers c JOIN users x ON x.id = c.user_id WHERE c.cover_id = ? AND c.cancelled_at IS NULL AND c.to_day >= ? ORDER BY c.from_day', user.id, sdDay()),
      today: attendance(user.id, 1).days[0],
    };
  });
  r.post('/api/me/tasks/:id/done', requireAuth, ({ user, params, body }) => {
    const t = q.get("SELECT * FROM staff_tasks WHERE id = ? AND user_id = ? AND status = 'open'", Number(params.id), user.id);
    if (!t) throw notFound('التكليف غير موجود');
    const b = parse({ note: v.str({ max: 1000, optional: true }) }, body);
    tx(() => q.run("UPDATE staff_tasks SET status = 'done', done_note = ?, done_at = datetime('now') WHERE id = ?", b.note || '', t.id));
    audit(user, 'office.task_done', 'staff_task', t.id, { title: t.title });
    notify(t.created_by, `✅ ${user.name} أنجز التكليف: ${t.title}`, b.note || '', `#/offices/staff/${user.id}`);
    return { ok: true };
  });
  // last: «/api/offices/rank» and «/api/offices/payroll» must be matched before this one
  r.get('/api/offices/:id', boss, ({ params }) => ({ office: officeDetail(getOffice(params.id)) }));
}
