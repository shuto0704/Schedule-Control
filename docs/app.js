/* シフト管理アプリ フロントエンド(ビルド不要のES Modules) */

/* ============ ユーティリティ ============ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const fmtMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const short = (m) => (m % 60 ? `${Math.floor(m / 60)}:${pad(m % 60)}` : `${Math.floor(m / 60)}`);
const defaultBreak = (len) => (len > 480 ? 60 : len > 360 ? 45 : 0); // 休憩の自動設定(サーバーと同じ規則)
const fmtHours = (m) => (m / 60).toFixed(m % 60 ? 1 : 0);
const yen = (n) => '¥' + Number(n).toLocaleString('ja-JP');

const dateAdd = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const wd = (s) => new Date(s + 'T00:00:00Z').getUTCDay();
const weekStart = (s) => dateAdd(s, -((wd(s) + 6) % 7));
const dateRange = (a, b) => { const o = []; for (let d = a; d <= b; d = dateAdd(d, 1)) o.push(d); return o; };
const todayStr = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 日本時間
const monthOf = (d) => d.slice(0, 7);
const monthRange = (ym) => ({ from: ym + '-01', to: dateAdd(dateAdd(ym + '-01', 40).slice(0, 8) + '01', -1) });
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`; };
const fmtDateJ = (d) => `${+d.slice(5, 7)}月${+d.slice(8)}日(${WD[wd(d)]})`;
const wdClass = (d) => (wd(d) === 0 ? 'sun' : wd(d) === 6 ? 'sat' : '');

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isErr ? 4500 : 2200);
}

function openModal(html) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  const ov = $('.overlay', root);
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeModal(); });
  $$('[data-close]', root).forEach((b) => b.addEventListener('click', closeModal));
  return $('.modal', root);
}
function closeModal() { $('#modal-root').innerHTML = ''; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

import { api as rawApi, configured, consumeRecovery } from './backend.js';
async function api(path, opts) {
  try { return await rawApi(path, opts); } catch (e) {
    if (e.status === 401 && state.me && path !== '/login') { state.me = null; render(); }
    throw e;
  }
}
// 失敗時にトーストを出すラッパー
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

const timeOpts = (val) => {
  const set = new Set(); for (let m = 0; m <= 1800; m += 30) set.add(m);
  if (val != null) set.add(val);
  return [...set].sort((a, b) => a - b).map((m) => `<option value="${m}"${m === val ? ' selected' : ''}>${fmtMin(m)}</option>`).join('');
};
const timeSelect = (cls, val) => `<select class="${cls}" aria-label="${cls === 's' ? '開始' : '終了'}時刻">${timeOpts(val)}</select>`;

/* ============ 状態 ============ */
const today = todayStr();
const state = {
  me: null, users: [], reqs: [],
  view: { mode: 'month', date: today },
  avMonth: monthOf(dateAdd(today, 7)), avTab: 'matrix', avUser: null,
  sumMonth: monthOf(today), sch: null, main: null,
};
const isAdmin = () => state.me?.role === 'admin';
const scheduleUsers = () => {
  const ids = new Set((state.sch?.shifts || []).map((s) => s.user_id));
  return state.users.filter((u) => (u.active && u.in_shift) || ids.has(u.id));
};

async function loadCommon() {
  const [u, r] = await Promise.all([api('/users'), api('/requirements')]);
  state.users = u.users; state.reqs = r.requirements;
}

/* ============ ルーティング・レイアウト ============ */
const PAGES_ADMIN = [['schedule', 'シフト表'], ['availability', '希望シフト'], ['requirements', '必要人数'], ['summary', '集計'], ['staff', 'スタッフ']];
const PAGES_STAFF = [['schedule', 'シフト表'], ['availability', '希望シフト提出'], ['summary', '勤務実績']];
const currentPage = () => {
  const p = (location.hash.replace(/^#\/?/, '') || 'schedule');
  const all = [...(isAdmin() ? PAGES_ADMIN : PAGES_STAFF).map((x) => x[0]), 'account'];
  return all.includes(p) ? p : 'schedule';
};

async function render() {
  if (!configured) return renderSetup();
  if (!state.me) return renderLogin();
  if (!state.me.workspace) return renderWorkspaceGate();
  if (!state.me.active) return renderPending();
  const page = currentPage();
  const tabs = (isAdmin() ? PAGES_ADMIN : PAGES_STAFF)
    .map(([k, label]) => `<a href="#/${k}" class="${page === k ? 'on' : ''}">${label}</a>`).join('');
  $('#app').innerHTML = `
    <header class="top"><div class="top-in">
      <span class="brand">🗓</span>
      <select id="ws-switch" class="ws-switch" aria-label="場所を切り替え">${wsOptions()}</select>
      <nav class="tabs" aria-label="メニュー">${tabs}</nav>
      <span class="spacer"></span>
      <a href="#/account" class="small ${page === 'account' ? 'sat' : 'muted'}" style="text-decoration:none">${esc(state.me.name)}${isAdmin() ? '(管理者)' : ''}</a>
      <button class="btn sm" id="logout">ログアウト</button>
    </div></header>
    <main id="main"><div class="muted">読み込み中…</div></main>`;
  $('#logout').onclick = logout;
  $('#ws-switch').onchange = onWsSwitch;
  const main = $('#main');
  state.main = main;
  try { await pages[page](main); } catch (e) { main.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', render);

/* ============ ログイン・新規登録 ============ */
function renderSetup() {
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-card"><h1>🗓 シフト管理</h1>
    <p>Supabaseの接続設定がまだ済んでいません。</p><p class="small muted"><code>docs/config.js</code> に Supabase の Project URL と anon キーを設定してください。手順はREADMEにあります。</p></div></div>`;
}

async function logout() {
  await api('/logout', { method: 'POST', body: {} }).catch(() => {});
  state.me = null; state.users = []; state.reqs = []; state.sch = null; render();
}

/* ============ 場所(サークル・バイト先など)の切り替え・作成・参加 ============ */
function wsOptions() {
  const cur = state.me.workspace?.id;
  const list = state.me.workspaces || [];
  return list.map((w) => `<option value="${esc(w.id)}"${w.id === cur ? ' selected' : ''}>${esc(w.name)}${w.active ? '' : '(承認待ち)'}</option>`).join('')
    + '<option value="__add">＋ 場所を追加・参加…</option>';
}

// 場所を切り替えると、画面のデータはすべてその場所のものに入れ替わる
async function switchWorkspace(id) {
  const r = await api('/workspaces/switch', { method: 'POST', body: { id } });
  await enterWorkspace(r.user);
}
async function enterWorkspace(user) {
  state.me = user; state.users = []; state.reqs = []; state.sch = null;
  state.avUser = null;
  if (user.workspace && user.active) await loadCommon();
  location.hash = '#/schedule';
  render();
}
async function onWsSwitch(e) {
  const v = e.target.value;
  if (v === '__add') { e.target.value = state.me.workspace.id; openAddWorkspaceModal(); return; }
  try { await switchWorkspace(v); } catch (err) { toast(err.message, true); }
}

// 「場所を作る」「招待コードで参加」の入力欄(全画面とモーダルの両方で使う)
function workspaceFormHtml() {
  return `<div class="card" style="margin-bottom:12px"><h3 style="margin-top:0">新しく場所を作る</h3>
      <p class="small muted">サークル・バイト先など、シフトを管理したい場所ごとに作ります。作った人がその場所の管理者になります。</p>
      <label class="field"><span>場所の名前(例: テニスサークル、○○カフェ)</span><input id="ws-new" maxlength="50"></label>
      <div class="err" id="ws-new-err"></div><button class="btn primary" id="ws-create">作成する</button></div>
    <div class="card"><h3 style="margin-top:0">招待コードで参加する</h3>
      <p class="small muted">管理者から教えてもらったコードを入力します。参加後、管理者が承認すると使えるようになります。</p>
      <label class="field"><span>招待コード</span><input id="ws-code" autocapitalize="characters" autocomplete="off" maxlength="30"></label>
      <div class="err" id="ws-join-err"></div><button class="btn" id="ws-join">参加する</button></div>`;
}
function bindWorkspaceForm(root) {
  $('#ws-create', root).onclick = async () => {
    const btn = $('#ws-create', root); btn.disabled = true; $('#ws-new-err', root).textContent = '';
    try { const r = await api('/workspaces', { method: 'POST', body: { name: $('#ws-new', root).value } }); closeModal(); toast('場所を作成しました'); await enterWorkspace(r.user); }
    catch (e) { $('#ws-new-err', root).textContent = e.message; }
    btn.disabled = false;
  };
  $('#ws-join', root).onclick = async () => {
    const btn = $('#ws-join', root); btn.disabled = true; $('#ws-join-err', root).textContent = '';
    try { const r = await api('/workspaces/join', { method: 'POST', body: { code: $('#ws-code', root).value } }); closeModal(); toast('参加しました。管理者の承認をお待ちください'); await enterWorkspace(r.user); }
    catch (e) { $('#ws-join-err', root).textContent = e.message; }
    btn.disabled = false;
  };
}
function renderWorkspaceGate() {
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-card" style="max-width:460px"><h1>🗓 ようこそ、${esc(state.me.name)}さん</h1>
    <p>まず、使う場所を選びます。場所は後からいくつでも追加でき、アカウントはそのままで切り替えられます。</p>
    ${workspaceFormHtml()}<button class="btn" id="lo">ログアウト</button></div></div>`;
  bindWorkspaceForm($('#app'));
  $('#lo').onclick = logout;
}
function openAddWorkspaceModal() {
  const modal = openModal(`<h2>場所を追加・参加</h2>${workspaceFormHtml()}<div class="foot"><button class="btn" data-close>閉じる</button></div>`);
  bindWorkspaceForm(modal);
}

function renderPending() {
  const ws = state.me.workspace;
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-card"><h1>🗓 承認待ちです</h1>
    <p>「${esc(ws.name)}」への参加を受け付けました。この場所の管理者が承認すると、シフトの確認や希望シフトの提出ができるようになります。</p>
    <p class="small muted">承認されたら、下のボタンで確認してください。</p>
    <button class="btn primary" id="reload">承認されたか確認する</button>
    ${state.me.workspaces.length > 1 ? `<label class="field" style="margin-top:12px"><span>他の場所に切り替える</span><select id="ws-switch" class="ws-switch">${wsOptions()}</select></label>` : ''}
    <button class="btn" id="add" style="margin-top:8px">別の場所を追加・参加する</button>
    <button class="btn" id="lo" style="margin-top:8px">ログアウト</button></div></div>`;
  $('#reload').onclick = async () => { const { user } = await api('/me'); await enterWorkspace(user); };
  if ($('#ws-switch')) $('#ws-switch').onchange = onWsSwitch;
  $('#add').onclick = openAddWorkspaceModal;
  $('#lo').onclick = logout;
}

function renderLogin(mode = 'login') {
  const reg = mode === 'register', rst = mode === 'reset';
  $('#app').innerHTML = `
    <div class="login-wrap"><form class="login-card" id="lf">
      <h1>🗓 シフト管理</h1>
      <div class="seg" style="margin:8px 0 14px"><button type="button" data-mode="login" class="${mode === 'login' ? 'on' : ''}">ログイン</button><button type="button" data-mode="register" class="${reg ? 'on' : ''}">新規登録</button></div>
      ${rst ? '<p class="muted small">登録したメールアドレスに、パスワード再設定用のリンクを送ります。</p>' : ''}
      ${reg ? '<label class="field"><span>名前</span><input name="name" autocomplete="name" required maxlength="50"></label>' : ''}
      <label class="field"><span>メールアドレス</span><input name="email" type="email" autocomplete="username" required autofocus></label>
      ${rst ? '' : `<label class="field"><span>パスワード${reg ? '(8文字以上)' : ''}</span><input name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required minlength="${reg ? 8 : 1}"></label>`}
      <div class="err" id="le"></div><div class="small muted" id="lm" style="margin-bottom:6px"></div>
      <button class="btn primary">${reg ? '登録する' : rst ? '再設定メールを送る' : 'ログイン'}</button>
      ${mode === 'login' ? '<p class="small" style="margin:12px 0 0"><a href="#" id="forgot">パスワードを忘れた方</a></p>' : ''}
      ${rst ? '<p class="small" style="margin:12px 0 0"><a href="#" id="back">ログインに戻る</a></p>' : ''}
      ${reg ? '<p class="small muted">登録後、「場所」を新しく作るか、管理者からもらった招待コードで参加します。</p>' : ''}
    </form></div>`;
  $$('[data-mode]').forEach((b) => (b.onclick = () => renderLogin(b.dataset.mode)));
  if ($('#forgot')) $('#forgot').onclick = (e) => { e.preventDefault(); renderLogin('reset'); };
  if ($('#back')) $('#back').onclick = (e) => { e.preventDefault(); renderLogin('login'); };
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = $('#lf button.primary'); btn.disabled = true;
    $('#le').textContent = ''; $('#lm').textContent = '';
    try {
      if (rst) {
        await api('/reset', { method: 'POST', body: { email: f.get('email') } });
        $('#lm').textContent = 'メールを送りました。届いたリンクから新しいパスワードを設定してください。';
      } else if (reg) {
        const r = await api('/register', { method: 'POST', body: { name: f.get('name'), email: f.get('email'), password: f.get('password') } });
        if (r.needsConfirm) $('#lm').textContent = '確認メールを送りました。メール内のリンクを開いてから、ログインしてください。';
        else await afterLogin(r.user);
      } else {
        const r = await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
        await afterLogin(r.user);
      }
    } catch (err) { $('#le').textContent = err.message; }
    btn.disabled = false;
  };
}

async function afterLogin(user) {
  state.me = user;
  if (user.workspace && user.active) await loadCommon();
  if (!location.hash || location.hash === '#/') location.hash = '#/schedule';
  render();
}

function openRecoveryModal() {
  const modal = openModal(`<h2>新しいパスワードの設定</h2>
    <label class="field"><span>新しいパスワード(8文字以上)</span><input id="np" type="password" autocomplete="new-password"></label>
    <div class="err" id="ne"></div><div class="foot"><button class="btn primary" id="nsave">設定する</button></div>`);
  $('#nsave', modal).onclick = async () => {
    try { await api('/newpassword', { method: 'POST', body: { next: $('#np', modal).value } }); closeModal(); toast('パスワードを設定しました'); }
    catch (e) { $('#ne', modal).textContent = e.message; }
  };
}

/* ============ シフト表 ============ */
function viewRange() {
  const { mode, date } = state.view;
  if (mode === 'day') return { from: date, to: date };
  if (mode === 'week') { const f = weekStart(date); return { from: f, to: dateAdd(f, 6) }; }
  return monthRange(monthOf(date));
}

async function loadSchedule() {
  const { from, to } = viewRange();
  const admin = isAdmin();
  const [s, a, c] = await Promise.all([
    api(`/shifts?from=${from}&to=${to}`),
    admin ? api(`/availability?from=${from}&to=${to}`) : { availability: [] },
    admin ? api(`/coverage?from=${from}&to=${to}`) : { coverage: {} },
  ]);
  state.sch = { from, to, shifts: s.shifts, av: new Map(a.availability.map((x) => [`${x.user_id}|${x.date}`, x])), cov: c.coverage };
}
async function pageSchedule(main) { await loadSchedule(); renderSchedule(main); }
const refreshSchedule = async () => {
  const w = $('.tl-wrap'); const pos = w ? [w.scrollLeft, w.scrollTop] : null;
  await loadSchedule(); renderSchedule(state.main);
  const w2 = $('.tl-wrap'); if (w2 && pos) { w2.scrollLeft = pos[0]; w2.scrollTop = pos[1]; }
};

function titleOfView() {
  const { mode, date } = state.view;
  const { from, to } = state.sch;
  if (mode === 'month') return `${+date.slice(0, 4)}年${+date.slice(5, 7)}月`;
  if (mode === 'week') return `${fmtDateJ(from)} 〜 ${fmtDateJ(to)}`;
  return fmtDateJ(date);
}

function renderSchedule(main) {
  const { mode } = state.view;
  const admin = isAdmin();
  const drafts = state.sch.shifts.filter((s) => !s.published).length;
  const title = titleOfView();
  main.innerHTML = `
    <div class="print-title">${esc(title)} シフト表</div>
    <div class="toolbar">
      <button class="btn" data-nav="-1" aria-label="前へ">‹</button>
      <div class="title-date">${esc(title)}</div>
      <button class="btn" data-nav="1" aria-label="次へ">›</button>
      <button class="btn" data-nav="today">今日</button>
      <div class="seg">${[['month', '月'], ['week', '週'], ['day', '日']].map(([m, l]) => `<button data-mode="${m}" class="${mode === m ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="spacer"></span>
      ${admin ? `<button class="btn" id="b-auto">⚙ 自動作成</button>
        <button class="btn primary" id="b-pub">公開・非公開${drafts ? `(未公開 ${drafts}件)` : ''}</button>` : ''}
      <button class="btn" id="b-print">印刷</button>
    </div>
    ${mode === 'day' ? dayStripHtml() : ''}
    ${mode === 'day' ? dayHtml() : gridHtml(mode)}
    <div class="legend no-print">
      ${admin && mode === 'day' ? `<span><i style="background:var(--brand)"></i>公開済</span><span><i style="background:var(--draft);border:1px dashed #d9a400"></i>未公開</span>
      <span><i style="background:#aeb7c4"></i>提出された希望(灰色の線)</span><span><i style="background:repeating-linear-gradient(45deg,#e9a3a3,#e9a3a3 3px,#fff 3px,#fff 6px)"></i>出勤不可</span>
      <span><b>操作:</b> 行の空いている所をドラッグ=シフト作成 / 帯をドラッグ=移動 / 帯の端をドラッグ=長さ変更 / クリック=詳細・削除</span>` : admin ? `<span><i style="background:var(--brand)"></i>公開済</span><span><i style="background:var(--draft);border:1px dashed #d9a400"></i>未公開(スタッフには非表示)</span>
      <span><i style="background:var(--ok)"></i>出勤可</span><span><i style="background:var(--ng)"></i>出勤不可</span><span><i style="background:var(--time)"></i>時間指定</span>
      <span><i style="background:var(--danger)"></i>必要人数に不足</span><span><i style="background:#f2c230"></i>必要人数を超過</span><span>行をクリックしてシフトを編集</span>` : '<span>あなたの行は青く表示されます</span>'}
    </div>`;

  const sc = $('.scroll', main), th = sc && $('th.today', sc);
  if (th) sc.scrollLeft = Math.max(0, th.offsetLeft - 160);
  $$('[data-nav]', main).forEach((b) => (b.onclick = guard(async () => {
    const n = b.dataset.nav; const v = state.view;
    if (n === 'today') v.date = todayStr();
    else {
      const k = Number(n);
      v.date = v.mode === 'month' ? addMonths(monthOf(v.date), k) + '-01' : dateAdd(v.date, k * (v.mode === 'week' ? 7 : 1));
    }
    await refreshSchedule();
  })));
  $$('[data-mode]', main).forEach((b) => (b.onclick = guard(async () => { state.view.mode = b.dataset.mode; await refreshSchedule(); })));
  $$('[data-day]', main).forEach((el) => (el.onclick = guard(async () => { state.view = { ...state.view, mode: 'day', date: el.dataset.day }; await refreshSchedule(); })));
  const so = $('#day-sort', main); if (so) so.onchange = () => { state.view.sort = so.value; renderSchedule(main); };
  $('#b-print', main).onclick = () => window.print();
  if (admin) {
    $$('[data-edit]', main).forEach((el) => (el.onclick = () => openShiftModal(el.dataset.u, el.dataset.d)));
    if (mode === 'day') bindDayDrag(main);
    $('#b-auto', main).onclick = openAutoModal;
    $('#b-pub', main).onclick = openPublishModal;
  }
}

function shiftsByCell() {
  const m = new Map();
  for (const s of state.sch.shifts) { const k = `${s.user_id}|${s.date}`; (m.get(k) || m.set(k, []).get(k)).push(s); }
  return m;
}

function gridHtml(mode) {
  const admin = isAdmin();
  const { from, to, cov, av } = state.sch;
  const days = dateRange(from, to);
  const users = scheduleUsers();
  const cells = shiftsByCell();
  const head = days.map((d) => `<th class="${wdClass(d)}${d === today ? ' today' : ''}" data-day="${d}" style="cursor:pointer" title="日表示で開く">${mode === 'week' ? `${+d.slice(5, 7)}/${+d.slice(8)}` : +d.slice(8)}<br>${WD[wd(d)]}</th>`).join('');
  const rows = users.map((u) => {
    let total = 0;
    const tds = days.map((d) => {
      const k = `${u.id}|${d}`;
      const list = cells.get(k) || [];
      const a = admin ? av.get(k) : null;
      let inner = list.map((s) => {
        total += s.end_min - s.start_min - s.break_min;
        const t = mode === 'week' ? `${fmtMin(s.start_min)}-${fmtMin(s.end_min)}` : `${short(s.start_min)}-${short(s.end_min)}`;
        return `<span class="chip${s.published ? '' : ' draft'}" title="${esc(fmtMin(s.start_min) + '-' + fmtMin(s.end_min) + ' 休憩' + s.break_min + '分 ' + s.note)}">${t}${mode === 'week' && s.note ? `<small>${esc(s.note)}</small>` : ''}</span>`;
      }).join('');
      if (!list.length && a) inner = a.status === 'ng' ? '<span class="avmark ng">×</span>' : a.status === 'time' ? `<span class="avmark">${short(a.start_min)}-${short(a.end_min)}</span>` : '<span class="avmark">○</span>';
      return `<td class="cell${a ? ' av-' + a.status : ''}${admin ? ' edit' : ''}${d === today ? ' today' : ''}"${admin ? ` data-edit data-u="${u.id}" data-d="${d}"` : ''}>${inner}</td>`;
    }).join('');
    return `<tr class="${u.id === state.me.id ? 'me' : ''}"><td class="name" title="${esc(u.name)}">${esc(u.name)}</td>${tds}<td class="tot">${total ? fmtHours(total) + 'h' : ''}</td></tr>`;
  }).join('');
  const counts = days.map((d) => `<td>${new Set(state.sch.shifts.filter((s) => s.date === d).map((s) => s.user_id)).size || ''}</td>`).join('');
  let shortRow = '';
  if (admin) {
    shortRow = `<tr><th class="name">必要人数</th>${days.map((d) => {
      const c = cov[d];
      if (!c || d < today || !c.req.some((x) => x > 0)) return '<td></td>';
      if (!c.shortages.length) return '<td><span class="ok-badge">✓</span></td>';
      const tip = c.shortages.map((x) => `${fmtMin(x.start_min)}-${fmtMin(x.end_min)} 必要${x.required}/配置${x.have}`).join('\n');
      return `<td><span class="short-badge" data-day="${d}" title="${esc(tip)}">不足</span></td>`;
    }).join('')}<td></td></tr>`;
  }
  return `<div class="scroll"><table class="grid ${mode}">
    <thead><tr><th class="name">スタッフ</th>${head}<th class="tot">合計</th></tr></thead>
    <tbody>${rows || `<tr><td class="name" colspan="${days.length + 2}">スタッフが登録されていません</td></tr>`}</tbody>
    <tfoot><tr><th class="name">出勤人数</th>${counts}<td></td></tr>${shortRow}</tfoot></table></div>`;
}

/* ----- 日表示のドラッグ操作(管理者): 空きをドラッグで作成 / 帯をドラッグで移動 / 端をドラッグで長さ変更 / クリックで詳細 ----- */
const SNAP = 15, MIN_LEN = 30;
let dragOff = null;
function bindDayDrag(main) {
  if (dragOff) { dragOff(); dragOff = null; }
  const inner = $('.tl-inner', main);
  if (!inner) return;
  const lo = Number(inner.dataset.lo), n = Number(inner.dataset.n);
  const snap = (m) => Math.round(m / SNAP) * SNAP;
  let st = null;

  const geom = (row) => {
    const cells = $$('.tl-b', row);
    const r0 = row.getBoundingClientRect(), a = cells[0].getBoundingClientRect(), z = cells[cells.length - 1].getBoundingClientRect();
    return { rowLeft: r0.left, left: a.left, width: z.right - a.left };
  };
  const minAt = (g, x) => lo + ((x - g.left) / g.width) * n * 30;

  inner.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const row = e.target.closest('[data-row]');
    if (!row || e.target.closest('.tl-name')) return;
    const bar = e.target.closest('.tl-bar');
    const g = geom(row);
    const uid = row.dataset.u, date = row.dataset.d;
    st = { row, uid, date, g, touch: e.pointerType === 'touch', moved: false, x0: e.clientX, m0: minAt(g, e.clientX), mode: 'create', cur: null };
    if (bar) {
      const sh = state.sch.shifts.find((x) => x.id === Number(bar.dataset.id));
      st.shift = sh; st.bar = bar;
      st.mode = e.target.closest('.rz') ? (e.target.closest('.rz').dataset.z === 's' ? 'start' : 'end') : 'move';
    }
    if (!st.touch) { e.preventDefault(); }
  });

  const onMove = (e) => {
    if (!st || st.touch) return;
    if (!st.moved && Math.abs(e.clientX - st.x0) < 4) return;
    if (!st.moved) { st.moved = true; document.body.classList.add('dragging'); st.ghost = document.createElement('div'); st.ghost.className = 'tl-ghost'; st.row.appendChild(st.ghost); st.bar?.classList.add('dim'); }
    const m = minAt(st.g, e.clientX);
    let s0, e0;
    if (st.mode === 'create') { s0 = snap(Math.min(st.m0, m)); e0 = snap(Math.max(st.m0, m)); }
    else if (st.mode === 'move') { const dlt = snap(m - st.m0); const len = st.shift.end_min - st.shift.start_min; s0 = Math.min(Math.max(0, st.shift.start_min + dlt), 1800 - len); e0 = s0 + len; }
    else if (st.mode === 'start') { s0 = Math.min(snap(m), st.shift.end_min - MIN_LEN); e0 = st.shift.end_min; }
    else { s0 = st.shift.start_min; e0 = Math.max(snap(m), st.shift.start_min + MIN_LEN); }
    s0 = Math.max(0, s0); e0 = Math.min(1800, e0);
    if (st.mode === 'create' && e0 - s0 < MIN_LEN) e0 = Math.min(1800, s0 + MIN_LEN);
    st.cur = { s: s0, e: e0 };
    const px = (min) => st.g.left - st.g.rowLeft + ((min - lo) / (n * 30)) * st.g.width;
    st.ghost.style.left = `${px(s0)}px`; st.ghost.style.width = `${px(e0) - px(s0)}px`;
    st.ghost.textContent = `${fmtMin(s0)}–${fmtMin(e0)}`;
  };
  window.addEventListener('pointermove', onMove);

  const end = async (e) => {
    if (!st) return;
    const d = st; st = null;
    document.body.classList.remove('dragging');
    d.ghost?.remove(); d.bar?.classList.remove('dim');
    if (!d.moved || !d.cur) { if (e.type === 'pointerup') openShiftModal(d.uid, d.date); return; }
    if (e.type === 'pointercancel') return;
    const { s: s0, e: e0 } = d.cur;
    try {
      if (d.mode === 'create') {
        await api('/shifts', { method: 'POST', body: { user_id: d.uid, date: d.date, start_min: s0, end_min: e0, published: false } });
      } else {
        const sh = d.shift;
        if (s0 === sh.start_min && e0 === sh.end_min) return;
        const len = e0 - s0;
        await api(`/shifts/${sh.id}`, { method: 'PUT', body: { user_id: sh.user_id, date: sh.date, start_min: s0, end_min: e0, note: sh.note, break_min: sh.break_min < len ? sh.break_min : defaultBreak(len) } });
      }
    } catch (err) { toast(err.message, true); }
    await refreshSchedule();
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  dragOff = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
}

// 日表示の上に出す「その週の曜日ボタン」と並び替え
function dayStripHtml() {
  const d = state.view.date, ws = weekStart(d);
  const names = ['月', '火', '水', '木', '金', '土', '日'];
  const btns = names.map((nm, i) => { const x = dateAdd(ws, i); return `<button class="day-btn${x === d ? ' on' : ''}${i === 5 ? ' sat' : i === 6 ? ' sun' : ''}" data-day="${x}">${nm}<small>${+x.slice(5, 7)}/${+x.slice(8)}</small></button>`; }).join('');
  return `<div class="daystrip no-print">${btns}<span class="spacer"></span><label class="small muted">並び順 <select id="day-sort"><option value="in"${(state.view.sort || 'in') === 'in' ? ' selected' : ''}>出勤時刻順</option><option value="name"${state.view.sort === 'name' ? ' selected' : ''}>名前順</option></select></label></div>`;
}

// 日表示: 行=スタッフ、横=時間(ガントチャート)。下に時間帯ごとの人数グラフ(青=配置、赤=不足、黄=超過)
function dayHtml() {
  const admin = isAdmin();
  const d = state.view.date;
  const sort = state.view.sort || 'in';
  const shifts = state.sch.shifts.filter((s) => s.date === d);
  const firstStart = (u) => Math.min(...shifts.filter((s) => s.user_id === u.id).map((s) => s.start_min), Infinity);
  const users = scheduleUsers().slice().sort((x, y) => (sort === 'in' ? (firstStart(x) - firstStart(y) || 0) : 0) || x.name.localeCompare(y.name, 'ja'));
  const cov = state.sch.cov[d];
  let lo = 9 * 60, hi = 22 * 60;
  for (const s of shifts) { lo = Math.min(lo, s.start_min); hi = Math.max(hi, s.end_min); }
  if (cov) cov.req.forEach((r, i) => { if (r > 0) { lo = Math.min(lo, i * 30); hi = Math.max(hi, (i + 1) * 30); } });
  if (admin) for (const u of users) { const a = state.sch.av.get(`${u.id}|${d}`); if (a?.status === 'time') { lo = Math.min(lo, a.start_min); hi = Math.max(hi, a.end_min); } }
  lo = Math.floor(lo / 60) * 60; hi = Math.ceil(hi / 60) * 60;
  const n = (hi - lo) / 30;
  const style = `grid-template-columns:150px repeat(${n}, minmax(26px, 1fr))`;
  const haveArr = Array.from({ length: n }, (_, i) => shifts.filter((s) => s.start_min < lo + (i + 1) * 30 && s.end_min > lo + i * 30).length);
  const reqArr = Array.from({ length: n }, (_, i) => (cov ? cov.req[(lo + i * 30) / 30] : 0));
  const hasReq = admin && reqArr.some((x) => x > 0);

  const hours = Array.from({ length: (hi - lo) / 60 }, (_, i) => `<div class="tl-hour" style="grid-column:${2 + i * 2} / span 2">${(lo / 60 + i)}</div>`).join('');
  let html = `<div class="tl-wrap"><div class="tl-inner" data-lo="${lo}" data-n="${n}">
    <div class="tl-row head" style="${style}"><div class="tl-name"><span>スタッフ(${users.length}人)</span></div>${hours}</div>`;

  for (const u of users) {
    const mine = shifts.filter((s) => s.user_id === u.id);
    const a = admin ? state.sch.av.get(`${u.id}|${d}`) : null;
    const mins = mine.reduce((t, x) => t + x.end_min - x.start_min - x.break_min, 0);
    const blocks = Array.from({ length: n }, (_, i) => `<div class="tl-b${(lo + i * 30) % 60 === 0 ? ' h' : ''}" style="grid-column:${2 + i}"></div>`).join('');
    // 提出された希望シフトを灰色の線で表示(その上にシフトを引く)
    let avBar = '';
    if (a) {
      const as = a.status === 'time' ? Math.max(a.start_min, lo) : lo, ae = a.status === 'time' ? Math.min(a.end_min, hi) : hi;
      const label = a.status === 'ok' ? '希望: いつでも可' : a.status === 'ng' ? '希望: 出勤不可' : `希望: ${fmtMin(a.start_min)}〜${fmtMin(a.end_min)}`;
      if (ae > as) avBar = `<div class="tl-av ${a.status}" style="grid-column:${2 + Math.floor((as - lo) / 30)} / ${2 + Math.ceil((ae - lo) / 30)}" title="${label}${a.note ? ' / ' + esc(a.note) : ''}"></div>`;
    }
    const bars = mine.map((x) => {
      const c1 = 2 + Math.floor((x.start_min - lo) / 30), c2 = 2 + Math.ceil((x.end_min - lo) / 30);
      return `<div class="tl-bar${x.published ? '' : ' draft'}" data-id="${x.id}" style="grid-column:${c1} / ${c2}" title="${fmtMin(x.start_min)}–${fmtMin(x.end_min)} 休憩${x.break_min}分${x.note ? ' ' + esc(x.note) : ''}">${admin ? '<i class="rz" data-z="s"></i>' : ''}<span class="lbl">${fmtMin(x.start_min)}–${fmtMin(x.end_min)}${x.note ? ' ' + esc(x.note) : ''}</span>${admin ? '<i class="rz r" data-z="e"></i>' : ''}</div>`;
    }).join('');
    html += `<div class="tl-row person${u.id === state.me.id ? ' me' : ''}" style="${style}" ${admin ? `data-row data-u="${u.id}" data-d="${d}"` : ''}>
      <div class="tl-name"><span>${esc(u.name)}</span><span class="small muted">${mins ? fmtHours(mins) + 'h' : ''}</span></div>${blocks}${avBar}${bars}</div>`;
  }

  // 下部(スクロールしても見えたまま): 人数グラフと人数の表
  const placed = haveArr.map((h, i) => (hasReq ? Math.min(h, reqArr[i]) : h));
  const over = haveArr.map((h, i) => (hasReq ? Math.max(0, h - reqArr[i]) : 0));
  const short = haveArr.map((h, i) => (hasReq ? Math.max(0, reqArr[i] - h) : 0));
  const maxY = Math.max(2, ...haveArr.map((h, i) => Math.max(h, reqArr[i]))) ;
  const seg = (v, cls) => (v ? `<div class="${cls}" style="height:${(v / maxY) * 100}%"></div>` : '');
  const cols = haveArr.map((h, i) => `<div class="tl-col" style="grid-column:${2 + i}" title="${fmtMin(lo + i * 30)}〜 配置${h}人${hasReq ? ` / 必要${reqArr[i]}人` : ''}">${seg(placed[i], 'seg-ok')}${seg(over[i], 'seg-over')}${seg(short[i], 'seg-short')}</div>`).join('');
  html += `<div class="tl-foot">
    <div class="tl-row chart" style="${style}"><div class="tl-name"><span>人数</span><span class="small muted">最大${maxY}</span></div>
      <div class="tl-grid" style="grid-column:2 / span ${n};grid-row:1;background-size:100% calc(100% / ${maxY})"></div>${cols}</div>`;
  if (hasReq) html += `<div class="tl-row sum" style="${style}"><div class="tl-name">必要人数</div>${reqArr.map((r, i) => `<div class="tl-num" style="grid-column:${2 + i}">${r || ''}</div>`).join('')}</div>`;
  html += `<div class="tl-row sum" style="${style}"><div class="tl-name">配置人数</div>${haveArr.map((h, i) => `<div class="tl-num" style="grid-column:${2 + i}">${h || ''}</div>`).join('')}</div>`;
  if (hasReq) html += `<div class="tl-row sum" style="${style}"><div class="tl-name">不足人数</div>${short.map((v, i) => `<div class="tl-num${v ? ' short' : ''}" style="grid-column:${2 + i}">${v || ''}</div>`).join('')}</div>`;
  return html + '</div></div></div>';
}

/* ----- シフト編集モーダル(管理者) ----- */
const PRESETS = [['早番', 540, 1020], ['昼', 660, 900], ['夕方', 1020, 1320], ['通し', 660, 1320], ['遅番', 1080, 1440]];

function openShiftModal(uid, date) {
  const u = state.users.find((x) => x.id === uid);
  const modal = openModal(`<h2>${esc(u.name)}さん  ${fmtDateJ(date)}</h2><div id="sm"></div>
    <div class="foot"><button class="btn" data-close>閉じる</button></div>`);
  const body = $('#sm', modal);
  const draw = () => {
    const mine = state.sch.shifts.filter((s) => s.user_id === uid && s.date === date);
    const a = state.sch.av.get(`${uid}|${date}`);
    body.innerHTML = `<div class="card av-edit" style="background:#f4f6fa;padding:8px 10px;margin:0 0 10px">
        <div class="small muted">希望シフト(灰色の線で表示されます)</div>
        <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:4px">
          <select id="av-st" aria-label="希望の状態"><option value="none"${!a ? ' selected' : ''}>未入力</option><option value="ok"${a?.status === 'ok' ? ' selected' : ''}>○ 出勤可</option><option value="ng"${a?.status === 'ng' ? ' selected' : ''}>× 出勤不可</option><option value="time"${a?.status === 'time' ? ' selected' : ''}>◔ 時間指定</option></select>
          <span id="av-times" class="${a?.status === 'time' ? '' : 'hide'}">${timeSelect('s', a?.start_min ?? 600)}〜${timeSelect('e', a?.end_min ?? 1080)}</span>
          <input id="av-note" placeholder="メモ(任意)" maxlength="100" value="${esc(a?.note || '')}" style="flex:1;min-width:90px">
          <button class="btn sm" data-act="avsave">希望を保存</button></div></div>
      ${mine.map((s) => `<div class="shift-line" data-id="${s.id}">
        ${timeSelect('s', s.start_min)}〜${timeSelect('e', s.end_min)}
        休憩<input type="number" class="brk" min="0" step="5" value="${s.break_min}" aria-label="休憩(分)">分
        <input class="note" value="${esc(s.note)}" placeholder="メモ" maxlength="100">
        <span class="pill">${s.published ? '公開' : '未公開'}</span>
        <button class="btn sm" data-act="save">更新</button><button class="btn sm danger" data-act="del">削除</button></div>`).join('') || '<p class="muted">この日のシフトはありません</p>'}
      <h2 style="margin-top:16px">シフトを追加</h2>
      <div class="presets">${PRESETS.map(([n, s, e], i) => `<button class="btn sm" data-preset="${i}">${n} ${short(s)}-${short(e)}</button>`).join('')}</div>
      <div class="shift-line" id="addline" style="border:0">${timeSelect('s', 540)}〜${timeSelect('e', 1020)}
        休憩<input type="number" class="brk" min="0" step="5" placeholder="自動" aria-label="休憩(分)">分
        <input class="note" placeholder="メモ" maxlength="100"><button class="btn primary sm" data-act="add">追加</button></div>
      <p class="small muted">休憩を空欄にすると、6時間超45分・8時間超60分で自動設定されます。追加したシフトは「未公開」です。</p>`;
  };
  draw();
  const vals = (line) => ({
    user_id: uid, date, start_min: Number($('.s', line).value), end_min: Number($('.e', line).value),
    break_min: $('.brk', line).value === '' ? undefined : Number($('.brk', line).value), note: $('.note', line).value,
  });
  body.addEventListener('change', (e) => { if (e.target.id === 'av-st') $('#av-times', body).classList.toggle('hide', e.target.value !== 'time'); });
  body.addEventListener('click', guard(async (e) => {
    const preset = e.target.closest('[data-preset]');
    if (preset) { const [, s, en] = PRESETS[preset.dataset.preset]; $('#addline .s', body).value = s; $('#addline .e', body).value = en; return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'avsave') {
      const st = $('#av-st', body).value;
      await api('/availability', { method: 'PUT', body: { user_id: uid, entries: [{ date, status: st, note: $('#av-note', body).value, start_min: Number($('#av-times .s', body).value), end_min: Number($('#av-times .e', body).value) }] } });
      toast('希望を保存しました'); await loadSchedule(); renderSchedule(state.main); draw(); return;
    }
    const line = btn.closest('.shift-line');
    if (btn.dataset.act === 'add') await api('/shifts', { method: 'POST', body: vals(line) });
    if (btn.dataset.act === 'save') await api(`/shifts/${line.dataset.id}`, { method: 'PUT', body: vals(line) });
    if (btn.dataset.act === 'del') await api(`/shifts/${line.dataset.id}`, { method: 'DELETE' });
    await loadSchedule(); renderSchedule(state.main); draw();
  }));
}

/* ----- 公開・非公開 ----- */
function openPublishModal() {
  const { from, to, shifts } = state.sch;
  const drafts = shifts.filter((s) => !s.published).length, pub = shifts.length - drafts;
  const modal = openModal(`<h2>シフトの公開</h2>
    <p>${esc(titleOfView())}(${from} 〜 ${to})</p>
    <p>未公開 <b>${drafts}</b>件 / 公開済 <b>${pub}</b>件</p>
    <p class="small muted">公開するとスタッフがシフト表で確認できるようになります。</p>
    <div class="foot"><button class="btn" data-close>キャンセル</button>
      <button class="btn danger" id="unpub" ${pub ? '' : 'disabled'}>全て非公開に戻す</button>
      <button class="btn primary" id="pub" ${drafts ? '' : 'disabled'}>未公開を公開する</button></div>`);
  const run = (published) => guard(async () => {
    const r = await api('/shifts/publish', { method: 'POST', body: { from, to, published } });
    closeModal(); toast(`${r.changed}件を${published ? '公開' : '非公開に'}しました`); await refreshSchedule();
  });
  $('#pub', modal).onclick = run(true);
  $('#unpub', modal).onclick = run(false);
}

/* ----- 自動作成 ----- */
function openAutoModal() {
  const base = state.view.mode === 'day' ? monthRange(monthOf(state.view.date)) : state.sch;
  const r = { from: base.from < today && base.to >= today ? today : base.from, to: base.to };
  const modal = openModal(`<h2>シフトの自動作成</h2>
    <p class="small muted">「必要人数」と各スタッフの「希望シフト」「週の上限時間」をもとに、不足している時間帯へ未公開のシフトを作成します。作成後に手で調整できます。</p>
    <div class="row"><label class="field" style="flex:1"><span>開始日</span><input type="date" id="af" value="${r.from}"></label>
      <label class="field" style="flex:1"><span>終了日(最大62日)</span><input type="date" id="at" value="${r.to}"></label></div>
    <label class="field"><span>作成方法</span><select id="am">
      <option value="fill">既存のシフトを残し、不足分だけ追加する</option>
      <option value="replace">期間内の未公開シフトを削除して作り直す(公開済は残す)</option></select></label>
    <label class="row" style="margin-bottom:8px"><input type="checkbox" id="au"> 希望シフト未入力の人も出勤可として扱う</label>
    <div class="err" id="ae"></div>
    <div class="foot"><button class="btn" data-close>キャンセル</button><button class="btn primary" id="arun">自動作成する</button></div>`);
  $('#arun', modal).onclick = async () => {
    const btn = $('#arun', modal); btn.disabled = true; btn.textContent = '作成中…';
    try {
      const res = await api('/shifts/auto', { method: 'POST', body: { from: $('#af', modal).value, to: $('#at', modal).value, mode: $('#am', modal).value, includeUnsubmitted: $('#au', modal).checked } });
      await refreshSchedule();
      const un = res.unfilled;
      modal.innerHTML = `<h2>自動作成が完了しました</h2><p><b>${res.created}件</b>のシフトを作成しました(未公開)。</p>
        ${un.length ? `<p class="err">人員が足りず埋まらなかった時間帯が ${un.length}件あります:</p><div style="max-height:260px;overflow:auto"><table class="tbl">
          ${un.slice(0, 100).map((x) => `<tr><td>${fmtDateJ(x.date)}</td><td>${fmtMin(x.start_min)}-${fmtMin(x.end_min)}</td><td class="num">必要${x.required} / 配置${x.have}</td></tr>`).join('')}</table></div>
          <p class="small muted">希望シフトの再確認や、手動での調整をお願いします。</p>` : '<p class="ok-badge">必要人数をすべて満たしています 🎉</p>'}
        <div class="foot"><button class="btn primary" data-close>OK</button></div>`;
      $$('[data-close]', modal).forEach((b) => (b.onclick = closeModal));
    } catch (e) { $('#ae', modal).textContent = e.message; btn.disabled = false; btn.textContent = '自動作成する'; }
  };
}

/* ============ 希望シフト ============ */
async function pageAvailability(main) {
  const admin = isAdmin();
  const { from, to } = monthRange(state.avMonth);
  const days = dateRange(from, to);
  const monthNav = `<div class="toolbar"><button class="btn" data-m="-1">‹</button>
    <div class="title-date">${+state.avMonth.slice(0, 4)}年${+state.avMonth.slice(5)}月</div><button class="btn" data-m="1">›</button>
    ${admin ? `<div class="seg" style="margin-left:12px"><button data-tab="matrix" class="${state.avTab === 'matrix' ? 'on' : ''}">一覧</button><button data-tab="proxy" class="${state.avTab === 'proxy' ? 'on' : ''}">代理入力</button></div>` : ''}</div>`;
  const { availability } = await api(`/availability?from=${from}&to=${to}`);
  const bindNav = () => {
    $$('[data-m]', main).forEach((b) => (b.onclick = () => { state.avMonth = addMonths(state.avMonth, Number(b.dataset.m)); render(); }));
    $$('[data-tab]', main).forEach((b) => (b.onclick = () => { state.avTab = b.dataset.tab; render(); }));
  };

  if (admin && state.avTab === 'matrix') {
    const users = state.users.filter((u) => u.active && u.in_shift);
    const map = new Map(availability.map((a) => [`${a.user_id}|${a.date}`, a]));
    const cnt = days.map((d) => users.filter((u) => { const a = map.get(`${u.id}|${d}`); return a && a.status !== 'ng'; }).length);
    main.innerHTML = `${monthNav}<div class="scroll"><table class="grid mx"><thead><tr><th class="name">スタッフ</th>
      ${days.map((d) => `<th class="${wdClass(d)}">${+d.slice(8)}<br>${WD[wd(d)]}</th>`).join('')}<th>入力日数</th></tr></thead><tbody>
      ${users.map((u) => `<tr><td class="name"><a href="#" data-proxy="${u.id}" title="代理入力">${esc(u.name)}</a></td>${days.map((d) => {
        const a = map.get(`${u.id}|${d}`);
        return !a ? '<td></td>' : a.status === 'ok' ? '<td class="s-ok" title="出勤可">○</td>' : a.status === 'ng' ? '<td class="s-ng" title="出勤不可">×</td>'
          : `<td class="s-time" title="${esc(a.note)}">${short(a.start_min)}-<br>${short(a.end_min)}</td>`;
      }).join('')}<td>${days.filter((d) => map.has(`${u.id}|${d}`)).length}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th class="name">出勤可能人数</th>${cnt.map((c) => `<td>${c}</td>`).join('')}<td></td></tr></tfoot></table></div>
      <div class="legend"><span><i style="background:var(--ok)"></i>○ 出勤可</span><span><i style="background:var(--ng)"></i>× 出勤不可</span><span><i style="background:var(--time)"></i>時間指定</span><span>空欄 = 未入力</span></div>`;
    bindNav();
    $$('[data-proxy]', main).forEach((a) => (a.onclick = (e) => { e.preventDefault(); state.avUser = a.dataset.proxy; state.avTab = 'proxy'; render(); }));
    return;
  }

  // 入力フォーム(スタッフ本人 / 管理者の代理入力)
  let targetId = state.me.id, picker = '';
  if (admin) {
    const users = state.users.filter((u) => u.active && u.in_shift);
    if (!users.length) { main.innerHTML = `${monthNav}<div class="card muted">スタッフが登録されていません</div>`; bindNav(); return; }
    if (!users.some((u) => u.id === state.avUser)) state.avUser = users[0].id;
    targetId = state.avUser;
    picker = `<div class="card row"><label>対象スタッフ <select id="pick">${users.map((u) => `<option value="${u.id}"${u.id === targetId ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label></div>`;
  }
  const mapD = new Map(availability.filter((a) => a.user_id === targetId).map((a) => [a.date, a]));
  main.innerHTML = `${monthNav}${picker}
    <div class="card"><p class="small muted" style="margin-top:0">出勤できる日・できない日を選んで「保存」を押してください。「時間指定」では、その時間内なら出勤できる、という意味になります。</p>
    <div class="row no-print" style="margin-bottom:8px"><button class="btn sm" id="all-ok">全日 出勤可</button><button class="btn sm" id="we-ng">土日 不可</button><button class="btn sm" id="all-clear">全日 クリア</button><span class="spacer"></span><button class="btn primary" id="save">保存</button></div>
    <div class="av-list">${days.map((d) => {
      const a = mapD.get(d);
      return `<div class="av-row we-${wd(d)}" data-d="${d}"><div class="${wdClass(d)}"><b>${+d.slice(8)}</b>日(${WD[wd(d)]})</div>
        <select class="st" aria-label="${fmtDateJ(d)}の状態"><option value="none">未入力</option><option value="ok"${a?.status === 'ok' ? ' selected' : ''}>○ 出勤可</option><option value="ng"${a?.status === 'ng' ? ' selected' : ''}>× 出勤不可</option><option value="time"${a?.status === 'time' ? ' selected' : ''}>◔ 時間指定</option></select>
        <div class="times${a?.status === 'time' ? '' : ' hide'}">${timeSelect('s', a?.start_min ?? 600)}〜${timeSelect('e', a?.end_min ?? 1080)}</div>
        <input class="note" placeholder="メモ(任意)" maxlength="100" value="${esc(a?.note || '')}"></div>`;
    }).join('')}</div>
    <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn primary" id="save2">保存</button></div></div>`;
  bindNav();
  if (admin) $('#pick', main).onchange = (e) => { state.avUser = e.target.value; render(); };
  const rows = () => $$('.av-row', main);
  rows().forEach((r) => ($('.st', r).onchange = () => { $('.times', r).classList.toggle('hide', $('.st', r).value !== 'time'); }));
  const setAll = (fn) => rows().forEach((r) => { const v = fn(r.dataset.d); if (v) { $('.st', r).value = v; $('.st', r).onchange(); } });
  $('#all-ok', main).onclick = () => setAll(() => 'ok');
  $('#we-ng', main).onclick = () => setAll((d) => (wd(d) === 0 || wd(d) === 6 ? 'ng' : null));
  $('#all-clear', main).onclick = () => setAll(() => 'none');
  const save = guard(async () => {
    const entries = rows().map((r) => ({
      date: r.dataset.d, status: $('.st', r).value, note: $('.note', r).value,
      start_min: Number($('.s', r).value), end_min: Number($('.e', r).value),
    }));
    await api('/availability', { method: 'PUT', body: { user_id: admin ? targetId : undefined, entries } });
    toast('保存しました');
  });
  $('#save', main).onclick = save; $('#save2', main).onclick = save;
}

/* ============ 必要人数 ============ */
const WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
async function pageRequirements(main) {
  const { requirements } = await api('/requirements');
  let draft = WD_ORDER.map((w) => requirements.filter((r) => r.weekday === w).map((r) => ({ s: r.start_min, e: r.end_min, n: r.headcount })));
  const collect = () => {
    $$('.req-day', main).forEach((sec, i) => {
      draft[i] = $$('.req-slot', sec).map((r) => ({ s: Number($('.s', r).value), e: Number($('.e', r).value), n: Number($('.n', r).value) }));
    });
  };
  const draw = () => {
    main.innerHTML = `<div class="card"><h2>曜日ごとの必要人数</h2>
      <p class="small muted" style="margin-top:0">時間帯ごとに、最低限必要な人数を設定します。シフト表の「不足」表示と自動作成に使われます。時間帯が重なる場合は人数の多い方が適用されます。</p>
      ${WD_ORDER.map((w, i) => `<div class="req-day" data-i="${i}"><div class="${w === 0 ? 'sun' : w === 6 ? 'sat' : ''}"><b>${WD[w]}曜日</b></div><div>
        ${draft[i].map((x, j) => `<div class="req-slot">${timeSelect('s', x.s)}〜${timeSelect('e', x.e)}<input type="number" class="n" min="1" max="99" value="${x.n}" aria-label="必要人数">人
          <button class="btn sm danger" data-del="${i}:${j}">削除</button></div>`).join('') || '<div class="muted small" style="margin-bottom:6px">設定なし(必要人数チェックなし)</div>'}
        <div class="row"><button class="btn sm" data-add="${i}">＋ 時間帯を追加</button>
          ${draft[i].length ? `<button class="btn sm" data-copy="${i}:weekday">平日(月〜金)にコピー</button><button class="btn sm" data-copy="${i}:all">全曜日にコピー</button>` : ''}</div></div></div>`).join('')}
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn primary" id="save">保存</button></div></div>`;
    $$('[data-add]', main).forEach((b) => (b.onclick = () => { collect(); draft[b.dataset.add].push({ s: 660, e: 840, n: 2 }); draw(); }));
    $$('[data-del]', main).forEach((b) => (b.onclick = () => { collect(); const [i, j] = b.dataset.del.split(':').map(Number); draft[i].splice(j, 1); draw(); }));
    $$('[data-copy]', main).forEach((b) => (b.onclick = () => {
      collect(); const [i, kind] = b.dataset.copy.split(':'); const src = draft[i];
      draft = draft.map((d, k) => (k === Number(i) || (kind === 'weekday' && k > 4) ? d : src.map((x) => ({ ...x }))));
      draw(); toast('コピーしました(保存で確定)');
    }));
    $('#save', main).onclick = guard(async () => {
      collect();
      const list = WD_ORDER.flatMap((w, i) => draft[i].map((x) => ({ weekday: w, start_min: x.s, end_min: x.e, headcount: x.n })));
      await api('/requirements', { method: 'PUT', body: { requirements: list } });
      state.reqs = (await api('/requirements')).requirements;
      toast('保存しました');
    });
  };
  draw();
}

/* ============ 集計 ============ */
async function pageSummary(main) {
  const admin = isAdmin();
  const data = await api(`/summary?month=${state.sumMonth}`);
  const rows = data.rows;
  const tot = rows.reduce((a, r) => ({ days: a.days + r.days, work: a.work + r.work_min, night: a.night + r.night_min, cost: a.cost + (r.cost || 0) }), { days: 0, work: 0, night: 0, cost: 0 });
  const maxWork = Math.max(1, ...rows.map((r) => r.work_min));
  main.innerHTML = `<div class="toolbar"><button class="btn" data-m="-1">‹</button><div class="title-date">${+state.sumMonth.slice(0, 4)}年${+state.sumMonth.slice(5)}月</div><button class="btn" data-m="1">›</button>
    <span class="spacer"></span>${admin ? '<button class="btn" id="csv">CSVダウンロード</button>' : ''}</div>
    <div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th>スタッフ</th><th class="num">出勤日数</th><th class="num">実働時間</th><th></th><th class="num">うち深夜</th>
      ${admin ? '<th class="num">時給</th><th class="num">概算人件費</th>' : ''}</tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.name)}${r.over_weeks.length ? ` <span class="warn" title="週の上限(${r.max_hours_week}h)超え: ${r.over_weeks.map((w) => `${w.week}の週 ${fmtHours(w.minutes)}h`).join(' / ')}">⚠ 週上限超過</span>` : ''}</td>
        <td class="num">${r.days}日</td><td class="num">${fmtHours(r.work_min)}h</td><td class="bar-cell"><div class="bar"><i style="width:${(r.work_min / maxWork) * 100}%"></i></div></td>
        <td class="num">${r.night_min ? fmtHours(r.night_min) + 'h' : '-'}</td>
        ${admin ? `<td class="num">${yen(r.hourly_wage)}</td><td class="num">${yen(r.cost)}</td>` : ''}</tr>`).join('') || '<tr><td colspan="7" class="muted">データがありません</td></tr>'}
      </tbody><tfoot><tr><th>合計</th><th class="num">${tot.days}日</th><th class="num">${fmtHours(tot.work)}h</th><th></th><th class="num">${fmtHours(tot.night)}h</th>${admin ? `<th></th><th class="num">${yen(tot.cost)}</th>` : ''}</tr></tfoot></table></div>
    <p class="small muted">${admin ? '未公開のシフトも含めて集計しています。人件費は「実働時間×時給」に、22:00〜翌5:00の深夜割増25%を加えた概算です(交通費・残業割増などは含みません)。' : '公開済みのシフトのみ集計しています。'}</p>`;
  $$('[data-m]', main).forEach((b) => (b.onclick = () => { state.sumMonth = addMonths(state.sumMonth, Number(b.dataset.m)); render(); }));
  if (admin) $('#csv', main).onclick = () => {
    const lines = [['スタッフ', '出勤日数', '実働時間(h)', '深夜時間(h)', '時給', '概算人件費'],
      ...rows.map((r) => [r.name, r.days, (r.work_min / 60).toFixed(2), (r.night_min / 60).toFixed(2), r.hourly_wage, r.cost]),
      ['合計', tot.days, (tot.work / 60).toFixed(2), (tot.night / 60).toFixed(2), '', tot.cost]];
    const csv = '﻿' + lines.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `勤務集計_${state.sumMonth}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
}

/* ============ スタッフ管理 ============ */
async function pageStaff(main) {
  await loadCommon();
  main.innerHTML = `<div class="toolbar"><h2 style="margin:0">スタッフ一覧</h2><span class="spacer"></span><button class="btn primary" id="add-guest">＋ 名前だけで追加(メール不要)</button></div>
    <div class="card small" style="background:#f4f8ff"><b>スタッフの追加方法:</b> スタッフにアプリのURLと、この場所の<b>招待コード <code id="code-show" style="font-size:1.05em">${esc(state.me.workspace.code || '')}</code></b> を伝えます。
      スタッフは新規登録(登録済みならログイン)のあと「招待コードで参加する」にコードを入力します。
      参加した人は下の一覧に「承認待ち」で表示されるので、「編集」で時給などを設定し、「有効」にチェックして保存すると利用できるようになります。
      コードが他の人に知られた場合は、アカウントページから作り直せます。<br>
      <b>アカウントを持たない人</b>(スマホやメールを使わない人など)は、右上の「名前だけで追加」で登録できます。希望シフトは、あなたが「希望シフト」ページの「代理入力」やシフト表(日)の編集画面から入力します。</div>
    <div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th>名前</th><th>メール</th><th>権限</th><th class="num">時給</th><th class="num">週の上限</th><th>シフト表</th><th>状態</th><th></th></tr></thead><tbody>
    ${state.users.map((u) => `<tr><td>${esc(u.name)}${u.has_account ? '' : ' <span class="pill">名前のみ</span>'}</td><td class="small">${u.has_account ? esc(u.email) : '<span class="muted">(アカウントなし)</span>'}</td><td><span class="pill ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '管理者' : 'スタッフ'}</span></td>
      <td class="num">${u.role === 'admin' && !u.hourly_wage ? '-' : yen(u.hourly_wage)}</td><td class="num">${u.max_hours_week ? u.max_hours_week + 'h' : '-'}</td>
      <td>${u.in_shift ? '表示' : '<span class="muted">非表示</span>'}</td><td>${u.active ? '有効' : '<span class="pill off">承認待ち・無効</span>'}</td>
      <td class="right"><button class="btn sm ${!u.active ? 'primary' : ''}" data-edit="${u.id}">${!u.active ? '承認・編集' : '編集'}</button></td></tr>`).join('')}</tbody></table></div>
    <p class="small muted">退職したスタッフは「有効」をオフにすると、過去のシフト・集計を残したままログインできなくなります。パスワードは、本人がログイン画面の「パスワードを忘れた方」から再設定できます。</p>`;
  $$('[data-edit]', main).forEach((b) => (b.onclick = () => openStaffModal(state.users.find((u) => u.id === b.dataset.edit))));
  $('#add-guest', main).onclick = openGuestModal;
}

// 名前だけのスタッフを追加(アカウント・メール不要)
function openGuestModal() {
  const modal = openModal(`<h2>名前だけでスタッフを追加</h2>
    <p class="small muted">ログインしない人を登録します。希望シフトは管理者が代理で入力し、シフト表に灰色の線で表示されます。</p>
    <label class="field"><span>名前</span><input id="g-name" maxlength="50"></label>
    <div class="row"><label class="field" style="flex:1"><span>時給(円)</span><input id="g-wage" type="number" min="0" step="10" value="1100"></label>
      <label class="field" style="flex:1"><span>週の上限時間(空欄=上限なし)</span><input id="g-max" type="number" min="1" max="168" step="0.5"></label></div>
    <div class="err" id="g-err"></div>
    <div class="foot"><button class="btn" data-close>キャンセル</button><button class="btn primary" id="g-save">追加</button></div>`);
  $('#g-name', modal).focus();
  $('#g-save', modal).onclick = async () => {
    try {
      await api('/guests', { method: 'POST', body: { name: $('#g-name', modal).value, hourly_wage: Number($('#g-wage', modal).value), max_hours_week: $('#g-max', modal).value === '' ? null : Number($('#g-max', modal).value) } });
      closeModal(); toast('追加しました'); await loadCommon(); render();
    } catch (e) { $('#g-err', modal).textContent = e.message; }
  };
}

function openStaffModal(u) {
  const modal = openModal(`<h2>スタッフを編集</h2>
    <label class="field"><span>名前</span><input id="f-name" value="${esc(u.name)}" maxlength="50"></label>
    <p class="small muted" style="margin-top:-4px">${u.has_account ? `メール: ${esc(u.email)}` : 'アカウントなし(名前だけで登録した人です)'}</p>
    <div class="row"><label class="field" style="flex:1"><span>時給(円)</span><input id="f-wage" type="number" min="0" step="10" value="${u.hourly_wage ?? 1100}"></label>
      <label class="field" style="flex:1"><span>週の上限時間(空欄=上限なし)</span><input id="f-max" type="number" min="1" max="168" step="0.5" value="${u.max_hours_week ?? ''}"></label></div>
    ${u.has_account ? `<label class="field"><span>権限</span><select id="f-role"><option value="staff">スタッフ</option><option value="admin"${u.role === 'admin' ? ' selected' : ''}>管理者</option></select></label>` : ''}
    <label class="row" style="margin-bottom:6px"><input type="checkbox" id="f-ins" ${u.in_shift ? 'checked' : ''}> シフト表に表示する・自動作成の対象にする</label>
    <label class="row"><input type="checkbox" id="f-active" ${u.active ? 'checked' : ''}> 有効(${u.has_account ? 'オフにするとログイン後に何も使えなくなります' : 'オフにするとシフト表・自動作成の対象から外れます'})</label>
    <div class="err" id="f-err"></div>
    <div class="foot">${u.has_account ? '' : '<button class="btn danger" id="f-del" style="margin-right:auto">削除</button>'}<button class="btn" data-close>キャンセル</button><button class="btn primary" id="f-save">保存</button></div>`);
  if (!u.has_account) $('#f-del', modal).onclick = async () => {
    if (!confirm(`${u.name}さんを削除しますか?この人のシフトと希望シフトも全て消えます。\n(使わなくなっただけなら、削除せず「有効」をオフにしてください)`)) return;
    try { await api(`/users/${u.id}`, { method: 'DELETE' }); closeModal(); toast('削除しました'); render(); }
    catch (e) { $('#f-err', modal).textContent = e.message; }
  };
  $('#f-save', modal).onclick = async () => {
    const body = {
      name: $('#f-name', modal).value, hourly_wage: Number($('#f-wage', modal).value),
      max_hours_week: $('#f-max', modal).value === '' ? null : Number($('#f-max', modal).value),
      role: $('#f-role', modal)?.value || 'staff', in_shift: $('#f-ins', modal).checked, active: $('#f-active', modal).checked,
    };
    try { await api(`/users/${u.id}`, { method: 'PUT', body }); closeModal(); toast('保存しました'); render(); }
    catch (e) { $('#f-err', modal).textContent = e.message; }
  };
}

/* ============ アカウント ============ */
async function pageAccount(main) {
  const ws = state.me.workspace;
  const wsCard = isAdmin() ? `<div class="card" style="max-width:420px"><h2>この場所の設定</h2>
    <label class="field"><span>場所の名前</span><input id="w-name" value="${esc(ws.name)}" maxlength="50"></label>
    <div class="err" id="w-err"></div><button class="btn" id="w-save">名前を変更</button>
    <hr style="margin:16px 0;border:0;border-top:1px solid #e3e8ef">
    <div class="small muted">招待コード(スタッフに伝えるコード)</div>
    <div style="font-size:1.5em;font-weight:700;letter-spacing:.12em;margin:6px 0" id="w-code">${esc(ws.code || '')}</div>
    <button class="btn sm" id="w-copy">コピー</button> <button class="btn sm" id="w-rot">コードを作り直す</button>
    <p class="small muted">作り直すと、古いコードでは参加できなくなります(すでに参加した人はそのままです)。</p></div>` : '';
  main.innerHTML = `${wsCard}<div class="card" style="max-width:420px"><h2>パスワードの変更</h2>
    <p class="muted small">メール: ${esc(state.me.email)}</p>
    <label class="field"><span>現在のパスワード</span><input id="p0" type="password" autocomplete="current-password"></label>
    <label class="field"><span>新しいパスワード(8文字以上)</span><input id="p1" type="password" autocomplete="new-password"></label>
    <div class="err" id="pe"></div><button class="btn primary" id="psave">変更する</button></div>`;
  if (isAdmin()) {
    $('#w-save', main).onclick = async () => {
      try { const r = await api('/workspaces/current', { method: 'PUT', body: { name: $('#w-name', main).value } }); state.me = r.user; toast('場所の名前を変更しました'); render(); }
      catch (e) { $('#w-err', main).textContent = e.message; }
    };
    $('#w-copy', main).onclick = async () => { try { await navigator.clipboard.writeText(ws.code || ''); toast('コピーしました'); } catch { toast('コピーできませんでした。手で選択してください', true); } };
    $('#w-rot', main).onclick = guard(async () => {
      if (!confirm('招待コードを作り直しますか?古いコードは使えなくなります。')) return;
      const r = await api('/workspaces/current/code', { method: 'POST', body: {} });
      state.me.workspace.code = r.code; $('#w-code', main).textContent = r.code; toast('新しいコードにしました');
    });
  }
  $('#psave', main).onclick = async () => {
    try {
      await api('/password', { method: 'POST', body: { current: $('#p0', main).value, next: $('#p1', main).value } });
      $('#p0', main).value = ''; $('#p1', main).value = ''; $('#pe', main).textContent = ''; toast('パスワードを変更しました');
    } catch (e) { $('#pe', main).textContent = e.message; }
  };
}

const pages = { schedule: pageSchedule, availability: pageAvailability, requirements: pageRequirements, summary: pageSummary, staff: pageStaff, account: pageAccount };

/* ============ 起動 ============ */
(async () => {
  if (configured) {
    try {
      const { user } = await api('/me');
      state.me = user;
      if (user?.workspace && user.active) await loadCommon();
    } catch { /* 未ログイン */ }
  }
  await render();
  if (configured && consumeRecovery()) openRecoveryModal();
})();
