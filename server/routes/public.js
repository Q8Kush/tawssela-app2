// Public catalog & discovery endpoints (no auth required).
import { cityContacts } from '../lib/offices.js';
import { handoverPayload, handoverCode, handoverVisible, handoverRequired } from '../lib/handover.js';
import { q, getSetting, arNorm } from '../db.js';
import { bad, notFound } from '../lib/http.js';
import { roadKm, deliveryFee, etaMinutes, storeAvailability, surgeNow, hoursOn, localDay, DAYS_AR } from '../lib/geo.js';
import { cityPromotions, adLabel, track, adsConfig, isVerified, citySponsors, trackSponsors, verifiedSince } from '../lib/ads.js';
import { waConfigured, businessNumber } from '../lib/whatsapp.js';
import { recordVisit } from '../lib/stats.js';
import { limit } from '../lib/security.js';
import { STATUS_AR } from '../lib/orders.js';
import * as places from '../lib/places.js';
import { errandConfig, platformBank } from '../lib/errands.js';

import { VERTICALS, isVertical, AUDIENCES, AUDIENCE_KEYS, audienceTag, BEAUTY_KINDS } from '../lib/verticals.js';
export { VERTICALS };

/** Decorate a store row with customer-facing computed fields relative to a point. */
export function storeCard(s, city, point) {
  const from = point && Number.isFinite(point.lat) ? point : { lat: city.lat, lng: city.lng };
  const km = roadKm(s, from);
  const fee = s.free_delivery ? 0 : deliveryFee(city, km);
  const avail = storeAvailability(s);
  return {
    id: s.id, name: s.name, vertical: s.vertical, audience: s.audience || null, audienceName: audienceTag(s.audience), description: s.description, logo: s.logo, cover: s.cover, tags: [...(s.audience && s.audience !== 'all' ? [audienceTag(s.audience)] : []), ...(s.tags ? s.tags.split(',') : [])],
    rating: s.rating_count ? Math.round((s.rating_sum / s.rating_count) * 10) / 10 : null, ratingCount: s.rating_count,
    etaMinutes: etaMinutes(s.prep_minutes, km), deliveryFee: fee, freeDelivery: !!s.free_delivery, minOrder: Math.max(s.min_order, city.min_order),
    distanceKm: km, verified: isVerified(s.id), open: avail.open, busy: !!avail.busy, closedReason: avail.open ? null : avail.reason, promoText: s.promo_text, featured: !!s.featured,
    address: s.address, lat: s.lat, lng: s.lng, cityId: s.city_id, openTime: s.open_time, closeTime: s.close_time, opensAt: avail.opensAt || null,
    week: DAYS_AR.map((day, i) => ({ day, hours: hoursOn(s, i) })), today: localDay(), paymentInfo: s.payment_info, bank: s.bank_account_no ? { name: s.bank_name, accountNo: s.bank_account_no, accountName: s.bank_account_name } : null,
  };
}

function cityOr404(id) {
  const city = q.get('SELECT * FROM cities WHERE id = ?', Number(id));
  if (!city) throw notFound('المدينة غير موجودة');
  return city;
}
const pointFrom = (query) => (query.lat && query.lng ? { lat: Number(query.lat), lng: Number(query.lng) } : null);

/** The support phone shown to people — empty until the owner sets a real one (the demo placeholder is ignored). */
export const supportPhone = () => { const v = String(getSetting('support_phone', '') || '').trim(); return v === '0912345678' ? '' : v; };

export function registerPublic(r) {
  // Shareable order tracking (the link a customer abroad sends to the family): no login, no prices, no phone numbers.
  r.get('/api/track/:token', ({ params, ip }) => {
    limit(`track:${ip}`, 120, 60e3);
    const t = String(params.token || '');
    if (!/^[A-Za-z0-9_-]{12,40}$/.test(t)) throw notFound('الرابط غير صالح');
    const o = q.get('SELECT * FROM orders WHERE track_token = ?', t);
    if (!o) throw notFound('الرابط غير صالح');
    const store = q.get('SELECT name, logo, vertical, lat, lng FROM stores WHERE id = ?', o.store_id);
    const courier = o.courier_id ? q.get('SELECT u.name, c.vehicle_type, c.lat, c.lng, c.location_at FROM users u JOIN courier_profiles c ON c.user_id = u.id WHERE u.id = ?', o.courier_id) : null;
    const sender = q.get('SELECT name FROM users WHERE id = ?', o.customer_id);
    const live = ['PICKED_UP', 'ON_THE_WAY'].includes(o.status);
    const ar = { ...STATUS_AR, ON_THE_WAY: o.recipient_name ? `في الطريق لـ ${o.recipient_name}` : STATUS_AR.ON_THE_WAY };
    return {
      code: o.code, status: o.status, statusAr: ar[o.status] || o.status, createdAt: o.created_at, deliveredAt: o.delivered_at,
      sender: (sender?.name || '').split(' ')[0], recipient: o.recipient_name || null, giftNote: o.gift_note || null,
      store: o.kind === 'errand' ? { name: 'وصّل لي — زول فود', logo: '📦', lat: o.pickup_lat, lng: o.pickup_lng } : store && { name: store.name, logo: store.logo, lat: store.lat, lng: store.lng },
      to: { label: o.address_label, details: o.address_details, lat: o.lat, lng: o.lng },
      items: o.kind === 'errand' ? [{ name: `📦 ${o.errand_item}`, qty: 1 }] : q.all('SELECT name, qty FROM order_items WHERE order_id = ?', o.id),
      courier: courier && { name: courier.name.split(' ')[0], vehicle: courier.vehicle_type, ...(live && courier.lat != null ? { lat: courier.lat, lng: courier.lng, at: courier.location_at } : {}) },
      events: q.all('SELECT to_status, created_at FROM order_events WHERE order_id = ? ORDER BY id', o.id).map((e) => ({ status: e.to_status, at: e.created_at })),
      proofPhoto: o.status === 'DELIVERED' ? o.proof_photo || null : null,
      handover: handoverRequired() && handoverVisible(o) ? { code: handoverCode(o), qr: handoverPayload(o) } : null,
    };
  });
  // Health check for the host: also proves the database answers (a broken disk shows up as unhealthy, not as 200).
  r.get('/api/health', () => { q.get('SELECT 1 AS ok'); return { ok: true, time: new Date().toISOString() }; });

  r.get('/api/meta', () => ({
    verticals: VERTICALS,
    cities: q.all('SELECT id, slug, name_ar, name_en, lat, lng, active, min_order FROM cities ORDER BY sort'),
    serviceFee: getSetting('service_fee', 0),
    demo: getSetting('demo_mode', false),
    currency: 'ج.س',
    support: supportPhone(),
    officeContacts: cityContacts(), // «مكاتبنا»: each city's office numbers (office, customer service, WhatsApp)
    whatsapp: waConfigured() ? businessNumber() : '',
    googleMapsKey: process.env.GOOGLE_MAPS_BROWSER_KEY || '',
    errands: errandConfig().enabled && !!platformBank()?.accountNo, // «وصّل لي» shown only when on and ZOL FOOD's account is set // browser key (restricted to our site) → Google map in the location picker
  }));

  // Address from the map pin, place search, and locations pasted from Google Maps links.
  r.get('/api/geo/reverse', async ({ query, ip }) => { limit(`geo:${ip}`, 60, 60e3); return places.reverse(query.lat, query.lng); });
  r.get('/api/geo/search', async ({ query, ip }) => {
    limit(`geo:${ip}`, 60, 60e3);
    const c = query.cityId ? q.get('SELECT lat, lng FROM cities WHERE id = ?', Number(query.cityId)) : null;
    return { results: await places.search(query.q, c) };
  });
  r.post('/api/geo/link', async ({ body, ip }) => { limit(`geolink:${ip}`, 20, 60e3); return places.resolveLink(body?.url); });

  // App opens for the statistics page (anonymous device id; no personal data stored).
  r.post('/api/stats/visit', ({ body, ip, user, req }) => { // req.headers: full UA (ctx.ua is a short label)
    limit(`visit:${ip}`, 120, 60e3);
    recordVisit({ app: String(body?.app || ''), deviceId: body?.d, userId: user?.id || null, ua: req?.headers?.['user-agent'] || '' });
    return { ok: true };
  });

  // Views and taps on promotions (counts only; no personal data).
  r.post('/api/ads/track', ({ body, ip, user }) => {
    limit(`adtrack:${ip}`, 240, 60e3);
    const customer = user?.role === 'customer' ? user : null;
    if (customer && body?.click) limit(`adclick:${customer.id}`, 60, 3600e3);
    track({ impressions: Array.isArray(body?.impressions) ? body.impressions : [], click: body?.click || null }, { viewer: customer ? `u${customer.id}` : `ip${ip}`, userId: customer?.id || null });
    trackSponsors(Array.isArray(body?.sponsors) ? body.sponsors : [], body?.sponsorClick || null, customer ? `u${customer.id}` : `ip${ip}`);
    return { ok: true };
  });

  r.get('/api/home', ({ query }) => {
    const city = cityOr404(query.cityId);
    const point = pointFrom(query);
    // The home page is one section at a time (owner, Dec 2026): restaurants by default, or pharmacies / supermarkets —
    // only that section's stores, its own banners and its own paid places.
    const vertical = isVertical(query.vertical) ? query.vertical : 'restaurant';
    const audience = vertical === 'fashion' && AUDIENCE_KEYS.includes(query.audience) ? query.audience : null;
    const promo0 = cityPromotions(city.id);
    const promo = Object.fromEntries(Object.entries(promo0).map(([k, list]) => [k, Array.isArray(list) ? list.filter((a) => a.vertical === vertical) : list]));
    const allStores = q.all("SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved' AND is_system = 0", city.id);
    // a fashion store for everyone («all») shows under every audience filter
    const stores = allStores.filter((s) => s.vertical === vertical && (!audience || s.audience === audience || s.audience === 'all')).map((s) => storeCard(s, city, point));
    const byId = new Map(stores.map((s) => [s.id, s]));
    const withAd = (a) => { const s = byId.get(a.store_id); return s ? { ...s, ad: a.id, adLabel: adLabel(a) } : null; };
    const badge = new Map(); // every store with a live paid promotion shows its label everywhere
    for (const a of [...promo.section_top, ...promo.home_featured, ...promo.banner, ...promo.banner_mid]) if (!badge.has(a.store_id)) badge.set(a.store_id, a);
    for (const s of stores) { const a = badge.get(s.id); if (a) { s.ad = a.id; s.adLabel = adLabel(a); s.featured = true; } }
    // Sponsored banners first (clearly marked), then Tawseela's own banners.
    const adBanner = (a) => ({ id: `ad${a.id}`, ad: a.id, sponsored: true, title: a.banner_title || a.store_name, subtitle: a.banner_subtitle, image: a.banner_image, emoji: byId.get(a.store_id).logo, theme: a.banner_theme, target_type: 'store', target_value: String(a.store_id) });
    const sponsors = citySponsors(city.id);
    const spBanner = (x) => ({ id: `sp${x.id}`, sponsor: x.id, sponsored: true, advertiser: x.advertiser, title: x.title, subtitle: x.subtitle, image: x.image, theme: x.theme, target_type: x.link ? 'url' : 'none', target_value: x.link || '' });
    const ownBanners = (placement) => q.all(`SELECT * FROM banners WHERE active = 1 AND (city_id IS NULL OR city_id = ?) AND COALESCE(placement, 'top') = ?
      AND COALESCE(vertical, CASE WHEN theme = 'pharmacy' OR (target_type = 'vertical' AND target_value = 'pharmacy') THEN 'pharmacy'
        WHEN theme = 'supermarket' OR (target_type = 'vertical' AND target_value = 'supermarket') THEN 'supermarket' ELSE 'restaurant' END) = ? ORDER BY sort, id`, city.id, placement, vertical);
    const midBanners = [...promo.banner_mid.filter((a) => byId.has(a.store_id)).map(adBanner), ...sponsors.filter((x) => x.placement === 'banner_mid').map(spBanner), ...ownBanners('mid')];
    const banners = [
      ...sponsors.filter((x) => x.placement === 'banner').map(spBanner),
      ...promo.banner.filter((a) => byId.has(a.store_id)).map((a) => ({ id: `ad${a.id}`, ad: a.id, sponsored: true, title: a.banner_title || a.store_name, subtitle: a.banner_subtitle, image: a.banner_image, emoji: byId.get(a.store_id).logo, theme: a.banner_theme, target_type: 'store', target_value: String(a.store_id) })),
      ...ownBanners('top'),
    ];
    const uniq = (list) => { const seen = new Set(); return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id)); };
    const featuredRow = uniq(promo.home_featured.map(withAd));
    const suggestedRow = uniq(promo.performance.map(withAd)).filter((s) => !featuredRow.some((f) => f.id === s.id));
    const openFirst = (a, b) => Number(b.open) - Number(a.open);
    const featuredDishes = q.all(`SELECT p.id, p.name, p.price, p.image, p.store_id, s.name AS store_name, s.logo FROM products p JOIN stores s ON s.id = p.store_id
      WHERE s.city_id = ? AND s.vertical = ? AND s.approval_status = 'approved' AND p.featured = 1 AND p.active = 1 AND p.in_stock = 1 ORDER BY p.id LIMIT 12`, city.id, vertical);
    return {
      vertical,
      city: { id: city.id, name_ar: city.name_ar, active: !!city.active },
      banners,
      midBanners,
      surge: surgeNow(city.id),
      featuredDishes,
      sections: city.active ? [
        { key: 'featured', title: 'مميز في زول فود ⭐', sponsored: true, stores: featuredRow },
        { key: 'suggested', title: 'مقترح لك 🔥', sponsored: true, stores: suggestedRow.sort(openFirst) },
        { key: 'sudanese', title: 'أكل سوداني أصيل 🍲', stores: stores.filter((s) => s.tags.includes('سوداني')).sort(openFirst) },
        { key: 'fast', title: 'الأسرع توصيلاً ⚡', stores: [...stores].sort((a, b) => openFirst(a, b) || a.etaMinutes - b.etaMinutes).slice(0, 10) },
        { key: 'fastfood', title: 'وجبات سريعة ومقرمشات 🍔', stores: stores.filter((s) => s.tags.includes('وجبات سريعة')).sort(openFirst) },
        { key: 'top', title: 'الأعلى تقييماً ⭐', stores: stores.filter((s) => s.rating).sort((a, b) => openFirst(a, b) || b.rating - a.rating).slice(0, 10) },
        { key: 'free', title: 'توصيل مجاني 🎁', stores: stores.filter((s) => s.freeDelivery).sort(openFirst) },
        { key: 'near', title: 'الأقرب إليك 📍', stores: [...stores].sort((a, b) => openFirst(a, b) || a.distanceKm - b.distanceKm).slice(0, 10) },
      ].filter((s) => s.stores.length) : [],
      counts: Object.fromEntries(VERTICALS.map((v) => [v.key, allStores.filter((s) => s.vertical === v.key).length])),
      stores: city.active ? [...stores].sort((a, b) => Number(b.open) - Number(a.open) || Number(!!b.featured) - Number(!!a.featured) || (b.rating || 0) - (a.rating || 0)) : [],
      tags: [...new Set(stores.flatMap((s) => s.tags))].slice(0, 14),
      ...(vertical === 'fashion' ? { audiences: AUDIENCES.filter((a) => a.key !== 'all'), audience } : {}),
      ...(vertical === 'beauty' ? { kinds: BEAUTY_KINDS } : {}),
      // Free promotion spaces (shown as a tasteful «أعلن هنا» invitation linking stores to «روّج متجرك»).
      adSpaces: (() => { const c = adsConfig(); return c.enabled && city.active ? { banner: Math.max(0, c.slots.banner.capacity - promo.banner.length), bannerMid: Math.max(0, c.slots.banner_mid.capacity - midBanners.length), featured: Math.max(0, c.slots.home_featured.capacity - featuredRow.length) } : null; })(),
    };
  });

  r.get('/api/stores', ({ query }) => {
    const city = cityOr404(query.cityId);
    const params = [city.id];
    let sql = "SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved'";
    if (query.vertical) { sql += ' AND vertical = ?'; params.push(query.vertical); }
    if (query.tag) { sql += " AND (',' || tags || ',') LIKE ?"; params.push(`%,${query.tag},%`); }
    let list = q.all(sql, ...params).map((s) => storeCard(s, city, pointFrom(query)));
    const sort = query.sort || 'recommended';
    const cmp = {
      recommended: (a, b) => Number(b.featured) - Number(a.featured) || (b.rating || 0) - (a.rating || 0),
      eta: (a, b) => a.etaMinutes - b.etaMinutes,
      rating: (a, b) => (b.rating || 0) - (a.rating || 0),
      fee: (a, b) => a.deliveryFee - b.deliveryFee,
      distance: (a, b) => a.distanceKm - b.distanceKm,
    }[sort] || (() => 0);
    // Promotions: positioned "top of section" slots first, then packages, then pay-on-results — labelled for the customer.
    const promo = cityPromotions(city.id);
    const rank = new Map();
    promo.section_top.forEach((a, i) => { if (!rank.has(a.store_id)) rank.set(a.store_id, { a, r: a.kind === 'slot' ? i : 100 + i }); });
    promo.allPerformance.forEach((a, i) => { if (!rank.has(a.store_id)) rank.set(a.store_id, { a, r: 1000 + i }); });
    for (const s of list) { const x = rank.get(s.id); if (x) { s.ad = x.a.id; s.adLabel = adLabel(x.a); s.adRank = x.r; if (x.a.kind !== 'performance') s.featured = true; } }
    const boosted = sort === 'recommended';
    list = list.sort((a, b) => Number(b.open) - Number(a.open) || (boosted ? (a.adRank ?? 1e9) - (b.adRank ?? 1e9) : 0) || cmp(a, b));
    if (query.free === '1') list = list.filter((s) => s.freeDelivery);
    return { stores: list.map(({ adRank, ...s }) => s) };
  });

  r.get('/api/stores/:id', ({ params, query }) => {
    const s = q.get("SELECT * FROM stores WHERE id = ? AND approval_status = 'approved'", Number(params.id));
    if (!s) throw notFound('المتجر غير موجود');
    const city = q.get('SELECT * FROM cities WHERE id = ?', s.city_id);
    const categories = q.all('SELECT id, name FROM categories WHERE store_id = ? ORDER BY sort, id', s.id);
    const products = q.all('SELECT id, category_id, name, description, price, image, unit_label, stock_qty, in_stock, featured, requires_rx FROM products WHERE store_id = ? AND active = 1 ORDER BY sort, id', s.id);
    const groups = q.all('SELECT g.* FROM modifier_groups g JOIN products p ON p.id = g.product_id WHERE p.store_id = ? ORDER BY g.sort, g.id', s.id);
    const options = q.all('SELECT o.* FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id JOIN products p ON p.id = g.product_id WHERE p.store_id = ? AND o.active = 1', s.id);
    for (const p of products) {
      p.modifierGroups = groups.filter((g) => g.product_id === p.id).map((g) => ({ ...g, options: options.filter((o) => o.group_id === g.id) }));
    }
    const reviews = q.all("SELECT r.rating, r.comment, r.created_at, u.name FROM reviews r JOIN users u ON u.id = r.customer_id WHERE r.target_type = 'store' AND r.target_id = ? ORDER BY r.id DESC LIMIT 10", s.id);
    const card = storeCard(s, city, pointFrom(query));
    if (card.verified) card.verifiedSince = verifiedSince(s.id);
    return { store: card, categories, products, reviews };
  });

  r.get('/api/search', ({ query }) => {
    const city = cityOr404(query.cityId);
    const term = String(query.q || '').trim();
    if (term.length < 2) throw bad('اكتب حرفين على الأقل للبحث');
    const like = `%${arNorm(term)}%`;
    const stores = q.all("SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved' AND (ar_norm(name) LIKE ? OR ar_norm(tags) LIKE ? OR ar_norm(description) LIKE ?) LIMIT 30", city.id, like, like, like)
      .map((s) => storeCard(s, city, pointFrom(query)));
    const products = q.all(`SELECT p.id, p.name, p.price, p.image, p.unit_label, p.in_stock, p.store_id, s.name AS store_name, s.vertical, s.logo
      FROM products p JOIN stores s ON s.id = p.store_id WHERE s.city_id = ? AND s.approval_status = 'approved' AND p.active = 1 AND (ar_norm(p.name) LIKE ? OR ar_norm(p.description) LIKE ?) LIMIT 40`, city.id, like, like);
    return { stores, products };
  });
}
