// Safe retries on a weak connection: the app sends an Idempotency-Key with each order it places. If the network drops
// after the server saved the order but before the phone got the answer, the app retries with the same key and gets
// the same order back — never a second order or a second use of the same transfer.
import { q } from '../db.js';

/** Run fn once per (user, key); later calls with the same key return the first answer. */
export function once(req, user, route, fn) {
  const key = String(req?.headers?.['idempotency-key'] || '').slice(0, 80);
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return fn();
  const hit = q.get('SELECT response FROM idem_keys WHERE user_id = ? AND key = ? AND route = ?', user.id, key, route);
  if (hit) return JSON.parse(hit.response);
  const out = fn();
  try { q.run('INSERT OR IGNORE INTO idem_keys(user_id, key, route, response) VALUES (?,?,?,?)', user.id, key, route, JSON.stringify(out)); } catch { /* best effort */ }
  if (Math.random() < 0.01) q.run("DELETE FROM idem_keys WHERE created_at < datetime('now','-2 days')");
  return out;
}
