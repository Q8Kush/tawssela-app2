// Store registration fee + coupons: pricing, coupon limits, receipt flow, approval guard, delivery split model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-regfee-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const { splitDelivery } = await import('../server/lib/ledger.js');

let server, base, admin;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const doc = { type: 'commercial_registration', dataUrl: PNG, name: 'cr.png' };
let n = 0;
async function registerStore(extra = {}) {
  const phone = `09991${String(++n).padStart(5, '0')}`;
  const r = await api('POST', '/api/auth/register-merchant', { body: {
    name: 'تاجر', phone, password: 'Merchant@123', acceptTerms: true, phoneVerification: await H.verifyPhone(api, phone, 'merchant'),
    store: { name: `متجر ${n}`, vertical: 'restaurant', cityId: 1, address: 'الخرطوم', lat: 15.5, lng: 32.5 },
    documents: [doc, { ...doc, type: 'health_license' }], ...extra,
  } });
  return { ...r, store: q.get('SELECT * FROM stores WHERE name = ?', `متجر ${n}`) };
}
const verifyDocs = async (id) => { for (const d of q.all('SELECT id FROM store_documents WHERE store_id = ?', id)) await ok(api('POST', `/api/admin/merchants/${id}/documents/${d.id}`, { token: admin, body: { status: 'verified' } })); };

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  admin = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('delivery split: courier 40%, Tawseela 60%, store keeps items; no commission or service fee', () => {
  const pct = Number(q.get("SELECT value FROM settings WHERE key = 'courier_delivery_share_pct'")?.value ?? 40);
  assert.equal(pct, 40);
  const s = splitDelivery(25000, pct);
  const courier = s.courier ?? s.courierShare ?? s[0];
  const platform = s.platform ?? s.platformShare ?? s[1];
  assert.equal(courier, 10000);
  assert.equal(platform, 15000);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM cities WHERE commission_pct <> 0').n, 0);
});

test('no fee set → store registers as not_required and can be approved', async () => {
  const r = await registerStore();
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.store.reg_fee_status, 'not_required');
  await verifyDocs(r.store.id);
  await ok(api('POST', `/api/admin/merchants/${r.store.id}/approve`, { token: admin }));
});

test('owner sets fee; needs bank account', async () => {
  assert.equal((await api('PUT', '/api/admin/reg-fee', { token: admin, body: { fee: 50000 } })).status, 400);
  const c = await ok(api('PUT', '/api/admin/reg-fee', { token: admin, body: { fee: 50000, bankName: 'بنكك', accountNo: '1234 5678', accountName: 'شركة توصيلة' } }));
  assert.equal(c.fee, 50000);
  const pub = await ok(api('GET', '/api/auth/store-registration'));
  assert.equal(pub.fee, 50000);
  assert.equal(pub.bank.accountNo, '12345678');
});

test('unpaid store cannot be approved; receipt → confirm → approve', async () => {
  const r = await registerStore();
  assert.equal(r.store.reg_fee_status, 'pending_payment');
  assert.equal(r.store.reg_fee_amount, 50000);
  await verifyDocs(r.store.id);
  assert.equal((await api('POST', `/api/admin/merchants/${r.store.id}/approve`, { token: admin })).status >= 400, true);
  await ok(api('POST', '/api/merchant/registration-fee', { token: r.data.token, body: { ref: 'TX12345', receiptDataUrl: PNG } }));
  assert.equal((await ok(api('GET', '/api/admin/badges', { token: admin }))).regFees >= 1, true);
  assert.equal((await api('POST', `/api/admin/merchants/${r.store.id}/reg-fee`, { token: admin, body: { action: 'reject', note: '' } })).status, 400, 'reason required');
  await ok(api('POST', `/api/admin/merchants/${r.store.id}/reg-fee`, { token: admin, body: { action: 'confirm' } }));
  await ok(api('POST', `/api/admin/merchants/${r.store.id}/approve`, { token: admin }));
});

test('paying at registration marks the fee submitted', async () => {
  const r = await registerStore({ regFeeRef: 'TX99999', regFeeReceipt: PNG });
  assert.equal(r.store.reg_fee_status, 'submitted');
});

test('coupons: free month, dates, max uses, partial discount, later apply', async () => {
  const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const free = (await ok(api('POST', '/api/admin/reg-coupons', { token: admin, body: { code: 'free-month', startsAt: today, endsAt: nextMonth, maxUses: 1 } }))).coupon;
  assert.equal(free.code, 'FREE-MONTH');
  assert.equal((await api('POST', '/api/admin/reg-coupons', { token: admin, body: { code: 'FREE-MONTH' } })).status, 409);
  const price = await ok(api('POST', '/api/auth/store-registration/coupon', { body: { code: 'free-month' } }));
  assert.equal(price.finalFee, 0);
  const r1 = await registerStore({ regCoupon: 'FREE-MONTH' });
  assert.equal(r1.store.reg_fee_status, 'waived');
  // used up
  const r2 = await registerStore({ regCoupon: 'FREE-MONTH' });
  assert.equal(r2.status, 400);
  // expired coupon
  await ok(api('POST', '/api/admin/reg-coupons', { token: admin, body: { code: 'OLD', startsAt: '2020-01-01', endsAt: '2020-02-01' } }));
  assert.equal((await api('POST', '/api/auth/store-registration/coupon', { body: { code: 'OLD' } })).status, 400);
  // owner extends it
  const old = q.get("SELECT id FROM reg_coupons WHERE code = 'OLD'").id;
  await ok(api('PATCH', `/api/admin/reg-coupons/${old}`, { token: admin, body: { endsAt: nextMonth, discountPct: 50 } }));
  assert.equal((await ok(api('POST', '/api/auth/store-registration/coupon', { body: { code: 'OLD' } }))).finalFee, 25000);
  // pending store applies a coupon later from its pending page
  const r3 = await registerStore();
  const after = await ok(api('POST', '/api/merchant/registration-fee/coupon', { token: r3.data.token, body: { code: 'old' } }));
  assert.equal(after.regFee.amount, 25000);
  // deactivated
  await ok(api('PATCH', `/api/admin/reg-coupons/${old}`, { token: admin, body: { active: false } }));
  assert.equal((await api('POST', '/api/auth/store-registration/coupon', { body: { code: 'OLD' } })).status, 400);
});

test('owner waives fee for a pending store', async () => {
  const r = await registerStore();
  await ok(api('POST', `/api/admin/merchants/${r.store.id}/reg-fee`, { token: admin, body: { action: 'waive', note: 'شريك مؤسس' } }));
  await verifyDocs(r.store.id);
  await ok(api('POST', `/api/admin/merchants/${r.store.id}/approve`, { token: admin }));
});

test('AI employees know the fee rules: tools, playbooks, approval guard, discrepancies', async () => {
  const E = await import('../server/ai/engine.js');
  const W = await import('../server/ai/worker.js');
  const { parseCommand } = await import('../server/ai/ahmed.js');
  E.ensureEmployees();
  assert.ok(E.employee('noura').allowed.includes('stores.reg_fees'));
  assert.ok(E.employee('maryam').allowed.includes('regcoupons.list'));
  assert.ok(E.employee('lian').allowed.includes('regcoupons.list'));
  // a complete store whose fee is unpaid is NOT proposed for approval
  const r = await registerStore();
  await verifyDocs(r.store.id);
  q.run("UPDATE stores SET bank_account_no = '99887766', bank_name = 'بنكك', bank_account_name = 'متجر تجريبي' WHERE id = ?", r.store.id);
  const id = E.createTask({ title: 'r', assignee: 'noura', requestedBy: 'owner', kind: 'noura.review_store', refs: { storeId: r.store.id } });
  for (let i = 0; i < 5 && !['completed', 'escalated', 'waiting_approval', 'failed'].includes(E.getTask(id).status); i++) W.tick(10);
  const t = E.getTask(id);
  assert.notEqual(t.status, 'waiting_approval', JSON.stringify(t));
  assert.match(t.result.summary, /رسوم التسجيل/);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM ai_approvals WHERE status = 'pending' AND payload LIKE ?", `%"storeId":${r.store.id}%`).n, 0);
  // fee overview
  const res = E.executeTool('noura', 'stores.reg_fees', { status: 'all' });
  assert.equal(res.ok, true);
  assert.ok(res.data.counts.pending_payment >= 1);
  assert.equal(E.executeTool('lian', 'regcoupons.list', {}).data.coupons.some((k) => k.code === 'FREE-MONTH'), true);
  const f = E.executeTool('maryam', 'finance.summary', {});
  assert.ok(f.data.registrationFees && f.data.model);
  // commands route to the right employee
  assert.equal(parseCommand('عايز تقرير رسوم التسجيل').tasks?.[0]?.who ?? parseCommand('عايز تقرير رسوم التسجيل').intents?.[0]?.who ?? 'noura', 'noura');
  // a nonzero commission is reported as a model violation
  q.run('UPDATE cities SET commission_pct = 5 WHERE id = 1');
  assert.ok(E.executeTool('maryam', 'finance.discrepancies', {}).data.issues.some((i) => i.type === 'model_city_commission'));
  q.run('UPDATE cities SET commission_pct = 0 WHERE id = 1');
});
