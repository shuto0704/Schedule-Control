// E2E用: supabase-js の最小モック(localStorageに保存)。実際のRLSの代わりに、主要な権限だけ簡易的に再現する。
const KEY = 'mockdb';
const load = () => JSON.parse(localStorage.getItem(KEY) || 'null') || { users: [], profiles: [], staff_private: [], shifts: [], availability: [], requirements: [], seq: 1 };
const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
const uuid = () => crypto.randomUUID();
const meId = () => localStorage.getItem('mocksession');
const who = (db) => db.profiles.find((p) => p.id === meId());
const isAdmin = (db) => { const p = who(db); return !!p && p.role === 'admin' && p.active; };
const isMember = (db) => { const p = who(db); return !!p && p.active; };
const RLS = { code: '42501', message: 'new row violates row-level security policy' };

class Q {
  constructor(t) { this.t = t; this.op = 'select'; this.f = []; this.ord = []; this.rng = null; this.one = null; this.payload = null; this.opts = {}; this.ret = false; }
  select() { if (this.op !== 'select') this.ret = true; return this; }
  insert(r) { this.op = 'insert'; this.payload = r; return this; }
  update(v) { this.op = 'update'; this.payload = v; return this; }
  upsert(r, o) { this.op = 'upsert'; this.payload = r; this.opts = o || {}; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  gte(c, v) { this.f.push((r) => r[c] >= v); return this; }
  lte(c, v) { this.f.push((r) => r[c] <= v); return this; }
  in(c, a) { this.f.push((r) => a.includes(r[c])); return this; }
  order(c) { this.ord.push(c); return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  single() { this.one = 'single'; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  then(res, rej) { return Promise.resolve(this.exec()).then(res, rej); }

  visible(db, rows) {
    const t = this.t;
    if (t === 'shifts') return isAdmin(db) ? rows : isMember(db) ? rows.filter((r) => r.published) : [];
    if (t === 'availability') return isAdmin(db) ? rows : isMember(db) ? rows.filter((r) => r.user_id === meId()) : [];
    if (t === 'staff_private') return isAdmin(db) ? rows : [];
    if (t === 'requirements') return isMember(db) ? rows : [];
    if (t === 'profiles') return isMember(db) ? rows : rows.filter((r) => r.id === meId());
    return rows;
  }
  exec() {
    const db = load(); const t = this.t;
    if (!this.t || !db[t]) return { data: null, error: { message: 'no such table ' + t } };
    const match = (r) => this.f.every((fn) => fn(r));
    let out;
    if (this.op === 'select') {
      out = this.visible(db, db[t]).filter(match);
    } else {
      const admin = isAdmin(db);
      const ownAv = t === 'availability' && isMember(db);
      if (!admin && !ownAv) return { data: null, error: RLS };
      if (this.op === 'insert' || this.op === 'upsert') {
        const rows = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((r) => ({ ...r }));
        out = [];
        for (const r of rows) {
          if (t === 'availability' && !admin && r.user_id !== meId()) return { data: null, error: RLS };
          if (t === 'availability') {
            const i = db[t].findIndex((x) => x.user_id === r.user_id && x.date === r.date);
            if (i >= 0) db[t][i] = { ...db[t][i], ...r }; else db[t].push(r);
          } else {
            if (t === 'shifts') {
              if (db.shifts.some((x) => x.user_id === r.user_id && x.date === r.date && x.start_min < r.end_min && x.end_min > r.start_min))
                return { data: null, error: { code: '23P01', message: 'conflicting key value violates exclusion constraint "shifts_no_overlap"' } };
              r.published = !!r.published;
            }
            r.id = db.seq++; db[t].push(r);
          }
          out.push(r);
        }
      } else if (this.op === 'update') {
        out = db[t].filter(match);
        out.forEach((r) => Object.assign(r, this.payload));
      } else if (this.op === 'delete') {
        out = db[t].filter(match);
        db[t] = db[t].filter((r) => !match(r));
      }
      save(db);
      if (!this.ret) return { data: this.one ? null : null, error: null };
    }
    for (const c of [...this.ord].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0));
    if (this.rng) out = out.slice(this.rng[0], this.rng[1] + 1);
    if (this.one === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
    if (this.one === 'maybe') return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }
}

export function createClient() {
  return {
    from: (t) => new Q(t),
    async rpc(name, args) {
      const db = load();
      if (!isAdmin(db)) return { data: null, error: { code: '42501', message: '管理者のみ操作できます' } };
      if (name === 'replace_requirements') {
        db.requirements = args.items.map((x) => ({ ...x, id: db.seq++ }));
        save(db); return { data: null, error: null };
      }
      if (name === 'apply_auto_shifts') {
        if (args.p_replace) db.shifts = db.shifts.filter((s) => s.published || s.date < args.p_from || s.date > args.p_to);
        for (const x of args.items) db.shifts.push({ ...x, note: '', published: false, id: db.seq++ });
        save(db); return { data: args.items.length, error: null };
      }
      return { data: null, error: { message: 'unknown rpc' } };
    },
    auth: {
      async getSession() {
        const db = load(); const u = db.users.find((x) => x.id === meId());
        return { data: { session: u ? { user: { id: u.id, email: u.email } } : null } };
      },
      async signInWithPassword({ email, password }) {
        const u = load().users.find((x) => x.email === email && x.password === password);
        if (!u) return { data: null, error: { message: 'Invalid login credentials' } };
        localStorage.setItem('mocksession', u.id); return { data: {}, error: null };
      },
      async signUp({ email, password, options }) {
        const db = load();
        if (db.users.some((x) => x.email === email)) return { data: null, error: { message: 'User already registered' } };
        const id = uuid(); const first = db.profiles.length === 0;
        db.users.push({ id, email, password });
        db.profiles.push({ id, name: options?.data?.name || email.split('@')[0], role: first ? 'admin' : 'staff', in_shift: !first, active: first, created_at: new Date().toISOString() });
        db.staff_private.push({ user_id: id, email, hourly_wage: first ? 0 : 1100, max_hours_week: null });
        save(db); localStorage.setItem('mocksession', id);
        return { data: { user: { identities: [1] }, session: {} }, error: null };
      },
      async signOut() { localStorage.removeItem('mocksession'); return { error: null }; },
      async updateUser({ password }) {
        const db = load(); const u = db.users.find((x) => x.id === meId()); u.password = password; save(db); return { data: {}, error: null };
      },
      async resetPasswordForEmail() { return { data: {}, error: null }; },
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
    },
  };
}
