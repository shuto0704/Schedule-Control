// schema.sql を実際のPostgreSQL(PGlite)に流し、権限(RLS)・制約・RPCを検証する
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
let db;

// Supabase側が用意している auth スキーマ・ロールの最小モック
const mock = `
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create role anon nologin; create role authenticated nologin;
grant usage on schema public, auth to anon, authenticated;
`;

const signup = async (email, name) =>
  (await db.query(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, JSON.stringify({ name })])).rows[0].id;

// 指定ユーザーとして実行(RLSが効くロールに切り替える)
async function as(uid, fn) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); set role ${uid ? 'authenticated' : 'anon'}`);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const rejects = async (p, re) => assert.rejects(p, (e) => (re ? re.test(e.message) : true));

let admin, staff1, staff2;
before(async () => {
  db = new PGlite({ extensions: { btree_gist } });
  await db.exec(mock);
  await db.exec(schema);
  await db.exec(schema); // 再実行しても壊れない
  admin = await signup('owner@example.com', 'オーナー');
  staff1 = await signup('a@example.com', '佐藤');
  staff2 = await signup('b@example.com', '鈴木');
});

test('最初の登録者は管理者、以降は承認待ちスタッフ', async () => {
  const r = (await db.query('select id, role, active, in_shift from profiles order by created_at, name')).rows;
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.deepEqual([by[admin].role, by[admin].active, by[admin].in_shift], ['admin', true, false]);
  assert.deepEqual([by[staff1].role, by[staff1].active], ['staff', false]);
});

test('承認前のスタッフは他人の情報・シフト・必要人数を見られない', async () => {
  await db.query(`insert into shifts (user_id,date,start_min,end_min,published) values ($1,'2026-11-09',540,1020,true)`, [admin]);
  await as(staff1, async () => {
    assert.equal((await db.query('select * from shifts')).rows.length, 0);
    assert.equal((await db.query('select * from requirements')).rows.length, 0);
    const p = (await db.query('select id from profiles')).rows;
    assert.deepEqual(p.map((x) => x.id), [staff1]); // 自分のプロフィールだけ(承認待ち表示用)
    await rejects(db.query(`insert into availability (user_id,date,status) values ($1,'2026-11-10','ok')`, [staff1]));
  });
});

test('管理者のみ承認・時給設定ができる。スタッフは自分を昇格できない', async () => {
  await as(staff1, async () => {
    await db.query(`update profiles set active=true, role='admin' where id=$1`, [staff1]);
    const r = (await db.query('select role, active from profiles where id=$1', [staff1])).rows[0];
    assert.equal(r.active, false); // RLSで0行更新 = 変更されない
    assert.equal(r.role, 'staff');
  });
  await as(admin, async () => {
    await db.query(`update profiles set active=true, in_shift=true where id in ($1,$2)`, [staff1, staff2]);
    await db.query(`update staff_private set hourly_wage=1200, max_hours_week=20 where user_id=$1`, [staff1]);
    assert.equal((await db.query('select * from staff_private')).rows.length, 3);
  });
});

test('承認後のスタッフ: 時給(staff_private)は見えない / 公開シフトは見える', async () => {
  await as(staff1, async () => {
    assert.equal((await db.query('select * from staff_private')).rows.length, 0);
    assert.equal((await db.query('select * from profiles')).rows.length, 3);
    assert.equal((await db.query('select * from shifts')).rows.length, 1);
  });
});

test('未公開シフトはスタッフに見えない / スタッフはシフトを作れない', async () => {
  await as(admin, () => db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-10',600,900)`, [staff1]));
  await as(staff1, async () => {
    assert.equal((await db.query('select * from shifts')).rows.length, 1);
    await rejects(db.query(`insert into shifts (user_id,date,start_min,end_min,published) values ($1,'2026-11-11',600,900,true)`, [staff1]), /row-level security/);
    await db.query(`update shifts set published=true where user_id=$1`, [staff1]);
    await db.query(`delete from shifts`);
  });
  assert.equal((await db.query('select * from shifts')).rows.length, 2); // 変更も削除もされていない
  assert.equal((await db.query(`select * from shifts where published`)).rows.length, 1);
});

test('同一人物のシフトが重なると拒否される(隣接はOK)', async () => {
  await as(admin, async () => {
    await rejects(db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-10',800,1000)`, [staff1]), /shifts_no_overlap/);
    await db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-10',900,1000)`, [staff1]);
    await db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-10',800,900)`, [staff2]); // 別人はOK
  });
});

test('不正な値はCHECK制約で拒否される', async () => {
  await as(admin, async () => {
    await rejects(db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-12',900,600)`, [staff1]));
    await rejects(db.query(`insert into shifts (user_id,date,start_min,end_min) values ($1,'2026-11-12',600,1900)`, [staff1]));
    await rejects(db.query(`insert into shifts (user_id,date,start_min,end_min,break_min) values ($1,'2026-11-12',600,660,60)`, [staff1]));
    await rejects(db.query(`insert into availability (user_id,date,status) values ($1,'2026-11-12','time')`, [staff1]));
  });
});

test('希望シフト: 自分の分だけ読み書きでき、他人の分は触れない。管理者は全員分', async () => {
  await as(staff1, async () => {
    await db.query(`insert into availability (user_id,date,status) values ($1,'2026-11-10','ok')`, [staff1]);
    await rejects(db.query(`insert into availability (user_id,date,status) values ($1,'2026-11-10','ng')`, [staff2]), /row-level security/);
  });
  await as(staff2, async () => {
    assert.equal((await db.query('select * from availability')).rows.length, 0); // staff1の分は見えない
    await db.query(`delete from availability`);
  });
  await as(admin, async () => {
    assert.equal((await db.query('select * from availability')).rows.length, 1);
    await db.query(`insert into availability (user_id,date,status,start_min,end_min) values ($1,'2026-11-10','time',600,900)`, [staff2]);
    assert.equal((await db.query('select * from availability')).rows.length, 2);
  });
});

test('必要人数: 全員が読めるが、書き込みと置き換えは管理者のみ', async () => {
  await as(staff1, async () => {
    await rejects(db.query(`select replace_requirements('[{"weekday":1,"start_min":600,"end_min":720,"headcount":2}]'::jsonb)`), /管理者のみ/);
    await rejects(db.query(`insert into requirements (weekday,start_min,end_min,headcount) values (1,600,720,2)`), /row-level security/);
  });
  await as(admin, () => db.query(`select replace_requirements('[{"weekday":1,"start_min":600,"end_min":720,"headcount":2},{"weekday":2,"start_min":600,"end_min":720,"headcount":3}]'::jsonb)`));
  await as(staff1, async () => assert.equal((await db.query('select * from requirements')).rows.length, 2));
  await as(admin, async () => {
    await db.query(`select replace_requirements('[{"weekday":3,"start_min":600,"end_min":720,"headcount":1}]'::jsonb)`);
    assert.equal((await db.query('select * from requirements')).rows.length, 1); // 置き換え
    await rejects(db.query(`select replace_requirements('[{"weekday":9,"start_min":600,"end_min":720,"headcount":1}]'::jsonb)`));
    assert.equal((await db.query('select * from requirements')).rows.length, 1); // 失敗時は元のまま(原子的)
  });
});

test('自動作成の一括登録: 管理者のみ / replaceで未公開のみ削除 / 失敗時は全て取り消し', async () => {
  const items = JSON.stringify([{ user_id: staff2, date: '2026-11-16', start_min: 660, end_min: 840, break_min: 0 }]);
  await as(staff1, () => rejects(db.query(`select apply_auto_shifts('2026-11-09','2026-11-22',true,$1::jsonb)`, [items]), /管理者のみ/));
  await as(admin, async () => {
    const before = (await db.query(`select count(*)::int c from shifts where published`)).rows[0].c;
    const n = (await db.query(`select apply_auto_shifts('2026-11-09','2026-11-22',true,$1::jsonb) n`, [items])).rows[0].n;
    assert.equal(n, 1);
    assert.equal((await db.query(`select count(*)::int c from shifts where published`)).rows[0].c, before); // 公開済は残る
    assert.equal((await db.query(`select count(*)::int c from shifts where not published`)).rows[0].c, 1); // 以前の未公開は消え、新規1件のみ
    // 重なる行を含めると全体がロールバックされる
    const bad = JSON.stringify([{ user_id: staff2, date: '2026-11-17', start_min: 600, end_min: 700, break_min: 0 }, { user_id: staff2, date: '2026-11-17', start_min: 650, end_min: 800, break_min: 0 }]);
    await rejects(db.query(`select apply_auto_shifts('2026-11-09','2026-11-22',true,$1::jsonb)`, [bad]));
    assert.equal((await db.query(`select count(*)::int c from shifts where not published`)).rows[0].c, 1); // 削除も巻き戻っている
  });
});

test('匿名ユーザーは何も読めない', async () => {
  await as(null, async () => {
    await rejects(db.query('select * from shifts'), /permission denied/);
    await rejects(db.query('select * from profiles'), /permission denied/);
  });
});

test('有効な管理者が0人になる変更は拒否される', async () => {
  await as(admin, () => rejects(db.query(`update profiles set active=false where id=$1`, [admin]), /管理者が1人もいなく/));
  await as(admin, () => rejects(db.query(`update profiles set role='staff' where id=$1`, [admin]), /管理者が1人もいなく/));
  // 別の管理者を作れば自分の降格は可能
  await as(admin, async () => {
    await db.query(`update profiles set role='admin' where id=$1`, [staff1]);
    await db.query(`update profiles set role='staff' where id=$1`, [admin]);
  });
});
