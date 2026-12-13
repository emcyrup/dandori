-- ============================================================================
--  ナイトだんどり / 売上の画面で、その場で内訳を見る（2026-12-13）
--  043_sales_drill.sql
--
--  貼り付け先： SQL Editor（001 … 042 のあと）。何度流しても壊れません。
--
--   1. night_sales_cast_detail … キャスト1人の、期間の根拠（指名の卓・バックの付いた注文・勤務した日と時間・手当）
--   2. night_sales_menu        … 品目ごとの数量と金額（セット何回・ピッチャー何個・ボトル何本）
--  どちらも「売上」を使える人だけ（店長、または 設定 → 権限 で売上を許可されたスタッフ）
-- ============================================================================
\set ON_ERROR_STOP on

create or replace function public.night_sales_cast_detail(p_cast uuid, p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path = public, app
as $$
declare c public.night_cast;
begin
  select * into c from public.night_cast where id = p_cast;
  if not found then raise exception 'キャストが見つかりません'; end if;
  if not app.can_store(c.store_id) then raise exception 'この店舗を見る権限がありません'; end if;
  if not app.can_feature('sales.html', false) then
    raise exception '売上は、店長（または設定 → 権限 で「売上」を許可された方）だけが見られます';
  end if;

  return jsonb_build_object(
    'name', c.name,
    -- 指名の卓：小計と、自分の取り分（人数で折半）
    'visits', coalesce((
      select jsonb_agg(jsonb_build_object(
               'visit_id', v.id, 'date', v.business_date, 'table_no', v.table_no,
               'guest', coalesce(cu.name, v.guest_name),
               'in', to_char(v.entered_at at time zone 'Asia/Tokyo', 'HH24:MI'),
               'subtotal', v.subtotal, 'total', v.total,
               'people', (select count(*) from public.night_visit_cast x where x.visit_id = v.id),
               'share', round(s.sales)::integer) order by v.business_date, v.entered_at)
        from app.seat_shares(c.store_id, p_from, p_to) s
        join public.night_visit v on v.id = s.visit_id
        left join public.night_customer cu on cu.id = v.customer_id
       where s.cast_id = p_cast), '[]'::jsonb),
    -- バックの付いた注文（指名卓は人数で割ったぶん、フリー卓は選ばれたぶん）
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'date', v.business_date, 'table_no', v.table_no, 'category', i.category,
               'label', app.item_label(i.category), 'name', i.name, 'quantity', i.quantity,
               'amount', i.amount, 'back', i.back_amount,
               'free', not exists (select 1 from public.night_visit_cast x where x.visit_id = v.id and x.cast_id = p_cast))
               order by v.business_date, i.punched_at)
        from app.item_credit i
        join public.night_visit v on v.id = i.visit_id
       where i.cast_id = p_cast and v.status = 'closed' and v.business_date between p_from and p_to), '[]'::jsonb),
    -- 勤務した日と時間
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
               'date', a.business_date,
               'in', to_char(a.clock_in at time zone 'Asia/Tokyo', 'HH24:MI'),
               'out', to_char(a.clock_out at time zone 'Asia/Tokyo', 'HH24:MI'),
               'minutes', case when a.clock_in is not null and a.clock_out is not null
                               then greatest(extract(epoch from (a.clock_out - a.clock_in))::integer / 60, 0) else 0 end)
               order by a.business_date)
        from public.night_attendance a
       where a.cast_id = p_cast and a.business_date between p_from and p_to and a.clock_in is not null), '[]'::jsonb),
    -- 手当（22時IN など）
    'allowances', coalesce((
      select jsonb_agg(jsonb_build_object('date', j.business_date, 'name', j.name, 'amount', j.amount, 'memo', j.memo)
               order by j.business_date)
        from public.night_adjustment j
       where j.cast_id = p_cast and j.kind = 'allowance' and j.business_date between p_from and p_to), '[]'::jsonb)
  );
end;
$$;
grant execute on function public.night_sales_cast_detail(uuid, date, date) to authenticated;

create or replace function public.night_sales_menu(p_store uuid, p_from date, p_to date, p_category text default null)
returns table (category text, label text, name text, quantity integer, amount integer, visits integer)
language plpgsql stable security definer set search_path = public, app
as $$
#variable_conflict use_column
begin
  if not app.can_store(p_store) then raise exception 'この店舗を見る権限がありません'; end if;
  if not app.can_feature('sales.html', false) then
    raise exception '売上は、店長（または設定 → 権限 で「売上」を許可された方）だけが見られます';
  end if;
  return query
  select i.category, app.item_label(i.category), i.name,
         sum(i.quantity)::integer, sum(i.amount)::integer, count(distinct i.visit_id)::integer
    from public.night_visit_item i
    join public.night_visit v on v.id = i.visit_id
   where i.store_id = p_store and v.status = 'closed'
     and v.business_date between p_from and p_to
     and (p_category is null or i.category = p_category)
   group by i.category, i.name
   order by sum(i.amount) desc, i.name;
end;
$$;
grant execute on function public.night_sales_menu(uuid, date, date, text) to authenticated;

notify pgrst, 'reload schema';
