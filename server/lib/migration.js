// Server-to-server migration (for example Railway → the owner's own free server) without losing data and without
// anyone copying secrets by hand.
//
// Source (old server):
//   • The owner creates a one-time migration code (fresh sign-in + MFA required). Only a hash is stored; it expires.
//   • With that code, the new server asks for a manifest: a consistent snapshot of the database (VACUUM INTO), the
//     signing secret file, uploaded files and the app's configuration (env), then downloads each file and verifies
//     its SHA-256. Every pull alerts the owner.
//   • Handover modes: "readonly" blocks changes during the final copy; "redirect" sends visitors to the new address
//     and forwards WhatsApp webhooks there, so nothing is lost while Meta's settings are updated.
// Target (new server):
//   • Downloads into DATA_DIR/.incoming and marks it complete; the process restarts and config.js swaps it into place
//     before the database is opened. The previous database is kept as a backup.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { getDb, getSetting, setSetting } from '../db.js';
import { randomToken, sha256, safeEqual } from './security.js';

// Configuration copied to the new server. Host-specific values (address, port, data folder) are never copied.
export const ENV_KEYS = [
  'JWT_SECRET', 'ADMIN_PHONE', 'ADMIN_IDLE_MIN', 'ADMIN_SESSION_HOURS', 'REAUTH_WINDOW_MIN', 'TOKEN_TTL_HOURS', 'TZ_OFFSET_HOURS',
  'MAX_UPLOAD_MB', 'BACKUP_KEEP', 'API_RATE_LIMIT', 'AUTH_RATE_LIMIT', 'OTP_HOURLY_CAP', 'SEED_DEMO', 'VAPID_SUBJECT',
  'EMAIL_FROM', 'RESEND_API_KEY',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_DAILY_TOKEN_CAP', 'AI_MONTHLY_TOKEN_CAP',
  'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_API_VERSION', 'WHATSAPP_APP_SECRET', 'WHATSAPP_BUSINESS_NUMBER', 'WHATSAPP_OTP_MODE', 'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_TEMPLATE_HAS_BUTTON', 'WHATSAPP_TEMPLATE_LANG', 'WHATSAPP_TEMPLATE_NAME', 'WHATSAPP_WABA_ID', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
];
const CODE_TTL_MS = 3 * 3600e3;
const SKIP_DIRS = new Set(['.migration', '.incoming', 'backups']);

// ---------------- Source side ----------------
export function createMigrationCode() {
  const code = `mig_${randomToken(30)}`;
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  setSetting('migration_code', { hash: sha256(code), expiresAt, createdAt: new Date().toISOString(), pulls: 0 });
  return { code, expiresAt };
}
export const revokeMigrationCode = () => setSetting('migration_code', null);
export function migrationCodeInfo() {
  const c = getSetting('migration_code', null);
  return c && Date.parse(c.expiresAt) > Date.now() ? { active: true, expiresAt: c.expiresAt, pulls: c.pulls || 0, lastPullAt: c.lastPullAt || null } : { active: false };
}
export function checkMigrationCode(code) {
  const c = getSetting('migration_code', null);
  if (!c || typeof code !== 'string' || code.length > 100 || Date.parse(c.expiresAt) <= Date.now()) return false;
  return safeEqual(sha256(code), c.hash);
}

let current = null; // { id, files: Map(path -> absolute file) }

function walk(dir, base, out) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const rel = path.posix.join(base, e.name);
    if (e.isDirectory()) walk(abs, rel, out);
    else if (e.isFile()) out.push([rel, abs]);
  }
}
const fileSha = (abs) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(abs).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

/** Take a consistent snapshot and describe everything the new server needs. */
export async function buildManifest() {
  const work = path.join(config.dataDir, '.migration');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const snap = path.join(work, 'tawseela.db');
  getDb().exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
  const entries = [['tawseela.db', snap]];
  const secretFile = path.join(config.dataDir, '.secret');
  if (fs.existsSync(secretFile)) entries.push(['.secret', secretFile]);
  for (const e of fs.readdirSync(config.dataDir, { withFileTypes: true })) {
    if (e.isDirectory() && !SKIP_DIRS.has(e.name)) walk(path.join(config.dataDir, e.name), e.name, entries);
  }
  const files = [];
  for (const [rel, abs] of entries) files.push({ path: rel, size: fs.statSync(abs).size, sha256: await fileSha(abs) });
  current = { id: randomToken(12), files: new Map(entries) };
  const env = {};
  for (const k of ENV_KEYS) if (process.env[k] !== undefined && process.env[k] !== '') env[k] = process.env[k];
  const c = getSetting('migration_code', null);
  if (c) setSetting('migration_code', { ...c, pulls: (c.pulls || 0) + 1, lastPullAt: new Date().toISOString() });
  return { id: current.id, createdAt: new Date().toISOString(), files, env, totalBytes: files.reduce((s, f) => s + f.size, 0) };
}
export function manifestFile(id, rel) {
  if (!current || current.id !== id) return null;
  return current.files.get(rel) || null;
}

// ---------------- Handover (source side) ----------------
let handover = null;
export function handoverState() {
  if (handover === null) handover = getSetting('migration_handover', { mode: 'off' }) || { mode: 'off' };
  return handover;
}
export function setHandover(mode, target = null) {
  handover = mode === 'off' ? { mode: 'off' } : { mode, target, since: new Date().toISOString() };
  setSetting('migration_handover', handover);
  return handover;
}
const ALWAYS_ALLOWED = /^\/api\/(migration\/|owner\/|auth\/login|me$|meta$)/;

/** Called for every request before routing. Returns true when the request was fully answered here. */
export async function handoverGuard(req, res, url, rawBody) {
  const h = handoverState();
  if (h.mode === 'off') return false;
  const isApi = url.pathname.startsWith('/api/');
  if (h.mode === 'readonly') {
    if (!isApi || ['GET', 'HEAD'].includes(req.method) || ALWAYS_ALLOWED.test(url.pathname) || url.pathname.startsWith('/api/webhooks/')) return false;
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '120' });
    res.end(JSON.stringify({ error: 'نقوم بنقل التطبيق لخادم أسرع الآن. حاول مرة أخرى بعد دقائق قليلة.', errorEn: 'We are moving to a new server. Please try again in a few minutes.' }));
    return true;
  }
  // redirect mode
  if (url.pathname.startsWith('/api/webhooks/')) {
    // Keep WhatsApp working: pass Meta's signed request through unchanged to the new server.
    try {
      const r = await fetch(`${h.target}${url.pathname}${url.search}`, {
        method: req.method,
        headers: { 'content-type': req.headers['content-type'] || 'application/json', ...(req.headers['x-hub-signature-256'] ? { 'x-hub-signature-256': req.headers['x-hub-signature-256'] } : {}) },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : rawBody,
        signal: AbortSignal.timeout(15000),
      });
      const text = await r.text();
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain' });
      res.end(text);
    } catch (e) {
      console.error('[migration] webhook forward failed', e.message);
      res.writeHead(502); res.end('forward failed');
    }
    return true;
  }
  if (ALWAYS_ALLOWED.test(url.pathname) && url.pathname.startsWith('/api/owner/')) return false;
  if (isApi) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'انتقل تطبيق زول فود لعنوان جديد. افتح التطبيق من الرابط الجديد.', errorEn: 'Tawseela has moved to a new address.', details: { movedTo: h.target } }));
    return true;
  }
  // The owner can still open the old admin panel (to switch the mode back); everything else moves.
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/shared/') || url.pathname.startsWith('/icons/')) return false;
  res.writeHead(302, { Location: `${h.target}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' });
  res.end();
  return true;
}

// ---------------- Target side ----------------
const safeRel = (rel) => {
  const n = path.posix.normalize(String(rel));
  if (!n || n.startsWith('/') || n.startsWith('..') || n.includes('\0') || n.split('/').some((p) => p === '..')) return null;
  return n;
};

/**
 * Pull everything from the source server into DATA_DIR/.incoming and mark it complete.
 * The swap happens on the next start (see applyIncomingMigration in config.js).
 */
export async function pullFromSource(source, code, { dataDir = config.dataDir, log = console.log } = {}) {
  const base = String(source || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw Object.assign(new Error('bad source'), { ar: 'عنوان الخادم القديم غير صالح' });
  const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10 * 60e3) });
  const mr = await post('/api/migration/manifest', { code });
  const manifest = await mr.json().catch(() => ({}));
  if (!mr.ok) throw Object.assign(new Error(manifest.error || `manifest ${mr.status}`), { ar: manifest.error || 'رفض الخادم القديم رمز النقل' });
  if (!manifest.files?.some((f) => f.path === 'tawseela.db')) throw Object.assign(new Error('no database'), { ar: 'لم يرسل الخادم القديم قاعدة البيانات' });
  const incoming = path.join(dataDir, '.incoming');
  fs.rmSync(incoming, { recursive: true, force: true });
  fs.mkdirSync(incoming, { recursive: true, mode: 0o700 });
  let bytes = 0;
  for (const f of manifest.files) {
    const rel = safeRel(f.path);
    if (!rel) throw Object.assign(new Error(`unsafe path ${f.path}`), { ar: 'مسار ملف غير آمن في بيانات النقل' });
    const dest = path.join(incoming, 'files', rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const r = await post('/api/migration/file', { code, id: manifest.id, path: f.path });
    if (!r.ok || !r.body) throw Object.assign(new Error(`file ${f.path}: ${r.status}`), { ar: `تعذّر تنزيل الملف ${f.path}` });
    await pipeline(r.body, fs.createWriteStream(dest, { mode: 0o600 }));
    const got = await fileSha(dest);
    if (got !== f.sha256) throw Object.assign(new Error(`checksum ${f.path}`), { ar: `الملف ${f.path} وصل ناقصاً أو تالفاً` });
    bytes += f.size;
  }
  fs.writeFileSync(path.join(incoming, 'env.json'), JSON.stringify(manifest.env || {}), { mode: 0o600 });
  fs.writeFileSync(path.join(incoming, 'COMPLETE'), JSON.stringify({ source: base, manifestId: manifest.id, files: manifest.files.length, bytes, at: new Date().toISOString() }));
  log(`[migration] pulled ${manifest.files.length} files (${bytes} bytes) from ${base}`);
  return { files: manifest.files.length, bytes, envKeys: Object.keys(manifest.env || {}).length };
}

/** Restart the process so the swap happens before the database is opened (systemd restarts it). */
export function restartSoon(ms = 800) {
  if (process.env.NODE_ENV === 'test') return;
  setTimeout(() => process.exit(0), ms).unref();
}
