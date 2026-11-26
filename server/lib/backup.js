// Consistent SQLite snapshots (VACUUM INTO) kept on the data volume; the newest N are retained.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb } from '../db.js';

export const backupDir = () => path.join(config.dataDir, 'backups');
const KEEP = Number(process.env.BACKUP_KEEP || 14);

export function listBackups() {
  const dir = backupDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^tawseela-\d{8}-\d{6}\.db$/.test(f))
    .map((f) => { const st = fs.statSync(path.join(dir, f)); return { name: f, size: st.size, created_at: st.mtime.toISOString() }; })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function createBackup() {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const name = `tawseela-${stamp}.db`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) getDb().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(dir, old.name), { force: true });
  return { name, size: fs.statSync(file).size };
}

export function backupPath(name) {
  if (!/^tawseela-\d{8}-\d{6}\.db$/.test(name)) return null;
  const f = path.join(backupDir(), name);
  return fs.existsSync(f) ? f : null;
}
