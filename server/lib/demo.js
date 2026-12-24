// Launch-day cleanup: remove the demo accounts, stores and orders that came with the first install, keeping every
// real account. A full database backup is taken first, and everything runs in one transaction (all or nothing).
//
// Demo accounts are recognised by BOTH: being created during the initial install (within minutes of the first user)
// AND having one of the fixed demo phone numbers. A real person who happens to have such a number but registered
// later is never touched.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { q, tx, getDb, setSetting } from '../db.js';
import { createBackup } from './backup.js';
import { showcaseUserIds } from './showcase.js';

const DEMO_PHONE = /^(0911000\d{3}|09220000\d{2}|0922100\d{3}|0912000\d{3}|0933000\d{3})$/;
const list = (ids) => (ids.length ? ids.join(',') : 'NULL');

export function demoSets() {
  const first = q.get("SELECT MIN(created_at) AS t FROM users WHERE role <> 'super_admin'")?.t;
  if (!first && !showcaseUserIds().length) return { users: [], stores: [], orders: [] };
  const users = q.all(`SELECT id, phone FROM users WHERE role IN ('staff','merchant','customer','courier')
    AND julianday(created_at) <= julianday(?) + 10.0 / 1440`, first).filter((u) => DEMO_PHONE.test(u.phone || '')).map((u) => u.id);
  // the test stores added later for the new sections (showcase.js): only the accounts it created, still on a demo phone
  const extra = showcaseUserIds();
  if (extra.length) for (const u of q.all(`SELECT id, phone FROM users WHERE id IN (${list(extra)})`)) if (DEMO_PHONE.test(u.phone || '') && !users.includes(u.id)) users.push(u.id);
  const U = list(users);
  const stores = q.all(`SELECT id FROM stores WHERE owner_id IN (${U})`).map((r) => r.id);
  const S = list(stores);
  const orders = q.all(`SELECT id FROM orders WHERE store_id IN (${S}) OR customer_id IN (${U}) OR courier_id IN (${U})`).map((r) => r.id);
  return { users, stores, orders };
}

/** What a purge would remove (shown to the owner before confirming). */
export function demoPreview() {
  const d = demoSets();
  const realOrdersAtDemoStores = d.orders.length
    ? q.get(`SELECT COUNT(*) AS n FROM orders WHERE id IN (${list(d.orders)}) AND customer_id NOT IN (${list(d.users)})`).n : 0;
  return {
    users: d.users.length, stores: d.stores.length, orders: d.orders.length, realOrdersAtDemoStores,
    byRole: d.users.length ? q.all(`SELECT role, COUNT(*) AS n FROM users WHERE id IN (${list(d.users)}) GROUP BY role`) : [],
  };
}

export function purgeDemoData(ownerId) {
  const backup = createBackup();
  const d = demoSets();
  const U = list(d.users), S = list(d.stores), O = list(d.orders);
  const files = [];
  const counts = tx(() => {
    const run = (sql) => q.run(sql).changes;
    // Actions a demo staff member recorded on real records are re-attributed to the owner.
    for (const [t, c] of [['settlements', 'settled_by'], ['merchant_settlements', 'settled_by'], ['statement_payments', 'recorded_by'], ['adjustments', 'created_by'],
      ['complaints', 'resolved_by'], ['ai_approvals', 'decided_by'], ['ai_knowledge', 'approved_by'], ['ai_feedback', 'by_user']]) {
      run(`UPDATE ${t} SET ${c} = ${Number(ownerId)} WHERE ${c} IN (${U})`);
    }
    // Money records of demo parties and demo orders.
    const stmts = q.all(`SELECT id FROM statements WHERE (party_type = 'store' AND party_id IN (${S})) OR (party_type = 'courier' AND party_id IN (${U}))`).map((r) => r.id);
    const ST = list(stmts);
    const journals = new Set(q.all(`SELECT id FROM ledger_journals WHERE ref_type = 'order' AND ref_id IN (${O})`).map((r) => r.id));
    for (const r of q.all(`SELECT DISTINCT journal_id FROM ledger_lines WHERE (party_type = 'store' AND party_id IN (${S})) OR (party_type = 'courier' AND party_id IN (${U})) OR (party_type = 'customer' AND party_id IN (${U})) OR (party_type = 'order' AND party_id IN (${O}))`)) journals.add(r.journal_id);
    for (const [t, w] of [['settlements', `courier_id IN (${U})`], ['merchant_settlements', `store_id IN (${S})`], ['statement_payments', `statement_id IN (${ST})`],
      ['adjustments', `order_id IN (${O}) OR (party_type = 'store' AND party_id IN (${S})) OR (party_type = 'courier' AND party_id IN (${U}))`]]) {
      for (const r of q.all(`SELECT journal_id FROM ${t} WHERE (${w}) AND journal_id IS NOT NULL`)) journals.add(r.journal_id);
    }
    const J = list([...journals]);
    run(`DELETE FROM statement_payments WHERE statement_id IN (${ST})`);
    run(`DELETE FROM adjustments WHERE order_id IN (${O}) OR (party_type = 'store' AND party_id IN (${S})) OR (party_type = 'courier' AND party_id IN (${U}))`);
    run(`DELETE FROM settlements WHERE courier_id IN (${U})`);
    run(`DELETE FROM merchant_settlements WHERE store_id IN (${S})`);
    run(`UPDATE orders SET statement_id = NULL WHERE statement_id IN (${ST})`);
    run(`UPDATE orders SET courier_statement_id = NULL WHERE courier_statement_id IN (${ST})`);
    run(`DELETE FROM statements WHERE id IN (${ST})`);
    // Orders and everything hanging off them.
    for (const f of q.all(`SELECT payment_receipt AS f FROM orders WHERE id IN (${O}) AND payment_receipt IS NOT NULL UNION ALL SELECT rx_file FROM orders WHERE id IN (${O}) AND rx_file IS NOT NULL`)) files.push(f.f);
    const orders = (() => {
      run(`DELETE FROM order_items WHERE order_id IN (${O})`);
      run(`DELETE FROM order_events WHERE order_id IN (${O})`);
      run(`DELETE FROM reviews WHERE order_id IN (${O}) OR customer_id IN (${U})`);
      run(`DELETE FROM delivery_offers WHERE order_id IN (${O}) OR courier_id IN (${U})`);
      run(`DELETE FROM complaints WHERE order_id IN (${O}) OR customer_id IN (${U}) OR store_id IN (${S}) OR courier_id IN (${U})`);
      return run(`DELETE FROM orders WHERE id IN (${O})`);
    })();
    // Journals that only existed for those orders/parties (no real order ever points to them).
    run(`UPDATE orders SET settlement_id = NULL WHERE settlement_id NOT IN (SELECT id FROM settlements)`);
    run(`DELETE FROM ledger_lines WHERE journal_id IN (${J})`);
    run(`DELETE FROM ledger_journals WHERE id IN (${J})`);
    // Stores and their catalogues.
    for (const f of q.all(`SELECT file_name AS f FROM store_documents WHERE store_id IN (${S})`)) files.push(f.f);
    run(`DELETE FROM modifier_options WHERE group_id IN (SELECT g.id FROM modifier_groups g JOIN products p ON p.id = g.product_id WHERE p.store_id IN (${S}))`);
    run(`DELETE FROM modifier_groups WHERE product_id IN (SELECT id FROM products WHERE store_id IN (${S}))`);
    run(`DELETE FROM products WHERE store_id IN (${S})`);
    run(`DELETE FROM categories WHERE store_id IN (${S})`);
    run(`DELETE FROM store_documents WHERE store_id IN (${S})`);
    run(`DELETE FROM banners WHERE target_type = 'store' AND target_value IN (${d.stores.map((id) => `'${id}'`).join(',') || "''"})`);
    const stores = run(`DELETE FROM stores WHERE id IN (${S})`);
    // Demo accounts.
    for (const f of q.all(`SELECT id_doc AS a, license_doc AS b, photo AS c FROM courier_profiles WHERE user_id IN (${U})`)) files.push(f.a, f.b, f.c);
    for (const t of ['staff_permissions', 'staff_cities', 'addresses', 'courier_shifts', 'notifications', 'sessions', 'push_subscriptions', 'courier_profiles']) {
      run(`DELETE FROM ${t} WHERE ${t === 'courier_shifts' ? 'courier_id' : 'user_id'} IN (${U})`);
    }
    for (const f of q.all(`SELECT receipt AS f FROM wallet_topups WHERE user_id IN (${U}) AND receipt IS NOT NULL`)) files.push(f.f);
    run(`DELETE FROM wallet_topups WHERE user_id IN (${U})`);
    run(`DELETE FROM password_resets WHERE user_id IN (${U})`);
    run(`DELETE FROM auth_events WHERE user_id IN (${U})`);
    const users = run(`DELETE FROM users WHERE id IN (${U})`);
    setSetting('demo_mode', false);
    return { users, stores, orders };
  });
  // Files go only after the database change succeeded.
  for (const f of files) if (f && /^[a-f0-9]{24}\.(jpg|png|webp|pdf)$/.test(f)) fs.rmSync(path.join(config.privateUploads, f), { force: true });
  getDb().exec('PRAGMA optimize');
  return { ...counts, backup: backup.name };
}
