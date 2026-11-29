// Anonymous app-open signal for the owner's statistics. A random device id is kept in this browser only; the server
// stores a one-way hash of it (no name, phone, IP or location). Each page change counts as a page view.
export function trackVisits(app, api) {
  let d = null;
  try {
    d = localStorage.getItem('tw_dev');
    if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 32); localStorage.setItem('tw_dev', d); }
  } catch { return; } // private mode without storage: not counted
  let last = '';
  const send = () => {
    const route = location.hash.split('?')[0] || '#/';
    if (route === last) return;
    last = route;
    api.post('/api/stats/visit', { app, d }).catch(() => {});
  };
  send();
  window.addEventListener('hashchange', send);
}
