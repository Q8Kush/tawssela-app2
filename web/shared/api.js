// API client per portal (separate token storage), plus a resilient SSE subscription.

/** ⛔ A blocked account: one fixed notice with the way to the management (the only thing it can still do). */
function blockedBanner(portal, msg) {
  if (document.getElementById('tw-blocked')) return;
  const d = document.createElement('div');
  d.id = 'tw-blocked';
  d.setAttribute('role', 'alert');
  d.style.cssText = 'position:fixed;inset:auto 0 0 0;z-index:9999;background:#b91c1c;color:#fff;padding:.8rem 1rem calc(.8rem + env(safe-area-inset-bottom));font:600 14px/1.5 inherit;text-align:center;box-shadow:0 -4px 16px rgba(0,0,0,.25)';
  const t = document.createElement('div'); t.textContent = msg || '⛔ حسابك موقوف — تواصل مع الإدارة';
  const a = document.createElement('a'); a.href = portal === 'customer' ? '#/chat' : '#/support'; a.textContent = '💬 تواصل مع الإدارة';
  a.style.cssText = 'display:inline-block;margin-top:.45rem;background:#fff;color:#b91c1c;padding:.35rem .9rem;border-radius:999px;text-decoration:none';
  d.append(t, a);
  document.body.append(d);
}

export function createApi(portal, { temp = null } = {}) {
  const KEY = `tw_${portal}_session`;
  let session = null;
  // A temporary session (the owner's read-only «شوف بعينه» tab) lives only in this tab and never replaces the saved sign-in.
  if (temp) session = temp;
  else try { session = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { session = null; }
  const listeners = new Set();
  let es = null;
  // Same GET already on its way → share it; recently fetched catalogue data → answer instantly (api.cached).
  const inflight = new Map();
  const memo = new Map(); // path -> { at, data }
  const opened = new Set(); // saved copies are used once, when the app opens
  // Last good answer of the main read-only screens, kept on the phone: shown when the network is down.
  const OFFLINE_OK = /^\/api\/(home|meta|stores|verticals|customer\/(orders|addresses|favorites|loyalty)|courier\/(me|orders|earnings)|merchant\/(store|orders))/;
  const okKey = (p) => `tw_off_${portal}_${session?.user?.id || 0}_${p}`;
  const keepGood = (p, data) => { if (!OFFLINE_OK.test(p)) return; try { localStorage.setItem(okKey(p), JSON.stringify(data)); } catch { /* full: skip */ } };
  const lastGood = (p) => { if (!OFFLINE_OK.test(p)) return null; try { return JSON.parse(localStorage.getItem(okKey(p)) || 'null'); } catch { return null; } };

  const api = {
    get token() { return session?.token || null; },
    get user() { return session?.user || null; },
    setSession(s) {
      if ((s?.token || null) !== (session?.token || null)) memo.clear(); // a different person: forget their data
      session = s;
      if (temp) { if (!s) try { sessionStorage.removeItem(`tw_${portal}_viewas`); } catch { /* storage off */ } }
      else try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
      api.reconnect();
    },
    logout() { api.setSession(null); location.hash = '#/login'; },
    onReauth: null,
    async request(method, path, body, retried = false, { idem = null } = {}) {
      let res;
      // Weak networks: give up on a hung request (so the app can retry or fall back) and retry reads a couple of times.
      const tries = method === 'GET' ? 3 : 1;
      for (let i = 0; i < tries; i++) {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), method === 'GET' ? 15000 : 45000);
        try {
          res = await fetch(path, {
            method, signal: ctl.signal,
            headers: { 'Content-Type': 'application/json', ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}), ...(idem ? { 'Idempotency-Key': idem } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          break;
        } catch {
          res = null;
          if (i < tries - 1 && navigator.onLine !== false) await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
        } finally { clearTimeout(t); }
      }
      if (!res) {
        if (method === 'GET') { const saved = lastGood(path); if (saved) { window.dispatchEvent(new CustomEvent('tw:stale')); return saved; } }
        const e = new Error(navigator.onLine === false ? 'ما في إنترنت حالياً — تحقق من الشبكة' : 'تعذر الاتصال بالخادم، تحقق من الإنترنت');
        e.network = true;
        throw e;
      }
      let data = {};
      try { data = await res.json(); } catch { /* non-JSON */ }
      if (res.status === 401 && session) {
        api.setSession(null);
        if (data.details?.code === 'OTHER_DEVICE') { try { sessionStorage.setItem('tw_signed_out_msg', data.error); } catch { /* storage off */ } }
        location.hash = '#/login';
      }
      // Sensitive admin actions: ask the user to confirm identity, then retry once.
      if (res.status === 403 && data.details?.code === 'REAUTH_REQUIRED' && api.onReauth && !retried) {
        if (await api.onReauth()) return api.request(method, path, body, true);
      }
      if ((res.status === 403 && data.details?.code === 'FRAUD_BLOCKED') || data?.user?.fraudBlocked) blockedBanner(portal, data.error || '⛔ حسابك موقوف بسبب محاولات متكررة لاستخدام إيصالات أو أرقام تحويل مكررة أو مزيفة. تواصل مع الإدارة لمراجعة حالتك.');
      if (!res.ok) { const e = new Error(data.error || `خطأ ${res.status}`); e.status = res.status; e.details = data.details; e.en = data.errorEn; throw e; }
      if (method === 'GET') keepGood(path, data);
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
    post: (p, b = {}, opts = {}) => { if (!p.startsWith('/api/stats/')) memo.clear(); return api.request('POST', p, b, false, opts); },
    /**
     * Placing an order on a weak network: one key per attempt, so retries can never create a second order. If the
     * network is down it waits and resends by itself (up to ~10 minutes), calling onWait(msg) to tell the user.
     */
    async postReliably(p, b = {}, { onWait } = {}) {
      const idem = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
      for (let i = 0; ; i++) {
        try { return await api.post(p, b, { idem }); } catch (e) {
          if (!e.network || i >= 40) throw e;
          onWait?.(navigator.onLine === false ? 'النت قاطع — طلبك محفوظ وبنرسله تلقائياً أول ما يرجع' : 'الشبكة ضعيفة — بنحاول نرسل طلبك تاني…');
          await new Promise((r) => { const t = setTimeout(r, 15000); window.addEventListener('online', () => { clearTimeout(t); setTimeout(r, 1500); }, { once: true }); });
        }
      }
    },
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
      // EventSource retries by itself; once the server refuses it for good (e.g. signed in on another phone), ask once so the 401 handler signs this device out.
      es.onerror = () => { if (es?.readyState === 2 && session?.token) api.request('GET', '/api/me').catch(() => {}); };
    },
  };
  return api;
}

export const publicApi = createApi('public');
