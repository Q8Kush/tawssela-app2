import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency). Real environment variables win.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const dbFileDefault = process.env.DB_FILE || path.join(dataDir, 'tawseela.db');

/**
 * Finish a server migration: files pulled from the old server into DATA_DIR/.incoming (see lib/migration.js) are
 * swapped into place here, before the signing secret is read and before the database is opened.
 * The database that was here before is kept under backups/.
 */
function applyIncomingMigration() {
  const incoming = path.join(dataDir, '.incoming');
  if (!fs.existsSync(path.join(incoming, 'COMPLETE'))) return;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const files = path.join(incoming, 'files');
  const backups = path.join(dataDir, 'backups');
  fs.mkdirSync(backups, { recursive: true });
  for (const ext of ['', '-wal', '-shm']) {
    if (fs.existsSync(dbFileDefault + ext)) fs.renameSync(dbFileDefault + ext, path.join(backups, `pre-migration-${stamp}.db${ext}`));
  }
  fs.mkdirSync(path.dirname(dbFileDefault), { recursive: true });
  fs.renameSync(path.join(files, 'tawseela.db'), dbFileDefault);
  if (fs.existsSync(path.join(files, '.secret'))) fs.renameSync(path.join(files, '.secret'), path.join(dataDir, '.secret'));
  for (const e of fs.readdirSync(files, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dest = path.join(dataDir, e.name);
    if (fs.existsSync(dest)) fs.renameSync(dest, path.join(dataDir, `.${e.name}.pre-migration-${stamp}`));
    fs.renameSync(path.join(files, e.name), dest);
  }
  fs.renameSync(path.join(incoming, 'env.json'), path.join(dataDir, '.env.imported'));
  fs.chmodSync(path.join(dataDir, '.env.imported'), 0o600);
  const info = fs.readFileSync(path.join(incoming, 'COMPLETE'), 'utf8');
  fs.rmSync(incoming, { recursive: true, force: true });
  console.log(`[migration] applied data from the old server: ${info}`);
}
try { applyIncomingMigration(); } catch (e) { console.error('[migration] could not apply incoming data', e); }

// Configuration imported from the old server. Variables set on this server always win.
try {
  const imported = JSON.parse(fs.readFileSync(path.join(dataDir, '.env.imported'), 'utf8'));
  for (const [k, val] of Object.entries(imported)) if (process.env[k] === undefined && typeof val === 'string') process.env[k] = val;
} catch { /* no imported configuration */ }

function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(dataDir, '.secret');
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

export const config = {
  port: Number(process.env.PORT || 8080),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  dbFile: dbFileDefault,
  publicUploads: path.join(dataDir, 'uploads', 'public'),
  privateUploads: path.join(dataDir, 'uploads', 'private'),
  secret: loadSecret(),
  tokenTtlHours: Number(process.env.TOKEN_TTL_HOURS || 24 * 14),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 5) * 1024 * 1024,
  adminPhone: process.env.ADMIN_PHONE || '0900000000',
  timezoneOffsetHours: Number(process.env.TZ_OFFSET_HOURS || 2), // Africa/Khartoum = UTC+2
};
