// Stand-in for Telegram Serverless's `sdk` module, for local tests only: a fake Bot API that
// records calls, in-memory cache/kv, a routable fake fetch, and a task queue that just records.
const M = (globalThis.__mock ||= { calls: [], enqueued: [], fetchRoutes: [], apiImpl: {} });

class BotApiError extends Error { constructor(method, code, description) { super(description); this.method = method; this.code = code; this.description = description; } }
export { BotApiError };

export const api = new Proxy({}, {
  get(_, method) {
    return async (params = {}) => {
      M.calls.push({ method, params });
      const impl = M.apiImpl[method];
      if (impl) return impl(params);
      if (method === 'sendMessage') return { message_id: 1000 + M.calls.length, chat: { id: params.chat_id } };
      return true;
    };
  },
});

function store() {
  const m = new Map();
  const live = (k) => { const v = m.get(k); if (!v) return null; if (v.exp && v.exp < Date.now()) { m.delete(k); return null; } return v; };
  return {
    _m: m,
    async get(k) { return live(k)?.val ?? null; },
    async getMany(ks) { return ks.map((k) => live(k)?.val ?? null); },
    async set(k, val, o = {}) { if (JSON.stringify(val).length > 65536) { const e = new Error('LIMIT_EXCEEDED'); e.type = 'LIMIT_EXCEEDED'; throw e; } m.set(k, { val: JSON.parse(JSON.stringify(val)), exp: o.ttl ? Date.now() + o.ttl * 1000 : 0 }); return true; },
    async add(k, val, o = {}) { if (live(k)) return false; return this.set(k, val, o); },
    async delete(k) { return m.delete(k); },
    async incr(k, d = 1, o = {}) { const v = live(k); const n = (v ? v.val : 0) + d; await this.set(k, n, v ? {} : o); return n; },
  };
}
export const cache = store();
export const kv = store();

export const tasks = {
  async enqueue(name, input = {}, opts = {}) { M.enqueued.push({ name, input, opts }); },
};

export async function fetch(url, init = {}) {
  M.calls.push({ method: 'FETCH', params: { url, init } });
  for (const [re, fn] of M.fetchRoutes) {
    if (re.test(url)) {
      const r = await fn(url, init);
      const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      return { status: r.status ?? 200, ok: (r.status ?? 200) < 300, url: r.url ?? url, json: async () => JSON.parse(body), text: async () => body };
    }
  }
  return { status: 404, ok: false, url, json: async () => ({}), text: async () => '' };
}
fetch.body = {
  json: (o) => ({ kind: 'json', o }),
  form: (o) => ({ kind: 'form', o }),
  text: (t) => ({ kind: 'text', t }),
};
