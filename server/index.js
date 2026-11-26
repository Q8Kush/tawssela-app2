// Entry point: opens the database, seeds on first run, starts the HTTP server.
import { config } from './config.js';
import { openDb, q } from './db.js';
import { seed } from './seed.js';
import { createServer } from './app.js';

openDb();
if (!q.get('SELECT 1 FROM cities LIMIT 1')) {
  console.log('First run — seeding database…');
  seed({ demo: process.env.SEED_DEMO !== 'false' });
}

const server = createServer({ quiet: process.env.LOG_REQUESTS === 'false' });
server.listen(config.port, config.host, () => {
  console.log(`\nتوصيلة | Tawseela running on http://localhost:${config.port}`);
  console.log(`  Customer  → http://localhost:${config.port}/customer/`);
  console.log(`  Merchant  → http://localhost:${config.port}/merchant/`);
  console.log(`  Courier   → http://localhost:${config.port}/courier/`);
  console.log(`  Admin     → http://localhost:${config.port}/admin/\n`);
});

const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
