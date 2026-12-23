// Opening screen for all four apps (owner, Dec 2026): our own logo animates — the scooter rides in, its wheels
// turn, the «Z» box pops, the name appears — with «أهلاً وسهلاً», then the app shows. Once per app opening
// (not on every page), about 2 seconds, shorter when the phone asks for less motion; a tap skips it.
(function () {
  // «صوت زول فود» (owner picked it, Dec 2026): a calm warm pad of our own, timed to the logo (rises with the ride-in, one clear tone as the Z box pops, settles with the greeting, fades into home). Phones only let a page make a sound
  // after a touch, so it plays when the opening screen is allowed to (an installed app often is), else on the first touch
  // while it shows, and again when an order is placed or delivered (window.zolSound). Off in settings: zol_sound=off.
  var snd = null;
  // load it right away (from the app's own saved copy) so it starts exactly with the logo, not a moment later
  try { if (localStorage.getItem('zol_sound') !== 'off') { snd = new Audio('/shared/zol-sound.m4a'); snd.preload = 'auto'; snd.volume = 0.8; snd.load(); } } catch (e) { /* ignore */ }
  function soundOn() { try { return localStorage.getItem('zol_sound') !== 'off'; } catch (e) { return true; } }
  window.zolSound = function () {
    if (!soundOn()) return Promise.resolve(false);
    try {
      if (!snd) { snd = new Audio('/shared/zol-sound.m4a'); snd.preload = 'auto'; snd.volume = 0.8; }
      snd.currentTime = 0;
      var p = snd.play();
      return p && p.then ? p.then(function () { return true; }, function () { return false; }) : Promise.resolve(true);
    } catch (e) { return Promise.resolve(false); }
  };
  window.zolSoundSet = function (on) { try { localStorage.setItem('zol_sound', on ? 'on' : 'off'); } catch (e) { /* ignore */ } };
  window.zolSoundOn = soundOn;
  var d = document.documentElement;
  var app = d.getAttribute('data-app') || 'customer';
  try { if (sessionStorage.getItem('zol_splash_' + app)) return; sessionStorage.setItem('zol_splash_' + app, '1'); } catch (e) { /* private mode: show it */ }
  var en = d.getAttribute('lang') === 'en';
  var line = {
    customer: en ? 'Food, medicine and groceries to your door' : 'أكلك ودواك ومقاضيك لحد بابك',
    merchant: en ? 'Merchant portal' : 'بوابة التجار',
    courier: en ? 'Courier app' : 'تطبيق المندوب',
    admin: en ? 'Control panel' : 'لوحة الإدارة',
  }[app] || '';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var MS = reduce ? 700 : 2600;
  var wheel = function (cx, cy, r) {
    return '<g class="sp-wheel" style="transform-origin:' + cx + 'px ' + cy + 'px"><circle class="zm-i" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>'
      + '<path class="sp-spoke" d="M' + (cx - r + 3) + ' ' + cy + 'H' + (cx + r - 3) + 'M' + cx + ' ' + (cy - r + 3) + 'V' + (cy + r - 3) + '"/></g>';
  };
  var html = '<div class="sp-stage" role="img" aria-label="زول فود ZOL FOOD">'
    + '<svg class="sp-mark" viewBox="0 0 108 66" aria-hidden="true"><g fill="none" stroke-linecap="round" stroke-linejoin="round">'
    + '<path class="zm-l sp-lines" d="M3 15.5h9M1 23.5h9"/>'
    + '<g class="sp-box"><rect class="zm-b" x="17" y="5" width="30" height="26" rx="6"/><path class="zm-z sp-z" d="M26 12H38L26 24H38"/></g>'
    + '<path class="zm-i sp-frame" d="M30 51H75Q83 51 87.2 39M81 9.5L93 51M81 9.5H90"/>'
    + wheel(30, 51, 9) + wheel(93, 51, 10)
    + '</g></svg>'
    + '<div class="sp-name"><span class="sp-en">ZOL FOOD</span><span class="sp-ar">زول فود</span></div>'
    + '<div class="sp-hello">' + (en ? 'Welcome' : 'أهلاً وسهلاً') + '</div>'
    + (line ? '<div class="sp-line">' + line + '</div>' : '')
    + '<div class="sp-road"></div></div>';
  function show() {
    if (!document.body || document.getElementById('zol-splash')) return;
    var el = document.createElement('div');
    el.id = 'zol-splash';
    el.className = 'zol-splash brand' + (reduce ? ' sp-reduce' : '');
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = html;
    document.body.appendChild(el);
    var done = false;
    var close = function () {
      if (done) return; done = true;
      el.classList.add('sp-out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 450);
    };
    var played = false;
    window.zolSound().then(function (ok) { played = ok; });
    // not allowed to start by itself: the first touch on the opening screen plays it (and skips the screen)
    el.addEventListener('pointerdown', function () { if (!played) { played = true; window.zolSound(); } });
    el.addEventListener('click', close);
    setTimeout(close, MS);
    setTimeout(close, 6000); // never stay
  }
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
})();
