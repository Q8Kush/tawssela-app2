// API client per portal (separate token storage), plus a resilient SSE subscription.

export function createApi(portal) {
  const KEY = `tw_${portal}_session`;
  let session = null;
  try { session = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { session = null; }
  const listeners = new Set();
  let es = null;

  const api = {
    get token() { return session?.token || null; },
    get user() { return session?.user || null; },
    setSession(s) {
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
    get: (p) => api.request('GET', p),
    post: (p, b = {}) => api.request('POST', p, b),
    put: (p, b = {}) => api.request('PUT', p, b),
    patch: (p, b = {}) => api.request('PATCH', p, b),
    del: (p) => api.request('DELETE', p),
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
