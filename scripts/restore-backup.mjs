#!/usr/bin/env node
// Restore an encrypted Tawseela backup (.twbk, emailed weekly to the owner) into a folder.
// Usage: node scripts/restore-backup.mjs <backup.twbk> <backup-key> <output-folder>
// Then start the app with DATA_DIR=<output-folder> (or use the server migration tools to move it to a server).
import fs from 'node:fs';
import path from 'node:path';

const [file, key, out] = process.argv.slice(2);
if (!file || !key || !out) {
  console.error('Usage: node scripts/restore-backup.mjs <backup.twbk> <backup-key> <output-folder>');
  process.exit(1);
}
process.env.DATA_DIR = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'tw-restore-')); // keep config.js away from real data
const { openBundle } = await import('../server/lib/offsite.js');
const { header, files } = openBundle(fs.readFileSync(file), key);
for (const f of files) {
  const rel = path.posix.normalize(f.path);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`unsafe path ${f.path}`);
  const dest = path.join(out, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, f.data, { mode: 0o600 });
}
console.log(`Restored ${files.length} files from the backup of ${header.at} into ${out}`);
