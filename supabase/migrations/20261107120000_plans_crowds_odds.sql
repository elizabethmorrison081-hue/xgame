-- =============================================================================
-- Investment plans, simulated crowds and game odds (2026-11-07)
--
-- 1. Game odds. Each game in the game_limits setting now has a win chance, set in Admin > Games:
--      Aviator       the chance the plane flies past 2x. Crash points are 2c / (1 - u), so the
--                    chance of reaching any x is 2c / x (c = 48.5% is the old 3% house edge).
--      Red or Black  the chance a guess is right (50% as before). The card shown is a random card
--                    of the colour that came up. A right guess pays `payout` (1.90x as before).
--      Bottle Flip   the chance an upright landing stays standing (47.5% as before), what a win
--                    pays (`payout`, 2x as before) and the `difficulty` of a clean landing (easy,
--                    normal, hard, expert), which the app server's physics replay uses.
--    The games show players their win chance and payout. The old `edge` values are converted.
--
-- 2. Simulated crowds. Players see hundreds of players on each game (the simulated_players
--    setting: min and max per game, busiest in the evening, platform time), plus the real ones,
--    and simulated bettors in Aviator's bet list. Admins see only the real numbers. The app
--    reports the screen it is on every 15 seconds (players_now), which also gives admins the
--    real count of players online. This replaces the Realtime presence channel.
--
-- 3. Investment plans, as in Kinetic. The admin creates packages: a price, a daily income and a
--    number of days (total return = daily income x days), a tier (Primary, Intermediate,
--    Advanced), an optional badge and a limit per player. Buying one takes the price from the
--    wallet; the daily income is paid every 24 hours after the purchase for the plan's days. A
--    plan's terms are copied into each purchase, so editing a plan never changes plans already
--    bought. The old staking pools are closed to new stakes (none were ever made).
--
-- Run once in the Supabase SQL Editor after the earlier migrations, then deploy the app. Safe to
-- run again: settings the admin has changed are kept.
-- =============================================================================

set check_function_bodies = off;

-- =============================================================================
-- 1. Game odds
-- =============================================================================

-- Whether a game_limits value has the right shape for the fields this migration adds (the
-- stake limits are checked by setting_valid). Used by the table trigger and by setting_valid.
create or replace function public.game_limits_ok(p_value jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_value) is distinct from 'object' then false else not exists (
    select 1 from jsonb_each(p_value) g
     where jsonb_typeof(g.value) <> 'object'
        or (g.value ? 'edge' and case when jsonb_typeof(g.value -> 'edge') = 'number'
                                      then (g.value ->> 'edge')::numeric not between 0 and 0.25 else true end)
        or (g.value ? 'win_chance' and case when jsonb_typeof(g.value -> 'win_chance') = 'number'
                                            then (g.value ->> 'win_chance')::numeric not between 0.01 and 0.99 else true end)
        or (g.value ? 'payout' and case when jsonb_typeof(g.value -> 'payout') = 'number'
                                        then (g.value ->> 'payout')::numeric not between 1.01 and 100 else true end)
        or (g.value ? 'difficulty' and coalesce(g.value ->> 'difficulty', '') not in ('easy', 'normal', 'hard', 'expert'))
  ) end
$$;

-- game_limits is checked however it is written (Admin screen or table editor).
create or replace function public.app_settings_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.key = 'game_limits' and not public.game_limits_ok(new.value) then
    raise exception 'invalid_setting_value';
  end if;
  return new;
end;
$$;

drop trigger if exists app_settings_check on public.app_settings;
create trigger app_settings_check
before insert or update on public.app_settings
for each row execute function public.app_settings_check();

-- The old house edges become win chances and payouts (values already converted are kept).
update public.app_settings s
   set value = (
         select jsonb_object_agg(g.key, case when jsonb_typeof(g.value) <> 'object' then g.value else
                  (g.value - 'edge')
                  || jsonb_build_object('win_chance', coalesce(g.value -> 'win_chance', to_jsonb(case
                       when g.key = 'red_or_black' then 0.5
                       else round((1 - case when jsonb_typeof(g.value -> 'edge') = 'number' then (g.value ->> 'edge')::numeric
                                            when g.key = 'aviator' then 0.03 else 0.05 end) / 2, 4) end)))
                  || case when g.key in ('red_or_black', 'bottle_flip') then jsonb_build_object('payout', coalesce(g.value -> 'payout', to_jsonb(case
                       when g.key = 'bottle_flip' then 2
                       else round(2 * (1 - case when jsonb_typeof(g.value -> 'edge') = 'number' then (g.value ->> 'edge')::numeric else 0.05 end), 2) end)))
                     else '{}'::jsonb end
                  || case when g.key = 'bottle_flip' then jsonb_build_object('difficulty', coalesce(g.value -> 'difficulty', '"normal"'::jsonb))
                     else '{}'::jsonb end
                end)
           from jsonb_each(s.value) g),
       description = 'Per game: the smallest and largest stake (GHS), the win chance (Aviator: the chance the plane flies past 2x; Bottle Flip: the chance an upright landing stays standing), what a win pays (Red or Black, Bottle Flip) and how clean a Bottle Flip landing must be (difficulty).',
       updated_at = now()
 where s.key = 'game_limits' and jsonb_typeof(s.value) = 'object'
   and exists (select 1 from jsonb_each(s.value) g
                where jsonb_typeof(g.value) = 'object'
                  and (g.value ? 'edge' or not g.value ? 'win_chance'
                       or (g.key in ('red_or_black', 'bottle_flip') and not g.value ? 'payout')
                       or (g.key = 'bottle_flip' and not g.value ? 'difficulty')));

-- One game's settings ('aviator', 'red_or_black', 'bottle_flip').
create or replace function public.game_cfg(p_game text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(public.setting('game_limits') -> p_game, '{}'::jsonb)
$$;

-- The chance a player wins a round, 1% to 99% (Aviator: of flying past 2x; Bottle Flip: that
-- an upright landing stays standing).
create or replace function public.game_win_chance(p_game text) returns numeric
language sql stable security definer set search_path = '' as $$
  select least(0.99, greatest(0.01, case
           when jsonb_typeof(c -> 'win_chance') = 'number' then (c ->> 'win_chance')::numeric
           when p_game = 'red_or_black' then 0.5
           when jsonb_typeof(c -> 'edge') = 'number' then (1 - (c ->> 'edge')::numeric) / 2
           when p_game = 'aviator' then 0.485
           else 0.475 end))
    from (select public.game_cfg(p_game) as c) s
$$;

-- What a win pays per unit staked (Red or Black, Bottle Flip).
create or replace function public.game_payout(p_game text) returns numeric
language sql stable security definer set search_path = '' as $$
  select round(least(100, greatest(1.01, case
           when jsonb_typeof(c -> 'payout') = 'number' then (c ->> 'payout')::numeric
           when p_game = 'red_or_black' and jsonb_typeof(c -> 'edge') = 'number' then 2 * (1 - (c ->> 'edge')::numeric)
           when p_game = 'red_or_black' then 1.9
           else 2 end)), 2)
    from (select public.game_cfg(p_game) as c) s
$$;

-- How clean a landing must be (Bottle Flip).
create or replace function public.game_difficulty(p_game text) returns text
language sql stable security definer set search_path = '' as $$
  select case when c ->> 'difficulty' in ('easy', 'normal', 'hard', 'expert') then c ->> 'difficulty' else 'normal' end
    from (select public.game_cfg(p_game) as c) s
$$;

-- The share of the stakes a game keeps on average (negative when players come out ahead). For
-- Bottle Flip it is the least the game keeps, from a player whose every flick lands upright.
create or replace function public.house_edge(p_game text) returns numeric
language sql stable security definer set search_path = '' as $$
  select case p_game
           when 'aviator' then 1 - 2 * public.game_win_chance('aviator')
           else 1 - public.game_win_chance(p_game) * public.game_payout(p_game) end
$$;

-- Aviator -----------------------------------------------------------------------
-- Crash points: 2c / (1 - u), rounded down to cents and capped at 1000x, with c the win chance:
-- the plane reaches any x with a chance of 2c / x.

create or replace function public.aviator_crash_point() returns numeric
language sql volatile set search_path = '' as $$
  select greatest(1.00, least(1000.00,
           floor((2 * public.game_win_chance('aviator') / (1 - public.secure_random())) * 100) / 100))::numeric(10, 2)
$$;

-- Red or Black ------------------------------------------------------------------

create or replace function public.rb_payout_rate() returns numeric
language sql stable security definer set search_path = '' as $$
  select public.game_payout('red_or_black')
$$;

-- A random card of one colour: red is hearts and diamonds, black is spades and clubs.
create or replace function public.random_card(p_color text) returns text
language sql volatile set search_path = '' as $$
  select (array['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'])[1 + floor(public.secure_random() * 13)::int]
      || case when p_color = 'red' then (array['H', 'D'])[1 + floor(public.secure_random() * 2)::int]
              else (array['S', 'C'])[1 + floor(public.secure_random() * 2)::int] end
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
    'win_chance', public.game_win_chance('red_or_black'),
    'deck_left', 52,
    'recent', v_recent,
    'stats', public.game_stats_json(v_uid, 'red_or_black'));
end;
$$;

-- The round is won with the game's win chance; the card turned over is a random card of the
-- colour that came up.
create or replace function public.rb_play(p_stake numeric, p_pick text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_rate numeric := public.rb_payout_rate();
  v_chance numeric := public.game_win_chance('red_or_black');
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

  v_won := public.secure_random() < v_chance;
  v_color := case when v_won then p_pick when p_pick = 'red' then 'black' else 'red' end;
  v_card := public.random_card(v_color);
  if v_won then
    v_payout := round(v_stake * v_rate, 2);
    v_balance := public.wallet_apply(v_uid, v_payout, 'win', 'red_or_black');
  end if;

  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (v_uid, 'red_or_black', v_stake, v_payout, v_won,
          jsonb_build_object('card', v_card, 'pick', p_pick, 'rate', v_rate, 'chance', v_chance));
  v_stats := public.record_game_stats(v_uid, 'red_or_black', v_won);

  return jsonb_build_object(
    'card', v_card, 'color', v_color, 'won', v_won, 'stake', v_stake, 'payout', v_payout, 'rate', v_rate,
    'win_chance', v_chance, 'balance', v_balance, 'deck_left', 52, 'stats', v_stats);
end;
$$;

-- Bottle Flip -------------------------------------------------------------------

create or replace function public.bottle_flip_stay_chance() returns numeric
language sql stable security definer set search_path = '' as $$
  select public.game_win_chance('bottle_flip')
$$;

create or replace function public.bottle_flip_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
begin
  return jsonb_build_object(
    'stats', public.game_stats_json(v_uid, 'bottle_flip'),
    'rate', public.game_payout('bottle_flip'),
    'stay_chance', public.bottle_flip_stay_chance(),
    'difficulty', public.game_difficulty('bottle_flip'));
end;
$$;

-- The app server replays the flick (at the game's difficulty) and passes p_won: whether the
-- bottle landed upright. It then stays standing with the win chance.
create or replace function public.bottle_flip_settle(
  p_user uuid, p_session uuid, p_stake numeric, p_won boolean, p_detail jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_stake numeric(14, 2);
  v_rate numeric := public.game_payout('bottle_flip');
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
    v_payout := round(v_stake * v_rate, 2);
    v_balance := public.wallet_apply(p_user, v_payout, 'win', 'bottle_flip');
  end if;

  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (p_user, 'bottle_flip', v_stake, v_payout, v_stays,
          coalesce(p_detail, '{}'::jsonb)
          || jsonb_build_object('landed', v_landed, 'tipped', v_landed and not v_stays, 'rate', v_rate));
  v_stats := public.record_game_stats(p_user, 'bottle_flip', v_stays);
  return jsonb_build_object(
    'won', v_stays, 'landed', v_landed, 'tipped', v_landed and not v_stays, 'rate', v_rate,
    'stake', v_stake, 'payout', v_payout, 'balance', v_balance, 'stats', v_stats);
end;
$$;

-- =============================================================================
-- Settings check (adds the game fields above and simulated_players)
-- =============================================================================

create or replace function public.setting_valid(p_key text, p_value jsonb) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  v_ok boolean := false;
  v_k text;
  v_num constant text := 'number';
begin
  case p_key
    when 'fx_ghs_per_usd' then
      v_ok := jsonb_typeof(p_value) = v_num and (p_value #>> '{}')::numeric > 0;
    when 'check_in_rewards' then
      v_ok := jsonb_typeof(p_value) = 'array' and jsonb_array_length(p_value) between 1 and 31
              and not exists (select 1 from jsonb_array_elements(p_value) e
                               where jsonb_typeof(e) <> v_num or (e #>> '{}')::numeric < 0);
    when 'referral_target' then
      v_ok := jsonb_typeof(p_value) = v_num and (p_value #>> '{}')::numeric between 1 and 1000
              and (p_value #>> '{}')::numeric = floor((p_value #>> '{}')::numeric);
    when 'referral_bonus', 'crypto_deposit_min_usd' then
      v_ok := jsonb_typeof(p_value) = v_num and (p_value #>> '{}')::numeric >= 0;
    when 'bonus_wagering' then
      v_ok := jsonb_typeof(p_value) = v_num and (p_value #>> '{}')::numeric between 0 and 50;
    when 'signup_max_per_ip_per_day' then
      v_ok := jsonb_typeof(p_value) = v_num and (p_value #>> '{}')::numeric between 1 and 10000;
    when 'deposit_limits' then
      v_ok := jsonb_typeof(p_value -> 'min') = v_num and jsonb_typeof(p_value -> 'max') = v_num
              and (p_value ->> 'min')::numeric > 0 and (p_value ->> 'min')::numeric <= (p_value ->> 'max')::numeric;
    when 'withdraw_limits' then
      v_ok := jsonb_typeof(p_value -> 'min') = v_num and jsonb_typeof(p_value -> 'max') = v_num
              and jsonb_typeof(p_value -> 'fee_rate') = v_num
              and (p_value ->> 'min')::numeric > 0 and (p_value ->> 'min')::numeric <= (p_value ->> 'max')::numeric
              and (p_value ->> 'fee_rate')::numeric between 0 and 0.5;
    when 'withdraw_hours' then
      v_ok := jsonb_typeof(p_value -> 'start') = v_num and jsonb_typeof(p_value -> 'end') = v_num
              and (p_value ->> 'start')::numeric = floor((p_value ->> 'start')::numeric)
              and (p_value ->> 'end')::numeric = floor((p_value ->> 'end')::numeric)
              and (p_value ->> 'start')::int >= 0 and (p_value ->> 'start')::int < (p_value ->> 'end')::int
              and (p_value ->> 'end')::int <= 24;
    when 'withdraw_requires_deposit', 'signup_country_match' then
      v_ok := jsonb_typeof(p_value) = 'boolean';
    when 'deposit_methods' then
      v_ok := jsonb_typeof(p_value -> 'momo') = 'boolean' and jsonb_typeof(p_value -> 'crypto') = 'boolean';
    when 'device_lock_mode' then
      v_ok := p_value #>> '{}' in ('strict', 'balanced') and jsonb_typeof(p_value) = 'string';
    when 'platform_timezone' then
      v_ok := jsonb_typeof(p_value) = 'string'
              and exists (select 1 from pg_catalog.pg_timezone_names where name = p_value #>> '{}');
    when 'momo_match' then
      v_ok := jsonb_typeof(p_value -> 'window_minutes') = v_num and jsonb_typeof(p_value -> 'name_window_minutes') = v_num
              and (p_value ->> 'window_minutes')::numeric between 5 and 1440
              and (p_value ->> 'name_window_minutes')::numeric between 5 and 240;
    when 'momo_accounts' then
      v_ok := jsonb_typeof(p_value) = 'object';
      foreach v_k in array array['mtn', 'telecel', 'at'] loop
        v_ok := v_ok and jsonb_typeof(p_value -> v_k) = 'object'
                and coalesce(p_value -> v_k ->> 'number', '') ~ '^(|0[0-9]{9})$'
                and char_length(coalesce(p_value -> v_k ->> 'name', '')) <= 60
                and coalesce(jsonb_typeof(p_value -> v_k -> 'enabled'), 'boolean') = 'boolean';
      end loop;
    when 'crypto_addresses' then
      v_ok := jsonb_typeof(p_value) = 'object'
              and not exists (select 1 from jsonb_each(p_value) e
                               where e.key not in ('TRC20', 'BEP20', 'ERC20', 'BTC') or jsonb_typeof(e.value) <> 'string'
                                  or char_length(e.value #>> '{}') > 120);
    when 'game_limits' then
      v_ok := public.game_limits_ok(p_value)
              and not exists (select 1 from jsonb_each(p_value) e
                               where coalesce(jsonb_typeof(e.value -> 'min'), '') <> v_num
                                  or coalesce(jsonb_typeof(e.value -> 'max'), '') <> v_num
                                  or (e.value ->> 'min')::numeric <= 0 or (e.value ->> 'min')::numeric > (e.value ->> 'max')::numeric);
    when 'simulated_players' then
      v_ok := jsonb_typeof(p_value -> 'enabled') = 'boolean'
              and jsonb_typeof(p_value -> 'min') = v_num and jsonb_typeof(p_value -> 'max') = v_num
              and (p_value ->> 'min')::numeric = floor((p_value ->> 'min')::numeric)
              and (p_value ->> 'max')::numeric = floor((p_value ->> 'max')::numeric)
              and (p_value ->> 'min')::numeric between 0 and 100000
              and (p_value ->> 'max')::numeric between (p_value ->> 'min')::numeric and 100000;
    when 'support_contacts' then
      v_ok := jsonb_typeof(p_value) = 'object'
              and not exists (select 1 from jsonb_each(p_value) e
                               where jsonb_typeof(e.value) <> 'string' or char_length(e.value #>> '{}') > 200);
    else
      v_ok := false;
  end case;
  return coalesce(v_ok, false);
exception when data_exception then
  -- e.g. a number where the setting needs a whole number: not a valid value.
  return false;
end;
$$;

-- =============================================================================
-- 2. Simulated crowds
-- =============================================================================

insert into public.app_settings (key, value, is_public, description) values
  ('simulated_players', '{"enabled": true, "min": 120, "max": 850}', false,
   'Players shown as playing each game: never fewer than min, up to max on Aviator at the busiest time (evenings, platform time), fewer on the other games, plus the real players. Only admins see the real numbers. Off: everyone sees the real numbers.')
on conflict (key) do nothing;

-- The last time each signed-in player's app reported in, and the game screen it was on (slug).
create table if not exists public.online_pings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  game text check (game is null or game ~ '^[a-z0-9-]{1,40}$'),
  seen_at timestamptz not null default now()
);
create index if not exists online_pings_seen_idx on public.online_pings (seen_at desc);
alter table public.online_pings enable row level security;

-- A stable number in [0, 1) for a piece of text.
create or replace function public.hash01(p_text text) returns double precision
language sql immutable set search_path = '' as $$
  select (hashtextextended(p_text, 0) & 9007199254740991)::double precision / 9007199254740992.0
$$;

create or replace function public.crowd_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(case when jsonb_typeof(s -> 'enabled') = 'boolean' then (s ->> 'enabled')::boolean end, true)
    from (select public.setting('simulated_players') as s) x
$$;

-- How many simulated players a game (slug) shows at p_at: a daily curve in platform time (quiet
-- before dawn, busiest around 21:00) with a slow drift, shared by all games so Aviator always has
-- the biggest crowd, and a little jitter. Everyone sees the same number at the same moment.
create or replace function public.players_sim(p_game text, p_at timestamptz default now()) returns int
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cfg jsonb := coalesce(public.setting('simulated_players'), '{}'::jsonb);
  v_min numeric := case when jsonb_typeof(v_cfg -> 'min') = 'number' then (v_cfg ->> 'min')::numeric else 120 end;
  v_max numeric := case when jsonb_typeof(v_cfg -> 'max') = 'number' then (v_cfg ->> 'max')::numeric else 850 end;
  v_local timestamp := p_at at time zone coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  -- How busy each hour of the day is, from midnight: 0 quietest, 1 busiest.
  v_curve double precision[] := array[0.55, 0.42, 0.30, 0.20, 0.12, 0.08, 0.12, 0.22, 0.32, 0.40, 0.45, 0.50,
                                      0.58, 0.60, 0.58, 0.60, 0.65, 0.72, 0.80, 0.88, 0.95, 1.00, 0.90, 0.72];
  v_hour double precision := extract(hour from v_local) + extract(minute from v_local) / 60 + extract(second from v_local) / 3600;
  v_i int := floor(v_hour)::int;
  v_epoch double precision := extract(epoch from p_at);
  v_slot bigint := floor(v_epoch / 1200)::bigint;
  v_t double precision := v_epoch / 1200 - floor(v_epoch / 1200);
  -- Aviator draws the biggest crowd.
  v_share double precision := case p_game when 'aviator' then 1 when 'red-or-black' then 0.62 else 0.5 end;
  v_day double precision;
  v_drift double precision;
  v_level double precision;
  v_jitter double precision := public.hash01('jit:' || p_game || ':' || floor(v_epoch / 10)::bigint) - 0.5;
begin
  v_day := v_curve[v_i + 1] + (v_curve[(v_i + 1) % 24 + 1] - v_curve[v_i + 1]) * (v_hour - v_i);
  v_t := v_t * v_t * (3 - 2 * v_t);
  v_drift := public.hash01('sim:' || v_slot) * (1 - v_t) + public.hash01('sim:' || (v_slot + 1)) * v_t;
  v_level := least(1, greatest(0, (0.15 + 0.7 * v_day + 0.3 * (v_drift - 0.5))
                                  * (0.9 + 0.2 * public.hash01('day:' || v_local::date))));
  return greatest(v_min, least(v_max, round(v_min + (v_max - v_min) * v_level * v_share * (1 + 0.04 * v_jitter))))::int;
end;
$$;

-- Real players whose app reported in the last 75 seconds, in total and per game screen.
create or replace function public.players_real() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'total', (select count(*) from public.online_pings where seen_at > now() - interval '75 seconds'),
    'games', coalesce((select jsonb_object_agg(g.game, g.n)
                         from (select game, count(*) as n from public.online_pings
                                where seen_at > now() - interval '75 seconds' and game is not null
                                group by game) g), '{}'::jsonb))
$$;

-- What players see: the simulated crowd on each game plus the real players (the real numbers
-- when the simulation is off). Some of the crowd is in the lobby rather than in a game.
create or replace function public.players_shown(p_real jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_games jsonb := '{}'::jsonb;
  v_sim int := 0;
  v_n int;
  v_slug text;
begin
  if not public.crowd_on() then
    return jsonb_build_object('total', coalesce(p_real -> 'total', '0'::jsonb), 'games', coalesce(p_real -> 'games', '{}'::jsonb));
  end if;
  for v_slug in select slug from public.games where active order by sort, slug loop
    v_n := public.players_sim(v_slug);
    v_sim := v_sim + v_n;
    v_games := v_games || jsonb_build_object(v_slug, v_n + coalesce((p_real -> 'games' ->> v_slug)::int, 0));
  end loop;
  return jsonb_build_object('total', round(v_sim * 1.18)::int + coalesce((p_real ->> 'total')::int, 0), 'games', v_games);
end;
$$;

-- The app's heartbeat (every 15 seconds and on each screen change, with the game screen it is
-- on), answered with how many are playing. Admins get the real numbers plus what players see.
create or replace function public.players_now(p_game text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_game text := (select slug from public.games where slug = p_game);
  v_real jsonb;
begin
  insert into public.online_pings (user_id, game, seen_at) values (v_uid, v_game, now())
  on conflict (user_id) do update set game = excluded.game, seen_at = excluded.seen_at;
  v_real := public.players_real();
  if exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    return v_real || jsonb_build_object('real', true, 'shown', public.players_shown(v_real));
  end if;
  return public.players_shown(v_real);
end;
$$;

-- Rounds the simulated players add to a game's "played today" (about a day's average crowd
-- times a few rounds each).
create or replace function public.plays_sim(p_game text) returns int
language sql stable security definer set search_path = '' as $$
  select (avg(public.players_sim(p_game, now() - make_interval(hours => h)))
          * case p_game when 'aviator' then 24 when 'red-or-black' then 15 else 11 end)::int
    from generate_series(0, 23) as h
$$;

-- Simulated Aviator bettors for a round, the same for every viewer: masked names like real
-- players have, stakes, and the multiplier each one cashes out at (drawn without the crash
-- point). While betting is open they join over the first seconds. Returns up to p_limit rows
-- and the totals for the whole simulated crowd of the round.
create or replace function public.aviator_sim(
  p_round bigint, p_opens timestamptz, p_multiplier numeric, p_crash numeric, p_limit int default 30
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cfg jsonb := public.game_cfg('aviator');
  v_min numeric := case when jsonb_typeof(v_cfg -> 'min') = 'number' then (v_cfg ->> 'min')::numeric else 1 end;
  v_max numeric := case when jsonb_typeof(v_cfg -> 'max') = 'number' then (v_cfg ->> 'max')::numeric else 1000 end;
  v_stakes numeric[] := array[1, 2, 2, 3, 5, 5, 5, 8, 10, 10, 10, 10, 15, 20, 20, 20, 25, 30, 50, 50, 50,
                              100, 100, 150, 200, 250, 500, 1000];
  v_elapsed double precision := extract(epoch from (now() - p_opens)) * 1000;
  v_total int;
  v_k int;
  v_rows jsonb;
  v_joined int;
  v_cashed int;
  v_win numeric;
begin
  if not public.crowd_on() then
    return jsonb_build_object('rows', '[]'::jsonb, 'count', 0, 'cashed', 0, 'win', 0);
  end if;
  -- 55% to 80% of the players shown on Aviator bet in a round.
  v_total := round(public.players_sim('aviator', p_opens) * (0.55 + 0.25 * public.hash01('avn:' || p_round)));
  v_k := least(v_total, greatest(coalesce(p_limit, 30), 0));
  with r as (
    select i,
           public.hash01('av:' || p_round || ':' || i || ':n') as h_name,
           public.hash01('av:' || p_round || ':' || i || ':d') as h_digit,
           public.hash01('av:' || p_round || ':' || i || ':s') as h_stake,
           public.hash01('av:' || p_round || ':' || i || ':k') as h_kind,
           public.hash01('av:' || p_round || ':' || i || ':t') as h_target,
           public.hash01('av:' || p_round || ':' || i || ':j') as h_join
      from generate_series(1, v_k) as i
  ), b as (
    select i,
           chr(97 + floor(h_name * 26)::int) || '***' || floor(h_digit * 10)::int as handle,
           least(v_max, greatest(v_min, v_stakes[1 + floor(h_stake * array_length(v_stakes, 1))::int]))::numeric(14, 2) as amount,
           -- Most take a small profit; a few hold on for a big multiplier.
           round((case when h_kind < 0.30 then 1.10 + h_target * 0.5
                       when h_kind < 0.65 then 1.60 + h_target * 1.4
                       when h_kind < 0.88 then 3.00 + h_target * 7
                       else 10 + h_target * h_target * 90 end)::numeric, 2) as target,
           h_join * 4500 as join_ms
      from r
  ), s as (
    select b.*, case
             when p_crash is not null then case when b.target < p_crash then 'cashed' else 'lost' end
             when p_multiplier is not null and b.target <= p_multiplier then 'cashed'
             else 'placed' end as status
      from b
     where p_multiplier is not null or p_crash is not null or b.join_ms <= v_elapsed
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', 1000000000000 + p_round * 100 + s.i,
           'user', s.handle,
           'amount', s.amount,
           'status', s.status,
           'cashout_multiplier', case when s.status = 'cashed' then s.target end,
           'payout', case when s.status = 'cashed' then round(s.amount * s.target, 2) else 0 end,
           'mine', false)), '[]'::jsonb),
         count(*),
         count(*) filter (where s.status = 'cashed'),
         coalesce(sum(round(s.amount * s.target, 2)) filter (where s.status = 'cashed'), 0)
    into v_rows, v_joined, v_cashed, v_win
    from s;
  return jsonb_build_object(
    'rows', v_rows,
    'count', case when v_k = 0 then 0 else round(v_total * v_joined::numeric / v_k)::int end,
    'cashed', case when v_k = 0 then 0 else round(v_total * v_cashed::numeric / v_k)::int end,
    'win', case when v_k = 0 then 0 else round(v_win * v_total / v_k, 2) end);
end;
$$;

-- Real and simulated bets in one list: the viewer's own first, then the biggest stakes.
create or replace function public.aviator_merge_bets(p_real jsonb, p_sim jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(x.e order by x.mine desc, x.amount desc, x.id), '[]'::jsonb)
    from (select e, coalesce((e ->> 'mine')::boolean, false) as mine, (e ->> 'amount')::numeric as amount,
                 (e ->> 'id')::bigint as id
            from jsonb_array_elements(coalesce(p_real, '[]'::jsonb) || coalesce(p_sim, '[]'::jsonb)) as e
           order by 2 desc, 3 desc, 4
           limit 60) x
$$;

-- Everything the Aviator screen shows. Times are epoch milliseconds. The crash point of the
-- round in progress is only revealed once it has crashed. Players also see the simulated
-- bettors; admins see only real bets.
create or replace function public.aviator_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_admin boolean := exists (select 1 from public.profiles where id = v_uid and role = 'admin');
  v_round public.aviator_rounds;
  v_last public.aviator_rounds;
  v_phase text;
  v_round_json jsonb;
  v_history jsonb;
  v_bets jsonb;
  v_previous jsonb;
  v_mine jsonb;
  v_count int;
  v_cashed int;
  v_win numeric;
  v_sim jsonb := jsonb_build_object('rows', '[]'::jsonb, 'count', 0, 'cashed', 0, 'win', 0);
begin
  v_round := public.aviator_current_round();
  if v_round.settled_at is null and now() >= v_round.flight_starts_at then
    perform public.aviator_settle_round(v_round);
  end if;

  v_phase := case
    when now() < v_round.flight_starts_at then 'waiting'
    when now() < v_round.crash_at then 'flying'
    else 'crashed'
  end;
  v_round_json := jsonb_build_object(
      'id', v_round.id,
      'betting_opens_at', public.epoch_ms(v_round.betting_opens_at),
      'flight_starts_at', public.epoch_ms(v_round.flight_starts_at),
      'phase', v_phase)
    || case when v_phase = 'crashed' then jsonb_build_object(
      'crash_point', v_round.crash_point,
      'crash_at', public.epoch_ms(v_round.crash_at),
      'ends_at', public.epoch_ms(v_round.ends_at)) else '{}'::jsonb end;

  select coalesce(jsonb_agg(h.crash_point order by h.id desc), '[]'::jsonb) into v_history
    from (select id, crash_point from public.aviator_rounds
           where crash_at <= now() order by id desc limit 30) as h;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'user', public.mask_handle(p.full_name, p.phone),
      'amount', b.amount,
      'status', b.status,
      'cashout_multiplier', b.cashout_multiplier,
      'payout', b.payout,
      'mine', b.user_id = v_uid) order by b.amount desc, b.id), '[]'::jsonb)
    into v_bets
    from (select * from public.aviator_bets
           where round_id = v_round.id and status <> 'cancelled' order by amount desc, id limit 60) as b
    join public.profiles p on p.id = b.user_id;

  select count(*), count(*) filter (where status = 'cashed'), coalesce(sum(payout) filter (where status = 'cashed'), 0)
    into v_count, v_cashed, v_win
    from public.aviator_bets where round_id = v_round.id and status <> 'cancelled';

  if not v_admin then
    v_sim := public.aviator_sim(v_round.id, v_round.betting_opens_at,
               case when v_phase = 'flying' then public.aviator_multiplier(v_round.flight_starts_at, now()) end,
               case when v_phase = 'crashed' then v_round.crash_point end);
    v_bets := public.aviator_merge_bets(v_bets, v_sim -> 'rows');
  end if;

  -- The most recent crashed round: the current one once it has crashed, otherwise the one before.
  if v_phase = 'crashed' then
    v_last := v_round;
  else
    select * into v_last from public.aviator_rounds where id < v_round.id order by id desc limit 1;
  end if;
  if v_last.id is not null then
    select jsonb_build_object(
        'id', v_last.id,
        'crash_point', v_last.crash_point,
        'bets', coalesce(jsonb_agg(jsonb_build_object(
          'id', b.id,
          'user', public.mask_handle(p.full_name, p.phone),
          'amount', b.amount,
          'status', b.status,
          'cashout_multiplier', b.cashout_multiplier,
          'payout', b.payout,
          'mine', b.user_id = v_uid) order by b.amount desc, b.id) filter (where b.id is not null), '[]'::jsonb))
      into v_previous
      from (select * from public.aviator_bets
             where round_id = v_last.id and status <> 'cancelled' order by amount desc, id limit 60) as b
      left join public.profiles p on p.id = b.user_id;
    if not v_admin then
      v_previous := jsonb_set(v_previous, '{bets}', public.aviator_merge_bets(v_previous -> 'bets',
                      public.aviator_sim(v_last.id, v_last.betting_opens_at, null, v_last.crash_point) -> 'rows'));
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'slot', b.slot,
      'round_id', b.round_id,
      'amount', b.amount,
      'auto_cashout', b.auto_cashout,
      'status', b.status,
      'cashout_multiplier', b.cashout_multiplier,
      'payout', b.payout) order by b.id), '[]'::jsonb)
    into v_mine
    from public.aviator_bets b
   where b.user_id = v_uid
     and (b.status in ('queued', 'placed') or (b.round_id = v_round.id and b.status <> 'cancelled'));

  return jsonb_build_object(
    'server_time', public.epoch_ms(now()),
    'round', v_round_json,
    'history', v_history,
    'bets', v_bets,
    'bets_total', v_count + (v_sim ->> 'count')::int,
    'bets_cashed', v_cashed + (v_sim ->> 'cashed')::int,
    'bets_win', v_win + (v_sim ->> 'win')::numeric,
    'win_chance', public.game_win_chance('aviator'),
    'previous', v_previous,
    'mine', v_mine,
    'balance', public.balance_of(v_uid));
end;
$$;

-- The game list with how many rounds were played on each in the last 24 hours (players also
-- count the simulated crowd's rounds).
create or replace function public.games_catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_sim boolean := public.crowd_on()
                   and not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
        'slug', g.slug,
        'title', g.title,
        'studio', g.studio,
        'subtitle', g.subtitle,
        'category', g.category,
        'tag', g.tag,
        'tag_style', g.tag_style,
        'plays_24h', case g.slug
            when 'aviator' then (select count(*) from public.aviator_bets b
                                  where b.status <> 'cancelled' and b.created_at > now() - interval '24 hours')
            else (select count(*) from public.game_rounds r
                   where r.game = replace(g.slug, '-', '_') and r.created_at > now() - interval '24 hours')
          end + case when v_sim then public.plays_sim(g.slug) else 0 end
      ) order by g.sort, g.slug), '[]'::jsonb)
      from public.games g
     where g.active);
end;
$$;

-- =============================================================================
-- 3. Investment plans
-- =============================================================================

create table if not exists public.investment_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 40),
  tier text not null default 'primary' check (tier in ('primary', 'intermediate', 'advanced')),
  -- A Material Symbols icon name from the app's set.
  icon text not null default 'savings' check (icon ~ '^[a-z_]{2,40}$'),
  price numeric(14, 2) not null check (price > 0),
  daily_income numeric(14, 2) not null check (daily_income > 0),
  days int not null check (days between 1 and 3650),
  badge text not null default '' check (char_length(badge) <= 20),
  -- How many times one player can buy it (null: no limit).
  max_per_user int check (max_per_user is null or max_per_user > 0),
  -- open: can be bought; soon: shown as "Opening soon"; hidden: not shown.
  status text not null default 'open' check (status in ('open', 'soon', 'hidden')),
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One plan bought by one player, with the plan's terms at the time.
create table if not exists public.plan_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- A plan that has been bought can't be deleted (hide it instead).
  plan_id uuid not null references public.investment_plans (id),
  plan_name text not null,
  tier text not null,
  icon text not null,
  price numeric(14, 2) not null,
  daily_income numeric(14, 2) not null,
  days int not null,
  days_paid int not null default 0,
  earned numeric(14, 2) not null default 0,
  status text not null default 'active' check (status in ('active', 'completed')),
  started_at timestamptz not null default now(),
  -- When the next daily income is due; null once completed.
  next_income_at timestamptz,
  completed_at timestamptz,
  check (days_paid between 0 and days)
);
create index if not exists plan_orders_user_idx on public.plan_orders (user_id, status, started_at desc);
create index if not exists plan_orders_plan_idx on public.plan_orders (plan_id, status);
create index if not exists plan_orders_due_idx on public.plan_orders (next_income_at) where status = 'active';
create index if not exists plan_orders_started_idx on public.plan_orders (started_at desc);

alter table public.investment_plans enable row level security;
alter table public.plan_orders enable row level security;

create or replace function public.plan_order_json(p public.plan_orders) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'plan_id', p.plan_id, 'name', p.plan_name, 'tier', p.tier, 'icon', p.icon,
    'price', p.price, 'daily_income', p.daily_income, 'days', p.days, 'days_paid', p.days_paid,
    'earned', p.earned, 'total_return', p.daily_income * p.days, 'status', p.status,
    'started_at', public.epoch_ms(p.started_at), 'next_income_at', public.epoch_ms(p.next_income_at),
    'completed_at', public.epoch_ms(p.completed_at))
$$;

-- Pays a bought plan its daily income for every full 24 hours since it was bought that hasn't
-- been paid yet (up to its number of days) and completes it after the last day. Returns the
-- amount paid.
create or replace function public.plan_settle_order(p_order public.plan_orders) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_due int := least(p_order.days, floor(extract(epoch from (now() - p_order.started_at)) / 86400)::int);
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
         next_income_at = case when v_due >= days then null else started_at + make_interval(days => v_due + 1) end,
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

create or replace function public.plan_settle_user(p_user uuid) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.plan_orders;
  v_paid numeric := 0;
begin
  for v_order in
    select * from public.plan_orders
     where user_id = p_user and status = 'active' and next_income_at <= now()
     for update skip locked
  loop
    v_paid := v_paid + public.plan_settle_order(v_order);
  end loop;
  return v_paid;
end;
$$;

-- Pays every plan with income due (scheduled job, every minute). Returns how many were paid.
create or replace function public.plan_settle_due() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.plan_orders;
  v_count int := 0;
begin
  for v_order in
    select * from public.plan_orders
     where status = 'active' and next_income_at <= now()
     order by next_income_at
     limit 5000
     for update skip locked
  loop
    if public.plan_settle_order(v_order) > 0 then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- The Invest screen: the plans on sale, the player's plans (paying any income that is due
-- first) and their totals. Times are epoch milliseconds.
create or replace function public.plans_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_plans jsonb;
  v_active jsonb;
  v_done jsonb;
  v_totals jsonb;
begin
  perform public.plan_settle_user(v_uid);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'tier', p.tier, 'icon', p.icon, 'price', p.price,
      'daily_income', p.daily_income, 'days', p.days, 'total_return', p.daily_income * p.days,
      'badge', p.badge, 'status', p.status, 'max_per_user', p.max_per_user,
      'owned', (select count(*) from public.plan_orders o where o.user_id = v_uid and o.plan_id = p.id))
    order by p.sort, p.price, p.created_at), '[]'::jsonb)
    into v_plans
    from public.investment_plans p
   where p.status in ('open', 'soon');

  select coalesce(jsonb_agg(public.plan_order_json(o) order by o.started_at desc), '[]'::jsonb)
    into v_active
    from public.plan_orders o
   where o.user_id = v_uid and o.status = 'active';

  select coalesce(jsonb_agg(x.j order by x.at desc), '[]'::jsonb)
    into v_done
    from (select public.plan_order_json(o) as j, o.completed_at as at
            from public.plan_orders o
           where o.user_id = v_uid and o.status = 'completed'
           order by o.completed_at desc
           limit 20) x;

  select jsonb_build_object(
      'active_count', count(*) filter (where status = 'active'),
      'invested', coalesce(sum(price) filter (where status = 'active'), 0),
      'daily_income', coalesce(sum(daily_income) filter (where status = 'active'), 0),
      'earned', coalesce(sum(earned), 0),
      'to_come', coalesce(sum((days - days_paid) * daily_income) filter (where status = 'active'), 0),
      'next_income_at', public.epoch_ms(min(next_income_at) filter (where status = 'active')))
    into v_totals
    from public.plan_orders
   where user_id = v_uid;

  return jsonb_build_object(
    'server_time', public.epoch_ms(now()),
    'plans', v_plans,
    'active', v_active,
    'completed', v_done,
    'totals', v_totals,
    'balance', public.balance_of(v_uid));
end;
$$;

-- Buys a plan with the wallet balance. Its first daily income comes 24 hours later.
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
          now() + interval '1 day');
  return jsonb_build_object('order_id', v_id, 'balance', v_balance);
end;
$$;

-- Admin: every plan with what it has sold and still owes.
create or replace function public.admin_plans() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'tier', p.tier, 'icon', p.icon, 'price', p.price,
        'daily_income', p.daily_income, 'days', p.days, 'total_return', p.daily_income * p.days,
        'badge', p.badge, 'max_per_user', p.max_per_user, 'status', p.status, 'sort', p.sort,
        'created_at', p.created_at, 'updated_at', p.updated_at,
        'active', coalesce(o.active, 0), 'sold', coalesce(o.sold, 0), 'buyers', coalesce(o.buyers, 0),
        'revenue', coalesce(o.revenue, 0), 'paid_out', coalesce(o.paid_out, 0), 'owed', coalesce(o.owed, 0))
      order by p.sort, p.price, p.created_at)
      from public.investment_plans p
      left join lateral (
        select count(*) filter (where status = 'active') as active, count(*) as sold,
               count(distinct user_id) as buyers, sum(price) as revenue, sum(earned) as paid_out,
               sum((days - days_paid) * daily_income) filter (where status = 'active') as owed
          from public.plan_orders where plan_id = p.id) o on true), '[]'::jsonb);
end;
$$;

-- Admin: creates a plan (p_id null) or changes one. Plans already bought keep their terms.
create or replace function public.admin_save_plan(
  p_id uuid, p_name text, p_tier text, p_icon text, p_price numeric, p_daily_income numeric, p_days int,
  p_badge text default '', p_max_per_user int default null, p_status text default 'open', p_sort int default 0
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.investment_plans;
  v_name text := btrim(coalesce(p_name, ''));
  v_badge text := btrim(coalesce(p_badge, ''));
begin
  perform public.require_admin();
  if char_length(v_name) not between 2 and 40 then
    raise exception 'invalid_plan_name';
  end if;
  if p_tier is null or p_tier not in ('primary', 'intermediate', 'advanced')
     or p_icon is null or p_icon !~ '^[a-z_]{2,40}$'
     or p_days is null or p_days not between 1 and 3650
     or char_length(v_badge) > 20
     or (p_max_per_user is not null and p_max_per_user < 1) then
    raise exception 'invalid_setting_value';
  end if;
  if p_price is null or p_price <= 0 or p_price > 10000000
     or p_daily_income is null or p_daily_income <= 0 or p_daily_income > 10000000 then
    raise exception 'amount_out_of_range';
  end if;
  if p_status is null or p_status not in ('open', 'soon', 'hidden') then
    raise exception 'invalid_status';
  end if;
  if p_id is null then
    insert into public.investment_plans (name, tier, icon, price, daily_income, days, badge, max_per_user, status, sort)
    values (v_name, p_tier, p_icon, round(p_price, 2), round(p_daily_income, 2), p_days, v_badge, p_max_per_user,
            p_status, coalesce(p_sort, 0))
    returning * into v_row;
  else
    update public.investment_plans
       set name = v_name, tier = p_tier, icon = p_icon, price = round(p_price, 2),
           daily_income = round(p_daily_income, 2), days = p_days, badge = v_badge, max_per_user = p_max_per_user,
           status = p_status, sort = coalesce(p_sort, sort), updated_at = now()
     where id = p_id
    returning * into v_row;
    if not found then
      raise exception 'plan_not_found';
    end if;
  end if;
  return to_jsonb(v_row);
end;
$$;

-- Admin: deletes a plan nobody has bought (a bought plan can only be hidden).
create or replace function public.admin_delete_plan(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if exists (select 1 from public.plan_orders where plan_id = p_id) then
    raise exception 'plan_in_use';
  end if;
  delete from public.investment_plans where id = p_id;
  if not found then
    raise exception 'plan_not_found';
  end if;
  return jsonb_build_object('deleted', p_id);
exception when foreign_key_violation then
  raise exception 'plan_in_use';
end;
$$;

-- The old staking pools take no new stakes (stakes already made still mature as before).
update public.investment_pools set active = false where active;

-- Recent wins and investments for the lobby ticker, with names shortened ("Kwame M.").
create or replace function public.activity_feed(p_limit int default 12) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', public.mask_name(f.full_name), 'kind', f.kind, 'amount', f.amount, 'game', f.game,
      'multiplier', f.multiplier, 'pool', f.pool, 'at', f.at) order by f.at desc), '[]'::jsonb)
  from (
    select * from (
      select p.full_name, 'win' as kind, g.payout as amount, g.game, null::numeric as multiplier,
             null::text as pool, g.created_at as at
        from public.game_rounds g join public.profiles p on p.id = g.user_id
       where g.won and g.created_at > now() - interval '7 days'
      union all
      select p.full_name, 'win', b.payout, 'aviator', b.cashout_multiplier, null, b.settled_at
        from public.aviator_bets b join public.profiles p on p.id = b.user_id
       where b.status = 'cashed' and b.settled_at > now() - interval '7 days'
      union all
      select p.full_name, 'stake', i.amount, null, null, ip.name, i.started_at
        from public.investments i
        join public.profiles p on p.id = i.user_id
        join public.investment_pools ip on ip.id = i.pool_id
       where i.started_at > now() - interval '7 days'
      union all
      select p.full_name, 'stake', o.price, null, null, o.plan_name, o.started_at
        from public.plan_orders o join public.profiles p on p.id = o.user_id
       where o.started_at > now() - interval '7 days'
    ) as u
    order by u.at desc
    limit least(greatest(coalesce(p_limit, 12), 1), 30)
  ) as f
$$;

-- =============================================================================
-- Admin dashboard
-- =============================================================================

create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today timestamptz := public.local_day_start(coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'));
begin
  perform public.require_admin();
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'users_today', (select count(*) from public.profiles where created_at >= v_today),
    'suspended', (select count(*) from public.profiles where status = 'suspended'),
    'online', (select count(*) from public.online_pings where seen_at > now() - interval '75 seconds'),
    'wallets_total', (select coalesce(sum(balance), 0) from public.wallets),
    'deposited', (select coalesce(sum(amount), 0) from public.deposits where status = 'completed'),
    'deposited_today', (select coalesce(sum(amount), 0) from public.deposits where status = 'completed' and completed_at >= v_today),
    'deposits_today', (select count(*) from public.deposits where status = 'completed' and completed_at >= v_today),
    'auto_confirmed_today', (select count(*) from public.deposits
                              where status = 'completed' and confirmed_via = 'sms' and completed_at >= v_today),
    'withdrawn', (select coalesce(sum(net_amount), 0) from public.withdrawals where status = 'paid'),
    'withdrawn_today', (select coalesce(sum(net_amount), 0) from public.withdrawals where status = 'paid' and processed_at >= v_today),
    'fees', (select coalesce(sum(fee), 0) from public.withdrawals where status = 'paid'),
    'pending_deposits', (select count(*) from public.deposits where status = 'pending'),
    'awaiting_deposits', (select count(*) from public.deposits where status = 'awaiting_payment'),
    'pending_withdrawals', (select count(*) from public.withdrawals where status = 'pending'),
    'pending_withdrawals_total', (select coalesce(sum(net_amount), 0) from public.withdrawals where status = 'pending'),
    'unmatched_sms', (select count(*) from public.momo_sms where status = 'unmatched'),
    'blocked_today', (select count(*) from public.device_events
                       where event in ('signup_blocked', 'login_blocked') and created_at >= v_today),
    'bets_today', (select coalesce(-sum(amount) filter (where kind = 'bet'), 0) - coalesce(sum(amount) filter (where kind = 'bet_refund'), 0)
                     from public.wallet_transactions where kind in ('bet', 'bet_refund') and created_at >= v_today),
    'wins_today', (select coalesce(sum(amount), 0) from public.wallet_transactions where kind = 'win' and created_at >= v_today),
    'bonuses_today', (select coalesce(sum(amount), 0) from public.wallet_transactions
                       where kind in ('check_in', 'task', 'promo', 'referral_bonus') and created_at >= v_today),
    'plans_sold_today', (select count(*) from public.plan_orders where started_at >= v_today),
    'plans_sold_today_total', (select coalesce(sum(price), 0) from public.plan_orders where started_at >= v_today),
    'plan_income_today', (select coalesce(sum(amount), 0) from public.wallet_transactions
                           where kind = 'yield' and reference like 'plan:%' and created_at >= v_today),
    'plans_active', (select count(*) from public.plan_orders where status = 'active'),
    'plans_owed', (select coalesce(sum((days - days_paid) * daily_income), 0) from public.plan_orders where status = 'active'),
    'recent_users', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'phone', phone,
                                                                  'created_at', created_at) order by created_at desc), '[]'::jsonb)
                       from (select id, full_name, phone, created_at from public.profiles order by created_at desc limit 5) u));
end;
$$;

-- Admin > Games: each game's settings, its real results today and over 7 days, the real
-- players online and what players are shown.
create or replace function public.admin_games() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today timestamptz := public.local_day_start(coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'));
  v_week timestamptz := now() - interval '7 days';
  v_real jsonb;
begin
  perform public.require_admin();
  v_real := public.players_real();
  return jsonb_build_object(
    'limits', coalesce(public.setting('game_limits'), '{}'::jsonb),
    'simulated_players', coalesce(public.setting('simulated_players'), '{}'::jsonb),
    'online', v_real,
    'shown', public.players_shown(v_real),
    'edge', jsonb_build_object('aviator', public.house_edge('aviator'), 'red_or_black', public.house_edge('red_or_black'),
                               'bottle_flip', public.house_edge('bottle_flip')),
    'results', (
      select jsonb_object_agg(r.game, jsonb_build_object(
               'today', jsonb_build_object('rounds', r.rounds_today, 'players', r.players_today, 'wins', r.wins_today,
                                           'staked', r.staked_today, 'paid', r.paid_today),
               'week', jsonb_build_object('rounds', r.rounds, 'players', r.players, 'wins', r.wins,
                                          'staked', r.staked, 'paid', r.paid)))
        from (
          select 'aviator' as game,
                 count(*) filter (where created_at >= v_today) as rounds_today,
                 count(distinct user_id) filter (where created_at >= v_today) as players_today,
                 count(*) filter (where created_at >= v_today and status = 'cashed') as wins_today,
                 coalesce(sum(amount) filter (where created_at >= v_today), 0) as staked_today,
                 coalesce(sum(payout) filter (where created_at >= v_today), 0) as paid_today,
                 count(*) as rounds, count(distinct user_id) as players, count(*) filter (where status = 'cashed') as wins,
                 coalesce(sum(amount), 0) as staked, coalesce(sum(payout), 0) as paid
            from public.aviator_bets
           where status in ('cashed', 'lost') and created_at >= v_week
          union all
          select g.game,
                 count(r.id) filter (where r.created_at >= v_today),
                 count(distinct r.user_id) filter (where r.created_at >= v_today),
                 count(r.id) filter (where r.created_at >= v_today and r.won),
                 coalesce(sum(r.stake) filter (where r.created_at >= v_today), 0),
                 coalesce(sum(r.payout) filter (where r.created_at >= v_today), 0),
                 count(r.id), count(distinct r.user_id), count(r.id) filter (where r.won),
                 coalesce(sum(r.stake), 0), coalesce(sum(r.payout), 0)
            from (values ('red_or_black'), ('bottle_flip')) as g (game)
            left join public.game_rounds r on r.game = g.game and r.created_at >= v_week
           group by g.game
        ) r));
end;
$$;

-- =============================================================================
-- Background job: plan income every minute (without pg_cron it is paid when players open
-- the Invest screen).
-- =============================================================================

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('xgame-plan-income', '* * * * *', 'select public.plan_settle_due();');
exception when others then
  raise notice 'pg_cron not available (%): plan income is paid when players open the Invest screen.', sqlerrm;
end $$;

-- =============================================================================
-- Privileges: helpers are server-only; the player and admin API is opened up. Functions
-- replaced above keep the grants they had.
-- =============================================================================

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'game_limits_ok', 'game_cfg', 'game_win_chance', 'game_payout', 'game_difficulty', 'random_card', 'hash01',
         'crowd_on', 'players_sim', 'players_real', 'players_shown', 'players_now', 'plays_sim', 'aviator_sim',
         'aviator_merge_bets', 'plan_order_json', 'plan_settle_order', 'plan_settle_user', 'plan_settle_due',
         'plans_state', 'plan_buy', 'admin_plans', 'admin_save_plan', 'admin_delete_plan', 'admin_games')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Player API
grant execute on function public.players_now(text) to authenticated;
grant execute on function public.plans_state() to authenticated;
grant execute on function public.plan_buy(uuid) to authenticated;

-- Admin API (each function checks the admin role itself)
grant execute on function public.admin_games() to authenticated;
grant execute on function public.admin_plans() to authenticated;
grant execute on function public.admin_save_plan(uuid, text, text, text, numeric, numeric, int, text, int, text, int) to authenticated;
grant execute on function public.admin_delete_plan(uuid) to authenticated;

revoke all on table public.online_pings, public.investment_plans, public.plan_orders from anon, authenticated;
grant all on table public.online_pings, public.investment_plans, public.plan_orders to service_role;

notify pgrst, 'reload schema';
