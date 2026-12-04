// Runs before the page paints: applies the saved light/dark choice (or the phone's setting) so there is no flash.
(function () {
  var t = null;
  try { t = localStorage.getItem('tw_theme'); } catch (e) { /* storage blocked */ }
  if (t !== 'dark' && t !== 'light') t = (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
})();
