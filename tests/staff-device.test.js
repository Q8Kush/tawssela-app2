// «مكاتبنا»: staff sign in from one computer only (the office computer). Any other device — the first one too — waits
// for the management; approving a new one signs the old one out. Khartoum, Bahri and Omdurman are one office, and each
// office's contact numbers reach the customers of its cities.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-device-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.STAFF_DEVICE_LOCK = 'on';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { ensureOffices, mergeCapitalOnce, officeCityIds } = await import('../server/lib/offices.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const login = (deviceId) => api('POST', '/api/auth/login', { body: { phone: '0911000002', password: 'Demo@1234', portal: 'admin', deviceId } });
const OFFICE_PC = 'office-computer-000000001', HOME_PHONE = 'home-phone-0000000000001';

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  q.run("UPDATE users SET owner_approved_at = datetime('now') WHERE role = 'staff'");
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the first device waits for the management; after approval only that computer signs in', async () => {
  const first = await login(OFFICE_PC);
  assert.equal(first.status, 403);
  assert.equal(first.data.details.code, 'DEVICE_PENDING');
  assert.equal((await login(OFFICE_PC)).status, 403, 'asking again does not duplicate the request');
  ensureOffices();
  const d = await ok(api('GET', '/api/offices', { token: owner }));
  assert.equal(d.devices.length, 1);
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: owner }))).staffDevices, 1);
  await ok(api('POST', `/api/offices/devices/${d.devices[0].id}/decide`, { token: owner, body: { approve: true } }));
  const s1 = await ok(login(OFFICE_PC));
  await ok(api('GET', '/api/me', { token: s1.token }));
  // from home: refused and a request goes to the management; the office session keeps working
  const home = await login(HOME_PHONE);
  assert.equal(home.status, 403);
  assert.equal(home.data.details.code, 'DEVICE_PENDING');
  await ok(api('GET', '/api/me', { token: s1.token }));
  // approving the new device signs the office computer out
  const req = (await ok(api('GET', '/api/offices', { token: owner }))).devices[0];
  await ok(api('POST', `/api/offices/devices/${req.id}/decide`, { token: owner, body: { approve: true } }));
  assert.equal((await api('GET', '/api/me', { token: s1.token })).status, 401, 'the old computer is signed out');
  assert.equal((await login(OFFICE_PC)).status, 403);
  await ok(login(HOME_PHONE));
  // resetting the device signs out everywhere; the next sign-in needs approval again
  const uid = q.get("SELECT id FROM users WHERE phone = '0911000002'").id;
  await ok(api('POST', `/api/offices/staff/${uid}/device/reset`, { token: owner }));
  assert.equal((await login(HOME_PHONE)).status, 403);
});

test('Khartoum, Bahri and Omdurman are one office, with contact numbers for their customers', async () => {
  const cap = q.all("SELECT id FROM cities WHERE slug IN ('khartoum','bahri','omdurman')").map((c) => c.id).sort((a, b) => a - b);
  const offices = q.all("SELECT * FROM offices WHERE kind = 'city'").filter((o) => officeCityIds(o).some((c) => cap.includes(c)));
  assert.equal(offices.length, 1);
  assert.deepEqual(officeCityIds(offices[0]), cap);
  assert.equal(offices[0].name, 'مكتب الخرطوم الكبرى');
  const o = offices[0];
  await ok(api('PUT', `/api/offices/${o.id}`, { token: owner, body: { name: o.name, cityIds: cap, depts: ['ops', 'support', 'partners'], phone: '0912111111', supportPhone: '0912222222', whatsapp: '0912333333' } }));
  const meta = await ok(api('GET', '/api/meta'));
  for (const c of cap) assert.equal(meta.officeContacts[c].support, '0912222222');
  // a city served by another office cannot be added twice
  const atbara = q.get("SELECT id FROM cities WHERE slug = 'atbara'").id;
  assert.equal((await api('PUT', `/api/offices/${o.id}`, { token: owner, body: { name: o.name, cityIds: [...cap, atbara], depts: ['ops'] } })).status, 400);
});

test('offices made before the change are merged once, staff moving with them', () => {
  q.run("DELETE FROM settings WHERE key = 'offices_capital_merged'");
  const [k, b] = q.all("SELECT id, name_ar FROM cities WHERE slug IN ('khartoum','bahri') ORDER BY sort, id");
  const merged = q.get("SELECT id FROM offices WHERE name = 'مكتب الخرطوم الكبرى'").id;
  q.run('DELETE FROM office_cities WHERE office_id = ? AND city_id = ?', merged, b.id);
  const old = Number(q.run("INSERT INTO offices(name, kind, city_id, depts) VALUES ('مكتب بحري', 'city', ?, '[]')", b.id).lastInsertRowid);
  q.run('INSERT INTO office_cities(office_id, city_id) VALUES (?,?)', old, b.id);
  const sid = q.get("SELECT id FROM users WHERE phone = '0911000001'").id;
  q.run('UPDATE users SET office_id = ? WHERE id = ?', old, sid);
  assert.equal(mergeCapitalOnce(), 1);
  assert.equal(q.get('SELECT office_id FROM users WHERE id = ?', sid).office_id, merged);
  assert.ok(!q.get('SELECT 1 FROM offices WHERE id = ?', old));
  assert.ok(officeCityIds(q.get('SELECT * FROM offices WHERE id = ?', merged)).includes(b.id));
  assert.equal(mergeCapitalOnce(), 0);
  assert.ok(k);
});
