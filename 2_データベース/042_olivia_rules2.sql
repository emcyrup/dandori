-- ============================================================================
--  ナイトだんどり / 2026-12-12 のご要望（指名卓のバック・22時IN・退勤の刻み・1回で2本）
--  042_olivia_rules2.sql
--
--  貼り付け先： SQL Editor（001 … 041 のあと）。何度流しても壊れません。
--
--   1. 退勤の刻みを、出勤と別に持てる（store.clock_round_out。出勤 30分繰り上げ・退勤 15分繰り下げ）
--   2. 指名卓（指名キャストのいる卓）：その卓で出たバックは、指名キャストが総どり。2人以上なら人数で折半。
--      注文ごとに「誰に付けるか」は選ばない（明細は cast_id なし・バック額だけ持つ）
--      フリー卓（指名キャストのいない卓）：バックが付く注文のたびに選んだキャストに、その注文のバックだけ。
--      選んだキャストは卓に「ついた」ことにはしない（卓の売上・予備バックは付かない）
--   3. ○時IN（Olivia は 22時）：卓の入店が決めた時刻より前なら、会計のときに指名キャストへ自動で手当
--      （1 組につき store.in10_amount 円。2人以上なら折半）。出勤カードのボタンは使わない
--   4. メニューごとの「1回押したときの数」（night_menu.step_qty。ソーダは 2）
-- ============================================================================
\set ON_ERROR_STOP on

alter table public.store      add column if not exists clock_round_out integer;
alter table public.store      add column if not exists in_before       time;
alter table public.night_menu add column if not exists step_qty        integer not null default 1;
alter table public.night_adjustment add column if not exists visit_id  uuid references public.night_visit(id) on delete cascade;
alter table public.night_adjustment add column if not exists auto_kind text;
create index if not exists idx_adj_visit on public.night_adjustment(visit_id) where visit_id is not null;
comment on column public.store.clock_round_out is '退勤の刻み（分。前の区切りへ）。空なら clock_round と同じ';
comment on column public.store.in_before is 'この時刻より前に入店した卓は、指名キャストに in10_amount 円（1組につき）。空なら使わない';

-- ----------------------------------------------------------------------------
--  1. 退勤の刻み
-- ----------------------------------------------------------------------------
create or replace function public.night_clock_out(
  p_cast uuid,
  p_at   timestamptz default now()
) returns public.night_attendance
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; c public.night_cast; st public.store; a public.night_attendance; bd date; t timestamptz;
begin
  select * into me from app.me();
  if me.id is null then raise exception 'ログインが必要です'; end if;
  select * into c from public.night_cast where id = p_cast;
  if not found then raise exception 'キャストが見つかりません'; end if;
  if not app.can_store(c.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;

  select * into st from public.store where id = c.store_id;
  bd := app.business_date(p_at, st.day_cutoff);
  t  := app.clock_snap(p_at, coalesce(st.clock_round_out, st.clock_round), false);   -- 00:48 → 00:45

  select * into a from public.night_attendance where cast_id = p_cast and business_date = bd;
  if not found then raise exception '出勤の記録がありません。先に出勤を押してください'; end if;
  if a.clock_in is not null and p_at < a.clock_in and coalesce(st.clock_round, 0) = 0 then
    raise exception '退勤時刻が出勤時刻より前になっています';
  end if;
  if a.clock_in is not null and t < a.clock_in then t := a.clock_in; end if;

  update public.night_attendance set clock_out = t where id = a.id returning * into a;
  return a;
end;
$$;
grant execute on function public.night_clock_out(uuid, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
--  2. 注文の登録（折半の店舗：指名卓は卓のバックとして持ち、フリー卓は選んだキャストに）
-- ----------------------------------------------------------------------------
create or replace function public.night_add_item(
  p_visit    uuid,
  p_menu     uuid,
  p_quantity integer default 1,
  p_cast     uuid default null
) returns public.night_visit_item
language plpgsql security definer set search_path = public, app
as $$
declare
  me public.staff; v public.night_visit; m public.night_menu; st public.store; it public.night_visit_item;
  v_amount integer; v_back integer;
  v_qty    integer := greatest(coalesce(p_quantity,1), 1);
  v_cast   uuid;
  v_noback boolean := (p_cast = '00000000-0000-0000-0000-000000000000'::uuid);
  v_named  boolean;
begin
  select * into me from app.me();
  if me.id is null then raise exception 'ログインが必要です'; end if;

  select * into v from public.night_visit where id = p_visit;
  if not found then raise exception '伝票が見つかりません'; end if;
  if v.status <> 'open' then raise exception 'この伝票は締め済みです。打ち直すには締めを解除してください'; end if;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;

  select * into m from public.night_menu where id = p_menu and store_id = v.store_id and is_active;
  if not found then raise exception 'メニューが見つかりません'; end if;
  select * into st from public.store where id = v.store_id;

  v_amount := m.unit_price * v_qty;
  v_back   := m.back_amount * v_qty + floor(v_amount * m.back_rate / 100.0);
  v_named  := coalesce(st.seat_split, false)
              and exists (select 1 from public.night_visit_cast vc where vc.visit_id = v.id);

  if v_named then
    -- 指名卓：注文ごとには付けない。バック額だけ持ち、給与の計算で指名キャストに（人数で折半）
    v_cast := null;
    if v_noback then v_back := 0; end if;
  else
    -- フリー卓・折半でない店舗：指定があればその人。無ければ、バックが出る注文に限り卓の担当
    v_cast := case when v_noback then null
                   else coalesce(p_cast, case when v_back > 0 then v.main_cast_id else null end) end;
    if v_cast is not null and not exists (
         select 1 from public.night_cast where id = v_cast and store_id = v.store_id) then
      raise exception 'キャストが見つかりません';
    end if;
    if v_cast is null then v_back := 0; end if;
  end if;

  insert into public.night_visit_item(
    tenant_id, store_id, visit_id, menu_id, category, name,
    unit_price, quantity, amount, cast_id, back_amount,
    service_apply, tax_apply, punched_at, punched_by)
  values (
    v.tenant_id, v.store_id, v.id, m.id, m.category, m.name,
    m.unit_price, v_qty, v_amount, v_cast, v_back,
    m.service_apply, m.tax_apply, now(), me.id)
  returning * into it;
  return it;
end;
$$;

-- ----------------------------------------------------------------------------
--  3. だれのバックか（給与・売上の計算が読む形）
--     ・cast_id のある明細 … その人に、そのまま
--     ・cast_id の無い、バック額のある明細（指名卓）… 指名キャスト全員に、人数で割って
-- ----------------------------------------------------------------------------
create or replace view app.item_credit as
select i.id, i.tenant_id, i.store_id, i.visit_id, i.menu_id, i.category, i.name,
       i.unit_price, i.quantity, i.amount, i.cast_id, i.back_amount,
       i.service_apply, i.tax_apply, i.punched_at, i.punched_by, i.created_at
  from public.night_visit_item i
 where i.cast_id is not null
union all
select i.id, i.tenant_id, i.store_id, i.visit_id, i.menu_id, i.category, i.name,
       i.unit_price, i.quantity,
       round(i.amount::numeric / n.people)::integer,
       vc.cast_id,
       round(i.back_amount::numeric / n.people)::integer,
       i.service_apply, i.tax_apply, i.punched_at, i.punched_by, i.created_at
  from public.night_visit_item i
  join public.night_visit_cast vc on vc.visit_id = i.visit_id
  join (select visit_id, count(*) as people from public.night_visit_cast group by visit_id) n
    on n.visit_id = i.visit_id
 where i.cast_id is null and i.back_amount > 0;

-- 給与・売上の関数が、明細を app.item_credit から読むようにする
-- （032・033・013・015 を流し直すと元に戻るので、流すたびに付け直す）
do $$
declare r record; def text; n integer := 0;
begin
  for r in
    select p.oid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname in ('public', 'app') and p.prokind = 'f'
       and p.proname ~ '^(night_payroll_preview|night_payroll_daily|night_payroll_items|night_payroll_item_summary|night_payroll_cast_history|night_sales_cast|ratio_extra)(_nolid|_core041)?$'
       and p.prosrc ~ 'public\.night_visit_item\s+i\M'
  loop
    def := regexp_replace(pg_get_functiondef(r.oid), 'public\.night_visit_item(\s+)i\M', 'app.item_credit\1i', 'g');
    execute def;
    n := n + 1;
  end loop;
  raise notice 'バックの読み先を付け替えた関数：% 件', n;
end $$;

-- 予備バックの元：バックの付くシャンパンは外す（明細のバックで払うので二重にしない）
create or replace function app.seat_shares(p_store uuid, p_from date, p_to date)
returns table (cast_id uuid, business_date date, visit_id uuid, sales numeric, table_base numeric)
language sql stable security definer set search_path = public, app
as $$
  with n as (
    select vc.visit_id, count(*)::numeric as people
      from public.night_visit_cast vc
      join public.night_visit v on v.id = vc.visit_id
     where v.store_id = p_store and v.status = 'closed'
       and v.business_date between p_from and p_to
     group by vc.visit_id
  ),
  ch as (
    select i.visit_id, sum(i.amount)::numeric as amt
      from public.night_visit_item i
      join public.night_visit v on v.id = i.visit_id
     where v.store_id = p_store and v.status = 'closed'
       and v.business_date between p_from and p_to
       and i.category = 'champagne' and i.back_amount > 0
     group by i.visit_id
  )
  select vc.cast_id, v.business_date, v.id,
         v.subtotal / n.people,
         greatest(v.subtotal - coalesce(ch.amt, 0), 0) / n.people
    from public.night_visit_cast vc
    join n on n.visit_id = vc.visit_id
    join public.night_visit v on v.id = vc.visit_id
    left join ch on ch.visit_id = v.id;
$$;

-- ----------------------------------------------------------------------------
--  4. ○時IN：会計したとき、入店が in_before より前なら、指名キャストに手当（1組につき in10_amount。折半）
-- ----------------------------------------------------------------------------
create or replace function app.visit_early_in(p_visit uuid)
returns integer
language plpgsql security definer set search_path = public, app
as $$
declare v public.night_visit; st public.store; t time; n integer;
begin
  delete from public.night_adjustment where visit_id = p_visit and auto_kind = 'early_in';
  select * into v from public.night_visit where id = p_visit;
  if not found or v.status <> 'closed' then return 0; end if;
  select * into st from public.store where id = v.store_id;
  if st.in_before is null or coalesce(st.in10_amount, 0) <= 0 then return 0; end if;
  t := (v.entered_at at time zone 'Asia/Tokyo')::time;
  if not (t < st.in_before and t >= st.day_cutoff) then return 0; end if;
  select count(*) into n from public.night_visit_cast where visit_id = v.id;
  if n = 0 then return 0; end if;
  insert into public.night_adjustment(tenant_id, store_id, cast_id, business_date, kind, name, amount, memo, visit_id, auto_kind)
  select v.tenant_id, v.store_id, vc.cast_id, v.business_date, 'allowance',
         to_char(st.in_before, 'FMHH24') || '時IN',
         floor(st.in10_amount::numeric / n)::integer,
         '卓 ' || coalesce(v.table_no, '') || '（' || to_char(t, 'HH24:MI') || ' 入店）' || case when n > 1 then '・' || n || '人で折半' else '' end,
         v.id, 'early_in'
    from public.night_visit_cast vc where vc.visit_id = v.id;
  return n;
end;
$$;

create or replace function app.trg_visit_early_in()
returns trigger language plpgsql security definer set search_path = public, app
as $$
begin
  if new.status is distinct from old.status then perform app.visit_early_in(new.id); end if;
  return new;
end;
$$;
drop trigger if exists trg_visit_early_in on public.night_visit;
create trigger trg_visit_early_in after update of status on public.night_visit
  for each row execute function app.trg_visit_early_in();

notify pgrst, 'reload schema';
