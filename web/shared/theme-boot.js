// Runs before the page paints: applies the saved light/dark choice (or the phone's setting) and the language
// (Arabic by default; English when chosen with 🌎) so there is no flash.
(function () {
  var t = null, l = null, d = document.documentElement;
  try { t = localStorage.getItem('tw_theme'); l = localStorage.getItem('tw_lang'); } catch (e) { /* storage blocked */ }
  if (t !== 'dark' && t !== 'light') t = (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  d.setAttribute('data-theme', t);
  if (l === 'en') {
    d.setAttribute('lang', 'en'); d.setAttribute('dir', 'ltr'); d.classList.add('i18n-loading');
    setTimeout(function () { d.classList.remove('i18n-loading'); }, 2500); // never stay hidden
  }
})();
