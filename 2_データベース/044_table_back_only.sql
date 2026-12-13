-- ============================================================================
--  ナイトだんどり / 指名卓は「卓のバック」だけ・フリー卓はフリー卓のまま（2026-12-14 の確認）
--  044_table_back_only.sql
--
--  貼り付け先： SQL Editor（001 … 043 のあと）。何度流しても壊れません。
--
--   1. 指名卓：付くのは卓の売上のバック（予備バック）だけ。ドリンク・シャンパン・同伴など、
--      注文ごとのバックはすべて対象外（store.table_back_only_from の日から。空なら従来どおり）
--   2. フリー卓：フリー卓のまま。注文が入ったあとに指名キャストを足して指名卓に変えることはできない
--      （開いた直後、まだ注文が無いうちの入れ忘れだけ足せる）
--   3. フリー卓で選ばれたキャストは、その注文の金額が個人売上（達成率の元）に入る
-- ============================================================================
\set ON_ERROR_STOP on

alter table public.store add column if not exists table_back_only_from date;
comment on column public.store.table_back_only_from is 'この営業日から、指名卓は卓のバック（予備バック）だけ。注文ごとのバックは付けない';

-- だれのバックか（給与・売上の計算が読む形）
create or replace view app.item_credit as
-- 選ばれたキャストに、そのまま（フリー卓。指名卓は table_back_only_from より前の記録だけ）
select i.id, i.tenant_id, i.store_id, i.visit_id, i.menu_id, i.category, i.name,
       i.unit_price, i.quantity, i.amount, i.cast_id, i.back_amount,
       i.service_apply, i.tax_apply, i.punched_at, i.punched_by, i.created_at
  from public.night_visit_item i
  join public.night_visit v on v.id = i.visit_id
  join public.store st on st.id = v.store_id
 where i.cast_id is not null
   and not (st.table_back_only_from is not null and v.business_date >= st.table_back_only_from
            and exists (select 1 from public.night_visit_cast x where x.visit_id = v.id))
union all
-- 指名卓の、だれにも付けていないバック額（12/12〜の一時的な形）：指名キャストに人数で割って。
-- table_back_only_from 以降は対象外
select i.id, i.tenant_id, i.store_id, i.visit_id, i.menu_id, i.category, i.name,
       i.unit_price, i.quantity,
       round(i.amount::numeric / n.people)::integer,
       vc.cast_id,
       round(i.back_amount::numeric / n.people)::integer,
       i.service_apply, i.tax_apply, i.punched_at, i.punched_by, i.created_at
  from public.night_visit_item i
  join public.night_visit v on v.id = i.visit_id
  join public.store st on st.id = v.store_id
  join public.night_visit_cast vc on vc.visit_id = i.visit_id
  join (select visit_id, count(*) as people from public.night_visit_cast group by visit_id) n
    on n.visit_id = i.visit_id
 where i.cast_id is null and i.back_amount > 0
   and not (st.table_back_only_from is not null and v.business_date >= st.table_back_only_from);

-- 個人売上と、予備バックの元
create or replace function app.seat_shares(p_store uuid, p_from date, p_to date)
returns table (cast_id uuid, business_date date, visit_id uuid, sales numeric, table_base numeric)
language sql stable security definer set search_path = public, app
as $$
  with st as (select table_back_only_from as tbo from public.store where id = p_store),
  n as (
    select vc.visit_id, count(*)::numeric as people
      from public.night_visit_cast vc
      join public.night_visit v on v.id = vc.visit_id
     where v.store_id = p_store and v.status = 'closed'
       and v.business_date between p_from and p_to
     group by vc.visit_id
  ),
  ch as (   -- 注文ごとのバックで払うシャンパン（table_back_only_from より前の卓だけ、予備バックの元から外す）
    select i.visit_id, sum(i.amount)::numeric as amt
      from public.night_visit_item i
      join public.night_visit v on v.id = i.visit_id
     where v.store_id = p_store and v.status = 'closed'
       and v.business_date between p_from and p_to
       and i.category = 'champagne' and i.back_amount > 0
       and not ((select tbo from st) is not null and v.business_date >= (select tbo from st))
     group by i.visit_id
  )
  -- 指名卓：小計を指名の人数で
  select vc.cast_id, v.business_date, v.id,
         v.subtotal / n.people,
         greatest(v.subtotal - coalesce(ch.amt, 0), 0) / n.people
    from public.night_visit_cast vc
    join n on n.visit_id = vc.visit_id
    join public.night_visit v on v.id = vc.visit_id
    left join ch on ch.visit_id = v.id
  union all
  -- フリー卓：選ばれた注文の金額を個人売上に（卓の数には数えないので visit_id は空。予備バックの元にはしない）
  select i.cast_id, v.business_date, null::uuid, i.amount::numeric, 0::numeric
    from public.night_visit_item i
    join public.night_visit v on v.id = i.visit_id
   where v.store_id = p_store and v.status = 'closed'
     and v.business_date between p_from and p_to
     and i.cast_id is not null
     and not exists (select 1 from public.night_visit_cast x where x.visit_id = v.id);
$$;

-- 注文の登録：指名卓ではバック額を持たない
do $$
declare src text;
begin
  select prosrc into src from pg_proc where oid = 'public.night_add_item(uuid,uuid,integer,uuid)'::regprocedure;
  if position('guard044' in src) = 0 then
    src := replace(src, 'if v_noback then v_back := 0; end if;',
      'if v_noback or (st.table_back_only_from is not null
                       and app.business_date(now(), st.day_cutoff) >= st.table_back_only_from) then
      v_back := 0;   -- guard044：指名卓は卓のバックだけ
    end if;');
    if position('guard044' in src) = 0 then raise exception 'night_add_item を直せませんでした（042 のあとに流してください）'; end if;
    execute format('create or replace function public.night_add_item(p_visit uuid, p_menu uuid, p_quantity integer default 1, p_cast uuid default null)
      returns public.night_visit_item language plpgsql security definer set search_path = public, app as %L', src);
  end if;
end $$;

-- 指名キャストを足す：フリー卓に注文が入ったあとは足せない（指名卓に変えない）
create or replace function public.night_visit_cast_add(p_visit uuid, p_cast uuid)
returns public.night_visit_cast
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; v public.night_visit; c public.night_cast; st public.store; r public.night_visit_cast;
begin
  select * into me from app.me();
  if me.id is null then raise exception 'ログインが必要です'; end if;
  select * into v from public.night_visit where id = p_visit;
  if not found then raise exception '伝票が見つかりません'; end if;
  if v.status <> 'open' then raise exception 'この伝票は締め済みです'; end if;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;
  select * into c from public.night_cast where id = p_cast and store_id = v.store_id and is_active;
  if not found then raise exception 'キャストが見つかりません'; end if;
  select * into st from public.store where id = v.store_id;

  if coalesce(st.seat_split, false)
     and not exists (select 1 from public.night_visit_cast x where x.visit_id = v.id)
     and exists (select 1 from public.night_visit_item i where i.visit_id = v.id) then
    raise exception 'フリー卓は、注文が入ったあとに指名卓へは変えられません。指名のお客様なら、卓を消して指名キャストを選んで開き直してください';
  end if;

  insert into public.night_visit_cast(tenant_id, store_id, visit_id, cast_id, seated_by)
  values (v.tenant_id, v.store_id, v.id, p_cast, me.id)
  on conflict (visit_id, cast_id) do update set seated_at = now()
  returning * into r;
  if v.main_cast_id is null then
    update public.night_visit set main_cast_id = p_cast, updated_at = now() where id = v.id;
  end if;
  return r;
end;
$$;

notify pgrst, 'reload schema';
