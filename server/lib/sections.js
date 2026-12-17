// The five working sections of the admin portal. Each staff member can be given exactly one; they then see only
// that section, start with its permission preset, and talk to the AI employee(s) of the same field.
export const SECTIONS = {
  ops: { title: 'العمليات', perms: ['orders.view', 'orders.intervene', 'cities.view'], ai: ['khalid'] },
  partners: { title: 'الشركاء والعملاء', perms: ['merchants.view', 'merchants.approve', 'couriers.view', 'couriers.approve'], ai: ['noura', 'khalid'] },
  money: { title: 'المالية', perms: ['finance.view', 'finance.settle'], ai: ['maryam'] },
  support: { title: 'خدمة العملاء', perms: ['orders.view', 'orders.intervene'], ai: ['sarah', 'omar'], desks: ['sarah', 'omar'] },
  content: { title: 'المحتوى والتسويق', perms: ['content.view', 'content.manage'], ai: ['lian'] },
};
export const SECTION_KEYS = Object.keys(SECTIONS);
