// «حذف حسابي»: blocked while something is open; erases personal data, keeps financial records, frees the phone number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-del-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { hashPassword } = await import('../server/lib/security.js');
const { deletionBlockers, deleteAccount } = await import('../server/lib/accountdelete.js');
const { ACTIVE } = await import('../server/lib/orders.js');

openDb();
seed({ demo: true });

test('a customer with an active order cannot delete; after the order ends the account is erased but orders stay', () => {
  const o = q.get("SELECT * FROM orders WHERE status = 'DELIVERED' ORDER BY id DESC LIMIT 1");
  q.run("UPDATE orders SET status = 'PREPARING' WHERE id = ?", o.id);
  const u = q.get('SELECT * FROM users WHERE id = ?', o.customer_id);
  assert.ok(deletionBlockers(u).some((b) => /طلب لم يكتمل/.test(b)));
  q.run(`UPDATE orders SET status = 'DELIVERED' WHERE customer_id = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`, u.id, ...ACTIVE);
  q.run("UPDATE dispute_cases SET status = 'closed' WHERE customer_id = ?", u.id);
  assert.deepEqual(deletionBlockers(u), []);
  const orders = q.get('SELECT COUNT(*) AS n FROM orders WHERE customer_id = ?', u.id).n;
  q.run("INSERT INTO sessions(user_id, token_hash, created_at, expires_at) SELECT ?, 'x', datetime('now'), datetime('now','+1 day') WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE name='sessions')", u.id);
  deleteAccount(u);
  const after = q.get('SELECT * FROM users WHERE id = ?', u.id);
  assert.equal(after.name, 'حساب محذوف');
  assert.notEqual(after.phone, u.phone, 'the phone number is freed');
  assert.equal(after.status, 'suspended');
  assert.ok(after.deleted_at);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM addresses WHERE user_id = ?', u.id).n, 0);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM orders WHERE customer_id = ?', u.id).n, orders, 'financial records kept');
  assert.equal(q.get("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND address_details != ''", u.id).n, 0, 'addresses removed from orders');
  // the same phone can register again
  q.run("INSERT INTO users(role, name, phone, password_hash) VALUES ('customer', 'جديد', ?, ?)", u.phone, hashPassword('Passw0rd!x'));
});

test('a store with an unsettled balance or open orders is blocked; a courier with money on the account is blocked', () => {
  const m = q.get("SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE u.role = 'merchant' LIMIT 1");
  const b = deletionBlockers(m);
  assert.ok(b.length >= 1, 'the demo store has orders/balance');
  const c = q.get("SELECT u.* FROM users u JOIN courier_profiles p ON p.user_id = u.id WHERE EXISTS (SELECT 1 FROM orders o WHERE o.courier_id = u.id AND o.status = 'DELIVERED') LIMIT 1");
  if (c) assert.ok(deletionBlockers(c).some((x) => /ليس صفراً|كشف|مهمة/.test(x)));
});

test('a merchant without obligations: store hidden, bank details and documents erased', () => {
  const owner = Number(q.run("INSERT INTO users(role, name, phone, password_hash) VALUES ('merchant', 'تاجر جديد', '+249900000777', ?)", hashPassword('Passw0rd!x')).lastInsertRowid);
  const city = q.get('SELECT id FROM cities LIMIT 1').id;
  const cols = q.all('PRAGMA table_info(stores)').filter((c) => c.notnull && c.dflt_value == null && c.name !== 'id').map((c) => c.name);
  const vals = { owner_id: owner, city_id: city, name: 'متجر للحذف', vertical: 'restaurant', lat: 15.5, lng: 32.5, slug: 'del-test', address: 'x', phone: '+249900000777' };
  q.run(`INSERT INTO stores(${cols.join(',')}, bank_account_no) VALUES (${cols.map(() => '?').join(',')}, '123456')`, ...cols.map((c) => vals[c] ?? 'x'));
  const u = q.get('SELECT * FROM users WHERE id = ?', owner);
  assert.deepEqual(deletionBlockers(u), []);
  deleteAccount(u);
  const s = q.get('SELECT * FROM stores WHERE owner_id = ?', owner);
  assert.equal(s.approval_status, 'suspended');
  assert.equal(s.bank_account_no, '');
});

test('support phone: the demo placeholder is never shown; a real number shows once the owner sets it', async () => {
  const { setSetting } = await import('../server/db.js');
  const { supportPhone } = await import('../server/routes/public.js');
  setSetting('support_phone', '0912345678');
  assert.equal(supportPhone(), '', 'placeholder hidden');
  setSetting('support_phone', '');
  assert.equal(supportPhone(), '');
  setSetting('support_phone', '0911223344');
  assert.equal(supportPhone(), '0911223344');
});
