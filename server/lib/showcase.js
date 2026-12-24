// Three test stores for the new sections (owner, 24 Dec 2026): a men's fashion store, a women's fashion store and a
// health & beauty store, in Atbara, so the owner can try them from the merchant and customer apps. Created once.
// They are test accounts like the first demo set: the launch-day demo cleanup removes them too (their ids are kept in
// the setting demo_showcase_users, and their phones are in the demo range).
import { q, tx, getSetting, setSetting } from '../db.js';
import { hashPassword } from './auth.js';

const KEY = 'demo_showcase_20261224';
const PW = 'Demo@1234';
const sizes = (list) => ({ name: 'المقاس', min: 1, max: 1, options: list.map((s) => [s, 0]) });
const CLOTH = sizes(['S', 'M', 'L', 'XL', 'XXL']);
const SHOE = sizes(['40', '41', '42', '43', '44', '45']);
const WSHOE = sizes(['36', '37', '38', '39', '40', '41']);

export const SHOWCASE = [
  {
    phone: '0922100901', owner: 'مالك بوتيك الأناقة', vertical: 'fashion', audience: 'men', name: 'بوتيك الأناقة للرجال', logo: '👔', cover: 'grad:black',
    tags: 'قمصان,جلاليب,أحذية', description: 'ملابس رجالية كاجوال ورسمية، جلاليب سودانية وأحذية — توصيل لحد البيت', dx: 0.006, dy: 0.004,
    menu: {
      'تيشيرتات وبولو': [['تيشيرت قطن سادة', 'قطن 100% — ألوان أبيض وأسود وكحلي', 12000, '👕', { featured: 1, mods: [CLOTH] }], ['تيشيرت بولو', 'بولو بياقة — مريح للشغل والطلعات', 18000, '👕', { mods: [CLOTH] }]],
      'قمصان': [['قميص كاروهات', 'قميص كاجوال بكم طويل', 22000, '👔', { mods: [CLOTH] }], ['قميص رسمي أبيض', 'قماش ناعم للمناسبات والشغل', 25000, '👔', { featured: 1, mods: [CLOTH] }]],
      'بناطلين وجينز': [['بنطلون جينز', 'جينز أزرق قصّة مستقيمة', 30000, '👖', { mods: [sizes(['30', '32', '34', '36', '38'])] }], ['بنطلون قماش', 'بنطلون رسمي رمادي وكحلي', 26000, '👖', { mods: [sizes(['30', '32', '34', '36', '38'])] }]],
      'شورتات': [['شورت رياضي', 'شورت خفيف للرياضة والبيت', 9000, '🩳', { mods: [CLOTH] }]],
      'جلاليب وعراريق': [['جلابية سودانية بيضاء', 'جلابية بقماش سويسري على المقاس العادي', 45000, '🥼', { featured: 1, mods: [CLOTH] }], ['عراقي وسروال', 'طقم عراقي وسروال قطن', 28000, '🥼', { mods: [CLOTH] }]],
      'أحذية': [['حذاء رياضي', 'جزمة رياضية مريحة للمشي', 55000, '👟', { mods: [SHOE] }], ['مركوب جلد', 'مركوب سوداني جلد طبيعي', 40000, '👞', { mods: [SHOE] }]],
      'عطور رجالية': [['عطر رجالي 100 مل', 'ريحة خشبية تدوم طول اليوم', 35000, '🧴', {}]],
    },
  },
  {
    phone: '0922100902', owner: 'مالكة دار الأميرة', vertical: 'fashion', audience: 'women', name: 'دار الأميرة للأزياء النسائية', logo: '👗', cover: 'grad:sudanese',
    tags: 'فساتين,ثياب سودانية,عبايات', description: 'فساتين وعبايات وثياب سودانية وطرح وشنط — كل جديد الموضة', dx: -0.005, dy: 0.006,
    menu: {
      'فساتين': [['فستان سهرة', 'فستان طويل للمناسبات', 65000, '👗', { featured: 1, mods: [CLOTH] }], ['فستان يومي', 'فستان قطن مريح', 35000, '👗', { mods: [CLOTH] }]],
      'عبايات': [['عباية سوداء', 'عباية كريب بتطريز خفيف', 50000, '🧥', { mods: [sizes(['52', '54', '56', '58', '60'])] }]],
      'ثياب سودانية (توب)': [['توب سويسري', 'توب سويسري ألوان زاهية', 120000, '🧣', { featured: 1 }], ['توب قطن يومي', 'توب خفيف للبيت والمشاوير', 45000, '🧣', {}]],
      'طرح وحجاب': [['طرحة شيفون', 'ألوان متعددة', 8000, '🧕', {}]],
      'أحذية وكعب': [['حذاء كعب', 'كعب متوسط مريح', 38000, '👠', { mods: [WSHOE] }], ['صندل نسائي', 'صندل خفيف للصيف', 22000, '👡', { mods: [WSHOE] }]],
      'شنط': [['شنطة يد', 'شنطة جلد صناعي بلونين', 40000, '👜', { featured: 1 }]],
      'إكسسوارات ومجوهرات': [['طقم إكسسوار', 'سلسلة وحلق وأسورة', 15000, '💍', {}]],
    },
  },
  {
    phone: '0922100903', owner: 'مالكة لمسة جمال', vertical: 'beauty', audience: null, name: 'لمسة جمال — صالون ومستحضرات', logo: '💄', cover: 'grad:orange',
    tags: 'مستحضرات تجميل,عطور وبخور,منتجات سودانية تقليدية', description: 'مكياج وعناية بالبشرة والشعر، عطور وبخور، دلكة وخمرة وحنة', dx: 0.003, dy: -0.006,
    menu: {
      'مكياج': [['روج مات', 'ثابت طول اليوم — 6 ألوان', 9000, '💄', { featured: 1 }], ['كريم أساس', 'تغطية طبيعية للبشرة السمراء', 18000, '💄', {}]],
      'العناية بالبشرة': [['كريم ترطيب', 'للبشرة الجافة والعادية 50 مل', 14000, '🧴', {}], ['غسول وجه', 'غسول لطيف للاستخدام اليومي', 11000, '🧼', {}]],
      'العناية بالشعر': [['زيت شعر طبيعي', 'زيت كركار وزيوت مغذية', 10000, '🧴', {}]],
      'عطور': [['عطر نسائي 100 مل', 'ريحة زهور ناعمة', 45000, '🌸', { featured: 1 }]],
      'بخور ودخان': [['بخور سوداني', 'بخور تيمان معطّر — علبة', 12000, '🔥', {}], ['خشب طلح للدخان', 'ربطة طلح', 8000, '🪵', {}]],
      'دلكة وخمرة وحنة': [['دلكة', 'دلكة بالعطور السودانية', 15000, '✨', { featured: 1 }], ['خمرة', 'خمرة سودانية أصلية', 20000, '🫙', {}], ['حنة سودانية', 'حنة سوداء ناعمة', 6000, '🌿', {}]],
    },
  },
];

export function ensureShowcaseStores() {
  if (getSetting(KEY, false)) return null;
  const city = q.get("SELECT * FROM cities WHERE slug = 'atbara'");
  if (!city) return null;
  const made = tx(() => {
    const ids = [];
    for (const s of SHOWCASE) {
      if (q.get('SELECT 1 FROM users WHERE phone = ?', s.phone)) continue; // never touch an existing account
      const uid = Number(q.run('INSERT INTO users(role, name, phone, password_hash, city_id) VALUES (?,?,?,?,?)', 'merchant', s.owner, s.phone, hashPassword(PW), city.id).lastInsertRowid);
      const sid = Number(q.run(`INSERT INTO stores(owner_id, vertical, audience, name, description, city_id, address, lat, lng, logo, cover, tags, prep_minutes, min_order,
        featured, approval_status, op_status, open_time, close_time, owner_contact) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,'approved','open','00:00','23:59',?)`,
      uid, s.vertical, s.audience, s.name, s.description, city.id, `${city.name_ar} — السوق الكبير`, city.lat + s.dy, city.lng + s.dx, s.logo, s.cover, s.tags, 20, s.phone).lastInsertRowid);
      let ci = 0;
      for (const [cat, items] of Object.entries(s.menu)) {
        const catId = Number(q.run('INSERT INTO categories(store_id, name, sort) VALUES (?,?,?)', sid, cat, ci++).lastInsertRowid);
        items.forEach(([name, desc, price, emoji, o], pi) => {
          const pid = Number(q.run(`INSERT INTO products(store_id, category_id, name, description, price, image, unit_label, stock_qty, in_stock, featured, requires_rx, sort)
            VALUES (?,?,?,?,?,?,'',NULL,1,?,0,?)`, sid, catId, name, desc, price, `emoji:${emoji}`, o.featured || 0, pi).lastInsertRowid);
          (o.mods || []).forEach((g, gi) => {
            const gid = Number(q.run('INSERT INTO modifier_groups(product_id, name, min_select, max_select, sort) VALUES (?,?,?,?,?)', pid, g.name, g.min, g.max, gi).lastInsertRowid);
            for (const [on, od] of g.options) q.run('INSERT INTO modifier_options(group_id, name, price_delta) VALUES (?,?,?)', gid, on, od);
          });
        });
      }
      ids.push(uid);
    }
    setSetting('demo_showcase_users', [...showcaseUserIds(), ...ids]);
    setSetting(KEY, true);
    return ids.length;
  });
  return made;
}

/** Ids of these test accounts (for the launch-day demo cleanup). */
export function showcaseUserIds() {
  const v = getSetting('demo_showcase_users', []);
  return Array.isArray(v) ? v.map(Number).filter(Boolean) : [];
}
