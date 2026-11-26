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
  dbFile: process.env.DB_FILE || path.join(dataDir, 'tawseela.db'),
  publicUploads: path.join(dataDir, 'uploads', 'public'),
  privateUploads: path.join(dataDir, 'uploads', 'private'),
  secret: loadSecret(),
  tokenTtlHours: Number(process.env.TOKEN_TTL_HOURS || 24 * 14),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 5) * 1024 * 1024,
  adminPhone: process.env.ADMIN_PHONE || '0900000000',
  adminPassword: process.env.ADMIN_PASSWORD || 'Admin@12345',
  timezoneOffsetHours: Number(process.env.TZ_OFFSET_HOURS || 2), // Africa/Khartoum = UTC+2
};
