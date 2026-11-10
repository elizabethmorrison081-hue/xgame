-- =============================================================================
-- Automatic USDT (TRC-20 and BEP-20) deposits and payouts (2026-11-08)
--
-- Deposits: every player gets their own USDT address on TRON and on BNB Smart Chain, derived on
-- the app server from a deposit seed (CRYPTO_MNEMONIC; it never reaches the database). The
-- server watches the addresses a player has opened in the last 7 days. A transfer is credited
-- once it is confirmed on the chain, the address really holds it (checked against its balance),
-- and what the address has received adds up to the minimum deposit. It's then credited in GHS at
-- fx_ghs_per_usd, as a completed deposit (confirmed_via = 'chain').
--
-- Collecting ("sweeping"): credited USDT is moved from each player's address to the payout
-- wallet (up to its target float) or to the owner's own wallet (CRYPTO_COLD_TRON /
-- CRYPTO_COLD_BSC, set on the server only, so the database can't redirect it), once an
-- address holds crypto_rules.sweep_min. The server sends the address the TRX / BNB for the fee
-- first.
--
-- Payouts: USDT withdrawals (usdt_trc20, and now usdt_bep20) are worked out in USDT when
-- requested (net GHS / fx_ghs_per_usd minus the network fee) and wait for an admin to approve
-- them (one by one, a selection, or all). Once approved, the server pays them from the payout
-- wallet to the address the player saved: a request made before the day's payout time
-- (crypto_auto.payout_hour, platform time zone) is paid that day, at once if the payout time has
-- passed; a request made after it is paid at the next day's payout time. Every transaction is
-- recorded before it is broadcast and is never sent twice.
--
-- The scheduler: pg_cron calls the app's /api/crypto/tick every minute through pg_net, with the
-- URL and secret in the crypto_cron setting (Admin > Crypto wallets).
--
-- Run once in the Supabase SQL Editor after the earlier migrations. Safe to run again.
-- =============================================================================

set check_function_bodies = off;

-- =============================================================================
-- Settings
-- =============================================================================

insert into public.app_settings (key, value, is_public, description) values
  -- Off until the app server is set up: Admin > Crypto wallets turns each network on.
  ('crypto_auto', '{"networks": {"TRC20": false, "BEP20": false}, "payout_hour": 16, "network_fee": {"TRC20": 2, "BEP20": 0.1}}', true,
   'Automatic USDT: which networks are on (turned on in Admin > Crypto wallets once the server is set up), the hour (platform time) approved crypto withdrawals are paid each day, and the network fee in USDT taken from each withdrawal.'),
  ('crypto_rules', '{"auto_max_usd": 300, "address_hold_hours": 24, "sweep_min": {"TRC20": 50, "BEP20": 50}}', false,
   'Automatic USDT: withdrawals above this (USD) are flagged for the admin, as are those whose payout address changed within this many hours; and how much USDT a deposit address collects before it is moved to the payout or owner wallet.'),
  ('crypto_cron', '{"url": "", "secret": ""}', false,
   'Where the database scheduler calls the app every minute (the app''s address, e.g. https://xgame.example.com) and the CRYPTO_CRON_SECRET it sends.')
on conflict (key) do nothing;

-- =============================================================================
-- Addresses and payout accounts
-- =============================================================================

-- A mainnet TRON address: base58 with a valid checksum, starting with T (0x41).
create or replace function public.tron_address_ok(p text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  v_alphabet constant text := '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  v_num numeric := 0;
  v_bytes bytea := ''::bytea;
  v_i int;
begin
  if p is null or p !~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then
    return false;
  end if;
  for v_i in 1 .. char_length(p) loop
    v_num := v_num * 58 + (strpos(v_alphabet, substr(p, v_i, 1)) - 1);
  end loop;
  for v_i in 1 .. 25 loop
    v_bytes := decode(lpad(to_hex(mod(v_num, 256)::int), 2, '0'), 'hex') || v_bytes;
    v_num := div(v_num, 256);
  end loop;
  return v_num = 0
     and get_byte(v_bytes, 0) = 65
     and substring(extensions.digest(extensions.digest(substring(v_bytes from 1 for 21), 'sha256'), 'sha256') from 1 for 4)
         = substring(v_bytes from 22 for 4);
end;
$$;

-- The USDT contracts: never a payout address.
create or replace function public.usdt_contract(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' or lower(p) = '0x55d398326f99059ff775485246999027b3197955'
$$;

-- A MoMo number in local form (0XXXXXXXXX), a TRON address or a BNB Smart Chain address; null
-- when it isn't valid.
create or replace function public.payout_destination(p_method text, p_destination text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := regexp_replace(btrim(coalesce(p_destination, '')), '[\s-]+', '', 'g');
begin
  if p_method in ('mtn', 'telecel', 'at') then
    if v ~ '^\+?233[0-9]{9}$' then
      return '0' || right(v, 9);
    end if;
    return case when v ~ '^0[0-9]{9}$' then v end;
  elsif p_method = 'usdt_trc20' then
    return case when public.tron_address_ok(v) and not public.usdt_contract(v) then v end;
  elsif p_method = 'usdt_bep20' then
    return case when v ~ '^0x[0-9a-fA-F]{40}$' and v !~* '^0x0{40}$' and not public.usdt_contract(v) then v end;
  end if;
  return null;
end;
$$;

do $$
declare
  v_name text;
begin
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.withdrawals'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%usdt_trc20%'
  loop
    execute format('alter table public.withdrawals drop constraint %I', v_name);
  end loop;
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%usdt_trc20%'
  loop
    execute format('alter table public.profiles drop constraint %I', v_name);
  end loop;
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.deposits'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%confirmed_via%'
  loop
    execute format('alter table public.deposits drop constraint %I', v_name);
  end loop;
end $$;

alter table public.withdrawals add constraint withdrawals_method_check
  check (method in ('mtn', 'telecel', 'at', 'usdt_trc20', 'usdt_bep20'));
alter table public.profiles add constraint profiles_payout_method_check
  check (payout_method in ('mtn', 'telecel', 'at', 'usdt_trc20', 'usdt_bep20'));
alter table public.deposits add constraint deposits_confirmed_via_check
  check (confirmed_via in ('sms', 'admin', 'chain'));

-- =============================================================================
-- Tables
-- =============================================================================

-- Each player's number in the deposit seed (the same on both networks).
create table if not exists public.crypto_accounts (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  hd_index int not null unique check (hd_index > 0),
  created_at timestamptz not null default now()
);
create sequence if not exists public.crypto_hd_seq start with 1;

create table if not exists public.deposit_addresses (
  network text not null check (network in ('TRC20', 'BEP20')),
  address text not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  hd_index int not null,
  created_at timestamptz not null default now(),
  -- When the player last opened it; it's watched for 7 days after.
  viewed_at timestamptz not null default now(),
  next_scan_at timestamptz not null default now(),
  last_scanned_at timestamptz,
  -- How far the chain has been read for it: TRON a time (epoch ms), BNB Smart Chain a block.
  scan_cursor bigint,
  -- USDT credited to the player that is still on the address.
  credited_unswept numeric(20, 6) not null default 0 check (credited_unswept >= 0),
  received_total numeric(20, 6) not null default 0,
  swept_total numeric(20, 6) not null default 0,
  last_swept_at timestamptz,
  primary key (network, address),
  unique (user_id, network)
);
create index if not exists deposit_addresses_scan_idx on public.deposit_addresses (network, next_scan_at);
create index if not exists deposit_addresses_unswept_idx on public.deposit_addresses (network, credited_unswept) where credited_unswept > 0;

-- USDT transfers into deposit addresses, as read from the chain. Stored once each.
create table if not exists public.crypto_transfers (
  id bigint generated always as identity primary key,
  network text not null check (network in ('TRC20', 'BEP20')),
  txid text not null,
  idx int not null default 0,
  address text not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_address text,
  amount numeric(20, 6) not null check (amount > 0),
  block bigint,
  block_time timestamptz,
  -- pending: not credited yet (see note); credited: in the player's balance
  status text not null default 'pending' check (status in ('pending', 'credited')),
  note text,
  deposit_id uuid references public.deposits (id) on delete set null,
  created_at timestamptz not null default now(),
  credited_at timestamptz,
  unique (network, txid, idx)
);
create index if not exists crypto_transfers_address_idx on public.crypto_transfers (network, address, status);
create index if not exists crypto_transfers_user_idx on public.crypto_transfers (user_id, created_at desc);
create index if not exists crypto_transfers_created_idx on public.crypto_transfers (created_at desc);

-- Moving USDT from a deposit address to the payout wallet ('hot') or the owner's wallet ('cold').
create table if not exists public.crypto_sweeps (
  id bigint generated always as identity primary key,
  network text not null check (network in ('TRC20', 'BEP20')),
  address text not null,
  user_id uuid references public.profiles (id) on delete set null,
  amount numeric(20, 6) not null check (amount > 0),
  destination text not null,
  dest_kind text not null check (dest_kind in ('hot', 'cold')),
  -- funding: the fee (TRX / BNB) is on its way to the address; sending: the USDT is on its way
  state text not null check (state in ('funding', 'sending', 'done', 'failed')),
  gas_txid text,
  gas_amount numeric(30, 0),
  txid text,
  raw text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index if not exists crypto_sweeps_active_idx on public.crypto_sweeps (network, address)
  where state in ('funding', 'sending');
create index if not exists crypto_sweeps_created_idx on public.crypto_sweeps (created_at desc);

-- Locks, last runs and the key fingerprint, for the server's jobs.
create table if not exists public.crypto_jobs (
  key text primary key,
  locked_until timestamptz,
  last_run_at timestamptz,
  last_result jsonb,
  value jsonb
);

-- One payout run per day and network.
create table if not exists public.crypto_payout_runs (
  day date not null,
  network text not null check (network in ('TRC20', 'BEP20')),
  cutoff timestamptz not null,
  started_at timestamptz not null default now(),
  paid_count int not null default 0,
  paid_usdt numeric(20, 6) not null default 0,
  note text,
  primary key (day, network)
);

alter table public.withdrawals
  add column if not exists network text check (network in ('TRC20', 'BEP20')),
  -- USDT sent to the player (net GHS / fx, minus the network fee), fixed when requested
  add column if not exists crypto_amount numeric(20, 6),
  add column if not exists crypto_fee numeric(20, 6),
  -- review: waits for an admin's approval; queued: approved, paid at its payout time; held: the
  -- server wouldn't send it (see crypto_hold); sending: on its way; failed: the chain refused it
  -- (nothing was sent, or check crypto_txid). Null: paid by hand.
  add column if not exists crypto_state text check (crypto_state in ('review', 'queued', 'held', 'sending', 'failed')),
  add column if not exists crypto_hold text,
  add column if not exists crypto_txid text,
  add column if not exists crypto_raw text,
  add column if not exists crypto_from text,
  add column if not exists crypto_error text,
  add column if not exists crypto_sent_at timestamptz,
  add column if not exists crypto_expires_at timestamptz,
  add column if not exists crypto_approved_by uuid references public.profiles (id) on delete set null,
  add column if not exists crypto_approved_at timestamptz;
create index if not exists withdrawals_crypto_idx on public.withdrawals (network, crypto_state, created_at)
  where status = 'pending' and crypto_state is not null;

alter table public.crypto_accounts enable row level security;
alter table public.deposit_addresses enable row level security;
alter table public.crypto_transfers enable row level security;
alter table public.crypto_sweeps enable row level security;
alter table public.crypto_jobs enable row level security;
alter table public.crypto_payout_runs enable row level security;

-- =============================================================================
-- Settings check (adds crypto_auto, crypto_rules and crypto_cron)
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
      v_ok := jsonb_typeof(p_value -> 'url') = 'string' and jsonb_typeof(p_value -> 'secret') = 'string'
              and (p_value ->> 'url' = '' or (p_value ->> 'url' ~ '^https?://[^\s/?#]+[^\s?#]*$' and char_length(p_value ->> 'url') <= 200))
              and (p_value ->> 'secret' = '' or p_value ->> 'secret' ~ '^[A-Za-z0-9_-]{24,128}$');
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
-- Payout accounts and withdrawals
-- =============================================================================

-- Saves where the player's withdrawals go. Not while a withdrawal is waiting, and never one of
-- the platform's own deposit addresses.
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
     set payout_method = p_method, payout_destination = v_destination, payout_name = v_name, payout_updated_at = now()
   where id = v_uid;
  return public.withdraw_state();
end;
$$;

-- The daily payout times (platform time zone) around now: the last one that has passed and the
-- next one. Approved USDT withdrawals requested before the last one are paid now; later ones at
-- the next one.
create or replace function public.crypto_cutoffs() returns table (last_cutoff timestamptz, next_cutoff timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when now() >= c.today then c.today else c.yesterday end,
         case when now() >= c.today then c.tomorrow else c.today end
    from (select (d.day + make_interval(hours => d.hour)) at time zone d.tz as today,
                 ((d.day - 1) + make_interval(hours => d.hour)) at time zone d.tz as yesterday,
                 ((d.day + 1) + make_interval(hours => d.hour)) at time zone d.tz as tomorrow
            from (select (now() at time zone t.tz)::date as day, t.tz, t.hour
                    from (select coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra') as tz,
                                 coalesce((public.setting('crypto_auto') ->> 'payout_hour')::int, 16) as hour) t) d) c
$$;

create or replace function public.crypto_last_cutoff() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select last_cutoff from public.crypto_cutoffs()
$$;

-- When an approved withdrawal requested now is paid (epoch ms): the next payout time.
create or replace function public.crypto_next_payout() returns bigint
language sql stable security definer set search_path = '' as $$
  select public.epoch_ms(next_cutoff) from public.crypto_cutoffs()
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
      'next_payout_at', public.crypto_next_payout()));
end;
$$;

-- Takes the amount from the wallet now. USDT withdrawals are worked out in USDT now and wait for
-- an admin's approval, then are paid by the server; mobile money is paid by an admin.
create or replace function public.request_withdrawal(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_p public.profiles;
  v_limits jsonb := coalesce(public.setting('withdraw_limits'), '{}'::jsonb);
  v_auto jsonb := coalesce(public.setting('crypto_auto'), '{}'::jsonb);
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_fee numeric(14, 2);
  v_reference text := public.new_reference('WDR');
  v_balance numeric;
  v_network text;
  v_crypto_fee numeric(20, 6);
  v_crypto_amount numeric(20, 6);
  v_state text;
  v_row public.withdrawals;
begin
  -- One request at a time per player, so two can't both pass the checks below.
  perform pg_advisory_xact_lock(hashtextextended('withdraw:' || v_uid::text, 0));
  select * into v_p from public.profiles where id = v_uid;
  if v_p.payout_method is null or v_p.payout_destination is null then
    raise exception 'payout_account_missing';
  end if;
  if not public.withdraw_open_now() then
    raise exception 'withdrawals_closed';
  end if;
  if v_amount is null or v_amount < coalesce((v_limits ->> 'min')::numeric, 20)
     or v_amount > coalesce((v_limits ->> 'max')::numeric, 1000000) then
    raise exception 'amount_out_of_range';
  end if;
  if coalesce((public.setting('withdraw_requires_deposit') #>> '{}')::boolean, false)
     and not exists (select 1 from public.deposits where user_id = v_uid and status = 'completed') then
    raise exception 'deposit_required';
  end if;
  if (select count(*) from public.withdrawals where user_id = v_uid and status = 'pending') >= 3 then
    raise exception 'too_many_pending';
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

-- Not while the USDT is on its way.
create or replace function public.cancel_withdrawal(p_withdrawal uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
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

-- Admin: marks a withdrawal paid by hand, or rejects it (refunds). Not while USDT is on its way.
create or replace function public.admin_review_withdrawal(
  p_withdrawal uuid, p_paid boolean, p_payout_reference text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.withdrawals;
begin
  if exists (select 1 from public.withdrawals where id = p_withdrawal and crypto_state = 'sending') then
    raise exception 'withdrawal_sending';
  end if;
  update public.withdrawals
     set status = case when p_paid then 'paid' else 'rejected' end,
         payout_reference = nullif(btrim(coalesce(p_payout_reference, '')), ''),
         admin_note = nullif(btrim(coalesce(p_note, '')), ''),
         crypto_state = null,
         reviewed_by = v_admin
   where id = p_withdrawal and status = 'pending' and crypto_state is distinct from 'sending'
  returning * into v_row;
  if not found then
    raise exception 'not_pending';
  end if;
  return to_jsonb(v_row) - 'crypto_raw';
end;
$$;

-- =============================================================================
-- Deposit addresses and incoming transfers (app server only)
-- =============================================================================

-- The player's number in the deposit seed, given out once.
create or replace function public.crypto_hd_index(p_user uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_index int;
  v_status text;
begin
  select hd_index into v_index from public.crypto_accounts where user_id = p_user;
  if found then
    return v_index;
  end if;
  select status into v_status from public.profiles where id = p_user;
  if v_status is null then
    raise exception 'profile_missing';
  end if;
  if v_status <> 'active' then
    raise exception 'account_suspended';
  end if;
  insert into public.crypto_accounts (user_id, hd_index) values (p_user, nextval('public.crypto_hd_seq'))
  on conflict (user_id) do nothing;
  select hd_index into v_index from public.crypto_accounts where user_id = p_user;
  return v_index;
end;
$$;

-- Stores the player's two deposit addresses (worked out on the app server from the deposit seed)
-- the first time, and watches them for the next 7 days. An address that doesn't match the one
-- stored before means the seed changed: refused.
create or replace function public.crypto_register_addresses(
  p_user uuid, p_index int, p_tron text, p_bsc text, p_bsc_block bigint default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  if (select hd_index from public.crypto_accounts where user_id = p_user) is distinct from p_index
     or not public.tron_address_ok(p_tron) or p_bsc !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'address_mismatch';
  end if;
  insert into public.deposit_addresses (network, address, user_id, hd_index, scan_cursor)
  values ('TRC20', p_tron, p_user, p_index, public.epoch_ms(now() - interval '1 hour'))
  on conflict (user_id, network) do update set viewed_at = now(), next_scan_at = now()
   where public.deposit_addresses.address = excluded.address;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'address_mismatch';
  end if;
  insert into public.deposit_addresses (network, address, user_id, hd_index, scan_cursor)
  values ('BEP20', p_bsc, p_user, p_index, greatest(coalesce(p_bsc_block, 0) - 200, 0))
  on conflict (user_id, network) do update set viewed_at = now(), next_scan_at = now(),
         scan_cursor = coalesce(public.deposit_addresses.scan_cursor, excluded.scan_cursor)
   where public.deposit_addresses.address = excluded.address;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'address_mismatch';
  end if;
  return jsonb_build_object('TRC20', p_tron, 'BEP20', p_bsc);
end;
$$;

-- Watched addresses due a look on one network, claimed so two runs don't take the same one.
create or replace function public.crypto_scan_targets(p_network text, p_limit int default 40) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  with due as (
    select network, address from public.deposit_addresses
     where network = p_network and viewed_at > now() - interval '7 days' and next_scan_at <= now()
     order by next_scan_at
     limit least(greatest(coalesce(p_limit, 40), 1), 200)
       for update skip locked
  ), claimed as (
    update public.deposit_addresses d set next_scan_at = now() + interval '2 minutes'
      from due where d.network = due.network and d.address = due.address
    returning d.address, d.user_id, d.hd_index, d.scan_cursor,
              (select coalesce(sum(t.amount), 0) from public.crypto_transfers t
                where t.network = d.network and t.address = d.address and t.status = 'pending') as pending
  )
  select coalesce(jsonb_agg(jsonb_build_object('address', address, 'user_id', user_id, 'hd_index', hd_index,
                                               'cursor', scan_cursor, 'pending', pending)), '[]'::jsonb)
    into v_result from claimed;
  return v_result;
end;
$$;

-- One player's addresses for a look right now (when they have the deposit screen open), at
-- most every p_gap seconds.
create or replace function public.crypto_user_targets(p_user uuid, p_gap int default 10) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  with claimed as (
    update public.deposit_addresses d set last_scanned_at = now()
     where d.user_id = p_user and (d.last_scanned_at is null or d.last_scanned_at < now() - make_interval(secs => p_gap))
    returning d.network, d.address, d.hd_index, d.scan_cursor,
              (select coalesce(sum(t.amount), 0) from public.crypto_transfers t
                where t.network = d.network and t.address = d.address and t.status = 'pending') as pending
  )
  select coalesce(jsonb_agg(jsonb_build_object('network', network, 'address', address, 'hd_index', hd_index,
                                               'cursor', scan_cursor, 'pending', pending)), '[]'::jsonb)
    into v_result from claimed;
  return v_result;
end;
$$;

-- After a look: how far the chain was read, and when to look again (every minute in the first
-- hour after the player opened the address, every 5 minutes that day, then hourly).
create or replace function public.crypto_scanned(p_network text, p_address text, p_cursor bigint) returns void
language sql security definer set search_path = '' as $$
  update public.deposit_addresses
     set scan_cursor = greatest(coalesce(scan_cursor, 0), coalesce(p_cursor, 0)),
         last_scanned_at = now(),
         next_scan_at = now() + case
           when viewed_at > now() - interval '1 hour' then interval '1 minute'
           when viewed_at > now() - interval '1 day' then interval '5 minutes'
           else interval '1 hour' end
   where network = p_network and address = p_address
$$;

-- A USDT transfer into a deposit address, read from the chain. Tiny "dust" transfers (address
-- poisoning) are ignored. Returns true when it is new.
create or replace function public.crypto_record_transfer(
  p_network text, p_txid text, p_idx int, p_address text, p_from text, p_amount numeric,
  p_block bigint default null, p_time timestamptz default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  if p_amount is null or p_amount < 0.01 or p_txid is null or p_txid !~ '^(0x)?[0-9a-fA-F]{64}$' then
    return false;
  end if;
  insert into public.crypto_transfers (network, txid, idx, address, user_id, from_address, amount, block, block_time)
  select p_network, p_txid, coalesce(p_idx, 0), d.address, d.user_id, p_from, round(p_amount, 6), p_block, p_time
    from public.deposit_addresses d
   where d.network = p_network and d.address = p_address
  on conflict (network, txid, idx) do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- Credits what an address has received and not been credited for, once it adds up to the
-- minimum deposit and the address really holds it: p_balance is its USDT balance on the chain
-- right now, which must cover everything credited and not yet swept plus the new amount.
create or replace function public.crypto_settle_address(p_network text, p_address text, p_balance numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_addr public.deposit_addresses;
  v_pending numeric(20, 6);
  v_min numeric := public.setting_num('crypto_deposit_min_usd', 10);
  v_fx numeric := public.setting_num('fx_ghs_per_usd', 14.6);
  v_last public.crypto_transfers;
  v_ref text;
  v_dep public.deposits;
begin
  select * into v_addr from public.deposit_addresses where network = p_network and address = p_address for update;
  if not found then
    raise exception 'unknown_address';
  end if;
  select coalesce(sum(amount), 0) into v_pending
    from public.crypto_transfers where network = p_network and address = p_address and status = 'pending';
  if v_pending <= 0 then
    return jsonb_build_object('credited', 0);
  end if;
  if v_pending < v_min then
    update public.crypto_transfers set note = 'below_min'
     where network = p_network and address = p_address and status = 'pending';
    return jsonb_build_object('credited', 0, 'pending', v_pending, 'reason', 'below_min');
  end if;
  if p_balance is null or p_balance < v_addr.credited_unswept + v_pending then
    update public.crypto_transfers set note = 'balance_check'
     where network = p_network and address = p_address and status = 'pending';
    return jsonb_build_object('credited', 0, 'pending', v_pending, 'reason', 'balance_check');
  end if;

  select * into v_last from public.crypto_transfers
   where network = p_network and address = p_address and status = 'pending' order by id desc limit 1;
  v_ref := v_last.txid || case when v_last.idx > 0 then ':' || v_last.idx else '' end;
  begin
    insert into public.deposits (reference, user_id, method, network, amount, usd_amount, pay_to, tx_reference, status, confirmed_via)
    values (public.new_reference('DEP'), v_addr.user_id, 'crypto', p_network, round(v_pending * v_fx, 2), round(v_pending, 2),
            p_address, v_ref, 'completed', 'chain')
    returning * into v_dep;
  exception when unique_violation then
    -- The same hash was typed in by hand for an older deposit claim.
    insert into public.deposits (reference, user_id, method, network, amount, usd_amount, pay_to, tx_reference, status, confirmed_via)
    values (public.new_reference('DEP'), v_addr.user_id, 'crypto', p_network, round(v_pending * v_fx, 2), round(v_pending, 2),
            p_address, v_ref || ':auto', 'completed', 'chain')
    returning * into v_dep;
  end;
  update public.crypto_transfers set status = 'credited', note = null, deposit_id = v_dep.id, credited_at = now()
   where network = p_network and address = p_address and status = 'pending';
  update public.deposit_addresses
     set credited_unswept = credited_unswept + v_pending, received_total = received_total + v_pending
   where network = p_network and address = p_address;
  return jsonb_build_object('credited', v_pending, 'amount_ghs', v_dep.amount, 'deposit_id', v_dep.id, 'user_id', v_addr.user_id);
end;
$$;

-- What the player's deposit screen shows: their recent USDT transfers.
create or replace function public.crypto_user_transfers(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'network', t.network, 'txid', t.txid, 'amount', t.amount, 'status', t.status, 'note', t.note,
      'created_at', public.epoch_ms(t.created_at), 'credited_at', public.epoch_ms(t.credited_at),
      'amount_ghs', d.amount) order by t.id desc), '[]'::jsonb)
    from (select * from public.crypto_transfers where user_id = p_user order by id desc limit 10) t
    left join public.deposits d on d.id = t.deposit_id
$$;

-- =============================================================================
-- Sweeps (app server only)
-- =============================================================================

-- Addresses holding at least p_min credited USDT, not being swept and not failed in the last 30
-- minutes.
create or replace function public.crypto_sweep_candidates(p_network text, p_min numeric, p_limit int default 5) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('address', d.address, 'user_id', d.user_id, 'hd_index', d.hd_index,
                                               'credited_unswept', d.credited_unswept) order by d.credited_unswept desc), '[]'::jsonb)
    from (select * from public.deposit_addresses d
           where d.network = p_network and d.credited_unswept >= greatest(coalesce(p_min, 1), 0.5)
             and not exists (select 1 from public.crypto_sweeps s
                              where s.network = d.network and s.address = d.address
                                and (s.state in ('funding', 'sending')
                                     or (s.state = 'failed' and s.updated_at > now() - interval '30 minutes')))
           order by d.credited_unswept desc
           limit least(greatest(coalesce(p_limit, 5), 1), 50)) d
$$;

create or replace function public.crypto_sweep_start(
  p_network text, p_address text, p_amount numeric, p_destination text, p_kind text, p_state text,
  p_gas_txid text default null, p_gas_amount numeric default null, p_txid text default null, p_raw text default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  if p_state not in ('funding', 'sending') or p_amount is null or p_amount <= 0 then
    raise exception 'invalid_sweep';
  end if;
  insert into public.crypto_sweeps (network, address, user_id, amount, destination, dest_kind, state, gas_txid, gas_amount, txid, raw)
  select p_network, d.address, d.user_id, round(p_amount, 6), p_destination, p_kind, p_state, p_gas_txid, p_gas_amount, p_txid, p_raw
    from public.deposit_addresses d
   where d.network = p_network and d.address = p_address and d.credited_unswept >= round(p_amount, 6)
  returning id into v_id;
  if v_id is null then
    raise exception 'invalid_sweep';
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'sweep_active';
end;
$$;

-- Moves a sweep on: funding -> sending (with the USDT transaction) or failed; sending -> done or
-- failed. Done takes the amount off what the address still owes.
create or replace function public.crypto_sweep_update(
  p_id bigint, p_state text, p_txid text default null, p_raw text default null, p_error text default null,
  p_amount numeric default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.crypto_sweeps;
begin
  select * into v_s from public.crypto_sweeps where id = p_id for update;
  if not found or v_s.state in ('done', 'failed')
     or (v_s.state = 'funding' and p_state not in ('sending', 'failed'))
     or (v_s.state = 'sending' and p_state not in ('done', 'failed', 'sending')) then
    return false;
  end if;
  update public.crypto_sweeps
     set state = p_state,
         txid = coalesce(p_txid, txid),
         raw = coalesce(p_raw, raw),
         amount = case when p_state = 'sending' and p_amount is not null and p_amount > 0 then least(amount, round(p_amount, 6)) else amount end,
         error = p_error,
         updated_at = now(),
         done_at = case when p_state in ('done', 'failed') then now() end
   where id = p_id
  returning * into v_s;
  if p_state = 'done' then
    update public.deposit_addresses
       set credited_unswept = greatest(0, credited_unswept - v_s.amount), swept_total = swept_total + v_s.amount,
           last_swept_at = now()
     where network = v_s.network and address = v_s.address;
  end if;
  return true;
end;
$$;

create or replace function public.crypto_sweeps_active(p_network text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'address', s.address, 'hd_index', d.hd_index, 'amount', s.amount, 'destination', s.destination,
      'dest_kind', s.dest_kind, 'state', s.state, 'gas_txid', s.gas_txid, 'txid', s.txid, 'raw', s.raw,
      'created_at', public.epoch_ms(s.created_at), 'updated_at', public.epoch_ms(s.updated_at)) order by s.id), '[]'::jsonb)
    from public.crypto_sweeps s
    join public.deposit_addresses d on d.network = s.network and d.address = s.address
   where s.network = p_network and s.state in ('funding', 'sending')
$$;

-- =============================================================================
-- Payouts (app server only)
-- =============================================================================

-- The approved USDT withdrawals due on one network: those requested before the last payout time
-- that has passed. So a request made before today's payout time is paid today (at once if it is
-- approved later), and one made after it at tomorrow's. Holds any the server shouldn't send.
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

  for v_w in
    select w.id, w.destination, p.status as player_status
      from public.withdrawals w join public.profiles p on p.id = w.user_id
     where w.status = 'pending' and w.network = p_network and w.crypto_state = 'queued' and w.created_at < v_cutoff
     order by w.created_at
     for update of w skip locked
  loop
    v_reason := case
      when v_w.player_status <> 'active' then 'The account is suspended'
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
-- claimed, so it is never sent twice.
create or replace function public.crypto_payout_claim(
  p_withdrawal uuid, p_txid text, p_raw text, p_from text, p_expires timestamptz default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  update public.withdrawals
     set crypto_state = 'sending', crypto_txid = p_txid, crypto_raw = p_raw, crypto_from = p_from,
         crypto_sent_at = now(), crypto_expires_at = p_expires, crypto_error = null
   where id = p_withdrawal and status = 'pending' and crypto_state = 'queued';
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- What became of a payout: paid (confirmed on the chain), failed (left for an admin), requeue
-- (provably never sent, e.g. it expired unseen), or hold (an admin should look first).
create or replace function public.crypto_payout_result(p_withdrawal uuid, p_result text, p_note text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_w public.withdrawals;
begin
  if p_result = 'paid' then
    update public.withdrawals
       set status = 'paid', payout_reference = crypto_txid, crypto_state = null, crypto_error = null
     where id = p_withdrawal and status = 'pending' and crypto_state = 'sending'
    returning * into v_w;
    if found then
      -- Counted in the day's payouts: the payout time it was paid for.
      insert into public.crypto_payout_runs (day, network, cutoff, paid_count, paid_usdt)
      select (c.last_cutoff at time zone coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'))::date,
             v_w.network, c.last_cutoff, 1, v_w.crypto_amount
        from public.crypto_cutoffs() c
      on conflict (day, network) do update
         set paid_count = public.crypto_payout_runs.paid_count + 1,
             paid_usdt = public.crypto_payout_runs.paid_usdt + excluded.paid_usdt;
    end if;
  elsif p_result = 'failed' then
    update public.withdrawals set crypto_state = 'failed', crypto_error = left(p_note, 300)
     where id = p_withdrawal and status = 'pending' and crypto_state = 'sending'
    returning * into v_w;
  elsif p_result = 'requeue' then
    update public.withdrawals
       set crypto_state = 'queued', crypto_txid = null, crypto_raw = null, crypto_from = null, crypto_sent_at = null,
           crypto_expires_at = null, crypto_error = left(p_note, 300)
     where id = p_withdrawal and status = 'pending' and crypto_state = 'sending'
    returning * into v_w;
  elsif p_result = 'hold' then
    update public.withdrawals set crypto_state = 'held', crypto_hold = left(p_note, 200)
     where id = p_withdrawal and status = 'pending' and crypto_state = 'queued'
    returning * into v_w;
  else
    raise exception 'invalid_status';
  end if;
  return v_w.id is not null;
end;
$$;

create or replace function public.crypto_payouts_sending(p_network text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'reference', reference, 'destination', destination, 'amount', crypto_amount, 'txid', crypto_txid,
      'raw', crypto_raw, 'from', crypto_from, 'sent_at', public.epoch_ms(crypto_sent_at),
      'expires_at', public.epoch_ms(crypto_expires_at)) order by crypto_sent_at), '[]'::jsonb)
    from public.withdrawals
   where network = p_network and status = 'pending' and crypto_state = 'sending'
$$;

-- =============================================================================
-- Jobs (app server only)
-- =============================================================================

-- Takes a lock for p_seconds unless another run holds it.
create or replace function public.crypto_lease(p_key text, p_seconds int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  insert into public.crypto_jobs (key, locked_until) values (p_key, now() + make_interval(secs => p_seconds))
  on conflict (key) do update set locked_until = excluded.locked_until
   where public.crypto_jobs.locked_until is null or public.crypto_jobs.locked_until < now();
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

create or replace function public.crypto_release(p_key text, p_result jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.crypto_jobs set locked_until = null, last_run_at = now(), last_result = p_result where key = p_key
$$;

-- The payout wallet addresses the deposit seed gives, remembered the first time. A different
-- seed (CRYPTO_MNEMONIC replaced) stops every automatic job until the admin checks.
create or replace function public.crypto_check_keys(p_tron_hot text, p_bsc_hot text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_keys jsonb := jsonb_build_object('TRC20', p_tron_hot, 'BEP20', p_bsc_hot);
  v_known jsonb;
begin
  insert into public.crypto_jobs (key, value) values ('keys', v_keys) on conflict (key) do nothing;
  select value into v_known from public.crypto_jobs where key = 'keys';
  return v_known = v_keys;
end;
$$;

-- The settings the jobs use.
create or replace function public.crypto_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'auto', coalesce(public.setting('crypto_auto'), '{}'::jsonb),
    'rules', coalesce(public.setting('crypto_rules'), '{}'::jsonb),
    'min_deposit', public.setting_num('crypto_deposit_min_usd', 10),
    'fx', public.setting_num('fx_ghs_per_usd', 14.6))
$$;

-- Called by pg_cron every minute: asks the app to run its crypto jobs (pg_net, async).
create or replace function public.crypto_cron_call() returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg jsonb := coalesce(public.setting('crypto_cron'), '{}'::jsonb);
begin
  if coalesce(v_cfg ->> 'url', '') = '' or coalesce(v_cfg ->> 'secret', '') = '' then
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
-- Admin
-- =============================================================================

create or replace function public.admin_crypto_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today timestamptz := public.local_day_start(coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'));
  v_cron jsonb := coalesce(public.setting('crypto_cron'), '{}'::jsonb);
  v_networks jsonb := '{}'::jsonb;
  v_net text;
begin
  perform public.require_admin();
  foreach v_net in array array['TRC20', 'BEP20'] loop
    v_networks := v_networks || jsonb_build_object(v_net, jsonb_build_object(
      'addresses', (select count(*) from public.deposit_addresses where network = v_net),
      'watched', (select count(*) from public.deposit_addresses where network = v_net and viewed_at > now() - interval '7 days'),
      'unswept', (select coalesce(sum(credited_unswept), 0) from public.deposit_addresses where network = v_net),
      'received_today', (select coalesce(sum(amount), 0) from public.crypto_transfers where network = v_net and created_at >= v_today),
      'credited_today', (select coalesce(sum(amount), 0) from public.crypto_transfers
                          where network = v_net and status = 'credited' and credited_at >= v_today),
      'pending', (select coalesce(sum(amount), 0) from public.crypto_transfers where network = v_net and status = 'pending'),
      'swept_today', (select coalesce(sum(amount), 0) from public.crypto_sweeps where network = v_net and state = 'done' and done_at >= v_today),
      'sweeps_active', (select count(*) from public.crypto_sweeps where network = v_net and state in ('funding', 'sending')),
      'sweeps_failed_24h', (select count(*) from public.crypto_sweeps where network = v_net and state = 'failed' and updated_at > now() - interval '1 day'),
      'queued', (select jsonb_build_object('count', count(*), 'usdt', coalesce(sum(crypto_amount), 0)) from public.withdrawals
                  where network = v_net and status = 'pending' and crypto_state = 'queued'),
      'held', (select count(*) from public.withdrawals where network = v_net and status = 'pending' and crypto_state = 'held'),
      'sending', (select count(*) from public.withdrawals where network = v_net and status = 'pending' and crypto_state = 'sending'),
      'failed', (select count(*) from public.withdrawals where network = v_net and status = 'pending' and crypto_state = 'failed'),
      'paid_today', (select jsonb_build_object('count', count(*), 'usdt', coalesce(sum(crypto_amount), 0)) from public.withdrawals
                      where network = v_net and status = 'paid' and crypto_txid is not null and processed_at >= v_today)));
  end loop;
  return jsonb_build_object(
    'settings', jsonb_build_object(
      'auto', coalesce(public.setting('crypto_auto'), '{}'::jsonb),
      'rules', coalesce(public.setting('crypto_rules'), '{}'::jsonb),
      'cron_url', coalesce(v_cron ->> 'url', ''),
      'cron_secret_set', coalesce(v_cron ->> 'secret', '') <> '',
      'min_deposit', public.setting_num('crypto_deposit_min_usd', 10),
      'fx', public.setting_num('fx_ghs_per_usd', 14.6)),
    'keys', (select value from public.crypto_jobs where key = 'keys'),
    'tick', (select jsonb_build_object('last_run_at', last_run_at, 'last_result', last_result, 'locked_until', locked_until)
               from public.crypto_jobs where key = 'tick'),
    'networks', v_networks,
    'transfers', coalesce((
      select jsonb_agg(jsonb_build_object('network', t.network, 'txid', t.txid, 'amount', t.amount, 'status', t.status,
                                          'note', t.note, 'created_at', t.created_at, 'player', p.full_name, 'user_id', t.user_id)
                       order by t.id desc)
        from (select * from public.crypto_transfers order by id desc limit 15) t
        join public.profiles p on p.id = t.user_id), '[]'::jsonb),
    'sweeps', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'network', s.network, 'address', s.address, 'amount', s.amount,
                                          'dest_kind', s.dest_kind, 'state', s.state, 'txid', s.txid, 'error', s.error,
                                          'created_at', s.created_at) order by s.id desc)
        from (select * from public.crypto_sweeps order by id desc limit 10) s), '[]'::jsonb),
    'runs', coalesce((
      select jsonb_agg(jsonb_build_object('day', r.day, 'network', r.network, 'paid_count', r.paid_count,
                                          'paid_usdt', r.paid_usdt, 'started_at', r.started_at) order by r.day desc, r.network)
        from (select * from public.crypto_payout_runs order by day desc limit 14) r), '[]'::jsonb));
end;
$$;

-- Admin: approves one USDT withdrawal for payment (paid at once if it was requested before the
-- last payout time, else at the next one), or puts a failed one back in the queue after checking
-- nothing was sent.
create or replace function public.admin_crypto_withdrawal(p_withdrawal uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.withdrawals;
begin
  if p_action = 'approve' then
    update public.withdrawals
       set crypto_state = 'queued', crypto_hold = null, crypto_approved_by = v_admin, crypto_approved_at = now()
     where id = p_withdrawal and status = 'pending' and crypto_state in ('review', 'held')
    returning * into v_row;
  elsif p_action = 'retry' then
    update public.withdrawals
       set crypto_state = 'queued', crypto_txid = null, crypto_raw = null, crypto_from = null, crypto_sent_at = null,
           crypto_expires_at = null, crypto_error = null, crypto_approved_by = v_admin, crypto_approved_at = now()
     where id = p_withdrawal and status = 'pending' and crypto_state = 'failed'
    returning * into v_row;
  else
    raise exception 'invalid_status';
  end if;
  if not found then
    raise exception 'not_pending';
  end if;
  return to_jsonb(v_row) - 'crypto_raw';
end;
$$;

-- Admin: approves USDT withdrawals for payment, a selection or all of those shown (by id, so
-- nothing the admin hasn't seen is approved). Each is paid at once if it was requested before the
-- last payout time, else at the next one. Mobile money ones are skipped: they are paid by hand.
create or replace function public.admin_approve_withdrawals(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_n int;
begin
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then
    raise exception 'invalid_request';
  end if;
  update public.withdrawals
     set crypto_state = 'queued', crypto_hold = null, crypto_approved_by = v_admin, crypto_approved_at = now()
   where id = any(p_ids) and status = 'pending' and crypto_state in ('review', 'held');
  get diagnostics v_n = row_count;
  return jsonb_build_object('approved', v_n, 'skipped', cardinality(p_ids) - v_n);
end;
$$;

-- Admin: declines withdrawals, a selection or all of those shown: each amount goes back to the
-- player's balance, with the reason they see. Not one whose USDT is on its way.
create or replace function public.admin_decline_withdrawals(p_ids uuid[], p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_n int;
begin
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then
    raise exception 'invalid_request';
  end if;
  update public.withdrawals
     set status = 'rejected', admin_note = left(nullif(btrim(coalesce(p_note, '')), ''), 200), crypto_state = null,
         reviewed_by = v_admin
   where id = any(p_ids) and status = 'pending' and crypto_state is distinct from 'sending';
  get diagnostics v_n = row_count;
  return jsonb_build_object('declined', v_n, 'skipped', cardinality(p_ids) - v_n);
end;
$$;

-- Admin: the figures at the top of Admin > Withdrawals.
create or replace function public.admin_withdrawal_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text := coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra');
  v_today timestamptz := public.local_day_start(v_tz);
  v_last timestamptz;
  v_next timestamptz;
begin
  perform public.require_admin();
  select c.last_cutoff, c.next_cutoff into v_last, v_next from public.crypto_cutoffs() c;
  return jsonb_build_object(
    'payout_hour', coalesce((public.setting('crypto_auto') ->> 'payout_hour')::int, 16),
    'last_cutoff', public.epoch_ms(v_last),
    'next_cutoff', public.epoch_ms(v_next),
    -- Whether the next payout time is today (platform time), for "16:00 today" or "tomorrow".
    'next_today', (v_next at time zone v_tz)::date = (now() at time zone v_tz)::date,
    -- USDT waiting for approval: paid at once when approved (requested before the last payout
    -- time), or at the next payout time.
    'review', (select jsonb_build_object('count', count(*), 'ghs', coalesce(sum(amount), 0), 'usdt', coalesce(sum(crypto_amount), 0),
                                         'now', count(*) filter (where created_at < v_last),
                                         'now_usdt', coalesce(sum(crypto_amount) filter (where created_at < v_last), 0),
                                         'next', count(*) filter (where created_at >= v_last),
                                         'next_usdt', coalesce(sum(crypto_amount) filter (where created_at >= v_last), 0))
                 from public.withdrawals where status = 'pending' and crypto_state = 'review'),
    -- Mobile money to send by hand.
    'momo', (select jsonb_build_object('count', count(*), 'ghs', coalesce(sum(net_amount), 0))
               from public.withdrawals where status = 'pending' and crypto_state is null),
    'scheduled', (select jsonb_build_object('count', count(*), 'usdt', coalesce(sum(crypto_amount), 0))
                    from public.withdrawals where status = 'pending' and crypto_state = 'queued'),
    'sending', (select count(*) from public.withdrawals where status = 'pending' and crypto_state = 'sending'),
    'attention', (select count(*) from public.withdrawals where status = 'pending' and crypto_state in ('held', 'failed')),
    'paid_today', (select jsonb_build_object('count', count(*), 'ghs', coalesce(sum(net_amount), 0), 'usdt', coalesce(sum(crypto_amount), 0))
                     from public.withdrawals where status = 'paid' and processed_at >= v_today),
    'declined_today', (select jsonb_build_object('count', count(*), 'ghs', coalesce(sum(amount), 0))
                         from public.withdrawals where status = 'rejected' and processed_at >= v_today));
end;
$$;

-- Admin: (re)creates the every-minute job that calls the app (needs pg_cron and pg_net).
create or replace function public.admin_crypto_schedule() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin();
  begin
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    perform cron.schedule('xgame-crypto-tick', '* * * * *', 'select public.crypto_cron_call();');
    return jsonb_build_object('ok', true);
  exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
end;
$$;

create or replace function public.admin_withdrawals(p_status text default 'pending', p_search text default null, p_limit int default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
  v_status text := coalesce(p_status, 'pending');
  v_rules jsonb := coalesce(public.setting('crypto_rules'), '{}'::jsonb);
  v_flag_usd numeric := coalesce((v_rules ->> 'auto_max_usd')::numeric, 300);
  v_flag_hours int := coalesce((v_rules ->> 'address_hold_hours')::numeric, 24)::int;
  v_fx numeric := public.setting_num('fx_ghs_per_usd', 14.6);
  v_last timestamptz := public.crypto_last_cutoff();
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(x.row order by x.sort)
      from (
        select jsonb_build_object(
            'id', w.id, 'reference', w.reference, 'method', w.method, 'destination', w.destination,
            'account_name', w.account_name, 'amount', w.amount, 'fee', w.fee, 'net_amount', w.net_amount,
            'status', w.status, 'payout_reference', w.payout_reference, 'admin_note', w.admin_note,
            'created_at', w.created_at, 'processed_at', w.processed_at, 'user_id', w.user_id,
            'network', w.network, 'crypto_amount', w.crypto_amount, 'crypto_fee', w.crypto_fee,
            'crypto_state', w.crypto_state, 'crypto_hold', w.crypto_hold, 'crypto_txid', w.crypto_txid,
            'crypto_error', w.crypto_error, 'crypto_sent_at', w.crypto_sent_at, 'crypto_approved_at', w.crypto_approved_at,
            -- Requested before the last payout time: paid as soon as it is approved.
            'due_now', w.created_at < v_last,
            'player', p.full_name, 'player_phone', p.phone, 'country', p.country_code, 'player_status', p.status,
            'player_since', p.created_at, 'payout_updated_at', p.payout_updated_at,
            'balance', public.balance_of(w.user_id),
            'deposited', (select coalesce(sum(amount), 0) from public.deposits where user_id = w.user_id and status = 'completed'),
            'deposits', (select count(*) from public.deposits where user_id = w.user_id and status = 'completed'),
            'withdrawn', (select coalesce(sum(net_amount), 0) from public.withdrawals where user_id = w.user_id and status = 'paid'),
            'wagered', (select coalesce(-sum(amount) filter (where kind = 'bet'), 0) - coalesce(sum(amount) filter (where kind = 'bet_refund'), 0)
                          from public.wallet_transactions where user_id = w.user_id and kind in ('bet', 'bet_refund')),
            'won', (select coalesce(sum(amount), 0) from public.wallet_transactions where user_id = w.user_id and kind = 'win'),
            'linked', case when w.status = 'pending' then public.linked_accounts(w.user_id) else '[]'::jsonb end,
            -- What the admin should look at before approving.
            'flags', case when w.status <> 'pending' then '[]'::jsonb else (
              select coalesce(jsonb_agg(t.flag), '[]'::jsonb) from (
                select 'address_changed' as flag
                 where p.payout_updated_at > w.created_at - make_interval(hours => v_flag_hours)
                union all
                select 'large' where coalesce(w.crypto_amount, w.net_amount / nullif(v_fx, 0)) > v_flag_usd
                union all
                select 'no_deposit' where not exists (select 1 from public.deposits d where d.user_id = w.user_id and d.status = 'completed')
                union all
                select 'site_address' where w.network is not null
                   and exists (select 1 from public.deposit_addresses da where lower(da.address) = lower(w.destination))
                union all
                select 'suspended' where p.status <> 'active') t) end
          ) as row,
          case when v_status in ('pending', 'review', 'approved') then extract(epoch from w.created_at)
               else -extract(epoch from w.created_at) end as sort
          from public.withdrawals w
          join public.profiles p on p.id = w.user_id
         where (case v_status
                  when 'all' then true
                  -- Waiting for the admin: USDT to approve, mobile money to pay by hand.
                  when 'review' then w.status = 'pending' and (w.crypto_state is null or w.crypto_state = 'review')
                  -- Approved USDT not paid yet (including any the server held or the chain refused).
                  when 'approved' then w.status = 'pending' and w.crypto_state in ('queued', 'sending', 'held', 'failed')
                  else w.status = v_status end)
           and (v_q is null
                or w.reference ilike '%' || v_q || '%' or w.destination like '%' || v_q || '%'
                or p.full_name ilike '%' || v_q || '%' or w.account_name ilike '%' || v_q || '%'
                or w.crypto_txid ilike '%' || v_q || '%'
                or p.phone like '%' || ltrim(regexp_replace(v_q, '\D', '', 'g'), '0') || '%' and regexp_replace(v_q, '\D', '', 'g') <> '')
         order by case when v_status in ('pending', 'review', 'approved') then w.created_at end asc, w.created_at desc
         limit least(greatest(coalesce(p_limit, 50), 1), 500)
      ) x), '[]'::jsonb);
end;
$$;

-- The admin dashboard, plus USDT items that need the admin (held or failed payouts, failed sweeps).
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

-- =============================================================================
-- Scheduler: every minute, if pg_cron and pg_net are available (Admin > Crypto wallets can
-- set it up later).
-- =============================================================================

do $$
begin
  create extension if not exists pg_net;
  create extension if not exists pg_cron;
  perform cron.schedule('xgame-crypto-tick', '* * * * *', 'select public.crypto_cron_call();');
exception when others then
  raise notice 'Scheduler not set up (%): use Admin > Crypto wallets, or call /api/crypto/tick every minute from elsewhere.', sqlerrm;
end $$;

-- =============================================================================
-- Privileges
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
         'tron_address_ok', 'usdt_contract', 'crypto_next_payout', 'crypto_hd_index', 'crypto_register_addresses',
         'crypto_scan_targets', 'crypto_user_targets', 'crypto_scanned', 'crypto_record_transfer', 'crypto_settle_address',
         'crypto_user_transfers', 'crypto_sweep_candidates', 'crypto_sweep_start', 'crypto_sweep_update',
         'crypto_sweeps_active', 'crypto_payout_due', 'crypto_payout_claim', 'crypto_payout_result',
         'crypto_payouts_sending', 'crypto_lease', 'crypto_release', 'crypto_check_keys', 'crypto_settings',
         'crypto_cron_call', 'admin_crypto_overview', 'admin_crypto_withdrawal', 'admin_crypto_schedule',
         'crypto_cutoffs', 'crypto_last_cutoff', 'admin_approve_withdrawals', 'admin_decline_withdrawals',
         'admin_withdrawal_stats')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Admin API (each function checks the admin role itself)
grant execute on function public.admin_crypto_overview() to authenticated;
grant execute on function public.admin_crypto_withdrawal(uuid, text) to authenticated;
grant execute on function public.admin_crypto_schedule() to authenticated;
grant execute on function public.admin_approve_withdrawals(uuid[]) to authenticated;
grant execute on function public.admin_decline_withdrawals(uuid[], text) to authenticated;
grant execute on function public.admin_withdrawal_stats() to authenticated;

-- Players read their own withdrawals without the payout internals: the signed transaction, why
-- one waits for an admin, errors and who reviewed it.
revoke select on table public.withdrawals from anon, authenticated;
grant select (id, reference, user_id, method, destination, account_name, amount, fee, net_amount, status, admin_note,
              payout_reference, created_at, updated_at, processed_at, network, crypto_amount, crypto_fee, crypto_state,
              crypto_txid, crypto_sent_at, crypto_approved_at)
  on table public.withdrawals to authenticated;

revoke all on table public.crypto_accounts, public.deposit_addresses, public.crypto_transfers, public.crypto_sweeps,
  public.crypto_jobs, public.crypto_payout_runs from anon, authenticated;
grant all on table public.crypto_accounts, public.deposit_addresses, public.crypto_transfers, public.crypto_sweeps,
  public.crypto_jobs, public.crypto_payout_runs to service_role;
grant usage, select on sequence public.crypto_hd_seq to service_role;
revoke all on sequence public.crypto_hd_seq from anon, authenticated;

notify pgrst, 'reload schema';
