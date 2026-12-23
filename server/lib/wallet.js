// «محفظتي» — the customer wallet (owner's decision, Dec 2026).
//
// • Top-up: the customer transfers to ZOL FOOD's own bank account and sends the transfer number + receipt photo.
//   Finance matches it with the bank statement and approves → the balance appears. Nothing is credited automatically.
// • Pay: an order paid from the wallet reserves its total at once (WALLET_HOLD). Delivered → the hold goes to the store
//   (ZOL FOOD pays the store at the daily close, lib/dailyclose.js). Rejected / cancelled → the hold returns to the wallet.
// • The balance is for orders only: customers cannot withdraw it (owner's choice).
// • Top-ups open only once the owner enters ZOL FOOD's (company) bank account and switches the wallet on.
// The ledger is the only source of the balance: CUSTOMER_WALLET (party customer), credit balance = spendable.
import { q, tx, getSetting, setSetting } from '../db.js';
import { bad, conflict, notFound } from './http.js';
import { postJournal } from './ledger.js';
import { notify } from './events.js';
import { financeStaff } from './statements.js';
import { assertFreshRef } from './payref.js';
import { checkReceipt, keepReceipt } from './fraud.js';
import { saveDataUrl } from './files.js';

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const DEFAULT_PRESETS = [50000, 100000, 150000, 200000];

export function walletConfig() {
  const bank = getSetting('wallet_bank', null);
  const presets = (getSetting('wallet_presets', null) || DEFAULT_PRESETS).map(Number).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const min = Number(getSetting('wallet_min_topup', 50000)) || 50000;
  const max = Number(getSetting('wallet_max_topup', 2000000)) || 2000000;
  const hasBank = !!bank?.accountNo;
  return { enabled: getSetting('wallet_enabled', false) === true && hasBank, switchedOn: getSetting('wallet_enabled', false) === true, bank: hasBank ? bank : null, presets: presets.length ? presets : DEFAULT_PRESETS, min, max };
}

export function setWalletConfig({ enabled, bankName, accountNo, accountName, presets, min }) {
  if (accountNo !== undefined) setSetting('wallet_bank', accountNo ? { name: bankName || '', accountNo: String(accountNo).replace(/[\s-]/g, ''), accountName: accountName || '' } : null);
  if (presets !== undefined) setSetting('wallet_presets', presets);
  if (min !== undefined) setSetting('wallet_min_topup', min);
  if (enabled !== undefined) {
    if (enabled && !getSetting('wallet_bank', null)?.accountNo) throw bad('اكتب حساب زول فود البنكي أولاً — الشحن بيكون عليه');
    setSetting('wallet_enabled', !!enabled);
  }
  return walletConfig();
}

const bal = (account, partyType, partyId) =>
  q.get('SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account = ? AND party_type = ? AND party_id = ?', account, partyType, partyId).b;
/** What the customer can spend now. */
export const walletBalance = (userId) => -bal('CUSTOMER_WALLET', 'customer', userId) || 0;
/** Amount still reserved for an order (0 once delivered or released). */
export const orderHold = (orderId) => -bal('WALLET_HOLD', 'order', orderId) || 0;

/** Customer asks for a top-up: transfer number + receipt photo, checked by finance before anything is credited. */
export function requestTopup(user, { amount, paymentRef, receiptDataUrl }) {
  const c = walletConfig();
  if (!c.enabled) throw conflict('شحن المحفظة غير متاح حالياً');
  if (!Number.isInteger(amount) || amount < c.min) throw bad(`أقل مبلغ للشحن ${fmt(c.min)} ج.س`);
  if (amount > c.max) throw bad(`أعلى مبلغ للشحن مرة واحدة ${fmt(c.max)} ج.س`);
  const ref = String(paymentRef || '').trim();
  if (ref.length < 4) throw bad('اكتب رقم عملية التحويل كما يظهر في إيصال بنكك');
  if (!receiptDataUrl) throw bad('أرفق صورة إيصال التحويل');
  if (q.get("SELECT COUNT(*) AS n FROM wallet_topups WHERE user_id = ? AND status = 'pending'", user.id).n >= 3) throw conflict('عندك 3 طلبات شحن قيد المراجعة — انتظر تأكيدها');
  return tx(() => {
    assertFreshRef(ref, { by: user });
    const rh = checkReceipt(receiptDataUrl, user);
    const receipt = saveDataUrl(receiptDataUrl, { visibility: 'private', field: 'receipt' });
    const r = q.run('INSERT INTO wallet_topups(user_id, amount, pay_ref, receipt, bank_name, account_no, account_name) VALUES (?,?,?,?,?,?,?)',
      user.id, amount, ref, receipt.fileName, c.bank.name || null, c.bank.accountNo, c.bank.accountName || null);
    const id = Number(r.lastInsertRowid);
    keepReceipt(rh, 'wallet_topup', id, user.id);
    for (const f of financeStaff()) notify(f.id, `💳 شحن محفظة ${fmt(amount)} ج.س`, `${user.name} — تحويل رقم ${ref}: طابقه مع حساب زول فود وأكّد`, '#/wallet-topups');
    return getTopup(id);
  });
}

export const getTopup = (id) => q.get('SELECT * FROM wallet_topups WHERE id = ?', id);

/** Finance approves (→ balance credited) or rejects a top-up. */
export function decideTopup(id, staff, approve, reason = '') {
  return tx(() => {
    const t = getTopup(id);
    if (!t) throw notFound('طلب الشحن غير موجود');
    if (t.status !== 'pending') throw conflict('تم البت في طلب الشحن هذا مسبقاً');
    if (approve) {
      const journalId = postJournal({
        type: 'wallet_topup', refType: 'wallet_topup', refId: t.id, memo: `شحن محفظة — رقم العملية ${t.pay_ref}`, by: staff.id, cityId: null,
        lines: [{ account: 'PLATFORM_BANK', amount: t.amount }, { account: 'CUSTOMER_WALLET', partyType: 'customer', partyId: t.user_id, amount: -t.amount }],
      });
      q.run("UPDATE wallet_topups SET status = 'approved', journal_id = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?", journalId, staff.id, t.id);
      notify(t.user_id, '✅ تم شحن محفظتك', `أُضيف ${fmt(t.amount)} ج.س — رصيدك الآن ${fmt(walletBalance(t.user_id))} ج.س`, '#/wallet');
    } else {
      q.run("UPDATE wallet_topups SET status = 'rejected', reason = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?", reason || 'التحويل غير مطابق', staff.id, t.id);
      notify(t.user_id, 'تعذّر تأكيد شحن المحفظة', `${reason || 'التحويل غير مطابق'} — تواصل معنا من الدردشة لو حوّلت فعلاً`, '#/wallet');
    }
    return getTopup(t.id);
  });
}

/** Reserve an order's total from the wallet (inside the order's transaction). */
export function holdForOrder(order, userId) {
  const have = walletBalance(userId);
  if (have < order.total) throw Object.assign(conflict(`رصيد محفظتك ${fmt(have)} ج.س ما بيكفي لطلب بـ ${fmt(order.total)} ج.س — اشحن المحفظة أو ادفع بتحويل للمتجر`), { code: 'WALLET_LOW' });
  return postJournal({
    type: 'wallet_hold', refType: 'order', refId: order.id, memo: `دفع الطلب ${order.code} من المحفظة`, by: userId, segment: order.vertical, cityId: order.city_id,
    lines: [{ account: 'CUSTOMER_WALLET', partyType: 'customer', partyId: userId, amount: order.total }, { account: 'WALLET_HOLD', partyType: 'order', partyId: order.id, amount: -order.total }],
  });
}

/** A voided wallet order: the reserved amount goes back to the wallet (once). */
export function releaseHold(order, by = null, why = 'إلغاء الطلب') {
  if (order.paid_by !== 'wallet') return null;
  const held = orderHold(order.id);
  if (held <= 0) return null;
  const id = postJournal({
    type: 'wallet_release', refType: 'order', refId: order.id, memo: `إرجاع مبلغ الطلب ${order.code} للمحفظة — ${why}`, by, segment: order.vertical, cityId: order.city_id,
    lines: [{ account: 'WALLET_HOLD', partyType: 'order', partyId: order.id, amount: held }, { account: 'CUSTOMER_WALLET', partyType: 'customer', partyId: order.customer_id, amount: -held }],
  });
  notify(order.customer_id, '💳 رجع المبلغ لمحفظتك', `${fmt(held)} ج.س من الطلب ${order.code} — رصيدك الآن ${fmt(walletBalance(order.customer_id))} ج.س`, '#/wallet');
  return id;
}

/** The customer's wallet page: balance, how to top up, and every movement. */
export function walletView(userId) {
  const c = walletConfig();
  const moves = q.all(`SELECT j.id, j.type, j.ref_type, j.ref_id, j.memo, j.created_at, -l.amount AS amount, o.code AS order_code
    FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id LEFT JOIN orders o ON j.ref_type = 'order' AND o.id = j.ref_id
    WHERE l.account = 'CUSTOMER_WALLET' AND l.party_type = 'customer' AND l.party_id = ? ORDER BY j.id DESC LIMIT 100`, userId);
  const label = { wallet_topup: 'شحن المحفظة', wallet_hold: 'دفع طلب', wallet_release: 'استرجاع من طلب' };
  return {
    balance: walletBalance(userId),
    config: { enabled: c.enabled, bank: c.enabled ? c.bank : null, presets: c.presets, min: c.min, max: c.max },
    pending: q.all("SELECT id, amount, pay_ref, created_at FROM wallet_topups WHERE user_id = ? AND status = 'pending' ORDER BY id DESC", userId),
    rejected: q.all("SELECT id, amount, pay_ref, reason, decided_at FROM wallet_topups WHERE user_id = ? AND status = 'rejected' AND julianday('now') - julianday(decided_at) < 7 ORDER BY id DESC LIMIT 5", userId),
    moves: moves.map((m) => ({ id: m.id, kind: m.type, title: label[m.type] || m.memo, orderCode: m.order_code, amount: m.amount, at: m.created_at })),
  };
}

/** Finance queue. */
export function topupsBoard() {
  const rows = q.all(`SELECT w.*, u.name AS customer_name, u.phone AS customer_phone, d.name AS decided_by_name FROM wallet_topups w JOIN users u ON u.id = w.user_id
    LEFT JOIN users d ON d.id = w.decided_by ORDER BY (w.status = 'pending') DESC, w.id DESC LIMIT 300`);
  const totals = q.get("SELECT COALESCE(SUM(-amount),0) AS held FROM ledger_lines WHERE account = 'CUSTOMER_WALLET'");
  const reserved = q.get("SELECT COALESCE(SUM(-amount),0) AS s FROM ledger_lines WHERE account = 'WALLET_HOLD'");
  return { topups: rows, config: walletConfig(), totals: { customersBalance: totals.held, reservedForOrders: reserved.s } };
}
