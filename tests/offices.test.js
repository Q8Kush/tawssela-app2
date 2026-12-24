// «مكاتبنا» (owner, 24 Dec 2026): offices per city + head office, only the owner and the executive director can open
// them, automatic attendance, assignments, reviews (private notes stay private), leave with a stand-in who takes the
// colleague's work, the read-only «شوف بعينه» session, Ahmed's daily office report and the ranking.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-offices-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { ensureOffices, sdDay, dailyOfficeReports } = await import('../server/lib/offices.js');
const { pickDeskFor } = await import('../server/lib/desks.js');

let server, base, owner, sup, fin, supId, finId;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const staffLogin = async (phone) => (await ok(api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } }))).token;

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  supId = q.get("SELECT id FROM users WHERE phone = '0911000001'").id;
  finId = q.get("SELECT id FROM users WHERE phone = '0911000002'").id;
  sup = await staffLogin('0911000001');
  fin = await staffLogin('0911000002');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('head office + one office per working city, made once', () => {
  const n = ensureOffices();
  assert.ok(n >= 3);
  assert.equal(ensureOffices(), 0);
  const hq = q.get("SELECT * FROM offices WHERE kind = 'hq'");
  assert.deepEqual(JSON.parse(hq.depts), ['money', 'content']);
  const atbara = q.get("SELECT o.* FROM offices o JOIN cities c ON c.id = o.city_id WHERE c.slug = 'atbara'");
  assert.deepEqual(JSON.parse(atbara.depts), ['ops', 'support', 'partners']);
  const khartoum = q.get("SELECT o.status FROM offices o JOIN cities c ON c.id = o.city_id WHERE c.slug = 'khartoum'");
  assert.ok(khartoum);
});

test('only the owner and the executive director open «مكاتبنا»', async () => {
  assert.equal((await api('GET', '/api/offices', { token: sup })).status, 403);
  await ok(api('GET', '/api/offices', { token: owner }));
  // the owner names the executive director (one at a time) and puts the finance employee in the head office
  const hq = q.get("SELECT id FROM offices WHERE kind = 'hq'").id;
  const staff = (await ok(api('GET', '/api/admin/staff', { token: owner }))).staff;
  const s = staff.find((x) => x.id === supId), f = staff.find((x) => x.id === finId);
  await ok(api('PUT', `/api/admin/staff/${supId}`, { token: owner, body: { name: s.name, phone: '0911000001', permissions: s.permissions, cityIds: s.cityIds, execDirector: true } }));
  await ok(api('PUT', `/api/admin/staff/${finId}`, { token: owner, body: { name: f.name, phone: '0911000002', permissions: f.permissions, cityIds: f.cityIds, section: 'money', officeId: hq } }));
  const d = await ok(api('GET', '/api/offices', { token: sup }));
  assert.ok(d.offices.length >= 3);
  assert.equal(d.isOwner, false);
  // the executive director cannot make offices; the owner can
  assert.equal((await api('POST', '/api/offices', { token: sup, body: { name: 'مكتب تجريبي', depts: ['ops'] } })).status, 403);
  const me = (await ok(api('GET', '/api/me', { token: sup }))).user;
  assert.equal(me.execDirector, true);
  const hqView = await ok(api('GET', `/api/offices/${hq}`, { token: sup }));
  assert.ok(hqView.office.deptsDetail.find((x) => x.key === 'money').staff.some((m) => m.id === finId));
});

test('attendance is written from working in the portal', async () => {
  await ok(api('GET', '/api/me', { token: fin }));
  const p = q.get('SELECT * FROM staff_presence WHERE user_id = ? AND day = ?', finId, sdDay());
  assert.ok(p && p.active_min >= 1);
  const f = await ok(api('GET', `/api/offices/staff/${finId}`, { token: owner }));
  assert.ok(['present', 'late'].includes(f.staff.attendance.days[0].status));
  assert.ok(q.get("SELECT 1 FROM audit_logs WHERE action = 'office.view_staff' AND entity_id = ?", finId), 'opening a file is logged');
});

test('assignments and reviews; private notes never reach the employee', async () => {
  const { id } = await ok(api('POST', `/api/offices/staff/${finId}/tasks`, { token: sup, body: { title: 'راجع إيصالات اليوم', priority: 'high' } }));
  let w = await ok(api('GET', '/api/me/work', { token: fin }));
  assert.equal(w.tasks.find((t) => t.id === id).status, 'open');
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: fin }))).myTasks, 1);
  await ok(api('POST', `/api/me/tasks/${id}/done`, { token: fin, body: { note: 'خلصت' } }));
  await ok(api('POST', `/api/offices/staff/${finId}/reviews`, { token: owner, body: { kind: 'review', score: 5, period: '2026-12' } }));
  await ok(api('POST', `/api/offices/staff/${finId}/reviews`, { token: owner, body: { kind: 'note', note: 'ملاحظة للإدارة بس' } }));
  w = await ok(api('GET', '/api/me/work', { token: fin }));
  assert.equal(w.tasks.find((t) => t.id === id).status, 'done');
  assert.equal(w.reviews.filter((r) => !r.auto_key).length, 1); // automatic lateness warnings may also be there
  assert.ok(w.reviews.some((r) => r.kind === 'review'));
  assert.ok(!w.reviews.some((r) => r.kind === 'note'), 'private notes stay with the management');
  // the executive director does not grade himself
  assert.equal((await api('POST', `/api/offices/staff/${supId}/reviews`, { token: sup, body: { kind: 'review', score: 5 } })).status, 403);
});

test('leave: the stand-in gets the colleague\'s section and cases for the days of the leave', async () => {
  q.run('UPDATE users SET chat_desks = \'["maryam"]\' WHERE id = ?', finId);
  // a third employee, the stand-in, in another section
  const r = await ok(api('POST', '/api/admin/staff', { token: owner, body: { name: 'موظف بديل', phone: '0911000077', password: 'Demo@1234', permissions: ['orders.view'], cityIds: [], section: 'ops' } }));
  const coverTok = await staffLogin('0911000077');
  assert.ok(!pickDeskFor('maryam', null) || pickDeskFor('maryam', null).id === finId);
  await ok(api('POST', `/api/offices/staff/${finId}/covers`, { token: owner, body: { coverId: r.id, fromDay: sdDay(), toDay: sdDay() } }));
  const me = (await ok(api('GET', '/api/me', { token: coverTok }))).user;
  assert.ok(me.permissions.includes('finance.view'), 'takes the colleague\'s permissions');
  assert.deepEqual(me.extraSections, ['money']);
  assert.equal(me.coveringFor[0].id, finId);
  assert.equal(pickDeskFor('maryam', null)?.id, r.id, 'cases go to the stand-in');
});

test('«شوف بعينه»: a read-only session on the employee\'s screen', async () => {
  const v = await ok(api('POST', `/api/offices/staff/${finId}/viewas`, { token: owner }));
  const me = (await ok(api('GET', '/api/me', { token: v.token }))).user;
  assert.equal(me.readOnly, true);
  assert.equal(me.id, finId);
  await ok(api('GET', '/api/admin/badges', { token: v.token }));
  const w = await api('POST', `/api/me/tasks/1/done`, { token: v.token, body: {} });
  assert.equal(w.status, 403, 'nothing can be changed');
  assert.equal((await api('GET', '/api/offices', { token: v.token })).status, 403);
  assert.ok(q.get("SELECT 1 FROM audit_logs WHERE action = 'office.viewas' AND entity_id = ?", finId));
  // viewing does not count as the employee's attendance
  const before = q.get('SELECT active_min FROM staff_presence WHERE user_id = ? AND day = ?', finId, sdDay()).active_min;
  await ok(api('GET', '/api/me', { token: v.token }));
  assert.equal(q.get('SELECT active_min FROM staff_presence WHERE user_id = ? AND day = ?', finId, sdDay()).active_min, before);
  // the executive director cannot open his own screen
  assert.equal((await api('POST', `/api/offices/staff/${supId}/viewas`, { token: sup })).status, 403);
});

test('Ahmed\'s daily office report and the ranking', async () => {
  const hq = q.get("SELECT id FROM offices WHERE kind = 'hq'").id;
  const r = await ok(api('POST', `/api/offices/${hq}/report`, { token: owner }));
  assert.match(r.report.body, /تقرير أحمد/);
  assert.match(r.report.body, /الحضور/);
  const rank = await ok(api('GET', '/api/offices/rank?days=30', { token: sup }));
  assert.ok(rank.rows.length >= 1);
  assert.ok(await dailyOfficeReports() >= 0);
});
