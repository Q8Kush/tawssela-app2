// Public order tracking: the link a customer (often abroad) sends to the person receiving the order.
// The token lives in the URL fragment, so it never reaches the server in a URL or a Referer. No prices, no phone numbers.
import { html, raw, mount, $, fmtTime, fmtDateTime, VEHICLE_AR as VEHICLE } from '/shared/ui.js';
import { qrSvg } from '/shared/qr.js';
import { showMap } from '/shared/map.js';

const box = $('#box');
const token = decodeURIComponent(location.hash.replace(/^#/, ''));
const STEPS = [['PLACED', 'تم استلام الطلب'], ['PREPARING', 'المتجر يجهّز الطلب'], ['READY_FOR_PICKUP', 'الطلب جاهز'], ['PICKED_UP', 'المندوب استلم الطلب'], ['ON_THE_WAY', 'في الطريق'], ['DELIVERED', 'تم التسليم']];
const FAILED = { CANCELLED: 'تم إلغاء الطلب', REJECTED: 'تعذّر على المتجر قبول الطلب', DELIVERY_FAILED: 'تعذّر التوصيل' };
let map = null, timer = null;

async function load() {
  let d;
  try {
    const res = await fetch(`/api/track/${encodeURIComponent(token)}`);
    d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'الرابط غير صالح');
  } catch (e) {
    clearInterval(timer);
    mount(box, html`<div class="alert danger">${e.message === 'Failed to fetch' ? 'تعذّر الاتصال، تحقق من الإنترنت' : e.message}</div><a class="btn btn-outline btn-block" style="margin-top:.8rem" href="/customer/">افتح زول فود</a>`);
    return;
  }
  const idx = STEPS.findIndex(([s]) => s === d.status);
  const failed = !!FAILED[d.status];
  const live = ['PICKED_UP', 'ON_THE_WAY'].includes(d.status);
  mount(box, html`
    ${d.recipient ? html`<div class="gift"><div class="small" style="opacity:.85">🎁 طلب من زول فود</div>
      <h1>${d.sender ? `${d.sender} طلب ليك` : 'طلب ليك'} يا ${d.recipient}</h1>
      ${d.giftNote ? html`<div class="note">💌 ${d.giftNote}</div>` : ''}</div>` : ''}
    <div class="card">
      <div class="tiny muted">طلب رقم <span class="num">${d.code}</span> · ${d.store?.name || ''}</div>
      <div class="st ${failed ? 'red' : d.status === 'DELIVERED' ? 'green' : ''}">${failed ? FAILED[d.status] : d.statusAr}</div>
      ${!failed ? html`<div class="progress" style="margin-top:.6rem"><i style="width:${((idx + 1) / STEPS.length) * 100}%"></i></div>` : ''}
      ${d.courier && !failed && d.status !== 'DELIVERED' ? html`<p class="small" style="margin-top:.7rem">🛵 المندوب <b>${d.courier.name}</b>${VEHICLE[d.courier.vehicle] ? ` · ${VEHICLE[d.courier.vehicle]}` : ''} — بيتصل بالمستلم عند الوصول</p>` : ''}
    </div>
    ${d.handover ? html`<div class="card handover-card"><b>🔐 رمز الاستلام</b>
      <p class="small muted" style="margin:.3rem 0 0">لما يصل المندوب، اعرض له الباركود ده يصوّره من الشاشة — ده إثبات إن الطلب وصلك إنت.</p>
      <div class="qr">${raw(qrSvg(d.handover.qr, { size: 240 }))}</div>
      <div class="handover-digits num">${d.handover.code}</div>
      <p class="handover-warn">⚠️ لا تعطِ المندوب الرمز ولا تخليه يصوّر الباركود إلا بعد ما تستلم الطلب في يدك.</p></div>` : ''}
    ${live && d.courier?.lat != null ? html`<div id="map"></div>` : ''}
    ${d.proofPhoto ? html`<div class="card proof"><b>📸 صورة التسليم</b><img src="${d.proofPhoto}" alt="صورة التسليم" loading="lazy"></div>` : ''}
    <div class="card"><ul class="timeline">${STEPS.map(([s, t], i) => {
      const ev = d.events.find((e) => e.status === s);
      const cls = failed ? (ev ? 'done' : '') : i < idx || (i === idx && s === 'DELIVERED') ? 'done' : i === idx ? 'current' : '';
      return html`<li class="${cls}"><span class="dot">${cls === 'done' ? '✓' : ''}</span><b>${t}</b>${ev ? html` <span class="tiny muted">${fmtTime(ev.at)}</span>` : ''}</li>`;
    })}</ul></div>
    <div class="card"><b>🧾 محتويات الطلب</b>${d.items.map((i) => html`<div class="sum-row small"><span>${i.name}</span><span class="num">× ${i.qty}</span></div>`)}
      <p class="tiny muted" style="margin-top:.5rem">📍 ${d.to.label} — ${d.to.details}</p></div>
    <p class="tiny muted center" style="margin-top:1rem">آخر تحديث ${fmtDateTime(new Date().toISOString())} · الصفحة بتتحدث تلقائياً</p>
    <a class="btn btn-primary btn-block" style="margin-top:.6rem" href="/customer/">🍔 اطلب إنت كمان من زول فود</a>`);
  if (live && d.courier?.lat != null) {
    try { map?.map?.remove?.(); } catch { /* gone */ }
    showMap($('#map'), [{ lat: d.store.lat, lng: d.store.lng, emoji: '🏪', label: d.store.name }, { lat: d.to.lat, lng: d.to.lng, emoji: '🏠', bg: 'brand', label: d.recipient || 'العنوان' }, { lat: d.courier.lat, lng: d.courier.lng, emoji: '🛵', bg: 'brand', label: d.courier.name }])
      .then((c) => { map = c; }).catch(() => {});
  }
  if (failed || d.status === 'DELIVERED') clearInterval(timer);
}

if (!token) mount(box, html`<div class="alert danger">الرابط ناقص.</div>`);
else { load(); timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20000); }
