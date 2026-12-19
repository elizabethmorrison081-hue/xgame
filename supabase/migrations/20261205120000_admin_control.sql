-- =============================================================================
-- Admin control (2026-12-05)
--
-- Real time: every change that matters adds a small "something changed" row (live_topics for a
-- topic, live_user_signals for one player). Screens listen for those rows over Supabase
-- Realtime and reload through their usual functions, so no row data travels over Realtime.
-- Old signal rows are removed every 10 minutes.
--
-- Audit: what admins change (settings, games, plans, tasks, promos, players, withdrawals,
-- deposits, SMS, devices, wallets) is written to admin_audit, and so are settings, games and
-- player roles changed straight in the SQL or table editor (actor 'sql').
--
-- Rules that apply at once: withdrawal rules (pause, per-player hold, methods, days, cooldown,
-- daily limits, account age, payout account changes, deposit play-through), maintenance mode,
-- pausing a game, holding one player's play, closing sign-ups, an announcement and FAQ, signing a
-- player out everywhere, admin sessions that expire, the owner admin, trusted MoMo SMS senders,
-- stricter MoMo matching and a limit on promo code guesses.
--
-- Run once in the Supabase SQL Editor after the earlier migrations. Safe to run again.
-- =============================================================================

set check_function_bodies = off;

-- =============================================================================
-- Tables and columns
-- =============================================================================

alter table public.profiles
  add column if not exists withdraw_hold boolean not null default false,
  add column if not exists withdraw_hold_reason text,
  add column if not exists play_hold boolean not null default false,
  add column if not exists play_hold_reason text,
  add column if not exists sessions_revoked_at timestamptz;

-- "Something changed" signals. Rows are only ever inserted (never updated), so they lock nothing
-- that money flows need; live_cleanup() deletes old ones.
create table if not exists public.live_topics (
  id bigint generated always as identity primary key,
  topic text not null check (topic ~ '^[a-z_]{2,40}$'),
  audience text not null check (audience in ('public', 'admin')),
  at timestamptz not null default now()
);
create index if not exists live_topics_at_idx on public.live_topics (at);
alter table public.live_topics enable row level security;

-- One player's own "your deposits / withdrawals / account changed" signal. No foreign key, so
-- deleting a user never trips over it.
create table if not exists public.live_user_signals (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  reason text not null default '',
  at timestamptz not null default now()
);
create index if not exists live_user_signals_at_idx on public.live_user_signals (at);
create index if not exists live_user_signals_user_idx on public.live_user_signals (user_id);
alter table public.live_user_signals enable row level security;

-- What admins changed, and what was changed straight in the database (actor 'sql').
create table if not exists public.admin_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null default 'admin' check (actor in ('admin', 'sql')),
  admin_id uuid references public.profiles (id) on delete set null,
  admin_name text not null default '',
  action text not null,
  target_type text not null,
  target_id text,
  summary text not null default '',
  before jsonb,
  after jsonb
);
create index if not exists admin_audit_at_idx on public.admin_audit (at desc);
create index if not exists admin_audit_type_idx on public.admin_audit (target_type, at desc);
create index if not exists admin_audit_admin_idx on public.admin_audit (admin_id, at desc);
create index if not exists admin_audit_target_idx on public.admin_audit (target_id);
alter table public.admin_audit enable row level security;

-- Failed promo code guesses (10 an hour, then 'too_many_attempts').
create table if not exists public.promo_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists promo_attempts_user_idx on public.promo_attempts (user_id, at);
alter table public.promo_attempts enable row level security;

-- =============================================================================
-- Settings
-- =============================================================================

insert into public.app_settings (key, value, is_public, description) values
  ('withdraw_rules',
   '{"paused": false, "pause_message": "", "max_pending": 3, "daily_count": 0, "daily_amount": 0, "cooldown_minutes": 0, "min_account_age_hours": 0, "deposit_wagering": 0, "payout_change_hold_hours": 24, "methods": {"mtn": true, "telecel": true, "at": true, "usdt_trc20": true, "usdt_bep20": true}}',
   true,
   'Withdrawal rules, applied at once: pause all withdrawals (with a message), the most requests waiting at a time, a daily count and amount (GHS) per player (0 = no limit), minutes between requests, how old an account must be (hours), how many times deposits must be played through (0 = off), how many hours a changed payout account waits, and which payout methods are open.'),
  ('signup_status', '{"open": true, "message": ""}', true,
   'Whether new players can sign up, and the message shown while sign-ups are closed.'),
  ('maintenance', '{"enabled": false, "message": ""}', true,
   'Maintenance mode: players see the message and can''t play, deposit or withdraw (cash-outs, cancels and refunds still work). Admins can still use the app.'),
  ('announcement', '{"enabled": false, "text": "", "tone": "info", "link": ""}', true,
   'A banner at the top of the app: text, tone (info, warning or promo) and an optional link (a page of the app like /deposit, or an https:// address).'),
  ('faq', '{"show_builtin": true, "items": []}', true,
   'Questions and answers on the Support screen (shown first), and whether the built-in answers are shown after them.'),
  ('admin_security', '{"session_hours": 12}', false,
   'How many hours an admin can work after signing in before they must sign in again.'),
  ('owner_id', coalesce((select to_jsonb(p.id::text) from public.profiles p
                          where p.role = 'admin' and p.status = 'active'
                          order by p.created_at, p.id limit 1), 'null'::jsonb), false,
   'The owner admin: only the owner can change other admins (role, suspension, holds, sign-out, wallet) or pass ownership on.')
on conflict (key) do nothing;

-- Trusted MoMo SMS sender ids: an SMS from anyone else (for example an ordinary phone number) is
-- stored as 'ignored' and never credits a deposit. Starts with the networks' MoMo ids plus every
-- sender whose SMS has already been matched (most used first; 30 at most, the most the setting holds).
-- The plain network ids 'MTN' and 'AT' are left out (they also send airtime and bundle notices),
-- and so is 'unknown' (what an SMS forwarded without its sender is stored as).
insert into public.app_settings (key, value, is_public, description)
select 'momo_senders',
       (select jsonb_agg(z.s order by z.n, z.s)
          from (select y.s, y.n
                  from (select distinct on (lower(x.s)) x.s, x.n
                          from (select d.s, d.n::bigint as n
                                  from unnest(array['MobileMoney', 'MTN MoMo', 'MTNMoMo', 'T-CASH', 'TCASH', 'Telecel',
                                                    'TelecelCash', 'Telecel Cash', 'VodafoneCash', 'Vodafone Cash', 'AirtelTigo',
                                                    'AT Money', 'ATMoney']) with ordinality as d(s, n)
                                union all
                                select btrim(m.sender), 1000000 - count(*)
                                  from public.momo_sms m
                                 where m.status = 'matched' and m.sender is not null
                                   and char_length(btrim(m.sender)) between 2 and 30
                                   and btrim(m.sender) !~ '^[+]?[0-9 ]+$'
                                   and lower(btrim(m.sender)) <> 'unknown'
                                 group by btrim(m.sender)) x
                         order by lower(x.s), x.n) y
                 order by y.n, y.s
                 limit 30) z),
       false,
       'Trusted MoMo SMS sender ids (as the phone shows them, case doesn''t matter). SMS from other senders, and from phone numbers, are kept for the admin but never credit a deposit.'
on conflict (key) do nothing;

-- 'unknown' is never a trusted sender: taken out of a list that has it (when others remain).
update public.app_settings
   set value = (select jsonb_agg(e order by n) from jsonb_array_elements(value) with ordinality as x(e, n)
                 where lower(btrim(e #>> '{}')) <> 'unknown')
 where key = 'momo_senders' and jsonb_typeof(value) = 'array'
   and exists (select 1 from jsonb_array_elements(value) e where lower(btrim(e #>> '{}')) = 'unknown')
   and exists (select 1 from jsonb_array_elements(value) e where lower(btrim(e #>> '{}')) <> 'unknown');

-- MoMo matching gains auto_max: a payment above it (GHS) is linked but waits for an admin (0 = no cap).
update public.app_settings
   set value = value || '{"auto_max": 0}'::jsonb
 where key = 'momo_match' and jsonb_typeof(value) = 'object' and not (value ? 'auto_max');

-- MoMo deposit accounts: any number of receiving numbers on any network. Each deposit request is
-- given one enabled account at random (players pay it from any network), so players never get the
-- whole list. Starts with the numbers already in momo_accounts, which becomes private and unused.
insert into public.app_settings (key, value, is_public, description)
select 'momo_deposit_accounts',
       coalesce((select jsonb_agg(jsonb_build_object(
                          'network', n.network,
                          'number', btrim(a.value ->> 'number'),
                          'name', left(coalesce(btrim(a.value ->> 'name'), ''), 60),
                          'enabled', coalesce((a.value ->> 'enabled')::boolean, true))
                        order by n.ord)
                   from unnest(array['mtn', 'telecel', 'at']) with ordinality as n(network, ord)
                   join public.app_settings s on s.key = 'momo_accounts' and jsonb_typeof(s.value) = 'object'
                   cross join lateral (select s.value -> n.network as value) a
                  where jsonb_typeof(a.value) = 'object'
                    and coalesce(btrim(a.value ->> 'number'), '') ~ '^0[0-9]{9}$'
                    and coalesce(jsonb_typeof(a.value -> 'enabled'), 'boolean') = 'boolean'),
                '[]'::jsonb),
       false,
       'Mobile money numbers players pay deposits to: network (mtn, telecel or at), 10-digit number, account name and whether it is in use. Each deposit request gets one account in use at random; players can pay it from any network.'
on conflict (key) do nothing;

update public.app_settings
   set is_public = false,
       description = 'Replaced by momo_deposit_accounts (kept for reference; nothing reads it).'
 where key = 'momo_accounts' and is_public;

-- Every game's smallest stake is at least 5 GHS (larger minimums an admin set are kept).
update public.app_settings
   set value = (select jsonb_object_agg(e.key,
                  case when jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'min') = 'number'
                            and (e.value ->> 'min')::numeric < 5
                       then e.value || jsonb_build_object('min', 5,
                              'max', greatest(5, coalesce((e.value ->> 'max')::numeric, 5)))
                       else e.value end)
                from jsonb_each(value) e)
 where key = 'game_limits' and jsonb_typeof(value) = 'object' and value <> '{}'::jsonb;

-- Christmas Daily Reward: +1 GHS each day of the streak (1 to 7), in place of the original
-- 1, 2, 3, 5, 8, 10, 20. Only while the amounts are still those defaults, so amounts an admin has
-- set are never overwritten (and pasting this again changes nothing).
update public.app_settings
   set value = '[1, 2, 3, 4, 5, 6, 7]'::jsonb
 where key = 'check_in_rewards' and value = '[1, 2, 3, 5, 8, 10, 20]'::jsonb;

-- The account name players see on a MoMo request (the number is pay_to).
alter table public.deposits add column if not exists pay_to_name text;

-- withdraw_rules gains payout_change_hold_hours on a database where the row already exists.
update public.app_settings
   set value = value || '{"payout_change_hold_hours": 24}'::jsonb
 where key = 'withdraw_rules' and jsonb_typeof(value) = 'object' and not (value ? 'payout_change_hold_hours');

-- =============================================================================
-- Settings check (adds withdraw_rules, signup_status, maintenance, announcement, faq,
-- admin_security, momo_senders and owner_id; withdraw_hours gains optional days, momo_match an
-- optional auto_max; support_contacts and crypto_cron get stricter)
-- =============================================================================

-- A whole number between p_min and p_max (true when the key is missing: p is null).
create or replace function public.setting_int_ok(p jsonb, p_min numeric, p_max numeric) returns boolean
language sql immutable security definer set search_path = '' as $$
  select p is null
      or (jsonb_typeof(p) = 'number' and (p #>> '{}')::numeric = floor((p #>> '{}')::numeric)
          and (p #>> '{}')::numeric between p_min and p_max)
$$;

-- A number between p_min and p_max (true when missing).
create or replace function public.setting_num_ok(p jsonb, p_min numeric, p_max numeric) returns boolean
language sql immutable security definer set search_path = '' as $$
  select p is null or (jsonb_typeof(p) = 'number' and (p #>> '{}')::numeric between p_min and p_max)
$$;

-- A string of at most p_max characters (true when missing).
create or replace function public.setting_text_ok(p jsonb, p_max int) returns boolean
language sql immutable security definer set search_path = '' as $$
  select p is null or (jsonb_typeof(p) = 'string' and char_length(p #>> '{}') <= p_max)
$$;

-- A JSON object whose keys are all in p_keys.
create or replace function public.setting_keys_ok(p jsonb, p_keys text[]) returns boolean
language sql immutable security definer set search_path = '' as $$
  select jsonb_typeof(p) = 'object'
     and not exists (select 1 from jsonb_object_keys(p) k where k <> all (p_keys))
$$;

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
      -- days is optional: the weekdays (0 = Sunday, platform time zone) withdrawals are open.
      v_ok := jsonb_typeof(p_value -> 'start') = v_num and jsonb_typeof(p_value -> 'end') = v_num
              and (p_value ->> 'start')::numeric = floor((p_value ->> 'start')::numeric)
              and (p_value ->> 'end')::numeric = floor((p_value ->> 'end')::numeric)
              and (p_value ->> 'start')::int >= 0 and (p_value ->> 'start')::int < (p_value ->> 'end')::int
              and (p_value ->> 'end')::int <= 24
              and (p_value -> 'days' is null
                   or (jsonb_typeof(p_value -> 'days') = 'array'
                       and jsonb_array_length(p_value -> 'days') between 1 and 7
                       and not exists (select 1 from jsonb_array_elements(p_value -> 'days') d
                                        where not public.setting_int_ok(d, 0, 6))
                       and (select count(distinct d #>> '{}') from jsonb_array_elements(p_value -> 'days') d)
                           = jsonb_array_length(p_value -> 'days')));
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
      -- auto_max (GHS, 0 = no cap) is optional: a payment above it waits for an admin.
      v_ok := jsonb_typeof(p_value -> 'window_minutes') = v_num and jsonb_typeof(p_value -> 'name_window_minutes') = v_num
              and (p_value ->> 'window_minutes')::numeric between 5 and 1440
              and (p_value ->> 'name_window_minutes')::numeric between 5 and 240
              and public.setting_num_ok(p_value -> 'auto_max', 0, 100000000);
    when 'momo_accounts' then
      v_ok := jsonb_typeof(p_value) = 'object';
      foreach v_k in array array['mtn', 'telecel', 'at'] loop
        v_ok := v_ok and jsonb_typeof(p_value -> v_k) = 'object'
                and coalesce(p_value -> v_k ->> 'number', '') ~ '^(|0[0-9]{9})$'
                and char_length(coalesce(p_value -> v_k ->> 'name', '')) <= 60
                and coalesce(jsonb_typeof(p_value -> v_k -> 'enabled'), 'boolean') = 'boolean';
      end loop;
    when 'momo_deposit_accounts' then
      -- Up to 30 accounts, each number once.
      v_ok := jsonb_typeof(p_value) = 'array' and jsonb_array_length(p_value) <= 30
              and not exists (select 1 from jsonb_array_elements(p_value) e
                               where jsonb_typeof(e) <> 'object'
                                  or coalesce(e ->> 'network', '') not in ('mtn', 'telecel', 'at')
                                  or coalesce(e ->> 'number', '') !~ '^0[0-9]{9}$'
                                  or jsonb_typeof(e -> 'name') is distinct from 'string'
                                  or char_length(e ->> 'name') > 60
                                  or coalesce(jsonb_typeof(e -> 'enabled'), 'boolean') <> 'boolean'
                                  or exists (select 1 from jsonb_object_keys(e) k where k not in ('network', 'number', 'name', 'enabled')))
              and (select count(distinct e ->> 'number') from jsonb_array_elements(p_value) e) = jsonb_array_length(p_value);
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
                                  -- 5 GHS is the smallest stake any game takes.
                                  or (e.value ->> 'min')::numeric < 5 or (e.value ->> 'min')::numeric > (e.value ->> 'max')::numeric);
    when 'simulated_players' then
      v_ok := jsonb_typeof(p_value -> 'enabled') = 'boolean'
              and jsonb_typeof(p_value -> 'min') = v_num and jsonb_typeof(p_value -> 'max') = v_num
              and (p_value ->> 'min')::numeric = floor((p_value ->> 'min')::numeric)
              and (p_value ->> 'max')::numeric = floor((p_value ->> 'max')::numeric)
              and (p_value ->> 'min')::numeric between 0 and 100000
              and (p_value ->> 'max')::numeric between (p_value ->> 'min')::numeric and 100000;
    when 'support_contacts' then
      -- What the Support screen can link to: a Telegram name or t.me link, a WhatsApp number and
      -- an https:// live chat address ('' = not set).
      v_ok := public.setting_keys_ok(p_value, array['whatsapp', 'telegram', 'live_chat_url'])
              and not exists (select 1 from jsonb_each(p_value) e where jsonb_typeof(e.value) <> 'string')
              and coalesce(p_value ->> 'whatsapp', '') ~ '^(|\+?[0-9 ]{7,20})$'
              and (coalesce(p_value ->> 'telegram', '') = ''
                   or p_value ->> 'telegram' ~ '^@?[A-Za-z0-9_]{4,32}$'
                   or p_value ->> 'telegram' ~ '^(https?://)?(www\.)?t\.me/[A-Za-z0-9_/+-]{1,100}$')
              and (coalesce(p_value ->> 'live_chat_url', '') = ''
                   or (p_value ->> 'live_chat_url' ~ '^https://[^\s]+$' and char_length(p_value ->> 'live_chat_url') <= 200));
    when 'crypto_auto' then
      v_ok := jsonb_typeof(p_value -> 'networks') = 'object'
              and jsonb_typeof(p_value -> 'networks' -> 'TRC20') = 'boolean'
              and jsonb_typeof(p_value -> 'networks' -> 'BEP20') = 'boolean'
              and jsonb_typeof(p_value -> 'payout_hour') = v_num
              and (p_value ->> 'payout_hour')::numeric = floor((p_value ->> 'payout_hour')::numeric)
              and (p_value ->> 'payout_hour')::numeric between 0 and 23
              and jsonb_typeof(p_value -> 'network_fee' -> 'TRC20') = v_num
              and jsonb_typeof(p_value -> 'network_fee' -> 'BEP20') = v_num
              and (p_value -> 'network_fee' ->> 'TRC20')::numeric between 0 and 100
              and (p_value -> 'network_fee' ->> 'BEP20')::numeric between 0 and 100;
    when 'crypto_rules' then
      v_ok := jsonb_typeof(p_value -> 'auto_max_usd') = v_num
              and (p_value ->> 'auto_max_usd')::numeric between 0 and 1000000
              and jsonb_typeof(p_value -> 'address_hold_hours') = v_num
              and (p_value ->> 'address_hold_hours')::numeric between 0 and 720
              and jsonb_typeof(p_value -> 'sweep_min' -> 'TRC20') = v_num
              and jsonb_typeof(p_value -> 'sweep_min' -> 'BEP20') = v_num
              and (p_value -> 'sweep_min' ->> 'TRC20')::numeric between 1 and 100000
              and (p_value -> 'sweep_min' ->> 'BEP20')::numeric between 0.5 and 100000;
    when 'crypto_cron' then
      -- https only: the secret travels in a header. 32+ characters, like CRYPTO_CRON_SECRET.
      v_ok := jsonb_typeof(p_value -> 'url') = 'string' and jsonb_typeof(p_value -> 'secret') = 'string'
              and (p_value ->> 'url' = '' or (p_value ->> 'url' ~ '^https://[^\s/?#]+[^\s?#]*$' and char_length(p_value ->> 'url') <= 200))
              and (p_value ->> 'secret' = '' or p_value ->> 'secret' ~ '^[A-Za-z0-9_-]{32,128}$');
    when 'withdraw_rules' then
      v_ok := public.setting_keys_ok(p_value, array['paused', 'pause_message', 'max_pending', 'daily_count', 'daily_amount',
                                                    'cooldown_minutes', 'min_account_age_hours', 'deposit_wagering',
                                                    'payout_change_hold_hours', 'methods'])
              and coalesce(jsonb_typeof(p_value -> 'paused'), 'boolean') = 'boolean'
              and public.setting_text_ok(p_value -> 'pause_message', 200)
              and public.setting_int_ok(p_value -> 'max_pending', 1, 20)
              and public.setting_int_ok(p_value -> 'daily_count', 0, 100)
              and public.setting_num_ok(p_value -> 'daily_amount', 0, 100000000)
              and public.setting_int_ok(p_value -> 'cooldown_minutes', 0, 10080)
              and public.setting_int_ok(p_value -> 'min_account_age_hours', 0, 8760)
              and public.setting_num_ok(p_value -> 'deposit_wagering', 0, 50)
              and public.setting_int_ok(p_value -> 'payout_change_hold_hours', 0, 168)
              and (p_value -> 'methods' is null
                   or (public.setting_keys_ok(p_value -> 'methods', array['mtn', 'telecel', 'at', 'usdt_trc20', 'usdt_bep20'])
                       and (select count(*) from jsonb_each(p_value -> 'methods') m where jsonb_typeof(m.value) = 'boolean') = 5));
    when 'signup_status' then
      v_ok := public.setting_keys_ok(p_value, array['open', 'message'])
              and jsonb_typeof(p_value -> 'open') = 'boolean'
              and public.setting_text_ok(p_value -> 'message', 200);
    when 'maintenance' then
      v_ok := public.setting_keys_ok(p_value, array['enabled', 'message'])
              and jsonb_typeof(p_value -> 'enabled') = 'boolean'
              and public.setting_text_ok(p_value -> 'message', 300);
    when 'announcement' then
      -- The link is a page of the app (/deposit, never //host) or an https:// address.
      v_ok := public.setting_keys_ok(p_value, array['enabled', 'text', 'tone', 'link'])
              and jsonb_typeof(p_value -> 'enabled') = 'boolean'
              and public.setting_text_ok(p_value -> 'text', 280)
              and coalesce(p_value ->> 'tone', 'info') in ('info', 'warning', 'promo')
              and coalesce(jsonb_typeof(p_value -> 'tone'), 'string') = 'string'
              and coalesce(jsonb_typeof(p_value -> 'link'), 'string') = 'string'
              and (coalesce(p_value ->> 'link', '') = ''
                   or p_value ->> 'link' ~ '^/([A-Za-z0-9_?=&.%-][A-Za-z0-9/_?=&.%-]*)?$'
                   or p_value ->> 'link' ~ '^https://[^[:space:]]+$')
              and char_length(coalesce(p_value ->> 'link', '')) <= 300;
    when 'faq' then
      v_ok := public.setting_keys_ok(p_value, array['show_builtin', 'items'])
              and coalesce(jsonb_typeof(p_value -> 'show_builtin'), 'boolean') = 'boolean'
              and (p_value -> 'items' is null
                   or (jsonb_typeof(p_value -> 'items') = 'array'
                       and jsonb_array_length(p_value -> 'items') <= 30
                       and not exists (select 1 from jsonb_array_elements(p_value -> 'items') i
                                        where not public.setting_keys_ok(i, array['q', 'a'])
                                           or jsonb_typeof(i -> 'q') is distinct from 'string'
                                           or jsonb_typeof(i -> 'a') is distinct from 'string'
                                           or char_length(btrim(i ->> 'q')) not between 1 and 160
                                           or char_length(btrim(i ->> 'a')) not between 1 and 1000)));
    when 'admin_security' then
      v_ok := public.setting_keys_ok(p_value, array['session_hours'])
              and p_value -> 'session_hours' is not null
              and public.setting_int_ok(p_value -> 'session_hours', 1, 720);
    when 'momo_senders' then
      -- 'unknown' is what an SMS forwarded without its sender is stored as: never trusted.
      v_ok := jsonb_typeof(p_value) = 'array' and jsonb_array_length(p_value) between 1 and 30
              and not exists (select 1 from jsonb_array_elements(p_value) e
                               where jsonb_typeof(e) <> 'string' or char_length(btrim(e #>> '{}')) not between 2 and 30
                                  or lower(btrim(e #>> '{}')) = 'unknown');
    when 'owner_id' then
      v_ok := jsonb_typeof(p_value) = 'null'
              or (jsonb_typeof(p_value) = 'string'
                  and p_value #>> '{}' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                  and exists (select 1 from public.profiles where id = (p_value #>> '{}')::uuid and role = 'admin'));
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
-- Real time: "something changed" signals
-- =============================================================================

-- The caller is an active admin (Row Level Security and Realtime use it).
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles
                  where id = (select auth.uid()) and role = 'admin' and status = 'active')
$$;

-- Adds one signal for a topic, at most once per transaction. settings, games, plans and tasks
-- reach every signed-in player; every other topic (settings_private too) only admins.
create or replace function public.live_touch(p_topic text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_flag text := 'xgame.live_' || p_topic;
begin
  if p_topic is null or p_topic !~ '^[a-z_]{2,40}$' then
    return;
  end if;
  if coalesce(current_setting(v_flag, true), '') = '' then
    perform set_config(v_flag, '1', true);
    insert into public.live_topics (topic, audience)
    values (p_topic, case when p_topic in ('settings', 'games', 'plans', 'tasks') then 'public' else 'admin' end);
  end if;
end;
$$;

-- Tells one player that something of theirs changed (skips the same player twice in a row).
create or replace function public.live_touch_user(p_user uuid, p_reason text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_user is null or coalesce(current_setting('xgame.live_last_user', true), '') = p_user::text then
    return;
  end if;
  perform set_config('xgame.live_last_user', p_user::text, true);
  insert into public.live_user_signals (user_id, reason) values (p_user, left(coalesce(p_reason, ''), 40));
end;
$$;

-- Trigger: signals each topic given as a trigger argument.
create or replace function public.live_on_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_topic text;
begin
  foreach v_topic in array tg_argv loop
    perform public.live_touch(v_topic);
  end loop;
  return null;
end;
$$;

-- Trigger: signals the player in column tg_argv[0] (reason tg_argv[1]); never on DELETE.
create or replace function public.live_on_user_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_new uuid;
  v_old uuid;
begin
  if tg_op = 'DELETE' then
    return null;
  end if;
  v_new := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid;
  perform public.live_touch_user(v_new, tg_argv[1]);
  if tg_op = 'UPDATE' then
    v_old := nullif(to_jsonb(old) ->> tg_argv[0], '')::uuid;
    if v_old is distinct from v_new then
      perform public.live_touch_user(v_old, tg_argv[1]);
    end if;
  end if;
  return null;
end;
$$;

-- Trigger: a public setting signals 'settings' (every signed-in player reloads them); a private
-- one only 'settings_private' (admins).
create or replace function public.live_on_setting_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_public boolean := false;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    v_public := new.is_public;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    v_public := v_public or old.is_public;
  end if;
  perform public.live_touch(case when v_public then 'settings' else 'settings_private' end);
  return null;
end;
$$;

-- Trigger: a friend who signs up with a player's code, or whose deposit completes, changes the
-- referrer's team screen.
create or replace function public.live_on_referral() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'profiles' then
    perform public.live_touch_user(new.referred_by, 'team');
  else
    perform public.live_touch_user((select referred_by from public.profiles where id = new.user_id), 'team');
  end if;
  return null;
end;
$$;

-- Topic triggers: inserts and deletes always, updates only when the row really changed.
do $$
declare
  v_t record;
begin
  for v_t in
    select * from (values
      ('games', 'games'), ('investment_plans', 'plans'), ('daily_tasks', 'tasks'),
      ('withdrawals', 'withdrawals'), ('deposits', 'deposits'), ('momo_sms', 'sms'), ('profiles', 'players'),
      ('device_claims', 'devices'), ('device_allow', 'devices'), ('plan_orders', 'orders'),
      ('promo_codes', 'promos'), ('promo_redemptions', 'promos')) as x(tbl, topic)
  loop
    execute format('drop trigger if exists live_change on public.%I', v_t.tbl);
    execute format('drop trigger if exists live_change_update on public.%I', v_t.tbl);
    execute format('create trigger live_change after insert or delete on public.%I '
                   'for each row execute function public.live_on_change(%L)', v_t.tbl, v_t.topic);
    execute format('create trigger live_change_update after update on public.%I '
                   'for each row when (old.* is distinct from new.*) execute function public.live_on_change(%L)',
                   v_t.tbl, v_t.topic);
  end loop;

  -- The player's own signal (their deposits, withdrawals, account and plan orders).
  for v_t in
    select * from (values
      ('withdrawals', 'user_id', 'withdrawal'), ('deposits', 'user_id', 'deposit'), ('profiles', 'id', 'profile'),
      ('plan_orders', 'user_id', 'plan')) as x(tbl, col, reason)
  loop
    execute format('drop trigger if exists live_user on public.%I', v_t.tbl);
    execute format('drop trigger if exists live_user_update on public.%I', v_t.tbl);
    execute format('create trigger live_user after insert on public.%I '
                   'for each row execute function public.live_on_user_change(%L, %L)', v_t.tbl, v_t.col, v_t.reason);
    execute format('create trigger live_user_update after update on public.%I '
                   'for each row when (old.* is distinct from new.*) execute function public.live_on_user_change(%L, %L)',
                   v_t.tbl, v_t.col, v_t.reason);
  end loop;
end $$;

-- Settings: public ones reach the players, private ones only admins.
drop trigger if exists live_change on public.app_settings;
create trigger live_change after insert or delete on public.app_settings
  for each row execute function public.live_on_setting_change();
drop trigger if exists live_change_update on public.app_settings;
create trigger live_change_update after update on public.app_settings
  for each row when (old.* is distinct from new.*) execute function public.live_on_setting_change();

-- The referrer of a new player, and of a player whose deposit completes.
drop trigger if exists live_referrer on public.profiles;
create trigger live_referrer after insert on public.profiles
  for each row when (new.referred_by is not null) execute function public.live_on_referral();
drop trigger if exists live_referrer on public.deposits;
create trigger live_referrer after insert on public.deposits
  for each row when (new.status = 'completed') execute function public.live_on_referral();
drop trigger if exists live_referrer_update on public.deposits;
create trigger live_referrer_update after update on public.deposits
  for each row when (new.status = 'completed' and old.status is distinct from 'completed')
  execute function public.live_on_referral();

-- Device events: only refusals (every login adds a row).
drop trigger if exists live_change on public.device_events;
create trigger live_change after insert on public.device_events
  for each row when (new.event in ('signup_blocked', 'login_blocked'))
  execute function public.live_on_change('devices');

-- Crypto: addresses are rescanned all the time, so only real money changes count, and a player
-- is not signalled for their address (their deposit screen reloads it already).
drop trigger if exists live_change on public.deposit_addresses;
create trigger live_change after insert on public.deposit_addresses
  for each row execute function public.live_on_change('crypto');
drop trigger if exists live_change_update on public.deposit_addresses;
create trigger live_change_update after update on public.deposit_addresses
  for each row when (old.credited_unswept is distinct from new.credited_unswept
                     or old.received_total is distinct from new.received_total
                     or old.swept_total is distinct from new.swept_total)
  execute function public.live_on_change('crypto');

drop trigger if exists live_change on public.crypto_transfers;
create trigger live_change after insert on public.crypto_transfers
  for each row execute function public.live_on_change('crypto');
drop trigger if exists live_change_update on public.crypto_transfers;
create trigger live_change_update after update on public.crypto_transfers
  for each row when (old.status is distinct from new.status or old.deposit_id is distinct from new.deposit_id)
  execute function public.live_on_change('crypto');
drop trigger if exists live_user on public.crypto_transfers;
create trigger live_user after insert on public.crypto_transfers
  for each row execute function public.live_on_user_change('user_id', 'crypto');
drop trigger if exists live_user_update on public.crypto_transfers;
create trigger live_user_update after update on public.crypto_transfers
  for each row when (old.status is distinct from new.status or old.deposit_id is distinct from new.deposit_id)
  execute function public.live_on_user_change('user_id', 'crypto');

drop trigger if exists live_change on public.crypto_sweeps;
create trigger live_change after insert on public.crypto_sweeps
  for each row execute function public.live_on_change('crypto');
drop trigger if exists live_change_update on public.crypto_sweeps;
create trigger live_change_update after update on public.crypto_sweeps
  for each row when (old.state is distinct from new.state)
  execute function public.live_on_change('crypto');

drop trigger if exists live_change on public.admin_audit;
create trigger live_change after insert on public.admin_audit
  for each row execute function public.live_on_change('audit');

-- Who sees which signal (a player's own signals: see "Sessions" below).
drop policy if exists "Players see public signals, admins all" on public.live_topics;
create policy "Players see public signals, admins all" on public.live_topics
  for select to authenticated using (audience = 'public' or (select public.is_admin()));

-- Old signals are only noise: removed every 10 minutes.
create or replace function public.live_cleanup() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_topics int;
  v_signals int;
begin
  delete from public.live_topics where at < now() - interval '15 minutes';
  get diagnostics v_topics = row_count;
  delete from public.live_user_signals where at < now() - interval '15 minutes';
  get diagnostics v_signals = row_count;
  return jsonb_build_object('topics', v_topics, 'signals', v_signals);
end;
$$;

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('xgame-live-cleanup', '*/10 * * * *', 'select public.live_cleanup();');
exception when others then
  raise notice 'pg_cron not available (%): call public.live_cleanup() now and then to remove old signals.', sqlerrm;
end $$;

-- Realtime sends the signal tables; deposits and withdrawals no longer travel over it (players
-- reload them when their own signal arrives). Wallet balances stay as they are.
do $$
declare
  v_t text;
begin
  foreach v_t in array array['live_topics', 'live_user_signals'] loop
    begin
      if not exists (select 1 from pg_catalog.pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_t) then
        execute format('alter publication supabase_realtime add table public.%I', v_t);
      end if;
    exception when others then
      raise notice 'Realtime publication: % not added (%)', v_t, sqlerrm;
    end;
  end loop;
  foreach v_t in array array['deposits', 'withdrawals'] loop
    begin
      if exists (select 1 from pg_catalog.pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_t) then
        execute format('alter publication supabase_realtime drop table public.%I', v_t);
      end if;
    exception when others then
      raise notice 'Realtime publication: % not removed (%)', v_t, sqlerrm;
    end;
  end loop;
end $$;

-- =============================================================================
-- Sessions: sign out everywhere, admin sessions that expire, maintenance
-- =============================================================================

-- When the caller signed in (the sign-in time Supabase keeps in the token's amr claim, which
-- survives token refreshes); null without one.
create or replace function public.jwt_signed_in_at() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select to_timestamp(max((e ->> 'timestamp')::bigint))
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr'
                                   else '[]'::jsonb end) e
   where e ->> 'timestamp' ~ '^[0-9]{1,12}$'
$$;

-- A sign-in at p_at is from before the player was signed out everywhere (same-second sign-ins
-- count as after: the token's time has whole seconds).
create or replace function public.signed_in_before_revoke(p_user uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p_at < date_trunc('second', p.sessions_revoked_at)
                     from public.profiles p
                    where p.id = p_user and p.sessions_revoked_at is not null and p_at is not null), false)
$$;

-- Server only (/api/auth/device): the token signed in at p_signed_in_at (epoch seconds) was
-- signed out everywhere.
create or replace function public.session_revoked(p_user uuid, p_signed_in_at bigint) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_signed_in_at is not null and public.signed_in_before_revoke(p_user, to_timestamp(p_signed_in_at))
$$;

-- The Supabase Auth session is gone (signed out) or began before the player was signed out
-- everywhere. Unknown (auth.sessions can't be read, or Row Level Security hides its rows from
-- this function) counts as fine, so nobody is locked out by mistake.
create or replace function public.auth_session_revoked(p_user uuid, p_session uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_count int;
  v_created timestamptz;
begin
  if p_user is null or p_session is null then
    return false;
  end if;
  begin
    if to_regclass('auth.sessions') is null or pg_catalog.row_security_active('auth.sessions') then
      return false;
    end if;
    execute 'select count(*), max(created_at) from auth.sessions where id = $1 and user_id = $2'
      into v_count, v_created using p_session, p_user;
  exception when others then
    return false;
  end;
  return v_count = 0 or public.signed_in_before_revoke(p_user, v_created);
end;
$$;

-- The caller's token is from after their last "sign out everywhere" (Row Level Security: a
-- signed-out token reads nothing, Realtime included). No sign-in time in the token = fine.
create or replace function public.session_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.signed_in_before_revoke(auth.uid(), public.jwt_signed_in_at())
$$;

-- Players read (and add or remove) only their own rows, and only with a token that wasn't
-- signed out.
drop policy if exists "Players read their own profile" on public.profiles;
create policy "Players read their own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own wallet" on public.wallets;
create policy "Players read their own wallet" on public.wallets
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own transactions" on public.wallet_transactions;
create policy "Players read their own transactions" on public.wallet_transactions
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own deposits" on public.deposits;
create policy "Players read their own deposits" on public.deposits
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own withdrawals" on public.withdrawals;
create policy "Players read their own withdrawals" on public.withdrawals
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own investments" on public.investments;
create policy "Players read their own investments" on public.investments
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players read their own favorites" on public.favorite_games;
create policy "Players read their own favorites" on public.favorite_games
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players add their own favorites" on public.favorite_games;
create policy "Players add their own favorites" on public.favorite_games
  for insert to authenticated with check (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players remove their own favorites" on public.favorite_games;
create policy "Players remove their own favorites" on public.favorite_games
  for delete to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));
drop policy if exists "Players see their own signals" on public.live_user_signals;
create policy "Players see their own signals" on public.live_user_signals
  for select to authenticated using (user_id = (select auth.uid()) and (select public.session_ok()));

-- Maintenance mode is on.
create or replace function public.maintenance_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((public.setting('maintenance') ->> 'enabled')::boolean, false)
$$;

-- Signed-in player with an active profile (reads), whose session wasn't signed out everywhere.
create or replace function public.require_profile() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  select status into v_status from public.profiles where id = v_uid;
  if v_status is null then
    raise exception 'profile_missing';
  end if;
  if v_status <> 'active' then
    raise exception 'account_suspended';
  end if;
  if public.signed_in_before_revoke(v_uid, public.jwt_signed_in_at()) then
    raise exception 'session_revoked';
  end if;
  return v_uid;
end;
$$;

-- Signed-in player whose session passed the device check, even during maintenance (cash-outs,
-- cancels and refunds).
create or replace function public.require_player_any() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if v_session is null or not public.session_verified(v_uid, v_session) then
    raise exception 'device_not_verified';
  end if;
  return v_uid;
end;
$$;

-- Signed-in player whose session passed the device check (anything that moves money). During
-- maintenance only admins.
create or replace function public.require_player() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
begin
  if public.maintenance_on()
     and not exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    raise exception 'maintenance';
  end if;
  return v_uid;
end;
$$;

-- An admin who signed in within admin_security.session_hours. Marks the transaction as an admin
-- action, so the audit log knows who did it (player actions by an admin account aren't marked).
create or replace function public.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_hours int := coalesce((public.setting('admin_security') ->> 'session_hours')::int, 12);
  v_signed_in timestamptz;
begin
  if not exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    raise exception 'forbidden';
  end if;
  v_signed_in := public.jwt_signed_in_at();
  if v_signed_in is null or v_signed_in < now() - make_interval(hours => greatest(1, v_hours)) then
    raise exception 'admin_reauth_required';
  end if;
  perform set_config('xgame.admin_id', v_uid::text, true);
  return v_uid;
end;
$$;

-- Server routes check the caller with these (they raise the same codes as the RPCs).
create or replace function public.admin_guard() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return true;
end;
$$;

create or replace function public.player_guard() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  return public.require_player();
end;
$$;

-- The signed-in account (null when signed out). Never refuses for maintenance.
create or replace function public.me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_result jsonb;
begin
  if v_uid is null then
    return null;
  end if;
  if public.signed_in_before_revoke(v_uid, public.jwt_signed_in_at()) then
    raise exception 'session_revoked';
  end if;
  select jsonb_build_object(
      'id', p.id,
      'full_name', p.full_name,
      'phone', p.phone,
      'country_code', p.country_code,
      'timezone', p.timezone,
      'referral_code', p.referral_code,
      'role', p.role,
      'admin_level', public.admin_level_of(p.id),
      'status', p.status,
      'tier', p.tier,
      'created_at', p.created_at,
      'balance', coalesce(w.balance, 0),
      'session_verified', v_session is not null and public.session_verified(p.id, v_session),
      -- An admin held this player's play (bets are refused); the reason is for the player.
      'play_held', p.play_hold,
      'play_hold_reason', case when p.play_hold then p.play_hold_reason end)
    into v_result
    from public.profiles p
    left join public.wallets w on w.user_id = p.id
   where p.id = v_uid;
  return v_result;
end;
$$;

-- Sign-up step 1 (server only), now across browsers. See device_lock_mode. Closed sign-ups are
-- refused first, without logging or locking anything.
create or replace function public.device_reserve_signup(
  p_device_ids text[], p_fp_full text, p_fp_hardware text, p_ip text, p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_keys text[] := public.device_lock_keys(p_device_ids, p_fp_full, p_components);
  v_strict boolean := public.device_strict();
  v_sig text := public.device_signature(p_components);
  v_hw text := public.device_hw_signature(p_components);
  v_ip inet := public.safe_inet(p_ip);
  v_ip_key text := public.ip_key(public.safe_inet(p_ip));
  v_limit int := public.setting_num('signup_max_per_ip_per_day', 3)::int;
  v_reservation uuid := gen_random_uuid();
  v_reason text;
  v_key text;
begin
  if coalesce((public.setting('signup_status') ->> 'open')::boolean, true) is false then
    return jsonb_build_object('ok', false, 'reason', 'signups_paused');
  end if;

  if p_fp_full is null or p_fp_full !~ '^[0-9a-f]{64}$' then
    v_reason := 'device_unidentified';
  end if;

  -- Serialize sign-ups that share a device key or a network (keys are sorted, the network
  -- lock comes last, so this can't deadlock).
  foreach v_key in array v_keys loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;
  if v_ip_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('ip:' || v_ip_key, 0));
  end if;

  -- Forget sign-ups that never finished.
  delete from public.device_claims
   where user_id is null and reservation is not null and created_at < now() - interval '15 minutes';

  -- A device id always belongs to one account; in strict mode so do its fingerprints.
  if v_reason is null and exists (
    select 1 from public.device_claims c where c.key = any (v_keys) and (v_strict or c.key like 'did:%')
  ) then
    v_reason := 'device_taken';
  end if;

  -- The same device on the same network as another account.
  if v_reason is null and public.device_seen_on_network(null, v_ip_key, p_fp_full, p_fp_hardware, v_sig, v_hw, null) then
    v_reason := 'device_taken';
  end if;

  -- With signup_country_match on, the phone number must be from the country they connect
  -- from. The server adds both countries (src/app/api/auth/signup); an attempt it couldn't
  -- place is let through.
  if v_reason is null and public.setting('signup_country_match') = 'true'::jsonb
     and p_components ->> 'phoneCountry' ~ '^[A-Z]{2}$' and p_components ->> 'ipCountry' ~ '^[A-Z]{2}$'
     and p_components ->> 'phoneCountry' <> p_components ->> 'ipCountry' then
    v_reason := 'country_mismatch';
  end if;

  if v_reason is null and v_ip_key is not null and (
    (select count(*) from public.device_events e
      where e.ip_key = v_ip_key and e.event = 'signup' and e.created_at > now() - interval '24 hours')
    + (select count(distinct c.reservation) from public.device_claims c
        where c.ip_key = v_ip_key and c.reservation is not null and c.user_id is null)
  ) >= v_limit then
    v_reason := 'network_limit';
  end if;

  if v_reason is not null then
    insert into public.device_events (event, reason, ip, ip_key, user_agent, device_ids, fp_full, fp_hardware, components)
    values ('signup_blocked', v_reason, v_ip, v_ip_key, left(p_user_agent, 512), coalesce(p_device_ids, '{}'),
            p_fp_full, p_fp_hardware, p_components);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  insert into public.device_claims (key, reservation, ip_key)
  select k, v_reservation, v_ip_key from unnest(v_keys) as k
  on conflict (key) do nothing;

  return jsonb_build_object('ok', true, 'reservation', v_reservation);
end;
$$;

-- Every login (server only): the device must not belong to another account, and the session
-- must not have been signed out. A login is logged at most once a minute per session.
create or replace function public.device_verify_session(
  p_user uuid, p_session uuid, p_device_ids text[], p_fp_full text, p_fp_hardware text,
  p_ip text, p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_keys text[] := public.device_lock_keys(p_device_ids, p_fp_full, p_components);
  v_strict boolean := public.device_strict();
  v_sig text := public.device_signature(p_components);
  v_hw text := public.device_hw_signature(p_components);
  v_ip inet := public.safe_inet(p_ip);
  v_ip_key text := public.ip_key(public.safe_inet(p_ip));
  v_status text;
  v_reason text;
  v_device_id text;
  v_key text;
  v_verified_at timestamptz;
begin
  select status into v_status from public.profiles where id = p_user;
  if v_status is null then
    return jsonb_build_object('ok', false, 'reason', 'profile_missing');
  end if;
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'account_suspended');
  end if;
  if p_session is null then
    return jsonb_build_object('ok', false, 'reason', 'session_missing');
  end if;
  if public.auth_session_revoked(p_user, p_session) then
    return jsonb_build_object('ok', false, 'reason', 'session_revoked');
  end if;

  if array_length(v_keys, 1) is null then
    v_reason := 'device_unidentified';
  end if;

  foreach v_key in array v_keys loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;

  if v_reason is null and exists (
    select 1 from public.device_claims c
     where c.key = any (v_keys) and c.user_id is distinct from p_user and (v_strict or c.key like 'did:%')
  ) then
    v_reason := 'device_taken';
  end if;

  -- Same device on the same network as another account in the last 30 days.
  if v_reason is null and public.device_seen_on_network(p_user, v_ip_key, p_fp_full, p_fp_hardware, v_sig, v_hw, 30) then
    v_reason := 'device_taken';
  end if;

  if v_reason is not null then
    insert into public.device_events (user_id, event, reason, ip, ip_key, user_agent, device_ids, fp_full, fp_hardware, components)
    values (p_user, 'login_blocked', v_reason, v_ip, v_ip_key, left(p_user_agent, 512), coalesce(p_device_ids, '{}'),
            p_fp_full, p_fp_hardware, p_components);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  insert into public.device_claims (key, user_id)
  select k, p_user from unnest(v_keys) as k
  on conflict (key) do nothing;

  select verified_at into v_verified_at
    from public.verified_sessions where session_id = p_session and user_id = p_user;

  insert into public.verified_sessions (session_id, user_id)
  values (p_session, p_user)
  on conflict (session_id) do update set user_id = excluded.user_id, verified_at = now();

  delete from public.verified_sessions where user_id = p_user and verified_at < now() - interval '90 days';

  -- The same session checked again within a minute (the endpoint called in a loop) isn't logged.
  if v_verified_at is null or v_verified_at < now() - interval '60 seconds' then
    insert into public.device_events (user_id, event, ip, ip_key, user_agent, device_ids, fp_full, fp_hardware, components)
    values (p_user, 'login', v_ip, v_ip_key, left(p_user_agent, 512), coalesce(p_device_ids, '{}'),
            p_fp_full, p_fp_hardware, p_components);
  end if;

  select substr(c.key, 5) into v_device_id
    from public.device_claims c
   where c.user_id = p_user and c.key = any (v_keys) and c.key like 'did:%'
   order by c.created_at, c.key
   limit 1;

  return jsonb_build_object('ok', true, 'device_id', v_device_id);
end;
$$;

-- Server only (/api/crypto/deposit): the player's deposit addresses need opening (none yet, or
-- not opened in the last minute), so the endpoint can't be used to make the server work in a loop.
create or replace function public.crypto_open_due(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.deposit_addresses
                      where user_id = p_user and viewed_at > now() - interval '60 seconds')
$$;

-- =============================================================================
-- Games: pausing a game (games.active = false) and holding one player's play
-- =============================================================================

-- The game takes new bets (slugs are hyphenated: aviator, red-or-black, bottle-flip). A game
-- that isn't listed is open.
create or replace function public.game_open(p_slug text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select active from public.games where slug = p_slug), true)
$$;

-- New bets: refused while the game is paused or the player's play is held.
create or replace function public.check_can_play(p_user uuid, p_slug text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.game_open(p_slug) then
    raise exception 'game_paused';
  end if;
  if exists (select 1 from public.profiles where id = p_user and play_hold) then
    raise exception 'play_held';
  end if;
end;
$$;

-- Bets during the betting window join the current round; later bets wait for the next one.
create or replace function public.aviator_bet(p_slot int, p_amount numeric, p_auto_cashout numeric default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_auto numeric(10, 2) := round(p_auto_cashout, 2);
  v_amount numeric(14, 2);
  v_round public.aviator_rounds;
  v_open boolean;
  v_bet public.aviator_bets;
  v_balance numeric;
begin
  if p_slot is null or p_slot not in (0, 1) then
    raise exception 'invalid_slot';
  end if;
  if v_auto is not null and (v_auto < 1.01 or v_auto > 1000) then
    raise exception 'invalid_auto_cashout';
  end if;
  v_amount := public.check_stake('aviator', p_amount);
  if exists (select 1 from public.aviator_bets
              where user_id = v_uid and slot = p_slot and status in ('queued', 'placed')) then
    raise exception 'slot_busy';
  end if;
  perform public.check_can_play(v_uid, 'aviator');

  v_round := public.aviator_current_round();
  v_open := now() < v_round.flight_starts_at;
  v_balance := public.wallet_apply(v_uid, -v_amount, 'bet', 'aviator');
  insert into public.aviator_bets (round_id, user_id, slot, amount, auto_cashout, status)
  values (case when v_open then v_round.id end, v_uid, p_slot, v_amount, v_auto,
          case when v_open then 'placed' else 'queued' end)
  returning * into v_bet;

  return jsonb_build_object('bet', to_jsonb(v_bet), 'balance', v_balance);
exception when unique_violation then
  raise exception 'slot_busy';
end;
$$;

-- Cancelling and cashing out still work while the game is paused, the play is held or the app
-- is in maintenance.
create or replace function public.aviator_cancel(p_bet bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_bet public.aviator_bets;
  v_balance numeric;
begin
  select * into v_bet from public.aviator_bets where id = p_bet and user_id = v_uid for update;
  if not found then
    raise exception 'bet_not_found';
  end if;
  if v_bet.status = 'queued'
     or (v_bet.status = 'placed' and exists (
       select 1 from public.aviator_rounds where id = v_bet.round_id and flight_starts_at > now())) then
    update public.aviator_bets set status = 'cancelled', settled_at = now() where id = v_bet.id;
    v_balance := public.wallet_apply(v_uid, v_bet.amount, 'bet_refund', 'aviator');
    return jsonb_build_object('bet_id', v_bet.id, 'balance', v_balance);
  end if;
  raise exception 'cannot_cancel';
end;
$$;

create or replace function public.aviator_cashout(p_bet bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_bet public.aviator_bets;
  v_round public.aviator_rounds;
  v_multiplier numeric(10, 2);
begin
  select * into v_bet from public.aviator_bets where id = p_bet and user_id = v_uid for update;
  if not found then
    raise exception 'bet_not_found';
  end if;
  if v_bet.status = 'cashed' then
    -- Already paid (e.g. auto cash-out got there first).
    return jsonb_build_object('bet', to_jsonb(v_bet), 'balance', public.balance_of(v_uid));
  end if;
  if v_bet.status <> 'placed' then
    raise exception 'not_active';
  end if;
  select * into v_round from public.aviator_rounds where id = v_bet.round_id;
  if now() < v_round.flight_starts_at then
    raise exception 'not_flying';
  end if;
  if now() >= v_round.crash_at then
    raise exception 'too_late';
  end if;
  v_multiplier := public.aviator_multiplier(v_round.flight_starts_at, now());
  if v_bet.auto_cashout is not null and v_bet.auto_cashout <= v_multiplier then
    v_multiplier := v_bet.auto_cashout;
  end if;
  v_bet := public.aviator_pay(v_bet, v_multiplier);
  return jsonb_build_object('bet', to_jsonb(v_bet), 'balance', public.balance_of(v_uid));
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
  perform public.check_can_play(v_uid, 'red-or-black');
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

-- The app server replays the flick (at the game's difficulty) and passes p_won: whether the
-- bottle landed upright. It then stays standing with the win chance. Refused during maintenance
-- (except admins), while the game is paused or the player's play is held, and for a session
-- that was signed out.
create or replace function public.bottle_flip_settle(
  p_user uuid, p_session uuid, p_stake numeric, p_won boolean, p_detail jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_role text;
  v_stake numeric(14, 2);
  v_rate numeric := public.game_payout('bottle_flip');
  v_landed boolean := coalesce(p_won, false);
  v_stays boolean;
  v_payout numeric(14, 2) := 0;
  v_balance numeric;
  v_stats jsonb;
begin
  select status, role into v_status, v_role from public.profiles where id = p_user;
  if v_status is null then
    raise exception 'profile_missing';
  end if;
  if v_status <> 'active' then
    raise exception 'account_suspended';
  end if;
  if p_session is null or not public.session_verified(p_user, p_session) then
    raise exception 'device_not_verified';
  end if;
  if public.auth_session_revoked(p_user, p_session) then
    raise exception 'session_revoked';
  end if;
  if public.maintenance_on() and v_role <> 'admin' then
    raise exception 'maintenance';
  end if;
  perform public.check_can_play(p_user, 'bottle-flip');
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

-- The game list with how many rounds were played on each in the last 24 hours (players also
-- count the simulated crowd's rounds). Paused games are listed too, with active = false.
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
        'active', g.active,
        'plays_24h', case g.slug
            when 'aviator' then (select count(*) from public.aviator_bets b
                                  where b.status <> 'cancelled' and b.created_at > now() - interval '24 hours')
            else (select count(*) from public.game_rounds r
                   where r.game = replace(g.slug, '-', '_') and r.created_at > now() - interval '24 hours')
          end + case when v_sim and g.active then public.plays_sim(g.slug) else 0 end
      ) order by g.sort, g.slug), '[]'::jsonb)
      from public.games g);
end;
$$;

-- Refunds and cancels still work during maintenance.
create or replace function public.cancel_deposit(p_deposit uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_row public.deposits;
begin
  update public.deposits set status = 'cancelled'
   where id = p_deposit and user_id = v_uid and status = 'awaiting_payment'
  returning * into v_row;
  if not found then
    raise exception 'deposit_not_open';
  end if;
  return to_jsonb(v_row);
end;
$$;

-- Not while the USDT is on its way.
create or replace function public.cancel_withdrawal(p_withdrawal uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_row public.withdrawals;
begin
  if exists (select 1 from public.withdrawals where id = p_withdrawal and user_id = v_uid and crypto_state = 'sending') then
    raise exception 'withdrawal_sending';
  end if;
  update public.withdrawals set status = 'cancelled'
   where id = p_withdrawal and user_id = v_uid and status = 'pending' and crypto_state is distinct from 'sending'
  returning * into v_row;
  if not found then
    raise exception 'withdrawal_not_pending';
  end if;
  return to_jsonb(v_row) - 'crypto_raw' || jsonb_build_object('balance', public.balance_of(v_uid));
end;
$$;

-- =============================================================================
-- Withdrawals: the admin's rules, applied at once
-- =============================================================================

-- Whether withdrawals can be requested right now (withdraw_hours: hours and optional weekdays,
-- platform time zone).
create or replace function public.withdraw_open_now() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    extract(hour from now() at time zone s.tz)::int
      between coalesce((s.h ->> 'start')::int, 0) and coalesce((s.h ->> 'end')::int, 24) - 1
    and (jsonb_typeof(s.h -> 'days') is distinct from 'array'
         or (s.h -> 'days') @> to_jsonb(extract(dow from now() at time zone s.tz)::int)),
    true)
  from (select public.setting('withdraw_hours') as h,
               coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra') as tz) s
$$;

-- When withdrawals open next (null while they are open).
create or replace function public.withdraw_next_open_at() returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare
  v_h jsonb := coalesce(public.setting('withdraw_hours'), '{}'::jsonb);
  v_tz text := coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  v_day date := (now() at time zone v_tz)::date;
  v_at timestamptz;
begin
  if public.withdraw_open_now() then
    return null;
  end if;
  for d in 0..7 loop
    v_at := ((v_day + d) + make_interval(hours => coalesce((v_h ->> 'start')::int, 0))) at time zone v_tz;
    if v_at > now() and (jsonb_typeof(v_h -> 'days') is distinct from 'array'
                         or (v_h -> 'days') @> to_jsonb(extract(dow from (v_day + d))::int)) then
      return v_at;
    end if;
  end loop;
  return null;
end;
$$;

-- Money not played through yet: bonuses x bonus_wagering plus deposits not yet paid back out x
-- withdraw_rules.deposit_wagering, minus everything played (bets and plan purchases, less
-- refunds and returned stakes).
create or replace function public.bonus_locked(p_user uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(0, round(
      coalesce(sum(t.amount) filter (where t.kind in ('check_in', 'task', 'promo', 'referral_bonus')), 0)
        * greatest(0, public.setting_num('bonus_wagering', 1))
      + greatest(0, coalesce(sum(t.amount) filter (where t.kind = 'deposit'), 0)
                    - (select coalesce(sum(w.amount), 0) from public.withdrawals w where w.user_id = p_user and w.status = 'paid'))
        * greatest(0, coalesce((public.setting('withdraw_rules') ->> 'deposit_wagering')::numeric, 0))
      - (coalesce(-sum(t.amount) filter (where t.kind in ('bet', 'stake')), 0)
         - coalesce(sum(t.amount) filter (where t.kind in ('bet_refund', 'stake_return')), 0)),
    2))
    from public.wallet_transactions t
   where t.user_id = p_user
$$;

-- The same payout destination (BNB Smart Chain addresses in any letter case).
create or replace function public.payout_same_destination(p_method text, p_a text, p_b text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select case when p_method = 'usdt_bep20' then lower(p_a) is not distinct from lower(p_b)
              else p_a is not distinct from p_b end
$$;

-- When a changed payout account may be withdrawn to (null when it isn't held). A player's first
-- account isn't held, nor one every earlier withdrawal (of any status) went to.
create or replace function public.payout_ok_at(p_user uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select p.payout_updated_at + make_interval(hours => h.hours)
    from public.profiles p,
         (select coalesce((public.setting('withdraw_rules') ->> 'payout_change_hold_hours')::int, 0) as hours) h
   where p.id = p_user and h.hours > 0 and p.payout_updated_at is not null
     and p.payout_updated_at + make_interval(hours => h.hours) > now()
     and exists (select 1 from public.withdrawals w
                  where w.user_id = p_user
                    and not public.payout_same_destination(p.payout_method, w.destination, p.payout_destination))
$$;

-- Saves where the player's withdrawals go. Not while a withdrawal is waiting, and never one of
-- the platform's own deposit addresses. Saving the same account again (e.g. to fix the name)
-- doesn't start a new payout-change hold.
create or replace function public.set_payout_account(p_method text, p_destination text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_destination text := public.payout_destination(p_method, p_destination);
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if p_method is null or p_method not in ('mtn', 'telecel', 'at', 'usdt_trc20', 'usdt_bep20') then
    raise exception 'invalid_method';
  end if;
  if v_destination is null
     or exists (select 1 from public.deposit_addresses where lower(address) = lower(v_destination)) then
    raise exception 'invalid_destination';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 60 or v_name !~ '[[:alpha:]]' then
    raise exception 'invalid_payer_name';
  end if;
  if exists (select 1 from public.withdrawals where user_id = v_uid and status = 'pending') then
    raise exception 'withdrawal_pending';
  end if;
  update public.profiles
     set payout_method = p_method, payout_destination = v_destination, payout_name = v_name,
         payout_updated_at = case when payout_method is not distinct from p_method
                                       and public.payout_same_destination(p_method, payout_destination, v_destination)
                                  then payout_updated_at else now() end
   where id = v_uid;
  return public.withdraw_state();
end;
$$;

-- The withdrawal rules as they apply to one player now (times in epoch ms, null = nothing to wait for).
create or replace function public.withdraw_rules_for(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_r jsonb := coalesce(public.setting('withdraw_rules'), '{}'::jsonb);
  v_h jsonb := coalesce(public.setting('withdraw_hours'), '{}'::jsonb);
  v_tz text := coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  v_today timestamptz := public.local_day_start(v_tz);
  v_p public.profiles;
  v_cooldown int := coalesce((v_r ->> 'cooldown_minutes')::int, 0);
  v_age int := coalesce((v_r ->> 'min_account_age_hours')::int, 0);
  v_last timestamptz;
  v_today_count int;
  v_today_amount numeric;
begin
  select * into v_p from public.profiles where id = p_user;
  select max(created_at) into v_last from public.withdrawals where user_id = p_user and status in ('pending', 'paid');
  select count(*), coalesce(sum(amount), 0) into v_today_count, v_today_amount
    from public.withdrawals where user_id = p_user and status in ('pending', 'paid') and created_at >= v_today;
  return jsonb_build_object(
    'paused', coalesce((v_r ->> 'paused')::boolean, false),
    'pause_message', coalesce(v_r ->> 'pause_message', ''),
    'held', coalesce(v_p.withdraw_hold, false),
    'held_reason', v_p.withdraw_hold_reason,
    'method_enabled', v_p.payout_method is null
                      or coalesce((v_r -> 'methods' ->> v_p.payout_method)::boolean, true),
    'max_pending', coalesce((v_r ->> 'max_pending')::int, 3),
    'pending', (select count(*) from public.withdrawals where user_id = p_user and status = 'pending'),
    'daily_count', coalesce((v_r ->> 'daily_count')::int, 0),
    'daily_amount', coalesce((v_r ->> 'daily_amount')::numeric, 0),
    'today_count', v_today_count,
    'today_amount', v_today_amount,
    'cooldown_minutes', v_cooldown,
    'cooldown_until', case when v_cooldown > 0 and v_last + make_interval(mins => v_cooldown) > now()
                           then public.epoch_ms(v_last + make_interval(mins => v_cooldown)) end,
    'min_account_age_hours', v_age,
    'account_ok_at', case when v_age > 0 and v_p.created_at + make_interval(hours => v_age) > now()
                          then public.epoch_ms(v_p.created_at + make_interval(hours => v_age)) end,
    'payout_change_hold_hours', coalesce((v_r ->> 'payout_change_hold_hours')::int, 0),
    'payout_ok_at', public.epoch_ms(public.payout_ok_at(p_user)),
    'days', case when jsonb_typeof(v_h -> 'days') = 'array' then v_h -> 'days' else '[0, 1, 2, 3, 4, 5, 6]'::jsonb end,
    'start', coalesce((v_h ->> 'start')::int, 0),
    'end', coalesce((v_h ->> 'end')::int, 24),
    'next_open_at', public.epoch_ms(public.withdraw_next_open_at()),
    'deposit_wagering', coalesce((v_r ->> 'deposit_wagering')::numeric, 0));
end;
$$;

create or replace function public.withdraw_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_p public.profiles;
  v_balance numeric := coalesce(public.balance_of(v_uid), 0);
  v_locked numeric := least(coalesce(public.balance_of(v_uid), 0), public.bonus_locked(v_uid));
  v_auto jsonb := coalesce(public.setting('crypto_auto'), '{}'::jsonb);
begin
  select * into v_p from public.profiles where id = v_uid;
  return jsonb_build_object(
    'balance', v_balance,
    'bonus_locked', v_locked,
    'withdrawable', v_balance - v_locked,
    'account', case when v_p.payout_method is null then null else jsonb_build_object(
      'method', v_p.payout_method, 'destination', v_p.payout_destination, 'name', v_p.payout_name,
      'updated_at', v_p.payout_updated_at) end,
    'open_now', public.withdraw_open_now(),
    'has_deposit', exists (select 1 from public.deposits where user_id = v_uid and status = 'completed'),
    'pending', (select count(*) from public.withdrawals where user_id = v_uid and status = 'pending'),
    'crypto', jsonb_build_object(
      'networks', coalesce(v_auto -> 'networks', '{}'::jsonb),
      'payout_hour', coalesce((v_auto ->> 'payout_hour')::int, 16),
      'network_fee', coalesce(v_auto -> 'network_fee', '{}'::jsonb),
      'fx', public.setting_num('fx_ghs_per_usd', 14.6),
      -- Approved withdrawals requested before last_payout_at are paid at once, later ones at next_payout_at.
      'last_payout_at', public.epoch_ms(public.crypto_last_cutoff()),
      'next_payout_at', public.crypto_next_payout()),
    'rules', public.withdraw_rules_for(v_uid));
end;
$$;

-- Takes the amount from the wallet now. USDT withdrawals are worked out in USDT now and wait for
-- an admin's approval, then are paid by the server; mobile money is paid by an admin. The
-- admin's withdrawal rules are checked first, in the order the app explains them.
create or replace function public.request_withdrawal(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_p public.profiles;
  v_rules jsonb := coalesce(public.setting('withdraw_rules'), '{}'::jsonb);
  v_limits jsonb := coalesce(public.setting('withdraw_limits'), '{}'::jsonb);
  v_auto jsonb := coalesce(public.setting('crypto_auto'), '{}'::jsonb);
  v_today timestamptz := public.local_day_start(coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'));
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_fee numeric(14, 2);
  v_reference text := public.new_reference('WDR');
  v_balance numeric;
  v_network text;
  v_crypto_fee numeric(20, 6);
  v_crypto_amount numeric(20, 6);
  v_state text;
  v_row public.withdrawals;
  v_n int;
  v_sum numeric;
begin
  -- One request at a time per player, so two can't both pass the checks below.
  perform pg_advisory_xact_lock(hashtextextended('withdraw:' || v_uid::text, 0));
  select * into v_p from public.profiles where id = v_uid;
  if coalesce((v_rules ->> 'paused')::boolean, false) then
    raise exception 'withdrawals_paused';
  end if;
  if v_p.withdraw_hold then
    raise exception 'withdrawals_held';
  end if;
  if v_p.payout_method is null or v_p.payout_destination is null then
    raise exception 'payout_account_missing';
  end if;
  if coalesce((v_rules -> 'methods' ->> v_p.payout_method)::boolean, true) is false then
    raise exception 'withdraw_method_paused';
  end if;
  if not public.withdraw_open_now() then
    raise exception 'withdrawals_closed';
  end if;
  if coalesce((v_rules ->> 'min_account_age_hours')::int, 0) > 0
     and v_p.created_at > now() - make_interval(hours => (v_rules ->> 'min_account_age_hours')::int) then
    raise exception 'account_too_new';
  end if;
  if public.payout_ok_at(v_uid) is not null then
    raise exception 'payout_recently_changed';
  end if;
  if v_amount is null or v_amount < coalesce((v_limits ->> 'min')::numeric, 20)
     or v_amount > coalesce((v_limits ->> 'max')::numeric, 1000000) then
    raise exception 'amount_out_of_range';
  end if;
  if coalesce((public.setting('withdraw_requires_deposit') #>> '{}')::boolean, false)
     and not exists (select 1 from public.deposits where user_id = v_uid and status = 'completed') then
    raise exception 'deposit_required';
  end if;
  if (select count(*) from public.withdrawals where user_id = v_uid and status = 'pending')
     >= coalesce((v_rules ->> 'max_pending')::int, 3) then
    raise exception 'too_many_pending';
  end if;
  if coalesce((v_rules ->> 'cooldown_minutes')::int, 0) > 0 and exists (
       select 1 from public.withdrawals
        where user_id = v_uid and status in ('pending', 'paid')
          and created_at > now() - make_interval(mins => (v_rules ->> 'cooldown_minutes')::int)) then
    raise exception 'withdraw_cooldown';
  end if;
  select count(*), coalesce(sum(amount), 0) into v_n, v_sum
    from public.withdrawals where user_id = v_uid and status in ('pending', 'paid') and created_at >= v_today;
  if coalesce((v_rules ->> 'daily_count')::int, 0) > 0 and v_n >= (v_rules ->> 'daily_count')::int then
    raise exception 'daily_withdraw_count';
  end if;
  if coalesce((v_rules ->> 'daily_amount')::numeric, 0) > 0 and v_sum + v_amount > (v_rules ->> 'daily_amount')::numeric then
    raise exception 'daily_withdraw_amount';
  end if;
  v_balance := coalesce(public.balance_of(v_uid), 0);
  if v_amount > v_balance then
    raise exception 'insufficient_funds';
  end if;
  if v_amount > v_balance - public.bonus_locked(v_uid) then
    raise exception 'bonus_locked';
  end if;

  v_fee := round(v_amount * coalesce((v_limits ->> 'fee_rate')::numeric, 0), 2);
  v_network := case v_p.payout_method when 'usdt_trc20' then 'TRC20' when 'usdt_bep20' then 'BEP20' end;
  if v_network is not null then
    v_crypto_fee := coalesce((v_auto -> 'network_fee' ->> v_network)::numeric, 0);
    v_crypto_amount := floor(((v_amount - v_fee) / public.setting_num('fx_ghs_per_usd', 14.6) - v_crypto_fee) * 100) / 100;
    if v_crypto_amount < 1 then
      raise exception 'crypto_amount_too_small';
    end if;
    v_state := case when coalesce((v_auto -> 'networks' ->> v_network)::boolean, false) then 'review' end;
  end if;

  v_balance := public.wallet_apply(v_uid, -v_amount, 'withdrawal', v_reference);
  insert into public.withdrawals (reference, user_id, method, destination, account_name, amount, fee, net_amount,
                                  network, crypto_amount, crypto_fee, crypto_state)
  values (v_reference, v_uid, v_p.payout_method, v_p.payout_destination, v_p.payout_name, v_amount, v_fee, v_amount - v_fee,
          v_network, v_crypto_amount, v_crypto_fee, v_state)
  returning * into v_row;
  return to_jsonb(v_row) - 'crypto_raw' || jsonb_build_object('balance', v_balance);
end;
$$;

-- The approved USDT withdrawals due on one network: those requested before the last payout time
-- that has passed. So a request made before today's payout time is paid today (at once if it is
-- approved later), and one made after it at tomorrow's. Holds any the server shouldn't send.
-- Nothing is sent while withdrawals are paused or the app is in maintenance, and the payouts of
-- players whose withdrawals are held are held too.
create or replace function public.crypto_payout_due(p_network text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_auto jsonb := coalesce(public.setting('crypto_auto'), '{}'::jsonb);
  v_tz text := coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  v_cutoff timestamptz := public.crypto_last_cutoff();
  v_day date := (v_cutoff at time zone v_tz)::date;
  v_w record;
  v_reason text;
  v_items jsonb;
begin
  if coalesce((v_auto -> 'networks' ->> p_network)::boolean, false) is false then
    return jsonb_build_object('due', false, 'reason', 'off');
  end if;
  if coalesce((public.setting('withdraw_rules') ->> 'paused')::boolean, false) or public.maintenance_on() then
    return jsonb_build_object('due', false, 'reason', 'paused');
  end if;

  for v_w in
    select w.id, w.destination, p.status as player_status, p.withdraw_hold
      from public.withdrawals w join public.profiles p on p.id = w.user_id
     where w.status = 'pending' and w.network = p_network and w.crypto_state = 'queued' and w.created_at < v_cutoff
     order by w.created_at
     for update of w skip locked
  loop
    v_reason := case
      when v_w.player_status <> 'active' then 'The account is suspended'
      when v_w.withdraw_hold then 'withdraw_hold'
      when exists (select 1 from public.deposit_addresses d where lower(d.address) = lower(v_w.destination))
        then 'The payout address is one of this site''s deposit addresses'
    end;
    if v_reason is not null then
      update public.withdrawals set crypto_state = 'held', crypto_hold = v_reason where id = v_w.id and crypto_state = 'queued';
    end if;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', w.id, 'reference', w.reference, 'user_id', w.user_id, 'destination', w.destination,
      'amount', w.crypto_amount) order by w.created_at), '[]'::jsonb)
    into v_items
    from public.withdrawals w
   where w.status = 'pending' and w.network = p_network and w.crypto_state = 'queued' and w.created_at < v_cutoff;
  if jsonb_array_length(v_items) > 0 then
    insert into public.crypto_payout_runs (day, network, cutoff) values (v_day, p_network, v_cutoff)
    on conflict (day, network) do nothing;
  end if;

  return jsonb_build_object(
    'due', jsonb_array_length(v_items) > 0,
    'day', v_day,
    'cutoff', public.epoch_ms(v_cutoff),
    -- Sent in the last 24 hours (paid or on the way), for the server's daily limit.
    'sent_24h', (select coalesce(sum(crypto_amount), 0) from public.withdrawals
                  where network = p_network and crypto_txid is not null and crypto_sent_at > now() - interval '24 hours'
                    and (status = 'paid' or crypto_state = 'sending')),
    'items', v_items);
end;
$$;

-- Records the signed transaction before it is broadcast. Only a queued withdrawal can be
-- claimed, so it is never sent twice. Checked again here, because the admin may act while the
-- server prepares the payout: nothing is claimed while withdrawals are paused or the app is in
-- maintenance, and the payout of a player who was held or suspended meanwhile is held. false =
-- send nothing.
create or replace function public.crypto_payout_claim(
  p_withdrawal uuid, p_txid text, p_raw text, p_from text, p_expires timestamptz default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
  v_status text;
  v_hold boolean;
  v_reason text;
begin
  if coalesce((public.setting('withdraw_rules') ->> 'paused')::boolean, false) or public.maintenance_on() then
    return false;
  end if;
  -- The player row is locked, so a hold or suspension can't slip in until this is done.
  select p.status, p.withdraw_hold into v_status, v_hold
    from public.withdrawals w join public.profiles p on p.id = w.user_id
   where w.id = p_withdrawal
     for share of p;
  v_reason := case when v_status is distinct from 'active' then 'The account is suspended'
                   when v_hold then 'withdraw_hold' end;
  if v_reason is not null then
    update public.withdrawals set crypto_state = 'held', crypto_hold = v_reason
     where id = p_withdrawal and status = 'pending' and crypto_state = 'queued';
    return false;
  end if;
  update public.withdrawals
     set crypto_state = 'sending', crypto_txid = p_txid, crypto_raw = p_raw, crypto_from = p_from,
         crypto_sent_at = now(), crypto_expires_at = p_expires, crypto_error = null
   where id = p_withdrawal and status = 'pending' and crypto_state = 'queued';
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- =============================================================================
-- MoMo deposits: trusted SMS senders, stricter transaction ids, a cap on automatic credits
-- =============================================================================

-- An SMS sender id in momo_senders (case doesn't matter). A phone number is never trusted:
-- anyone can text the merchant phone. Nor is 'unknown' (an SMS forwarded without its sender).
create or replace function public.momo_sender_trusted(p_sender text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(btrim(p_sender), '') <> ''
     and btrim(p_sender) !~ '^[+]?[0-9 ]+$'
     and lower(btrim(p_sender)) <> 'unknown'
     and exists (select 1 from jsonb_array_elements_text(
                   case when jsonb_typeof(public.setting('momo_senders')) = 'array' then public.setting('momo_senders')
                        else '[]'::jsonb end) e
                  where lower(btrim(e)) = lower(btrim(p_sender)))
$$;

-- SMS that came in before senders were checked, from a sender that isn't trusted, are set aside
-- like new ones (an admin can still link one to a deposit by hand).
update public.momo_sms
   set status = 'ignored', note = 'untrusted_sender'
 where status = 'unmatched' and not public.momo_sender_trusted(sender);

-- A transaction id the player typed that may be looked for in the SMS text: never a phone
-- number (the payer's number is in the text too), and an SMS with the payer's name only.
create or replace function public.momo_body_token_ok(p_token text, p_sender_name text, p_sender_phone text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select p_sender_name is not null
     and coalesce(p_token, '') ~ '[0-9]{6,}'
     and p_token !~ '^(\+?233|0)[0-9]{9}$'
     and right(regexp_replace(p_token, '\D', '', 'g'), 9)
         is distinct from nullif(right(regexp_replace(coalesce(p_sender_phone, ''), '\D', '', 'g'), 9), '')
$$;

-- A cross-network SMS fits a deposit by name: the payer's name has 2+ words, all in the SMS
-- sender's name, and when the SMS has the sender's number, it is the deposit's payer phone.
create or replace function public.momo_name_fits(p_sms_name text, p_sms_phone text, p_payer text, p_payer_phone text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select cardinality(public.name_words(p_payer, 2)) >= 2
     and public.name_contains_all(p_sms_name, p_payer)
     and (nullif(regexp_replace(coalesce(p_sms_phone, ''), '\D', '', 'g'), '') is null
          or right(regexp_replace(coalesce(p_payer_phone, ''), '\D', '', 'g'), 9)
             = right(regexp_replace(p_sms_phone, '\D', '', 'g'), 9))
$$;

-- Links an SMS to a deposit and completes the deposit (the deposits trigger credits the wallet).
-- An automatic match above momo_match.auto_max only links them: the deposit waits ('pending')
-- for an admin.
create or replace function public.momo_confirm(p_sms uuid, p_deposit uuid, p_rule text, p_via text, p_admin uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_sender text;
  v_max numeric := coalesce((public.setting('momo_match') ->> 'auto_max')::numeric, 0);
begin
  if p_via = 'sms' and v_max > 0 and (select amount from public.deposits where id = p_deposit) > v_max then
    update public.momo_sms
       set status = 'matched', deposit_id = p_deposit, match_rule = p_rule, note = coalesce(note, 'above_auto_max')
     where id = p_sms
    returning sender_name into v_sender;
    update public.deposits
       set status = 'pending', match_rule = p_rule, payer_name = coalesce(payer_name, v_sender)
     where id = p_deposit;
    return;
  end if;
  update public.momo_sms
     set status = 'matched', deposit_id = p_deposit, match_rule = p_rule, reviewed_by = p_admin
   where id = p_sms
  returning sender_name into v_sender;
  update public.deposits
     set status = 'completed', confirmed_via = p_via, match_rule = p_rule, reviewed_by = coalesce(p_admin, reviewed_by),
         payer_name = coalesce(payer_name, v_sender)
   where id = p_deposit;
end;
$$;

-- Tries to confirm an open MoMo deposit from an SMS that already arrived (when the player
-- submits their transaction id). Returns the SMS id, or null. Only SMS from trusted senders.
create or replace function public.momo_match_deposit(p_deposit uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_d public.deposits;
  v_s public.momo_sms;
  v_window interval := public.momo_window('window_minutes', 120);
  v_name_window interval := public.momo_window('name_window_minutes', 30);
  v_rule text;
begin
  select * into v_d from public.deposits
   where id = p_deposit and status in ('awaiting_payment', 'pending') and method in ('mtn', 'telecel', 'at')
     for update;
  if not found or exists (select 1 from public.momo_sms where deposit_id = p_deposit) then
    return null;
  end if;

  -- 1. Our pay code is in the SMS, same amount.
  select s.* into v_s from public.momo_sms s
   where s.status = 'unmatched' and s.amount = v_d.amount and v_d.pay_code is not null
     and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_window
     and public.momo_has_token(s.body, v_d.pay_code)
     and public.momo_sender_trusted(s.sender)
   order by s.created_at
   limit 1
     for update skip locked;
  if found then
    v_rule := 'code';
  end if;

  -- 2. The transaction id the player gave, same amount, and the name when the SMS has one. A
  --    transaction id found in the text must have 6+ digits (not just any word of the SMS), is
  --    never a phone number, and only counts in an SMS with the payer's name.
  if v_rule is null and v_d.tx_reference is not null then
    select s.* into v_s from public.momo_sms s
     where s.status = 'unmatched' and s.amount = v_d.amount
       and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_window
       and (upper(s.transaction_id) = upper(v_d.tx_reference)
            or (s.transaction_id is null and public.momo_body_token_ok(v_d.tx_reference, s.sender_name, s.sender_phone)
                and public.momo_has_token(s.body, v_d.tx_reference)))
       and (s.sender_name is null or public.name_overlaps(s.sender_name, v_d.payer_name))
       and public.momo_sender_trusted(s.sender)
     order by s.created_at
     limit 1
       for update skip locked;
    if found then
      v_rule := 'transaction_id';
    end if;
  end if;

  -- 3. Cross-network transfers carry no code: the sender's full name (2+ words), their number
  --    when the SMS has it, and the same amount; only when no other open deposit of that amount
  --    could be the one paid (else an admin decides).
  if v_rule is null and v_d.payer_name is not null then
    select s.* into v_s from public.momo_sms s
     where s.status = 'unmatched' and s.cross_network and s.amount = v_d.amount
       and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_name_window
       and public.momo_name_fits(s.sender_name, s.sender_phone, v_d.payer_name, v_d.payer_phone)
       and public.momo_sender_trusted(s.sender)
       and not exists (
         select 1 from public.deposits o
          where o.id <> v_d.id and o.status in ('awaiting_payment', 'pending') and o.method in ('mtn', 'telecel', 'at')
            and o.amount = s.amount
            and s.created_at between o.created_at - interval '10 minutes' and o.created_at + v_name_window
            and not exists (select 1 from public.momo_sms x where x.deposit_id = o.id))
     order by s.created_at
     limit 1
       for update skip locked;
    if found then
      v_rule := 'name';
    end if;
  end if;

  if v_rule is null then
    return null;
  end if;
  perform public.momo_confirm(v_s.id, v_d.id, v_rule, 'sms', null);
  return v_s.id;
end;
$$;

-- Tries to confirm an open deposit from a newly received SMS. Returns the deposit id, or null.
-- Never for an SMS from a sender that isn't trusted (an admin can still link it by hand).
create or replace function public.momo_match_sms(p_sms uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.momo_sms;
  v_d public.deposits;
  v_window interval := public.momo_window('window_minutes', 120);
  v_name_window interval := public.momo_window('name_window_minutes', 30);
  v_rule text;
  v_candidates int;
begin
  select * into v_s from public.momo_sms where id = p_sms and status = 'unmatched' for update;
  if not found or v_s.amount is null or not public.momo_sender_trusted(v_s.sender) then
    return null;
  end if;

  -- 1. An open deposit whose pay code is in the SMS, same amount.
  select d.* into v_d from public.deposits d
   where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
     and d.amount = v_s.amount and d.pay_code is not null
     and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_window
     and public.momo_has_token(v_s.body, d.pay_code)
     and not exists (select 1 from public.momo_sms x where x.deposit_id = d.id)
   order by d.created_at
   limit 1
     for update skip locked;
  if found then
    v_rule := 'code';
  end if;

  -- 2. A submitted deposit with this SMS's transaction id (or, when the SMS has none but has the
  --    payer's name, a 6+ digit id found in its text that isn't a phone number), same amount, and
  --    the name when the SMS has one.
  if v_rule is null then
    select d.* into v_d from public.deposits d
     where d.status = 'pending' and d.method in ('mtn', 'telecel', 'at') and d.amount = v_s.amount
       and d.tx_reference is not null
       and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_window
       and (upper(d.tx_reference) = upper(v_s.transaction_id)
            or (v_s.transaction_id is null and public.momo_body_token_ok(d.tx_reference, v_s.sender_name, v_s.sender_phone)
                and public.momo_has_token(v_s.body, d.tx_reference)))
       and (v_s.sender_name is null or public.name_overlaps(v_s.sender_name, d.payer_name))
       and not exists (select 1 from public.momo_sms x where x.deposit_id = d.id)
     order by d.created_at
     limit 1
       for update skip locked;
    if found then
      v_rule := 'transaction_id';
    end if;
  end if;

  -- 3. Cross-network: the sender's full name (2+ words) and number fit the only open deposit of
  --    this amount in the window. Any other open deposit of that amount (even one not paid or
  --    named yet) could be the one paid, so then an admin decides.
  if v_rule is null and v_s.cross_network and v_s.sender_name is not null then
    select count(*) into v_candidates from public.deposits d
     where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
       and d.amount = v_s.amount
       and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_name_window
       and not exists (select 1 from public.momo_sms x where x.deposit_id = d.id);
    if v_candidates = 1 then
      select d.* into v_d from public.deposits d
       where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
         and d.amount = v_s.amount
         and public.momo_name_fits(v_s.sender_name, v_s.sender_phone, d.payer_name, d.payer_phone)
         and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_name_window
         and not exists (select 1 from public.momo_sms x where x.deposit_id = d.id)
       limit 1
         for update skip locked;
      if found then
        v_rule := 'name';
      end if;
    end if;
  end if;

  if v_rule is null then
    return null;
  end if;
  perform public.momo_confirm(v_s.id, v_d.id, v_rule, 'sms', null);
  return v_d.id;
end;
$$;

-- Stores an SMS from /api/momo/sms (server only) and tries to confirm a deposit with it.
-- p_ignore: a money SMS that isn't an incoming payment (kept for the admin, never matched).
-- An SMS from a sender that isn't in momo_senders is kept as 'ignored' (note 'untrusted_sender').
create or replace function public.momo_sms_ingest(
  p_sender text, p_body text, p_received_at timestamptz default null, p_network text default null,
  p_amount numeric default null, p_transaction_id text default null, p_sender_name text default null,
  p_sender_phone text default null, p_reference text default null, p_cross_network boolean default false,
  p_ignore boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_body text := left(btrim(coalesce(p_body, '')), 2000);
  v_trusted boolean := public.momo_sender_trusted(p_sender);
  v_ignore boolean := coalesce(p_ignore, false) or not public.momo_sender_trusted(p_sender);
  v_id uuid;
  v_deposit uuid;
  v_existing public.momo_sms;
begin
  if v_body = '' then
    raise exception 'invalid_request';
  end if;
  insert into public.momo_sms (status, sender, body, network, amount, transaction_id, sender_name, sender_phone, reference,
                               cross_network, received_at, note)
  values (case when v_ignore then 'ignored' else 'unmatched' end,
          left(coalesce(nullif(btrim(p_sender), ''), 'unknown'), 64), v_body,
          case when p_network in ('mtn', 'telecel', 'at') then p_network end,
          case when p_amount > 0 then round(p_amount, 2) end,
          nullif(left(btrim(coalesce(p_transaction_id, '')), 64), ''),
          nullif(left(btrim(regexp_replace(coalesce(p_sender_name, ''), '\s+', ' ', 'g')), 120), ''),
          nullif(left(btrim(coalesce(p_sender_phone, '')), 20), ''),
          nullif(left(btrim(coalesce(p_reference, '')), 64), ''),
          coalesce(p_cross_network, false), p_received_at,
          case when not v_trusted then 'untrusted_sender' end)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_existing from public.momo_sms where md5(body) = md5(v_body);
    return jsonb_build_object('id', v_existing.id, 'duplicate', true, 'status', v_existing.status,
                              'deposit_id', v_existing.deposit_id);
  end if;

  if not v_ignore then
    v_deposit := public.momo_match_sms(v_id);
  end if;
  return jsonb_build_object('id', v_id, 'duplicate', false,
                            'status', case when v_deposit is not null then 'matched'
                                           when v_ignore then 'ignored' else 'unmatched' end,
                            'deposit_id', v_deposit);
end;
$$;

-- Admin > SMS: set an SMS aside ('ignored') or put it back ('unmatched') and try matching it
-- again. An SMS from a sender that isn't trusted can't go back to matching ('untrusted_sender':
-- trust the sender first, or link it to a deposit by hand). An empty note keeps the one it has.
create or replace function public.admin_set_sms_status(p_sms uuid, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_row public.momo_sms;
begin
  if p_status is null or p_status not in ('unmatched', 'ignored') then
    raise exception 'invalid_status';
  end if;
  select * into v_row from public.momo_sms where id = p_sms and status <> 'matched' for update;
  if not found then
    raise exception 'sms_not_open';
  end if;
  if p_status = 'unmatched' and not public.momo_sender_trusted(v_row.sender) then
    raise exception 'untrusted_sender';
  end if;
  update public.momo_sms
     set status = p_status, reviewed_by = v_admin,
         -- The sender has been trusted since: the old 'untrusted_sender' note no longer applies.
         note = coalesce(v_note, case when p_status = 'unmatched' and note = 'untrusted_sender' then null else note end)
   where id = p_sms
  returning * into v_row;
  if p_status = 'unmatched' then
    perform public.momo_match_sms(p_sms);
    select * into v_row from public.momo_sms where id = p_sms;
  end if;
  return to_jsonb(v_row);
end;
$$;

-- Mobile money: a request with the merchant number and a short pay code to put in the MoMo
-- reference; the player then submits who paid and the transaction id. Crypto: the player
-- sends first, then submits the USD value and the transaction hash. At most 3 open (unpaid or
-- waiting) MoMo deposits per player.
create or replace function public.create_deposit(
  p_method text, p_amount numeric, p_payer_phone text default null, p_network text default null,
  p_tx_reference text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_limits jsonb := coalesce(public.setting('deposit_limits'), '{}'::jsonb);
  v_methods jsonb := coalesce(public.setting('deposit_methods'), '{}'::jsonb);
  v_account jsonb;
  v_fx numeric := public.setting_num('fx_ghs_per_usd', 14.6);
  v_pay_to text;
  v_open int;
  v_row public.deposits;
begin
  if p_method in ('momo', 'mtn', 'telecel', 'at') then
    -- One account in use at random ('momo'), or one on the given network (older app versions).
    if coalesce((v_methods ->> 'momo')::boolean, true) then
      select e into v_account
        from jsonb_array_elements(coalesce(public.setting('momo_deposit_accounts'), '[]'::jsonb)) e
       where jsonb_typeof(e) = 'object' and coalesce((e ->> 'enabled')::boolean, true)
         and coalesce(e ->> 'number', '') ~ '^0[0-9]{9}$'
         and (p_method = 'momo' or e ->> 'network' = p_method)
       order by random()
       limit 1;
    end if;
    v_pay_to := v_account ->> 'number';
    if v_pay_to is null then
      raise exception 'method_unavailable';
    end if;
    if v_amount is null or v_amount < coalesce((v_limits ->> 'min')::numeric, 1)
       or v_amount > coalesce((v_limits ->> 'max')::numeric, 1000000) then
      raise exception 'amount_out_of_range';
    end if;
    if p_payer_phone is null or p_payer_phone !~ '^\+?[0-9]{9,15}$' then
      raise exception 'invalid_phone';
    end if;
    -- One request at a time per player, so parallel requests can't pass the count together.
    perform pg_advisory_xact_lock(hashtextextended('deposit:' || v_uid::text, 0));
    select count(*) into v_open from public.deposits
     where user_id = v_uid and status in ('awaiting_payment', 'pending') and method in ('mtn', 'telecel', 'at');
    if v_open >= 3 then
      raise exception 'too_many_open_deposits';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('pay_code', 0));
    -- method = the network of the account paid to.
    insert into public.deposits (reference, pay_code, user_id, method, amount, payer_phone, pay_to, pay_to_name, status)
    values (public.new_reference('DEP'), public.new_pay_code(), v_uid, v_account ->> 'network', v_amount, p_payer_phone,
            v_pay_to, nullif(btrim(coalesce(v_account ->> 'name', '')), ''), 'awaiting_payment')
    returning * into v_row;
  elsif p_method = 'crypto' then
    if coalesce((v_methods ->> 'crypto')::boolean, true) is false then
      raise exception 'method_unavailable';
    end if;
    if p_network is null or p_network not in ('TRC20', 'BEP20', 'ERC20', 'BTC') then
      raise exception 'invalid_network';
    end if;
    v_pay_to := nullif(btrim(public.setting('crypto_addresses') ->> p_network), '');
    if v_pay_to is null then
      raise exception 'method_unavailable';
    end if;
    -- For crypto, p_amount is the USD value sent.
    if v_amount is null or v_amount < public.setting_num('crypto_deposit_min_usd', 10) or v_amount > 100000 then
      raise exception 'amount_out_of_range';
    end if;
    if p_tx_reference is null or char_length(btrim(p_tx_reference)) < 10 then
      raise exception 'invalid_reference';
    end if;
    insert into public.deposits (reference, user_id, method, network, amount, usd_amount, pay_to, tx_reference, status)
    values (public.new_reference('DEP'), v_uid, 'crypto', p_network, round(v_amount * v_fx, 2), v_amount, v_pay_to,
            btrim(p_tx_reference), 'pending')
    returning * into v_row;
  else
    raise exception 'invalid_method';
  end if;
  return to_jsonb(v_row);
exception when unique_violation then
  raise exception 'reference_used';
end;
$$;

-- The player says they paid: the payer's name and the MoMo transaction id (6 to 40 letters,
-- digits, dots or dashes, with 6+ digits in a row, as MoMo ids have). Confirms at once when the
-- receiving phone's SMS is already in. Works during maintenance (the money was already sent).
create or replace function public.submit_deposit_reference(p_deposit uuid, p_tx_reference text, p_payer_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player_any();
  v_tx text := regexp_replace(btrim(coalesce(p_tx_reference, '')), '\s+', '', 'g');
  v_name text := nullif(btrim(regexp_replace(coalesce(p_payer_name, ''), '\s+', ' ', 'g')), '');
  v_method text;
  v_row public.deposits;
begin
  if v_tx !~ '^[A-Za-z0-9.-]{6,40}$' or v_tx !~ '[0-9]{6,}' then
    raise exception 'invalid_reference';
  end if;
  select method into v_method from public.deposits where id = p_deposit and user_id = v_uid;
  if (v_name is null and v_method in ('mtn', 'telecel', 'at'))
     or (v_name is not null and (char_length(v_name) < 2 or char_length(v_name) > 80 or v_name !~ '[[:alpha:]]')) then
    raise exception 'invalid_payer_name';
  end if;
  begin
    update public.deposits
       set tx_reference = v_tx, payer_name = coalesce(v_name, payer_name), status = 'pending'
     where id = p_deposit and user_id = v_uid and status = 'awaiting_payment'
    returning * into v_row;
  exception when unique_violation then
    raise exception 'reference_used';
  end;
  if not found then
    raise exception 'deposit_not_open';
  end if;
  perform public.momo_match_deposit(v_row.id);
  select * into v_row from public.deposits where id = v_row.id;
  return to_jsonb(v_row);
end;
$$;

-- =============================================================================
-- Promo codes: at most 10 wrong guesses an hour, and a wrong code never says why
-- =============================================================================

create or replace function public.redeem_promo(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_promo public.promo_codes;
  v_balance numeric;
begin
  -- One redeem at a time per player, so the guess count can't be raced.
  perform pg_advisory_xact_lock(hashtextextended('promo:' || v_uid::text, 0));
  if (select count(*) from public.promo_attempts where user_id = v_uid and at > now() - interval '1 hour') >= 10 then
    raise exception 'too_many_attempts';
  end if;

  select * into v_promo from public.promo_codes where code = v_code for update;
  if not found or not v_promo.active or (v_promo.starts_at is not null and v_promo.starts_at > now())
     or (v_promo.expires_at is not null and v_promo.expires_at <= now())
     or (v_promo.max_redemptions is not null and v_promo.redemptions >= v_promo.max_redemptions) then
    -- Returned, not raised, so the attempt is kept.
    insert into public.promo_attempts (user_id) values (v_uid);
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  insert into public.promo_redemptions (user_id, code, reward)
  values (v_uid, v_promo.code, v_promo.reward)
  on conflict do nothing;
  if not found then
    raise exception 'code_used';
  end if;
  update public.promo_codes set redemptions = redemptions + 1 where code = v_promo.code;

  v_balance := public.wallet_apply(v_uid, v_promo.reward, 'promo', v_promo.code);
  return jsonb_build_object('ok', true, 'code', v_promo.code, 'reward', v_promo.reward, 'balance', v_balance);
end;
$$;

-- =============================================================================
-- Audit log: what admins changed (and what was changed straight in the database)
-- =============================================================================

-- The admin whose request this transaction is (set by require_admin()); null for players, the
-- app server and the database jobs.
create or replace function public.acting_admin() returns uuid
language sql stable security definer set search_path = '' as $$
  select nullif(current_setting('xgame.admin_id', true), '')::uuid
$$;

-- Secrets (keys named secret, mnemonic or private_key, at any depth) shown as '••••'.
create or replace function public.audit_mask(p jsonb) returns jsonb
language plpgsql immutable security definer set search_path = '' as $$
begin
  if jsonb_typeof(p) = 'object' then
    return (select coalesce(jsonb_object_agg(e.key,
                     case when lower(e.key) in ('secret', 'mnemonic', 'private_key')
                               and coalesce(e.value #>> '{}', '') <> '' then to_jsonb('••••'::text)
                          else public.audit_mask(e.value) end), '{}'::jsonb)
              from jsonb_each(p) e);
  elsif jsonb_typeof(p) = 'array' then
    return (select coalesce(jsonb_agg(public.audit_mask(x.v) order by x.n), '[]'::jsonb)
              from jsonb_array_elements(p) with ordinality as x(v, n));
  end if;
  return p;
end;
$$;

-- A setting as admins see it: secrets masked, plus secret_set when the setting has a secret.
create or replace function public.setting_masked(p_value jsonb) returns jsonb
language sql immutable security definer set search_path = '' as $$
  select case when jsonb_typeof(p_value) = 'object' and p_value ? 'secret'
              then public.audit_mask(p_value) || jsonb_build_object('secret_set', coalesce(p_value ->> 'secret', '') <> '')
              else public.audit_mask(p_value) end
$$;

-- Writes one audit row (the acting admin, or actor 'sql' when there is none).
create or replace function public.audit_write(
  p_action text, p_type text, p_target text, p_summary text, p_before jsonb, p_after jsonb
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_admin uuid := public.acting_admin();
begin
  insert into public.admin_audit (actor, admin_id, admin_name, action, target_type, target_id, summary, before, after)
  values (case when v_admin is null then 'sql' else 'admin' end, v_admin,
          coalesce((select full_name from public.profiles where id = v_admin), session_user::text),
          p_action, p_type, p_target, left(coalesce(p_summary, ''), 300),
          public.audit_mask(p_before), public.audit_mask(p_after));
end;
$$;

-- Row trigger: logs meaningful changes made by an admin. Changes made straight in the database
-- (no admin, no API caller, not a scheduled job) to settings, games and player roles, status and
-- holds are logged as actor 'sql'. Player actions by an admin account are never logged.
create or replace function public.audit_admin_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.acting_admin();
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
  v_cols text[];
  v_type text;
  v_id text;
  v_action text;
  v_summary text;
  v_before jsonb;
  v_after jsonb;
  v_what text;
begin
  if v_admin is null then
    if tg_table_name not in ('app_settings', 'games', 'profiles')
       or nullif(current_setting('request.jwt.claims', true), '') is not null
       or session_user::text = 'authenticator'
       or coalesce(current_setting('application_name', true), '') = 'pg_cron' then
      return null;
    end if;
  end if;

  v_old := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row := coalesce(v_new, v_old);
  v_what := case tg_op when 'INSERT' then 'created' when 'DELETE' then 'deleted' else 'changed' end;

  case tg_table_name
    when 'app_settings' then
      if tg_op = 'UPDATE' and v_old -> 'value' is not distinct from v_new -> 'value' then
        return null;
      end if;
      v_type := 'setting';
      v_id := v_row ->> 'key';
      v_action := 'setting.' || case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
      v_summary := 'Setting ' || v_id || ' ' || v_what;
      v_before := v_old -> 'value';
      v_after := v_new -> 'value';

    when 'games' then
      v_type := 'game';
      v_id := v_row ->> 'slug';
      v_action := 'game.' || case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
      v_summary := case
        when tg_op = 'UPDATE' and (v_old ->> 'active')::boolean and not (v_new ->> 'active')::boolean
          then v_row ->> 'title' || ' paused'
        when tg_op = 'UPDATE' and not (v_old ->> 'active')::boolean and (v_new ->> 'active')::boolean
          then v_row ->> 'title' || ' open again'
        else 'Game ' || (v_row ->> 'title') || ' ' || v_what end;
      v_before := v_old;
      v_after := v_new;

    when 'investment_plans' then
      v_type := 'plan';
      v_id := v_row ->> 'id';
      v_action := 'plan.' || case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
      v_summary := 'Plan ' || coalesce(v_row ->> 'name', v_id) || ' ' || v_what;
      v_before := v_old;
      v_after := v_new;

    when 'daily_tasks' then
      v_type := 'task';
      v_id := v_row ->> 'id';
      v_action := 'task.' || case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
      v_summary := 'Task "' || coalesce(v_row ->> 'title', v_id) || '" ' || v_what;
      v_before := v_old;
      v_after := v_new;

    when 'promo_codes' then
      if tg_op = 'UPDATE' and (v_old - 'redemptions') = (v_new - 'redemptions') then
        return null;
      end if;
      v_type := 'promo';
      v_id := v_row ->> 'code';
      v_action := 'promo.' || case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
      v_summary := 'Promo code ' || v_id || ' ' || v_what;
      v_before := v_old;
      v_after := v_new;

    when 'profiles' then
      if tg_op <> 'UPDATE' then
        return null;
      end if;
      v_cols := case when v_admin is null
                     then array['role', 'status', 'withdraw_hold', 'play_hold']
                     else array['role', 'status', 'withdraw_hold', 'withdraw_hold_reason', 'play_hold', 'play_hold_reason',
                                'sessions_revoked_at'] end;
      if not exists (select 1 from unnest(v_cols) c where v_old -> c is distinct from v_new -> c) then
        return null;
      end if;
      v_type := 'player';
      v_id := v_row ->> 'id';
      v_action := case
        when v_old ->> 'status' is distinct from v_new ->> 'status'
          then case when v_new ->> 'status' = 'suspended' then 'player.suspend' else 'player.reinstate' end
        when v_old ->> 'role' is distinct from v_new ->> 'role' then 'player.role'
        when v_old -> 'withdraw_hold' is distinct from v_new -> 'withdraw_hold'
          or v_old -> 'withdraw_hold_reason' is distinct from v_new -> 'withdraw_hold_reason' then 'player.withdraw_hold'
        when v_old -> 'play_hold' is distinct from v_new -> 'play_hold'
          or v_old -> 'play_hold_reason' is distinct from v_new -> 'play_hold_reason' then 'player.play_hold'
        else 'player.sign_out' end;
      v_summary := coalesce(v_row ->> 'full_name', 'Player') || ': ' || case v_action
        when 'player.suspend' then 'suspended'
        when 'player.reinstate' then 'reinstated'
        when 'player.role' then 'role changed to ' || (v_new ->> 'role')
        when 'player.withdraw_hold' then case when (v_new ->> 'withdraw_hold')::boolean then 'withdrawals held' else 'withdrawals released' end
        when 'player.play_hold' then case when (v_new ->> 'play_hold')::boolean then 'play held' else 'play released' end
        else 'signed out everywhere' end;
      select jsonb_object_agg(c, v_old -> c), jsonb_object_agg(c, v_new -> c) into v_before, v_after
        from unnest(array['role', 'status', 'withdraw_hold', 'withdraw_hold_reason', 'play_hold', 'play_hold_reason',
                          'sessions_revoked_at']) c;

    when 'withdrawals' then
      if tg_op = 'INSERT' or (tg_op = 'UPDATE' and not exists (
           select 1 from unnest(array['status', 'crypto_state', 'admin_note', 'payout_reference', 'crypto_hold']) c
            where v_old -> c is distinct from v_new -> c)) then
        return null;
      end if;
      v_type := 'withdrawal';
      v_id := v_row ->> 'id';
      v_action := case
        when tg_op = 'DELETE' then 'withdrawal.delete'
        when v_old ->> 'status' is distinct from v_new ->> 'status' then 'withdrawal.' || (v_new ->> 'status')
        -- Back in the payout queue because the player's withdrawal hold was lifted.
        when v_new ->> 'crypto_state' = 'queued' and v_old ->> 'crypto_state' = 'held'
             and coalesce(current_setting('xgame.hold_released', true), '') = '1' then 'withdrawal.requeued'
        when v_new ->> 'crypto_state' = 'queued' and v_old ->> 'crypto_state' is distinct from 'queued' then 'withdrawal.approved'
        else 'withdrawal.update' end;
      v_summary := 'Withdrawal ' || (v_row ->> 'reference') || ' ' || case v_action
        when 'withdrawal.paid' then 'marked paid'
        when 'withdrawal.rejected' then 'rejected (refunded)'
        when 'withdrawal.cancelled' then 'cancelled'
        when 'withdrawal.approved' then 'approved'
        when 'withdrawal.requeued' then 'back in the payout queue (hold lifted)'
        when 'withdrawal.delete' then 'deleted'
        else 'changed' end || ' (' || (v_row ->> 'amount') || ' GHS)';
      v_before := v_old - 'crypto_raw';
      v_after := v_new - 'crypto_raw';

    when 'deposits' then
      if tg_op = 'INSERT' or (tg_op = 'UPDATE' and not exists (
           select 1 from unnest(array['status', 'amount', 'admin_note', 'confirmed_via', 'match_rule', 'reviewed_by']) c
            where v_old -> c is distinct from v_new -> c)) then
        return null;
      end if;
      v_type := 'deposit';
      v_id := v_row ->> 'id';
      v_action := case
        when tg_op = 'DELETE' then 'deposit.delete'
        when v_old ->> 'status' is distinct from v_new ->> 'status' then
          case v_new ->> 'status' when 'completed' then 'deposit.approved' else 'deposit.' || (v_new ->> 'status') end
        else 'deposit.update' end;
      v_summary := 'Deposit ' || (v_row ->> 'reference') || ' ' || case v_action
        when 'deposit.approved' then 'approved'
        when 'deposit.rejected' then 'rejected'
        when 'deposit.cancelled' then 'cancelled'
        when 'deposit.delete' then 'deleted'
        else 'changed' end || ' (' || (v_row ->> 'amount') || ' GHS)';
      v_before := v_old;
      v_after := v_new;

    when 'momo_sms' then
      if tg_op = 'INSERT' or (tg_op = 'UPDATE' and not exists (
           select 1 from unnest(array['status', 'deposit_id', 'note']) c where v_old -> c is distinct from v_new -> c)) then
        return null;
      end if;
      v_type := 'sms';
      v_id := v_row ->> 'id';
      v_action := case when tg_op = 'DELETE' then 'sms.delete' else 'sms.' || (v_row ->> 'status') end;
      v_summary := 'SMS from ' || (v_row ->> 'sender') || ' ' || case
        when tg_op = 'DELETE' then 'deleted'
        when v_new ->> 'status' = 'matched' then 'matched to a deposit'
        when v_new ->> 'status' = 'ignored' then 'set aside'
        else 'changed' end;
      v_before := v_old - 'body';
      v_after := v_new - 'body';

    when 'device_allow' then
      if tg_op = 'UPDATE' then
        return null;
      end if;
      v_type := 'device';
      v_id := v_row ->> 'key';
      v_action := case tg_op when 'INSERT' then 'device.allow' else 'device.allow_removed' end;
      v_summary := case tg_op when 'INSERT' then 'Device allowed for another account' else 'Device allowance removed' end;
      v_before := v_old;
      v_after := v_new;

    else
      return null;
  end case;

  perform public.audit_write(v_action, v_type, v_id, v_summary, v_before, v_after);
  return null;
end;
$$;

do $$
declare
  v_t text;
begin
  -- Inserts and deletes, plus updates that change the row.
  foreach v_t in array array['app_settings', 'games', 'investment_plans', 'daily_tasks', 'promo_codes', 'device_allow'] loop
    execute format('drop trigger if exists audit_change on public.%I', v_t);
    execute format('create trigger audit_change after insert or delete on public.%I '
                   'for each row execute function public.audit_admin_change()', v_t);
  end loop;
  foreach v_t in array array['app_settings', 'games', 'investment_plans', 'daily_tasks', 'promo_codes', 'profiles',
                             'withdrawals', 'deposits', 'momo_sms'] loop
    execute format('drop trigger if exists audit_change_update on public.%I', v_t);
    execute format('create trigger audit_change_update after update on public.%I '
                   'for each row when (old.* is distinct from new.*) execute function public.audit_admin_change()', v_t);
  end loop;
  -- Deleting a withdrawal, deposit or SMS by hand.
  foreach v_t in array array['withdrawals', 'deposits', 'momo_sms'] loop
    execute format('drop trigger if exists audit_change on public.%I', v_t);
    execute format('create trigger audit_change after delete on public.%I '
                   'for each row execute function public.audit_admin_change()', v_t);
  end loop;
end $$;

-- =============================================================================
-- Stored settings the stricter checks refuse (after the audit triggers, so the log keeps the
-- old and new value as actor 'sql')
-- =============================================================================

-- Support contacts are rewritten into a form the check accepts (otherwise every later save would
-- fail): a WhatsApp number keeps its digits, a Telegram name becomes its t.me link, an http://
-- chat address becomes https://, anything else is cleared.
update public.app_settings s
   set value = jsonb_build_object(
         'whatsapp', case
           when coalesce(s.value ->> 'whatsapp', '') ~ '^(|\+?[0-9 ]{7,20})$' then coalesce(s.value ->> 'whatsapp', '')
           when char_length(regexp_replace(coalesce(s.value ->> 'whatsapp', ''), '[^0-9]', '', 'g')) between 7 and 20
             then regexp_replace(s.value ->> 'whatsapp', '[^0-9]', '', 'g')
           else '' end,
         'telegram', case
           when coalesce(s.value ->> 'telegram', '') = ''
             or btrim(s.value ->> 'telegram') ~ '^@?[A-Za-z0-9_]{4,32}$'
             or btrim(s.value ->> 'telegram') ~ '^(https?://)?(www\.)?t\.me/[A-Za-z0-9_/+-]{1,100}$'
             then btrim(coalesce(s.value ->> 'telegram', ''))
           when regexp_replace(btrim(s.value ->> 'telegram'), '^@', '') ~ '^[A-Za-z0-9_]{1,100}$'
             then 'https://t.me/' || regexp_replace(btrim(s.value ->> 'telegram'), '^@', '')
           else '' end,
         'live_chat_url', case
           when btrim(coalesce(s.value ->> 'live_chat_url', '')) ~ '^https://[^\s]+$'
            and char_length(btrim(s.value ->> 'live_chat_url')) <= 200
             then btrim(s.value ->> 'live_chat_url')
           when btrim(coalesce(s.value ->> 'live_chat_url', '')) ~* '^http://[^\s]+$'
            and char_length(btrim(s.value ->> 'live_chat_url')) <= 199
             then 'https://' || substr(btrim(s.value ->> 'live_chat_url'), 8)
           else '' end)
 where s.key = 'support_contacts'
   and not public.setting_valid('support_contacts', s.value);

-- The scheduler's address must be https (the secret travels in a header): an http:// one is
-- upgraded. Until then crypto_cron_call() sends nothing.
update public.app_settings
   set value = jsonb_set(value, '{url}', to_jsonb('https://' || substr(value ->> 'url', 8)))
 where key = 'crypto_cron' and jsonb_typeof(value) = 'object' and value ->> 'url' ~* '^http://';

-- =============================================================================
-- Admin: the owner, players, holds, sign-out everywhere, bonuses
-- =============================================================================

-- Admin levels. The owner (owner_id) can do everything. A main admin can do everything except make,
-- change or remove admins. A support admin can do everything except money: no deposits,
-- withdrawals, payment SMS, crypto or money settings, and no moving money in or out of a wallet
-- (they still see the dashboard's totals). Admins from before the levels are main admins.
alter table public.profiles add column if not exists admin_level text;
do $$
begin
  alter table public.profiles add constraint profiles_admin_level_check check (admin_level in ('main', 'support'));
exception when duplicate_object then
  null;
end $$;

-- The owner admin (owner_id), or null.
create or replace function public.owner_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select case when jsonb_typeof(s.v) = 'string' and s.v #>> '{}' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              then (s.v #>> '{}')::uuid end
    from (select public.setting('owner_id') as v) s
$$;

-- 'owner', 'main' or 'support' for an admin; null for anyone else.
create or replace function public.admin_level_of(p_uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when p.role <> 'admin' then null
              when p.id = public.owner_id() then 'owner'
              else coalesce(p.admin_level, 'main') end
    from public.profiles p
   where p.id = p_uid
$$;

-- An admin allowed to act on money: anyone but a support admin.
create or replace function public.require_money_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
begin
  if public.admin_level_of(v_uid) = 'support' then
    raise exception 'support_admin_no_money';
  end if;
  return v_uid;
end;
$$;

-- Server routes that move money check the caller with this.
create or replace function public.admin_money_guard() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_money_admin();
  return true;
end;
$$;

-- Settings that decide where money goes and when (support admins can't change them).
create or replace function public.money_setting(p_key text) returns boolean
language sql immutable set search_path = '' as $$
  select p_key in ('fx_ghs_per_usd', 'deposit_limits', 'withdraw_limits', 'withdraw_hours', 'withdraw_requires_deposit',
                   'deposit_methods', 'momo_match', 'momo_accounts', 'momo_deposit_accounts', 'crypto_addresses',
                   'crypto_auto', 'crypto_rules', 'crypto_cron', 'withdraw_rules', 'momo_senders')
$$;

-- Only the owner may act on another admin's account.
create or replace function public.check_owner(p_admin uuid, p_target uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := public.owner_id();
begin
  if v_owner is not null and p_admin is distinct from v_owner
     and exists (select 1 from public.profiles where id = p_target and role = 'admin') then
    raise exception 'owner_only';
  end if;
end;
$$;

-- Ends a user's Supabase Auth sessions (and so their refresh tokens). Returns how many; 0 when
-- auth.sessions can't be reached (or Row Level Security hides its rows from this function).
create or replace function public.end_auth_sessions(p_user uuid) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_n int := 0;
begin
  begin
    if to_regclass('auth.sessions') is null or pg_catalog.row_security_active('auth.sessions') then
      return 0;
    end if;
    execute 'delete from auth.sessions where user_id = $1' using p_user;
    get diagnostics v_n = row_count;
  exception when others then
    v_n := 0;
  end;
  return v_n;
end;
$$;

-- Changes a user's status or role. p_role: 'player', 'main_admin' ('admin' means the same) or
-- 'support_admin'. Only the owner makes, changes or removes admins (while there is no owner, a main
-- admin can), and only the owner changes another admin's account; nobody changes their own role
-- or suspends themselves. A suspension signs the player out everywhere.
create or replace function public.admin_update_user(p_user uuid, p_status text default null, p_role text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_level text := public.admin_level_of(v_admin);
  v_row public.profiles;
  v_role text;
  v_new_level text;
  v_changes_role boolean;
begin
  if p_status is not null and p_status not in ('active', 'suspended') then
    raise exception 'invalid_status';
  end if;
  if p_role is not null and p_role not in ('player', 'admin', 'main_admin', 'support_admin') then
    raise exception 'invalid_role';
  end if;
  v_role := case when p_role is null then null when p_role = 'player' then 'player' else 'admin' end;
  v_new_level := case when p_role = 'support_admin' then 'support' when v_role = 'admin' then 'main' end;
  select * into v_row from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  v_changes_role := v_role is not null
                    and (v_role <> v_row.role
                         or (v_role = 'admin' and v_new_level is distinct from coalesce(v_row.admin_level, 'main')));
  if p_user = v_admin and (p_status = 'suspended' or v_changes_role) then
    raise exception 'cannot_change_self';
  end if;
  if v_changes_role and v_level is distinct from 'owner'
     and (public.owner_id() is not null or v_level = 'support') then
    raise exception 'owner_only';
  end if;
  perform public.check_owner(v_admin, p_user);
  update public.profiles
     set status = coalesce(p_status, status), role = coalesce(v_role, role),
         admin_level = case when not v_changes_role then admin_level when v_role = 'admin' then v_new_level end,
         sessions_revoked_at = case when p_status = 'suspended' and status <> 'suspended' then now()
                                    else sessions_revoked_at end
   where id = p_user
  returning * into v_row;
  -- A suspended player's sessions stop working at once.
  if v_row.status = 'suspended' then
    delete from public.verified_sessions where user_id = p_user;
    perform public.end_auth_sessions(p_user);
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'role', v_row.role,
                            'admin_level', public.admin_level_of(v_row.id));
end;
$$;

-- Holds (or releases) one player's withdrawals or play, with a reason they see.
create or replace function public.admin_set_player_hold(p_user uuid, p_kind text, p_hold boolean, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_row public.profiles;
begin
  if p_kind is null or p_kind not in ('withdraw', 'play') or p_hold is null then
    raise exception 'invalid_request';
  end if;
  if char_length(coalesce(v_reason, '')) > 200 then
    raise exception 'note_required';
  end if;
  perform 1 from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  if p_kind = 'withdraw' then
    update public.profiles
       set withdraw_hold = p_hold, withdraw_hold_reason = case when p_hold then v_reason end
     where id = p_user returning * into v_row;
    -- USDT payouts this hold kept back go back in the payout queue.
    if not p_hold then
      perform set_config('xgame.hold_released', '1', true);
      update public.withdrawals set crypto_state = 'queued', crypto_hold = null
       where user_id = p_user and status = 'pending' and crypto_state = 'held' and crypto_hold = 'withdraw_hold';
      perform set_config('xgame.hold_released', '', true);
    end if;
  else
    update public.profiles
       set play_hold = p_hold, play_hold_reason = case when p_hold then v_reason end
     where id = p_user returning * into v_row;
  end if;
  return jsonb_build_object('id', v_row.id, 'withdraw_hold', v_row.withdraw_hold,
                            'withdraw_hold_reason', v_row.withdraw_hold_reason, 'play_hold', v_row.play_hold,
                            'play_hold_reason', v_row.play_hold_reason);
end;
$$;

-- Signs a player out on every device: their tokens stop working (they must sign in again).
create or replace function public.admin_sign_out_user(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_at timestamptz;
  v_ended int;
begin
  if p_user = v_admin then
    raise exception 'cannot_sign_out_self';
  end if;
  perform 1 from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  update public.profiles set sessions_revoked_at = now() where id = p_user returning sessions_revoked_at into v_at;
  delete from public.verified_sessions where user_id = p_user;
  v_ended := public.end_auth_sessions(p_user);
  return jsonb_build_object('sessions_ended', v_ended, 'revoked_at', v_at);
end;
$$;

-- Credits (or, with a negative amount, debits) a wallet by hand, with a note in the ledger. The
-- player sees '<note> (admin)'; the audit log keeps who did it.
create or replace function public.admin_adjust_wallet(p_user uuid, p_amount numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_note text := btrim(coalesce(p_note, ''));
  v_reference text := public.new_reference('ADJ');
  v_balance numeric;
begin
  if v_amount is null or v_amount = 0 or abs(v_amount) > 1000000 then
    raise exception 'amount_out_of_range';
  end if;
  if char_length(v_note) < 3 or char_length(v_note) > 200 then
    raise exception 'note_required';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  v_balance := public.wallet_apply(p_user, v_amount, 'adjustment', v_reference, v_note || ' (admin)');
  perform public.live_touch_user(p_user, 'wallet');
  perform public.audit_write('wallet.adjust', 'wallet', p_user::text,
    (select full_name from public.profiles where id = p_user) || ': wallet ' || case when v_amount > 0 then 'credited ' else 'debited ' end
      || abs(v_amount)::text || ' GHS (' || v_note || ')',
    null, jsonb_build_object('amount', v_amount, 'note', v_note, 'reference', v_reference, 'balance', v_balance));
  return jsonb_build_object('balance', v_balance);
end;
$$;

-- A bonus credit that has to be played through like any bonus (ledger kind 'promo').
create or replace function public.admin_give_bonus(p_user uuid, p_amount numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_note text := btrim(coalesce(p_note, ''));
  v_reference text := public.new_reference('BON');
  v_balance numeric;
begin
  if v_amount is null or v_amount <= 0 or v_amount > 1000000 then
    raise exception 'amount_out_of_range';
  end if;
  if char_length(v_note) < 3 or char_length(v_note) > 200 then
    raise exception 'note_required';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  v_balance := public.wallet_apply(p_user, v_amount, 'promo', v_reference, v_note);
  perform public.live_touch_user(p_user, 'wallet');
  perform public.audit_write('wallet.bonus', 'wallet', p_user::text,
    (select full_name from public.profiles where id = p_user) || ': bonus of ' || v_amount::text || ' GHS (' || v_note || ')',
    null, jsonb_build_object('amount', v_amount, 'note', v_note, 'reference', v_reference, 'balance', v_balance));
  return jsonb_build_object('balance', v_balance);
end;
$$;

-- Removes a player's saved payout account (they save a new one), not while a withdrawal waits.
create or replace function public.admin_clear_payout_account(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_p public.profiles;
begin
  select * into v_p from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  if exists (select 1 from public.withdrawals where user_id = p_user and status = 'pending') then
    raise exception 'withdrawal_pending';
  end if;
  update public.profiles
     set payout_method = null, payout_destination = null, payout_name = null, payout_updated_at = null
   where id = p_user;
  perform public.audit_write('player.payout_cleared', 'player', p_user::text,
    v_p.full_name || ': payout account removed',
    jsonb_build_object('payout_method', v_p.payout_method, 'payout_destination', v_p.payout_destination,
                       'payout_name', v_p.payout_name),
    null);
  return jsonb_build_object('ok', true);
end;
$$;

-- Sets a player's tier (shown on their Profile).
create or replace function public.admin_set_player_tier(p_user uuid, p_tier text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_tier text := btrim(coalesce(p_tier, ''));
  v_p public.profiles;
begin
  if v_tier not in ('Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond') then
    raise exception 'invalid_request';
  end if;
  select * into v_p from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  if v_p.tier is distinct from v_tier then
    update public.profiles set tier = v_tier where id = p_user;
    perform public.audit_write('player.tier', 'player', p_user::text,
      v_p.full_name || ': tier changed to ' || v_tier,
      jsonb_build_object('tier', v_p.tier), jsonb_build_object('tier', v_tier));
  end if;
  return jsonb_build_object('id', p_user, 'tier', v_tier);
end;
$$;

-- Corrects a player's name (2 to 60 characters with a letter, like at sign-up). Phone numbers
-- are how players sign in, so they aren't changed here.
create or replace function public.admin_rename_player(p_user uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_p public.profiles;
begin
  if char_length(v_name) not between 2 and 60 or v_name !~ '[[:alpha:]]' then
    raise exception 'invalid_name';
  end if;
  select * into v_p from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  if v_p.full_name is distinct from v_name then
    update public.profiles set full_name = v_name where id = p_user;
    perform public.audit_write('player.rename', 'player', p_user::text,
      v_p.full_name || ' renamed to ' || v_name,
      jsonb_build_object('name', v_p.full_name), jsonb_build_object('name', v_name));
  end if;
  return jsonb_build_object('id', p_user, 'name', v_name);
end;
$$;

-- Step 1 of "Reset password" (/api/admin/password): checks the admin may do it (the owner and main
-- admins only: a support admin could log in as the player) and logs it (never the password). The
-- server then sets the password and signs the player out.
create or replace function public.admin_begin_password_reset(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_name text;
begin
  if public.admin_level_of(v_admin) = 'support' then
    raise exception 'main_admin_only';
  end if;
  if p_user = v_admin then
    raise exception 'cannot_change_self';
  end if;
  select full_name into v_name from public.profiles where id = p_user for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform public.check_owner(v_admin, p_user);
  perform public.audit_write('player.password_reset', 'player', p_user::text,
    v_name || ': password reset', null, null);
  return jsonb_build_object('ok', true);
end;
$$;

-- One player, for Admin > Users (now with holds, sign-out time, whether they own the app, whether
-- the caller may change them - only the owner changes other admins - and their plans).
create or replace function public.admin_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_owner uuid := public.owner_id();
  v_p public.profiles;
begin
  select * into v_p from public.profiles where id = p_user;
  if not found then
    raise exception 'user_not_found';
  end if;
  return jsonb_build_object(
    'can_manage', not (v_p.role = 'admin' and v_owner is not null and v_owner is distinct from v_admin),
    -- Whether the caller may make this user an admin, change their level or remove them as one.
    'can_set_role', v_p.id <> v_admin
                    and (public.admin_level_of(v_admin) = 'owner'
                         or (v_owner is null and public.admin_level_of(v_admin) = 'main')),
    'my_level', public.admin_level_of(v_admin),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'plan_name', o.plan_name, 'price', o.price,
                                          'daily_income', o.daily_income, 'days_paid', o.days_paid, 'days', o.days,
                                          'status', o.status, 'next_income_at', o.next_income_at, 'created_at', o.started_at)
                       order by o.started_at desc)
        from (select * from public.plan_orders where user_id = p_user order by started_at desc limit 50) o), '[]'::jsonb),
    'profile', jsonb_build_object(
      'id', v_p.id, 'name', v_p.full_name, 'phone', v_p.phone, 'country', v_p.country_code, 'timezone', v_p.timezone,
      'role', v_p.role, 'status', v_p.status, 'tier', v_p.tier, 'referral_code', v_p.referral_code,
      'created_at', v_p.created_at, 'payout_method', v_p.payout_method, 'payout_destination', v_p.payout_destination,
      'payout_name', v_p.payout_name, 'payout_updated_at', v_p.payout_updated_at,
      'referred_by', (select full_name from public.profiles where id = v_p.referred_by),
      'withdraw_hold', v_p.withdraw_hold, 'withdraw_hold_reason', v_p.withdraw_hold_reason,
      'play_hold', v_p.play_hold, 'play_hold_reason', v_p.play_hold_reason,
      'sessions_revoked_at', v_p.sessions_revoked_at,
      'admin_level', public.admin_level_of(v_p.id),
      'is_owner', v_p.id is not distinct from v_owner),
    'balance', coalesce(public.balance_of(p_user), 0),
    'bonus_locked', public.bonus_locked(p_user),
    'deposited', (select coalesce(sum(amount), 0) from public.deposits where user_id = p_user and status = 'completed'),
    'withdrawn', (select coalesce(sum(net_amount), 0) from public.withdrawals where user_id = p_user and status = 'paid'),
    'invited', (select count(*) from public.profiles where referred_by = p_user),
    'qualified', public.referral_qualified_count(p_user),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'amount', t.amount, 'balance_after', t.balance_after, 'kind', t.kind,
                                          'reference', t.reference, 'note', t.note, 'created_at', t.created_at)
                       order by t.created_at desc)
        from (select * from public.wallet_transactions where user_id = p_user order by created_at desc limit 30) t), '[]'::jsonb),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('event', e.event, 'reason', e.reason, 'ip', host(e.ip), 'created_at', e.created_at,
                                          'browser', e.components ->> 'browser', 'os', e.components ->> 'os',
                                          'model', e.components ->> 'model', 'screen', e.components -> 'screen',
                                          'country', e.components ->> 'ipCountry', 'timezone', e.components ->> 'timezone')
                       order by e.created_at desc)
        from (select * from public.device_events where user_id = p_user order by created_at desc limit 15) e), '[]'::jsonb),
    'linked', public.linked_accounts(p_user));
end;
$$;

-- Admin > Users list (rows also say whether withdrawals or play are held, and who the owner is).
create or replace function public.admin_users(p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := ltrim(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '0');
  v_owner uuid;
begin
  perform public.require_admin();
  v_owner := public.owner_id();
  return jsonb_build_object(
    'total', (select count(*) from public.profiles p
               where v_q is null or p.full_name ilike '%' || v_q || '%' or p.referral_code ilike '%' || v_q || '%'
                  or (v_digits <> '' and p.phone like '%' || v_digits || '%')),
    'users', coalesce((
      select jsonb_agg(x.row order by x.created_at desc)
        from (
          select p.created_at, jsonb_build_object(
              'id', p.id, 'name', p.full_name, 'phone', p.phone, 'country', p.country_code, 'role', p.role,
              'status', p.status, 'referral_code', p.referral_code, 'created_at', p.created_at,
              'balance', coalesce(w.balance, 0),
              'deposited', (select coalesce(sum(amount), 0) from public.deposits where user_id = p.id and status = 'completed'),
              'withdrawn', (select coalesce(sum(net_amount), 0) from public.withdrawals where user_id = p.id and status = 'paid'),
              'last_seen', (select max(created_at) from public.device_events where user_id = p.id and event = 'login'),
              'withdraw_hold', p.withdraw_hold, 'play_hold', p.play_hold,
              'admin_level', public.admin_level_of(p.id),
              'is_owner', p.id is not distinct from v_owner
            ) as row
            from public.profiles p
            left join public.wallets w on w.user_id = p.id
           where v_q is null or p.full_name ilike '%' || v_q || '%' or p.referral_code ilike '%' || v_q || '%'
              or (v_digits <> '' and p.phone like '%' || v_digits || '%')
           order by p.created_at desc
           limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
        ) x), '[]'::jsonb));
end;
$$;

-- =============================================================================
-- Admin: devices
-- =============================================================================

-- Devices let through the one-account-per-device check.
create or replace function public.admin_device_allows() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
                     'key', a.key, 'note', a.note, 'created_by_name', p.full_name, 'created_at', a.created_at)
                   order by a.created_at desc)
                     from public.device_allow a left join public.profiles p on p.id = a.created_by), '[]'::jsonb);
end;
$$;

create or replace function public.admin_revoke_device_allow(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  perform public.require_admin();
  delete from public.device_allow where key = p_key;
  get diagnostics v_n = row_count;
  return jsonb_build_object('removed', v_n);
end;
$$;

-- Frees the devices bound to a player, so another account can use them (a phone that changed hands).
create or replace function public.admin_release_devices(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  perform public.require_admin();
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'user_not_found';
  end if;
  delete from public.device_claims where user_id = p_user;
  get diagnostics v_n = row_count;
  perform public.audit_write('device.release', 'device', p_user::text,
    (select full_name from public.profiles where id = p_user) || ': ' || v_n || ' device key(s) released',
    null, jsonb_build_object('released', v_n));
  return jsonb_build_object('released', v_n);
end;
$$;

-- =============================================================================
-- Admin: settings (secrets masked), quick switches, status, audit log
-- =============================================================================

create or replace function public.admin_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('key', key, 'value', public.setting_masked(value), 'is_public', is_public,
                                                       'description', description, 'updated_at', updated_at) order by key)
                     from public.app_settings), '[]'::jsonb);
end;
$$;

-- Changes one setting after checking its shape. A secret sent back as '••••' keeps the stored
-- one; owner_id can only be changed by the owner (or set while there is none).
create or replace function public.admin_update_setting(p_key text, p_value jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_stored jsonb;
  v_value jsonb := p_value;
  v_k text;
  v_row public.app_settings;
begin
  select value into v_stored from public.app_settings where key = p_key for update;
  if not found then
    raise exception 'invalid_setting';
  end if;
  if jsonb_typeof(v_value) = 'object' then
    foreach v_k in array array['secret', 'mnemonic', 'private_key'] loop
      if v_value ->> v_k = '••••' then
        v_value := jsonb_set(v_value, array[v_k], coalesce(v_stored -> v_k, '""'::jsonb));
      end if;
    end loop;
    v_value := v_value - 'secret_set';
  end if;
  if p_key = 'owner_id' and public.owner_id() is not null and public.owner_id() <> v_admin then
    raise exception 'owner_only';
  end if;
  if public.money_setting(p_key) and public.admin_level_of(v_admin) = 'support' then
    raise exception 'support_admin_no_money';
  end if;
  if not public.setting_valid(p_key, v_value) then
    raise exception 'invalid_setting_value';
  end if;
  update public.app_settings set value = v_value, updated_at = now() where key = p_key returning * into v_row;
  return jsonb_build_object('key', v_row.key, 'value', public.setting_masked(v_row.value), 'updated_at', v_row.updated_at);
end;
$$;

-- The dashboard's status card.
create or replace function public.admin_system_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_m jsonb;
  v_s jsonb;
  v_w jsonb;
  v_d jsonb;
begin
  perform public.require_admin();
  v_m := coalesce(public.setting('maintenance'), '{}'::jsonb);
  v_s := coalesce(public.setting('signup_status'), '{}'::jsonb);
  v_w := coalesce(public.setting('withdraw_rules'), '{}'::jsonb);
  v_d := coalesce(public.setting('deposit_methods'), '{}'::jsonb);
  return jsonb_build_object(
    'maintenance', jsonb_build_object('enabled', coalesce((v_m ->> 'enabled')::boolean, false),
                                      'message', coalesce(v_m ->> 'message', '')),
    'signups', jsonb_build_object('open', coalesce((v_s ->> 'open')::boolean, true),
                                  'message', coalesce(v_s ->> 'message', '')),
    'withdrawals', jsonb_build_object('paused', coalesce((v_w ->> 'paused')::boolean, false),
                                      'open_now', public.withdraw_open_now(),
                                      'next_open_at', public.epoch_ms(public.withdraw_next_open_at()),
                                      'pause_message', coalesce(v_w ->> 'pause_message', '')),
    'deposits', jsonb_build_object('momo', coalesce((v_d ->> 'momo')::boolean, true),
                                   'crypto', coalesce((v_d ->> 'crypto')::boolean, true)),
    'games', coalesce((select jsonb_agg(jsonb_build_object('slug', g.slug, 'title', g.title, 'active', g.active)
                                        order by g.sort, g.slug) from public.games g), '[]'::jsonb),
    'live_players', coalesce((public.players_real() ->> 'total')::int, 0));
end;
$$;

-- Quick switches: maintenance (on = maintenance on), signups (on = open), withdrawals (on =
-- allowed), deposits_momo and deposits_crypto (on = open). The message changes only when given.
create or replace function public.admin_set_switch(p_switch text, p_on boolean, p_message text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_field text;
  v_flag boolean;
  v_msg_field text;
  v_value jsonb;
begin
  -- Pausing withdrawals or deposits is a money switch.
  if p_switch in ('withdrawals', 'deposits_momo', 'deposits_crypto') then
    perform public.require_money_admin();
  else
    perform public.require_admin();
  end if;
  if p_on is null then
    raise exception 'invalid_switch';
  end if;
  case p_switch
    when 'maintenance' then v_key := 'maintenance'; v_field := 'enabled'; v_flag := p_on; v_msg_field := 'message';
    when 'signups' then v_key := 'signup_status'; v_field := 'open'; v_flag := p_on; v_msg_field := 'message';
    when 'withdrawals' then v_key := 'withdraw_rules'; v_field := 'paused'; v_flag := not p_on; v_msg_field := 'pause_message';
    when 'deposits_momo' then v_key := 'deposit_methods'; v_field := 'momo'; v_flag := p_on;
    when 'deposits_crypto' then v_key := 'deposit_methods'; v_field := 'crypto'; v_flag := p_on;
    else raise exception 'invalid_switch';
  end case;
  select value into v_value from public.app_settings where key = v_key for update;
  if not found then
    raise exception 'invalid_setting';
  end if;
  v_value := jsonb_set(case when jsonb_typeof(v_value) = 'object' then v_value else '{}'::jsonb end,
                       array[v_field], to_jsonb(v_flag), true);
  if p_message is not null and v_msg_field is not null then
    v_value := jsonb_set(v_value, array[v_msg_field], to_jsonb(btrim(p_message)), true);
  end if;
  if not public.setting_valid(v_key, v_value) then
    raise exception 'invalid_setting_value';
  end if;
  update public.app_settings set value = v_value, updated_at = now() where key = v_key;
  return public.admin_system_status();
end;
$$;

-- The audit log, newest first, 1..200 rows a page (next = p_before for the next page).
create or replace function public.admin_audit_log(
  p_limit int default 50, p_before bigint default null, p_type text default null, p_admin uuid default null,
  p_target text default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_rows jsonb;
  v_count int;
  v_last bigint;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'at', a.at, 'actor', a.actor, 'admin_id', a.admin_id, 'admin_name', a.admin_name,
           'action', a.action, 'target_type', a.target_type, 'target_id', a.target_id, 'summary', a.summary,
           'before', a.before, 'after', a.after) order by a.id desc), '[]'::jsonb),
         count(*), min(a.id)
    into v_rows, v_count, v_last
    from (select * from public.admin_audit x
           where (p_before is null or x.id < p_before)
             and (p_type is null or x.target_type = p_type)
             and (p_admin is null or x.admin_id = p_admin)
             and (p_target is null or x.target_id = p_target)
           order by x.id desc
           limit v_limit) a;
  return jsonb_build_object(
    'rows', v_rows,
    'next', case when v_count = v_limit and exists (
                   select 1 from public.admin_audit x
                    where x.id < v_last
                      and (p_type is null or x.target_type = p_type)
                      and (p_admin is null or x.admin_id = p_admin)
                      and (p_target is null or x.target_id = p_target)) then v_last end);
end;
$$;

-- =============================================================================
-- Admin: daily tasks
-- =============================================================================

-- Icons a task can use (all in the app's icon font).
create or replace function public.task_icons() returns text[]
language sql immutable security definer set search_path = '' as $$
  select array['task_alt', 'rocket_launch', 'playing_cards', 'emoji_events', 'phonelink_ring', 'sports_bar', 'casino',
               'payments', 'savings', 'redeem', 'card_giftcard', 'local_fire_department', 'bolt', 'diamond',
               'workspace_premium', 'verified', 'group_add', 'share', 'trending_up', 'monetization_on', 'sports_esports',
               'water_drop', 'add_card', 'account_balance_wallet', 'confirmation_number', 'timer', 'calendar_month',
               'favorite', 'groups', 'person_add', 'play_circle', 'check_circle']
$$;

create or replace function public.task_json(p public.daily_tasks) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'title', p.title, 'detail', p.detail, 'icon', p.icon, 'reward', p.reward,
                            'goal', p.goal, 'metric', p.metric, 'href', p.href, 'available', p.available,
                            'active', p.active, 'sort', p.sort,
                            'claims_total', (select count(*) from public.task_claims c where c.task_id = p.id))
$$;

create or replace function public.admin_tasks() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(public.task_json(t) order by t.sort, t.id) from public.daily_tasks t), '[]'::jsonb),
    'metrics', to_jsonb(array['aviator_bets', 'rb_rounds', 'rb_wins', 'bf_flips', 'bf_wins', 'deposits', 'phone_verified']),
    'icons', to_jsonb(public.task_icons()));
end;
$$;

-- Adds or changes a task (id from the title when new). The link defaults to the game's page.
create or replace function public.admin_save_task(p_task jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id text := nullif(btrim(coalesce(p_task ->> 'id', '')), '');
  v_title text := btrim(regexp_replace(coalesce(p_task ->> 'title', ''), '\s+', ' ', 'g'));
  v_detail text := btrim(regexp_replace(coalesce(p_task ->> 'detail', ''), '\s+', ' ', 'g'));
  v_icon text := coalesce(nullif(btrim(p_task ->> 'icon'), ''), 'task_alt');
  v_metric text := p_task ->> 'metric';
  v_href text := nullif(btrim(coalesce(p_task ->> 'href', '')), '');
  v_reward numeric;
  v_goal numeric;
  v_sort numeric;
  v_available boolean;
  v_active boolean;
  v_base text;
  v_n int := 1;
  v_row public.daily_tasks;
begin
  perform public.require_admin();
  if jsonb_typeof(p_task) is distinct from 'object' then
    raise exception 'invalid_task';
  end if;
  begin
    v_reward := (p_task ->> 'reward')::numeric;
    v_goal := (p_task ->> 'goal')::numeric;
    v_sort := coalesce((p_task ->> 'sort')::numeric, 0);
    v_available := coalesce((p_task ->> 'available')::boolean, true);
    v_active := coalesce((p_task ->> 'active')::boolean, true);
  exception when others then
    raise exception 'invalid_task';
  end;
  if char_length(v_title) not between 2 and 60 or char_length(v_detail) > 120
     or v_icon <> all (public.task_icons())
     or v_reward is null or v_reward <= 0 or v_reward > 1000
     or v_goal is null or v_goal <> floor(v_goal) or v_goal not between 1 and 1000
     or v_sort <> floor(v_sort) or v_sort not between -1000 and 100000
     or v_metric is null or v_metric not in ('aviator_bets', 'rb_rounds', 'rb_wins', 'bf_flips', 'bf_wins', 'deposits', 'phone_verified')
     or (v_href is not null and (v_href !~ '^/([A-Za-z0-9_?=&.%-][A-Za-z0-9/_?=&.%-]*)?$' or char_length(v_href) > 200))
     or (v_id is not null and v_id !~ '^[a-z0-9-]{2,40}$') then
    raise exception 'invalid_task';
  end if;
  v_href := coalesce(v_href, case
    when v_metric = 'aviator_bets' then '/games/aviator'
    when v_metric in ('rb_rounds', 'rb_wins') then '/games/red-or-black'
    when v_metric in ('bf_flips', 'bf_wins') then '/games/bottle-flip'
    when v_metric = 'deposits' then '/deposit' end);
  if v_id is null then
    v_base := left(btrim(regexp_replace(lower(v_title), '[^a-z0-9]+', '-', 'g'), '-'), 32);
    if char_length(v_base) < 2 then
      v_base := 'task';
    end if;
    v_id := v_base;
    while exists (select 1 from public.daily_tasks where id = v_id) loop
      v_n := v_n + 1;
      v_id := v_base || '-' || v_n;
    end loop;
  end if;
  insert into public.daily_tasks (id, title, detail, icon, reward, goal, metric, href, available, active, sort)
  values (v_id, v_title, v_detail, v_icon, round(v_reward, 2), v_goal::int, v_metric, v_href, v_available, v_active, v_sort::int)
  on conflict (id) do update
     set title = excluded.title, detail = excluded.detail, icon = excluded.icon, reward = excluded.reward,
         goal = excluded.goal, metric = excluded.metric, href = excluded.href, available = excluded.available,
         active = excluded.active, sort = excluded.sort
  returning * into v_row;
  return public.task_json(v_row);
end;
$$;

-- Deletes a task that was never claimed; one that was is switched off instead (deleted = false).
create or replace function public.admin_delete_task(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if not exists (select 1 from public.daily_tasks where id = p_id) then
    raise exception 'invalid_task';
  end if;
  if exists (select 1 from public.task_claims where task_id = p_id) then
    update public.daily_tasks set active = false where id = p_id;
    return jsonb_build_object('deleted', false);
  end if;
  delete from public.daily_tasks where id = p_id;
  return jsonb_build_object('deleted', true);
end;
$$;

-- =============================================================================
-- Admin: games
-- =============================================================================

create or replace function public.game_json(p public.games) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', p.slug, 'title', p.title, 'subtitle', p.subtitle, 'tag', p.tag,
                            'tag_style', p.tag_style, 'category', p.category, 'active', p.active, 'sort', p.sort)
$$;

create or replace function public.admin_games_catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(public.game_json(g) order by g.sort, g.slug) from public.games g), '[]'::jsonb);
end;
$$;

-- Admin > Games: the real money being bet right now (no simulated players). Aviator: the round
-- in progress (bets, total staked, cashed out so far, its crash point only once it has crashed),
-- bets waiting for the next round, and the last 10 rounds. Red or Black and Bottle Flip: rounds,
-- players, total staked and paid out in the last 5 minutes and the last 24 hours.
create or replace function public.admin_live_bets() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_round public.aviator_rounds;
  v_phase text;
  v_current jsonb;
begin
  perform public.require_admin();
  select * into v_round from public.aviator_rounds
   where betting_opens_at <= now() order by id desc limit 1;
  if v_round.id is not null then
    v_phase := case when now() < v_round.flight_starts_at then 'betting'
                    when now() < v_round.crash_at then 'flying' else 'crashed' end;
    select jsonb_build_object(
             'id', v_round.id, 'phase', v_phase,
             'crash_point', case when v_phase = 'crashed' then v_round.crash_point end,
             'opens_at', v_round.betting_opens_at, 'flight_at', v_round.flight_starts_at,
             'bets', count(*), 'players', count(distinct b.user_id),
             'staked', coalesce(sum(b.amount), 0),
             'cashed', count(*) filter (where b.status = 'cashed'),
             'paid', coalesce(sum(b.payout) filter (where b.status = 'cashed'), 0),
             'biggest', coalesce(max(b.amount), 0))
      into v_current
      from public.aviator_bets b
     where b.round_id = v_round.id and b.status <> 'cancelled';
  end if;
  return jsonb_build_object(
    'at', now(),
    'aviator', jsonb_build_object(
      'current', v_current,
      'queued', (select jsonb_build_object('bets', count(*), 'staked', coalesce(sum(amount), 0))
                   from public.aviator_bets where status = 'queued'),
      'recent', coalesce((
        select jsonb_agg(x order by x.id desc) from (
          select r.id, r.crash_point,
                 count(b.id) as bets, count(distinct b.user_id) as players,
                 coalesce(sum(b.amount), 0) as staked, coalesce(sum(b.payout), 0) as paid
            from (select * from public.aviator_rounds where crash_at <= now() order by id desc limit 10) r
            left join public.aviator_bets b on b.round_id = r.id and b.status <> 'cancelled'
           group by r.id, r.crash_point) x), '[]'::jsonb)),
    'instant', coalesce((
      select jsonb_object_agg(g.game, jsonb_build_object(
               'last5m', (select jsonb_build_object('rounds', count(*), 'players', count(distinct user_id),
                                                    'staked', coalesce(sum(stake), 0), 'paid', coalesce(sum(payout), 0))
                            from public.game_rounds where game = g.game and created_at > now() - interval '5 minutes'),
               'last24h', (select jsonb_build_object('rounds', count(*), 'players', count(distinct user_id),
                                                     'staked', coalesce(sum(stake), 0), 'paid', coalesce(sum(payout), 0))
                             from public.game_rounds where game = g.game and created_at > now() - interval '24 hours')))
        from (values ('red_or_black'), ('bottle_flip')) as g (game)), '{}'::jsonb));
end;
$$;

-- Pauses or opens a game, or changes its order, tag, subtitle, title or tag colour (null = keep;
-- '' tag = no tag). The title and tag colour came later: the five-argument version is replaced.
drop function if exists public.admin_update_game(text, boolean, int, text, text);
create or replace function public.admin_update_game(
  p_slug text, p_active boolean default null, p_sort int default null, p_tag text default null, p_subtitle text default null,
  p_title text default null, p_tag_style text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_title text := nullif(btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')), '');
  v_row public.games;
begin
  perform public.require_admin();
  if (p_sort is not null and p_sort not between -1000 and 100000)
     or char_length(btrim(coalesce(p_tag, ''))) > 24 or char_length(btrim(coalesce(p_subtitle, ''))) > 60
     or (p_title is not null and char_length(coalesce(v_title, '')) not between 2 and 40)
     or (p_tag_style is not null and p_tag_style not in ('primary', 'secondary', 'tertiary')) then
    raise exception 'invalid_setting_value';
  end if;
  update public.games
     set active = coalesce(p_active, active), sort = coalesce(p_sort, sort),
         tag = coalesce(btrim(p_tag), tag), subtitle = coalesce(btrim(p_subtitle), subtitle),
         title = coalesce(v_title, title), tag_style = coalesce(p_tag_style, tag_style)
   where slug = p_slug
  returning * into v_row;
  if not found then
    raise exception 'game_not_found';
  end if;
  return public.game_json(v_row);
end;
$$;

-- =============================================================================
-- Admin: deposits, SMS senders, promo codes
-- =============================================================================

-- Cancels unpaid deposit requests older than p_hours (1..720), but never one that can still be
-- paid and matched: p_hours is raised to the MoMo SMS window (momo_match.window_minutes, in
-- whole hours). hours = the age that was applied.
create or replace function public.admin_cancel_stale_deposits(p_hours int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
  v_hours int;
begin
  perform public.require_admin();
  if p_hours is null or p_hours not between 1 and 720 then
    raise exception 'invalid_request';
  end if;
  v_hours := greatest(p_hours, ceil(extract(epoch from public.momo_window('window_minutes', 120)) / 3600)::int);
  update public.deposits set status = 'cancelled'
   where status = 'awaiting_payment' and created_at < now() - make_interval(hours => v_hours);
  get diagnostics v_n = row_count;
  return jsonb_build_object('cancelled', v_n, 'hours', v_hours);
end;
$$;

-- Adds an SMS sender id to the trusted list (Admin > SMS, "Trust this sender"). Never a phone
-- number, nor 'unknown' (an SMS forwarded without its sender).
create or replace function public.admin_trust_sms_sender(p_sender text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sender text := btrim(coalesce(p_sender, ''));
  v_list jsonb;
begin
  perform public.require_admin();
  if char_length(v_sender) not between 2 and 30 or v_sender ~ '^[+]?[0-9 ]+$' or lower(v_sender) = 'unknown' then
    raise exception 'invalid_request';
  end if;
  select value into v_list from public.app_settings where key = 'momo_senders' for update;
  if not found then
    raise exception 'invalid_setting';
  end if;
  if jsonb_typeof(v_list) <> 'array' then
    v_list := '[]'::jsonb;
  end if;
  if not exists (select 1 from jsonb_array_elements_text(v_list) e where lower(btrim(e)) = lower(v_sender)) then
    v_list := v_list || to_jsonb(v_sender);
    if not public.setting_valid('momo_senders', v_list) then
      raise exception 'invalid_setting_value';
    end if;
    update public.app_settings set value = v_list, updated_at = now() where key = 'momo_senders';
  end if;
  return jsonb_build_object('senders', v_list);
end;
$$;

-- Promo codes gain a start date: the old five-argument version is replaced.
drop function if exists public.admin_save_promo(text, numeric, int, timestamptz, boolean);
create or replace function public.admin_save_promo(
  p_code text, p_reward numeric, p_max_redemptions int default null, p_expires_at timestamptz default null,
  p_active boolean default true, p_starts_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_row public.promo_codes;
begin
  perform public.require_admin();
  if v_code !~ '^[A-Z0-9_-]{3,32}$' then
    raise exception 'invalid_code';
  end if;
  if p_reward is null or p_reward <= 0 or p_reward > 100000 then
    raise exception 'amount_out_of_range';
  end if;
  if (p_max_redemptions is not null and p_max_redemptions <= 0)
     or (p_starts_at is not null and p_expires_at is not null and p_starts_at >= p_expires_at) then
    raise exception 'invalid_setting_value';
  end if;
  insert into public.promo_codes (code, reward, max_redemptions, starts_at, expires_at, active)
  values (v_code, round(p_reward, 2), p_max_redemptions, p_starts_at, p_expires_at, coalesce(p_active, true))
  on conflict (code) do update
     set reward = excluded.reward, max_redemptions = excluded.max_redemptions, starts_at = excluded.starts_at,
         expires_at = excluded.expires_at, active = excluded.active
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

-- Deletes a promo code nobody redeemed; one that was redeemed is switched off (deleted = false).
create or replace function public.admin_delete_promo(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  perform public.require_admin();
  if not exists (select 1 from public.promo_codes where code = v_code) then
    raise exception 'invalid_code';
  end if;
  if exists (select 1 from public.promo_redemptions where code = v_code) then
    update public.promo_codes set active = false where code = v_code;
    return jsonb_build_object('deleted', false);
  end if;
  delete from public.promo_codes where code = v_code;
  return jsonb_build_object('deleted', true);
end;
$$;

-- =============================================================================
-- Admin: dashboard, scheduler
-- =============================================================================

-- The admin dashboard (as before, plus untrusted_sms: SMS set aside in the last 7 days because
-- their sender isn't trusted).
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
                              where status = 'completed' and confirmed_via in ('sms', 'chain') and completed_at >= v_today),
    'withdrawn', (select coalesce(sum(net_amount), 0) from public.withdrawals where status = 'paid'),
    'withdrawn_today', (select coalesce(sum(net_amount), 0) from public.withdrawals where status = 'paid' and processed_at >= v_today),
    'fees', (select coalesce(sum(fee), 0) from public.withdrawals where status = 'paid'),
    'pending_deposits', (select count(*) from public.deposits where status = 'pending'),
    'awaiting_deposits', (select count(*) from public.deposits where status = 'awaiting_payment'),
    -- Waiting for the admin: USDT to approve, mobile money to pay by hand.
    'pending_withdrawals', (select count(*) from public.withdrawals
                             where status = 'pending' and (crypto_state is null or crypto_state = 'review')),
    'pending_withdrawals_total', (select coalesce(sum(net_amount), 0) from public.withdrawals
                                   where status = 'pending' and (crypto_state is null or crypto_state = 'review')),
    'crypto_attention', (select count(*) from public.withdrawals where status = 'pending' and crypto_state in ('held', 'failed'))
                        + (select count(*) from public.crypto_sweeps where state = 'failed' and updated_at > now() - interval '1 day'),
    'crypto_queued', (select count(*) from public.withdrawals where status = 'pending' and crypto_state in ('queued', 'sending')),
    'unmatched_sms', (select count(*) from public.momo_sms where status = 'unmatched'),
    'untrusted_sms', (select count(*) from public.momo_sms
                       where status = 'ignored' and note = 'untrusted_sender' and created_at > now() - interval '7 days'),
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

-- Called by pg_cron every minute: asks the app to run its crypto jobs (pg_net, async). Only to
-- an https:// address, since the secret travels in a header.
create or replace function public.crypto_cron_call() returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg jsonb := coalesce(public.setting('crypto_cron'), '{}'::jsonb);
begin
  if coalesce(v_cfg ->> 'url', '') !~ '^https://' or coalesce(v_cfg ->> 'secret', '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(v_cfg ->> 'url', '/') || '/api/crypto/tick',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Cron-Secret', v_cfg ->> 'secret'),
    timeout_milliseconds := 60000);
end;
$$;

-- =============================================================================
-- Privileges
-- =============================================================================

-- Everything this file adds or replaces is first closed to the API roles, then opened up below
-- (helpers and triggers stay server-only).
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
         -- helpers and triggers
         'setting_int_ok', 'setting_num_ok', 'setting_text_ok', 'setting_keys_ok', 'setting_valid',
         'live_touch', 'live_touch_user', 'live_on_change', 'live_on_user_change', 'live_cleanup',
         'jwt_signed_in_at', 'signed_in_before_revoke', 'session_revoked', 'auth_session_revoked', 'maintenance_on',
         'require_profile', 'require_player_any', 'require_player', 'require_admin', 'crypto_open_due', 'game_open',
         'check_can_play', 'withdraw_open_now', 'withdraw_next_open_at', 'bonus_locked', 'payout_ok_at',
         'withdraw_rules_for', 'momo_sender_trusted', 'momo_confirm', 'momo_match_deposit', 'momo_match_sms',
         'momo_sms_ingest', 'acting_admin', 'audit_mask', 'setting_masked', 'audit_write', 'audit_admin_change',
         'owner_id', 'check_owner', 'end_auth_sessions', 'task_icons', 'task_json', 'game_json',
         'device_reserve_signup', 'device_verify_session', 'bottle_flip_settle', 'crypto_payout_due',
         'live_on_setting_change', 'live_on_referral', 'payout_same_destination', 'momo_body_token_ok', 'momo_name_fits',
         'crypto_payout_claim', 'crypto_cron_call',
         -- the API (granted below)
         'is_admin', 'admin_guard', 'player_guard', 'me', 'withdraw_state', 'request_withdrawal', 'cancel_withdrawal',
         'create_deposit', 'submit_deposit_reference', 'cancel_deposit', 'redeem_promo', 'aviator_bet', 'aviator_cancel',
         'aviator_cashout', 'rb_play', 'games_catalog', 'session_ok', 'set_payout_account',
         'admin_update_user', 'admin_adjust_wallet', 'admin_user', 'admin_users', 'admin_settings', 'admin_update_setting',
         'admin_system_status', 'admin_set_switch', 'admin_audit_log', 'admin_tasks', 'admin_save_task',
         'admin_delete_task', 'admin_games_catalog', 'admin_update_game', 'admin_set_player_hold', 'admin_sign_out_user',
         'admin_give_bonus', 'admin_clear_payout_account', 'admin_device_allows', 'admin_revoke_device_allow',
         'admin_release_devices', 'admin_cancel_stale_deposits', 'admin_trust_sms_sender', 'admin_delete_promo',
         'admin_save_promo', 'admin_set_sms_status', 'admin_overview', 'admin_set_player_tier', 'admin_rename_player',
         'admin_begin_password_reset', 'admin_live_bets', 'admin_level_of', 'require_money_admin', 'admin_money_guard',
         'money_setting')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Support admins have no money: each money action, and the money lists behind the money screens,
-- check require_money_admin() instead of require_admin(), including the ones defined in earlier
-- migrations. (The dashboard's totals, admin_overview, stay open to them.)
do $$
declare
  v_oid oid;
  v_def text;
begin
  for v_oid in
    select p.oid
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('admin_adjust_wallet', 'admin_give_bonus', 'admin_clear_payout_account',
                         'admin_approve_withdrawals', 'admin_decline_withdrawals', 'admin_review_withdrawal',
                         'admin_crypto_withdrawal', 'admin_crypto_schedule', 'admin_review_deposit',
                         'admin_cancel_stale_deposits', 'admin_match_sms', 'admin_set_sms_status', 'admin_trust_sms_sender',
                         'admin_withdrawals', 'admin_withdrawal_stats', 'admin_deposits', 'admin_sms')
  loop
    v_def := pg_catalog.pg_get_functiondef(v_oid);
    if position('public.require_admin()' in v_def) > 0 then
      execute replace(v_def, 'public.require_admin()', 'public.require_money_admin()');
    end if;
  end loop;
end $$;

-- Row Level Security and Realtime check is_admin() and session_ok() as the caller.
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.session_ok() to authenticated;

-- Player API (each function checks the caller itself)
grant execute on function public.admin_guard() to authenticated;
grant execute on function public.admin_money_guard() to authenticated;
grant execute on function public.player_guard() to authenticated;
grant execute on function public.me() to authenticated;
grant execute on function public.withdraw_state() to authenticated;
grant execute on function public.request_withdrawal(numeric) to authenticated;
grant execute on function public.cancel_withdrawal(uuid) to authenticated;
grant execute on function public.create_deposit(text, numeric, text, text, text) to authenticated;
grant execute on function public.submit_deposit_reference(uuid, text, text) to authenticated;
grant execute on function public.cancel_deposit(uuid) to authenticated;
grant execute on function public.redeem_promo(text) to authenticated;
grant execute on function public.aviator_bet(int, numeric, numeric) to authenticated;
grant execute on function public.aviator_cancel(bigint) to authenticated;
grant execute on function public.aviator_cashout(bigint) to authenticated;
grant execute on function public.rb_play(numeric, text) to authenticated;
grant execute on function public.games_catalog() to authenticated;
grant execute on function public.set_payout_account(text, text, text) to authenticated;

-- Admin API (each function checks the admin role and session itself)
grant execute on function public.admin_update_user(uuid, text, text) to authenticated;
grant execute on function public.admin_adjust_wallet(uuid, numeric, text) to authenticated;
grant execute on function public.admin_user(uuid) to authenticated;
grant execute on function public.admin_users(text, int, int) to authenticated;
grant execute on function public.admin_settings() to authenticated;
grant execute on function public.admin_update_setting(text, jsonb) to authenticated;
grant execute on function public.admin_system_status() to authenticated;
grant execute on function public.admin_set_switch(text, boolean, text) to authenticated;
grant execute on function public.admin_audit_log(int, bigint, text, uuid, text) to authenticated;
grant execute on function public.admin_tasks() to authenticated;
grant execute on function public.admin_save_task(jsonb) to authenticated;
grant execute on function public.admin_delete_task(text) to authenticated;
grant execute on function public.admin_games_catalog() to authenticated;
grant execute on function public.admin_live_bets() to authenticated;
grant execute on function public.admin_update_game(text, boolean, int, text, text, text, text) to authenticated;
grant execute on function public.admin_set_player_hold(uuid, text, boolean, text) to authenticated;
grant execute on function public.admin_sign_out_user(uuid) to authenticated;
grant execute on function public.admin_give_bonus(uuid, numeric, text) to authenticated;
grant execute on function public.admin_clear_payout_account(uuid) to authenticated;
grant execute on function public.admin_device_allows() to authenticated;
grant execute on function public.admin_revoke_device_allow(text) to authenticated;
grant execute on function public.admin_release_devices(uuid) to authenticated;
grant execute on function public.admin_cancel_stale_deposits(int) to authenticated;
grant execute on function public.admin_trust_sms_sender(text) to authenticated;
grant execute on function public.admin_delete_promo(text) to authenticated;
grant execute on function public.admin_save_promo(text, numeric, int, timestamptz, boolean, timestamptz) to authenticated;
grant execute on function public.admin_set_sms_status(uuid, text, text) to authenticated;
grant execute on function public.admin_overview() to authenticated;
grant execute on function public.admin_set_player_tier(uuid, text) to authenticated;
grant execute on function public.admin_rename_player(uuid, text) to authenticated;
grant execute on function public.admin_begin_password_reset(uuid) to authenticated;

-- The old staking pools and review queue: no screen uses them any more.
do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('invest_state', 'invest_stake', 'invest_harvest', 'admin_queue', 'admin_pools', 'admin_update_pool')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Tables: players read their own signals and the public ones; the rest is server-only.
revoke all on table public.live_topics, public.live_user_signals, public.admin_audit, public.promo_attempts
  from anon, authenticated;
grant select on table public.live_topics, public.live_user_signals to authenticated;
grant all on table public.live_topics, public.live_user_signals, public.admin_audit, public.promo_attempts to service_role;

notify pgrst, 'reload schema';
