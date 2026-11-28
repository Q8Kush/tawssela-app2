// Moving the app to a new server (owner only). See lib/migration.js for the full flow.
import fs from 'node:fs';
import { v, parse } from '../lib/validate.js';
import { forbidden } from '../lib/http.js';
import { requireAuth, requireFreshAuth, audit } from '../lib/auth.js';
import { err, limit } from '../lib/security.js';
import { alertOwner } from '../lib/authlog.js';
import {
  createMigrationCode, revokeMigrationCode, migrationCodeInfo, checkMigrationCode, buildManifest, manifestFile,
  handoverState, setHandover, pullFromSource, restartSoon,
} from '../lib/migration.js';

const requireOwner = (ctx) => {
  requireAuth(ctx);
  if (ctx.user.role !== 'super_admin' || !ctx.user.session) throw forbidden();
};
const badCode = () => err(403, 'رمز النقل غير صالح أو انتهت صلاحيته', 'Invalid or expired migration code.');

export function registerMigration(r) {
  // ---- Owner: status and controls ----
  r.get('/api/owner/migration', requireOwner, () => ({
    code: migrationCodeInfo(),
    handover: handoverState(),
    // This server was set up to receive data from an old server.
    source: process.env.MIGRATION_SOURCE || null,
  }));
  r.post('/api/owner/migration/code', requireOwner, requireFreshAuth, ({ user, ip, ua }) => {
    const c = createMigrationCode();
    audit(user, 'migration.code_created', 'system', null, { expiresAt: c.expiresAt });
    alertOwner('تم إنشاء رمز نقل الخادم', 'رمز النقل يسمح لخادم جديد بنسخ كل البيانات خلال 3 ساعات. إذا لم تكن أنت، ألغِه فوراً من صفحة الأمان.', { ip, ua });
    return c;
  });
  r.post('/api/owner/migration/code/revoke', requireOwner, ({ user }) => {
    revokeMigrationCode();
    audit(user, 'migration.code_revoked', 'system', null, {});
    return { ok: true };
  });
  r.post('/api/owner/migration/handover', requireOwner, requireFreshAuth, ({ user, body, ip, ua }) => {
    const b = parse({ mode: v.oneOf(['off', 'readonly', 'redirect']), target: v.str({ max: 200, optional: true }) }, body);
    let target = null;
    if (b.mode === 'redirect') {
      target = String(b.target || '').replace(/\/+$/, '');
      if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(target)) throw err(400, 'اكتب عنوان الخادم الجديد كاملاً ويبدأ بـ https://', 'Enter the full new server address starting with https://');
      if (process.env.PUBLIC_URL && target === process.env.PUBLIC_URL.replace(/\/+$/, '')) throw err(400, 'هذا هو عنوان الخادم الحالي نفسه', 'That is this server.');
    }
    const h = setHandover(b.mode, target);
    audit(user, 'migration.handover', 'system', null, h);
    alertOwner('تغيير وضع نقل الخادم', b.mode === 'off' ? 'عاد الخادم للعمل العادي.' : b.mode === 'readonly' ? 'الخادم القديم أصبح للقراءة فقط استعداداً للنسخة النهائية.' : `الخادم القديم يحوّل الزوار إلى ${target}`, { ip, ua });
    return h;
  });

  // ---- Old server: hand the data to the new server (authorised by the one-time code) ----
  r.post('/api/migration/manifest', async ({ body, ip, ua }) => {
    limit(`mig-manifest:${ip}`, 10, 3600e3);
    if (!checkMigrationCode(body?.code)) throw badCode();
    const m = await buildManifest();
    alertOwner('خادم جديد نسخ بيانات التطبيق', `تم تجهيز نسخة من ${m.files.length} ملف (${Math.round(m.totalBytes / 1024)} كيلوبايت) باستخدام رمز النقل.`, { ip, ua });
    return m;
  });
  r.post('/api/migration/file', ({ body, ip, res }) => {
    limit(`mig-file:${ip}`, 20000, 3600e3);
    if (!checkMigrationCode(body?.code)) throw badCode();
    const abs = manifestFile(String(body?.id || ''), String(body?.path || ''));
    if (!abs || !fs.existsSync(abs)) throw err(404, 'الملف غير موجود في هذه النسخة', 'File not in this snapshot.');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(abs).size, 'Cache-Control': 'no-store' });
    return new Promise((resolve, reject) => { fs.createReadStream(abs).on('error', reject).on('end', resolve).pipe(res); });
  });

  // ---- New server: copy the latest data again (final sync before switching) ----
  r.post('/api/owner/migration/resync', requireOwner, requireFreshAuth, async ({ user, body, ip, ua }) => {
    const source = process.env.MIGRATION_SOURCE;
    if (!source) throw err(400, 'هذا الخادم غير مُعدّ لاستقبال بيانات من خادم قديم', 'This server is not set up to receive data.');
    const b = parse({ code: v.str({ min: 10, max: 100 }) }, body);
    limit(`mig-resync:${user.id}`, 5, 3600e3);
    let r0;
    try { r0 = await pullFromSource(source, b.code); } catch (e) { throw err(502, e.ar || 'تعذّر نسخ البيانات من الخادم القديم', e.message); }
    audit(user, 'migration.resync', 'system', null, r0);
    alertOwner('تمت مزامنة البيانات من الخادم القديم', `تم نسخ ${r0.files} ملف. سيُعاد تشغيل الخادم خلال ثوانٍ.`, { ip, ua });
    restartSoon();
    return { ok: true, ...r0, restarting: true };
  });
}
