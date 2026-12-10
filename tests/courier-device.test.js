// A courier account works from one phone; moving it to another phone needs the admins.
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
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');

let server, base, admin;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const PHONE_A = 'phoneAAAAAAAAAAAAAAAA1', PHONE_B = 'phoneBBBBBBBBBBBBBBBB2';
const signIn = (phone, deviceId, portal = 'courier') => api('POST', '/api/auth/login', { body: { phone, password: 'Demo@1234', portal, deviceId } });

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the first phone becomes the account phone; another phone waits for the admins', async () => {
  const id = q.get("SELECT id FROM users WHERE phone = '0933000001'").id;
  assert.equal((await signIn('0933000001', undefined)).status, 400, 'the app must say which phone it is');
  const a = await signIn('0933000001', PHONE_A);
  assert.equal(a.status, 200);
  assert.equal((await signIn('0933000001', PHONE_A)).status, 200, 'same phone again is fine');
  assert.equal((await api('GET', '/api/me', { token: a.data.token })).status, 200);
  const b = await signIn('0933000001', PHONE_B);
  assert.equal(b.status, 403);
  assert.equal(b.data.details?.code, 'DEVICE_PENDING');
  assert.equal((await api('GET', '/api/me', { token: a.data.token })).status, 200, 'phone A keeps working while the request waits');
  assert.ok(q.get("SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role IN ('super_admin','staff') AND n.title LIKE '%جهاز جديد%'"));
  const list = (await api('GET', '/api/admin/couriers?status=devices', { token: admin })).data;
  assert.equal(list.counts.devices, 1);
  assert.ok(list.couriers.find((c) => c.user_id === id)?.devicePending);
  assert.equal(list.couriers[0].device_id, undefined, 'device hashes never leave the server');
  assert.equal((await api('GET', '/api/admin/badges', { token: admin })).data.courierDevices, 1);

  // Rejected: phone B still cannot sign in, phone A still works.
  assert.equal((await api('POST', `/api/admin/couriers/${id}/device/reject`, { token: admin })).status, 200);
  assert.equal((await signIn('0933000001', PHONE_B)).status, 403);
  assert.equal((await api('GET', '/api/me', { token: a.data.token })).status, 200);

  // Approved: phone B signs in, phone A is signed out with the reason, its alerts stop.
  q.run("INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/a', 'k', 'a')", id);
  assert.equal((await api('POST', `/api/admin/couriers/${id}/device/approve`, { token: admin })).status, 200);
  const old = await api('GET', '/api/me', { token: a.data.token });
  assert.equal(old.status, 401);
  assert.equal(old.data.details?.code, 'OTHER_DEVICE');
  assert.equal(q.get('SELECT COUNT(*) c FROM push_subscriptions WHERE user_id = ?', id).c, 0);
  const b2 = await signIn('0933000001', PHONE_B);
  assert.equal(b2.status, 200);
  assert.equal((await api('POST', '/api/courier/shift/open', { token: a.data.token, body: { lat: 15.6, lng: 32.5 } })).status, 401, 'the old phone can do nothing');
  assert.equal((await signIn('0933000001', PHONE_A)).status, 403, 'going back to the old phone needs approval too');
});

test('lost phone: the admins unlink it and the next sign-in becomes the account phone', async () => {
  const id = q.get("SELECT id FROM users WHERE phone = '0933000002'").id;
  const a = (await signIn('0933000002', PHONE_A)).data.token;
  assert.equal((await api('POST', `/api/admin/couriers/${id}/device/unlink`, { token: admin })).status, 200);
  assert.equal((await api('GET', '/api/me', { token: a })).status, 401);
  assert.equal((await signIn('0933000002', PHONE_B)).status, 200);
  assert.equal((await signIn('0933000002', PHONE_A)).status, 403);
});

test('tokens without a phone (old app) are refused; customers are not tied to one phone', async () => {
  const { signToken } = await import('../server/lib/auth.js');
  const u = q.get("SELECT * FROM users WHERE phone = '0933000003'");
  assert.equal((await api('GET', '/api/me', { token: signToken({ ...u }, { device: 'x' }) })).status, 401);
  const c1 = (await signIn('0912000001', PHONE_A, 'customer')).data.token;
  await signIn('0912000001', PHONE_B, 'customer');
  assert.equal((await api('GET', '/api/me', { token: c1 })).status, 200);
});
