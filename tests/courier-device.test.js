// A courier account works from one device at a time.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-kdev-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let server, base;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const login = async (phone, portal) => { const r = await api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal } }); assert.equal(r.status, 200); return r.data.token; };

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('signing in on a second phone signs the first one out, with a clear reason', async () => {
  const id = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  q.run('UPDATE courier_profiles SET shift_id = NULL WHERE user_id = ?', id);
  const phoneA = await login('0933000001', 'courier');
  assert.equal((await api('GET', '/api/me', { token: phoneA })).status, 200);
  q.run("INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/a', 'k', 'a')", id);
  const phoneB = await login('0933000001', 'courier');
  const old = await api('GET', '/api/me', { token: phoneA });
  assert.equal(old.status, 401);
  assert.equal(old.data.details?.code, 'OTHER_DEVICE');
  assert.match(old.data.error, /جهاز آخر/);
  assert.equal((await api('POST', '/api/courier/shift/open', { token: phoneA, body: { lat: 15.6, lng: 32.5 } })).status, 401, 'the old phone cannot open a shift');
  assert.equal((await api('GET', '/api/me', { token: phoneB })).status, 200);
  assert.equal(q.get('SELECT COUNT(*) c FROM push_subscriptions WHERE user_id = ?', id).c, 0, 'offers stop ringing on the old phone');
});

test('a new device during an open shift alerts the courier and the admins; the shift carries on', async () => {
  const id = q.get("SELECT id FROM users WHERE phone = '0933000002'").id;
  q.run("UPDATE courier_profiles SET shift_id = NULL WHERE user_id = ?", id);
  const a = await login('0933000002', 'courier');
  const s = q.get("SELECT s.lat, s.lng FROM stores s WHERE s.city_id = (SELECT city_id FROM courier_profiles WHERE user_id = ?) LIMIT 1", id);
  const opened = await api('POST', '/api/courier/shift/open', { token: a, body: { lat: s.lat, lng: s.lng } });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  const b = await login('0933000002', 'courier');
  assert.equal((await api('GET', '/api/me', { token: a })).status, 401);
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE '%جهاز جديد%'", id));
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role IN ('super_admin','staff') AND n.title LIKE '%جهاز جديد أثناء الوردية%'"));
  assert.ok(q.get('SELECT shift_id FROM courier_profiles WHERE user_id = ?', id).shift_id, 'the shift is still open');
  assert.equal((await api('POST', '/api/courier/shift/open', { token: b, body: { lat: s.lat, lng: s.lng } })).status === 200, false, 'no second shift from the new phone');
});

test('a password change elsewhere is not reported as another device', async () => {
  const a = await login('0933000003', 'courier');
  q.run('UPDATE users SET token_version = token_version + 1 WHERE phone = ?', '0933000003');
  const r = await api('GET', '/api/me', { token: a });
  assert.equal(r.status, 401);
  assert.notEqual(r.data.details?.code, 'OTHER_DEVICE');
});

test('customers and merchants are not limited to one device', async () => {
  const c1 = await login('0912000001', 'customer'); await login('0912000001', 'customer');
  assert.equal((await api('GET', '/api/me', { token: c1 })).status, 200);
});
