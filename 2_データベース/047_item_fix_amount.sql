-- ============================================================================
--  ナイトだんどり / 会計後でも、金額のちがう品目に直せるように（2026-12-30）
--  047_item_fix_amount.sql
--
--  貼り付け先： SQL Editor（001 … 046 のあと）。何度流しても壊れません。
--
--  046 では、会計ずみの伝票は同じ金額の品目にだけ直せた。ここでは金額がちがっても直せるようにする。
--   ・品目を付け替えると、伝票の小計・サービス料・合計（千円丸めも）が計算し直される
--   ・合計が変わったぶん（差額）は、店長が選んだ支払い方法（現金 / カード）の受け取り額に足し引きする
--   ・その日をもう締めてあったら、締めを外す（売上が変わるので、締め直してもらう）
--   ・前と後の品目・金額・合計・差額を audit_log に残す
-- ============================================================================
\set ON_ERROR_STOP on

drop function if exists public.night_item_fix_menu(uuid, uuid, text);

create or replace function public.night_item_fix_menu(
  p_item uuid, p_menu uuid, p_note text default null, p_pay text default null)
returns jsonb
language plpgsql security definer set search_path = public, app
as $$
declare me public.staff; i public.night_visit_item; v public.night_visit; v2 public.night_visit; m public.night_menu;
        v_amount integer; v_back integer; v_diff integer := 0; v_new integer; n_close integer := 0; pid uuid;
begin
  select * into me from app.me();
  if me.id is null or not app.is_boss() then raise exception '注文を直せるのは、店長（管理者）だけです'; end if;
  select * into i from public.night_visit_item where id = p_item;
  if not found then raise exception '注文が見つかりません'; end if;
  select * into v from public.night_visit where id = i.visit_id for update;
  if not app.can_store(v.store_id) then raise exception 'この店舗を操作する権限がありません'; end if;
  select * into m from public.night_menu where id = p_menu and store_id = v.store_id;
  if not found then raise exception 'メニューが見つかりません'; end if;
  if p_pay is not null and p_pay not in ('cash', 'card') then raise exception '差額の支払い方法は、現金かカードです'; end if;

  v_amount := m.unit_price * i.quantity;
  v_back := case when i.cast_id is not null
                 then m.back_amount * i.quantity + floor(v_amount * m.back_rate / 100.0)::integer
                 else 0 end;

  update public.night_visit_item
     set menu_id = m.id, category = m.category, name = m.name, unit_price = m.unit_price, amount = v_amount,
         service_apply = m.service_apply, tax_apply = m.tax_apply, back_amount = v_back
   where id = i.id;

  -- 合計を計算し直す（明細のトリガでも走るが、ここで確実に）
  v2 := public.night_recalc_visit(v.id);

  if v.status <> 'open' then
    v_diff := v2.total - (coalesce(v.paid_cash, 0) + coalesce(v.paid_card, 0) + coalesce(v.paid_credit, 0));
    if v_diff <> 0 then
      if p_pay is null then
        raise exception '合計が % 円変わります（% 円 → % 円）。差額を現金・カードのどちらで調整するか選んでください',
          v_diff, v.total, v2.total;
      end if;
      v_new := (case when p_pay = 'cash' then coalesce(v.paid_cash, 0) else coalesce(v.paid_card, 0) end) + v_diff;
      if v_new < 0 then
        raise exception '% の受け取りは % 円なので、% 円は引ききれません。もう一方の支払い方法を選んでください',
          case when p_pay = 'cash' then '現金' else 'カード' end,
          case when p_pay = 'cash' then coalesce(v.paid_cash, 0) else coalesce(v.paid_card, 0) end, -v_diff;
      end if;

      if p_pay = 'cash' then update public.night_visit set paid_cash = v_new where id = v.id;
      else                   update public.night_visit set paid_card = v_new where id = v.id; end if;

      -- 支払いの明細も合わせる（その方法の行をまとめて 1 行に）
      delete from public.night_payment where visit_id = v.id and method = p_pay;
      if v_new > 0 then
        insert into public.night_payment(tenant_id, store_id, visit_id, method, amount, memo, created_by)
        values (v.tenant_id, v.store_id, v.id, p_pay, v_new, '注文の直しで調整', me.id);
      end if;

      -- その日を締めてあったら、締めを外す
      delete from public.night_daily_close where store_id = v.store_id and business_date = v.business_date;
      get diagnostics n_close = row_count;
    end if;
  end if;

  insert into public.audit_log(tenant_id, store_id, staff_id, action, target, target_id, detail)
  values (v.tenant_id, v.store_id, me.id, 'item_fix_menu', 'night_visit_item', i.id::text,
          jsonb_build_object('table_no', v.table_no, 'business_date', v.business_date, 'status', v.status,
                             'before', i.name, 'after', m.name, 'amount_before', i.amount, 'amount_after', v_amount,
                             'total_before', v.total, 'total_after', v2.total, 'diff', v_diff, 'pay', p_pay,
                             'reopened_day', n_close > 0, 'note', nullif(btrim(coalesce(p_note, '')), '')));
  return jsonb_build_object('ok', true, 'before', i.name, 'after', m.name, 'diff', v_diff,
    'total_before', v.total, 'total_after', v2.total, 'reopened_day', n_close > 0,
    'message', '「' || i.name || '」を「' || m.name || '」に直しました'
      || case when v_diff <> 0 then '。合計 ' || v.total || ' 円 → ' || v2.total || ' 円（'
              || case when p_pay = 'cash' then '現金' else 'カード' end
              || case when v_diff > 0 then 'で ' || v_diff || ' 円 追加で受け取り' else 'から ' || (-v_diff) || ' 円 お返し' end || '）' else '' end
      || case when n_close > 0 then '。' || to_char(v.business_date, 'FMMM月FMDD日') || ' の締めは外れたので、締め直してください' else '' end);
end;
$$;
grant execute on function public.night_item_fix_menu(uuid, uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
