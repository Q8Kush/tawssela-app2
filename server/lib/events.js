// Real-time engine: Server-Sent Events hub with channel subscriptions + notifications.
import { q } from '../db.js';
import { sendPush } from './push.js';

/** @type {Map<string, Set<import('node:http').ServerResponse>>} */
const channels = new Map();

export function subscribe(res, chans) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: hello\ndata: ${JSON.stringify({ channels: chans })}\n\n`);
  for (const c of chans) {
    if (!channels.has(c)) channels.set(c, new Set());
    channels.get(c).add(res);
  }
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => {
    clearInterval(ping);
    for (const c of chans) channels.get(c)?.delete(res);
  });
}

export function publish(channel, event, data) {
  const subs = channels.get(channel);
  if (!subs) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subs) res.write(msg);
}

/** Persist an in-app notification and push it live. */
export function notify(userId, title, body = '', link = '') {
  const r = q.run('INSERT INTO notifications(user_id,title,body,link) VALUES (?,?,?,?)', userId, title, body, link);
  publish(`user:${userId}`, 'notification', { id: Number(r.lastInsertRowid), title, body, link });
  if (process.env.PUSH_DISABLED !== 'true') sendPush(userId, { title, body, link }).catch(() => {});
}

/** Broadcast an order change to every interested party. */
export function publishOrder(order) {
  const payload = { id: order.id, code: order.code, status: order.status, courier_status: order.courier_status, courier_id: order.courier_id, store_id: order.store_id, city_id: order.city_id };
  publish(`user:${order.customer_id}`, 'order', payload);
  publish(`store:${order.store_id}`, 'order', payload);
  if (order.courier_id) publish(`user:${order.courier_id}`, 'order', payload);
  publish(`couriers:${order.city_id}`, 'dispatch', payload);
  publish('admin', 'order', payload);
}

export const connectionCount = () => [...channels.values()].reduce((n, s) => n + s.size, 0);
