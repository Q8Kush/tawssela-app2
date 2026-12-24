// Human desks: every AI employee (Sarah, Omar, Maryam, Noura, Khalid, Lian) can have human counterparts — staff the
// owner gave that employee's «desk» on the staff page. A case that needs a human (in-app chat or WhatsApp) goes to the
// least busy of them within their cities; with none, or when the person asks for the management again, to the owner.
import { q } from '../db.js';
import { activeCovers } from './offices.js';

export const DESK_TITLE = { sarah: 'خدمة العملاء', omar: 'قسم الشكاوى وحل النزاعات', maryam: 'القسم المالي', noura: 'علاقات وانضمام المتاجر', khalid: 'عمليات المناديب', lian: 'التسويق والإعلانات' };
export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'الموظف';
export const desksOf = (u) => { try { return JSON.parse(u?.chat_desks || '[]'); } catch { return []; } };
export const owners = () => q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");

/** The city a person belongs to, for routing to staff of that city. */
export function cityOfUser(userId, role) {
  if (!userId) return null;
  if (role === 'courier') return q.get('SELECT city_id FROM courier_profiles WHERE user_id = ?', userId)?.city_id || null;
  if (role === 'merchant') return q.get('SELECT city_id FROM stores WHERE owner_id = ? ORDER BY id LIMIT 1', userId)?.city_id || null;
  return q.get('SELECT city_id FROM users WHERE id = ?', userId)?.city_id || null;
}

/** The human employee who takes over `emp`'s cases for a person in `cityId` — least busy first — or null. */
export function pickDeskFor(emp, cityId) {
  const rows = q.all(`SELECT u.id, u.name, u.chat_desks,
      (SELECT COUNT(*) FROM chat_threads c WHERE c.desk_staff_id = u.id AND c.stage = 'manager' AND c.human_level = 'desk')
      + (SELECT COUNT(*) FROM support_tickets t WHERE t.desk_staff_id = u.id AND t.status = 'open' AND t.human_level = 'desk') AS load,
      (SELECT GROUP_CONCAT(city_id) FROM staff_cities sc WHERE sc.user_id = u.id) AS cities
    FROM users u WHERE u.role = 'staff' AND u.status = 'active' AND u.deleted_at IS NULL AND u.owner_approved_at IS NOT NULL AND u.chat_desks LIKE ?`, `%"${emp}"%`)
    .filter((u) => desksOf(u).includes(emp) && (!u.cities || !cityId || String(u.cities).split(',').map(Number).includes(Number(cityId))));
  // «مكاتبنا»: a desk employee on leave hands their cases to the stand-in for the days of the leave
  const covers = activeCovers();
  if (covers.length) {
    const away = new Set(covers.map((c) => c.user_id));
    for (const c of covers) {
      if (!rows.some((r) => r.id === c.user_id)) continue;
      const s = q.get(`SELECT u.id, u.name, u.chat_desks, (SELECT COUNT(*) FROM chat_threads c WHERE c.desk_staff_id = u.id AND c.stage = 'manager' AND c.human_level = 'desk') AS load
        FROM users u WHERE u.id = ? AND u.role = 'staff' AND u.status = 'active' AND u.owner_approved_at IS NOT NULL`, c.cover_id);
      if (s && !away.has(s.id) && !rows.some((r) => r.id === s.id)) rows.push(s);
    }
    for (let i = rows.length - 1; i >= 0; i--) if (away.has(rows[i].id)) rows.splice(i, 1);
  }
  rows.sort((a, b) => a.load - b.load || a.id - b.id);
  return rows[0] || null;
}
