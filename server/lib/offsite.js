// Off-site backup: once a week a complete, compressed and encrypted copy of the data is emailed to the owner, so the
// business survives even if the server and its disk are lost. Zero cost (Resend's free tier).
//
// • Encryption: AES-256-GCM with a random 256-bit key shown to the owner ONCE. The server keeps the key only
//   encrypted with its own secret (to make the weekly copies); the copy in the owner's mailbox is useless without it.
// • File format (.twbk): "TWBK1" | iv(12) | tag(16) | AES-GCM( gzip( header-line JSON + raw file bytes ) ).
// • Restore: scripts/restore-backup.mjs <file.twbk> <key> <folder>.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { q, getDb, getSetting, setSetting } from '../db.js';
import { encrypt, decrypt } from './security.js';
import { sendMail, mailConfigured } from './mailer.js';

const MAGIC = Buffer.from('TWBK1');
const WEEK_MS = 7 * 24 * 3600e3;
const MAX_ATTACHMENT = 28 * 1024 * 1024; // Resend: 40 MB per email after base64 (+33%)
const fingerprint = (key) => crypto.createHash('sha256').update(fromB32(key)).digest('hex').slice(0, 8).toUpperCase();
// The key is written down by hand, so it uses Crockford base32: capitals and digits without look-alikes (no I, L, O, U).
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function toB32(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function fromB32(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid key');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const groupKey = (k) => k.match(/.{1,4}/g).join('-');

export function offsiteStatus() {
  const s = getSetting('offsite_backup', null);
  return {
    configured: !!s?.keyEnc, mail: mailConfigured(), fingerprint: s?.fingerprint || null, createdAt: s?.createdAt || null,
    lastSentAt: s?.lastSentAt || null, lastSize: s?.lastSize || null, lastIncluded: s?.lastIncluded || null, lastError: s?.lastError || null,
  };
}

/** Create (or replace) the backup key. Returned once, formatted for writing down. */
export function createOffsiteKey() {
  const raw = toB32(crypto.randomBytes(32)); // 52 characters
  const prev = getSetting('offsite_backup', {}) || {};
  setSetting('offsite_backup', { ...prev, keyEnc: encrypt(raw), fingerprint: fingerprint(raw), createdAt: new Date().toISOString(), lastSentAt: null });
  return { key: groupKey(raw), fingerprint: fingerprint(raw) };
}


function walk(dir, base, out) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name), rel = path.posix.join(base, e.name);
    if (e.isDirectory()) walk(abs, rel, out); else if (e.isFile()) out.push([rel, abs]);
  }
}

/** Build the encrypted bundle. Uploads are included when everything fits in one email. */
export function buildBundle(rawKey) {
  const key = fromB32(rawKey);
  if (key.length !== 32) throw new Error('invalid key');
  const tmp = path.join(config.dataDir, '.migration', `offsite-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true, mode: 0o700 });
  getDb().exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  try {
    const core = [['tawseela.db', tmp]];
    const secret = path.join(config.dataDir, '.secret');
    if (fs.existsSync(secret)) core.push(['.secret', secret]);
    const uploads = [];
    walk(path.join(config.dataDir, 'uploads'), 'uploads', uploads);
    const pack = (entries) => {
      const header = Buffer.from(`${JSON.stringify({ v: 1, at: new Date().toISOString(), files: entries.map(([p, a]) => ({ path: p, size: fs.statSync(a).size })) })}\n`);
      const gz = zlib.gzipSync(Buffer.concat([header, ...entries.map(([, a]) => fs.readFileSync(a))]), { level: 9 });
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(gz), c.final()]);
      return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
    };
    let bundle = pack([...core, ...uploads]);
    let included = 'full';
    if (bundle.length > MAX_ATTACHMENT) { bundle = pack(core); included = 'database'; }
    return { bundle, included, files: included === 'full' ? core.length + uploads.length : core.length };
  } finally { fs.rmSync(tmp, { force: true }); }
}

/** Decrypt a bundle back into { header, files: [{ path, data }] }. Used by the restore script and tests. */
export function openBundle(buf, rawKey) {
  const key = fromB32(rawKey);
  if (key.length !== 32) throw new Error('invalid key');
  if (!buf.subarray(0, 5).equals(MAGIC)) throw new Error('not a Tawseela backup file');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(5, 17));
  d.setAuthTag(buf.subarray(17, 33));
  const plain = zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(33)), d.final()]));
  const nl = plain.indexOf(10);
  const header = JSON.parse(plain.subarray(0, nl).toString('utf8'));
  let off = nl + 1;
  const files = header.files.map((f) => { const data = plain.subarray(off, off + f.size); off += f.size; return { path: f.path, data }; });
  return { header, files };
}

/** Email the weekly copy to the owner (or now, when forced). */
export async function sendOffsiteBackup({ force = false } = {}) {
  const s = getSetting('offsite_backup', null);
  if (!s?.keyEnc) return { skipped: 'no key' };
  if (!force && s.lastSentAt && Date.now() - Date.parse(s.lastSentAt) < WEEK_MS) return { skipped: 'not due' };
  const owner = q.get('SELECT email FROM owner_auth LIMIT 1');
  if (!owner?.email || !mailConfigured()) return { skipped: 'no email' };
  const day = new Date().toISOString().slice(0, 10);
  let r;
  try { r = buildBundle(decrypt(s.keyEnc)); } catch (e) {
    setSetting('offsite_backup', { ...s, lastError: `build: ${e.message}`.slice(0, 200) });
    throw e;
  }
  const ok = await sendMail({
    to: owner.email,
    subject: `زول فود — النسخة الاحتياطية الأسبوعية ${day}`,
    text: `مرفق نسخة احتياطية مشفّرة من بيانات زول فود بتاريخ ${day}.\n\n`
      + `المحتوى: ${r.included === 'full' ? 'قاعدة البيانات وكل الملفات المرفوعة' : 'قاعدة البيانات (الملفات المرفوعة أكبر من حجم البريد)'}.\n`
      + `الحجم: ${(r.bundle.length / 1048576).toFixed(1)} ميجابايت · بصمة المفتاح: ${s.fingerprint}\n\n`
      + 'الملف ما بيتفتح إلا بمفتاح النسخ الاحتياطي اللي حفظته عند التفعيل. احتفظ بالرسالة دي، وما تشارك المفتاح مع أي زول.\n'
      + 'للاستعادة: scripts/restore-backup.mjs <الملف> <المفتاح> <مجلد>\n\n'
      + `Encrypted weekly backup of ZOL FOOD (${day}). Key fingerprint ${s.fingerprint}. Restore with scripts/restore-backup.mjs.`,
    attachments: [{ filename: `tawseela-backup-${day}.twbk`, content: r.bundle }],
  });
  const next = { ...s, lastError: ok ? null : 'email not accepted' };
  if (ok) Object.assign(next, { lastSentAt: new Date().toISOString(), lastSize: r.bundle.length, lastIncluded: r.included });
  setSetting('offsite_backup', next);
  console.log(`[backup] off-site copy ${ok ? 'emailed' : 'FAILED'} (${r.bundle.length} bytes, ${r.included})`);
  return { sent: ok, size: r.bundle.length, included: r.included, files: r.files };
}
