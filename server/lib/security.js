// Security primitives: password hashing (Argon2id, scrypt fallback), TOTP (RFC 6238), secret encryption,
// opaque tokens, client IP, bilingual errors and in-memory rate limiting. No third-party dependencies.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from './http.js';

// ---------------- Password hashing ----------------
// Argon2id (OWASP: m=19 MiB, t=2, p=1) when the runtime provides it (Node >= 24.7), otherwise scrypt (memory-hard).
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
let argonOk = null;
export function argon2Available() {
  if (argonOk !== null) return argonOk;
  try {
    if (typeof crypto.argon2Sync !== 'function') return (argonOk = false);
    const t = crypto.argon2Sync('argon2id', { message: 'self-test', nonce: Buffer.alloc(16, 1), ...ARGON });
    argonOk = Buffer.isBuffer(t) && t.length === ARGON.tagLength;
  } catch { argonOk = false; }
  return argonOk;
}
export const hashAlgorithm = () => (argon2Available() ? 'argon2id' : 'scrypt');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  if (argon2Available()) {
    const h = crypto.argon2Sync('argon2id', { message: pw, nonce: salt, ...ARGON });
    return `argon2id$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${salt.toString('base64url')}$${h.toString('base64url')}`;
  }
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  try {
    if (parts[0] === 'argon2id') {
      if (!argon2Available()) return false;
      const [, params, saltB64, hashB64] = parts;
      const p = Object.fromEntries(params.split(',').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]));
      const expected = Buffer.from(hashB64, 'base64url');
      const h = crypto.argon2Sync('argon2id', { message: pw, nonce: Buffer.from(saltB64, 'base64url'), memory: p.m, passes: p.t, parallelism: p.p, tagLength: expected.length });
      return crypto.timingSafeEqual(h, expected);
    }
    if (parts[0] === 'scrypt') {
      const [, saltHex, hashHex] = parts;
      if (!saltHex || !hashHex) return false;
      const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
      return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
    }
  } catch { return false; }
  return false;
}
/** True when a stored hash should be upgraded to the current algorithm after a successful login. */
export const needsRehash = (stored) => argon2Available() && !String(stored).startsWith('argon2id$');

// A constant dummy hash so failed lookups take as long as real verifications (no user enumeration by timing).
let dummy;
export function burnPasswordCheck(pw) { dummy ??= hashPassword('dummy-password-for-timing'); verifyPassword(pw, dummy); }

// ---------------- Opaque tokens & hashing ----------------
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const hmac = (s) => crypto.createHmac('sha256', config.secret).update(String(s)).digest('hex');
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------------- Secret encryption at rest (AES-256-GCM, key derived from server secret) ----------------
const encKey = () => crypto.createHash('sha256').update(`enc:${config.secret}`).digest();
export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
}
export function decrypt(blob) {
  const [v, iv, tag, data] = String(blob).split('.');
  if (v !== 'v1') throw new Error('bad ciphertext');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

// ---------------- TOTP (RFC 6238: SHA-1, 6 digits, 30 s) ----------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const s = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export const totpCounter = (now = Date.now()) => Math.floor(now / 30000);
export function totpCode(secret, counter = totpCounter()) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matching counter (±1 step for clock drift) if valid and newer than lastCounter, else null. */
export function verifyTotp(secret, code, lastCounter = -1, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = totpCounter(now);
  for (const k of [cur - 1, cur, cur + 1]) {
    if (k > lastCounter && safeEqual(totpCode(secret, k), c)) return k;
  }
  return null;
}
export const otpauthUri = (secret, account, issuer = 'Tawseela') =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// Recovery codes: 10 one-time codes like ABCD-EFGH-JK, stored hashed.
export function newRecoveryCodes(n = 10) {
  return Array.from({ length: n }, () => {
    const s = base32Encode(crypto.randomBytes(7)).slice(0, 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z2-7]/g, '');

// ---------------- Request helpers ----------------
export function clientIp(req) {
  // X-Real-IP is set (and any copy sent by the client overwritten) by the edge proxy: Railway's edge, or Caddy on our
  // own server (configured with header_up X-Real-IP). Never trust the first X-Forwarded-For entry, which the client
  // can write itself; as a fallback take the last hop, which the nearest proxy appended.
  const real = String(req.headers['x-real-ip'] || '').trim();
  if (real) return real.slice(0, 64);
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return String(xff.at(-1) || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}
export const userAgent = (req) => String(req.headers['user-agent'] || '').slice(0, 300);
export function deviceLabel(ua) {
  const os = /Android ([\d.]+)/.exec(ua)?.[0] || (/iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'جهاز غير معروف');
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'متصفح';
  return `${br} · ${os}`;
}

/** Error with Arabic + English messages (English is sent as `errorEn`). */
export function err(status, ar, en, details) {
  const e = new HttpError(status, ar, details);
  e.en = en;
  return e;
}

// ---------------- Rate limiting (fixed sliding window, in memory) ----------------
const buckets = new Map();
/** Record a hit for key; returns true when the limit within windowMs is exceeded. */
export function hit(key, limit, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  buckets.set(key, arr);
  return arr.length > limit;
}
export function limit(key, max, windowMs, ar = 'محاولات كثيرة، يرجى الانتظار قليلاً ثم المحاولة مجدداً', en = 'Too many attempts. Please wait and try again.') {
  if (hit(key, max, windowMs)) throw err(429, ar, en);
}
export const resetLimits = () => buckets.clear();
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of buckets) if (!arr.length || now - arr[arr.length - 1] > 3600e3) buckets.delete(k);
}, 600e3).unref();
