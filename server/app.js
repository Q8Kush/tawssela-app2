// HTTP application: routing, auth context, error handling, rate limiting, static web apps.
import http from 'node:http';
import path from 'node:path';
import { ROOT, config } from './config.js';
import { Router, HttpError, readJson, sendJson, serveStatic } from './lib/http.js';
import { loadUser } from './lib/auth.js';
import { notePresence } from './lib/offices.js';
import { gate as fraudGate, strike, noteRefusal } from './lib/fraud.js';
import { clientIp, userAgent, hit } from './lib/security.js';
import { registerOwner } from './routes/owner.js';
import { registerOtp } from './routes/otp.js';
import { registerPublic } from './routes/public.js';
import { registerAuth } from './routes/auth.js';
import { registerCustomer } from './routes/customer.js';
import { registerMerchant } from './routes/merchant.js';
import { registerCourier } from './routes/courier.js';
import { registerAdmin } from './routes/admin.js';
import { registerComplaints } from './routes/complaints.js';
import { registerChat } from './routes/chat.js';
import { registerAi } from './routes/ai.js';
import { registerMigration } from './routes/migration.js';
import { registerVoice } from './routes/voice.js';
import { registerOffices } from './routes/offices.js';
import { handoverState, handoverGuard } from './lib/migration.js';

const WEB = path.join(ROOT, 'web');
const readRaw = (req) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > 2 * 1024 * 1024) { req.destroy(); reject(new HttpError(413, 'حجم الطلب كبير جداً')); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
});

export function buildRouter() {
  const r = new Router();
  registerPublic(r);
  registerAuth(r);
  registerVoice(r);
  registerOffices(r);
  registerOtp(r);
  registerOwner(r);
  registerCustomer(r);
  registerMerchant(r);
  registerCourier(r);
  registerAdmin(r);
  registerComplaints(r);
  registerChat(r);
  registerAi(r);
  registerMigration(r);
  return r;
}


export function createServer({ quiet = false } = {}) {
  const router = buildRouter();
  return http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    let reqUser = null;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    const ip = clientIp(req);
    try {
      // While moving to a new server the old one can be read-only or send everyone to the new address.
      if (handoverState().mode !== 'off') {
        const raw = handoverState().mode === 'redirect' && url.pathname.startsWith('/api/webhooks/') && !['GET', 'HEAD'].includes(req.method)
          ? await readRaw(req) : undefined;
        if (await handoverGuard(req, res, url, raw)) return;
      }
      if (url.pathname.startsWith('/api/')) {
        // API budget against abuse/scraping. Signed-in requests are counted per account; anonymous ones per IP with a
        // higher ceiling, because Sudanese mobile networks put many real users behind one shared IP (CGNAT).
        const bearer = String(req.headers.authorization || '');
        const who = bearer.startsWith('Bearer ') && bearer.length > 20 ? `tok:${bearer.slice(-24)}` : `ip:${ip}`;
        // The per-IP ceiling always applies (so made-up tokens cannot dodge it); real accounts also get their own budget.
        if (hit(`api:ip:${ip}`, Number(process.env.API_IP_RATE_LIMIT || 3000), 60_000)
          || (who.startsWith('tok:') && hit(`api:${who}`, Number(process.env.API_RATE_LIMIT || 600), 60_000))) throw new HttpError(429, 'طلبات كثيرة جداً، حاول بعد قليل');
        // Sign-in endpoints also have per-phone / per-account limits; this per-IP ceiling only stops floods.
        if (/^\/api\/(auth|owner)\//.test(url.pathname) && hit(`auth:${ip}`, Number(process.env.AUTH_RATE_LIMIT || 120), 60_000)) {
          throw Object.assign(new HttpError(429, 'محاولات كثيرة، حاول مرة أخرى بعد دقيقة'), { en: 'Too many attempts, try again in a minute.' });
        }
        // Same-origin enforcement for state-changing requests sent by browsers (defence in depth; tokens are not cookies).
        const origin = req.headers.origin;
        if (origin && !['GET', 'HEAD'].includes(req.method) && !url.pathname.startsWith('/api/webhooks/')) {
          const host = req.headers['x-forwarded-host'] || req.headers.host;
          try { if (new URL(origin).host !== host) throw new HttpError(403, 'طلب من مصدر غير مسموح'); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(403, 'طلب من مصدر غير مسموح'); }
        }
        const m = router.match(req.method, url.pathname);
        if (!m) throw new HttpError(404, 'المسار غير موجود');
        const auth = req.headers.authorization || '';
        reqUser = auth.startsWith('Bearer ') ? loadUser(auth.slice(7)) : null;
        fraudGate(reqUser, req.method, url.pathname); // a blocked account can only read and talk to the management
        // «شوف بعينه» sessions only read: nothing can be changed from them (signing out ends them).
        if (reqUser?.readOnly && !['GET', 'HEAD'].includes(req.method) && url.pathname !== '/api/auth/logout') throw new HttpError(403, '👁 وضع المشاهدة فقط — ما بتقدر تغيّر حاجة من شاشة الموظف');
        try { notePresence(reqUser); } catch (e) { console.error('[presence]', e.message); }
        const ctx = {
          req, res, params: m.params,
          query: Object.fromEntries(url.searchParams), ip, ua: userAgent(req),
          body: ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJson(req, 12 * 1024 * 1024) : {},
          user: reqUser,
        };
        let result;
        for (const h of m.handlers) result = await h(ctx);
        if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
      } else if (url.pathname.startsWith('/uploads/')) {
        if (!serveStatic(res, config.publicUploads, url.pathname.slice('/uploads/'.length), { req })) throw new HttpError(404, 'Not found');
      } else {
        const rel = decodeURIComponent(url.pathname);
        if (!serveStatic(res, WEB, rel === '/' ? 'index.html' : rel, { req })) {
          if (/\.(js|mjs|css|map|json|png|jpe?g|webp|svg|ico|woff2?)$/i.test(rel)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>404</title><body style="font-family:sans-serif;text-align:center;padding:4rem">الصفحة غير موجودة — <a href="/">العودة للرئيسية</a></body></html>');
        }
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      try {
        if (e?.strike) strike(e.strike.user, e.strike.kind, e.strike.detail); // after any rollback, so it is kept
        noteRefusal(reqUser, status, url.pathname);
      } catch (x) { console.error('[fraud]', x.message); }
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'حدث خطأ غير متوقع في الخادم' : e.message, errorEn: status === 500 ? 'Unexpected server error' : (e.en ?? (status === 400 ? 'Please check the entered data.' : status === 403 ? 'You do not have permission for this action.' : status === 401 ? 'Please sign in.' : undefined)), details: e.details });
    } finally {
      if (!quiet && url.pathname.startsWith('/api/') && url.pathname !== '/api/events') {
        res.on('finish', () => console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`));
      }
    }
  });
}
