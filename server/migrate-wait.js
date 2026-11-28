// First start of a new server that is waiting for the data of the old one (AWAIT_MIGRATION=1 and no database yet).
// Serves only a small page where the owner pastes the one-time migration code created on the old server.
// The source address is fixed by this server's configuration (MIGRATION_SOURCE), so nobody can load foreign data.
import http from 'node:http';
import path from 'node:path';
import { ROOT, config } from './config.js';
import { readJson, sendJson, serveStatic } from './lib/http.js';
import { pullFromSource } from './lib/migration.js';

const WEB = path.join(ROOT, 'web');
const tries = new Map();

export function startMigrationWait() {
  const source = process.env.MIGRATION_SOURCE;
  let busy = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      if (url.pathname === '/api/migration/status') return sendJson(res, 200, { waiting: true, source: source || null });
      if (url.pathname === '/api/migration/import' && req.method === 'POST') {
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
        const n = (tries.get(ip) || 0) + 1; tries.set(ip, n);
        if (n > 20) return sendJson(res, 429, { error: 'محاولات كثيرة، انتظر قليلاً' });
        if (!source) return sendJson(res, 500, { error: 'عنوان الخادم القديم غير مضبوط في إعدادات هذا الخادم' });
        if (busy) return sendJson(res, 409, { error: 'النقل جارٍ الآن، انتظر' });
        const body = await readJson(req, 4096);
        const code = String(body.code || '').trim();
        if (!/^mig_[A-Za-z0-9_-]{20,}$/.test(code)) return sendJson(res, 400, { error: 'رمز النقل غير صحيح' });
        busy = true;
        try {
          const r = await pullFromSource(source, code);
          sendJson(res, 200, { ok: true, ...r });
          console.log('[migration] data received — restarting into normal mode');
          setTimeout(() => process.exit(0), 800);
        } catch (e) {
          sendJson(res, 502, { error: e.ar || 'تعذّر نسخ البيانات من الخادم القديم', detail: String(e.message).slice(0, 200) });
        } finally { busy = false; }
        return undefined;
      }
      if (url.pathname.startsWith('/api/')) return sendJson(res, 503, { error: 'الخادم الجديد بانتظار نقل البيانات' });
      const rel = url.pathname.startsWith('/shared/') || url.pathname.startsWith('/migrate/') || url.pathname.startsWith('/icons/') ? decodeURIComponent(url.pathname) : '/migrate/index.html';
      if (!serveStatic(res, WEB, rel)) { res.writeHead(404); res.end('Not found'); }
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: 'خطأ غير متوقع' });
      console.error(e);
    }
    return undefined;
  });
  server.listen(config.port, config.host, () => console.log(`[migration] new server waiting for data from ${source || '(MIGRATION_SOURCE not set)'} on port ${config.port}`));
  return server;
}
