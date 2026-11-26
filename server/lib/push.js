// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291).
// No third-party service or keys: the VAPID key pair is generated once and stored in settings.
import crypto from 'node:crypto';
import { q, getSetting, setSetting } from '../db.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');

/** Load or create the server's VAPID key pair. */
export function vapidKeys() {
  let k = getSetting('vapid', null);
  if (!k) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pub = publicKey.export({ format: 'jwk' });
    k = { publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(pub.x), fromB64u(pub.y)])), privateJwk: privateKey.export({ format: 'jwk' }) };
    setSetting('vapid', k);
  }
  return k;
}

function vapidAuth(endpoint, keys, subject = process.env.VAPID_SUBJECT || 'mailto:support@tawseela.sd') {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${payload}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Encrypt a payload for one subscription (single record, aes128gcm). */
export function encryptPayload(plaintext, p256dh, auth, { salt = crypto.randomBytes(16), ecdh = null } = {}) {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  const server = ecdh || crypto.createECDH('prime256v1');
  if (!ecdh) server.generateKeys();
  const asPublic = server.getPublicKey();
  const shared = server.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** Send a notification to every device a user subscribed. Never throws. */
export async function sendPush(userId, message) {
  let subs;
  try { subs = q.all('SELECT * FROM push_subscriptions WHERE user_id = ?', userId); } catch { return; }
  if (!subs.length) return;
  const keys = vapidKeys();
  const data = JSON.stringify(message);
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { Authorization: vapidAuth(s.endpoint, keys), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
        body: encryptPayload(data, s.p256dh, s.auth),
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404 || res.status === 410) q.run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
    } catch { /* network errors are ignored; in-app notification still exists */ }
  }));
}
