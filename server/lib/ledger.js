// Double-entry ledger. Each journal's lines sum to zero (debit = +, credit = −).
// Accounts:
//   COURIER_CASH      (party courier)  cash the courier physically holds that belongs to the platform (asset for platform)
//   COURIER_PAYABLE   (party courier)  earnings the platform owes the courier (liability)
//   MERCHANT_PAYABLE  (party store)    amount the platform owes the merchant (liability)
//   PLATFORM_REVENUE                   commission + service fee − platform-funded discounts
//   PLATFORM_BANK / PLATFORM_CASH      platform money accounts
// Direct-to-store payment model (current): the customer pays the store the full amount; nothing is collected by Tawseela.
//   STORE_RECEIVABLE        (party store)    what the store owes Tawseela (debit +) or Tawseela owes the store (credit −)
//   PLATFORM_DELIVERY_SHARE                  Tawseela's share of delivery charges (configurable, approved 60%)
//   COURIER_PAYABLE         (party courier)  courier's share of delivery charges (approved 40%) + customer tip
//   COMMISSION_REVENUE / SERVICE_FEE_REVENUE / AD_REVENUE / PROMO_EXPENSE / ADJUSTMENTS
// Every journal carries a segment (restaurant | pharmacy | supermarket) so each vertical's ledger can be inspected alone.
import { q, tx } from '../db.js';
import { bad } from './http.js';

/** @param {{type:string, refType:string, refId:number, memo?:string, by?:number|null, lines:{account:string, partyType?:string, partyId?:number, amount:number}[]}} j */
export function postJournal(j) {
  const lines = j.lines.filter((l) => l.amount !== 0);
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  if (sum !== 0) throw new Error(`Unbalanced journal (${j.type}): ${sum}`);
  return tx(() => {
    const r = q.run('INSERT INTO ledger_journals(type, ref_type, ref_id, memo, created_by, segment) VALUES (?,?,?,?,?,?)', j.type, j.refType, j.refId, j.memo || '', j.by ?? null, j.segment ?? null);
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

/** Split a delivery charge between courier and Tawseela using the configured courier share (approved: 40%). */
export function splitDelivery(fee, courierPct) {
  const courier = Math.round((fee * courierPct) / 100);
  return { courier, platform: fee - courier };
}

/** Book a delivered order under the direct-to-store payment model. */
export function postOrderDeliveredDirect(order) {
  const subsidy = order.courier_fee - order.delivery_fee; // store-funded free delivery
  const adFee = order.ad_fee || 0; // pay-on-results promotion fee (lib/ads.js)
  const owed = order.courier_fee + order.service_fee + order.tip + order.commission_amount + adFee - order.discount;
  return postJournal({
    type: 'order_delivered_direct', refType: 'order', refId: order.id, memo: `طلب ${order.code}${subsidy ? ' (توصيل مجاني على حساب المتجر)' : ''}`, segment: order.vertical,
    lines: [
      { account: 'STORE_RECEIVABLE', partyType: 'store', partyId: order.store_id, amount: owed },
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
  const money = method === 'cash_office' ? 'PLATFORM_CASH' : 'PLATFORM_BANK';
  const sign = direction === 'to_platform' ? 1 : -1; // to_platform: money in, party balance down
  return postJournal({
    type: 'statement_payment', refType: partyType, refId: partyId, memo, by, segment,
    lines: [{ account: money, amount: sign * amount }, { account: party, partyType, partyId, amount: -sign * amount }],
  });
}
