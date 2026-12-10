// Moving to a new server: one-time code, consistent snapshot + verified file copy, swap on restart,
// configuration carried over, read-only and redirect handover (with WhatsApp webhook forwarding).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-mig-src-'));
const target = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-mig-dst-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.RECEIPT_DUP_CHECK = 'off'; // the suite reuses one sample receipt picture (tests/fraud.test.js covers the check)
process.env.GEMINI_API_KEY = 'gemini-test-key';
process.env.PUBLIC_URL = 'https://old.example.test';
process.env.RESEND_API_KEY = 'test';
process.env.EMAIL_FROM = 'Tawseela <onboarding@resend.dev>';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const S = await import('../server/lib/security.js');
const M = await import('../server/lib/migration.js');

let server, base, owner, sink, sinkUrl;
const hits = [];
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

before(async () => {
  openDb(path.join(dir, 'tawseela.db'));
  seed({ demo: true });
  fs.mkdirSync(path.join(dir, 'uploads', 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'public', 'logo.png'), crypto.randomBytes(5000));
  fs.writeFileSync(path.join(dir, '.secret'), 'signing-secret-file');
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
  sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { hits.push({ url: req.url, sig: req.headers['x-hub-signature-256'], body: b }); res.end('ok'); }); });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  sinkUrl = `http://127.0.0.1:${sink.address().port}`;
});
after(() => { M.setHandover('off'); server.close(); sink.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(target, { recursive: true, force: true }); });

test('migration: only the owner creates a code; the new server copies everything and verifies it', async () => {
  const staff = await ok(api('POST', '/api/auth/login', { body: { phone: '0911000001', password: 'Demo@1234', portal: 'admin', deviceId: 'test-phone-000000001' } })).catch(() => null);
  if (staff?.token) assert.equal((await api('POST', '/api/owner/migration/code', { token: staff.token })).status, 403);
  assert.equal((await api('POST', '/api/migration/manifest', { body: { code: 'mig_wrong-code-123456789012345' } })).status, 403);

  const { code } = await ok(api('POST', '/api/owner/migration/code', { token: owner }));
  assert.match(code, /^mig_/);
  assert.ok(!JSON.stringify(q.all("SELECT value FROM settings WHERE key = 'migration_code'")).includes(code), 'only a hash is stored');
  assert.equal((await ok(api('GET', '/api/owner/migration', { token: owner }))).code.active, true);

  // A row written now must arrive on the new server.
  q.run("INSERT INTO settings(key, value) VALUES ('mig_marker', '\"hello\"') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const r = await M.pullFromSource(base, code, { dataDir: target, log: () => {} });
  assert.ok(r.files >= 3);
  assert.ok(fs.existsSync(path.join(target, '.incoming', 'COMPLETE')));
  const env = JSON.parse(fs.readFileSync(path.join(target, '.incoming', 'env.json'), 'utf8'));
  assert.equal(env.GEMINI_API_KEY, 'gemini-test-key');
  assert.ok(!('PUBLIC_URL' in env) && !('DATA_DIR' in env), 'host-specific settings are not copied');

  // Start a fresh process on the target folder: the data is swapped in before the database opens.
  fs.writeFileSync(path.join(target, 'tawseela.db'), 'old placeholder');
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    const { config } = await import('${path.resolve('server/config.js')}');
    const { openDb, q } = await import('${path.resolve('server/db.js')}');
    openDb();
    console.log(JSON.stringify({ users: q.get('SELECT COUNT(*) AS n FROM users').n, marker: q.get("SELECT value FROM settings WHERE key = 'mig_marker'")?.value, secret: config.secret, gemini: process.env.GEMINI_API_KEY }));
  `], { env: (({ GEMINI_API_KEY, ...rest }) => ({ ...rest, DATA_DIR: target, JWT_SECRET: '' }))(process.env), encoding: 'utf8' });
  const got = JSON.parse(out.trim().split('\n').pop());
  assert.equal(got.users, q.get('SELECT COUNT(*) AS n FROM users').n);
  assert.equal(got.marker, '"hello"');
  assert.equal(got.secret, 'signing-secret-file', 'signing secret carried over');
  assert.equal(got.gemini, 'gemini-test-key', 'configuration carried over');
  assert.ok(fs.existsSync(path.join(target, 'uploads', 'public', 'logo.png')));
  assert.equal(fs.readFileSync(path.join(target, 'uploads', 'public', 'logo.png')).length, 5000);
  assert.ok(fs.readdirSync(path.join(target, 'backups')).some((f) => f.startsWith('pre-migration-')), 'previous database kept');
  assert.ok(!fs.existsSync(path.join(target, '.incoming')));

  await ok(api('POST', '/api/owner/migration/code/revoke', { token: owner }));
  assert.equal((await api('POST', '/api/migration/manifest', { body: { code } })).status, 403, 'revoked code stops working');
});

test('migration handover: read-only blocks changes, redirect moves visitors and forwards WhatsApp', async () => {
  await ok(api('POST', '/api/owner/migration/handover', { token: owner, body: { mode: 'readonly' } }));
  const blocked = await api('POST', '/api/auth/otp/send', { body: { phone: '0912000999', role: 'customer' } });
  assert.equal(blocked.status, 503);
  assert.match(blocked.data.error, /نقل التطبيق/);
  assert.equal((await api('GET', '/api/meta')).status, 200, 'reading still works');

  assert.equal((await api('POST', '/api/owner/migration/handover', { token: owner, body: { mode: 'redirect', target: 'http://insecure.test' } })).status, 400);
  // Tests use a local http sink; production requires https (checked above).
  M.setHandover('redirect', sinkUrl);
  const page = await api('GET', '/customer/?x=1');
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), `${sinkUrl}/customer/?x=1`);
  const moved = await api('GET', '/api/home');
  assert.equal(moved.status, 503); assert.equal(moved.data.details.movedTo, sinkUrl);
  const payload = JSON.stringify({ entry: [] });
  const fwd = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=abc' }, body: payload });
  assert.equal(fwd.status, 200);
  assert.equal(hits.at(-1).url, '/api/webhooks/whatsapp'); assert.equal(hits.at(-1).sig, 'sha256=abc'); assert.equal(hits.at(-1).body, payload);
  assert.equal((await api('GET', '/admin/')).status, 200, 'owner can still reach the old admin to switch back');
  await ok(api('POST', '/api/owner/migration/handover', { token: owner, body: { mode: 'off' } }));
  assert.equal((await api('GET', '/customer/')).status, 200);
});

test('launch cleanup: demo accounts, stores and orders are removed; real accounts stay; backup first', async () => {
  // A real customer registered after the install, with the same kind of number as the demo ones.
  q.run("INSERT INTO users(role, name, phone, password_hash, status, created_at) VALUES ('customer', 'زبون حقيقي', '0912000099', 'x', 'active', datetime('now', '+1 day'))");
  const before = await ok(api('GET', '/api/owner/demo', { token: owner }));
  assert.ok(before.users > 0 && before.stores > 0);
  assert.equal((await api('POST', '/api/owner/demo/purge', { token: owner, body: { confirm: 'نعم' } })).status, 400, 'exact phrase required');
  const r = await ok(api('POST', '/api/owner/demo/purge', { token: owner, body: { confirm: 'احذف البيانات التجريبية' } }));
  assert.equal(r.users, before.users); assert.equal(r.stores, before.stores);
  assert.ok(fs.existsSync(path.join(dir, 'backups', r.backup)), 'backup taken first');
  assert.equal(q.get("SELECT COUNT(*) AS n FROM users WHERE phone = '0912000099'").n, 1, 'real account kept');
  assert.ok(q.get('SELECT 1 FROM owner_auth o JOIN users u ON u.id = o.user_id'), 'owner kept');
  assert.equal(q.get('SELECT COUNT(*) AS n FROM stores').n, 0);
  assert.equal(q.get("SELECT COUNT(*) AS n FROM orders").n, 0);
  assert.deepEqual(q.all('PRAGMA foreign_key_check'), [], 'no broken references');
  assert.equal(q.get('SELECT COUNT(*) AS n FROM (SELECT journal_id, SUM(amount) s FROM ledger_lines GROUP BY journal_id HAVING s != 0)').n, 0, 'books still balance');
  assert.equal((await ok(api('GET', '/api/meta'))).demo, false);
});

test('weekly off-site backup: encrypted copy emailed to the owner, restorable only with the key', async () => {
  const before = (await ok(api('GET', '/api/owner/offsite', { token: owner })));
  assert.equal(before.configured, false);
  assert.equal((await api('POST', '/api/owner/offsite/send', { token: owner })).status, 400, 'needs a key first');
  const k = await ok(api('POST', '/api/owner/offsite/key', { token: owner }));
  assert.match(k.key, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{1,4})+$/, 'handwriting-safe alphabet');
  assert.ok(!JSON.stringify(q.all("SELECT value FROM settings WHERE key = 'offsite_backup'")).includes(k.key.replace(/-/g, '')), 'key stored only encrypted');
  const n0 = H.mails.length;
  const r = await ok(api('POST', '/api/owner/offsite/send', { token: owner }));
  assert.equal(r.sent, true); assert.equal(r.included, 'full');
  const mail = H.mails.slice(n0).find((m) => m.attachments?.length);
  assert.equal(mail.to, H.OWNER.email);
  const buf = Buffer.from(mail.attachments[0].content);
  assert.equal(buf.subarray(0, 5).toString(), 'TWBK1');
  assert.ok(!buf.includes(Buffer.from('SQLite format')), 'database is not readable without the key');
  const M2 = await import('../server/lib/offsite.js');
  assert.throws(() => M2.openBundle(buf, 'A'.repeat(52)), 'wrong key fails');
  assert.ok(M2.openBundle(buf, k.key.toLowerCase().replace(/-/g, ' ')).files.length, 'key accepted in lower case and with spaces');
  // The restore script writes a working database.
  const f = path.join(target, 'b.twbk'); fs.writeFileSync(f, buf);
  const out = path.join(target, 'restored');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/restore-backup.mjs', f, k.key, out], { encoding: 'utf8' });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(out, 'tawseela.db'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, q.get('SELECT COUNT(*) AS n FROM users').n);
  db.close();
  assert.ok(fs.existsSync(path.join(out, '.secret')));
  // Weekly job does not resend before a week has passed.
  assert.equal((await M2.sendOffsiteBackup()).skipped, 'not due');
});
