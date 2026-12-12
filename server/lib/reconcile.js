// Bank statement reconciliation («مطابقة كشف البنك»).
//
// The finance team downloads the statement of ZOL FOOD's one account (بنكك / فوري) and uploads it (Excel, CSV, or the
// text copied from the bank app). Every transfer still waiting for confirmation anywhere in the platform is looked up
// in it: a row holding the transfer number AND the exact amount is a match; the number with another amount is flagged;
// a transfer missing from the statement is listed as not arrived. Nothing is confirmed automatically — the team ticks
// the matches and confirms them in one step, each through the same confirmation the platform already uses.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { q } from '../db.js';
import { bad } from './http.js';
import { normRef } from './payref.js';
import { verifyPayment } from './statements.js';
import { decideFine } from './discipline.js';
import { decideFee } from './regfee.js';
import { decideErrand } from './errands.js';
import { decideCampaign } from './ads.js';
import { decideDeposit } from './deposits.js';
import { getOrder } from './orders.js';

export const KIND_AR = { statement_payment: 'سداد كشف متجر', fine: 'غرامة', reg_fee: 'رسوم تسجيل', errand: 'مشوار', ad: 'حملة ترويج', deposit: 'تأمين متجر' };

/** Everything paid to ZOL FOOD's account that still waits for the finance team. */
export function pendingTransfers() {
  return [
    ...q.all(`SELECT 'statement_payment' AS kind, p.id, p.reference AS ref, p.amount, p.recorded_at AS at, s.name AS who FROM statement_payments p
      JOIN statements t ON t.id = p.statement_id LEFT JOIN stores s ON t.party_type = 'store' AND s.id = t.party_id
      WHERE p.status = 'pending_verification' AND p.direction = 'to_platform' AND p.via_deposit = 0`),
    ...q.all(`SELECT 'fine' AS kind, f.id, f.reference AS ref, f.amount, f.submitted_at AS at, s.name AS who FROM store_fines f JOIN stores s ON s.id = f.store_id WHERE f.status = 'submitted'`),
    ...q.all(`SELECT 'reg_fee' AS kind, s.id, s.reg_fee_ref AS ref, s.reg_fee_amount AS amount, s.reg_fee_submitted_at AS at, s.name AS who FROM stores s WHERE s.reg_fee_status = 'submitted'`),
    ...q.all(`SELECT 'errand' AS kind, o.id, o.payment_ref AS ref, o.total AS amount, o.created_at AS at, u.name AS who FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.kind = 'errand' AND o.status = 'PLACED' AND o.payment_status = 'pending'`),
    ...q.all(`SELECT 'ad' AS kind, a.id, a.pay_ref AS ref, a.price AS amount, a.submitted_at AS at, s.name AS who FROM ad_campaigns a JOIN stores s ON s.id = a.store_id WHERE a.status = 'submitted' AND a.price > 0`),
    ...q.all(`SELECT 'deposit' AS kind, d.id, d.reference AS ref, d.amount, d.created_at AS at, s.name AS who FROM store_deposits d JOIN stores s ON s.id = d.store_id WHERE d.kind = 'payment' AND d.status = 'pending'`),
  ].map((x) => ({ ...x, kindAr: KIND_AR[x.kind] }));
}

// ------------------------------------------------------------------ reading the statement
/** Minimal .xlsx reader: the first sheet's cells as rows of text (shared strings + inline values). */
function unzip(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw bad('ملف Excel غير صالح');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (!/^xl\/(sharedStrings|worksheets\/sheet1)\.xml$/.test(name)) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.subarray(start, start + csize);
    const out = method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: 50e6 });
    files[name] = out.toString('utf8');
  }
  return files;
}
const unxml = (s) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function xlsxRows(buf) {
  const f = unzip(buf);
  const sheet = f['xl/worksheets/sheet1.xml'];
  if (!sheet) throw bad('ما لقينا ورقة بيانات في ملف Excel');
  const shared = [...(f['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml(m[1]));
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) => [...row[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
    const t = /t="(\w+)"/.exec(c[1])?.[1];
    const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] || '')?.[1];
    if (t === 's') return shared[Number(v)] ?? '';
    if (t === 'inlineStr') return unxml(c[2] || '');
    return v == null ? '' : unxml(v);
  }).join(' | '));
}
/** The statement as lines of text, whatever form it came in. */
export function statementLines({ text, fileDataUrl }) {
  let lines;
  if (fileDataUrl) {
    const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(fileDataUrl);
    if (!m) throw bad('ملف غير صالح');
    const buf = Buffer.from(m[3], m[2] ? 'base64' : 'utf8');
    if (buf.length > 10e6) throw bad('الملف كبير جداً (الحد 10 ميجا)');
    lines = buf.subarray(0, 2).toString() === 'PK' ? xlsxRows(buf) : buf.toString('utf8').split(/\r?\n/);
  } else lines = String(text || '').split(/\r?\n/);
  lines = lines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw bad('الكشف فاضي — ارفع ملف الكشف أو الصق نصه');
  if (lines.length > 20000) throw bad('الكشف أطول من الحد (20,000 سطر)');
  return lines;
}
// Numbers in a row (amounts written as 12,500 or 12500.00 or ١٢٥٠٠).
const AR_DIGITS = /[٠-٩]/g;
const latin = (s) => s.replace(AR_DIGITS, (d) => String(d.charCodeAt(0) - 0x660));
const amounts = (line) => new Set([...latin(line).matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ''))).filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.round(n)));

/** Match the statement against everything pending. */
export function reconcile({ text, fileDataUrl }, by) {
  const lines = statementLines({ text, fileDataUrl });
  const rows = lines.map((l) => ({ line: l.slice(0, 300), norm: normRef(l) || '', tokens: new Set(l.split(/[\s|,;\t]+/).map((t) => normRef(t)).filter(Boolean)), nums: amounts(l) }));
  const matched = [], wrongAmount = [], missing = [];
  for (const p of pendingTransfers()) {
    const ref = normRef(p.ref || '');
    // the number must stand as its own field; a long number (8+) may also sit inside a longer bank field
    const hit = ref && ref.length >= 4 ? rows.filter((r) => r.tokens.has(ref) || (ref.length >= 8 && r.norm.includes(ref))) : [];
    if (!hit.length) { missing.push(p); continue; }
    const exact = hit.find((r) => r.nums.has(p.amount));
    if (exact) matched.push({ ...p, line: exact.line });
    else wrongAmount.push({ ...p, line: hit[0].line });
  }
  const hash = crypto.createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 40);
  const run = Number(q.run('INSERT INTO bank_reconciliations(file_hash, rows, matched, created_by) VALUES (?,?,?,?)', hash, lines.length, matched.length, by.id).lastInsertRowid);
  return { run, rows: lines.length, matched, wrongAmount, missing };
}

/** Confirm the matches the finance team ticked — each re-checked against the statement it came from. */
export function confirmMatches(runId, items, by, { text, fileDataUrl }) {
  const run = q.get('SELECT * FROM bank_reconciliations WHERE id = ? AND created_by = ?', runId, by.id);
  if (!run) throw bad('المطابقة غير موجودة — ارفع الكشف من جديد');
  const again = reconcile({ text, fileDataUrl }, by); // the same statement must still show each transfer, with its amount
  q.run('DELETE FROM bank_reconciliations WHERE id = ?', again.run);
  const ok = new Set(again.matched.map((m) => `${m.kind}:${m.id}`));
  const done = [], skipped = [];
  for (const it of items) {
    const key = `${it.kind}:${it.id}`;
    if (!ok.has(key)) { skipped.push({ ...it, why: 'غير مطابق في الكشف' }); continue; }
    try {
      if (it.kind === 'statement_payment') verifyPayment(it.id, by, true);
      else if (it.kind === 'fine') decideFine(it.id, true, by, 'مطابقة كشف البنك');
      else if (it.kind === 'reg_fee') decideFee(it.id, 'confirm', by.id, 'مطابقة كشف البنك');
      else if (it.kind === 'errand') decideErrand(getOrder(it.id), by, true);
      else if (it.kind === 'ad') decideCampaign(it.id, 'approve', by.id, 'مطابقة كشف البنك');
      else if (it.kind === 'deposit') decideDeposit(it.id, by, true, 'مطابقة كشف البنك');
      done.push(it);
    } catch (e) { skipped.push({ ...it, why: e.message }); }
  }
  q.run('UPDATE bank_reconciliations SET confirmed = confirmed + ? WHERE id = ?', done.length, runId);
  return { confirmed: done.length, skipped };
}
