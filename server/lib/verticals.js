// The sections of ZOL FOOD (owner, Dec 2026): restaurants, pharmacies, supermarkets, health & beauty, fashion.
// One place for each section's name, its words, the documents a store must upload, and the ready-made menu
// categories a new store starts with (it can rename, delete or add more from «المنيو والمنتجات»).
//
// Health & beauty follows the big delivery apps (Talabat «Beauty & Perfumes» / «Personal Care»: makeup, skin care,
// hair care, perfumes…) with what Sudanese customers actually buy: incense (بخور ودخان), dilka, khumra and henna.
// Fashion follows Namshi's split — men / women / kids — plus «أزياء سودانية» (toub, jalabiya, markoub) as its own kind.

export const VERTICALS = [
  { key: 'restaurant', name: 'المطاعم', emoji: '🍽️', unit: 'مطعم' },
  { key: 'pharmacy', name: 'الصيدليات', emoji: '💊', unit: 'صيدلية' },
  { key: 'supermarket', name: 'السوبر ماركت', emoji: '🛒', unit: 'متجر' },
  { key: 'beauty', name: 'صحة وجمال', emoji: '💄', unit: 'متجر' },
  { key: 'fashion', name: 'الأزياء', emoji: '👗', unit: 'متجر' },
];
export const VERTICAL_KEYS = VERTICALS.map((v) => v.key);
export const isVertical = (v) => VERTICAL_KEYS.includes(v);
export const LOGO = { restaurant: '🍽️', pharmacy: '💊', supermarket: '🛒', beauty: '💄', fashion: '👗' };

/** Who a fashion store dresses — every fashion store picks one when it registers (the customer filters by it). */
export const AUDIENCES = [
  { key: 'men', name: 'رجالي', emoji: '👔' },
  { key: 'women', name: 'نسائي', emoji: '👗' },
  { key: 'kids', name: 'أطفال', emoji: '🧒' },
  { key: 'local', name: 'أزياء سودانية', emoji: '🧕' },
  { key: 'all', name: 'رجالي ونسائي وأطفال', emoji: '🛍️' },
];
export const AUDIENCE_KEYS = AUDIENCES.map((a) => a.key);
export const audienceName = (k) => AUDIENCES.find((a) => a.key === k)?.name || '';

/** Kinds of health & beauty stores (shown as tags so customers can filter). */
export const BEAUTY_KINDS = ['مستحضرات تجميل', 'عطور وبخور', 'عناية بالبشرة والشعر', 'منتجات سودانية تقليدية', 'بوتيك'];

export const REQUIRED_DOCS = {
  restaurant: ['commercial_registration', 'health_license'],
  supermarket: ['commercial_registration', 'health_license'],
  pharmacy: ['commercial_registration', 'health_license', 'pharmacy_permit'],
  beauty: ['commercial_registration'],
  fashion: ['commercial_registration'],
};

const FASHION_TEMPLATES = {
  men: ['تيشيرتات وبولو', 'قمصان', 'بناطلين وجينز', 'شورتات', 'جلاليب وعراريق', 'ملابس رياضية', 'ملابس داخلية وجوارب', 'أحذية', 'صنادل وشباشب', 'ساعات وإكسسوارات', 'شنط ومحافظ', 'عطور رجالية'],
  women: ['فساتين', 'عبايات', 'ثياب سودانية (توب)', 'بلوزات وقمصان', 'تنانير وبناطلين', 'طرح وحجاب', 'ملابس نوم ومنزل', 'ملابس رياضية', 'أحذية وكعب', 'شنط', 'إكسسوارات ومجوهرات'],
  kids: ['أولاد', 'بنات', 'مواليد (0–12 شهر)', 'ملابس مدرسية', 'ملابس نوم', 'أحذية أطفال', 'إكسسوارات أطفال'],
  local: ['ثياب سودانية (توب)', 'جلاليب وعمائم', 'عراريق وسراويل', 'شالات وطواقي', 'مراكيب وأحذية جلد', 'أقمشة', 'عبايات وطرح'],
  all: ['رجالي', 'نسائي', 'أطفال', 'أحذية', 'شنط وإكسسوارات', 'ملابس رياضية'],
};
const BEAUTY_TEMPLATE = ['مكياج', 'العناية بالبشرة', 'العناية بالشعر', 'عطور', 'بخور ودخان', 'دلكة وخمرة وحنة', 'العناية الشخصية', 'أدوات وإكسسوارات التجميل', 'هدايا وأطقم'];

/** Ready-made categories for a new store of this section (none for restaurants, pharmacies and supermarkets: unchanged). */
export function templateCategories(vertical, audience = null) {
  if (vertical === 'beauty') return BEAUTY_TEMPLATE;
  if (vertical === 'fashion') return FASHION_TEMPLATES[audience] || FASHION_TEMPLATES.all;
  return [];
}

/** Tags shown on the section page for a fashion store's audience (so «رجالي» finds it like any other tag). */
export const audienceTag = (k) => (k ? audienceName(k) : '');
