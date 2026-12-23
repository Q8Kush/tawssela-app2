// Double-entry ledger. Each journal's lines sum to zero (debit = +, credit = −).
// Accounts:
//   COURIER_CASH      (party courier)  cash the courier physically holds that belongs to the platform (asset for platform)
//   COURIER_PAYABLE   (party courier)  earnings the platform owes the courier (liability)
//   MERCHANT_PAYABLE  (party store)    amount the platform owes the merchant (liability)
//   PLATFORM_REVENUE                   commission + service fee − platform-funded discounts
//   PLATFORM_BANK / PLATFORM_CASH      platform money accounts
// Direct-to-store payment model (current): the customer pays the store the full amount; nothing is collected by Tawseela.
//   STORE_RECEIVABLE        (party store)    what the store owes Tawseela (debit +) or Tawseela owes the store (credit −)
//   PLATFORM_DELIVERY_SHARE                  Tawseela's share of delivery charges (the rest after the courier)
//   COURIER_PAYABLE         (party courier)  courier's share of delivery charges (by distance, lib/geo.js) + customer tip
//   COMMISSION_REVENUE / SERVICE_FEE_REVENUE / AD_REVENUE / PROMO_EXPENSE / ADJUSTMENTS
// Customer wallet (lib/wallet.js): money customers put in ZOL FOOD's bank to pay orders later.
//   CUSTOMER_WALLET (party customer) what ZOL FOOD holds for each customer (liability; credit balance = spendable)
//   WALLET_HOLD     (party order)    a wallet payment reserved for an order until it is delivered (→ the store) or voided (→ back)
// Every journal carries a segment (restaurant | pharmacy | supermarket) so each vertical's ledger can be inspected alone.
import { q, tx } from '../db.js';
import { bad } from './http.js';

// Journals that may exist at most once per reference (also enforced by a unique index — see db.js).
export const ONCE_TYPES = ['order_delivered', 'order_delivered_direct', 'errand_delivered', 'reg_fee', 'ad_campaign', 'store_fine', 'store_deposit', 'deposit_released', 'refund_on_behalf', 'wallet_topup', 'wallet_hold', 'wallet_release'];

/** City dimension of a journal, so every report can be scoped to a supervisor's cities. */
function cityOf(j) {
  if (j.cityId !== undefined) return j.cityId;
  if (j.refType === 'order') return q.get('SELECT city_id FROM orders WHERE id = ?', j.refId)?.city_id ?? null;
  if (j.refType === 'store') return q.get('SELECT city_id FROM stores WHERE id = ?', j.refId)?.city_id ?? null;
  if (j.refType === 'courier') return q.get('SELECT city_id FROM courier_profiles WHERE user_id = ?', j.refId)?.city_id ?? null;
  if (j.refType === 'ad_campaign') return q.get('SELECT city_id FROM ad_campaigns WHERE id = ?', j.refId)?.city_id ?? null;
  return null;
}

/** @param {{type:string, refType:string, refId:number, memo?:string, by?:number|null, segment?:string|null, cityId?:number|null, at?:string, lines:{account:string, partyType?:string, partyId?:number, amount:number}[]}} j */
export function postJournal(j) {
  const lines = j.lines.filter((l) => l.amount !== 0);
  if (lines.some((l) => !Number.isInteger(l.amount))) throw new Error(`Non-integer amount in journal (${j.type})`);
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  if (sum !== 0) throw new Error(`Unbalanced journal (${j.type}): ${sum}`);
  return tx(() => {
    if (ONCE_TYPES.includes(j.type)) {
      const dup = q.get('SELECT id FROM ledger_journals WHERE type = ? AND ref_type = ? AND ref_id = ?', j.type, j.refType, j.refId);
      if (dup) return dup.id; // idempotent: a reference is booked once, never twice
    }
    const r = q.run("INSERT INTO ledger_journals(type, ref_type, ref_id, memo, created_by, segment, city_id, created_at) VALUES (?,?,?,?,?,?,?, COALESCE(?, datetime('now')))",
      j.type, j.refType, j.refId, j.memo || '', j.by ?? null, j.segment ?? null, cityOf(j), j.at ?? null);
    const id = Number(r.lastInsertRowid);
    for (const l of lines) q.run('INSERT INTO ledger_lines(journal_id, account, party_type, party_id, amount) VALUES (?,?,?,?,?)', id, l.account, l.partyType ?? null, l.partyId ?? null, l.amount);
    return id;
  });
}

const bal = (account, partyType, partyId) =>
  q.get('SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account=? AND party_type IS ? AND party_id IS ?', account, partyType, partyId).b;

/** Courier financial position. net > 0 → courier owes platform; net < 0 → platform owes courier. */
export function courierPosition(courierId) {
  const cashHeld = bal('COURIER_CASH', 'courier', courierId);          // debit balance
  const earningsOwed = -bal('COURIER_PAYABLE', 'courier', courierId);  // credit balance
  return { cashHeld, earningsOwed, net: cashHeld - earningsOwed };
}

export const merchantPayable = (storeId) => -bal('MERCHANT_PAYABLE', 'store', storeId);

/** Book a delivered order. */
export function postOrderDelivered(order) {
  const subsidy = order.courier_fee - order.delivery_fee; // merchant-funded free delivery
  const courierEarn = order.courier_fee + order.tip;
  const merchantNet = order.subtotal - order.commission_amount - subsidy;
  const platformRev = order.commission_amount + order.service_fee - order.discount;
  const moneyIn = order.payment_method === 'cod'
    ? { account: 'COURIER_CASH', partyType: 'courier', partyId: order.courier_id, amount: order.total }
    : { account: 'PLATFORM_BANK', amount: order.total };
  return postJournal({
    type: 'order_delivered', refType: 'order', refId: order.id, memo: `طلب ${order.code}`,
    lines: [
      moneyIn,
      { account: 'COURIER_PAYABLE', partyType: 'courier', partyId: order.courier_id, amount: -courierEarn },
      { account: 'MERCHANT_PAYABLE', partyType: 'store', partyId: order.store_id, amount: -merchantNet },
      { account: 'PLATFORM_REVENUE', amount: -platformRev },
    ],
  });
}

/**
 * Settle a courier balance.
 * - cash_office / bank_transfer when courier owes: courier hands over `amount` of COD cash.
 * - bank_transfer when platform owes: platform pays out `amount` of earnings.
 * - wallet_offset: nets earnings against cash held (amount ≤ min(cash, earnings)).
 */
export function settleCourier({ courierId, amount, method, reference, note, by }) {
  return tx(() => {
    const pos = courierPosition(courierId);
    let direction, lines;
    if (method === 'wallet_offset') {
      const max = Math.min(pos.cashHeld, pos.earningsOwed);
      if (max <= 0) throw bad('لا يوجد رصيد قابل للمقاصة');
      if (amount > max) throw bad(`الحد الأقصى للمقاصة ${max}`);
      direction = 'offset';
      lines = [
        { account: 'COURIER_PAYABLE', partyType: 'courier', partyId: courierId, amount },
        { account: 'COURIER_CASH', partyType: 'courier', partyId: courierId, amount: -amount },
      ];
    } else if (pos.net > 0) {
      if (amount > pos.cashHeld) throw bad(`المبلغ يتجاوز النقد المستحق على المندوب (${pos.cashHeld})`);
      direction = 'courier_to_platform';
      lines = [
        { account: method === 'cash_office' ? 'PLATFORM_CASH' : 'PLATFORM_BANK', amount },
        { account: 'COURIER_CASH', partyType: 'courier', partyId: courierId, amount: -amount },
      ];
    } else if (pos.net < 0) {
      if (method === 'cash_office' || method === 'bank_transfer') {
        if (amount > pos.earningsOwed) throw bad(`المبلغ يتجاوز مستحقات المندوب (${pos.earningsOwed})`);
      }
      direction = 'platform_to_courier';
      lines = [
        { account: 'COURIER_PAYABLE', partyType: 'courier', partyId: courierId, amount },
        { account: method === 'cash_office' ? 'PLATFORM_CASH' : 'PLATFORM_BANK', amount: -amount },
      ];
    } else {
      throw bad('رصيد المندوب متوازن ولا يحتاج إلى تسوية');
    }
    const journalId = postJournal({ type: 'courier_settlement', refType: 'courier', refId: courierId, memo: note || '', by, lines });
    const after = courierPosition(courierId);
    const r = q.run(`INSERT INTO settlements(courier_id, amount, direction, method, reference, note, journal_id, balance_before, balance_after, settled_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, courierId, amount, direction, method, reference || '', note || '', journalId, pos.net, after.net, by);
    const settlementId = Number(r.lastInsertRowid);
    // When both legs are fully cleared, mark every outstanding trip as settled by this settlement.
    if (after.cashHeld === 0 && after.earningsOwed === 0) {
      q.run("UPDATE orders SET settlement_id=? WHERE courier_id=? AND status='DELIVERED' AND settlement_id IS NULL", settlementId, courierId);
    }
    return { settlementId, before: pos, after };
  });
}

/** Pay out (part of) a merchant's payable balance. */
export function settleMerchant({ storeId, amount, method, reference, note, by }) {
  return tx(() => {
    const before = merchantPayable(storeId);
    if (before <= 0) throw bad('لا توجد مستحقات لهذا التاجر');
    if (amount > before) throw bad(`المبلغ يتجاوز مستحقات التاجر (${before})`);
    const journalId = postJournal({
      type: 'merchant_settlement', refType: 'store', refId: storeId, memo: note || '', by,
      lines: [
        { account: 'MERCHANT_PAYABLE', partyType: 'store', partyId: storeId, amount },
        { account: method === 'cash_office' ? 'PLATFORM_CASH' : 'PLATFORM_BANK', amount: -amount },
      ],
    });
    const r = q.run(`INSERT INTO merchant_settlements(store_id, amount, method, reference, note, journal_id, balance_before, balance_after, settled_by)
      VALUES (?,?,?,?,?,?,?,?,?)`, storeId, amount, method, reference || '', note || '', journalId, before, merchantPayable(storeId), by);
    return { settlementId: Number(r.lastInsertRowid), before, after: merchantPayable(storeId) };
  });
}

/** Store account balance across legacy (MERCHANT_PAYABLE) and current (STORE_RECEIVABLE) accounts. > 0: store owes Tawseela. */
export const storeBalance = (storeId) =>
  q.get("SELECT COALESCE(SUM(amount),0) AS b FROM ledger_lines WHERE account IN ('STORE_RECEIVABLE','MERCHANT_PAYABLE') AND party_type = 'store' AND party_id = ?", storeId).b;
/** Earnings Tawseela owes the courier (> 0). */
export const courierEarnings = (courierId) => -bal('COURIER_PAYABLE', 'courier', courierId);

/** Split a delivery charge between courier and Tawseela using the share recorded on the order. */
export function splitDelivery(fee, courierPct) {
  const courier = Math.round((fee * courierPct) / 100);
  return { courier, platform: fee - courier };
}

/** Book a delivered order under the direct-to-store payment model. */
export function postOrderDeliveredDirect(order) {
  const subsidy = order.courier_fee - order.delivery_fee; // store-funded free delivery
  const adFee = order.ad_fee || 0; // pay-on-results promotion fee (lib/ads.js)
  const owed = order.courier_fee + order.service_fee + order.tip + order.commission_amount + adFee - order.discount;
  // Paid from the customer's wallet: ZOL FOOD already holds the whole total, so the store is owed the order less what it would have owed.
  const fromWallet = order.paid_by === 'wallet' ? order.total : 0;
  return postJournal({
    type: 'order_delivered_direct', refType: 'order', refId: order.id, memo: `طلب ${order.code}${subsidy ? ' (توصيل مجاني على حساب المتجر)' : ''}`, segment: order.vertical,
    lines: [
      { account: 'STORE_RECEIVABLE', partyType: 'store', partyId: order.store_id, amount: owed - fromWallet },
      ...(fromWallet ? [{ account: 'WALLET_HOLD', partyType: 'order', partyId: order.id, amount: fromWallet }] : []),
      { account: 'PLATFORM_DELIVERY_SHARE', amount: -order.platform_delivery_share },
      { account: 'COURIER_PAYABLE', partyType: 'courier', partyId: order.courier_id, amount: -(order.courier_share + order.tip) },
      { account: 'COMMISSION_REVENUE', amount: -order.commission_amount },
      { account: 'SERVICE_FEE_REVENUE', amount: -order.service_fee },
      { account: 'AD_REVENUE', amount: -adFee },
      { account: 'PROMO_EXPENSE', amount: order.discount },
    ],
  });
}

/** Post a traceable adjustment. amount > 0 increases what the party owes Tawseela (store) / reduces courier earnings. */
export function postAdjustment({ partyType, partyId, orderId, amount, reason, by, segment }) {
  const account = partyType === 'store' ? 'STORE_RECEIVABLE' : 'COURIER_PAYABLE';
  return tx(() => {
    const journalId = postJournal({
      type: 'adjustment', refType: orderId ? 'order' : partyType, refId: orderId || partyId, memo: reason, by, segment,
      lines: [{ account, partyType, partyId, amount }, { account: 'ADJUSTMENTS', amount: -amount }],
    });
    const r = q.run('INSERT INTO adjustments(party_type, party_id, order_id, amount, reason, journal_id, created_by) VALUES (?,?,?,?,?,?,?)', partyType, partyId, orderId || null, amount, reason, journalId, by);
    return Number(r.lastInsertRowid);
  });
}

/** Post a verified settlement payment. */
export function postStatementPayment({ partyType, partyId, direction, amount, method, by, segment, memo }) {
  const party = partyType === 'store' ? 'STORE_RECEIVABLE' : 'COURIER_PAYABLE';
  const sign = direction === 'to_platform' ? 1 : -1; // to_platform: money in, party balance down
  // Settled from the store's security deposit: the money is already in ZOL FOOD's account, held for the store.
  const money = method === 'deposit' ? { account: 'STORE_DEPOSIT', partyType: 'store', partyId, amount: sign * amount }
    : { account: method === 'cash_office' ? 'PLATFORM_CASH' : 'PLATFORM_BANK', amount: sign * amount };
  return postJournal({
    type: 'statement_payment', refType: partyType, refId: partyId, memo, by, segment,
    lines: [money, { account: party, partyType, partyId, amount: -sign * amount }],
  });
}

/** Store security deposit: what ZOL FOOD holds for a store (a liability; credit balance). */
export const depositBalance = (storeId) => -bal('STORE_DEPOSIT', 'store', storeId);
export function postDepositReceived(dep, store, by = null) {
  return postJournal({ type: 'store_deposit', refType: 'store_deposit', refId: dep.id, memo: `تأمين ${store.name}${dep.reference ? ` — ${dep.reference}` : ''}`, by, segment: store.vertical, cityId: store.city_id,
    lines: [{ account: 'PLATFORM_BANK', amount: dep.amount }, { account: 'STORE_DEPOSIT', partyType: 'store', partyId: store.id, amount: -dep.amount }] });
}
export function postDepositReleased(dep, store, by = null) {
  return postJournal({ type: 'deposit_released', refType: 'store_deposit', refId: dep.id, memo: `إرجاع تأمين ${store.name} — ${dep.reference || ''}`, by, segment: store.vertical, cityId: store.city_id,
    lines: [{ account: 'PLATFORM_BANK', amount: -dep.amount }, { account: 'STORE_DEPOSIT', partyType: 'store', partyId: store.id, amount: dep.amount }] });
}
/** ZOL FOOD returned a customer's transfer because the store did not: cash out now, the store owes it (an adjustment). */
export function postRefundOnBehalf(refund, by) {
  return postJournal({ type: 'refund_on_behalf', refType: 'order_refund', refId: refund.id, memo: `استرداد للعميل نيابة عن المتجر — ${refund.zol_ref}`, by,
    lines: [{ account: 'ADJUSTMENTS', amount: refund.amount }, { account: 'PLATFORM_BANK', amount: -refund.amount }] });
}

/** Registration fee confirmed as received in Tawseela's bank account → revenue. Idempotent per store. */
export function postRegFeePaid(store, by = null) {
  if (!store || store.reg_fee_status !== 'paid' || !(store.reg_fee_amount > 0)) return null;
  return postJournal({
    type: 'reg_fee', refType: 'store', refId: store.id, memo: `رسوم تسجيل ${store.name}${store.reg_fee_ref ? ` — ${store.reg_fee_ref}` : ''}`, by, segment: store.vertical,
    at: store.reg_fee_verified_at ? String(store.reg_fee_verified_at).replace('T', ' ').slice(0, 19) : undefined,
    lines: [{ account: 'PLATFORM_BANK', amount: store.reg_fee_amount }, { account: 'REG_FEE_REVENUE', amount: -store.reg_fee_amount }],
  });
}

/** A late-payment fine the store paid and Tawseela confirmed → fine revenue. */
export function postFinePaid(fine, store, by = null) {
  if (!fine || fine.status !== 'paid' || !(fine.amount > 0)) return null;
  return postJournal({
    type: 'store_fine', refType: 'store_fine', refId: fine.id, memo: `غرامة تأخير سداد — ${store?.name || ''}${fine.reference ? ` — ${fine.reference}` : ''}`, by, segment: store?.vertical ?? null, cityId: store?.city_id ?? null,
    lines: [{ account: 'PLATFORM_BANK', amount: fine.amount }, { account: 'FINE_REVENUE', amount: -fine.amount }],
  });
}

/** Paid ad campaign (package / slot) confirmed as received → ad revenue. Pay-on-results fees are booked per order. */
export function postAdCampaignPaid(c, by = null) {
  if (!c || c.kind === 'performance' || !(c.price > 0) || !['scheduled', 'active', 'paused', 'expired', 'cancelled'].includes(c.status) || !c.decided_at) return null;
  const store = q.get('SELECT name, vertical FROM stores WHERE id = ?', c.store_id);
  return postJournal({
    type: 'ad_campaign', refType: 'ad_campaign', refId: c.id, memo: `حملة ترويج #${c.id} — ${store?.name || ''}${c.pay_ref ? ` — ${c.pay_ref}` : ''}`, by, segment: store?.vertical ?? null,
    at: String(c.decided_at).replace('T', ' ').slice(0, 19),
    lines: [{ account: 'PLATFORM_BANK', amount: c.price }, { account: 'AD_REVENUE', amount: -c.price }],
  });
}

/** Boot-time catch-up: book any confirmed registration fees / paid campaigns that are not yet in the ledger. */
export function backfillRevenueJournals() {
  let n = 0;
  for (const s of q.all("SELECT * FROM stores WHERE reg_fee_status = 'paid' AND reg_fee_amount > 0 AND NOT EXISTS (SELECT 1 FROM ledger_journals j WHERE j.type = 'reg_fee' AND j.ref_type = 'store' AND j.ref_id = stores.id)")) { postRegFeePaid(s); n++; }
  for (const c of q.all("SELECT * FROM ad_campaigns WHERE kind <> 'performance' AND price > 0 AND decided_at IS NOT NULL AND status IN ('scheduled','active','paused','expired','cancelled') AND NOT EXISTS (SELECT 1 FROM ledger_journals j WHERE j.type = 'ad_campaign' AND j.ref_id = ad_campaigns.id)")) { postAdCampaignPaid(c); n++; }
  return n;
}
