// Home page per section (owner, Dec 2026): restaurants by default; each section shows only its own stores and banners,
// and every ad place (top banners, middle banners, featured row) has its own capacity per section.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-sections-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { PER_VERTICAL } = await import('../server/lib/ads.js');

let server, base, cityId;
const get = async (u) => { const r = await fetch(base + u); assert.equal(r.status, 200); return r.json(); };
before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  cityId = q.get("SELECT city_id FROM stores WHERE name = 'برجر هاوس'").city_id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('opens on restaurants; each section lists only its own stores', async () => {
  const d = await get(`/api/home?cityId=${cityId}`);
  assert.equal(d.vertical, 'restaurant');
  assert.ok(d.stores.length > 0);
  assert.ok(d.stores.every((s) => s.vertical === 'restaurant'));
  for (const v of ['pharmacy', 'supermarket']) {
    const x = await get(`/api/home?cityId=${cityId}&vertical=${v}`);
    assert.equal(x.vertical, v);
    assert.ok(x.stores.every((s) => s.vertical === v), v);
    assert.ok(x.sections.every((sec) => sec.stores.every((s) => s.vertical === v)), `${v} rows`);
  }
});

test('banners belong to their section only', async () => {
  q.run("INSERT INTO banners(title, theme, target_type, active, vertical, placement) VALUES ('بانر صيدلية للاختبار', 'pharmacy', 'none', 1, 'pharmacy', 'top')");
  q.run("INSERT INTO banners(title, theme, target_type, active, vertical, placement) VALUES ('بانر وسط السوبر ماركت', 'orange', 'none', 1, 'supermarket', 'mid')");
  const r = await get(`/api/home?cityId=${cityId}&vertical=restaurant`);
  const p = await get(`/api/home?cityId=${cityId}&vertical=pharmacy`);
  const s = await get(`/api/home?cityId=${cityId}&vertical=supermarket`);
  assert.ok(!r.banners.some((b) => b.title === 'بانر صيدلية للاختبار'));
  assert.ok(p.banners.some((b) => b.title === 'بانر صيدلية للاختبار'));
  assert.ok(s.midBanners.some((b) => b.title === 'بانر وسط السوبر ماركت'));
  assert.ok(!s.banners.some((b) => b.title === 'بانر وسط السوبر ماركت'), 'a middle banner is not shown at the top');
});

test('every ad place has its own capacity in each section', () => {
  assert.deepEqual([...PER_VERTICAL].sort(), ['banner', 'banner_mid', 'home_featured', 'section_top']);
});
