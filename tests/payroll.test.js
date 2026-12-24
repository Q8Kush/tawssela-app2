// «الرواتب» (owner, 24 Dec 2026): base 1,000,000 ÷ 26 a day (Friday off); salary = base − absences without permission ×
// day rate (a full month pays the full base whatever its length); newcomers paid days worked × day rate; lateness never
// deducted but warned (5th / 8th late of the month, any arrival over 2 hours late, final warning after 3 in 90 days);
// 1.5 paid leave days a month; sick days with a certificate paid; corrections until the month is approved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-payroll-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { ensureOffices } = await import('../server/lib/offices.js');
const { salaryFor, lateCheck, payrollConfig } = await import('../server/lib/payroll.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
let seq = 0;
function staff(createdAt) {
  const office = q.get("SELECT o.id FROM offices o JOIN cities c ON c.id = o.city_id WHERE c.slug = 'atbara'").id;
  return Number(q.run("INSERT INTO users(role, name, phone, password_hash, owner_approved_at, office_id, admin_section, created_at) VALUES ('staff', ?, ?, 'x', datetime('now'), ?, 'support', ?)",
    `موظف ${++seq}`, `09110099${String(seq).padStart(2, '0')}`, office, createdAt).lastInsertRowid);
}
const userRow = (id) => q.get('SELECT id, name, office_id, admin_section, created_at, base_salary FROM users WHERE id = ?', id);
/** Presence on every working day (Saturday–Thursday) of a month, at `time` UTC (08:00 Khartoum = 06:00 UTC), except `skip`. */
function attend(id, month, { skip = [], time = '06:05:00' } = {}) {
  for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) {
    if (new Date(`${d}T12:00:00Z`).getUTCDay() === 5 || skip.includes(d)) continue;
    q.run('INSERT OR REPLACE INTO staff_presence(user_id, day, first_at, last_at, active_min) VALUES (?,?,?,?,480)', id, d, `${d} ${time}`, `${d} 14:00:00`);
  }
}

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  ensureOffices();
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the owner\'s rules: 1,000,000 ÷ 26 a day', () => {
  const c = payrollConfig();
  assert.equal(c.baseSalary, 1000000);
  assert.equal(c.divisor, 26);
  assert.equal(Math.round((c.baseSalary / c.divisor) * 100) / 100, 38461.54);
});

test('a full month pays the full base, whether it has 26 or 27 working days', () => {
  const a = staff('2025-10-01 00:00:00');
  attend(a, '2025-11'); // November 2025: 25 working days
  attend(a, '2025-12'); // December 2025: 27 working days
  const nov = salaryFor(userRow(a), '2025-11'), dec = salaryFor(userRow(a), '2025-12');
  assert.equal(dec.workDays, 27);
  assert.equal(dec.net, 1000000);
  assert.equal(nov.net, 1000000);
  assert.equal(nov.absent, 0);
});

test('each absence without permission takes one day\'s pay', () => {
  const a = staff('2025-10-01 00:00:00');
  attend(a, '2025-11', { skip: ['2025-11-03', '2025-11-04'] });
  const s = salaryFor(userRow(a), '2025-11');
  assert.equal(s.absent, 2);
  assert.equal(s.net, 923077); // 1,000,000 − 2 × 38,461.54
  assert.equal(s.deduction, 76923);
});

test('lateness is never deducted', () => {
  const a = staff('2025-10-01 00:00:00');
  attend(a, '2025-11', { time: '09:30:00' }); // 11:30 Khartoum every day — 3½ hours late
  const s = salaryFor(userRow(a), '2025-11');
  assert.equal(s.net, 1000000);
  assert.equal(s.late, s.workDays);
  assert.equal(s.unreasonable, s.workDays);
});

test('paid leave 1.5 days a month; past the balance it is deducted; sick with a certificate is paid', () => {
  const a = staff('2025-11-01 00:00:00');
  attend(a, '2025-11', { skip: ['2025-11-08', '2025-11-09', '2025-11-10', '2025-11-11'] });
  for (const d of ['2025-11-08', '2025-11-09', '2025-11-10']) q.run("INSERT INTO staff_day_marks(user_id, day, kind, by_id) VALUES (?, ?, 'leave', 1)", a, d);
  q.run("INSERT INTO staff_day_marks(user_id, day, kind, note, by_id) VALUES (?, '2025-11-11', 'sick', 'مستشفى عطبرة', 1)", a);
  const s = salaryFor(userRow(a), '2025-11');
  assert.equal(s.leaveDays, 3);
  assert.equal(s.paidLeave, 1.5);
  assert.equal(s.unpaidLeave, 1.5);
  assert.equal(s.sick, 1);
  assert.equal(s.absent, 0);
  assert.equal(s.net, Math.round(1000000 - 1.5 * (1000000 / 26)));
  // next month the unused balance does not exist (all used) but a new 1.5 days come
  const dec = salaryFor(userRow(a), '2025-12');
  assert.equal(dec.leaveAvail, 1.5);
});

test('someone who joins during the month is paid the days he worked', () => {
  const a = staff('2025-11-16 00:00:00');
  attend(a, '2025-11');
  const s = salaryFor(userRow(a), '2025-11');
  assert.equal(s.partial, true);
  const worked = q.get("SELECT COUNT(*) AS n FROM staff_presence WHERE user_id = ? AND day >= '2025-11-16' AND day LIKE '2025-11-%'", a).n;
  assert.equal(s.present, worked);
  assert.equal(s.net, Math.round(worked * (1000000 / 26)));
});

test('lateness warnings: over 2 hours at once, the 5th of the month, and a final warning after 3', async () => {
  const a = staff('2025-10-01 00:00:00');
  const u = { id: a, role: 'staff' };
  // 2025-11-01 (Saturday) 3 hours late
  q.run("INSERT INTO staff_presence(user_id, day, first_at, last_at) VALUES (?, '2025-11-01', '2025-11-01 09:00:00', '2025-11-01 14:00:00')", a);
  await lateCheck(u, '2025-11-01 09:00:00');
  await lateCheck(u, '2025-11-01 09:00:00'); // once per day
  assert.equal(q.get("SELECT COUNT(*) AS n FROM staff_reviews WHERE user_id = ? AND kind = 'warning' AND auto_key LIKE 'late2h:%'", a).n, 1);
  // four more late days (30 minutes) → the 5th late of the month
  for (const d of ['2025-11-02', '2025-11-03', '2025-11-04', '2025-11-05']) {
    q.run('INSERT INTO staff_presence(user_id, day, first_at, last_at) VALUES (?, ?, ?, ?)', a, d, `${d} 06:30:00`, `${d} 14:00:00`);
    await lateCheck(u, `${d} 06:30:00`);
  }
  assert.ok(q.get('SELECT 1 FROM staff_reviews WHERE user_id = ? AND auto_key = ?', a, `late5:${a}:2025-11`));
  // a permission to come late means no warning
  q.run("INSERT INTO staff_day_marks(user_id, day, kind, by_id) VALUES (?, '2025-11-06', 'late_ok', 1)", a);
  q.run("INSERT INTO staff_presence(user_id, day, first_at, last_at) VALUES (?, '2025-11-06', '2025-11-06 10:00:00', '2025-11-06 14:00:00')", a);
  assert.equal(await lateCheck(u, '2025-11-06 10:00:00'), null);
  // a third warning (another 2-hour lateness) → final warning
  q.run("INSERT INTO staff_presence(user_id, day, first_at, last_at) VALUES (?, '2025-11-08', '2025-11-08 09:30:00', '2025-11-08 14:00:00')", a);
  q.run("UPDATE staff_reviews SET created_at = datetime('now') WHERE user_id = ?", a);
  await lateCheck(u, '2025-11-08 09:30:00');
  assert.ok(q.get("SELECT 1 FROM staff_reviews WHERE user_id = ? AND auto_key LIKE 'final:%'", a), 'final warning after 3 written warnings');
  assert.equal(salaryFor(userRow(a), '2025-11').deduction > 0, true, 'absences still count; lateness itself never does');
});

test('payroll page, corrections, approval and payslips', async () => {
  const id = staff('2025-10-01 00:00:00');
  q.run("UPDATE users SET phone = '0911009999', password_hash = (SELECT password_hash FROM users WHERE phone = '0911000002') WHERE id = ?", id);
  attend(id, '2025-11', { skip: ['2025-11-12'] });
  const sup = (await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }))).token;
  assert.equal((await api('GET', '/api/offices/payroll?month=2025-11', { token: sup })).status, 403, 'not for ordinary staff');
  let p = await ok(api('GET', '/api/offices/payroll?month=2025-11', { token: owner }));
  assert.equal(p.rows.find((r) => r.userId === id).absent, 1);
  // the absence was a day worked outside the portal: corrected before approval
  await ok(api('PUT', `/api/offices/payroll/mark/${id}`, { token: owner, body: { day: '2025-11-12', kind: 'present', note: 'كان في زيارة متاجر' } }));
  assert.equal((await api('PUT', `/api/offices/payroll/mark/${id}`, { token: owner, body: { day: '2025-11-13', kind: 'sick' } })).status, 400, 'sick needs the certificate');
  p = await ok(api('GET', '/api/offices/payroll?month=2025-11', { token: owner }));
  assert.equal(p.rows.find((r) => r.userId === id).net, 1000000);
  // the current month cannot be approved yet
  const now = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 7);
  assert.equal((await api('POST', '/api/offices/payroll/approve', { token: owner, body: { month: now } })).status, 400);
  await ok(api('POST', '/api/offices/payroll/approve', { token: owner, body: { month: '2025-11' } }));
  assert.equal((await api('PUT', `/api/offices/payroll/mark/${id}`, { token: owner, body: { day: '2025-11-13', kind: 'absent' } })).status, 400, 'approved months are closed');
  p = await ok(api('GET', '/api/offices/payroll?month=2025-11', { token: owner }));
  assert.equal(p.approved, true);
  const tok = (await ok(api('POST', '/api/auth/login', { body: { phone: '0911009999', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }))).token;
  const slips = await ok(api('GET', '/api/me/payslips', { token: tok }));
  assert.equal(slips.slips[0].month, '2025-11');
  assert.equal(slips.slips[0].net, 1000000);
  // a personal base salary set by the owner
  await ok(api('PUT', `/api/offices/payroll/salary/${id}`, { token: owner, body: { baseSalary: 1300000 } }));
  assert.equal(salaryFor(userRow(id), '2025-12').base, 1300000);
});
