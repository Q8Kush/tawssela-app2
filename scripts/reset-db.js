// Deletes the local database and re-seeds it (demo data unless SEED_DEMO=false).
import fs from 'node:fs';
import { config } from '../server/config.js';
import { openDb } from '../server/db.js';
import { seed } from '../server/seed.js';

for (const f of [config.dbFile, config.dbFile + '-wal', config.dbFile + '-shm']) fs.rmSync(f, { force: true });
fs.rmSync(config.privateUploads, { recursive: true, force: true });
openDb();
seed({ demo: process.env.SEED_DEMO !== 'false' });
console.log('Database reset and seeded:', config.dbFile);
