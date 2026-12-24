// Entry point: opens the database, seeds on first run, starts the HTTP server.
import { config } from './config.js';
import { openDb, q } from './db.js';
import { backfillRevenueJournals } from './lib/ledger.js';
import { seed } from './seed.js';
import { resetOperations } from './lib/opsreset.js';
import { createServer } from './app.js';
import { startJobs } from './lib/jobs.js';
import { getSetting, setSetting } from './db.js';
import { ensureWabaSubscription } from './lib/whatsapp.js';
import { startAiWorker } from './ai/worker.js';
import fs from 'node:fs';
import { startMigrationWait } from './migrate-wait.js';
import { ensureShowcaseStores } from './lib/showcase.js';
import { ensureOffices } from './lib/offices.js';

// A background promise that fails must never take the whole app down: log it and keep serving.
process.on('unhandledRejection', (e) => console.error('[error] unhandled rejection:', e?.stack || e));
// A truly unexpected crash: log it and exit so the host restarts a clean process within seconds.
process.on('uncaughtException', (e) => { console.error('[fatal] uncaught exception:', e?.stack || e); setTimeout(() => process.exit(1), 100).unref(); });

// A brand-new server set up to receive the old server's data starts in "waiting" mode until the data arrives.
if (process.env.AWAIT_MIGRATION === '1' && !fs.existsSync(config.dbFile)) {
  startMigrationWait();
} else {
  startApp();
}

function startApp() {
openDb();
if (!q.get('SELECT 1 FROM cities LIMIT 1')) {
  console.log('First run — seeding database…');
  seed({ demo: process.env.SEED_DEMO !== 'false' });
}
// Confirmed registration fees / paid campaigns from before ledger v3 are booked once (idempotent).
try { const n = backfillRevenueJournals(); if (n) console.log(`[ledger] booked ${n} earlier fee/campaign payment(s)`); } catch (e) { console.error('[ledger] backfill', e.message); }
// Databases seeded by an earlier version: detect demo data so login hints can show test accounts.
if (getSetting('demo_mode', null) === null) setSetting('demo_mode', !!q.get("SELECT 1 FROM users WHERE phone = '0912000001'"));
// One-time «start from zero» requested by the owner (OPS_RESET_ID env): runs once per id, with a backup first.
if (process.env.OPS_RESET_ID && getSetting('ops_reset_done', '') !== process.env.OPS_RESET_ID) {
  try {
    const r0 = resetOperations();
    setSetting('ops_reset_done', process.env.OPS_RESET_ID);
    q.run("INSERT INTO audit_logs (actor_name, action, entity, details) VALUES ('النظام', 'ops.reset', 'system', ?)", JSON.stringify({ backup: r0.backup }));
    console.log('[ops-reset] done', JSON.stringify(r0));
  } catch (e) { console.error('[ops-reset] failed, nothing was changed', e); }
}
// One-time banner change requested by the owner (18 Dec 2026): the breakfast banner searches «فطور» instead of opening
// a demo store, and the old «خصم 20% على أول طلب» banner is removed. Only rows that still match exactly are touched.
// Test stores for the new sections (owner, 24 Dec 2026): men's fashion, women's fashion, health & beauty — in Atbara, once.
try { const n = ensureOffices(); if (n) console.log(`[offices] made ${n} offices (head office + cities)`); } catch (e) { console.error('[offices]', e.message); }
try { const n = ensureShowcaseStores(); if (n) console.log(`[showcase] added ${n} test store(s) in Atbara`); } catch (e) { console.error('[showcase]', e.message); }
if (!getSetting('fix_banners_20261218', false)) {
  try {
    const b1 = q.run("UPDATE banners SET target_type = 'search', target_value = 'فطور' WHERE title = 'فطور سوداني على كيفك' AND target_type = 'store'").changes;
    const b2 = q.run("DELETE FROM banners WHERE title = 'خصم 20% على أول طلب' AND subtitle LIKE '%WELCOME%'").changes;
    setSetting('fix_banners_20261218', true);
    q.run("INSERT INTO audit_logs (actor_name, action, entity, details) VALUES ('النظام', 'banners.owner_fix', 'banner', ?)", JSON.stringify({ breakfastToSearch: b1, removed20pct: b2 }));
    console.log('[banners-fix]', b1, b2);
  } catch (e) { console.error('[banners-fix] failed', e); }
}
if (process.env.JOBS_DISABLED !== 'true') { startJobs(); startAiWorker(); }

const server = createServer({ quiet: process.env.LOG_REQUESTS === 'false' });
server.listen(config.port, config.host, () => {
  console.log(`\nزول فود | ZOL FOOD running on http://localhost:${config.port}`);
  console.log(`  Customer  → http://localhost:${config.port}/customer/`);
  console.log(`  Merchant  → http://localhost:${config.port}/merchant/`);
  console.log(`  Courier   → http://localhost:${config.port}/courier/`);
  console.log(`  Admin     → http://localhost:${config.port}/admin/\n`);
  ensureWabaSubscription();
});

const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
}
