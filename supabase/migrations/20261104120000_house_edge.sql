-- =============================================================================
-- House edge (2026-11-04)
--
-- Every game keeps a set share of the stakes for the house on average: the `edge` of each game
-- in the game_limits setting (0.05 = 5%, at most 0.25), set in Admin > Settings > Game stakes.
-- It is the same for every player and every stake, and players see the payouts.
--
-- 1. Aviator: crash points are (1 - edge) / (1 - u), so cashing out at any multiplier pays
--    back 1 - edge of the stakes on average. It was a fixed 1%; the default is now 3%.
-- 2. Red or Black: every card comes from a freshly shuffled deck, so red and black are always
--    an even chance. Dealing through one 52-card deck per player let anyone who counted the
--    cards know the colour of the last ones. A right guess pays 2 x (1 - edge): 1.90x at the
--    default 5%.
-- 3. Bottle Flip: a bottle that lands upright stays up with a chance of (1 - edge) / 2 and
--    wobbles over otherwise, so even a flick that always lands pays back at most 1 - edge.
--    Staying up still pays 2x. Default 5%.
--
-- Run once in the Supabase SQL Editor after the earlier migrations. Safe to run again: edges
-- the admin has set are kept.
-- =============================================================================

set check_function_bodies = off;

-- Settings ---------------------------------------------------------------------

update public.app_settings
   set value = (
         select jsonb_object_agg(g.key, case
                  when jsonb_typeof(g.value) <> 'object' or g.value ? 'edge' then g.value
                  else g.value || jsonb_build_object('edge', case g.key when 'aviator' then 0.03 else 0.05 end)
                end)
           from jsonb_each(value) g),
       description = 'Smallest and largest stake per round (GHS), and the house edge: the share of the stakes the game keeps on average (0.05 = 5%, at most 0.25).',
       updated_at = now()
 where key = 'game_limits' and jsonb_typeof(value) = 'object'
   and exists (select 1 from jsonb_each(value) g where jsonb_typeof(g.value) = 'object' and not g.value ? 'edge');

-- An edge must be a number from 0 to 0.25, however the setting is written.
create or replace function public.app_settings_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.key = 'game_limits' and jsonb_typeof(new.value) = 'object' and exists (
    select 1 from jsonb_each(new.value) g
     where jsonb_typeof(g.value) = 'object' and g.value ? 'edge'
       and case when jsonb_typeof(g.value -> 'edge') = 'number'
                then (g.value ->> 'edge')::numeric not between 0 and 0.25
                else true end
  ) then
    raise exception 'invalid_setting_value';
  end if;
  return new;
end;
$$;

drop trigger if exists app_settings_check on public.app_settings;
create trigger app_settings_check
before insert or update on public.app_settings
for each row execute function public.app_settings_check();

-- A game's house edge, 0 when it isn't set.
create or replace function public.house_edge(p_game text) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when jsonb_typeof(public.setting('game_limits') -> p_game -> 'edge') = 'number'
              then least(0.25, greatest(0, (public.setting('game_limits') -> p_game ->> 'edge')::numeric))
              else 0 end
$$;

-- Aviator -----------------------------------------------------------------------
-- Crash points: (1 - edge) / (1 - u), rounded down to cents and capped at 1000x. The chance of
-- reaching a multiplier x is (1 - edge) / x, so whatever the cash-out, the stakes come back
-- times 1 - edge on average. At 3% about 4% of rounds end at 1.00x.

create or replace function public.aviator_crash_point() returns numeric
language sql volatile set search_path = '' as $$
  select greatest(1.00, least(1000.00,
           floor(((1 - public.house_edge('aviator')) / (1 - public.secure_random())) * 100) / 100))::numeric(10, 2)
$$;

-- Red or Black ------------------------------------------------------------------
-- public.rb_decks (one deck per player, dealt a card at a time) is no longer used.

-- What a right guess pays per unit staked: 2 x (1 - edge), to the cent.
create or replace function public.rb_payout_rate() returns numeric
language sql stable security definer set search_path = '' as $$
  select round(2 * (1 - public.house_edge('red_or_black')), 2)
$$;

create or replace function public.rb_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_recent jsonb;
begin
  select coalesce(jsonb_agg(c.card order by c.id desc), '[]'::jsonb) into v_recent
    from (select id, detail ->> 'card' as card from public.game_rounds
           where user_id = v_uid and game = 'red_or_black' order by id desc limit 16) as c;
  return jsonb_build_object(
    'rate', public.rb_payout_rate(),
    'deck_left', 52,
    'recent', v_recent,
    'stats', public.game_stats_json(v_uid, 'red_or_black'));
end;
$$;

create or replace function public.rb_play(p_stake numeric, p_pick text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_rate numeric := public.rb_payout_rate();
  v_stake numeric(14, 2);
  v_card text;
  v_color text;
  v_won boolean;
  v_payout numeric(14, 2) := 0;
  v_balance numeric;
  v_stats jsonb;
begin
  if p_pick is null or p_pick not in ('red', 'black') then
    raise exception 'invalid_pick';
  end if;
  v_stake := public.check_stake('red_or_black', p_stake);
  v_balance := public.wallet_apply(v_uid, -v_stake, 'bet', 'red_or_black');

  -- The top card of a freshly shuffled deck.
  v_card := (public.shuffled_deck())[1];
  v_color := case when right(v_card, 1) in ('H', 'D') then 'red' else 'black' end;
  v_won := v_color = p_pick;
  if v_won then
    v_payout := round(v_stake * v_rate, 2);
    v_balance := public.wallet_apply(v_uid, v_payout, 'win', 'red_or_black');
  end if;

  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (v_uid, 'red_or_black', v_stake, v_payout, v_won,
          jsonb_build_object('card', v_card, 'pick', p_pick, 'rate', v_rate));
  v_stats := public.record_game_stats(v_uid, 'red_or_black', v_won);

  return jsonb_build_object(
    'card', v_card, 'color', v_color, 'won', v_won, 'stake', v_stake, 'payout', v_payout, 'rate', v_rate,
    'balance', v_balance, 'deck_left', 52, 'stats', v_stats);
end;
$$;

-- The lobby promised "Double x2".
update public.games set tag = '50/50 Pick' where slug = 'red-or-black' and tag = 'Double x2';

-- Bottle Flip -------------------------------------------------------------------
-- The app server replays the flick and passes p_won: whether the bottle landed upright.

-- The chance that a bottle that landed upright stays up.
create or replace function public.bottle_flip_stay_chance() returns numeric
language sql stable security definer set search_path = '' as $$
  select (1 - public.house_edge('bottle_flip')) / 2
$$;

create or replace function public.bottle_flip_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
begin
  return jsonb_build_object(
    'stats', public.game_stats_json(v_uid, 'bottle_flip'),
    'rate', 2,
    'stay_chance', public.bottle_flip_stay_chance());
end;
$$;

create or replace function public.bottle_flip_settle(
  p_user uuid, p_session uuid, p_stake numeric, p_won boolean, p_detail jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_stake numeric(14, 2);
  v_landed boolean := coalesce(p_won, false);
  v_stays boolean;
  v_payout numeric(14, 2) := 0;
  v_balance numeric;
  v_stats jsonb;
begin
  select status into v_status from public.profiles where id = p_user;
  if v_status is null then
    raise exception 'profile_missing';
  end if;
  if v_status <> 'active' then
    raise exception 'account_suspended';
  end if;
  if p_session is null or not public.session_verified(p_user, p_session) then
    raise exception 'device_not_verified';
  end if;
  v_stake := public.check_stake('bottle_flip', p_stake);
  v_balance := public.wallet_apply(p_user, -v_stake, 'bet', 'bottle_flip');

  v_stays := v_landed and public.secure_random() < public.bottle_flip_stay_chance();
  if v_stays then
    v_payout := v_stake * 2;
    v_balance := public.wallet_apply(p_user, v_payout, 'win', 'bottle_flip');
  end if;

  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (p_user, 'bottle_flip', v_stake, v_payout, v_stays,
          coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('landed', v_landed, 'tipped', v_landed and not v_stays));
  v_stats := public.record_game_stats(p_user, 'bottle_flip', v_stays);
  return jsonb_build_object(
    'won', v_stays, 'landed', v_landed, 'tipped', v_landed and not v_stays,
    'stake', v_stake, 'payout', v_payout, 'balance', v_balance, 'stats', v_stats);
end;
$$;

-- Privileges: the new helpers are server-only (the game functions above keep their grants).
do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('app_settings_check', 'house_edge', 'rb_payout_rate', 'bottle_flip_stay_chance')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;
