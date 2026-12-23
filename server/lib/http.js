// Tiny HTTP framework: router with params, JSON bodies, typed errors, static files.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

export class HttpError extends Error {
  /** @param {number} status @param {string} message @param {object} [details] */
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const bad = (msg, details) => new HttpError(400, msg, details);
export const forbidden = (msg = 'ليس لديك صلاحية لتنفيذ هذا الإجراء') => new HttpError(403, msg);
export const notFound = (msg = 'العنصر غير موجود') => new HttpError(404, msg);
export const conflict = (msg) => new HttpError(409, msg);

export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, ...handlers) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  put(p, ...h) { this.add('PUT', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  delete(p, ...h) { this.add('DELETE', p, ...h); }
  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = pathname.match(r.re);
      if (m) {
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return { handlers: r.handlers, params };
      }
    }
    return null;
  }
}

export function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'حجم الطلب كبير جداً')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks);
      try { const v = JSON.parse(raw.toString('utf8')); if (v && typeof v === 'object') Object.defineProperty(v, '__raw', { value: raw, enumerable: false }); resolve(v); }
      catch { reject(bad('صيغة JSON غير صالحة')); }
    });
    req.on('error', reject);
  });
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json', '.m4a': 'audio/mp4',
};
export const mimeFor = (p) => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';

// Content Security Policy for the web apps: no inline scripts, no framing, only our origin + the map/font CDNs.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com https://maps.googleapis.com https://maps.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://tiles.openfreemap.org https://unpkg.com https://maps.googleapis.com https://maps.gstatic.com",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// Text files are compressed once per version (brotli, else gzip) and kept in memory; every file carries an ETag so a
// phone that already has it gets «304 not modified» (a few bytes) instead of the whole file again — this matters a lot
// on slow, expensive mobile data.
const COMPRESSIBLE = /\.(js|mjs|css|html|json|svg|webmanifest|txt|map)$/i;
const zcache = new Map(); // file -> { key, br, gz }
function compressed(file, st, enc) {
  const key = `${st.size}:${st.mtimeMs}`;
  let c = zcache.get(file);
  if (!c || c.key !== key) {
    const raw = fs.readFileSync(file);
    c = { key,
      br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: raw.length > 300e3 ? 7 : 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
      gz: zlib.gzipSync(raw, { level: 9 }) };
    zcache.set(file, c);
  }
  return enc === 'br' ? c.br : c.gz;
}
const cacheFor = (rel) => (/^\/?(vendor|icons)\//.test(rel) ? 'public, max-age=604800' : 'no-cache');

/** Serve a file from root; returns false if not found. Prevents path traversal. Pass `req` for ETag + compression. */
export function serveStatic(res, root, rel, { spaFallback, req } = {}) {
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(root, safe);
  if (!file.startsWith(root)) return false;
  try {
    let st = fs.statSync(file);
    if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); }
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const headers = { 'Content-Type': mimeFor(file), 'Cache-Control': cacheFor(safe), ETag: etag };
    if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
    const zippable = COMPRESSIBLE.test(file) && st.size > 1024;
    if (zippable) headers.Vary = 'Accept-Encoding';
    if (req && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
    const accept = String(req?.headers['accept-encoding'] || '');
    const enc = zippable ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null) : null;
    if (enc) {
      const body = compressed(file, st, enc === 'br' ? 'br' : 'gz');
      res.writeHead(200, { ...headers, 'Content-Encoding': enc, 'Content-Length': body.length });
      res.end(req?.method === 'HEAD' ? undefined : body);
      return true;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req?.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
    return true;
  } catch {
    if (spaFallback) return serveStatic(res, root, spaFallback, { req });
    return false;
  }
}
