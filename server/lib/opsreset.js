// "Start from zero": wipe every operation (orders, money, settlements, statements, ads, complaints, WhatsApp desk,
// AI office work, stats, logs) while KEEPING the accounts, stores, menus, cities, settings and the AI team itself.
// A full database backup is taken first and everything runs in one transaction (all or nothing).
//
// Deliberately kept:
//  - users / sessions / addresses / staff permissions / owner security  → nobody is logged out, test accounts stay
//  - stores, categories, products, modifiers, store documents, banners, promo codes, reg coupons, cities, settings
//  - ai_employees, ai_knowledge (the team and its approved knowledge)
//  - ai_events (one-time event keys: clearing them would re-fire welcome/approval messages to real phones)
//  - wa_billing / wa_sent (mirror of Meta's real WhatsApp billing — clearing would make the free-quota counter lie)
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { q, tx, getDb } from '../db.js';
import { createBackup } from './backup.js';

// Child tables first (foreign keys stay on).
const WIPE = [
  'dispute_cases', 'chat_messages', 'chat_threads', 'statement_payments', 'adjustments', 'settlements', 'merchant_settlements', 'ledger_lines', 'ledger_journals',
  'order_items', 'order_events', 'reviews', 'delivery_offers', 'complaints', 'orders', 'statements',
  'courier_shifts', 'ad_clicks', 'ad_campaigns', 'support_tickets', 'wa_messages', 'wa_sessions',
  'ai_tool_calls', 'ai_messages', 'ai_approvals', 'ai_feedback', 'ai_tasks', 'ai_reports', 'ai_meetings', 'ai_usage',
  'notifications', 'app_visits', 'audit_logs', 'auth_events', 'phone_otps', 'password_resets',
];
const exists = (t) => !!q.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t);
const FILE = /^[a-f0-9]{24}\.(jpg|jpeg|png|webp|pdf)$/;

export function opsPreview() {
  const out = {};
  for (const t of WIPE) if (exists(t)) out[t] = q.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
  return out;
}

export function resetOperations() {
  const backup = createBackup();
  const files = [];
  const counts = tx(() => {
    const grab = (sql) => { for (const r of q.all(sql)) for (const v of Object.values(r)) if (v) files.push(v); };
    grab('SELECT payment_receipt, rx_file FROM orders');
    grab('SELECT reg_fee_receipt FROM stores');
    if (exists('ad_campaigns')) grab('SELECT pay_receipt FROM ad_campaigns');
    const counts = {};
    for (const t of WIPE) if (exists(t)) counts[t] = q.run(`DELETE FROM ${t}`).changes;
    // Counters and money state on the kept records go back to zero.
    q.run('UPDATE stores SET rating_sum = 0, rating_count = 0');
    q.run(`UPDATE stores SET reg_fee_status = CASE WHEN approval_status = 'approved' THEN 'not_required'
             WHEN reg_fee_status = 'not_required' THEN 'not_required' ELSE 'pending_payment' END,
           reg_fee_ref = NULL, reg_fee_receipt = NULL, reg_fee_submitted_at = NULL, reg_fee_verified_at = NULL,
           reg_fee_verified_by = NULL, reg_fee_note = NULL`);
    q.run('UPDATE courier_profiles SET rating_sum = 0, rating_count = 0, online = 0, shift_id = NULL, lat = NULL, lng = NULL, location_at = NULL');
    q.run('UPDATE promo_codes SET used_count = 0');
    q.run('UPDATE reg_coupons SET used_count = 0');
    q.run('UPDATE ai_employees SET last_activity_at = NULL');
    return counts;
  });
  for (const f of files) if (FILE.test(String(f))) fs.rmSync(path.join(config.privateUploads, String(f)), { force: true });
  getDb().exec('VACUUM');
  return { counts, backup: backup.name };
}
