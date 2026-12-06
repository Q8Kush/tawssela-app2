// API client per portal (separate token storage), plus a resilient SSE subscription.

export function createApi(portal) {
  const KEY = `tw_${portal}_session`;
  let session = null;
  try { session = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { session = null; }
  const listeners = new Set();
  let es = null;
  // Same GET already on its way → share it; recently fetched catalogue data → answer instantly (api.cached).
  const inflight = new Map();
  const memo = new Map(); // path -> { at, data }
  const opened = new Set(); // saved copies are used once, when the app opens

  const api = {
    get token() { return session?.token || null; },
    get user() { return session?.user || null; },
    setSession(s) {
      if ((s?.token || null) !== (session?.token || null)) memo.clear(); // a different person: forget their data
      session = s;
      try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
      api.reconnect();
    },
    logout() { api.setSession(null); location.hash = '#/login'; },
    onReauth: null,
    async request(method, path, body, retried = false) {
      let res;
      try {
        res = await fetch(path, {
          method,
          headers: { 'Content-Type': 'application/json', ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new Error('تعذر الاتصال بالخادم، تحقق من الإنترنت');
      }
      let data = {};
      try { data = await res.json(); } catch { /* non-JSON */ }
      if (res.status === 401 && session) { api.setSession(null); location.hash = '#/login'; }
      // Sensitive admin actions: ask the user to confirm identity, then retry once.
      if (res.status === 403 && data.details?.code === 'REAUTH_REQUIRED' && api.onReauth && !retried) {
        if (await api.onReauth()) return api.request(method, path, body, true);
      }
      if (!res.ok) { const e = new Error(data.error || `خطأ ${res.status}`); e.status = res.status; e.details = data.details; e.en = data.errorEn; throw e; }
      return data;
    },
    get: (p) => {
      if (inflight.has(p)) return inflight.get(p);
      const pr = api.request('GET', p).finally(() => inflight.delete(p));
      inflight.set(p, pr);
      return pr;
    },
    /** GET that reuses an answer younger than ttl ms (page changes feel instant); any change the user makes clears it. */
    cached: (p, ttl = 30_000, { persist = false } = {}) => {
      const m = memo.get(p);
      if (m && Date.now() - m.at < ttl) return Promise.resolve(m.data);
      const skey = `tw_c_${portal}_${session?.user?.id || 0}_${p}`;
      const fresh = api.get(p).then((data) => {
        memo.set(p, { at: Date.now(), data });
        if (persist) try { localStorage.setItem(skey, JSON.stringify(data)); } catch { /* full */ }
        return data;
      });
      if (persist && !opened.has(p)) { // opening the app: answer from the last visit right away, refresh quietly in the background
        let saved = null; try { saved = JSON.parse(localStorage.getItem(skey) || 'null'); } catch { saved = null; }
        opened.add(p);
        if (saved) { fresh.catch(() => {}); memo.set(p, { at: Date.now() - ttl + 2000, data: saved }); return Promise.resolve(saved); }
      }
      return fresh;
    },
    forget: (prefix = '') => { for (const k of memo.keys()) if (k.startsWith(prefix)) memo.delete(k); },
    post: (p, b = {}) => { if (!p.startsWith('/api/stats/')) memo.clear(); return api.request('POST', p, b); },
    put: (p, b = {}) => { memo.clear(); return api.request('PUT', p, b); },
    patch: (p, b = {}) => { memo.clear(); return api.request('PATCH', p, b); },
    del: (p) => { memo.clear(); return api.request('DELETE', p); },
    /** Fetch a private file with auth and return an object URL usable in <img>/<iframe>. */
    async fileUrl(name) {
      const res = await fetch(`/api/files/${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${session?.token}` } });
      if (!res.ok) throw new Error('تعذر تحميل الملف');
      return URL.createObjectURL(await res.blob());
    },
    /** Subscribe to real-time events: fn(eventName, data). Returns an unsubscribe function. */
    on(fn) { listeners.add(fn); api.reconnect(false); return () => listeners.delete(fn); },
    reconnect(force = true) {
      if (es && !force) return;
      es?.close(); es = null;
      if (!session?.token || !listeners.size) return;
      es = new EventSource(`/api/events?token=${encodeURIComponent(session.token)}`);
      for (const ev of ['order', 'dispatch', 'notification', 'courier_location', 'badges', 'store', 'courier', 'offer', 'ai', 'chat']) {
        es.addEventListener(ev, (e) => { let d = {}; try { d = JSON.parse(e.data); } catch { /* ignore */ } listeners.forEach((l) => l(ev, d)); });
      }
      es.onerror = () => { /* EventSource retries automatically */ };
    },
  };
  return api;
}

export const publicApi = createApi('public');
