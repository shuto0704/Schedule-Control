-- シフト管理アプリ Supabase用スキーマ
-- Supabaseダッシュボード → SQL Editor に全文を貼り付けて Run してください(再実行しても安全なようにしてあります)。

create extension if not exists btree_gist;

/* ============ テーブル ============ */

-- 公開してよいプロフィール(スタッフ全員が名前を見られる)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '' check (char_length(name) <= 50),
  role text not null default 'staff' check (role in ('admin','staff')),
  in_shift boolean not null default true,   -- シフト表に表示・自動作成の対象
  active boolean not null default false,    -- false = 承認待ち/無効
  created_at timestamptz not null default now()
);

-- 管理者だけが見られる情報(メール・時給・週上限)
create table if not exists public.staff_private (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  email text not null default '',
  hourly_wage integer not null default 1100 check (hourly_wage between 0 and 100000),
  max_hours_week numeric check (max_hours_week > 0 and max_hours_week <= 168)
);

create table if not exists public.shifts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  date date not null,
  start_min integer not null check (start_min >= 0 and start_min % 5 = 0),
  end_min integer not null check (end_min <= 1800 and end_min % 5 = 0),
  break_min integer not null default 0 check (break_min >= 0),
  note text not null default '' check (char_length(note) <= 100),
  published boolean not null default false,
  check (start_min < end_min),
  check (break_min < end_min - start_min),
  -- 同じ人の同じ日に時間が重なるシフトは登録できない
  constraint shifts_no_overlap exclude using gist (
    user_id with =, date with =, int4range(start_min, end_min) with &&
  )
);
create index if not exists shifts_date_idx on public.shifts(date);

create table if not exists public.availability (
  user_id uuid not null references public.profiles(id) on delete cascade,
  date date not null,
  status text not null check (status in ('ok','ng','time')),
  start_min integer,
  end_min integer,
  note text not null default '' check (char_length(note) <= 100),
  primary key (user_id, date),
  check (status <> 'time' or (start_min is not null and end_min is not null and start_min >= 0 and end_min <= 1800 and start_min < end_min))
);

create table if not exists public.requirements (
  id bigint generated always as identity primary key,
  weekday integer not null check (weekday between 0 and 6),
  start_min integer not null check (start_min >= 0),
  end_min integer not null check (end_min <= 1800),
  headcount integer not null check (headcount between 1 and 99),
  check (start_min < end_min)
);

/* ============ 権限判定用の関数 ============ */

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active)
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active)
$$;

/* ============ 新規登録時にプロフィールを作る ============ */
-- 最初に登録した人が管理者になります。2人目以降は「承認待ち」のスタッフになり、管理者が承認するまで何も見えません。

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  is_first boolean;
begin
  perform pg_advisory_xact_lock(7301);
  select not exists (select 1 from public.profiles) into is_first;
  insert into public.profiles (id, name, role, active, in_shift)
  values (
    new.id,
    left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(coalesce(new.email, ''), '@', 1)), 50),
    case when is_first then 'admin' else 'staff' end,
    is_first,
    not is_first
  );
  insert into public.staff_private (user_id, email, hourly_wage)
  values (new.id, coalesce(new.email, ''), case when is_first then 0 else 1100 end);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- 有効な管理者が0人にならないようにする
create or replace function public.keep_an_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active)
     and not exists (select 1 from public.profiles where role = 'admin' and active and id <> old.id) then
    raise exception '有効な管理者が1人もいなくなる変更はできません' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists keep_an_admin_trg on public.profiles;
create trigger keep_an_admin_trg before update or delete on public.profiles
  for each row execute function public.keep_an_admin();

/* ============ 行レベルセキュリティ ============ */

alter table public.profiles       enable row level security;
alter table public.staff_private  enable row level security;
alter table public.shifts         enable row level security;
alter table public.availability   enable row level security;
alter table public.requirements   enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_member());
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists private_admin on public.staff_private;
create policy private_admin on public.staff_private for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists shifts_admin on public.shifts;
create policy shifts_admin on public.shifts for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists shifts_staff_read on public.shifts;
create policy shifts_staff_read on public.shifts for select to authenticated
  using (public.is_member() and published);

drop policy if exists av_admin on public.availability;
create policy av_admin on public.availability for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists av_own on public.availability;
create policy av_own on public.availability for all to authenticated
  using (user_id = auth.uid() and public.is_member())
  with check (user_id = auth.uid() and public.is_member());

drop policy if exists req_read on public.requirements;
create policy req_read on public.requirements for select to authenticated
  using (public.is_member());
drop policy if exists req_admin on public.requirements;
create policy req_admin on public.requirements for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

/* ============ まとめて安全に更新するための関数(管理者のみ) ============ */

create or replace function public.replace_requirements(items jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '管理者のみ操作できます' using errcode = '42501'; end if;
  delete from public.requirements where true;
  insert into public.requirements (weekday, start_min, end_min, headcount)
  select (x ->> 'weekday')::int, (x ->> 'start_min')::int, (x ->> 'end_min')::int, (x ->> 'headcount')::int
  from jsonb_array_elements(items) x;
end $$;

-- 自動作成したシフトを一括登録(置き換えモードでは期間内の未公開シフトを先に削除)。途中で失敗したら全て取り消されます。
create or replace function public.apply_auto_shifts(p_from date, p_to date, p_replace boolean, items jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.is_admin() then raise exception '管理者のみ操作できます' using errcode = '42501'; end if;
  if p_replace then
    delete from public.shifts where date between p_from and p_to and not published;
  end if;
  insert into public.shifts (user_id, date, start_min, end_min, break_min, note, published)
  select (x ->> 'user_id')::uuid, (x ->> 'date')::date, (x ->> 'start_min')::int, (x ->> 'end_min')::int,
         (x ->> 'break_min')::int, '', false
  from jsonb_array_elements(items) x;
  get diagnostics n = row_count;
  return n;
end $$;

/* ============ 実行権限 ============ */

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_member() to authenticated;
grant execute on function public.replace_requirements(jsonb) to authenticated;
grant execute on function public.apply_auto_shifts(date, date, boolean, jsonb) to authenticated;
