-- ============================================================================
--  ナイトだんどり / 会計後の伝票の「付け先」を店長が直す（2026-12-28）
--  045_visit_fix.sql
--
--  貼り付け先： SQL Editor（001 … 044 のあと）。何度流しても壊れません。
--
--  まちがえて付けた・本当は歩合に付けない・本当は付かないけれど付けてあげたい、というときに、
--  店長（管理者）だけが、開いている伝票も会計ずみの伝票も直せる。
--   ・night_visit_fix_casts … 指名キャストを入れ替える（空にすればフリー卓。だれの売上にもならない）
--   ・night_item_fix_cast   … フリー卓の注文 1 件のバック先を変える・外す
--  金額（小計・合計・支払い）は変わらない。変わるのは、だれの売上・バックになるかだけ。
--  直した記録は audit_log に残る（だれが・いつ・前と後）。
-- ============================================================================
\set ON_ERROR_STOP on

create or replace function public.night_visit_fix_casts(p_visit uuid, p_casts uuid[], p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; v public.night_visit; st public.store; v_before text; v_after text; v_ids uuid[]; n integer;
begin
  select * into me from app.me();
  if me.id is null or not app.is_boss() then raise exception '伝票の付け先を直せるのは、店長（管理者）だけです'; end if;
  select * into v from public.night_visit where id = p_visit;
  if not found then raise exception '伝票が見つかりません'; end if;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;
  select * into st from public.store where id = v.store_id;

  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_casts, '{}'::uuid[])) x where x is not null;
  select count(*) into n from public.night_cast c where c.store_id = v.store_id and c.id = any(v_ids);
  if n <> coalesce(array_length(v_ids, 1), 0) then raise exception 'この店舗にいないキャストが入っています'; end if;

  select coalesce(string_agg(c.name, '・' order by vc.seated_at), 'フリー卓') into v_before
    from public.night_visit_cast vc join public.night_cast c on c.id = vc.cast_id where vc.visit_id = v.id;

  delete from public.night_visit_cast where visit_id = v.id and not (cast_id = any(v_ids));
  insert into public.night_visit_cast(tenant_id, store_id, visit_id, cast_id, seated_by)
  select v.tenant_id, v.store_id, v.id, x, me.id from unnest(v_ids) x
  on conflict (visit_id, cast_id) do nothing;
  update public.night_visit
     set main_cast_id = (select vc.cast_id from public.night_visit_cast vc where vc.visit_id = v.id order by vc.seated_at limit 1),
         updated_at = now()
   where id = v.id;

  -- 指名卓になったら、注文ごとのバック先は外す（卓のバックだけ）。フリー卓に戻しても、注文のバックは自動では付けない
  if coalesce(array_length(v_ids, 1), 0) > 0 and coalesce(st.seat_split, false)
     and st.table_back_only_from is not null and v.business_date >= st.table_back_only_from then
    update public.night_visit_item set cast_id = null, back_amount = 0 where visit_id = v.id and (cast_id is not null or back_amount <> 0);
  end if;

  -- ○時IN の手当を付け直す（会計ずみの伝票だけ）
  if to_regprocedure('app.visit_early_in(uuid)') is not null then perform app.visit_early_in(v.id); end if;

  select coalesce(string_agg(c.name, '・' order by vc.seated_at), 'フリー卓') into v_after
    from public.night_visit_cast vc join public.night_cast c on c.id = vc.cast_id where vc.visit_id = v.id;

  insert into public.audit_log(tenant_id, store_id, staff_id, action, target, target_id, detail)
  values (v.tenant_id, v.store_id, me.id, 'visit_fix_casts', 'night_visit', v.id::text,
          jsonb_build_object('table_no', v.table_no, 'business_date', v.business_date, 'status', v.status,
                             'before', v_before, 'after', v_after, 'note', nullif(btrim(coalesce(p_note, '')), '')));
  return jsonb_build_object('ok', true, 'before', v_before, 'after', v_after,
    'message', '付け先を「' || v_before || '」から「' || v_after || '」に直しました'
               || case when exists (select 1 from public.night_payroll pr
                                     where pr.store_id = v.store_id and v.business_date between pr.period_from and pr.period_to)
                       then '。この日を含む給与はもう確定ずみです。給与の画面で試算し直して、確定し直してください' else '' end);
end;
$$;
grant execute on function public.night_visit_fix_casts(uuid, uuid[], text) to authenticated;

create or replace function public.night_item_fix_cast(p_item uuid, p_cast uuid, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; i public.night_visit_item; v public.night_visit; m public.night_menu;
        v_back integer := 0; v_before text; v_after text;
begin
  select * into me from app.me();
  if me.id is null or not app.is_boss() then raise exception '注文のバック先を直せるのは、店長（管理者）だけです'; end if;
  select * into i from public.night_visit_item where id = p_item;
  if not found then raise exception '注文が見つかりません'; end if;
  select * into v from public.night_visit where id = i.visit_id;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;
  if exists (select 1 from public.night_visit_cast x where x.visit_id = v.id) then
    raise exception '指名卓は卓のバックだけです。注文ごとのバックは付けられません（フリー卓にしてから付けてください）';
  end if;
  if p_cast is not null and not exists (select 1 from public.night_cast c where c.id = p_cast and c.store_id = v.store_id) then
    raise exception 'キャストが見つかりません';
  end if;

  if p_cast is not null then
    select * into m from public.night_menu where id = i.menu_id;
    -- バック額は料金マスタの率から。料金マスタから消えた品目は、もとのバック額があればそれを使う
    v_back := case when m.id is not null then m.back_amount * i.quantity + floor(i.amount * m.back_rate / 100.0)::integer
                   else i.back_amount end;
  end if;
  select coalesce((select name from public.night_cast where id = i.cast_id), 'なし') into v_before;
  select coalesce((select name from public.night_cast where id = p_cast), 'なし') into v_after;

  update public.night_visit_item set cast_id = p_cast, back_amount = coalesce(v_back, 0) where id = i.id;

  insert into public.audit_log(tenant_id, store_id, staff_id, action, target, target_id, detail)
  values (v.tenant_id, v.store_id, me.id, 'item_fix_cast', 'night_visit_item', i.id::text,
          jsonb_build_object('table_no', v.table_no, 'business_date', v.business_date, 'item', i.name,
                             'before', v_before, 'after', v_after, 'back', coalesce(v_back, 0),
                             'note', nullif(btrim(coalesce(p_note, '')), '')));
  return jsonb_build_object('ok', true, 'before', v_before, 'after', v_after, 'back', coalesce(v_back, 0));
end;
$$;
grant execute on function public.night_item_fix_cast(uuid, uuid, text) to authenticated;

-- その日の伝票の一覧に、直すための id を足す（指名キャストの id・注文の id とバック先の id）
do $$
declare o oid; src text; sig text := 'app.night_sales_visits_core041(uuid,date)';
begin
  o := coalesce(to_regprocedure(sig), to_regprocedure('public.night_sales_visits(uuid,date)'));
  select prosrc into src from pg_proc where oid = o;
  if position('cast_ids' in src) = 0 then
    src := replace(src, $r$'subtotal', v.subtotal,$r$,
      $r$'cast_ids', coalesce((select jsonb_agg(vc.cast_id order by vc.seated_at) from public.night_visit_cast vc where vc.visit_id = v.id), '[]'::jsonb),
      'subtotal', v.subtotal,$r$);
    src := replace(src, $r$'name', i.name, 'category', i.category,$r$,
      $r$'id', i.id, 'cast_id', i.cast_id, 'back', i.back_amount, 'name', i.name, 'category', i.category,$r$);
    if position('cast_ids' in src) = 0 or position($r$'id', i.id$r$ in src) = 0 then
      raise exception 'night_sales_visits に id を足せませんでした';
    end if;
    execute format('create or replace function %s(p_store uuid, p_date date) returns jsonb
      language plpgsql stable security definer set search_path = public, app as %L',
      case when to_regprocedure(sig) is not null then 'app.night_sales_visits_core041' else 'public.night_sales_visits' end, src);
  end if;
end $$;

notify pgrst, 'reload schema';
