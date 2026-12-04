// Seed data: 29 Sudanese cities, Sudanese + fast-food restaurants, pharmacies, supermarkets,
// couriers, staff, promos, hero banners, and a week of historical orders for live dashboards.
import crypto from 'node:crypto';
import { q, tx, setSetting } from './db.js';
import { config } from './config.js';
import { hashPassword } from './lib/auth.js';
import { roadKm, deliveryFee } from './lib/geo.js';
import { postOrderDeliveredDirect, splitDelivery } from './lib/ledger.js';
import { saveDataUrl } from './lib/files.js';

export const CITIES = [
  ['khartoum', 'الخرطوم', 'Khartoum', 15.5007, 32.5599, 1],
  ['omdurman', 'أم درمان', 'Omdurman', 15.6445, 32.4777, 1],
  ['bahri', 'الخرطوم بحري', 'Khartoum North (Bahri)', 15.6400, 32.5300, 1],
  ['port-sudan', 'بورتسودان', 'Port Sudan', 19.6158, 37.2164, 1],
  ['kassala', 'كسلا', 'Kassala', 15.4510, 36.4000, 1],
  ['wad-madani', 'ود مدني', 'Wad Madani', 14.4012, 33.5199, 1],
  ['el-obeid', 'الأبيض', 'El-Obeid', 13.1843, 30.2167, 0],
  ['nyala', 'نيالا', 'Nyala', 12.0500, 24.8800, 0],
  ['el-fasher', 'الفاشر', 'El-Fasher', 13.6279, 25.3494, 0],
  ['gedaref', 'القضارف', 'Gedaref', 14.0350, 35.3833, 1],
  ['kosti', 'كوستي', 'Kosti', 13.1629, 32.6635, 0],
  ['rabak', 'ربك', 'Rabak', 13.1800, 32.7400, 0],
  ['atbara', 'عطبرة', 'Atbara', 17.7022, 33.9864, 1],
  ['ed-damazin', 'الدمازين', 'Ed-Damazin', 11.7891, 34.3592, 0],
  ['sennar', 'سنار', 'Sennar', 13.5500, 33.6000, 0],
  ['singa', 'سنجة', 'Singa', 13.1500, 33.9333, 0],
  ['dongola', 'دنقلا', 'Dongola', 19.1667, 30.4833, 0],
  ['merowe', 'مروي', 'Merowe', 18.4833, 31.8167, 0],
  ['berber', 'بربر', 'Berber', 18.0167, 33.9833, 0],
  ['shendi', 'شندي', 'Shendi', 16.6833, 33.4333, 0],
  ['halfa-jadida', 'حلفا الجديدة', 'Halfa El-Jadida', 15.3200, 35.6000, 0],
  ['en-nahud', 'النهود', 'En-Nahud', 12.7000, 28.4333, 0],
  ['kadugli', 'كادوقلي', 'Kadugli', 11.0167, 29.7167, 0],
  ['ad-duayn', 'الضعين', "Ad-Du'ayn", 11.4614, 26.1283, 0],
  ['el-geneina', 'الجنينة', 'El-Geneina', 13.4500, 22.4500, 0],
  ['zalingei', 'زالنجي', 'Zalingei', 12.9000, 23.4833, 0],
  ['umm-ruwaba', 'أم روابة', 'Umm Ruwaba', 12.9000, 31.2167, 0],
  ['al-managil', 'المناقل', 'Al-Managil', 14.2500, 32.9833, 0],
  ['wadi-halfa', 'وادي حلفا', 'Wadi Halfa', 21.8000, 31.3500, 0],
];

// Store catalog definitions. image "emoji:X" renders an illustrated tile in the UI; admins/merchants can upload photos.
const size = (big = 1500) => ({ name: 'الحجم', min: 1, max: 1, options: [['عادي', 0], ['كبير', big]] });
const STORES = [
  {
    city: 'khartoum', vertical: 'restaurant', name: 'فول ود الحاج', logo: '🫘', cover: 'grad:sudanese', tags: 'سوداني,فطور,فول', hours: ['05:00', '23:00'], prep: 12, featured: 1,
    description: 'أشهر فول سوداني في الخرطوم — بالزيت والجبنة والشطة على أصولها', promo: 'خصم 10% على الفطور', dx: 0.01, dy: 0.006,
    menu: {
      'الفول': [
        ['فول بالزيت والجبنة', 'فول مدمس بزيت السمسم والجبنة البيضاء والشطة الخضراء', 3500, '🫘', { featured: 1, mods: [size(1500), { name: 'إضافات', min: 0, max: 4, options: [['جبنة بيضاء إضافية', 800], ['بيضة مسلوقة', 700], ['زيت سمسم إضافي', 300], ['شطة بالدكوة', 0]] }] }],
        ['فول بالبيض', 'فول مع بيض مقلي وطماطم وبصل', 4000, '🍳', { mods: [size(1500)] }],
        ['فول مصلّح', 'فول بالطحينة والسلطة والزيت', 4200, '🥣', { mods: [size(1500)] }],
      ],
      'المقبلات': [
        ['طعمية (6 حبات)', 'طعمية سودانية مقرمشة بالشمار', 1500, '🧆', {}],
        ['سلطة أسود', 'باذنجان مشوي بالدكوة والليمون', 2000, '🍆', {}],
        ['عيش بلدي', 'رغيفين خبز طازج', 500, '🍞', {}],
      ],
      'المشروبات': [
        ['شاي بالنعناع', 'شاي سوداني أحمر بالنعناع', 700, '🍵', {}],
        ['عصير كركدي بارد', 'كركدي سوداني طبيعي', 1200, '🧃', {}],
      ],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'بيت الكسرة والملاح', logo: '🥘', cover: 'grad:sudanese', tags: 'سوداني,غداء,ملاح', hours: ['10:00', '23:30'], prep: 25, featured: 1,
    description: 'كسرة وعصيدة وقراصة بالملاح البلدي — طعم البيت', promo: '', dx: -0.012, dy: 0.01, free: 1,
    menu: {
      'الكسرة والملاح': [
        ['كسرة بملاح التقلية', 'كسرة رهيفة مع ملاح التقلية باللحم المجفف والويكة', 6000, '🥘', { featured: 1 }],
        ['ملاح روب', 'ملاح الروب الأبيض مع الكسرة', 5500, '🥣', {}],
        ['ملاح نعيمية', 'ملاح النعيمية التقليدي باللبن والفول السوداني', 5800, '🍲', {}],
        ['ملاح ويكة', 'ويكة خضراء باللحم مع كسرة', 5500, '🍲', {}],
      ],
      'العصيدة والقراصة': [
        ['عصيدة بملاح التقلية', 'عصيدة دخن مع ملاح التقلية', 6500, '🍚', { featured: 1 }],
        ['قراصة بالدمعة', 'قراصة قمح مع دمعة لحم بالطماطم', 6000, '🫓', {}],
        ['قراصة بالتمر والسمن', 'قراصة حلوة بالسمن البلدي', 4000, '🫓', {}],
      ],
      'المديدة والمشروبات': [
        ['مديدة دخن', 'مديدة دخن بالحليب والسكر', 2500, '🥛', {}],
        ['مديدة حلبة', 'مديدة الحلبة الساخنة', 2500, '☕', {}],
        ['آبري (حلو مر)', 'مشروب رمضان السوداني الأصيل', 1800, '🧃', {}],
      ],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'شية الخرطوم', logo: '🍖', cover: 'grad:black', tags: 'سوداني,مشويات,شية', hours: ['12:00', '03:00'], prep: 30,
    description: 'شية ضأن على الفحم وكمونية وكبدة — مشويات سودانية أصيلة', promo: 'جديد', dx: 0.018, dy: -0.01,
    menu: {
      'الشية': [
        ['شية ضأن', 'لحم ضأن مشوي على الفحم مع الشطة والليمون', 9000, '🍖', { featured: 1, mods: [{ name: 'الكمية', min: 1, max: 1, options: [['ربع كيلو', 0], ['نص كيلو', 8000], ['كيلو', 24000]] }, { name: 'الإضافات', min: 0, max: 3, options: [['سلطة أسود', 1500], ['شطة بالدكوة', 0], ['عيش إضافي', 500]] }] }],
        ['كمونية', 'كمونية مطبوخة بالكمون والبصل', 7000, '🥘', {}],
        ['كبدة مشوية', 'كبدة ضأن مشوية مع البصل', 6500, '🍢', {}],
        ['مقلية سمك', 'سمك بلطي مقلي مع الدقوس', 8000, '🐟', {}],
      ],
      'المشروبات': [['ليمون بالنعناع', 'عصير ليمون طازج', 1500, '🍋', {}], ['بيبسي', 'علبة 330 مل', 1000, '🥤', {}]],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'برجر هاوس', logo: '🍔', cover: 'grad:fastfood', tags: 'وجبات سريعة,برجر', hours: ['00:00', '00:00'], prep: 15, featured: 1,
    description: 'برجر لحم بقري طازج ومشوي على الفحم مع بطاطس مقرمشة', promo: 'وجبة مجانية مع كل 5 طلبات', dx: -0.006, dy: -0.004,
    menu: {
      'البرجر': [
        ['كلاسيك برجر', 'لحم بقري 150 جم، خس، طماطم، صوص خاص', 8500, '🍔', { featured: 1, mods: [{ name: 'نوع الطلب', min: 1, max: 1, options: [['ساندوتش فقط', 0], ['وجبة (بطاطس + مشروب)', 3000]] }, { name: 'إضافات', min: 0, max: 4, options: [['جبنة شيدر', 1000], ['لحم إضافي', 4000], ['هالبينو', 500], ['بيض', 800]] }] }],
        ['دبل تشيز برجر', 'قطعتين لحم مع جبنة شيدر مضاعفة', 12500, '🍔', { mods: [{ name: 'نوع الطلب', min: 1, max: 1, options: [['ساندوتش فقط', 0], ['وجبة (بطاطس + مشروب)', 3000]] }] }],
        ['تشيكن برجر', 'صدر دجاج مقرمش مع صوص الثوم', 7500, '🍗', { mods: [{ name: 'نوع الطلب', min: 1, max: 1, options: [['ساندوتش فقط', 0], ['وجبة (بطاطس + مشروب)', 3000]] }] }],
      ],
      'الجانبيات': [['بطاطس مقلية', 'بطاطس ذهبية مقرمشة', 2500, '🍟', { mods: [size(1000)] }], ['حلقات بصل', '8 حلقات مقرمشة', 3000, '🧅', {}]],
      'المشروبات': [['كولا', '330 مل', 1000, '🥤', {}], ['ميلك شيك فانيلا', 'ميلك شيك كريمي', 3500, '🥤', {}]],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'كرسبي تشيكن', logo: '🍗', cover: 'grad:orange', tags: 'وجبات سريعة,فرايد تشيكن', hours: ['00:00', '00:00'], prep: 15,
    description: 'دجاج مقلي مقرمش بخلطة البهارات السرية', promo: '', dx: 0.004, dy: 0.015,
    menu: {
      'الوجبات': [
        ['وجبة 3 قطع', '3 قطع دجاج + بطاطس + كول سلو + خبز', 9000, '🍗', { featured: 1, mods: [{ name: 'النكهة', min: 1, max: 1, options: [['عادي', 0], ['حار', 0]] }, { name: 'المشروب', min: 0, max: 1, options: [['كولا', 1000], ['عصير', 1200]] }] }],
        ['وجبة 8 قطع عائلية', '8 قطع + بطاطس كبير + 2 كول سلو', 22000, '🍗', { mods: [{ name: 'النكهة', min: 1, max: 1, options: [['عادي', 0], ['حار', 0], ['نص ونص', 0]] }] }],
        ['ستربس (5 قطع)', 'أصابع دجاج مع صوص الرانش', 7000, '🍗', {}],
      ],
      'الإضافات': [['كول سلو', 'سلطة ملفوف كريمية', 1500, '🥗', {}], ['صوص ثوم', 'علبة صغيرة', 500, '🧄', {}]],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'شاورما الريم', logo: '🌯', cover: 'grad:fastfood', tags: 'وجبات سريعة,شاورما', hours: ['11:00', '04:00'], prep: 12,
    description: 'شاورما دجاج ولحم على الطريقة الشامية', promo: 'خصم 15%', dx: -0.016, dy: -0.012,
    menu: {
      'الشاورما': [
        ['شاورما دجاج صاج', 'دجاج متبل مع ثومية ومخلل', 5000, '🌯', { featured: 1, mods: [size(2000), { name: 'إضافات', min: 0, max: 2, options: [['بطاطس داخل الساندوتش', 500], ['جبنة', 1000]] }] }],
        ['شاورما لحم', 'لحم بقري متبل مع طحينة', 6500, '🌯', { mods: [size(2500)] }],
        ['صحن شاورما عربي', 'شاورما مقطعة مع بطاطس وثومية ومخلل', 9500, '🥙', {}],
      ],
      'المشروبات': [['عيران', 'لبن رائب بارد', 1000, '🥛', {}]],
    },
  },
  {
    city: 'khartoum', vertical: 'restaurant', name: 'بيتزا النيل', logo: '🍕', cover: 'grad:black', tags: 'وجبات سريعة,بيتزا', hours: ['00:00', '00:00'], prep: 22,
    description: 'بيتزا إيطالية بعجينة طازجة تُخبز في فرن حجري', promo: 'الثانية بنصف السعر', dx: 0.022, dy: 0.004,
    menu: {
      'البيتزا': [
        ['بيتزا مارجريتا', 'صوص طماطم، موزاريلا، ريحان', 8000, '🍕', { featured: 1, mods: [{ name: 'الحجم', min: 1, max: 1, options: [['صغير', 0], ['وسط', 3000], ['كبير', 6000]] }, { name: 'إضافات', min: 0, max: 5, options: [['زيتون', 500], ['فطر', 800], ['جبنة إضافية', 1500], ['هالبينو', 500], ['ببروني', 2000]] }] }],
        ['بيتزا خضار', 'فلفل، بصل، زيتون، فطر، ذرة', 9000, '🍕', { mods: [{ name: 'الحجم', min: 1, max: 1, options: [['صغير', 0], ['وسط', 3000], ['كبير', 6000]] }] }],
        ['بيتزا دجاج باربكيو', 'دجاج مشوي وصوص باربكيو', 11000, '🍕', { mods: [{ name: 'الحجم', min: 1, max: 1, options: [['صغير', 0], ['وسط', 3000], ['كبير', 6000]] }] }],
      ],
      'المقبلات': [['خبز بالثوم', '6 قطع', 3000, '🥖', {}]],
    },
  },
  {
    city: 'khartoum', vertical: 'pharmacy', name: 'صيدلية النيل الأزرق', logo: '💊', cover: 'grad:pharmacy', tags: 'صيدلية,24 ساعة', hours: ['00:00', '00:00'], prep: 8, featured: 1,
    description: 'صيدلية 24 ساعة — أدوية، مستلزمات طبية، وعناية شخصية', promo: 'توصيل مجاني', dx: 0.002, dy: -0.008, free: 1,
    menu: {
      'أدوية بدون وصفة': [
        ['بنادول 500 مجم', 'مسكن وخافض للحرارة — 24 قرص', 2500, '💊', { unit: 'علبة', stock: 120 }],
        ['بنادول نايت', 'لتسكين الألم وتحسين النوم — 20 قرص', 3200, '💊', { unit: 'علبة', stock: 40 }],
        ['شراب كحة للأطفال', 'شراب مهدئ للكحة 100 مل', 3800, '🧴', { unit: 'زجاجة', stock: 30 }],
        ['محلول معالجة الجفاف', 'أملاح إرواء فموية — 10 أكياس', 1500, '🧂', { unit: 'علبة', stock: 80 }],
      ],
      'أدوية بوصفة طبية': [
        ['أموكسيسيلين 500 مجم', 'مضاد حيوي — يتطلب وصفة طبية', 4500, '💊', { unit: 'علبة', stock: 25, rx: 1 }],
        ['أوجمنتين 1 جم', 'مضاد حيوي — يتطلب وصفة طبية', 9500, '💊', { unit: 'علبة', stock: 15, rx: 1 }],
      ],
      'فيتامينات': [['فيتامين سي 1000', 'أقراص فوارة — 20 قرص', 3000, '🍊', { unit: 'أنبوب', stock: 60 }], ['أوميغا 3', '30 كبسولة', 7500, '🐟', { unit: 'علبة', stock: 20 }]],
      'مستلزمات طبية': [
        ['جهاز قياس ضغط رقمي', 'جهاز ذراع أوتوماتيكي', 45000, '🩺', { unit: 'جهاز', stock: 5 }],
        ['شرائط قياس السكر', '50 شريط', 12000, '🩸', { unit: 'علبة', stock: 18 }],
        ['كمامات طبية', '50 كمامة', 2500, '😷', { unit: 'علبة', stock: 100 }],
        ['معقم يدين', '250 مل', 1800, '🧴', { unit: 'زجاجة', stock: 70 }],
      ],
      'العناية الشخصية': [['حفاضات أطفال مقاس 4', '44 حفاضة', 14000, '👶', { unit: 'كيس', stock: 22 }], ['كريم مرطب', '200 مل', 4000, '🧴', { unit: 'عبوة', stock: 35 }]],
    },
  },
  {
    city: 'khartoum', vertical: 'pharmacy', name: 'صيدلية الشفاء', logo: '⚕️', cover: 'grad:pharmacy', tags: 'صيدلية', hours: ['08:00', '23:00'], prep: 10,
    description: 'أدوية ومستحضرات تجميل ومنتجات الأم والطفل', promo: '', dx: -0.02, dy: 0.018,
    menu: {
      'أدوية': [['فيفادول', 'مسكن — 20 قرص', 2200, '💊', { unit: 'علبة', stock: 60 }], ['مضاد حموضة', 'أقراص مضغ — 24 قرص', 2800, '💊', { unit: 'علبة', stock: 40 }]],
      'الأم والطفل': [['حليب أطفال مرحلة 1', '400 جم', 11000, '🍼', { unit: 'علبة', stock: 12 }], ['مناديل مبللة', '72 منديل', 2000, '🧻', { unit: 'كيس', stock: 50 }]],
    },
  },
  {
    city: 'khartoum', vertical: 'supermarket', name: 'سوبرماركت الواحة', logo: '🛒', cover: 'grad:supermarket', tags: 'سوبر ماركت,خضار,بقالة', hours: ['07:00', '01:00'], prep: 15, featured: 1,
    description: 'كل احتياجات البيت — خضار طازجة، ألبان، بقالة ومنظفات', promo: 'توصيل خلال 30 دقيقة', dx: 0.012, dy: 0.02,
    menu: {
      'خضار وفواكه': [
        ['طماطم', 'طماطم طازجة', 1500, '🍅', { unit: 'كيلو', stock: 200 }], ['بصل أحمر', 'بصل محلي', 1200, '🧅', { unit: 'كيلو', stock: 300 }],
        ['بطاطس', 'بطاطس طازجة', 1400, '🥔', { unit: 'كيلو', stock: 250 }], ['موز', 'موز سوداني', 1800, '🍌', { unit: 'كيلو', stock: 100 }],
        ['مانجو', 'مانجو كسلا', 3000, '🥭', { unit: 'كيلو', stock: 60, featured: 1 }], ['ليمون', 'ليمون بلدي', 1000, '🍋', { unit: '500 جم', stock: 90 }],
      ],
      'ألبان وأجبان': [['حليب طازج', 'حليب كامل الدسم', 1800, '🥛', { unit: 'لتر', stock: 80 }], ['جبنة بيضاء', 'جبنة مضفرة سودانية', 4000, '🧀', { unit: '500 جم', stock: 40 }], ['زبادي', 'زبادي طبيعي', 900, '🥣', { unit: '500 جم', stock: 70 }]],
      'مخبوزات': [['خبز بلدي', '10 أرغفة', 1000, '🍞', { unit: 'كيس', stock: 150 }], ['كيك', 'كيك فانيلا', 2500, '🍰', { unit: 'قطعة', stock: 30 }]],
      'البقالة': [
        ['أرز بسمتي', 'أرز طويل الحبة', 6000, '🍚', { unit: '2 كيلو', stock: 50 }], ['سكر', 'سكر كنانة', 2200, '🧂', { unit: 'كيلو', stock: 120 }],
        ['زيت سمسم', 'زيت سمسم سوداني', 5500, '🫗', { unit: 'لتر', stock: 45 }], ['دقيق ذرة', 'لعمل الكسرة والعصيدة', 2500, '🌾', { unit: '2 كيلو', stock: 60 }],
        ['شاي أحمر', 'شاي سوداني فاخر', 3000, '🍵', { unit: '250 جم', stock: 80 }], ['بن سوداني', 'بن محمص للجبنة', 4500, '☕', { unit: '250 جم', stock: 40 }],
      ],
      'المشروبات': [['مياه معدنية', 'كرتونة 12 زجاجة', 4000, '💧', { unit: 'كرتونة', stock: 100 }], ['عصير كركدي', 'لتر', 1500, '🧃', { unit: 'لتر', stock: 50 }]],
      'المنظفات': [['صابون غسيل', 'مسحوق 1 كيلو', 3500, '🧼', { unit: 'كيس', stock: 60 }], ['سائل جلي', '750 مل', 2000, '🧽', { unit: 'عبوة', stock: 70 }]],
    },
  },
  {
    city: 'omdurman', vertical: 'restaurant', name: 'فطور سوق أم درمان', logo: '🍲', cover: 'grad:sudanese', tags: 'سوداني,فطور', hours: ['05:00', '15:00'], prep: 15,
    description: 'فطور سوداني من قلب سوق أم درمان', promo: '', dx: 0.005, dy: 0.004,
    menu: { 'الفطور': [['فول وطعمية', 'صحن فول مع 4 طعمية', 3500, '🫘', { featured: 1 }], ['كبدة بالبصل', 'كبدة مقلية مع البصل والشطة', 5500, '🍳', {}], ['شاي بلبن', 'كوب كبير', 800, '☕', {}]] },
  },
  {
    city: 'port-sudan', vertical: 'restaurant', name: 'مطعم البحر الأحمر للأسماك', logo: '🐟', cover: 'grad:black', tags: 'سوداني,أسماك', hours: ['11:00', '01:00'], prep: 25, featured: 1,
    description: 'أسماك البحر الأحمر الطازجة — مشوية ومقلية', promo: 'طازج يومياً', dx: 0.008, dy: 0.006,
    menu: { 'الأسماك': [['سمك مشوي', 'سمك هامور مشوي مع الأرز', 12000, '🐟', { featured: 1, mods: [{ name: 'الطريقة', min: 1, max: 1, options: [['مشوي', 0], ['مقلي', 0]] }] }], ['جمبري مقلي', 'نص كيلو جمبري', 18000, '🦐', {}], ['صيادية', 'أرز بالسمك على طريقة بورتسودان', 9000, '🍛', {}]] },
  },
  {
    city: 'port-sudan', vertical: 'restaurant', name: 'برجر الكورنيش', logo: '🍔', cover: 'grad:fastfood', tags: 'وجبات سريعة,برجر', hours: ['00:00', '00:00'], prep: 15,
    description: 'برجر وساندوتشات على كورنيش بورتسودان', promo: '', dx: -0.006, dy: -0.003,
    menu: { 'الوجبات': [['برجر لحم', 'مع بطاطس', 8000, '🍔', { featured: 1 }], ['ساندوتش فلافل', 'طعمية مع سلطة', 2500, '🧆', {}], ['بطاطس', 'وسط', 2000, '🍟', {}]] },
  },
  {
    city: 'port-sudan', vertical: 'pharmacy', name: 'صيدلية الميناء', logo: '💊', cover: 'grad:pharmacy', tags: 'صيدلية,24 ساعة', hours: ['00:00', '00:00'], prep: 8,
    description: 'صيدلية 24 ساعة في بورتسودان', promo: '', dx: 0.003, dy: -0.006,
    menu: { 'أدوية': [['بنادول 500 مجم', '24 قرص', 2500, '💊', { unit: 'علبة', stock: 80 }], ['محلول معالجة الجفاف', '10 أكياس', 1500, '🧂', { unit: 'علبة', stock: 50 }]] },
  },
  {
    city: 'port-sudan', vertical: 'supermarket', name: 'هايبر ماركت المدينة', logo: '🛍️', cover: 'grad:supermarket', tags: 'سوبر ماركت,بقالة', hours: ['07:00', '00:00'], prep: 15,
    description: 'هايبر ماركت متكامل', promo: '', dx: -0.004, dy: 0.009,
    menu: { 'البقالة': [['أرز', '2 كيلو', 5500, '🍚', { unit: 'كيس', stock: 40 }], ['سكر', 'كيلو', 2200, '🧂', { unit: 'كيلو', stock: 90 }], ['مياه معدنية', '12 زجاجة', 4000, '💧', { unit: 'كرتونة', stock: 60 }]] },
  },
];

const BANNERS = [
  ['أكل سوداني أصيل', 'كسرة وملاح، قراصة، عصيدة وشية — طعم البيت لحد بابك', '🥘🫓🍖', 'sudanese', 'search', 'سوداني'],
  ['فطور سوداني على كيفك', 'فول بالزيت والجبنة وطعمية سخنة من الصباح بدري', '🫘🧆🍵', 'black', 'store', 'فول ود الحاج'],
  ['وجبات سريعة ومقرمشات', 'برجر، فرايد تشيكن، شاورما وبيتزا — توصيل في 30 دقيقة', '🍔🍟🍗', 'fastfood', 'search', 'وجبات سريعة'],
  ['خصم 20% على أول طلب', 'استخدم كود WELCOME عند الدفع', '🎉🧡', 'orange', 'none', ''],
  ['صيدليات 24 ساعة', 'أدوية ومستلزمات طبية — ارفع الوصفة واطلب', '💊🩺', 'pharmacy', 'vertical', 'pharmacy'],
  ['سوبر ماركت لحد البيت', 'خضار طازجة وبقالة ومنظفات', '🛒🥭🥛', 'supermarket', 'vertical', 'supermarket'],
];

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Write a small, valid sample PDF so the admin document inspector has something to preview in demo mode. */
function sampleDoc(label) {
  const text = `BT /F1 16 Tf 40 120 Td (SAMPLE - ${label}) Tj 0 -24 Td /F1 10 Tf (ZOL FOOD demo document) Tj ET`;
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 220]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>\nstream\n${text}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let pdf = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  pdf += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return saveDataUrl('data:application/pdf;base64,' + Buffer.from(pdf).toString('base64'), { visibility: 'private', field: label }).fileName;
}

export function seed({ demo = true } = {}) {
  return tx(() => {
    CITIES.forEach(([slug, ar, en, lat, lng, active], i) => {
      const isCapital = ['khartoum', 'omdurman', 'bahri'].includes(slug);
      q.run('INSERT INTO cities(slug, name_ar, name_en, lat, lng, active, base_fee, per_km, min_order, commission_pct, cod_cap, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        slug, ar, en, lat, lng, active, isCapital ? 2000 : 1500, isCapital ? 500 : 400, isCapital ? 3000 : 2500, 0, isCapital ? 150000 : 100000, i + 1);
    });
    setSetting('service_fee', 0); // approved model: store keeps 100% of items, no service fee, delivery split 40/60
    setSetting('max_delivery_km', 25);
    setSetting('support_phone', '0912345678');
    setSetting('courier_delivery_share_pct', 40); // approved: courier 40% / Tawseela 60% of delivery charges
    setSetting('offer_timeout_sec', 60);
    setSetting('gps_max_age_sec', 180);

    const cityId = (slug) => q.get('SELECT id FROM cities WHERE slug = ?', slug).id;
    const city = (slug) => q.get('SELECT * FROM cities WHERE slug = ?', slug);
    const user = (role, name, phone, pw, cid = null, email = null) =>
      Number(q.run('INSERT INTO users(role, name, phone, email, password_hash, city_id) VALUES (?,?,?,?,?,?)', role, name, phone, email, hashPassword(pw), cid).lastInsertRowid);

    // Inert placeholder record (random unknown password, cannot sign in): the real owner is provisioned via the secure setup flow.
    user('super_admin', 'حساب النظام', config.adminPhone, crypto.randomBytes(24).toString('hex'), null, null);
    setSetting('demo_mode', !!demo);
    if (!demo) return;

    const P = 'Demo@1234';
    // Staff
    const sup = user('staff', 'سارة عثمان (مشرفة الخرطوم)', '0911000001', P, null, 'sara@tawseela.sd');
    for (const p of ['cities.view', 'merchants.view', 'merchants.approve', 'couriers.view', 'couriers.approve', 'orders.view', 'orders.intervene']) q.run('INSERT INTO staff_permissions VALUES (?,?)', sup, p);
    for (const c of ['khartoum', 'omdurman', 'bahri']) q.run('INSERT INTO staff_cities VALUES (?,?)', sup, cityId(c));
    const fin = user('staff', 'محمد الأمين (المالية)', '0911000002', P, null, 'finance@tawseela.sd');
    for (const p of ['finance.view', 'finance.settle', 'couriers.view', 'orders.view']) q.run('INSERT INTO staff_permissions VALUES (?,?)', fin, p);

    // Merchants & stores
    const storeIds = {};
    STORES.forEach((s, idx) => {
      const c = city(s.city);
      const owner = user('merchant', `مالك ${s.name}`, `09220000${String(idx + 1).padStart(2, '0')}`, P, c.id);
      const sid = Number(q.run(`INSERT INTO stores(owner_id, vertical, name, description, city_id, address, lat, lng, logo, cover, tags, prep_minutes, min_order, free_delivery, promo_text,
        featured, approval_status, op_status, open_time, close_time, owner_contact) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'approved', 'open', ?,?,?)`,
      owner, s.vertical, s.name, s.description, c.id, `${c.name_ar} — ${['حي الرياض', 'العمارات', 'الصحافة', 'المنشية', 'السوق العربي', 'بري', 'الطائف'][idx % 7]}`,
      c.lat + s.dy, c.lng + s.dx, s.logo, s.cover, s.tags, s.prep, 0, s.free || 0, s.promo, s.featured || 0, s.hours[0], s.hours[1], `09220000${String(idx + 1).padStart(2, '0')}`).lastInsertRowid);
      storeIds[s.name] = sid;
      for (const t of ['commercial_registration', 'health_license', ...(s.vertical === 'pharmacy' ? ['pharmacy_permit'] : []), 'tax_id']) {
        q.run("INSERT INTO store_documents(store_id, doc_type, file_name, mime, original_name, verify_status) VALUES (?,?,?,?,?, 'verified')", sid, t, sampleDoc(t.toUpperCase()), 'application/pdf', `${t}.pdf`);
      }
      let ci = 0;
      for (const [cat, items] of Object.entries(s.menu)) {
        const catId = Number(q.run('INSERT INTO categories(store_id, name, sort) VALUES (?,?,?)', sid, cat, ci++).lastInsertRowid);
        items.forEach(([name, desc, price, emoji, o], pi) => {
          const pid = Number(q.run(`INSERT INTO products(store_id, category_id, name, description, price, image, unit_label, stock_qty, in_stock, featured, requires_rx, sort)
            VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`, sid, catId, name, desc, price, `emoji:${emoji}`, o.unit || '', o.stock ?? null, o.featured || 0, o.rx || 0, pi).lastInsertRowid);
          (o.mods || []).forEach((g, gi) => {
            const gid = Number(q.run('INSERT INTO modifier_groups(product_id, name, min_select, max_select, sort) VALUES (?,?,?,?,?)', pid, g.name, g.min, g.max, gi).lastInsertRowid);
            for (const [on, od] of g.options) q.run('INSERT INTO modifier_options(group_id, name, price_delta) VALUES (?,?,?)', gid, on, od);
          });
        });
      }
    });
    // Demo store "busy" + one product out of stock to show states.
    q.run("UPDATE stores SET op_status = 'busy' WHERE id = ?", storeIds['شاورما الريم']);
    q.run("UPDATE products SET in_stock = 0 WHERE name = 'حلقات بصل'");

    // Banners
    BANNERS.forEach(([t, st, em, theme, tt, tv], i) => {
      const value = tt === 'store' ? String(storeIds[tv]) : tv;
      q.run('INSERT INTO banners(title, subtitle, emoji, theme, target_type, target_value, sort, active) VALUES (?,?,?,?,?,?,?,1)', t, st, em, theme, tt, value, i);
    });

    // Promo codes
    const promo = (code, desc, type, value, max, min, extra = {}) => q.run(`INSERT INTO promo_codes(code, description, type, value, max_discount, min_subtotal, vertical, usage_limit, per_user_limit, ends_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, code, desc, type, value, max, min, extra.vertical || null, extra.limit || null, extra.perUser || 1, extra.ends || null);
    promo('WELCOME', 'خصم 20% على أول طلب (حد أقصى 5000 ج.س)', 'percent', 20, 5000, 5000);
    promo('FREEDEL', 'توصيل مجاني', 'free_delivery', 0, null, 8000, { perUser: 3 });
    promo('SUDAN10', 'خصم 2000 ج.س على المطاعم', 'fixed', 2000, null, 10000, { vertical: 'restaurant', perUser: 5 });
    promo('PHARMA15', 'خصم 15% على الصيدليات', 'percent', 15, 4000, 5000, { vertical: 'pharmacy', perUser: 2 });
    promo('EXPIRED', 'كود منتهي (للاختبار)', 'percent', 50, null, 0, { ends: '2024-01-01T00:00:00.000Z' });

    // Couriers
    const courier = (name, phone, slug, vehicle, plate, status, reason = null, online = 0) => {
      const c = city(slug);
      const uid = user('courier', name, phone, P, c.id);
      q.run(`INSERT INTO courier_profiles(user_id, city_id, vehicle_type, plate, id_doc, license_doc, photo, approval_status, rejection_reason, online, lat, lng, location_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))`, uid, c.id, vehicle, plate, sampleDoc('NATIONAL ID'), vehicle === 'bicycle' ? null : sampleDoc('DRIVING LICENSE'),
      saveDataUrl(TINY_PNG, { visibility: 'private', field: 'photo' }).fileName, status, reason, online, c.lat + 0.004, c.lng - 0.003);
      return uid;
    };
    const couriers = [
      courier('أحمد الطيب', '0933000001', 'khartoum', 'motorcycle', 'خ 4521', 'approved', null, 1),
      courier('عثمان بابكر', '0933000002', 'khartoum', 'motorcycle', 'خ 7788', 'approved', null, 1),
      courier('مصطفى إدريس', '0933000003', 'khartoum', 'car', 'خ 1290', 'approved', null, 0),
      courier('ياسر حامد', '0933000004', 'port-sudan', 'motorcycle', 'ب 3341', 'approved', null, 1),
    ];
    courier('حسن عبدالله', '0933000010', 'khartoum', 'motorcycle', 'خ 9001', 'pending');
    courier('إبراهيم النور', '0933000011', 'omdurman', 'bicycle', '', 'pending');
    courier('خالد سليمان', '0933000012', 'kassala', 'car', 'ك 2210', 'pending');
    courier('طارق يوسف', '0933000013', 'khartoum', 'motorcycle', 'خ 0001', 'rejected', 'صورة الهوية غير واضحة، يرجى إعادة الرفع');

    // Pending merchant applications
    const pend = [['صيدلية الحياة', 'pharmacy', 'bahri', '0922100001'], ['مطعم ست الشاي الحديث', 'restaurant', 'khartoum', '0922100002'], ['ميني ماركت السلام', 'supermarket', 'kassala', '0922100003']];
    for (const [name, vert, slug, ph] of pend) {
      const c = city(slug);
      const uid = user('merchant', `صاحب ${name}`, ph, P, c.id);
      const sid = Number(q.run(`INSERT INTO stores(owner_id, vertical, name, description, city_id, address, lat, lng, logo, approval_status, owner_contact) VALUES (?,?,?,?,?,?,?,?,?, 'pending', ?)`,
        uid, vert, name, 'طلب انضمام جديد', c.id, `${c.name_ar} — السوق`, c.lat + 0.003, c.lng + 0.002, vert === 'pharmacy' ? '💊' : vert === 'restaurant' ? '🍽️' : '🛒', ph).lastInsertRowid);
      for (const t of ['commercial_registration', 'health_license', ...(vert === 'pharmacy' ? ['pharmacy_permit'] : [])]) {
        q.run("INSERT INTO store_documents(store_id, doc_type, file_name, mime, original_name) VALUES (?,?,?,?,?)", sid, t, sampleDoc(t.toUpperCase()), 'application/pdf', `${t}.pdf`);
      }
    }

    // Customers
    const cust = user('customer', 'فاطمة محمد', '0912000001', P, cityId('khartoum'), 'fatima@example.com');
    const kh = city('khartoum');
    q.run('INSERT INTO addresses(user_id, label, city_id, details, lat, lng) VALUES (?,?,?,?,?,?)', cust, 'البيت', kh.id, 'الرياض، شارع المشتل، منزل 12', kh.lat + 0.004, kh.lng + 0.012);
    q.run('INSERT INTO addresses(user_id, label, city_id, details, lat, lng) VALUES (?,?,?,?,?,?)', cust, 'العمل', kh.id, 'العمارات شارع 15، برج النيل الطابق 3', kh.lat - 0.008, kh.lng - 0.004);
    const extra = [user('customer', 'عمر الفاتح', '0912000002', P, kh.id), user('customer', 'مريم حسن', '0912000003', P, kh.id)];

    // Historical delivered orders (last 7 days) → dashboards, ledgers and ratings are populated from day one.
    const khStores = q.all("SELECT * FROM stores WHERE city_id = ? AND approval_status = 'approved'", kh.id);
    let n = 0;
    const custs = [cust, ...extra];
    for (let day = 6; day >= 0; day--) {
      for (let k = 0; k < 4 + (6 - day); k++) {
        const s = khStores[(n * 7 + day) % khStores.length];
        const prods = q.all('SELECT * FROM products WHERE store_id = ? AND requires_rx = 0 AND in_stock = 1 LIMIT 3', s.id);
        const lines = prods.slice(0, 1 + (n % 2)).map((p) => ({ p, qty: 1 + (n % 3 === 0 ? 1 : 0) }));
        const subtotal = lines.reduce((a, l) => a + l.p.price * l.qty, 0);
        const dest = { lat: kh.lat + ((n % 5) - 2) * 0.006, lng: kh.lng + ((n % 4) - 2) * 0.007 };
        const km = roadKm(s, dest);
        const courierFee = deliveryFee(kh, km);
        const fee = s.free_delivery ? 0 : courierFee;
        const tip = n % 4 === 0 ? 500 : 0;
        const commission = Math.round((subtotal * kh.commission_pct) / 100);
        const total = subtotal + fee + tip;
        const courierId = couriers[n % 3];
        const split = splitDelivery(courierFee, 40);
        const created = new Date(Date.now() - day * 86400e3 - (k + 1) * 47 * 60e3);
        const delivered = new Date(Math.min(created.getTime() + (25 + (n % 5) * 6) * 60e3, Date.now() - 60e3));
        const iso = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
        const oid = Number(q.run(`INSERT INTO orders(code, customer_id, store_id, city_id, address_label, address_details, lat, lng, status, courier_id, courier_status, payment_method, payment_status, payment_confirmed_at,
          subtotal, delivery_fee, courier_fee, service_fee, discount, tip, total, commission_pct, commission_amount, distance_km, prep_minutes, created_at, updated_at, accepted_at, ready_at, delivered_at, vertical, courier_share, platform_delivery_share)
          VALUES (?,?,?,?,?,?,?,?, 'DELIVERED', ?, 'ARRIVED_AT_STORE', 'direct_store', 'confirmed', ?, ?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        'TW' + crypto.randomInt(100000, 999999), custs[n % 3], s.id, kh.id, 'البيت', 'الخرطوم', dest.lat, dest.lng, courierId, iso(created),
        subtotal, fee, courierFee, 0, tip, total, kh.commission_pct, commission, km, s.prep_minutes, iso(created), iso(delivered), iso(created), iso(created), iso(delivered), s.vertical, split.courier, split.platform).lastInsertRowid);
        for (const l of lines) q.run('INSERT INTO order_items(order_id, product_id, name, unit_price, qty, modifiers, line_total) VALUES (?,?,?,?,?,?,?)', oid, l.p.id, l.p.name, l.p.price, l.qty, '[]', l.p.price * l.qty);
        for (const [from, to, role, actor] of [[null, 'PLACED', 'customer', custs[n % 3]], ['PLACED', 'PREPARING', 'merchant', s.owner_id], ['PREPARING', 'READY_FOR_PICKUP', 'merchant', s.owner_id], ['READY_FOR_PICKUP', 'PICKED_UP', 'courier', courierId], ['PICKED_UP', 'ON_THE_WAY', 'courier', courierId], ['ON_THE_WAY', 'DELIVERED', 'courier', courierId]]) {
          q.run('INSERT INTO order_events(order_id, from_status, to_status, actor_id, actor_role, created_at) VALUES (?,?,?,?,?,?)', oid, from, to, actor, role, iso(created));
        }
        postOrderDeliveredDirect(q.get('SELECT * FROM orders WHERE id = ?', oid));
        const rating = 3 + (n % 3);
        q.run("INSERT INTO reviews(order_id, target_type, target_id, customer_id, rating, comment) VALUES (?, 'store', ?, ?, ?, ?)", oid, s.id, custs[n % 3], rating, ['ممتاز وسريع', 'الأكل لذيذ', 'جيد جداً'][n % 3]);
        q.run('UPDATE stores SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE id = ?', rating, s.id);
        q.run("INSERT INTO reviews(order_id, target_type, target_id, customer_id, rating) VALUES (?, 'courier', ?, ?, ?)", oid, courierId, custs[n % 3], 4 + (n % 2));
        q.run('UPDATE courier_profiles SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ?', 4 + (n % 2), courierId);
        n++;
      }
    }
    // Couriers marked online start with an open shift.
    for (const c of q.all('SELECT user_id, city_id FROM courier_profiles WHERE online = 1')) {
      const sid = Number(q.run('INSERT INTO courier_shifts(courier_id, city_id) VALUES (?,?)', c.user_id, c.city_id).lastInsertRowid);
      q.run('UPDATE courier_profiles SET shift_id = ? WHERE user_id = ?', sid, c.user_id);
    }
    // Example store payment instructions (editable by each store).
    q.run("UPDATE stores SET payment_info = 'اكتب رقم الطلب في ملاحظة التحويل', bank_name = 'بنكك', bank_account_no = '1234567', bank_account_name = 'حساب تجريبي للمتجر'");
  });
}
