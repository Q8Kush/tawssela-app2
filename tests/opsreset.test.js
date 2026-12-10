// «Start from zero»: every operation and money record is wiped, accounts/stores/menus/settings stay, backup first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-reset-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const { openDb, q, setSetting, getSetting } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { resetOperations, opsPreview } = await import('../server/lib/opsreset.js');
const { listBackups } = await import('../server/lib/backup.js');

test('ops reset wipes orders, ledger, settlements and logs but keeps accounts, stores, products and settings', () => {
  openDb();
  seed({ demo: true });
  setSetting('service_fee', 777);
  const keep = () => ['users', 'stores', 'products', 'categories', 'cities', 'promo_codes', 'banners'].map((t) => q.get(`SELECT COUNT(*) AS n FROM ${t}`).n);
  const before = keep();
  assert.ok(q.get('SELECT COUNT(*) AS n FROM orders').n > 0, 'seed has orders');
  assert.ok(q.get('SELECT COUNT(*) AS n FROM ledger_lines').n > 0, 'seed has money records');
  const r = resetOperations();
  assert.ok(r.backup && listBackups().some((b) => b.name === r.backup), 'backup taken first');
  assert.deepEqual(Object.values(opsPreview()).filter(Boolean), [], 'every operation table is empty');
  assert.deepEqual(keep(), before, 'accounts, stores, menus kept');
  assert.equal(getSetting('service_fee'), 777, 'settings kept');
  assert.equal(q.get('SELECT SUM(rating_count) AS n FROM stores').n, 0, 'store ratings back to zero');
  assert.equal(q.get('SELECT SUM(used_count) AS n FROM promo_codes').n, 0, 'promo usage back to zero');
});
