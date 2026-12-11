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
// me: 「いま選んでいる場所」での自分(権限・承認状態)。どの場所にも属していなければ workspace が null
// workspaces: 参加している場所の一覧
let me = null;
let workspaces = [];
let wsId = null;
let recoveryPending = false;
let reqCache = null;
const WS_KEY = 'shift.workspace';
const getStored = () => { try { return localStorage.getItem(WS_KEY); } catch { return null; } };
const setStored = (v) => { try { v ? localStorage.setItem(WS_KEY, v) : localStorage.removeItem(WS_KEY); } catch { /* 保存できなくても動く */ } };
if (sb) sb.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') recoveryPending = true; });
export const consumeRecovery = () => { const r = recoveryPending; recoveryPending = false; return r; };

// 参加中の場所と自分の立場を読み込む。pick を渡すとその場所に切り替える
async function loadMe(pick) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { me = null; workspaces = []; wsId = null; return null; }
  const uid = session.user.id;
  const prof = ok(await sb.from('profiles').select('*').eq('id', uid).maybeSingle());
  if (!prof) { me = null; workspaces = []; wsId = null; return null; }
  const mem = ok(await sb.from('members').select('*').eq('user_id', uid).order('created_at'));
  const names = new Map(ok(await sb.from('workspaces').select('id,name')).map((w) => [w.id, w.name]));
  workspaces = mem.map((m) => ({ id: m.workspace_id, name: names.get(m.workspace_id) || '(名称不明)', role: m.role, active: m.active }));
  const want = pick || wsId || getStored();
  const cur = mem.find((m) => m.workspace_id === want) || mem.find((m) => m.active) || mem[0] || null;
  reqCache = null;
  if (!cur) {
    wsId = null; setStored(null);
    me = { id: uid, name: prof.name, role: 'staff', active: false, in_shift: false, email: session.user.email, workspace: null, workspaces };
    return me;
  }
  wsId = cur.workspace_id; setStored(wsId);
  me = { id: uid, name: cur.name || prof.name, role: cur.role, active: cur.active, in_shift: cur.in_shift, email: session.user.email,
    workspace: { id: wsId, name: names.get(wsId) || '', code: null }, workspaces };
  if (isAdmin()) {
    const c = ok(await sb.from('workspace_codes').select('code').eq('workspace_id', wsId).maybeSingle());
    me.workspace.code = c?.code ?? null;
  }
  return me;
}
const isAdmin = () => me?.role === 'admin' && me?.active && !!wsId;
const needAdmin = () => { if (!isAdmin()) throw Object.assign(bad('管理者のみ操作できます'), { status: 403 }); };
const needWs = () => { if (!wsId) throw Object.assign(bad('場所が選ばれていません'), { status: 400 }); };
const redirectTo = () => location.origin + location.pathname;

async function loadRequirements() {
  if (!reqCache) reqCache = ok(await sb.from('requirements').select('*').eq('workspace_id', wsId).order('weekday').order('start_min'));
  return reqCache;
}

async function loadUsersFull() {
  const [ps, pr] = await Promise.all([
    sb.from('members').select('*').eq('workspace_id', wsId).order('created_at'),
    sb.from('member_private').select('*').eq('workspace_id', wsId),
  ]);
  const priv = new Map(ok(pr).map((x) => [x.user_id, x]));
  return ok(ps).map((p) => {
    const x = priv.get(p.user_id) || {};
    return { id: p.user_id, name: p.name, role: p.role, in_shift: p.in_shift, active: p.active, has_account: p.has_account !== false, email: x.email || '', hourly_wage: x.hourly_wage ?? 0, max_hours_week: x.max_hours_week ?? null };
  });
}

/* ---------- ルーティング ---------- */
const routes = [];
const NO_WS = /^\/(me|login|register|logout|password|reset|newpassword|workspaces(\/.*)?)$/; // 場所を選んでいなくても使えるAPI
const route = (method, re, fn) => routes.push([method, re, fn]);

export async function api(path, { method = 'GET', body } = {}) {
  if (!configured) throw bad('Supabaseの設定(config.js)がまだ済んでいません');
  const [p, qs] = path.split('?');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  for (const [m, re, fn] of routes) {
    if (m !== method) continue;
    const mt = re.exec(p);
    if (mt) {
      if (!NO_WS.test(p)) needWs();
      return fn({ q, body: body || {}, params: mt.slice(1) });
    }
  }
  throw bad('未対応の操作です');
}

/* ----- 認証 ----- */
route('GET', /^\/me$/, async () => { const user = await loadMe(); return { user, workspaces }; });

route('POST', /^\/login$/, async ({ body }) => {
  const { error } = await sb.auth.signInWithPassword({ email: text(body.email, 200), password: String(body.password ?? '') });
  if (error) fail(error);
  const user = await loadMe();
  if (!user) throw bad('プロフィールが見つかりません。もう一度登録してください');
  return { user, workspaces };
});

route('POST', /^\/register$/, async ({ body }) => {
  const name = text(body.name, 50), email = text(body.email, 200), password = String(body.password ?? '');
  if (!name) throw bad('名前を入力してください');
  if (password.length < 8) throw bad('パスワードは8文字以上にしてください');
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name }, emailRedirectTo: redirectTo() } });
  if (error) fail(error);
  if (data.user && data.user.identities && data.user.identities.length === 0) throw bad('このメールアドレスは既に登録されています');
  if (data.session) return { user: await loadMe(), workspaces, needsConfirm: false };
  return { user: null, needsConfirm: true };
});

route('POST', /^\/logout$/, async () => { await sb.auth.signOut(); me = null; workspaces = []; wsId = null; reqCache = null; return { ok: true }; });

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

/* ----- 場所(複数の場所を1つのアカウントで使い分ける) ----- */
route('POST', /^\/workspaces$/, async ({ body }) => {
  const name = text(body.name, 50);
  if (!name) throw bad('場所の名前を入力してください');
  const id = ok(await sb.rpc('create_workspace', { p_name: name }));
  return { user: await loadMe(id), workspaces };
});

route('POST', /^\/workspaces\/join$/, async ({ body }) => {
  const code = String(body.code ?? '').trim();
  if (code.replace(/[^A-Za-z0-9]/g, '').length < 6) throw bad('招待コードを入力してください');
  const id = ok(await sb.rpc('join_workspace', { p_code: code }));
  if (!id) throw bad('招待コードが正しくありません');
  return { user: await loadMe(id), workspaces };
});

route('POST', /^\/workspaces\/switch$/, async ({ body }) => {
  const id = String(body.id ?? '');
  if (!workspaces.some((w) => w.id === id)) throw bad('その場所には参加していません');
  return { user: await loadMe(id), workspaces };
});

route('PUT', /^\/workspaces\/current$/, async ({ body }) => {
  needWs(); needAdmin();
  const name = text(body.name, 50);
  if (!name) throw bad('場所の名前を入力してください');
  ok(await sb.from('workspaces').update({ name }).eq('id', wsId));
  return { user: await loadMe(wsId), workspaces };
});

route('POST', /^\/workspaces\/current\/code$/, async () => {
  needWs(); needAdmin();
  const code = ok(await sb.rpc('rotate_workspace_code', { p_ws: wsId }));
  return { code };
});

/* ----- スタッフ ----- */
route('GET', /^\/users$/, async () => {
  if (isAdmin()) return { users: await loadUsersFull() };
  const ps = ok(await sb.from('members').select('user_id,name,in_shift,active').eq('workspace_id', wsId).order('created_at'));
  return { users: ps.filter((u) => u.active && u.in_shift).map((u) => ({ id: u.user_id, name: u.name, in_shift: u.in_shift, active: u.active })) };
});

// 名前だけのスタッフ(アカウント・メールなし)を追加。希望シフトは管理者が代理で入力する
route('POST', /^\/guests$/, async ({ body }) => {
  needAdmin();
  const name = text(body.name, 50);
  const wage = body.hourly_wage === undefined || body.hourly_wage === '' ? 1100 : int(body.hourly_wage);
  const max = body.max_hours_week === null || body.max_hours_week === '' || body.max_hours_week === undefined ? null : Number(body.max_hours_week);
  if (!name) throw bad('名前を入力してください');
  if (!(wage >= 0 && wage <= 100000)) throw bad('時給は0〜100000の整数で入力してください');
  if (max !== null && !(max > 0 && max <= 168)) throw bad('週の上限時間が正しくありません');
  const id = ok(await sb.rpc('add_guest_member', { p_ws: wsId, p_name: name, p_wage: wage, p_max: max }));
  return { id };
});

route('DELETE', /^\/users\/([0-9a-f-]+)$/, async ({ params }) => {
  needAdmin();
  ok(await sb.rpc('delete_guest_member', { p_ws: wsId, p_user: params[0] }));
  return { ok: true };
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
  ok(await sb.from('members').update({ name, role, in_shift: !!body.in_shift, active }).eq('workspace_id', wsId).eq('user_id', id));
  ok(await sb.from('member_private').update({ hourly_wage: wage, max_hours_week: max }).eq('workspace_id', wsId).eq('user_id', id));
  return { ok: true };
});

/* ----- シフト ----- */
route('GET', /^\/shifts$/, async ({ q }) => {
  checkRange(q.from, q.to);
  const shifts = await fetchAll(() => {
    let b = sb.from('shifts').select('*').eq('workspace_id', wsId).gte('date', q.from).lte('date', q.to).order('date').order('start_min').order('id');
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
  const row = { ...shiftRow(body), workspace_id: wsId, published: !!body.published };
  const d = ok(await sb.from('shifts').insert(row).select('id').single());
  return { id: d.id };
});

route('POST', /^\/shifts\/publish$/, async ({ body }) => {
  needAdmin();
  checkRange(body.from, body.to, 400);
  const published = body.published !== false;
  const d = ok(await sb.from('shifts').update({ published }).eq('workspace_id', wsId).gte('date', body.from).lte('date', body.to).eq('published', !published).select('id'));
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
    fetchAll(() => sb.from('shifts').select('*').eq('workspace_id', wsId).gte('date', L.weekStart(from)).lte('date', L.dateAdd(L.weekStart(to), 6)).order('id')),
    fetchAll(() => sb.from('availability').select('*').eq('workspace_id', wsId).gte('date', from).lte('date', to).order('user_id').order('date')),
  ]);
  const shifts = replace ? all.filter((s) => s.published || s.date < from || s.date > to) : all;
  const { items, unfilled } = L.generateShifts({ from, to, includeUnsubmitted: !!body.includeUnsubmitted, staff, reqs, shifts, availability });
  const created = ok(await sb.rpc('apply_auto_shifts', { p_ws: wsId, p_from: from, p_to: to, p_replace: replace, items }));
  return { created, unfilled };
});

route('PUT', /^\/shifts\/(\d+)$/, async ({ params, body }) => {
  needAdmin();
  ok(await sb.from('shifts').update(shiftRow(body)).eq('workspace_id', wsId).eq('id', Number(params[0])));
  return { ok: true };
});

route('DELETE', /^\/shifts\/(\d+)$/, async ({ params }) => {
  needAdmin();
  ok(await sb.from('shifts').delete().eq('workspace_id', wsId).eq('id', Number(params[0])));
  return { ok: true };
});

/* ----- 希望シフト ----- */
route('GET', /^\/availability$/, async ({ q }) => {
  checkRange(q.from, q.to);
  const rows = await fetchAll(() => {
    let b = sb.from('availability').select('*').eq('workspace_id', wsId).gte('date', q.from).lte('date', q.to).order('user_id').order('date');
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
    up.push({ workspace_id: wsId, user_id: uid, date: e.date, status: e.status, start_min: s, end_min: en, note: text(e.note, 100) });
  }
  if (up.length) ok(await sb.from('availability').upsert(up, { onConflict: 'workspace_id,user_id,date' }));
  if (del.length) ok(await sb.from('availability').delete().eq('workspace_id', wsId).eq('user_id', uid).in('date', del));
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
  ok(await sb.rpc('replace_requirements', { p_ws: wsId, items }));
  reqCache = null;
  return { ok: true };
});

route('GET', /^\/coverage$/, async ({ q }) => {
  needAdmin();
  checkRange(q.from, q.to);
  const [reqs, shifts] = await Promise.all([
    loadRequirements(),
    fetchAll(() => sb.from('shifts').select('*').eq('workspace_id', wsId).gte('date', q.from).lte('date', q.to).order('id')),
  ]);
  return { coverage: L.coverage(q.from, q.to, reqs, shifts) };
});

/* ----- 集計 ----- */
route('GET', /^\/summary$/, async ({ q }) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month || '')) throw bad('月の形式が正しくありません');
  const { from, to } = L.monthRange(q.month);
  const shifts = await fetchAll(() => sb.from('shifts').select('*').eq('workspace_id', wsId).gte('date', from).lte('date', to).order('id'));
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
