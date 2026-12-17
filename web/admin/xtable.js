// «جدول احترافي» — spreadsheet-style grid used across the finance centre:
// sticky header, click-to-sort, quick search, accounting number format (negatives in red brackets), a live totals
// row over the visible rows, and export to Excel (CSV, UTF-8 with BOM so Arabic opens correctly) or print.
import { html, mount, toast } from '/shared/ui.js';

const nf = new Intl.NumberFormat('en-US');
const dtf = new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-GB' : 'ar-SD-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Khartoum' });
const df = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Khartoum' });
const toDate = (s) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z') : null);

/** Accounting format: 12,500 · (3,000) for negatives · — for zero when blankZero. */
export function acct(n, { blankZero = false } = {}) {
  const v = Number(n || 0);
  if (!v && blankZero) return html`<span class="muted">—</span>`;
  return v < 0 ? html`<span class="num neg">(${nf.format(-v)})</span>` : html`<span class="num">${nf.format(v)}</span>`;
}
const NUMERIC = ['money', 'int', 'pct'];
const cellText = (c, r) => {
  const v = c.value ? c.value(r) : r[c.key];
  if (v === null || v === undefined) return '';
  if (c.type === 'date') return toDate(v) ? df.format(toDate(v)) + ' ' + toDate(v).toISOString().slice(11, 16) : '';
  return v;
};

/**
 * Render a grid into el.
 * columns: [{ key, label, type: 'money'|'int'|'pct'|'text'|'date', sum?: bool, value?: (row) => any, render?: (row) => tpl, cls?, hint? }]
 */
export function xtable(el, { columns, rows, filename = 'tawseela-report', empty = 'لا توجد بيانات', onRow = null, search = true, title = '', note = '', sort: initialSort = null, actions = '', totalLabel = 'الإجمالي' }) {
  let q = '';
  let sort = initialSort; // { key, dir: 1 | -1 }
  const sortVal = (c, r) => { const v = c.value ? c.value(r) : r[c.key]; return NUMERIC.includes(c.type) ? Number(v || 0) : c.type === 'date' ? (toDate(v)?.getTime() || 0) : String(v ?? ''); };
  const visible = () => {
    let out = rows;
    if (q) { const n = q.toLowerCase(); out = out.filter((r) => columns.some((c) => String(cellText(c, r)).toLowerCase().includes(n))); }
    if (sort) { const c = columns.find((x) => x.key === sort.key); if (c) out = [...out].sort((a, b) => { const x = sortVal(c, a), y = sortVal(c, b); return (x > y ? 1 : x < y ? -1 : 0) * sort.dir; }); }
    return out;
  };
  const cell = (c, r) => {
    if (c.render) return c.render(r);
    const v = c.value ? c.value(r) : r[c.key];
    if (c.type === 'money') return acct(v, { blankZero: c.blankZero });
    if (c.type === 'int') return html`<span class="num">${nf.format(Number(v || 0))}</span>`;
    if (c.type === 'pct') return html`<span class="num">${v ?? '—'}${v === null || v === undefined ? '' : '%'}</span>`;
    if (c.type === 'date') return v ? html`<span class="small">${dtf.format(toDate(v))}</span>` : html`<span class="muted">—</span>`;
    return v ?? '';
  };
  const body = () => {
    const vis = visible();
    const sums = Object.fromEntries(columns.filter((c) => c.sum).map((c) => [c.key, vis.reduce((a, r) => a + Number((c.value ? c.value(r) : r[c.key]) || 0), 0)]));
    return { vis, sums, tpl: html`<tbody>${vis.length ? vis.map((r, i) => html`<tr class="${onRow ? 'click' : ''}" data-i="${rows.indexOf(r)}">${columns.map((c) => html`<td class="${NUMERIC.includes(c.type) ? 'n' : ''} ${c.cls || ''}">${cell(c, r)}</td>`)}</tr>`)
      : html`<tr><td colspan="${columns.length}"><div class="empty">${empty}</div></td></tr>`}</tbody>
      ${columns.some((c) => c.sum) && vis.length ? html`<tfoot><tr>${columns.map((c, i) => html`<td class="${NUMERIC.includes(c.type) ? 'n' : ''}">${c.sum ? (c.type === 'money' ? acct(sums[c.key]) : html`<span class="num">${nf.format(sums[c.key])}</span>`) : i === 0 ? html`<b>${totalLabel}${search && vis.length > 1 ? ` (${nf.format(vis.length)})` : ''}</b>` : ''}</td>`)}</tr></tfoot>` : ''}` };
  };
  const head = () => html`<thead><tr>${columns.map((c) => html`<th class="${NUMERIC.includes(c.type) ? 'n' : ''}" data-sort="${c.key}" title="${c.hint || 'اضغط للترتيب'}">${c.label}${sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</th>`)}</tr></thead>`;

  mount(el, html`<div class="xt">
    ${title || search || true ? html`<div class="xt-bar">${title ? html`<b class="xt-title">${title}</b>` : ''}
      ${search ? html`<input class="input xt-q" type="search" placeholder="🔎 بحث في الجدول…" aria-label="بحث في الجدول">` : ''}
      <span class="xt-count small muted"></span><span class="grow"></span>${actions}
      <button class="btn btn-sm btn-outline" data-x="csv" title="يفتح مباشرة في Excel">⬇️ Excel</button><button class="btn btn-sm btn-ghost" data-x="print">🖨️ طباعة</button></div>` : ''}
    ${note ? html`<p class="tiny muted xt-note">${note}</p>` : ''}
    <div class="xt-wrap"><table class="xt-table"></table></div></div>`);
  const table = el.querySelector('.xt-table');
  const draw = () => {
    const b = body();
    table.innerHTML = String(html`${head()}${b.tpl}`);
    const cnt = el.querySelector('.xt-count');
    if (cnt) cnt.textContent = `${nf.format(b.vis.length)} صف${q ? ` من ${nf.format(rows.length)}` : ''}`;
  };
  draw();
  el.querySelector('.xt-q')?.addEventListener('input', (e) => { q = e.target.value.trim(); draw(); });
  table.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th) { const k = th.dataset.sort; sort = sort?.key === k ? (sort.dir === 1 ? { key: k, dir: -1 } : null) : { key: k, dir: NUMERIC.includes(columns.find((c) => c.key === k)?.type) ? -1 : 1 }; draw(); return; }
    const tr = e.target.closest('tbody tr[data-i]');
    if (tr && onRow && !e.target.closest('button,a')) onRow(rows[Number(tr.dataset.i)], tr);
  });
  const cols = columns;
  el.querySelector('[data-x=csv]')?.addEventListener('click', () => {
    const vis = visible();
    const columns = cols.filter((c) => !c.noExport);
    const esc = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [columns.map((c) => esc(c.label)).join(',')];
    for (const r of vis) lines.push(columns.map((c) => esc(c.csv ? c.csv(r) : cellText(c, r))).join(','));
    if (columns.some((c) => c.sum)) lines.push(columns.map((c, i) => (c.sum ? vis.reduce((a, r) => a + Number((c.value ? c.value(r) : r[c.key]) || 0), 0) : i === 0 ? totalLabel : '')).join(','));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${filename}-${df.format(new Date())}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`تم تصدير ${nf.format(vis.length)} صف — يفتح في Excel`, 'success');
  });
  el.querySelector('[data-x=print]')?.addEventListener('click', () => {
    const w = el.querySelector('.xt');
    w.classList.add('xt-printing'); document.body.classList.add('xt-print-mode');
    const done = () => { w.classList.remove('xt-printing'); document.body.classList.remove('xt-print-mode'); removeEventListener('afterprint', done); };
    addEventListener('afterprint', done); print(); setTimeout(done, 1500);
  });
  return { redraw: draw, setRows: (r) => { rows = r; draw(); } };
}
