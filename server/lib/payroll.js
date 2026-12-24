// «الرواتب» (owner, 24 Dec 2026). The owner's rules:
//  • base salary 1,000,000 SDG a month, counted over 26 working days (Friday is the weekly day off) → one day = base ÷ 26.
//  • the employee is paid for the days he worked: salary = base − (days absent without permission × day rate). A full month
//    always pays the full base, whether the month has 24, 26 or 27 working days. Someone who joined during the month is
//    paid days worked × day rate (never more than the base).
//  • lateness is never deducted — but it is not tolerated: past the 15-minute grace it is recorded; the 3rd late arrival
//    of a month warns the employee, the 5th and 8th give an automatic written warning (the 8th also alerts the
//    management), any arrival more than 2 hours late without permission gives an immediate written warning, and three
//    written warnings within 90 days mean a final warning.
//  • paid leave: 1.5 days a month (about 18 a year), counted from the start of the year (or the joining date). Leave past
//    the balance is unpaid (deducted like an absence). Sick days with a medical certificate are paid and not counted.
// Attendance comes from offices.js (automatic, from working in the portal); the owner / executive director can correct
// any day (present, excused, sick, leave, absent, permission to come late) until the month is approved.
import { q, getSetting, setSetting, tx } from '../db.js';
import { config } from '../config.js';

const OFF = () => config.timezoneOffsetHours;
const sdDay = (ms = Date.now()) => new Date(ms + OFF() * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dow = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
const hm = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const localMin = (utc) => { const d = new Date(Date.parse(`${utc.replace(' ', 'T')}Z`) + OFF() * 3600e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const utcDay = (utc) => sdDay(Date.parse(`${utc.replace(' ', 'T')}Z`));

export const PAYROLL_DEFAULTS = { baseSalary: 1000000, divisor: 26, graceMin: 15, unreasonableMin: 120, leavePerMonth: 1.5, holidays: [] };
export function payrollConfig() { return { ...PAYROLL_DEFAULTS, ...(getSetting('payroll_config', {}) || {}) }; }
export function setPayrollConfig(c) { const v = { ...payrollConfig(), ...c }; setSetting('payroll_config', v); return v; }

const monthDays = (month) => { const out = []; for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) out.push(d); return out; };
const officeOf = (u) => (u.office_id ? q.get('SELECT work_start, work_end, work_days FROM offices WHERE id = ?', u.office_id) : null);
const workDaysOf = (o) => String(o?.work_days ?? '6,0,1,2,3,4').split(',').filter((x) => x !== '').map(Number);
const r2 = (n) => Math.round(n * 100) / 100;

/** The leave balance of a staff member for `month`'s year, before that month (paid leave days already used this year). */
function leaveBalanceBefore(u, month, cfg) {
  const year = month.slice(0, 4);
  const joined = sdDay(Date.parse(`${u.created_at.replace(' ', 'T')}Z`));
  const startMonth = joined.slice(0, 4) === year ? joined.slice(0, 7) : `${year}-01`;
  let accrued = 0, used = 0;
  for (let m = startMonth; m < month; m = nextMonth(m)) {
    accrued += cfg.leavePerMonth;
    used += monthDetail(u, m, cfg, { leaveAvail: Infinity }).leaveDays; // leave days asked for in that month
  }
  return { accrued, used, before: Math.max(0, accrued - used) };
}
const nextMonth = (m) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`; };

/** Day-by-day attendance of one employee for a month, and the numbers that make the salary. */
export function monthDetail(u, month, cfg = payrollConfig(), { leaveAvail = null } = {}) {
  const o = officeOf(u);
  const wd = workDaysOf(o);
  const start = o?.work_start || '08:00';
  const today = sdDay();
  const joined = sdDay(Date.parse(`${u.created_at.replace(' ', 'T')}Z`));
  const days = monthDays(month);
  const presence = new Map(q.all('SELECT day, first_at, last_at, active_min FROM staff_presence WHERE user_id = ? AND day LIKE ?', u.id, `${month}-%`).map((r) => [r.day, r]));
  const marks = new Map(q.all('SELECT day, kind, note FROM staff_day_marks WHERE user_id = ? AND day LIKE ?', u.id, `${month}-%`).map((r) => [r.day, r]));
  const leaves = q.all('SELECT from_day, to_day FROM staff_covers WHERE user_id = ? AND cancelled_at IS NULL AND to_day >= ? AND from_day <= ?', u.id, days[0], days.at(-1));
  const onLeave = (d) => leaves.some((l) => l.from_day <= d && l.to_day >= d);
  const holidays = new Set(cfg.holidays || []);
  const list = [];
  let workDays = 0, present = 0, absent = 0, leaveDays = 0, sick = 0, excused = 0, holidayDays = 0, late = 0, unreasonable = 0, pending = 0;
  for (const d of days) {
    const p = presence.get(d), mk = marks.get(d);
    const isWork = wd.includes(dow(d));
    let status, lateMin = 0;
    if (d < joined) status = 'before';
    else if (!isWork) status = 'off';
    else if (holidays.has(d)) { status = 'holiday'; holidayDays++; }
    else {
      workDays++;
      const kind = mk?.kind;
      if (kind && kind !== 'late_ok') status = kind;
      else if (p) status = 'present';
      else if (onLeave(d)) status = 'leave';
      else if (d > today) status = 'future';
      else if (d === today) status = 'pending';
      else status = 'absent';
      if (p && (status === 'present') && kind !== 'late_ok') {
        lateMin = Math.max(0, localMin(p.first_at) - hm(start));
        if (lateMin > cfg.graceMin) { late++; if (lateMin > cfg.unreasonableMin) unreasonable++; } else lateMin = 0;
      }
      if (status === 'present') present++;
      else if (status === 'absent') absent++;
      else if (status === 'leave') leaveDays++;
      else if (status === 'sick') sick++;
      else if (status === 'excused') excused++;
      else if (status === 'future' || status === 'pending') { pending++; if (status === 'pending' && p) present++; }
    }
    list.push({ day: d, status, firstAt: p?.first_at || null, lastAt: p?.last_at || null, activeMin: p?.active_min || 0, lateMin, mark: mk ? { kind: mk.kind, note: mk.note } : null });
  }
  const avail = leaveAvail ?? (leaveBalanceBefore(u, month, cfg).before + cfg.leavePerMonth);
  const paidLeave = r2(Math.min(leaveDays, avail));
  const unpaidLeave = r2(leaveDays - paidLeave);
  return { days: list, workDays, present, absent, leaveDays, paidLeave, unpaidLeave, sick, excused, holidayDays, late, unreasonable, pending, joined, leaveAvail: r2(avail) };
}

/** The salary of one staff member for a month. */
export function salaryFor(u, month, cfg = payrollConfig()) {
  const base = u.base_salary || cfg.baseSalary;
  const rate = base / cfg.divisor;
  const m = monthDetail(u, month, cfg);
  const partial = m.joined > `${month}-01` && m.joined.startsWith(month); // joined during this month
  const deductDays = r2(m.absent + m.unpaidLeave);
  let net;
  if (partial) net = Math.min(base, (m.present + m.paidLeave + m.sick + m.excused + m.holidayDays) * rate);
  else net = Math.max(0, base - deductDays * rate);
  const warnings = q.get("SELECT COUNT(*) AS n FROM staff_reviews WHERE user_id = ? AND kind = 'warning' AND (period = ? OR substr(created_at, 1, 7) = ?)", u.id, month, month).n;
  return { userId: u.id, name: u.name, office: u.office_id ? q.get('SELECT name FROM offices WHERE id = ?', u.office_id)?.name : null, section: u.admin_section,
    base, rate: r2(rate), partial, deductDays, deduction: Math.round(Math.min(base, deductDays * rate)), net: Math.round(net), warnings, ...m, days: undefined };
}

const STAFF_SQL = "SELECT id, name, office_id, admin_section, created_at, base_salary, status FROM users WHERE role = 'staff' AND deleted_at IS NULL";
/** Everyone's salary for a month (a frozen copy once the month is approved). */
export function payrollMonth(month) {
  const run = q.get('SELECT * FROM payroll_runs WHERE month = ?', month);
  if (run) return { month, approved: true, approvedAt: run.approved_at, approvedBy: q.get('SELECT name FROM users WHERE id = ?', run.approved_by)?.name, rows: JSON.parse(run.data), total: run.total, config: payrollConfig() };
  const cfg = payrollConfig();
  const rows = q.all(`${STAFF_SQL} AND created_at < ? ORDER BY name`, `${nextMonth(month)}-01 00:00:00`)
    .filter((u) => u.status === 'active' || q.get('SELECT 1 FROM staff_presence WHERE user_id = ? AND day LIKE ?', u.id, `${month}-%`))
    .map((u) => salaryFor(u, month, cfg));
  return { month, approved: false, rows, total: rows.reduce((a, r) => a + r.net, 0), config: cfg, open: month >= sdDay().slice(0, 7) };
}
export function approveMonth(month, by) {
  if (month >= sdDay().slice(0, 7)) throw Object.assign(new Error('الشهر لسه ما خلص — الاعتماد بعد نهايته'), { status: 400 });
  if (q.get('SELECT 1 FROM payroll_runs WHERE month = ?', month)) throw Object.assign(new Error('الشهر ده اتعتمد قبل كده'), { status: 400 });
  const p = payrollMonth(month);
  q.run('INSERT INTO payroll_runs(month, data, total, approved_by) VALUES (?,?,?,?)', month, JSON.stringify(p.rows), p.total, by.id);
  return p;
}
export function staffDetail(userId, month) {
  const u = q.get(`${STAFF_SQL} AND id = ?`, Number(userId));
  if (!u) return null;
  const cfg = payrollConfig();
  const detail = monthDetail(u, month, cfg);
  const run = q.get('SELECT data FROM payroll_runs WHERE month = ?', month);
  const frozen = run ? JSON.parse(run.data).find((r) => r.userId === u.id) : null;
  return { salary: frozen || salaryFor(u, month, cfg), days: detail.days, approved: !!run, leave: leaveBalanceBefore(u, month, cfg) };
}
export const isMonthApproved = (month) => !!q.get('SELECT 1 FROM payroll_runs WHERE month = ?', month);

// ---------------- lateness: recorded, never deducted, never tolerated ----------------
/** Called when a staff member's first activity of the day is recorded. Writes the automatic warnings. */
export async function lateCheck(u, firstAtUtc) {
  const cfg = payrollConfig();
  const full = q.get('SELECT id, name, office_id, created_at FROM users WHERE id = ?', u.id);
  const o = officeOf(full);
  const day = utcDay(firstAtUtc);
  if (!workDaysOf(o).includes(dow(day)) || (cfg.holidays || []).includes(day)) return null;
  if (q.get("SELECT 1 FROM staff_day_marks WHERE user_id = ? AND day = ? AND kind = 'late_ok'", u.id, day)) return null; // came late with permission
  const lateMin = localMin(firstAtUtc) - hm(o?.work_start || '08:00');
  if (lateMin <= cfg.graceMin) return null;
  const ev = await import('./events.js');
  const bosses = () => q.all("SELECT id FROM users WHERE status = 'active' AND (role = 'super_admin' OR (role = 'staff' AND exec_director = 1)) AND id != ?", u.id);
  const warn = (key, note) => {
    const r = q.run("INSERT OR IGNORE INTO staff_reviews(user_id, kind, period, note, created_by, auto_key) VALUES (?, 'warning', ?, ?, ?, ?)", u.id, day.slice(0, 7), note, u.id, key);
    if (!r.changes) return false;
    ev.notify(u.id, '⚠️ إنذار مكتوب', note, '#/my-work');
    finalCheck(u, ev, bosses);
    return true;
  };
  const month = day.slice(0, 7);
  const count = monthDetail(full, month, cfg).late; // late arrivals this month, today included
  if (lateMin > cfg.unreasonableMin) {
    const h = Math.floor(lateMin / 60), m = lateMin % 60;
    const hours = h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : `${h} ساعات`;
    warn(`late2h:${u.id}:${day}`, `تأخير غير منطقي يوم ${day}: وصلت متأخر ${hours}${m ? ` و${m} دقيقة` : ''} بدون إذن — إنذار مكتوب (ما في خصم من الراتب).`);
  }
  if (count === 3) ev.notify(u.id, '⏰ تنبيه: ده تأخيرك التالت الشهر ده', 'التأخير الخامس بيجيب إنذار مكتوب. التأخير ما بيتخصم من الراتب، لكن بيأثر على تقييمك.', '#/my-work');
  if (count === 5) warn(`late5:${u.id}:${month}`, `إنذار مكتوب: 5 مرات تأخير في شهر ${month}.`);
  if (count === 8 && warn(`late8:${u.id}:${month}`, `إنذار مكتوب تاني: 8 مرات تأخير في شهر ${month} — ملفك محوّل للإدارة للمراجعة.`)) {
    for (const b of bosses()) ev.notify(b.id, `⏰ ${full.name}: 8 مرات تأخير الشهر ده`, 'محتاج مراجعة منك', `#/offices/staff/${u.id}`);
  }
  return { lateMin, count };
}
function finalCheck(u, ev, bosses) {
  const n = q.get("SELECT COUNT(*) AS n FROM staff_reviews WHERE user_id = ? AND kind = 'warning' AND created_at >= datetime('now', '-90 days')", u.id).n;
  if (n < 3) return;
  const key = `final:${u.id}:${sdDay().slice(0, 7)}`;
  const r = q.run("INSERT OR IGNORE INTO staff_reviews(user_id, kind, period, note, created_by, auto_key) VALUES (?, 'warning', ?, ?, ?, ?)", u.id, sdDay().slice(0, 7), `إنذار نهائي: ${n} إنذارات مكتوبة في آخر 90 يوم. الإنذار الجاي ممكن يؤدي لإنهاء الخدمة.`, u.id, key);
  if (!r.changes) return;
  ev.notify(u.id, '🛑 إنذار نهائي', `${n} إنذارات مكتوبة في آخر 90 يوم`, '#/my-work');
  const name = q.get('SELECT name FROM users WHERE id = ?', u.id)?.name;
  for (const b of bosses()) ev.notify(b.id, `🛑 ${name}: إنذار نهائي`, `${n} إنذارات مكتوبة في آخر 90 يوم — محتاج قرارك`, `#/offices/staff/${u.id}`);
}

export { sdDay as payDay, tx as payTx };
