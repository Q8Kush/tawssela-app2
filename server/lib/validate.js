// Minimal runtime schema validation. Each validator: (value, field) => cleanValue | throws 400.
import { bad } from './http.js';

const fail = (field, msg) => { throw bad(`${field}: ${msg}`, { field }); };

export const v = {
  str: ({ min = 0, max = 500, optional = false, pattern, trim = true } = {}) => (val, f) => {
    if (val === undefined || val === null || val === '') {
      if (optional) return min > 0 ? null : (val === '' ? '' : null);
      fail(f, 'حقل مطلوب');
    }
    if (typeof val !== 'string' && typeof val !== 'number') fail(f, 'يجب أن يكون نصاً');
    let s = String(val);
    if (trim) s = s.trim();
    if (s.length < min) fail(f, `يجب ألا يقل عن ${min} أحرف`);
    if (s.length > max) fail(f, `يجب ألا يزيد عن ${max} حرف`);
    if (pattern && !pattern.test(s)) fail(f, 'صيغة غير صحيحة');
    return s;
  },
  int: ({ min = -Infinity, max = Infinity, optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null || val === '') { if (optional) return null; fail(f, 'حقل مطلوب'); }
    const n = Number(val);
    if (!Number.isInteger(n)) fail(f, 'يجب أن يكون رقماً صحيحاً');
    if (n < min || n > max) fail(f, `يجب أن يكون بين ${min} و ${max}`);
    return n;
  },
  num: ({ min = -Infinity, max = Infinity, optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null || val === '') { if (optional) return null; fail(f, 'حقل مطلوب'); }
    const n = Number(val);
    if (!Number.isFinite(n)) fail(f, 'يجب أن يكون رقماً');
    if (n < min || n > max) fail(f, `يجب أن يكون بين ${min} و ${max}`);
    return n;
  },
  bool: ({ optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null) { if (optional) return null; fail(f, 'حقل مطلوب'); }
    if (typeof val === 'boolean') return val;
    if (val === 1 || val === 0) return !!val;
    fail(f, 'يجب أن يكون true أو false');
  },
  oneOf: (values, { optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null || val === '') { if (optional) return null; fail(f, 'حقل مطلوب'); }
    if (!values.includes(val)) fail(f, `قيمة غير مسموحة (${values.join(' | ')})`);
    return val;
  },
  arr: (item, { min = 0, max = 200, optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null) { if (optional) return []; fail(f, 'حقل مطلوب'); }
    if (!Array.isArray(val)) fail(f, 'يجب أن يكون قائمة');
    if (val.length < min) fail(f, `يجب أن يحتوي على ${min} عنصر على الأقل`);
    if (val.length > max) fail(f, `الحد الأقصى ${max} عنصر`);
    return val.map((x, i) => item(x, `${f}[${i}]`));
  },
  obj: (shape, { optional = false } = {}) => (val, f) => {
    if (val === undefined || val === null) { if (optional) return null; fail(f, 'حقل مطلوب'); }
    if (typeof val !== 'object' || Array.isArray(val)) fail(f, 'يجب أن يكون كائناً');
    return parse(shape, val, f + '.');
  },
};

/** Validate `data` against `shape` (object of validators). Unknown keys are dropped. */
export function parse(shape, data, prefix = '') {
  if (!data || typeof data !== 'object') throw bad('بيانات الطلب غير صالحة');
  const out = {};
  for (const [k, fn] of Object.entries(shape)) out[k] = fn(data[k], prefix + k);
  return out;
}

/** Like parse() but only for keys present in data (for PATCH). */
export function parsePartial(shape, data) {
  if (!data || typeof data !== 'object') throw bad('بيانات الطلب غير صالحة');
  const out = {};
  for (const [k, fn] of Object.entries(shape)) if (k in data) out[k] = fn(data[k], k);
  if (!Object.keys(out).length) throw bad('لا توجد حقول للتحديث');
  return out;
}

export const phone = v.str({ min: 9, max: 15, pattern: /^\+?[0-9]{9,14}$/ });
export const password = v.str({ min: 8, max: 72, trim: false });

// Picture fields chosen by merchants: one of our own uploaded images, an emoji, or a built-in gradient — never an
// outside link (an outside image would let a store track customers' IP addresses or swap the picture later).
export const imageRef = (opts = {}) => v.str({ max: 300, optional: true, ...opts, pattern: /^(|\/uploads\/[a-f0-9]{24}\.(jpg|png|webp)|emoji:[^<>"'\s]{1,16}|grad:[a-z0-9-]{1,20}|[^<>"'\s\/:]{1,16})$/u });
