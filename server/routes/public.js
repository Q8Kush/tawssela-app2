// Public catalog & discovery endpoints (no auth required).
import { q, getSetting, arNorm } from '../db.js';
import { bad, notFound } from '../lib/http.js';
import { roadKm, deliveryFee, etaMinutes, storeAvailability } from '../lib/geo.js';

export const VERTICALS = [
  { key: 'restaurant', name: 'المطاعم', emoji: '🍽️' },
  { key: 'pharmacy', name: 'الصيدليات', emoji: '💊' },
  { key: 'supermarket', name: 'السوبر ماركت', emoji: '🛒' },
];

/** Decorate a store row with customer-facing computed fields relative to a point. */
export function storeCard(s, city, point) {
  const from = point && Number.isFinite(point.lat) ? point : { lat: city.lat, lng: city.lng };
  const km = roadKm(s, from);
  const fee = s.free_delivery ? 0 : deliveryFee(city, km);
  const avail = storeAvailability(s);
  return {
    id: s.id, name: s.name, vertical: s.vertical, description: s.description, logo: s.logo, cover: s.cover, tags: s.tags ? s.tags.split(',') : [],
    rating: s.rating_count ? Math.round((s.rating_sum / s.rating_count) * 10) / 10 : null, ratingCount: s.rating_count,
    etaMinutes: etaMinutes(s.prep_minutes, km), deliveryFee: fee, freeDelivery: !!s.free_delivery, minOrder: Math.max(s.min_order, city.min_order),
    distanceKm: km, open: avail.open, busy: !!avail.busy, closedReason: avail.open ? null : avail.reason, promoText: s.promo_text, featured: !!s.featured,
    address: s.address, lat: s.lat, lng: s.lng, cityId: s.city_id, openTime: s.open_time, closeTime: s.close_time, paymentInfo: s.payment_info, bank: s.bank_account_no ? { name: s.bank_name, accountNo: s.bank_account_no, accountName: s.bank_account_name } : null,
  };
}

function cityOr404(id) {
  const city = q.get('SELECT * FROM cities WHERE id = ?', Number(id));
  if (!city) throw notFound('المدينة غير موجودة');
  return city;
}
const pointFrom = (query) => (query.lat && query.lng ? { lat: Number(query.lat), lng: Number(query.lng) } : null);

export function registerPublic(r) {
  // Health check for the host: also proves the database answers (a broken disk shows up as unhealthy, not as 200).
  r.get('/api/health', () => { q.get('SELECT 1 AS ok'); return { ok: true, time: new Date().toISOString() }; });

  r.get('/api/meta', () => ({
    verticals: VERTICALS,
    cities: q.all('SELECT id, slug, name_ar, name_en, lat, lng, active, min_order FROM cities ORDER BY sort'),
    serviceFee: getSetting('service_fee', 500),
    demo: getSetting('demo_mode', false),
    currency: 'ج.س',
    support: getSetting('support_phone', '0912345678'),
  }));

  r.get('/api/home', ({ query }) => {
    const city = cityOr404(query.cityId);
    const point = pointFrom(query);
    const banners = q.all('SELECT * FROM banners WHERE active = 1 AND (city_id IS NULL OR city_id = ?) ORDER BY sort, id', city.id);
    const stores = q.all("SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved'", city.id).map((s) => storeCard(s, city, point));
    const openFirst = (a, b) => Number(b.open) - Number(a.open);
    const featuredDishes = q.all(`SELECT p.id, p.name, p.price, p.image, p.store_id, s.name AS store_name, s.logo FROM products p JOIN stores s ON s.id = p.store_id
      WHERE s.city_id = ? AND s.approval_status = 'approved' AND p.featured = 1 AND p.active = 1 AND p.in_stock = 1 ORDER BY p.id LIMIT 12`, city.id);
    return {
      city: { id: city.id, name_ar: city.name_ar, active: !!city.active },
      banners,
      featuredDishes,
      sections: city.active ? [
        { key: 'sudanese', title: 'أكل سوداني أصيل 🇸🇩', stores: stores.filter((s) => s.tags.includes('سوداني')).sort(openFirst) },
        { key: 'fast', title: 'الأسرع توصيلاً ⚡', stores: [...stores].sort((a, b) => openFirst(a, b) || a.etaMinutes - b.etaMinutes).slice(0, 10) },
        { key: 'fastfood', title: 'وجبات سريعة ومقرمشات 🍔', stores: stores.filter((s) => s.tags.includes('وجبات سريعة')).sort(openFirst) },
        { key: 'top', title: 'الأعلى تقييماً ⭐', stores: stores.filter((s) => s.rating).sort((a, b) => openFirst(a, b) || b.rating - a.rating).slice(0, 10) },
        { key: 'free', title: 'توصيل مجاني 🎁', stores: stores.filter((s) => s.freeDelivery).sort(openFirst) },
        { key: 'near', title: 'الأقرب إليك 📍', stores: [...stores].sort((a, b) => openFirst(a, b) || a.distanceKm - b.distanceKm).slice(0, 10) },
      ].filter((s) => s.stores.length) : [],
      counts: Object.fromEntries(VERTICALS.map((v) => [v.key, stores.filter((s) => s.vertical === v.key).length])),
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
    list = list.sort((a, b) => Number(b.open) - Number(a.open) || cmp(a, b));
    if (query.free === '1') list = list.filter((s) => s.freeDelivery);
    return { stores: list };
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
    return { store: storeCard(s, city, pointFrom(query)), categories, products, reviews };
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
