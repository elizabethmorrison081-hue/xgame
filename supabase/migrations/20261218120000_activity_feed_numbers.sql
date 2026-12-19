-- The lobby's "Live" strip: players are shown by part of their phone number
-- ("+23354XXXXXX76") instead of their name, and paid withdrawals are included.
-- Safe to paste more than once, before or after the app is deployed.

-- "+233541234576" -> "+23354XXXXXX76". At least four digits are always hidden, and the number of
-- Xs is always six, so it doesn't give away the length.
create or replace function public.mask_phone(p_phone text) returns text
language sql immutable set search_path = '' as $$
  select left(p_phone, least(6, greatest(length(p_phone) - 6, 1))) || 'XXXXXX' || right(p_phone, 2)
$$;
revoke all on function public.mask_phone(text) from public, anon, authenticated;

create index if not exists withdrawals_paid_idx on public.withdrawals (processed_at desc) where status = 'paid';

-- Real wins, paid withdrawals and investments from the last 7 days, newest first. At most three
-- for each player, so one busy player doesn't fill the strip. "name" is the masked number.
create or replace function public.activity_feed(p_limit int default 12) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', public.mask_phone(f.phone), 'kind', f.kind, 'amount', f.amount, 'game', f.game,
      'multiplier', f.multiplier, 'pool', f.pool, 'at', f.at) order by f.at desc), '[]'::jsonb)
  from (
    select p.phone, u.kind, u.amount, u.game, u.multiplier, u.pool, u.at
    from (
      select a.*, row_number() over (partition by a.user_id order by a.at desc) as nth
      from (
        select g.user_id, 'win' as kind, g.payout as amount, g.game, null::numeric as multiplier,
               null::text as pool, g.created_at as at
          from public.game_rounds g
         where g.won and g.created_at > now() - interval '7 days'
        union all
        select b.user_id, 'win', b.payout, 'aviator', b.cashout_multiplier, null, b.settled_at
          from public.aviator_bets b
         where b.status = 'cashed' and b.settled_at > now() - interval '7 days'
        union all
        select w.user_id, 'withdrawal', w.net_amount, null, null, null, w.processed_at
          from public.withdrawals w
         where w.status = 'paid' and w.processed_at > now() - interval '7 days'
        union all
        select i.user_id, 'stake', i.amount, null, null, ip.name, i.started_at
          from public.investments i
          join public.investment_pools ip on ip.id = i.pool_id
         where i.started_at > now() - interval '7 days'
        union all
        select o.user_id, 'stake', o.price, null, null, o.plan_name, o.started_at
          from public.plan_orders o
         where o.started_at > now() - interval '7 days'
      ) as a
    ) as u
    join public.profiles p on p.id = u.user_id
    where u.nth <= 3
    order by u.at desc
    limit least(greatest(coalesce(p_limit, 12), 1), 30)
  ) as f
$$;
