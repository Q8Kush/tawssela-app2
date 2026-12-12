// How the AI employees address people: by the name registered in the app — never by role («يا مدير», «يا مشرف»).
// A store is addressed by its store name («أهلاً برجر هاوس», «أهلاً صيدلية الحياة»), everyone else by their first name.
import { q } from '../db.js';

export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

/** The name to call this person by. */
export function callName(user) {
  if (!user) return '';
  if (user.role === 'merchant') {
    const s = q.get('SELECT name FROM stores WHERE owner_id = ? ORDER BY id LIMIT 1', user.id);
    if (s?.name) return s.name;
  }
  return firstName(user.name);
}

/** The owner's name (the AI office is his): «يا مجاهد». */
export function bossName() {
  const u = q.get("SELECT name FROM users WHERE role = 'super_admin' AND status = 'active' ORDER BY id LIMIT 1");
  return firstName(u?.name) || 'المدير';
}
