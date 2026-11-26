// HTTP application: routing, auth context, error handling, rate limiting, static web apps.
import http from 'node:http';
import path from 'node:path';
import { ROOT, config } from './config.js';
import { Router, HttpError, readJson, sendJson, serveStatic } from './lib/http.js';
import { loadUser } from './lib/auth.js';
import { registerPublic } from './routes/public.js';
import { registerAuth } from './routes/auth.js';
import { registerCustomer } from './routes/customer.js';
import { registerMerchant } from './routes/merchant.js';
import { registerCourier } from './routes/courier.js';
import { registerAdmin } from './routes/admin.js';

const WEB = path.join(ROOT, 'web');

export function buildRouter() {
  const r = new Router();
  registerPublic(r);
  registerAuth(r);
  registerCustomer(r);
  registerMerchant(r);
  registerCourier(r);
  registerAdmin(r);
  return r;
}

// Sliding-window limiter for auth endpoints (per IP).
const hits = new Map();
function rateLimited(ip, limit = 30, windowMs = 60_000) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > limit;
}

export function createServer({ quiet = false } = {}) {
  const router = buildRouter();
  return http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (url.pathname.startsWith('/api/auth/') && rateLimited(String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'x').split(',')[0].trim(), Number(process.env.AUTH_RATE_LIMIT || 30))) {
          throw new HttpError(429, 'محاولات كثيرة، حاول مرة أخرى بعد دقيقة');
        }
        const m = router.match(req.method, url.pathname);
        if (!m) throw new HttpError(404, 'المسار غير موجود');
        const auth = req.headers.authorization || '';
        const ctx = {
          req, res, params: m.params,
          query: Object.fromEntries(url.searchParams),
          body: ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJson(req, 12 * 1024 * 1024) : {},
          user: auth.startsWith('Bearer ') ? loadUser(auth.slice(7)) : null,
        };
        let result;
        for (const h of m.handlers) result = await h(ctx);
        if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
      } else if (url.pathname.startsWith('/uploads/')) {
        if (!serveStatic(res, config.publicUploads, url.pathname.slice('/uploads/'.length))) throw new HttpError(404, 'Not found');
      } else {
        const rel = decodeURIComponent(url.pathname);
        if (!serveStatic(res, WEB, rel === '/' ? 'index.html' : rel)) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>404</title><body style="font-family:sans-serif;text-align:center;padding:4rem">الصفحة غير موجودة — <a href="/">العودة للرئيسية</a></body></html>');
        }
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'حدث خطأ غير متوقع في الخادم' : e.message, details: e.details });
    } finally {
      if (!quiet && url.pathname.startsWith('/api/') && url.pathname !== '/api/events') {
        res.on('finish', () => console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`));
      }
    }
  });
}
