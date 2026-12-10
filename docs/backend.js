// Supabase接続層: 画面側からは api('/shifts?from=..&to=..') のように呼ぶだけで済むようにしている。
// 権限はすべてデータベース側(RLS)で守られているので、ここでの検証は入力の使いやすさのためのもの。
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import * as L from './logic.js';

export const configured = !SUPABASE_URL.includes('YOUR_PROJECT') && !SUPABASE_ANON_KEY.includes('YOUR_ANON');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;

/* ---------- エラー ---------- */
function fail(e) {
  const msg = e?.message || '';
  const err = (m) => Object.assign(new Error(m), { status: e?.status });
  if (/shifts_no_overlap/.test(msg)) throw err('同じ人の他のシフトと時間が重なっています');
  if (e?.code === '42501' || /row-level security|permission denied/i.test(msg)) throw err('この操作を行う権限がありません');
  if (e?.code === '23514') throw err('入力内容が正しくありません');
  if (/Invalid login credentials/i.test(msg)) throw err('メールアドレスまたはパスワードが違います');
  if (/Email not confirmed/i.test(msg)) throw err('メールアドレスの確認が完了していません。届いたメールのリンクを開いてください');
  if (/already registered/i.test(msg)) throw err('このメールアドレスは既に登録されています');
  if (/at least \d+ characters|weak/i.test(msg)) throw err('パスワードは8文字以上にしてください');
  if (/rate limit|too many/i.test(msg)) throw err('操作が多すぎます。しばらく待ってからお試しください');
  if (e?.status === 401 || /JWT/i.test(msg)) throw Object.assign(new Error('ログインの有効期限が切れました。もう一度ログインしてください'), { status: 401 });
  if (/Failed to fetch|NetworkError/i.test(msg)) throw err('サーバーに接続できません。通信環境を確認してください');
  throw err(msg || 'エラーが発生しました');
}
const ok = ({ data, error }) => { if (error) fail(error); return data; };
const bad = (m) => new Error(m);

// Supabaseは1回の取得が1000行までなので、ページ分割して全件取る
async function fetchAll(make) {
  const out = [];
  for (let i = 0; ; i += 1000) {
    const data = ok(await make().range(i, i + 999));
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

/* ---------- 入力検証 ---------- */
function checkRange(from, to, maxDays = 100) {
  if (!L.isDate(from) || !L.isDate(to)) throw bad('日付の形式が正しくありません');
  if (to < from) throw bad('終了日が開始日より前です');
  if (L.daysBetween(from, to) > maxDays) throw bad(`期間は${maxDays}日以内で指定してください`);
}
const int = (v) => (Number.isInteger(v) ? v : NaN);
function checkTimes(s, e) {
  if (!(s >= 0 && e <= L.MAX_MIN && s < e && s % 5 === 0 && e % 5 === 0)) throw bad('時間の指定が正しくありません(開始 < 終了、30:00まで)');
}
const text = (v, max = 100) => String(v ?? '').trim().slice(0, max);

/* ---------- ログイン状態 ---------- */
let me = null;
let recoveryPending = false;
let reqCache = null;
if (sb) sb.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') recoveryPending = true; });
export const consumeRecovery = () => { const r = recoveryPending; recoveryPending = false; return r; };

async function loadMe() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { me = null; return null; }
  const p = ok(await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle());
  if (!p) { me = null; return null; }
  me = { id: p.id, name: p.name, role: p.role, active: p.active, in_shift: p.in_shift, email: session.user.email };
  return me;
}
const isAdmin = () => me?.role === 'admin' && me?.active;
const needAdmin = () => { if (!isAdmin()) throw Object.assign(bad('管理者のみ操作できます'), { status: 403 }); };
const redirectTo = () => location.origin + location.pathname;

async function loadRequirements() {
  if (!reqCache) reqCache = ok(await sb.from('requirements').select('*').order('weekday').order('start_min'));
  return reqCache;
}

async function loadUsersFull() {
  const [ps, pr] = await Promise.all([
    sb.from('profiles').select('*').order('created_at'),
    sb.from('staff_private').select('*'),
  ]);
  const priv = new Map(ok(pr).map((x) => [x.user_id, x]));
  return ok(ps).map((p) => {
    const x = priv.get(p.id) || {};
    return { id: p.id, name: p.name, role: p.role, in_shift: p.in_shift, active: p.active, email: x.email || '', hourly_wage: x.hourly_wage ?? 0, max_hours_week: x.max_hours_week ?? null };
  });
}

/* ---------- ルーティング ---------- */
const routes = [];
const route = (method, re, fn) => routes.push([method, re, fn]);

export async function api(path, { method = 'GET', body } = {}) {
  if (!configured) throw bad('Supabaseの設定(config.js)がまだ済んでいません');
  const [p, qs] = path.split('?');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  for (const [m, re, fn] of routes) {
    if (m !== method) continue;
    const mt = re.exec(p);
    if (mt) return fn({ q, body: body || {}, params: mt.slice(1) });
  }
  throw bad('未対応の操作です');
}

/* ----- 認証 ----- */
route('GET', /^\/me$/, async () => ({ user: await loadMe() }));

route('POST', /^\/login$/, async ({ body }) => {
  const { error } = await sb.auth.signInWithPassword({ email: text(body.email, 200), password: String(body.password ?? '') });
  if (error) fail(error);
  const user = await loadMe();
  if (!user) throw bad('プロフィールが見つかりません。管理者にお問い合わせください');
  return { user };
});

route('POST', /^\/register$/, async ({ body }) => {
  const name = text(body.name, 50), email = text(body.email, 200), password = String(body.password ?? '');
  if (!name) throw bad('名前を入力してください');
  if (password.length < 8) throw bad('パスワードは8文字以上にしてください');
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name }, emailRedirectTo: redirectTo() } });
  if (error) fail(error);
  if (data.user && data.user.identities && data.user.identities.length === 0) throw bad('このメールアドレスは既に登録されています');
  if (data.session) return { user: await loadMe(), needsConfirm: false };
  return { user: null, needsConfirm: true };
});

route('POST', /^\/logout$/, async () => { await sb.auth.signOut(); me = null; reqCache = null; return { ok: true }; });

route('POST', /^\/password$/, async ({ body }) => {
  if (String(body.next ?? '').length < 8) throw bad('新しいパスワードは8文字以上にしてください');
  const { error: e1 } = await sb.auth.signInWithPassword({ email: me.email, password: String(body.current ?? '') });
  if (e1) throw bad('現在のパスワードが違います');
  ok(await sb.auth.updateUser({ password: body.next }));
  return { ok: true };
});

route('POST', /^\/reset$/, async ({ body }) => {
  const email = text(body.email, 200);
  if (!email) throw bad('メールアドレスを入力してください');
  ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: redirectTo() }));
  return { ok: true };
});

route('POST', /^\/newpassword$/, async ({ body }) => {
  if (String(body.next ?? '').length < 8) throw bad('パスワードは8文字以上にしてください');
  ok(await sb.auth.updateUser({ password: body.next }));
  return { ok: true };
});

/* ----- スタッフ ----- */
route('GET', /^\/users$/, async () => {
  if (isAdmin()) return { users: await loadUsersFull() };
  const ps = ok(await sb.from('profiles').select('id,name,in_shift,active').order('created_at'));
  return { users: ps.filter((u) => u.active && u.in_shift) };
});

route('PUT', /^\/users\/([0-9a-f-]+)$/, async ({ params, body }) => {
  needAdmin();
  const id = params[0];
  const name = text(body.name, 50);
  const wage = int(body.hourly_wage);
  const max = body.max_hours_week === null || body.max_hours_week === '' || body.max_hours_week === undefined ? null : Number(body.max_hours_week);
  const role = body.role === 'admin' ? 'admin' : 'staff';
  const active = body.active !== false;
  if (!name) throw bad('名前を入力してください');
  if (!(wage >= 0 && wage <= 100000)) throw bad('時給は0〜100000の整数で入力してください');
  if (max !== null && !(max > 0 && max <= 168)) throw bad('週の上限時間が正しくありません');
  if (id === me.id && (!active || role !== 'admin')) throw bad('自分自身を無効化・権限変更することはできません');
  ok(await sb.from('profiles').update({ name, role, in_shift: !!body.in_shift, active }).eq('id', id));
  ok(await sb.from('staff_private').update({ hourly_wage: wage, max_hours_week: max }).eq('user_id', id));
  return { ok: true };
});

/* ----- シフト ----- */
route('GET', /^\/shifts$/, async ({ q }) => {
  checkRange(q.from, q.to);
  const shifts = await fetchAll(() => {
    let b = sb.from('shifts').select('*').gte('date', q.from).lte('date', q.to).order('date').order('start_min').order('id');
    if (!isAdmin()) b = b.eq('published', true);
    return b;
  });
  return { shifts };
});

function shiftRow(b) {
  const row = { user_id: b.user_id, date: b.date, start_min: int(b.start_min), end_min: int(b.end_min), note: text(b.note, 100) };
  if (!L.isDate(row.date)) throw bad('日付が正しくありません');
  checkTimes(row.start_min, row.end_min);
  const len = row.end_min - row.start_min;
  row.break_min = b.break_min === undefined || b.break_min === null || b.break_min === '' ? L.defaultBreak(len) : int(Number(b.break_min));
  if (!(row.break_min >= 0 && row.break_min < len)) throw bad('休憩時間が正しくありません');
  return row;
}

route('POST', /^\/shifts$/, async ({ body }) => {
  needAdmin();
  const row = { ...shiftRow(body), published: !!body.published };
  const d = ok(await sb.from('shifts').insert(row).select('id').single());
  return { id: d.id };
});

route('POST', /^\/shifts\/publish$/, async ({ body }) => {
  needAdmin();
  checkRange(body.from, body.to, 400);
  const published = body.published !== false;
  const d = ok(await sb.from('shifts').update({ published }).gte('date', body.from).lte('date', body.to).eq('published', !published).select('id'));
  return { changed: d.length };
});

route('POST', /^\/shifts\/auto$/, async ({ body }) => {
  needAdmin();
  const { from, to } = body;
  checkRange(from, to, 62);
  const replace = body.mode === 'replace';
  const users = await loadUsersFull();
  const staff = users.filter((u) => u.active && u.in_shift).map((u) => ({ id: u.id, max_hours_week: u.max_hours_week }));
  const [reqs, all, availability] = await Promise.all([
    loadRequirements(),
    fetchAll(() => sb.from('shifts').select('*').gte('date', L.weekStart(from)).lte('date', L.dateAdd(L.weekStart(to), 6)).order('id')),
    fetchAll(() => sb.from('availability').select('*').gte('date', from).lte('date', to).order('user_id').order('date')),
  ]);
  const shifts = replace ? all.filter((s) => s.published || s.date < from || s.date > to) : all;
  const { items, unfilled } = L.generateShifts({ from, to, includeUnsubmitted: !!body.includeUnsubmitted, staff, reqs, shifts, availability });
  const created = ok(await sb.rpc('apply_auto_shifts', { p_from: from, p_to: to, p_replace: replace, items }));
  return { created, unfilled };
});

route('PUT', /^\/shifts\/(\d+)$/, async ({ params, body }) => {
  needAdmin();
  ok(await sb.from('shifts').update(shiftRow(body)).eq('id', Number(params[0])));
  return { ok: true };
});

route('DELETE', /^\/shifts\/(\d+)$/, async ({ params }) => {
  needAdmin();
  ok(await sb.from('shifts').delete().eq('id', Number(params[0])));
  return { ok: true };
});

/* ----- 希望シフト ----- */
route('GET', /^\/availability$/, async ({ q }) => {
  checkRange(q.from, q.to);
  const rows = await fetchAll(() => {
    let b = sb.from('availability').select('*').gte('date', q.from).lte('date', q.to).order('user_id').order('date');
    if (!isAdmin()) b = b.eq('user_id', me.id);
    return b;
  });
  return { availability: rows };
});

route('PUT', /^\/availability$/, async ({ body }) => {
  const uid = isAdmin() && body.user_id ? body.user_id : me.id;
  const entries = body.entries;
  if (!Array.isArray(entries) || entries.length > 400) throw bad('入力内容が正しくありません');
  const del = [], up = [];
  for (const e of entries) {
    if (!L.isDate(e.date)) throw bad('日付が正しくありません');
    if (!e.status || e.status === 'none') { del.push(e.date); continue; }
    if (!['ok', 'ng', 'time'].includes(e.status)) throw bad('状態が正しくありません');
    let s = null, en = null;
    if (e.status === 'time') { s = int(e.start_min); en = int(e.end_min); checkTimes(s, en); }
    up.push({ user_id: uid, date: e.date, status: e.status, start_min: s, end_min: en, note: text(e.note, 100) });
  }
  if (up.length) ok(await sb.from('availability').upsert(up, { onConflict: 'user_id,date' }));
  if (del.length) ok(await sb.from('availability').delete().eq('user_id', uid).in('date', del));
  return { ok: true };
});

/* ----- 必要人数・不足チェック ----- */
route('GET', /^\/requirements$/, async () => ({ requirements: await loadRequirements() }));

route('PUT', /^\/requirements$/, async ({ body }) => {
  needAdmin();
  const list = body.requirements;
  if (!Array.isArray(list) || list.length > 200) throw bad('入力内容が正しくありません');
  const items = list.map((r) => {
    const x = { weekday: int(r.weekday), start_min: int(r.start_min), end_min: int(r.end_min), headcount: int(r.headcount) };
    if (!(x.weekday >= 0 && x.weekday <= 6)) throw bad('曜日が正しくありません');
    checkTimes(x.start_min, x.end_min);
    if (!(x.headcount >= 1 && x.headcount <= 99)) throw bad('必要人数は1〜99で入力してください');
    return x;
  });
  ok(await sb.rpc('replace_requirements', { items }));
  reqCache = null;
  return { ok: true };
});

route('GET', /^\/coverage$/, async ({ q }) => {
  needAdmin();
  checkRange(q.from, q.to);
  const [reqs, shifts] = await Promise.all([
    loadRequirements(),
    fetchAll(() => sb.from('shifts').select('*').gte('date', q.from).lte('date', q.to).order('id')),
  ]);
  return { coverage: L.coverage(q.from, q.to, reqs, shifts) };
});

/* ----- 集計 ----- */
route('GET', /^\/summary$/, async ({ q }) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month || '')) throw bad('月の形式が正しくありません');
  const { from, to } = L.monthRange(q.month);
  const shifts = await fetchAll(() => sb.from('shifts').select('*').gte('date', from).lte('date', to).order('id'));
  if (isAdmin()) {
    const users = (await loadUsersFull()).filter((u) => u.role === 'staff' || u.in_shift);
    return { ...L.summarize(q.month, users, shifts), from, to };
  }
  const mine = shifts.filter((s) => s.user_id === me.id);
  const s = L.summarize(q.month, [{ id: me.id, name: me.name, active: true }], mine);
  // スタッフには時給・人件費を見せない
  s.rows = s.rows.map(({ cost, hourly_wage, ...rest }) => rest);
  return { ...s, from, to };
});
