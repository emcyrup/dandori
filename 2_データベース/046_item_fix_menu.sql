-- ============================================================================
--  ナイトだんどり / 会計後に、打ちまちがえた注文を正しい品目に直す（2026-12-29）
--  046_item_fix_menu.sql
--
--  貼り付け先： SQL Editor（001 … 045 のあと）。何度流しても壊れません。
--
--  ちがうメニューを同じ金額で打ってしまったとき、店長（管理者）があとから正しい品目に直す。
--   ・会計ずみの伝票：金額（単価 × 数）と、サービス料・税の掛け方が同じ品目にだけ直せる
--     （合計と支払いが変わらないように。金額がちがうなら、締めを解除して打ち直す）
--   ・開いている伝票：どの品目にも直せる（合計は計算し直される）
--  種類（ドリンク・ボトル・シャンパン…）と名前が変わるので、売上の内訳・品目ごとの数が正しくなる。
--  フリー卓でバック先が付いている注文は、新しい品目のバック率で計算し直す。記録は audit_log に残る。
-- ============================================================================
\set ON_ERROR_STOP on

create or replace function public.night_item_fix_menu(p_item uuid, p_menu uuid, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; i public.night_visit_item; v public.night_visit; m public.night_menu;
        v_amount integer; v_back integer;
begin
  select * into me from app.me();
  if me.id is null or not app.is_boss() then raise exception '注文を直せるのは、店長（管理者）だけです'; end if;
  select * into i from public.night_visit_item where id = p_item;
  if not found then raise exception '注文が見つかりません'; end if;
  select * into v from public.night_visit where id = i.visit_id;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;
  select * into m from public.night_menu where id = p_menu and store_id = v.store_id;
  if not found then raise exception 'メニューが見つかりません'; end if;

  v_amount := m.unit_price * i.quantity;
  if v.status <> 'open' then
    if v_amount <> i.amount then
      raise exception '会計ずみの伝票は、同じ金額の品目にだけ直せます（いま % 円 → % は % 円）。金額がちがうときは、締めを解除して打ち直してください',
        i.amount, m.name, v_amount;
    end if;
    if m.service_apply is distinct from i.service_apply or m.tax_apply is distinct from i.tax_apply then
      raise exception '「%」はサービス料・税の掛け方がちがうので、会計ずみの伝票では直せません', m.name;
    end if;
  end if;

  -- バック：だれかに付いている注文（フリー卓）は、新しい品目の率で。付いていなければ 0 のまま
  v_back := case when i.cast_id is not null
                 then m.back_amount * i.quantity + floor(v_amount * m.back_rate / 100.0)::integer
                 else 0 end;

  update public.night_visit_item
     set menu_id = m.id, category = m.category, name = m.name, unit_price = m.unit_price, amount = v_amount,
         service_apply = m.service_apply, tax_apply = m.tax_apply, back_amount = v_back
   where id = i.id;

  insert into public.audit_log(tenant_id, store_id, staff_id, action, target, target_id, detail)
  values (v.tenant_id, v.store_id, me.id, 'item_fix_menu', 'night_visit_item', i.id::text,
          jsonb_build_object('table_no', v.table_no, 'business_date', v.business_date, 'status', v.status,
                             'before', i.name, 'after', m.name, 'amount', v_amount,
                             'note', nullif(btrim(coalesce(p_note, '')), '')));
  return jsonb_build_object('ok', true, 'before', i.name, 'after', m.name,
    'message', '「' || i.name || '」を「' || m.name || '」に直しました');
end;
$$;
grant execute on function public.night_item_fix_menu(uuid, uuid, text) to authenticated;

-- その日の伝票の一覧に、品目を直すための値（単価・サービス料・税の掛け方）を足す
do $$
declare o oid; src text; sig text := 'app.night_sales_visits_core041(uuid,date)';
begin
  o := coalesce(to_regprocedure(sig), to_regprocedure('public.night_sales_visits(uuid,date)'));
  select prosrc into src from pg_proc where oid = o;
  if position('service_apply' in src) = 0 then
    src := replace(src, $r$'id', i.id, 'cast_id', i.cast_id,$r$,
      $r$'id', i.id, 'menu_id', i.menu_id, 'service_apply', i.service_apply, 'tax_apply', i.tax_apply, 'cast_id', i.cast_id,$r$);
    if position('service_apply' in src) = 0 then raise exception 'night_sales_visits を直せませんでした（045 のあとに流してください）'; end if;
    execute format('create or replace function %s(p_store uuid, p_date date) returns jsonb
      language plpgsql stable security definer set search_path = public, app as %L',
      case when to_regprocedure(sig) is not null then 'app.night_sales_visits_core041' else 'public.night_sales_visits' end, src);
  end if;
end $$;

notify pgrst, 'reload schema';
