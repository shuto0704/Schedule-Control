"""ブラウザE2E: docs/ を静的配信し、supabase-js をモックに差し替えて主要フローを通す。"""
import json, sys, threading, uuid, http.server, functools, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "docs"
MOCK = (ROOT / "tests/e2e/mock-supabase.js").read_text(encoding="utf-8")
OUT = pathlib.Path("/tmp/e2e-out"); OUT.mkdir(exist_ok=True)

# config.js は実値入りのテスト用に差し替える(リポジトリのファイルは触らない)
CONFIG = "export const SUPABASE_URL='https://test.supabase.co'; export const SUPABASE_ANON_KEY='test-anon-key-test-anon-key';"

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
handler = functools.partial(Quiet, directory=str(PUBLIC))
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{port}"

# ---- シード: 管理者1 + 承認済みスタッフ8 + 必要人数 + 希望シフト ----
import datetime
today = (datetime.datetime.utcnow() + datetime.timedelta(hours=9)).date()  # アプリは日本時間の今日を基準にする
D1 = (today + datetime.timedelta(days=10)).isoformat(); D2 = (today + datetime.timedelta(days=12)).isoformat()
def uid(): return str(uuid.uuid4())
users, profiles, priv = [], [], []
admin_id = uid()
users.append({"id": admin_id, "email": "owner@test.com", "password": "password1"})
profiles.append({"id": admin_id, "name": "オーナー", "role": "admin", "in_shift": False, "active": True, "created_at": "2026-01-01T00:00:00Z"})
priv.append({"user_id": admin_id, "email": "owner@test.com", "hourly_wage": 0, "max_hours_week": None})
staff_ids = []
for i, n in enumerate(["佐藤 花", "鈴木 太郎", "高橋 美咲", "田中 健", "伊藤 結衣", "渡辺 大輝", "山本 さくら", "中村 蓮"], 1):
    s = uid(); staff_ids.append(s)
    users.append({"id": s, "email": f"staff{i}@test.com", "password": "password1"})
    profiles.append({"id": s, "name": n, "role": "staff", "in_shift": True, "active": True, "created_at": f"2026-01-0{i}T00:00:00Z"})
    priv.append({"user_id": s, "email": f"staff{i}@test.com", "hourly_wage": 1100 + 50 * i, "max_hours_week": 28 if i % 2 else None})
reqs, seq = [], 1
for wd in [1, 2, 3, 4, 5]:
    reqs += [{"id": seq, "weekday": wd, "start_min": 660, "end_min": 840, "headcount": 2}, {"id": seq + 1, "weekday": wd, "start_min": 1020, "end_min": 1320, "headcount": 3}]; seq += 2
for wd in [0, 6]:
    reqs.append({"id": seq, "weekday": wd, "start_min": 660, "end_min": 1320, "headcount": 3}); seq += 1
avail, k = [], 0
for si, s in enumerate(staff_ids):
    for d in range(30):
        k = (k * 1103515245 + 12345 + si + d) % 2147483648
        r = (k >> 8) % 100
        date = (today + datetime.timedelta(days=d)).isoformat()
        if r < 50: avail.append({"user_id": s, "date": date, "status": "ok", "start_min": None, "end_min": None, "note": ""})
        elif r < 70: avail.append({"user_id": s, "date": date, "status": "ng", "start_min": None, "end_min": None, "note": ""})
        elif r < 85: avail.append({"user_id": s, "date": date, "status": "time", "start_min": 1020, "end_min": 1320, "note": "授業後"})
seed = {"users": users, "profiles": profiles, "staff_private": priv, "shifts": [], "availability": avail, "requirements": reqs, "seq": seq + 100}

errors, checks = [], []
def check(name, cond, extra=""):
    checks.append((name, bool(cond)))
    print(("  ok  - " if cond else "  FAIL- ") + name + (f"  [{extra}]" if (extra and not cond) else ""))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1400, "height": 900})
    ctx.add_init_script(f"if(!localStorage.getItem('mockdb')) localStorage.setItem('mockdb', {json.dumps(json.dumps(seed))});")
    ctx.route("**/@supabase/supabase-js**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=MOCK))
    ctx.route("**/config.js", lambda r: r.fulfill(status=200, content_type="application/javascript", body=CONFIG))
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    pg.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" and "favicon" not in m.text and "404" not in m.text else None)
    pg.on("dialog", lambda d: d.accept())

    def login(email, pw="password1"):
        pg.goto(BASE + "/"); pg.wait_for_selector("#lf")
        pg.fill("input[name=email]", email); pg.fill("input[name=password]", pw)
        pg.click("#lf button.primary")
    def logout():
        pg.click("#logout"); pg.wait_for_selector("#lf")

    # --- ログイン失敗 ---
    login("owner@test.com", "wrong")
    pg.wait_for_selector("#le:not(:empty)")
    check("誤ったパスワードはエラー表示", "違います" in pg.inner_text("#le"))

    # --- 管理者: 自動作成 ---
    login("owner@test.com")
    pg.wait_for_selector("table.grid")
    check("管理者のナビにスタッフ管理がある", pg.locator("nav.tabs a", has_text="スタッフ").count() == 1)
    pg.screenshot(path=str(OUT / "a1_month.png"))
    pg.click("#b-auto"); pg.wait_for_selector("#arun"); pg.click("#arun")
    pg.wait_for_selector("text=自動作成が完了しました")
    txt = pg.inner_text(".modal")
    check("自動作成の完了メッセージ", "件のシフトを作成しました" in txt, txt[:80])
    pg.screenshot(path=str(OUT / "a2_auto.png"))
    pg.click(".modal [data-close]"); pg.wait_for_selector("table.grid")
    try: pg.wait_for_function("document.querySelectorAll('.chip.draft').length > 30", timeout=8000)
    except Exception: pass
    n_chips = pg.locator(".chip.draft").count()
    check("未公開シフト(下書き)が表に出ている", n_chips > 30, n_chips)

    # --- シフト編集(日表示→行クリック→追加で重複エラー→削除) ---
    pg.click("[data-mode=week]"); pg.wait_for_selector("table.grid.week")
    pg.screenshot(path=str(OUT / "a3_week.png"))
    pg.click("[data-mode=day]"); pg.wait_for_selector(".tl-wrap")
    pg.screenshot(path=str(OUT / "a4_day.png"))
    row = pg.locator(".tl-row[data-edit]").first
    row.click(); pg.wait_for_selector("#addline")
    before = pg.locator(".shift-line[data-id]").count()
    pg.click("[data-preset='3']"); pg.click("[data-act=add]")  # 通し 11-22: 既存と重なる or 追加される
    pg.wait_for_timeout(500)
    after = pg.locator(".shift-line[data-id]").count()
    toast = pg.inner_text("#toast")
    check("シフト追加は成功するか、重複なら理由が表示される", after == before + 1 or "重なっています" in toast, (before, after, toast))
    pg.screenshot(path=str(OUT / "a5_edit.png"))
    if pg.locator("[data-act=del]").count():
        pg.locator("[data-act=del]").first.click(); pg.wait_for_timeout(400)
    pg.keyboard.press("Escape")

    # --- 公開 ---
    pg.click("[data-mode=month]"); pg.wait_for_selector("table.grid")
    pg.click("#b-pub"); pg.wait_for_selector("#pub"); pg.click("#pub")
    pg.wait_for_selector("text=公開しました")
    check("公開後は未公開バッジが消える", pg.locator(".chip.draft").count() == 0)

    # --- 希望シフト(一覧・代理入力) ---
    pg.goto(BASE + "/#/availability"); pg.wait_for_selector(".mx")
    pg.screenshot(path=str(OUT / "a6_avail_matrix.png"))
    pg.click("[data-tab=proxy]"); pg.wait_for_selector(".av-list")
    pg.select_option(f".av-row[data-d='{D1}'] .st", "ng")
    pg.click("#save"); pg.wait_for_selector("#toast.show")
    check("代理入力の保存", "保存しました" in pg.inner_text("#toast"))

    # --- 必要人数 ---
    pg.goto(BASE + "/#/requirements"); pg.wait_for_selector(".req-day")
    pg.click("[data-add='0']")
    pg.click("#save"); pg.wait_for_selector("#toast.show")
    check("必要人数の保存", "保存しました" in pg.inner_text("#toast"))
    pg.screenshot(path=str(OUT / "a7_req.png"))

    # --- 集計 ---
    pg.goto(BASE + "/#/summary"); pg.wait_for_selector(".tbl tbody tr")
    check("集計に人件費列(管理者)", "概算人件費" in pg.inner_text(".tbl"))
    pg.screenshot(path=str(OUT / "a8_summary.png"))

    # --- 新規登録 → 承認待ち ---
    pg.goto(BASE + "/#/schedule"); logout()
    pg.click("#lf [data-mode=register]"); pg.wait_for_selector("input[name=name]")
    pg.fill("input[name=name]", "新人 次郎"); pg.fill("input[name=email]", "new@test.com"); pg.fill("input[name=password]", "password1")
    pg.click("#lf button.primary")
    pg.wait_for_selector("text=承認待ちです")
    check("新規登録すると承認待ち画面", True)
    pg.screenshot(path=str(OUT / "b1_pending.png"))
    pg.click("#lo"); pg.wait_for_selector("#lf")

    # --- 管理者が承認 ---
    login("owner@test.com"); pg.wait_for_selector("table.grid")
    pg.goto(BASE + "/#/staff"); pg.wait_for_selector("text=承認・編集")
    pg.screenshot(path=str(OUT / "a9_staff.png"))
    pg.click("text=承認・編集"); pg.wait_for_selector("#f-active")
    pg.check("#f-active"); pg.fill("#f-wage", "1150"); pg.click("#f-save"); pg.wait_for_selector("#toast.show")
    check("承認して保存", "保存しました" in pg.inner_text("#toast"))
    logout()

    # --- 承認された新人がログインできる ---
    login("new@test.com"); pg.wait_for_selector("table.grid")
    check("承認後はシフト表が見える", True)
    logout()

    # --- スタッフ: 閲覧・希望・実績 ---
    login("staff1@test.com"); pg.wait_for_selector("table.grid")
    check("スタッフに自動作成ボタンは無い", pg.locator("#b-auto").count() == 0)
    check("スタッフに公開済みシフトが見える", pg.locator(".chip").count() > 0)
    check("スタッフに未公開表示(下書き)が無い", pg.locator(".chip.draft").count() == 0)
    check("スタッフにナビ: 管理メニューが無い", pg.locator("nav.tabs a", has_text="スタッフ").count() == 0 and pg.locator("nav.tabs a", has_text="必要人数").count() == 0)
    pg.screenshot(path=str(OUT / "c1_staff.png"))
    pg.goto(BASE + "/#/availability"); pg.wait_for_selector(".av-list")
    pg.select_option(f".av-row[data-d='{D2}'] .st", "time")
    pg.click("#save"); pg.wait_for_selector("#toast.show")
    check("スタッフの希望提出", "保存しました" in pg.inner_text("#toast"))
    pg.goto(BASE + "/#/summary"); pg.wait_for_selector(".tbl")
    t = pg.inner_text(".tbl")
    check("スタッフの実績に人件費・時給が出ない", "人件費" not in t and "時給" not in t, t[:60])
    check("スタッフの実績は自分1行のみ", pg.locator(".tbl tbody tr").count() == 1)
    pg.goto(BASE + "/#/staff"); pg.wait_for_timeout(500)
    check("スタッフが管理ページURLを直接開いてもシフト表に戻る", pg.locator("nav.tabs a.on", has_text="シフト表").count() == 1)

    # --- パスワード変更 ---
    pg.goto(BASE + "/#/account"); pg.wait_for_selector("#psave")
    pg.fill("#p0", "password1"); pg.fill("#p1", "newpassword1"); pg.click("#psave"); pg.wait_for_selector("#toast.show")
    check("パスワード変更", "変更しました" in pg.inner_text("#toast"))
    logout()
    login("staff1@test.com", "newpassword1"); pg.wait_for_selector("table.grid")
    check("新しいパスワードでログインできる", True)

    # --- スマホ幅 ---
    pg.set_viewport_size({"width": 400, "height": 860}); pg.goto(BASE + "/#/schedule"); pg.wait_for_selector("table.grid")
    pg.screenshot(path=str(OUT / "c2_mobile.png"))
    b.close()

print("\nJS errors:", errors if errors else "none")
failed = [n for n, ok in checks if not ok]
print(f"{len(checks) - len(failed)}/{len(checks)} checks passed")
sys.exit(1 if (failed or errors) else 0)
