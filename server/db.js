// Database layer: SQLite via Node's built-in node:sqlite (no external deps).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS cities (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  base_fee INTEGER NOT NULL DEFAULT 2000,
  per_km INTEGER NOT NULL DEFAULT 400,
  min_order INTEGER NOT NULL DEFAULT 3000,
  commission_pct REAL NOT NULL DEFAULT 15,
  cod_cap INTEGER NOT NULL DEFAULT 150000,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('customer','merchant','courier','staff','super_admin')),
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  city_id INTEGER REFERENCES cities(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS staff_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE IF NOT EXISTS staff_cities (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  city_id INTEGER NOT NULL REFERENCES cities(id),
  PRIMARY KEY (user_id, city_id)
);

CREATE TABLE IF NOT EXISTS addresses (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  city_id INTEGER NOT NULL REFERENCES cities(id),
  details TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  vertical TEXT NOT NULL CHECK (vertical IN ('restaurant','pharmacy','supermarket','beauty','fashion')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  city_id INTEGER NOT NULL REFERENCES cities(id),
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  logo TEXT NOT NULL DEFAULT '🍽️',
  cover TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  rating_sum INTEGER NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  prep_minutes INTEGER NOT NULL DEFAULT 20,
  min_order INTEGER NOT NULL DEFAULT 0,
  commission_pct REAL,
  free_delivery INTEGER NOT NULL DEFAULT 0,
  promo_text TEXT NOT NULL DEFAULT '',
  featured INTEGER NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending','approved','rejected','suspended')),
  rejection_reason TEXT,
  op_status TEXT NOT NULL DEFAULT 'open' CHECK (op_status IN ('open','busy','closed')),
  open_time TEXT NOT NULL DEFAULT '08:00',
  close_time TEXT NOT NULL DEFAULT '23:00',
  owner_contact TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS store_documents (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  original_name TEXT NOT NULL,
  verify_status TEXT NOT NULL DEFAULT 'pending' CHECK (verify_status IN ('pending','verified','invalid')),
  note TEXT,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS courier_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  city_id INTEGER NOT NULL REFERENCES cities(id),
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('motorcycle','car','bicycle')),
  plate TEXT NOT NULL DEFAULT '',
  id_doc TEXT,
  license_doc TEXT,
  photo TEXT,
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending','approved','rejected','suspended')),
  rejection_reason TEXT,
  online INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lng REAL,
  location_at TEXT,
  rating_sum INTEGER NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  image TEXT NOT NULL DEFAULT '',
  unit_label TEXT NOT NULL DEFAULT '',
  stock_qty INTEGER,
  in_stock INTEGER NOT NULL DEFAULT 1,
  featured INTEGER NOT NULL DEFAULT 0,
  requires_rx INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS modifier_groups (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS modifier_options (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_delta INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS promo_codes (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL CHECK (type IN ('percent','fixed','free_delivery')),
  value INTEGER NOT NULL DEFAULT 0,
  max_discount INTEGER,
  min_subtotal INTEGER NOT NULL DEFAULT 0,
  city_id INTEGER REFERENCES cities(id),
  vertical TEXT,
  usage_limit INTEGER,
  per_user_limit INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT,
  ends_at TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  city_id INTEGER NOT NULL REFERENCES cities(id),
  address_label TEXT NOT NULL,
  address_details TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  status TEXT NOT NULL,
  courier_id INTEGER REFERENCES users(id),
  courier_status TEXT,
  payment_method TEXT NOT NULL,
  payment_ref TEXT,
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL,
  courier_fee INTEGER NOT NULL,
  service_fee INTEGER NOT NULL,
  discount INTEGER NOT NULL DEFAULT 0,
  tip INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  commission_pct REAL NOT NULL,
  commission_amount INTEGER NOT NULL,
  promo_code TEXT,
  distance_km REAL NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  rx_file TEXT,
  pharmacist_note TEXT NOT NULL DEFAULT '',
  prep_minutes INTEGER,
  reject_reason TEXT,
  cancel_reason TEXT,
  cancelled_by TEXT,
  settlement_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_store ON orders(store_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_courier ON orders(courier_id);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL,
  unit_price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  modifiers TEXT NOT NULL DEFAULT '[]',
  exclusions TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  line_total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id INTEGER,
  actor_role TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('store','courier')),
  target_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, target_type)
);

CREATE TABLE IF NOT EXISTS ledger_journals (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ledger_lines (
  id INTEGER PRIMARY KEY,
  journal_id INTEGER NOT NULL REFERENCES ledger_journals(id),
  account TEXT NOT NULL,
  party_type TEXT,
  party_id INTEGER,
  amount INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_party ON ledger_lines(account, party_type, party_id);

CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER PRIMARY KEY,
  courier_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  direction TEXT NOT NULL CHECK (direction IN ('courier_to_platform','platform_to_courier','offset')),
  method TEXT NOT NULL CHECK (method IN ('cash_office','bank_transfer','wallet_offset')),
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  journal_id INTEGER NOT NULL REFERENCES ledger_journals(id),
  balance_before INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  settled_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS banners (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'orange' CHECK (theme IN ('orange','black','sudanese','fastfood','pharmacy','supermarket')),
  target_type TEXT NOT NULL DEFAULT 'none' CHECK (target_type IN ('none','store','vertical','search')),
  target_value TEXT NOT NULL DEFAULT '',
  city_id INTEGER REFERENCES cities(id),
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER,
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS merchant_settlements (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash_office','bank_transfer')),
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  journal_id INTEGER NOT NULL REFERENCES ledger_journals(id),
  balance_before INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  settled_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Courier work shifts: offers are only sent to couriers with an open shift.
CREATE TABLE IF NOT EXISTS courier_shifts (
  id INTEGER PRIMARY KEY,
  courier_id INTEGER NOT NULL REFERENCES users(id),
  city_id INTEGER NOT NULL REFERENCES cities(id),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  deliveries INTEGER NOT NULL DEFAULT 0,
  earnings INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shifts_courier ON courier_shifts(courier_id, ended_at);

-- Delivery offers: one eligible courier at a time, with a response deadline.
CREATE TABLE IF NOT EXISTS delivery_offers (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  courier_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','rejected','expired','withdrawn')),
  distance_km REAL,
  offered_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  responded_at TEXT,
  UNIQUE (order_id, courier_id)
);
CREATE INDEX IF NOT EXISTS idx_offers_status ON delivery_offers(status, expires_at);

-- Settlement statements for stores (weekly) and couriers (earnings). Never overwritten.
CREATE TABLE IF NOT EXISTS statements (
  id INTEGER PRIMARY KEY,
  party_type TEXT NOT NULL CHECK (party_type IN ('store','courier')),
  party_id INTEGER NOT NULL,
  segment TEXT,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','awaiting_confirmation','approved','partially_settled','settled','disputed','cancelled')),
  orders_count INTEGER NOT NULL DEFAULT 0,
  orders_value INTEGER NOT NULL DEFAULT 0,
  cancelled_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  delivery_fees INTEGER NOT NULL DEFAULT 0,
  service_fees INTEGER NOT NULL DEFAULT 0,
  commissions INTEGER NOT NULL DEFAULT 0,
  tips INTEGER NOT NULL DEFAULT 0,
  discounts INTEGER NOT NULL DEFAULT 0,
  subsidies INTEGER NOT NULL DEFAULT 0,
  adjustments_total INTEGER NOT NULL DEFAULT 0,
  previous_balance INTEGER NOT NULL DEFAULT 0,
  period_net INTEGER NOT NULL DEFAULT 0,
  closing_balance INTEGER NOT NULL DEFAULT 0,
  verified_paid INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '{}',
  dispute_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER,
  sent_at TEXT,
  party_confirmed_at TEXT,
  approved_at TEXT,
  approved_by INTEGER,
  cancelled_at TEXT,
  cancelled_by INTEGER,
  cancel_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_statements_party ON statements(party_type, party_id, period_start);

-- Payment discipline (lib/discipline.js): red points for late daily dues, fines, and the permanent ban.
CREATE TABLE IF NOT EXISTS store_red_points (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  statement_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'late',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  cleared_at TEXT,
  UNIQUE (store_id, statement_id, kind)
);
CREATE TABLE IF NOT EXISTS store_fines (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  points INTEGER NOT NULL,
  amount INTEGER,
  status TEXT NOT NULL DEFAULT 'awaiting_amount' CHECK (status IN ('awaiting_amount','due','submitted','paid','waived')),
  reference TEXT,
  note TEXT NOT NULL DEFAULT '',
  set_by INTEGER, set_at TEXT,
  submitted_at TEXT,
  decided_by INTEGER, decided_at TEXT,
  journal_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Recorded settlement payments. Posted to the ledger only once verified.
CREATE TABLE IF NOT EXISTS statement_payments (
  id INTEGER PRIMARY KEY,
  statement_id INTEGER NOT NULL REFERENCES statements(id),
  direction TEXT NOT NULL CHECK (direction IN ('to_platform','from_platform')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash_office','bank_transfer')),
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification','verified','rejected')),
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  verified_by INTEGER,
  verified_at TEXT,
  journal_id INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_ref ON statement_payments(statement_id, reference) WHERE reference != '' AND status != 'rejected';

-- Traceable financial adjustments (corrections never edit original records).
CREATE TABLE IF NOT EXISTS adjustments (
  id INTEGER PRIMARY KEY,
  party_type TEXT NOT NULL CHECK (party_type IN ('store','courier')),
  party_id INTEGER NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  amount INTEGER NOT NULL CHECK (amount != 0),
  reason TEXT NOT NULL,
  journal_id INTEGER NOT NULL REFERENCES ledger_journals(id),
  statement_id INTEGER,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Server-side sessions for the administration portal (owner + staff): expiry, revocation, device list.
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'admin',
  ip TEXT, user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  reauth_at TEXT,
  revoked_at TEXT,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);

-- Financial-integrity shield: every attempt to reuse/fake a transfer or receipt, or probe other parties' records.
CREATE TABLE IF NOT EXISTS fraud_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  reported_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fraud_user ON fraud_events(user_id, created_at);
-- One-way fingerprints of every payment receipt image: the same picture cannot pay for two things.
CREATE TABLE IF NOT EXISTS receipt_hashes (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_receipt_hash ON receipt_hashes(hash);
-- Store security deposit (تأمين): money the store leaves with ZOL FOOD that settles its overdue dues automatically.
CREATE TABLE IF NOT EXISTS store_deposits (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  kind TEXT NOT NULL CHECK (kind IN ('payment','applied','released')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  reference TEXT, receipt_file TEXT, statement_id INTEGER, note TEXT,
  created_by INTEGER, decided_by INTEGER, decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deposits_store ON store_deposits(store_id, status);
-- A paid order that will not be delivered: the store returns the customer's transfer, within a deadline, with proof.
CREATE TABLE IF NOT EXISTS order_refunds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  store_id INTEGER NOT NULL, customer_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_account' CHECK (status IN ('awaiting_account','due','sent','confirmed','customer_not_received','store_not_received','paid_by_zol','closed')),
  customer_bank TEXT, customer_account_no TEXT, customer_account_name TEXT, account_at TEXT,
  due_at TEXT, overdue_notified_at TEXT,
  store_ref TEXT, store_receipt TEXT, sent_at TEXT,
  zol_ref TEXT, zol_paid_at TEXT, zol_by INTEGER, adjustment_id INTEGER,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Every bank statement the finance team matched against pending transfers (kept for the audit trail).
CREATE TABLE IF NOT EXISTS bank_reconciliations (
  id INTEGER PRIMARY KEY,
  file_hash TEXT, rows INTEGER NOT NULL DEFAULT 0, matched INTEGER NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The AI employees' exam runs (lib/aiexam.js).
CREATE TABLE IF NOT EXISTS ai_exam_runs (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'running', total INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0,
  results TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT
);

-- Corrections that change what someone owes: staff ask, the owner decides.
CREATE TABLE IF NOT EXISTS adjustment_requests (
  id INTEGER PRIMARY KEY,
  party_type TEXT NOT NULL,
  party_id INTEGER NOT NULL,
  order_id INTEGER,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  segment TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by INTEGER NOT NULL,
  decided_by INTEGER, decided_at TEXT, decision_note TEXT,
  adjustment_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Authentication activity log (logins, failures, lockouts, MFA, recovery, sessions).
CREATE TABLE IF NOT EXISTS auth_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  kind TEXT NOT NULL,
  ip TEXT, user_agent TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_auth_events_user ON auth_events(user_id, id);

-- The single platform owner: email login, TOTP MFA, recovery codes, lockout state. Provisioned only via secure setup.
CREATE TABLE IF NOT EXISTS owner_auth (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  email TEXT UNIQUE NOT NULL,
  totp_secret_enc TEXT NOT NULL,
  totp_last_counter INTEGER NOT NULL DEFAULT -1,
  recovery_hashes TEXT NOT NULL DEFAULT '[]',
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  known_devices TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Single-use, short-lived owner tokens (MFA step, password reset, setup). Stored hashed.
CREATE TABLE IF NOT EXISTS owner_tokens (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('mfa','reset','setup')),
  token_hash TEXT UNIQUE NOT NULL,
  user_id INTEGER,
  payload TEXT NOT NULL DEFAULT '{}',
  ip TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- WhatsApp one-time codes for phone verification at registration. Codes are stored as keyed hashes only.
CREATE TABLE IF NOT EXISTS phone_otps (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL,
  wa_phone TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer','merchant','courier')),
  code_hash TEXT NOT NULL,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  invalidated_at TEXT,
  ticket_hash TEXT UNIQUE,
  ticket_expires_at TEXT,
  ticket_used_at TEXT,
  wa_message_id TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'pending',
  delivery_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_phone_otps_phone ON phone_otps(phone, id);

-- Registration coupons for stores (e.g. one month of free registration). Controlled by the owner.
CREATE TABLE IF NOT EXISTS reg_coupons (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  discount_pct INTEGER NOT NULL DEFAULT 100 CHECK (discount_pct BETWEEN 1 AND 100),
  starts_at TEXT,
  ends_at TEXT,
  max_uses INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Store promotion campaigns (lib/ads.js): packages, booked slots, and pay-on-results.
CREATE TABLE IF NOT EXISTS ad_campaigns (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  city_id INTEGER NOT NULL REFERENCES cities(id),
  kind TEXT NOT NULL CHECK (kind IN ('package','slot','performance','badge')),
  package TEXT CHECK (package IS NULL OR package IN ('silver','gold','platinum')),
  placement TEXT CHECK (placement IS NULL OR placement IN ('banner','banner_mid','home_featured','section_top')),
  position INTEGER,
  weeks INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  pct REAL,
  status TEXT NOT NULL CHECK (status IN ('submitted','renewal_due','scheduled','active','paused','rejected','expired','cancelled')),
  pay_ref TEXT,
  pay_receipt TEXT,
  submitted_at TEXT,
  decided_at TEXT,
  decided_by INTEGER,
  note TEXT,
  banner_title TEXT NOT NULL DEFAULT '',
  banner_subtitle TEXT NOT NULL DEFAULT '',
  banner_theme TEXT NOT NULL DEFAULT 'orange',
  banner_image TEXT NOT NULL DEFAULT '',
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  push_sent_at TEXT,
  push_count INTEGER NOT NULL DEFAULT 0,
  reminded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Taps on promotions by signed-in customers: an order is attributed to an ad only if THIS customer tapped it (24h).
CREATE TABLE IF NOT EXISTS ad_clicks (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- WhatsApp billing (lib/wabilling.js): one row per message from Meta's own pricing data; app-side sent counter.
CREATE TABLE IF NOT EXISTS wa_billing (
  message_id TEXT PRIMARY KEY,
  month TEXT NOT NULL,
  category TEXT NOT NULL,
  pricing_type TEXT,
  billable INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wa_sent (
  month TEXT NOT NULL,
  kind TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, kind)
);
-- App visits (lib/stats.js): one row per anonymous device, per app, per day (no personal data; device id hashed).
CREATE TABLE IF NOT EXISTS app_visits (
  day TEXT NOT NULL,
  app TEXT NOT NULL,
  visitor TEXT NOT NULL,
  user_id INTEGER,
  views INTEGER NOT NULL DEFAULT 1,
  first_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, app, visitor)
);

-- WhatsApp support desk (lib/wasupport.js): short-lived menu state per number, and tickets for the staff.
CREATE TABLE IF NOT EXISTS wa_sessions (
  wa_phone TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  dept TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wa_messages (
  id INTEGER PRIMARY KEY,
  wa_phone TEXT NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('in','out')),
  body TEXT NOT NULL,
  by_layer TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS dispute_cases (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  complaint_id INTEGER REFERENCES complaints(id),
  order_id INTEGER NOT NULL REFERENCES orders(id),
  customer_id INTEGER NOT NULL REFERENCES users(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  customer_thread_id INTEGER,
  store_thread_id INTEGER,
  status TEXT NOT NULL DEFAULT 'awaiting_store',
  claim TEXT NOT NULL DEFAULT '',
  refund_eligible INTEGER NOT NULL DEFAULT 0,
  store_response TEXT,
  store_note TEXT,
  remedy TEXT,
  remedy_ref TEXT,
  fault INTEGER NOT NULL DEFAULT 0,
  coupon_code TEXT,
  joint INTEGER NOT NULL DEFAULT 0,
  outcome TEXT,
  deadline_at TEXT,
  reminded_at TEXT,
  decided_by INTEGER,
  log TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_dispute_store ON dispute_cases(store_id, status);
CREATE INDEX IF NOT EXISTS idx_dispute_customer ON dispute_cases(customer_id, status);
CREATE TABLE IF NOT EXISTS chat_threads (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  dept TEXT,
  stage TEXT NOT NULL DEFAULT 'reception' CHECK (stage IN ('reception','dept','manager','closed')),
  assignee TEXT NOT NULL DEFAULT 'sarah',
  order_id INTEGER REFERENCES orders(id),
  complaint_id INTEGER REFERENCES complaints(id),
  pending INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0,
  escalated_at TEXT,
  escalation_reason TEXT,
  manager_alerted_at TEXT,
  staff_id INTEGER REFERENCES users(id),
  rating INTEGER,
  unread_user INTEGER NOT NULL DEFAULT 0,
  unread_staff INTEGER NOT NULL DEFAULT 0,
  last_msg_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES chat_threads(id),
  sender TEXT NOT NULL CHECK (sender IN ('user','ai','staff','system')),
  sender_key TEXT,
  sender_name TEXT,
  body TEXT NOT NULL,
  meta TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON chat_threads(user_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_threads_stage ON chat_threads(stage, last_msg_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages ON chat_messages(thread_id, id);
CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  wa_phone TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  dept TEXT NOT NULL CHECK (dept IN ('order','complaint','join','ads','account','other')),
  body TEXT NOT NULL,
  assignee TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','handled','closed')),
  note TEXT,
  handled_by INTEGER,
  handled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Self-service password resets proven by a WhatsApp message from the account's own number. Links are stored as hashes only.
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  wa_phone TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  invalidated_at TEXT,
  ai_task_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- ===== Customer complaints / disputes =====
CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  customer_id INTEGER NOT NULL REFERENCES users(id),
  store_id INTEGER REFERENCES stores(id),
  courier_id INTEGER REFERENCES users(id),
  category TEXT NOT NULL CHECK (category IN ('late','missing_items','wrong_order','quality','payment','courier_behavior','store_behavior','other')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','waiting_info','resolved','rejected')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  ai_category TEXT,
  resolution TEXT,
  resolved_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);
CREATE INDEX IF NOT EXISTS idx_complaints_customer ON complaints(customer_id);

-- ===== AI Office =====
CREATE TABLE IF NOT EXISTS ai_employees (
  key TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  tools TEXT NOT NULL DEFAULT '[]',
  instructions TEXT NOT NULL DEFAULT '',
  instructions_version INTEGER NOT NULL DEFAULT 1,
  last_activity_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_tasks (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  assignee TEXT NOT NULL REFERENCES ai_employees(key),
  requested_by TEXT NOT NULL,
  parent_id INTEGER REFERENCES ai_tasks(id),
  root_id INTEGER,
  depth INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('pending','assigned','in_progress','waiting_info','waiting_approval','under_review','completed','failed','escalated','cancelled')),
  source TEXT NOT NULL DEFAULT 'manual',
  event_key TEXT UNIQUE,
  refs TEXT NOT NULL DEFAULT '{}',
  verification TEXT NOT NULL DEFAULT '',
  result TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  run_after TEXT,
  due_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_status ON ai_tasks(status);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_assignee ON ai_tasks(assignee);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_parent ON ai_tasks(parent_id);
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY,
  thread TEXT NOT NULL,
  task_id INTEGER REFERENCES ai_tasks(id),
  sender TEXT NOT NULL,
  recipient TEXT,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','plan','result','blocker','escalation','system','voice')),
  body TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_thread ON ai_messages(thread, id);
CREATE INDEX IF NOT EXISTS idx_ai_messages_task ON ai_messages(task_id);
CREATE TABLE IF NOT EXISTS ai_tool_calls (
  id INTEGER PRIMARY KEY,
  task_id INTEGER REFERENCES ai_tasks(id),
  employee TEXT NOT NULL,
  tool TEXT NOT NULL,
  level INTEGER NOT NULL,
  args TEXT NOT NULL DEFAULT '{}',
  idem_key TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('ok','denied','invalid','error','blocked')),
  result TEXT,
  error TEXT,
  ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_tool_calls_emp ON ai_tool_calls(employee, created_at);
CREATE TABLE IF NOT EXISTS ai_approvals (
  id INTEGER PRIMARY KEY,
  task_id INTEGER REFERENCES ai_tasks(id),
  employee TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  amount INTEGER,
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  payload TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','executed','failed','expired','manual')),
  decided_by INTEGER REFERENCES users(id),
  decision_note TEXT,
  decided_at TEXT,
  executed_at TEXT,
  exec_result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_approvals_status ON ai_approvals(status);
CREATE TABLE IF NOT EXISTS ai_reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('daily','weekly','custom')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  data TEXT NOT NULL,
  narrative TEXT,
  created_by TEXT NOT NULL DEFAULT 'ahmed',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, period_start)
);
CREATE TABLE IF NOT EXISTS ai_knowledge (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'all',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  doc_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  proposed_by TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_doc ON ai_knowledge(doc_key, version);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY,
  employee TEXT NOT NULL,
  task_id INTEGER,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage(created_at);
CREATE TABLE IF NOT EXISTS ai_events (
  event_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  task_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_feedback (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES ai_tasks(id),
  employee TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('correct','incorrect','corrected')),
  note TEXT,
  by_user INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_meetings (
  id INTEGER PRIMARY KEY,
  topic TEXT NOT NULL,
  participants TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  summary TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);

`;

// Indexes for the lookups every screen makes (an order's items and history, a user's notifications, a store's
// products...). Created after the migrations so they may use columns added there. Safe to run on every start.
const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id, id);
CREATE INDEX IF NOT EXISTS idx_reviews_order ON reviews(order_id);
CREATE INDEX IF NOT EXISTS idx_reviews_target ON reviews(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_ledger_lines_journal ON ledger_lines(journal_id);
CREATE INDEX IF NOT EXISTS idx_ledger_journals_ref ON ledger_journals(ref_type, ref_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, id);
CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_categories_store ON categories(store_id);
CREATE INDEX IF NOT EXISTS idx_modifier_groups_product ON modifier_groups(product_id);
CREATE INDEX IF NOT EXISTS idx_modifier_options_group ON modifier_options(group_id);
CREATE INDEX IF NOT EXISTS idx_addresses_user ON addresses(user_id);
CREATE INDEX IF NOT EXISTS idx_stores_city ON stores(city_id, approval_status);
CREATE INDEX IF NOT EXISTS idx_stores_owner ON stores(owner_id);
CREATE INDEX IF NOT EXISTS idx_offers_order ON delivery_offers(order_id);
CREATE INDEX IF NOT EXISTS idx_offers_courier ON delivery_offers(courier_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_receipt ON orders(payment_receipt);
CREATE INDEX IF NOT EXISTS idx_orders_rx ON orders(rx_file);
CREATE INDEX IF NOT EXISTS idx_store_documents_store ON store_documents(store_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id, id);
CREATE INDEX IF NOT EXISTS idx_phone_otps_ref ON phone_otps(ref_hash);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_stores_reg_fee ON stores(reg_fee_status);
CREATE INDEX IF NOT EXISTS idx_stores_reg_receipt ON stores(reg_fee_receipt);
CREATE INDEX IF NOT EXISTS idx_ads_city_status ON ad_campaigns(city_id, status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_ads_store ON ad_campaigns(store_id, status);
CREATE INDEX IF NOT EXISTS idx_ads_receipt ON ad_campaigns(pay_receipt);
CREATE INDEX IF NOT EXISTS idx_orders_ad ON orders(ad_campaign_id);
CREATE INDEX IF NOT EXISTS idx_ad_clicks ON ad_clicks(user_id, campaign_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_billing_month ON wa_billing(month, category);
CREATE INDEX IF NOT EXISTS idx_visits_app_day ON app_visits(app, day);
CREATE INDEX IF NOT EXISTS idx_visits_visitor ON app_visits(visitor);
CREATE INDEX IF NOT EXISTS idx_support_status ON support_tickets(status, id);
CREATE INDEX IF NOT EXISTS idx_support_phone ON support_tickets(wa_phone, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_messages ON wa_messages(wa_phone, id);
`;

/**
 * Approved money model (owner, Nov 2026): the store keeps 100% of the items' value (no commission, no service fee
 * charged to the customer); the delivery fee is split 40% courier / 60% Tawseela. Applied once to existing databases.
 * Example: items 75,000 + delivery 25,000 = 100,000 → store 75,000 · courier 10,000 · Tawseela 15,000.
 */
function applyFinanceModel() {
  if (getSetting('finance_model_v2', null)) return;
  tx(() => {
    q.run('UPDATE cities SET commission_pct = 0');
    q.run('UPDATE stores SET commission_pct = NULL');
    setSetting('service_fee', 0);
    setSetting('courier_delivery_share_pct', 40);
    setSetting('finance_model_v2', { appliedAt: new Date().toISOString(), storeSharePct: 100, courierDeliveryPct: 40, platformDeliveryPct: 60 });
  });
}

/**
 * Owner's decision (2026-12-18): the courier gets 60% (was 40%) of the delivery charge on trips up to 5 km. Moves a price
 * list saved from the admin panel once; orders already placed keep the share recorded on them.
 */
function applyCourierShareV2() {
  if (getSetting('courier_share_v2', null)) return;
  tx(() => {
    const cur = getSetting('delivery_pricing', null);
    if (cur?.shares?.length) setSetting('delivery_pricing', { ...cur, shares: cur.shares.map((x) => (x.upTo != null && x.upTo <= 5 && x.pct === 40 ? { ...x, pct: 60 } : x)) });
    setSetting('courier_share_v2', { appliedAt: new Date().toISOString() });
  });
}

/** Ledger v3: a city dimension on every journal (backfilled) and a hard guarantee that an order / fee / campaign is booked once. */
function applyLedgerV3() {
  q.run("UPDATE ledger_journals SET city_id = (SELECT city_id FROM orders WHERE orders.id = ledger_journals.ref_id) WHERE city_id IS NULL AND ref_type = 'order'");
  q.run("UPDATE ledger_journals SET city_id = (SELECT city_id FROM stores WHERE stores.id = ledger_journals.ref_id) WHERE city_id IS NULL AND ref_type = 'store'");
  q.run("UPDATE ledger_journals SET city_id = (SELECT city_id FROM courier_profiles WHERE courier_profiles.user_id = ledger_journals.ref_id) WHERE city_id IS NULL AND ref_type = 'courier'");
  q.run('CREATE INDEX IF NOT EXISTS idx_ledger_journals_time ON ledger_journals(created_at)');
  try {
    q.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_once ON ledger_journals(type, ref_type, ref_id) WHERE type IN ('order_delivered','order_delivered_direct','reg_fee','ad_campaign')");
  } catch (e) { console.error('[db] uq_ledger_once not created — duplicate bookings exist, see «سلامة الدفاتر»:', e.message); }
}

/** Owner's dues policy (Dec 2026): warn 1 hour after the close, pause after a full day. Moves the old defaults once. */
function applyDuesPolicyV1() {
  try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_fine ON ledger_journals(type, ref_type, ref_id) WHERE type = 'store_fine'"); } catch (e) { console.error('[db] uq_ledger_fine:', e.message); }
  try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_wallet ON ledger_journals(type, ref_type, ref_id) WHERE type IN ('wallet_topup','wallet_hold','wallet_release')"); } catch (e) { console.error('[db] uq_ledger_wallet:', e.message); }
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'dues_policy_v1'").get()) return;
  db.prepare("UPDATE settings SET value = '24' WHERE key = 'store_hold_after_hours' AND value = '12'").run();
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'store_pay_deadline_hours' AND value = '2'").run();
  db.prepare("INSERT INTO settings(key,value) VALUES ('dues_policy_v1','true')").run();
}
/** Owner's choice (Dec 2026): the red point comes 6 hours after the close, with a countdown in the store app. */
function applyDuesPolicyV2() {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'dues_policy_v2'").get()) return;
  db.prepare("UPDATE settings SET value = '6' WHERE key = 'store_pay_deadline_hours' AND value IN ('1','2')").run();
  db.prepare("INSERT INTO settings(key,value) VALUES ('dues_policy_v2','true')").run();
}

/** Additive migrations for databases created by earlier versions. */
const MIGRATIONS = [
  ['orders', 'dispatch_alerted', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'vertical', 'TEXT'],
  ['orders', 'payment_status', "TEXT NOT NULL DEFAULT 'pending'"],
  ['orders', 'payment_confirmed_at', 'TEXT'],
  ['orders', 'statement_id', 'INTEGER'],
  ['orders', 'courier_statement_id', 'INTEGER'],
  ['orders', 'courier_share', 'INTEGER'],
  ['orders', 'platform_delivery_share', 'INTEGER'],
  ['orders', 'ready_at', 'TEXT'],
  ['orders', 'cancel_stage', 'TEXT'],
  ['orders', 'failure_reason', 'TEXT'],
  ['orders', 'needs_review', 'INTEGER NOT NULL DEFAULT 0'],
  ['stores', 'payment_info', "TEXT NOT NULL DEFAULT ''"],
  ['ledger_journals', 'segment', 'TEXT'],
  ['ledger_journals', 'city_id', 'INTEGER'],
  // Daily close: statement cycle + reminders, a finance hold on stores with overdue dues, courier payout accounts.
  ['statements', 'cycle', "TEXT NOT NULL DEFAULT 'weekly'"],
  ['statements', 'reminded_at', 'TEXT'],
  ['stores', 'finance_hold', 'INTEGER NOT NULL DEFAULT 0'],
  ['stores', 'finance_hold_at', 'TEXT'],
  ['courier_profiles', 'payout_method', "TEXT NOT NULL DEFAULT ''"],
  ['courier_profiles', 'payout_account', "TEXT NOT NULL DEFAULT ''"],
  ['courier_profiles', 'payout_name', "TEXT NOT NULL DEFAULT ''"],
  ['courier_profiles', 'shift_id', 'INTEGER'],
  ['users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'terms_accepted_at', 'TEXT'],
  ['users', 'phone_verified_at', 'TEXT'],
  ['phone_otps', 'method', "TEXT NOT NULL DEFAULT 'template'"],
  ['phone_otps', 'ref_hash', 'TEXT'],
  ['users', 'token_version', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'payment_receipt', 'TEXT'],
  ['users', 'owner_approved_at', 'TEXT'],
  ['orders', 'payment_receipt_at', 'TEXT'],
  // Where the customer transfers the money (the store's own bank account), and what the order showed at the time.
  ['stores', 'bank_name', "TEXT NOT NULL DEFAULT ''"],
  ['stores', 'bank_account_no', "TEXT NOT NULL DEFAULT ''"],
  ['stores', 'bank_account_name', "TEXT NOT NULL DEFAULT ''"],
  ['orders', 'pay_bank_name', 'TEXT'],
  ['orders', 'pay_account_no', 'TEXT'],
  ['orders', 'pay_account_name', 'TEXT'],
  // Store registration fee (lib/regfee.js). Stores that existed before the fee are 'not_required'.
  ['stores', 'reg_fee_status', "TEXT NOT NULL DEFAULT 'not_required'"],
  ['stores', 'reg_fee_base', 'INTEGER'],
  ['stores', 'reg_fee_amount', 'INTEGER'],
  ['stores', 'reg_coupon', 'TEXT'],
  ['stores', 'reg_fee_ref', 'TEXT'],
  ['stores', 'reg_fee_receipt', 'TEXT'],
  ['stores', 'reg_fee_submitted_at', 'TEXT'],
  ['stores', 'reg_fee_verified_at', 'TEXT'],
  ['stores', 'reg_fee_verified_by', 'INTEGER'],
  ['stores', 'reg_fee_note', 'TEXT'],
  // Promotion attribution: the campaign the order came from, and the pay-on-results fee the store owes for it.
  ['orders', 'ad_campaign_id', 'INTEGER'],
  ['orders', 'ad_fee', 'INTEGER NOT NULL DEFAULT 0'],
  ['statements', 'ad_fees', 'INTEGER NOT NULL DEFAULT 0'],
  ['support_tickets', 'sla_alerted_at', 'TEXT'],
  ['complaints', 'wa_phone', 'TEXT'],
  ['promo_codes', 'user_id', 'INTEGER'],
  ['dispute_cases', 'kind', "TEXT NOT NULL DEFAULT 'customer_store'"],
  ['users', 'deleted_at', 'TEXT'],
  ['users', 'chat_desks', "TEXT NOT NULL DEFAULT '[]'"],
  ['users', 'admin_section', 'TEXT'],
  ['users', 'office_id', 'INTEGER'], // «مكاتبنا»: the office (HQ or a city) a staff member works in; their department is admin_section
  ['users', 'exec_director', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'base_salary', 'INTEGER'],
  ['users', 'staff_device', 'TEXT'], // the one computer (one-way hash) a staff member may sign in from — the office computer
  ['users', 'staff_device_label', 'TEXT'],
  ['users', 'staff_device_at', 'TEXT'],
  ['sessions', 'device', 'TEXT'], // the device a staff session was opened on (it dies when the account moves to another device) // «الرواتب»: monthly base salary of a staff member (NULL: the default in payroll settings) // the executive director: sees «مكاتبنا» with the owner
  ['sessions', 'viewer_id', 'INTEGER'], // a read-only «شوف بعينه» session: the owner/executive watching this staff member's screen // the one admin section a staff member works in (ops, partners, money, support, content) // which AI employees' conversations this human staff member takes over (e.g. ["sarah","omar"])
  ['chat_threads', 'desk_staff_id', 'INTEGER'], // the human desk employee the conversation was handed to
  ['chat_threads', 'human_level', 'TEXT'], // 'desk' (specialist human) | 'management' (the general manager)
  ['support_tickets', 'desk_staff_id', 'INTEGER'], // WhatsApp cases handed to a human desk employee (see lib/desks.js)
  ['support_tickets', 'human_level', 'TEXT'], // 'desk' | 'management'
  ['orders', 'courier_share_pct', 'INTEGER'], // the courier's % of the delivery charge, fixed when the order is placed (grows with distance)
  // Payment discipline: 20-minute nags, the 1-hour warning, red points, fines and the permanent ban.
  ['statements', 'nagged_at', 'TEXT'],
  ['statements', 'warned_at', 'TEXT'],
  ['stores', 'red_points', 'INTEGER NOT NULL DEFAULT 0'],
  ['stores', 'red_points_total', 'INTEGER NOT NULL DEFAULT 0'],
  ['stores', 'fine_hold', 'INTEGER NOT NULL DEFAULT 0'],
  ['stores', 'banned_at', 'TEXT'],
  // Store payments carry the bank receipt (إشعار الدفع) and the invoice; a refusal says why (not received / rejected).
  ['statement_payments', 'receipt', 'TEXT'],
  ['statement_payments', 'invoice', 'TEXT'],
  // Fast payment checks: one reminder to the store, then one escalation to operations staff.
  ['orders', 'payment_reminded_at', 'TEXT'],
  ['orders', 'payment_escalated_at', 'TEXT'],
  ['statement_payments', 'reject_kind', 'TEXT'],
  ['statement_payments', 'reject_note', 'TEXT'],
  ['store_fines', 'receipt', 'TEXT'],
  ['store_fines', 'invoice', 'TEXT'],
  // «اطلب لأهلك»: an order placed for someone else (often from abroad), its share link and the handover photo.
  ['orders', 'recipient_name', 'TEXT'],
  ['orders', 'recipient_phone', 'TEXT'],
  ['orders', 'gift_note', 'TEXT'],
  ['orders', 'abroad', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'abroad_fee', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'track_token', 'TEXT'],
  ['orders', 'proof_photo', 'TEXT'],
  // Busy-time delivery pricing applied to the order (percent added to the delivery fee) and why.
  ['orders', 'surge_pct', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'surge_reason', 'TEXT'],
  // «وصّل لي» trips (kind = 'errand'): pickup point and what is carried; they hang on a hidden per-city system store.
  ['orders', 'kind', "TEXT NOT NULL DEFAULT 'store'"],
  ['orders', 'pickup_label', 'TEXT'], ['orders', 'pickup_details', 'TEXT'], ['orders', 'pickup_lat', 'REAL'], ['orders', 'pickup_lng', 'REAL'],
  ['orders', 'pickup_name', 'TEXT'], ['orders', 'pickup_phone', 'TEXT'], ['orders', 'errand_item', 'TEXT'], ['orders', 'errand_size', 'TEXT'],
  ['stores', 'is_system', 'INTEGER NOT NULL DEFAULT 0'],
  // Points spent on an order (discount paid by ZOL FOOD), the customer's invite code and who invited them.
  ['orders', 'points_used', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'ref_code', 'TEXT'],
  ['users', 'referred_by', 'INTEGER'],
  // Weekly opening hours (JSON: day 0=Sunday … 6=Saturday → { closed } or { from, to }) and a holiday closure.
  ['stores', 'week_hours', 'TEXT'],
  ['stores', 'closed_until', 'TEXT'],
  ['stores', 'closed_note', 'TEXT'],
  // How far from the drop-off the courier was when marking the order delivered (GPS), and the reason when far.
  ['orders', 'delivered_off_km', 'REAL'],
  ['orders', 'delivered_off_reason', 'TEXT'],
  ['orders', 'handover_fails', 'INTEGER NOT NULL DEFAULT 0'], // wrong handover-code tries by the courier
  ['orders', 'handover_by', 'TEXT'], // how the handover was confirmed: qr / code / admin
  ['ad_campaigns', 'months', 'INTEGER NOT NULL DEFAULT 0'], // monthly subscription (0 = booked by the week)
  ['ad_campaigns', 'auto_renew', 'INTEGER NOT NULL DEFAULT 0'], // a renewal invoice is issued before the end
  ['ad_campaigns', 'renewal_of', 'INTEGER'], // the subscription this renewal continues
  ['ad_campaigns', 'gift_of', 'INTEGER'],
  ['statements', 'requested_at', 'TEXT'], // the courier closed the shift and asked for the day's settlement
  ['statements', 'party_ack_at', 'TEXT'], // the courier confirmed the transfer arrived
  ['courier_profiles', 'device_id', 'TEXT'], // the one phone this courier works from (hash of the app's device id)
  ['courier_profiles', 'device_bound_at', 'TEXT'],
  ['courier_profiles', 'pending_device_id', 'TEXT'], // a sign-in from another phone, waiting for the admins
  ['courier_profiles', 'pending_device_at', 'TEXT'],
  ['courier_profiles', 'pending_device_ua', 'TEXT'],
  ['statements', 'party_ack_issue', 'TEXT'],
  ['stores', 'deposit_required', 'INTEGER NOT NULL DEFAULT 0'],
  ['ai_exam_runs', 'plan', 'TEXT'],
  ['ai_exam_runs', 'note', 'TEXT'], // why it paused (free AI quota) // the exam's question order (to continue after a restart)
  ['statement_payments', 'via_deposit', 'INTEGER NOT NULL DEFAULT 0'], // settled from the store's security deposit (no new bank transfer) // must keep the security deposit to receive orders
  ['users', 'fraud_blocked_at', 'TEXT'], // blocked after repeated fake/duplicate payment attempts — only the owner lifts it
  ['users', 'fraud_block_reason', 'TEXT'],
  ['users', 'fraud_contact_alert_at', 'TEXT'],
  ['users', 'fraud_reset_at', 'TEXT'], // the owner lifted a block: strikes are counted again from here (the record is kept)
  ['orders', 'paid_by', 'TEXT'],
  ['users', 'avatar', 'TEXT'], // profile photo (private file: only its owner, and staff serving him, can open it)
  ['stores', 'audience', 'TEXT'], // fashion stores: men | women | kids | local | all
  ['banners', 'vertical', 'TEXT'], // restaurant | pharmacy | supermarket — each section shows only its own banners (NULL: guessed from the theme)
  ['banners', 'placement', "TEXT NOT NULL DEFAULT 'top'"], // top | mid — the strip at the top of the section or the one in the middle // 'wallet': the customer paid from his ZOL FOOD wallet; ZOL FOOD pays the store at the daily close
  ['statements', 'dispute_count', 'INTEGER NOT NULL DEFAULT 0'], // a store may dispute a statement once; after the review it pays or talks to support // … or said it did not (what they said) // a free verified badge given with this (platinum) campaign
];

/** Arabic search normalisation: unify alef/hamza forms, taa marbuta, alef maqsura; strip diacritics and tatweel. */
export function arNorm(s) {
  return String(s ?? '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .toLowerCase();
}

/** A bank transfer number as one canonical string: Arabic digits → 0-9, upper case, letters and digits only
 *  (so «trx 12-34» and «TRX1234» are the same transfer). */
export const normRef = (v) => (v == null ? '' : String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).toUpperCase().replace(/[^A-Z0-9]/g, ''));

/** @type {import('node:sqlite').DatabaseSync} */
let db;

export function openDb(file = config.dbFile) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  relaxOrdersPaymentCheck(db);
  widenStoreVerticals(db);
  db.exec(SCHEMA);
  for (const [table, col, def] of MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
  db.exec(INDEXES);
  applyFinanceModel();
  applyCourierShareV2();
  applyLedgerV3();
  applyDuesPolicyV1();
  applyDuesPolicyV2();
  replaceNewEmoji(db);
  allowMidBanner(db);
  adsV3(db);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_track ON orders(track_token)');
  canonicalPhones(db);
  db.exec(`CREATE TABLE IF NOT EXISTS loyalty_points (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, points INTEGER NOT NULL, reason TEXT NOT NULL, order_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_loyalty_user ON loyalty_points(user_id);
    CREATE TABLE IF NOT EXISTS favorites (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, store_id));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ref ON users(ref_code);
    CREATE TABLE IF NOT EXISTS sponsor_ads (id INTEGER PRIMARY KEY, advertiser TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', city_id INTEGER REFERENCES cities(id),
      placement TEXT NOT NULL CHECK (placement IN ('banner','banner_mid')), title TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '',
      theme TEXT NOT NULL DEFAULT 'black', starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0, pay_ref TEXT, paid_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')), impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
      note TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS wallet_topups (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL CHECK (amount > 0),
      pay_ref TEXT NOT NULL, receipt TEXT, bank_name TEXT, account_no TEXT, account_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), reason TEXT, journal_id INTEGER,
      decided_by INTEGER, decided_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_wallet_topups_user ON wallet_topups(user_id, id);
    CREATE INDEX IF NOT EXISTS idx_wallet_topups_status ON wallet_topups(status);
    CREATE TABLE IF NOT EXISTS offices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'city' CHECK (kind IN ('hq','city')),
      city_id INTEGER REFERENCES cities(id), manager_id INTEGER REFERENCES users(id), depts TEXT NOT NULL DEFAULT '[]', address TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
      work_start TEXT NOT NULL DEFAULT '08:00', work_end TEXT NOT NULL DEFAULT '16:00', work_days TEXT NOT NULL DEFAULT '6,0,1,2,3,4',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','planned','closed')), sort INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      support_phone TEXT NOT NULL DEFAULT '', whatsapp TEXT NOT NULL DEFAULT '');
    CREATE UNIQUE INDEX IF NOT EXISTS idx_offices_city ON offices(city_id) WHERE city_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS staff_presence (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL,
      active_min INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
    CREATE TABLE IF NOT EXISTS staff_tasks (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, office_id INTEGER REFERENCES offices(id),
      title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')), due_at TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')), done_note TEXT, done_at TEXT, created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_staff_tasks_user ON staff_tasks(user_id, status);
    CREATE TABLE IF NOT EXISTS staff_reviews (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('review','warning','bonus','note')), period TEXT, score INTEGER CHECK (score IS NULL OR score BETWEEN 1 AND 5), amount INTEGER,
      note TEXT NOT NULL DEFAULT '', created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), auto_key TEXT);
    CREATE INDEX IF NOT EXISTS idx_staff_reviews_user ON staff_reviews(user_id, id);
    CREATE TABLE IF NOT EXISTS staff_covers (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, cover_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_day TEXT NOT NULL, to_day TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', cancelled_at TEXT, created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS office_reports (id INTEGER PRIMARY KEY, office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE, day TEXT NOT NULL, body TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (office_id, day));
    CREATE TABLE IF NOT EXISTS staff_day_marks (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('present','excused','sick','leave','absent','late_ok')), note TEXT NOT NULL DEFAULT '', by_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, day));
    CREATE TABLE IF NOT EXISTS office_cities (office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE, city_id INTEGER NOT NULL UNIQUE REFERENCES cities(id), PRIMARY KEY (office_id, city_id));
    CREATE TABLE IF NOT EXISTS staff_device_requests (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, device TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
      ip TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), decided_by INTEGER, decided_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_staff_device_req ON staff_device_requests(status, user_id);
    CREATE TABLE IF NOT EXISTS payroll_runs (month TEXT PRIMARY KEY, data TEXT NOT NULL, total INTEGER NOT NULL, approved_by INTEGER NOT NULL, approved_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS idem_keys (user_id INTEGER NOT NULL, key TEXT NOT NULL, route TEXT NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, key, route));`);
  // automatic warnings (lateness) are written once per key — the column came after the table (Dec 2026)
  if (!db.prepare('PRAGMA table_info(staff_reviews)').all().some((c) => c.name === 'auto_key')) db.exec('ALTER TABLE staff_reviews ADD COLUMN auto_key TEXT');
  // the office's customer-service and WhatsApp numbers (shown to customers of its cities) — added after the table
  for (const col of ['support_phone', 'whatsapp']) if (!db.prepare('PRAGMA table_info(offices)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE offices ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_reviews_auto ON staff_reviews(auto_key) WHERE auto_key IS NOT NULL');
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.function('ar_norm', { deterministic: true }, (v) => arNorm(v));
  db.function('ref_norm', { deterministic: true }, (v) => normRef(v));
  return db;
}

/** Emoji newer than Unicode 12 (🫘 🫓 🫗 🪪 🪴) show as empty boxes on Windows 10 and older phones: swap them for widely supported ones. */
const EMOJI_SWAP = [['🫘', '🥣'], ['🫓', '🥞'], ['🫗', '🧴'], ['🪪', '🆔'], ['🪴', '🌱']];
function replaceNewEmoji(d) {
  for (const [t, c] of [['stores', 'logo'], ['products', 'image'], ['banners', 'emoji']]) {
    for (const [a, b] of EMOJI_SWAP) d.prepare(`UPDATE ${t} SET ${c} = REPLACE(${c}, ?, ?) WHERE instr(${c}, ?) > 0`).run(a, b, a);
  }
}

/** One spelling per number (sign-in now normalises what people type): +249… → 0…, 00966… → +966…. */
function canonicalPhones(d) {
  for (const u of d.prepare("SELECT id, phone FROM users WHERE phone LIKE '+249%' OR phone LIKE '00%' OR phone LIKE '249%' OR phone LIKE '% %' OR phone LIKE '%-%'").all()) {
    let p = String(u.phone).replace(/[\s\-().]/g, '');
    if (p.startsWith('00')) p = `+${p.slice(2)}`;
    const m = p.match(/^\+?249(0?)([19]\d{8})$/);
    if (m) p = `0${m[2]}`;
    if (p !== u.phone && !d.prepare('SELECT 1 FROM users WHERE phone = ?').get(p)) d.prepare('UPDATE users SET phone = ? WHERE id = ?').run(p, u.id);
  }
}

/** Older databases only allowed three ad placements; rebuild ad_campaigns so the middle banner strip can be booked. */
function allowMidBanner(d) {
  const row = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ad_campaigns'").get();
  const old = "placement IN ('banner','home_featured','section_top')";
  if (!row || !row.sql.includes(old)) return;
  d.exec('PRAGMA foreign_keys = OFF');
  d.exec('BEGIN');
  try {
    d.exec(`CREATE TABLE ad_campaigns__new ${row.sql.slice(row.sql.indexOf('(')).replace(old, "placement IN ('banner','banner_mid','home_featured','section_top')")}`);
    d.exec('INSERT INTO ad_campaigns__new SELECT * FROM ad_campaigns');
    d.exec('DROP TABLE ad_campaigns');
    d.exec('ALTER TABLE ad_campaigns__new RENAME TO ad_campaigns');
    d.exec(`CREATE INDEX IF NOT EXISTS idx_ads_city_status ON ad_campaigns(city_id, status, starts_at, ends_at);
      CREATE INDEX IF NOT EXISTS idx_ads_store ON ad_campaigns(store_id, status);
      CREATE INDEX IF NOT EXISTS idx_ads_receipt ON ad_campaigns(pay_receipt);`);
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; } finally { d.exec('PRAGMA foreign_keys = ON'); }
}

/** Subscriptions + verified badge: widen ad_campaigns' kind / status checks (rebuild keeps every row). */
function adsV3(d) {
  const row = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ad_campaigns'").get();
  if (!row || row.sql.includes("'badge'")) return;
  const sql = row.sql.slice(row.sql.indexOf('('))
    .replace("kind IN ('package','slot','performance')", "kind IN ('package','slot','performance','badge')")
    .replace("status IN ('submitted','scheduled'", "status IN ('submitted','renewal_due','scheduled'");
  d.exec('PRAGMA foreign_keys = OFF');
  d.exec('BEGIN');
  try {
    d.exec(`CREATE TABLE ad_campaigns__new ${sql}`);
    d.exec('INSERT INTO ad_campaigns__new SELECT * FROM ad_campaigns');
    d.exec('DROP TABLE ad_campaigns');
    d.exec('ALTER TABLE ad_campaigns__new RENAME TO ad_campaigns');
    d.exec(`CREATE INDEX IF NOT EXISTS idx_ads_city_status ON ad_campaigns(city_id, status, starts_at, ends_at);
      CREATE INDEX IF NOT EXISTS idx_ads_store ON ad_campaigns(store_id, status);
      CREATE INDEX IF NOT EXISTS idx_ads_receipt ON ad_campaigns(pay_receipt);`);
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; } finally { d.exec('PRAGMA foreign_keys = ON'); }
}

/** Databases from v1 restricted payment_method to cod/bankak; rebuild the table without that CHECK, keeping all rows. */
/** Stores could be only restaurant / pharmacy / supermarket: rebuild the table once with the two new sections (Dec 2026). */
function widenStoreVerticals(d) {
  const row = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stores'").get();
  const old = "CHECK (vertical IN ('restaurant','pharmacy','supermarket'))";
  if (!row || !row.sql.includes(old)) return;
  d.exec('PRAGMA foreign_keys = OFF');
  d.exec('BEGIN');
  try {
    d.exec(`CREATE TABLE stores__new ${row.sql.slice(row.sql.indexOf('(')).replace(old, "CHECK (vertical IN ('restaurant','pharmacy','supermarket','beauty','fashion'))")}`);
    d.exec('INSERT INTO stores__new SELECT * FROM stores');
    d.exec('DROP TABLE stores');
    d.exec('ALTER TABLE stores__new RENAME TO stores');
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; } finally { d.exec('PRAGMA foreign_keys = ON'); }
}

function relaxOrdersPaymentCheck(d) {
  const row = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get();
  if (!row || !row.sql.includes("CHECK (payment_method IN ('cod','bankak'))")) return;
  d.exec('PRAGMA foreign_keys = OFF');
  d.exec('BEGIN');
  try {
    d.exec(`CREATE TABLE orders__new ${row.sql.slice(row.sql.indexOf('(')).replace("payment_method TEXT NOT NULL CHECK (payment_method IN ('cod','bankak'))", 'payment_method TEXT NOT NULL')}`);
    d.exec('INSERT INTO orders__new SELECT * FROM orders');
    d.exec('DROP TABLE orders');
    d.exec('ALTER TABLE orders__new RENAME TO orders');
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; } finally { d.exec('PRAGMA foreign_keys = ON'); }
}

export function getDb() {
  if (!db) throw new Error('Database not opened');
  return db;
}

export const q = {
  get: (sql, ...p) => getDb().prepare(sql).get(...p),
  all: (sql, ...p) => getDb().prepare(sql).all(...p),
  run: (sql, ...p) => getDb().prepare(sql).run(...p),
};

/** Run fn inside an IMMEDIATE transaction; rolls back on throw. Nested calls join the outer tx. */
let depth = 0;
export function tx(fn) {
  const d = getDb();
  if (depth > 0) return fn();
  d.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

export function getSetting(key, fallback) {
  const row = q.get('SELECT value FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setSetting(key, value) {
  q.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}
