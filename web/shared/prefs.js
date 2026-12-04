// Light / dark mode toggle (☀️ / 🌙) and the language switch (🌎 عربي / English), shared by every app.
// Both choices are remembered on this device.
import { isEn } from './i18n.js';
const KEY = 'tw_theme';
const BRAND = { customer: '#881337', courier: '#7A5C0E', merchant: '#065F46', admin: '#0A0A0A' };
export const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';

function syncMeta() {
  const app = document.documentElement.getAttribute('data-app') || 'customer';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isDark() ? '#111013' : (BRAND[app] || BRAND.customer));
}
function syncButtons() {
  document.querySelectorAll('[data-pref="theme"]').forEach((b) => {
    b.textContent = isDark() ? '☀️' : '🌙';
    const label = isDark() ? 'الوضع النهاري' : 'الوضع الليلي';
    b.setAttribute('aria-label', label); b.setAttribute('title', label);
  });
}
export function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
  try { localStorage.setItem(KEY, t); } catch { /* ignore */ }
  syncMeta(); syncButtons();
}
/** The ☀️/🌙 button as an HTML string (safe: no user data). */
export function themeButton(extra = '') {
  const label = isDark() ? 'الوضع النهاري' : 'الوضع الليلي';
  return `<button type="button" class="icon-btn pref-btn ${extra}" data-pref="theme" aria-label="${label}" title="${label}">${isDark() ? '☀️' : '🌙'}</button>`;
}
/** The 🌎 button: switches between Arabic and English (reloads so every screen re-renders in the new language). */
export function langButton(extra = '') {
  const label = isEn ? 'العربية' : 'English';
  return `<button type="button" class="icon-btn pref-btn lang-btn ${extra}" data-pref="lang" data-no-tr aria-label="${label}" title="${label}">🌎</button>`;
}
export const prefButtons = (extra = '') => langButton(extra) + themeButton(extra);
document.addEventListener('click', (e) => {
  const lb = e.target.closest?.('[data-pref="lang"]');
  if (lb) { e.preventDefault(); try { localStorage.setItem('tw_lang', isEn ? 'ar' : 'en'); } catch { /* ignore */ } location.reload(); return; }
  const b = e.target.closest?.('[data-pref="theme"]');
  if (!b) return;
  e.preventDefault();
  setTheme(isDark() ? 'light' : 'dark');
});
// Follow the phone's setting live, unless the user picked one here.
try {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (ev) => {
    let saved = null; try { saved = localStorage.getItem(KEY); } catch { /* ignore */ }
    if (!saved) { document.documentElement.setAttribute('data-theme', ev.matches ? 'dark' : 'light'); syncMeta(); syncButtons(); }
  });
} catch { /* old browsers */ }
syncMeta();
