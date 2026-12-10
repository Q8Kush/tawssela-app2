// «متجر موثّق» — ZOL FOOD's verified-store seal. A scalloped rosette in the brand orange melting into gold, a white
// tick, a soft shine and an inner ring. Used on store cards (small), the store page (with a ribbon that explains what was
// checked) and in the merchant's «روّج متجرك» page.
import { html, raw, sheet } from '/shared/ui.js';

let uid = 0;
/** The seal as inline SVG. size in px. */
export function seal(size = 18, { title = 'متجر موثّق من زول فود' } = {}) {
  const id = `zv${++uid}`;
  const lobes = Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6;
    return `<circle cx="${(12 + 8.3 * Math.cos(a)).toFixed(2)}" cy="${(12 + 8.3 * Math.sin(a)).toFixed(2)}" r="3.55"/>`;
  }).join('');
  return raw(`<svg class="zv-seal" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="${title}"><title>${title}</title>
    <defs><linearGradient id="${id}g" x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFB21A"/><stop offset=".55" stop-color="#FF7A00"/><stop offset="1" stop-color="#E64A00"/></linearGradient>
    <radialGradient id="${id}s" cx="8.5" cy="6.5" r="9" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
    <g fill="url(#${id}g)">${lobes}<circle cx="12" cy="12" r="9.2"/></g>
    <circle cx="12" cy="12" r="7.1" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width=".7"/>
    <circle cx="12" cy="12" r="10.6" fill="url(#${id}s)"/>
    <path d="M8.1 12.3l2.6 2.6 5.3-5.6" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
}

/** «متجر موثّق» in each kind of store's own words. */
export const BADGE_AR = { restaurant: 'مطعم موثّق', pharmacy: 'صيدلية موثّقة', supermarket: 'سوبر ماركت موثّق' };
const OF = { restaurant: 'المطعم', pharmacy: 'الصيدلية', supermarket: 'المتجر' };
export const badgeName = (vertical) => BADGE_AR[vertical] || 'متجر موثّق';

/** The ribbon under the store name: tap → what «موثّق» means. */
export const ribbon = (vertical) => html`<button type="button" class="zv-ribbon" data-act="zv-info">${seal(18)}<span>${badgeName(vertical)}</span><i>من زول فود</i></button>`;

const fmtSince = (d) => { try { return new Date(`${d}T00:00:00Z`).toLocaleDateString('ar-EG', { month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch { return d; } };
/** Bottom sheet explaining the badge to the customer. */
export function verifiedInfo(storeName, since, vertical) {
  const of = OF[vertical] || 'المتجر';
  sheet({
    title: '',
    body: html`<div class="zv-info"><div class="zv-hero">${seal(76)}</div>
      <h3>${storeName} — ${badgeName(vertical)}</h3>
      ${since ? html`<p class="small muted">موثّق منذ ${fmtSince(since)}</p>` : ''}
      <ul class="zv-checks">
        <li>${seal(16)}<span>فريق زول فود راجع <b>السجل التجاري والرخصة</b>${vertical === 'pharmacy' ? html` و<b>ترخيص الصيدلي</b>` : ''}</span></li>
        <li>${seal(16)}<span>تأكدنا من <b>موقع ${of} الحقيقي</b> ورقم التواصل</span></li>
        <li>${seal(16)}<span><b>حساب التحويل</b> باسم ${of} نفسه</span></li>
        <li>${seal(16)}<span>${of} <b>${vertical === 'pharmacy' ? 'ملتزمة' : 'ملتزم'} بالتسويات</b> و${vertical === 'pharmacy' ? 'تقييماتها' : 'تقييماته'} جيدة</span></li>
      </ul>
      <p class="tiny muted">التوثيق يتجدد شهرياً، ويسقط تلقائياً لو ${of} ${vertical === 'pharmacy' ? 'أُوقفت أو خالفت' : 'أُوقف أو خالف'} شروط زول فود.</p></div>`,
  });
}
