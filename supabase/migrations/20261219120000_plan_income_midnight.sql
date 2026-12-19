-- Investment plans: the daily income is paid at 12am each day (midnight in platform_timezone,
-- Ghana time), not 24 hours after the purchase. The first one comes at the first midnight after
-- buying. The number of days and the total are the same, and no payment comes later than it did
-- under the 24-hour rule. Safe to paste more than once.

-- When the income after p_days_paid days is due: midnight at the start of that day.
create or replace function public.plan_next_income(p_started timestamptz, p_days_paid int) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select ((p_started at time zone z.tz)::date + p_days_paid + 1)::timestamp at time zone z.tz
    from (select coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra') as tz) z
$$;
revoke all on function public.plan_next_income(timestamptz, int) from public, anon, authenticated;

-- Pays a bought plan its daily income for every midnight since it was bought that hasn't been
-- paid yet (up to its number of days) and completes it after the last day. Returns the amount paid.
create or replace function public.plan_settle_order(p_order public.plan_orders) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text := coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  v_due int := least(p_order.days, (now() at time zone v_tz)::date - (p_order.started_at at time zone v_tz)::date);
  v_new int := v_due - p_order.days_paid;
  v_amount numeric(14, 2);
begin
  if p_order.status <> 'active' or v_new <= 0 then
    return 0;
  end if;
  v_amount := v_new * p_order.daily_income;
  update public.plan_orders
     set days_paid = v_due,
         earned = earned + v_amount,
         status = case when v_due >= days then 'completed' else 'active' end,
         next_income_at = case when v_due >= days then null else public.plan_next_income(started_at, v_due) end,
         completed_at = case when v_due >= days then now() end
   where id = p_order.id and status = 'active' and days_paid = p_order.days_paid;
  if not found then
    return 0;
  end if;
  perform public.wallet_apply(p_order.user_id, v_amount, 'yield', 'plan:' || left(p_order.id::text, 8),
    p_order.plan_name || ', day ' || case when v_new = 1 then v_due::text else (p_order.days_paid + 1) || '-' || v_due end
    || ' of ' || p_order.days);
  return v_amount;
end;
$$;

-- Buys a plan with the wallet balance. Its first daily income comes at the next midnight.
create or replace function public.plan_buy(p_plan uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_plan public.investment_plans;
  v_id uuid := gen_random_uuid();
  v_balance numeric;
begin
  select * into v_plan from public.investment_plans where id = p_plan for share;
  if not found or v_plan.status = 'hidden' then
    raise exception 'plan_not_found';
  end if;
  if v_plan.status <> 'open' then
    raise exception 'plan_closed';
  end if;
  if v_plan.max_per_user is not null then
    perform pg_advisory_xact_lock(hashtextextended('apex:plan:' || v_uid || ':' || v_plan.id, 0));
    if (select count(*) from public.plan_orders where user_id = v_uid and plan_id = v_plan.id) >= v_plan.max_per_user then
      raise exception 'plan_limit_reached';
    end if;
  end if;
  v_balance := public.wallet_apply(v_uid, -v_plan.price, 'stake', 'plan:' || left(v_id::text, 8), 'Bought ' || v_plan.name);
  insert into public.plan_orders (id, user_id, plan_id, plan_name, tier, icon, price, daily_income, days, next_income_at)
  values (v_id, v_uid, v_plan.id, v_plan.name, v_plan.tier, v_plan.icon, v_plan.price, v_plan.daily_income, v_plan.days,
          public.plan_next_income(now(), 0));
  return jsonb_build_object('order_id', v_id, 'balance', v_balance);
end;
$$;

-- Plans already running move to midnight. One bought before today whose income for today hasn't
-- been paid yet is due now, so it is paid within a minute of pasting this.
update public.plan_orders
   set next_income_at = public.plan_next_income(started_at, days_paid)
 where status = 'active' and next_income_at is distinct from public.plan_next_income(started_at, days_paid);
