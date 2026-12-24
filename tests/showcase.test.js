// Test stores for the new sections (owner, 24 Dec 2026): men's fashion, women's fashion and health & beauty in Atbara —
// created once, visible in their section, merchants can log in, and the launch-day demo cleanup covers them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-showcase-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { ensureShowcaseStores, showcaseUserIds } = await import('../server/lib/showcase.js');
const { demoSets } = await import('../server/lib/demo.js');

let server, base, atbara;
before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  atbara = q.get("SELECT id FROM cities WHERE slug = 'atbara'").id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('creates the three stores once', () => {
  assert.equal(ensureShowcaseStores(), 3);
  assert.equal(ensureShowcaseStores(), null);
  const st = q.all("SELECT s.vertical, s.audience, s.approval_status, (SELECT COUNT(*) FROM products p WHERE p.store_id = s.id) AS n FROM stores s JOIN users u ON u.id = s.owner_id WHERE u.phone LIKE '0922100 9%' ESCAPE ' ' OR u.phone IN ('0922100901','0922100902','0922100903') ORDER BY u.phone");
  assert.deepEqual(st.map((s) => [s.vertical, s.audience, s.approval_status]), [['fashion', 'men', 'approved'], ['fashion', 'women', 'approved'], ['beauty', null, 'approved']]);
  assert.ok(st.every((s) => s.n >= 8));
});

test('they show in their sections in Atbara, and the fashion audience filter works', async () => {
  const f = await (await fetch(`${base}/api/home?cityId=${atbara}&vertical=fashion`)).json();
  assert.equal(f.stores.length, 2);
  const b = await (await fetch(`${base}/api/home?cityId=${atbara}&vertical=beauty`)).json();
  assert.equal(b.stores.length, 1);
});

test('the merchants can sign in with the demo password', async () => {
  for (const phone of ['0922100901', '0922100902', '0922100903']) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password: 'Demo@1234', portal: 'merchant' }) });
    assert.equal(r.status, 200, phone);
  }
});

test('the launch-day demo cleanup includes them', () => {
  const ids = showcaseUserIds();
  assert.equal(ids.length, 3);
  const d = demoSets();
  assert.ok(ids.every((id) => d.users.includes(id)));
  assert.equal(q.get(`SELECT COUNT(*) AS n FROM stores WHERE owner_id IN (${ids.join(',')})`).n, 3);
  assert.ok(q.all(`SELECT id FROM stores WHERE owner_id IN (${ids.join(',')})`).every((s) => d.stores.includes(s.id)));
});
