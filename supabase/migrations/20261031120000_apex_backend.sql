-- =============================================================================
-- Apex backend
--
-- Accounts, wallet ledger, one-account-per-device locks, games, daily rewards,
-- referrals, staking pools, deposits and withdrawals.
--
-- Apply once: Supabase Dashboard -> SQL Editor -> paste this file -> Run
-- (or `supabase db push` with the Supabase CLI).
--
-- Conventions
--   * Money is Ghana cedis (GHS), numeric(14,2).
--   * Every balance change goes through public.wallet_apply(), which also
--     writes the ledger (public.wallet_transactions).
--   * Players never write tables directly. They call the functions granted to
--     `authenticated` at the bottom of this file; everything else is private.
--   * Functions raise short error codes (e.g. 'insufficient_funds') that the
--     app turns into friendly messages.
-- =============================================================================

set check_function_bodies = off;

create extension if not exists pgcrypto with schema extensions;

-- =============================================================================
-- Tables
-- =============================================================================

-- Settings ---------------------------------------------------------------------

create table public.app_settings (
  key text primary key,
  value jsonb not null,
  is_public boolean not null default false,
  description text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.app_settings (key, value, is_public, description) values
  ('fx_ghs_per_usd', '14.6', true,
    'Cedis per US dollar. Every USD figure in the app is converted with this rate.'),
  ('platform_timezone', '"Africa/Accra"', true,
    'Time zone for platform-wide "today" figures such as the top win of the day.'),
  ('check_in_rewards', '[1, 2, 3, 5, 8, 10, 20]', true,
    'GHS paid on day 1..7 of a daily check-in streak.'),
  ('referral_target', '10', true,
    'Qualified friends needed for one referral bonus.'),
  ('referral_bonus', '75', true,
    'GHS paid for every referral_target qualified friends.'),
  ('deposit_limits', '{"min": 10, "max": 20000}', true,
    'Mobile money deposit limits in GHS.'),
  ('crypto_deposit_min_usd', '10', true,
    'Smallest crypto deposit accepted, in USD.'),
  ('momo_accounts', '{"mtn": {"number": "", "name": ""}, "telecel": {"number": "", "name": ""}, "at": {"number": "", "name": ""}}', true,
    'Merchant numbers players send mobile money deposits to. A network with an empty number is shown as unavailable.'),
  ('crypto_addresses', '{"TRC20": "", "BEP20": "", "ERC20": "", "BTC": ""}', true,
    'Deposit address per network. A network with an empty address is shown as unavailable.'),
  ('withdraw_limits', '{"min": 20, "max": 20000, "fee_rate": 0.01}', true,
    'Withdrawal limits in GHS and the fee rate taken from each withdrawal.'),
  ('withdraw_requires_deposit', 'true', true,
    'Players need at least one completed deposit before they can withdraw.'),
  ('game_limits', '{"aviator": {"min": 1, "max": 1000}, "red_or_black": {"min": 1, "max": 5000}, "bottle_flip": {"min": 1, "max": 2000}}', true,
    'Stake limits per game in GHS.'),
  ('support_contacts', '{"whatsapp": "", "telegram": "", "live_chat_url": ""}', true,
    'Support channels on the Support screen: WhatsApp number in international format, Telegram username, live chat link. Empty = shown as coming soon.'),
  ('signup_max_per_ip_per_day', '3', false,
    'Most accounts that can be created from one IP address (IPv6: one /64) in 24 hours.');

-- Accounts ---------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null check (char_length(btrim(full_name)) between 2 and 60),
  phone text not null unique check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  timezone text not null default 'Africa/Accra',
  referral_code text not null unique,
  referred_by uuid references public.profiles (id) on delete set null,
  role text not null default 'player' check (role in ('player', 'admin')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  tier text not null default 'Bronze',
  created_at timestamptz not null default now()
);
create index profiles_referred_by_idx on public.profiles (referred_by);

create table public.wallets (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  balance numeric(14, 2) not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table public.wallet_transactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount numeric(14, 2) not null check (amount <> 0),
  balance_after numeric(14, 2) not null,
  kind text not null check (kind in (
    'deposit', 'withdrawal', 'withdrawal_refund', 'bet', 'bet_refund', 'win', 'check_in', 'task',
    'promo', 'referral_bonus', 'stake', 'stake_return', 'yield', 'adjustment')),
  reference text,
  note text,
  created_at timestamptz not null default now()
);
create index wallet_transactions_user_idx on public.wallet_transactions (user_id, created_at desc);
create index wallet_transactions_kind_idx on public.wallet_transactions (user_id, kind, created_at desc);

-- Device locks -----------------------------------------------------------------
-- A device is identified by:
--   did:<uuid>   a random id kept in a cookie, localStorage and IndexedDB
--   fp:<sha256>  a fingerprint of the browser + hardware (canvas, WebGL, audio,
--                fonts, screen, CPU, memory, time zone, languages, model, ...)
-- Each key belongs to exactly one account, forever. On top of that, the same
-- hardware fingerprint on the same network as another account is refused, and
-- one IP can only create a few accounts per day.

create table public.device_claims (
  key text primary key,
  -- null while a sign-up is in progress (reservation set) or after the owning
  -- account was deleted (the device stays locked).
  user_id uuid references public.profiles (id) on delete set null,
  reservation uuid,
  ip_key text,
  created_at timestamptz not null default now()
);
create index device_claims_user_idx on public.device_claims (user_id);
create index device_claims_reservation_idx on public.device_claims (reservation) where reservation is not null;

create table public.device_events (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles (id) on delete set null,
  event text not null check (event in ('signup', 'login', 'signup_blocked', 'login_blocked')),
  reason text,
  ip inet,
  ip_key text,
  user_agent text,
  device_ids text[] not null default '{}',
  fp_full text,
  fp_hardware text,
  components jsonb,
  created_at timestamptz not null default now()
);
create index device_events_hardware_idx on public.device_events (fp_hardware, ip_key);
create index device_events_ip_idx on public.device_events (ip_key, created_at desc);
create index device_events_user_idx on public.device_events (user_id, created_at desc);

-- A login session (Supabase auth session id) that passed the device check.
-- Money-moving functions refuse sessions that are not listed here.
create table public.verified_sessions (
  session_id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  verified_at timestamptz not null default now()
);
create index verified_sessions_user_idx on public.verified_sessions (user_id);

-- Free Money -------------------------------------------------------------------

create table public.check_ins (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  streak int not null check (streak > 0),
  reward numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

create table public.daily_tasks (
  id text primary key,
  title text not null,
  detail text not null,
  icon text not null default 'task_alt',
  reward numeric(14, 2) not null check (reward > 0),
  goal int not null check (goal > 0),
  metric text not null check (metric in (
    'aviator_bets', 'rb_rounds', 'rb_wins', 'bf_flips', 'bf_wins', 'deposits', 'phone_verified')),
  href text,
  -- false: shown locked ("Soon") because the feature behind it is not live yet.
  available boolean not null default true,
  active boolean not null default true,
  sort int not null default 0
);

insert into public.daily_tasks (id, title, detail, icon, reward, goal, metric, href, available, sort) values
  ('aviator', 'Place 3 bets on Aviator', 'Any stake, any cash-out', 'rocket_launch', 3, 3, 'aviator_bets', '/games/aviator', true, 1),
  ('rb-rounds', 'Play 5 Red or Black rounds', 'Predict the colour of the next card', 'playing_cards', 3, 5, 'rb_rounds', '/games/red-or-black', true, 2),
  ('rb-win', 'Win a Red or Black round', 'Call the right colour once', 'emoji_events', 2, 1, 'rb_wins', '/games/red-or-black', true, 3),
  ('verify', 'Verify your phone', 'Opens when SMS verification goes live', 'phonelink_ring', 5, 1, 'phone_verified', null, false, 4);

create table public.task_claims (
  user_id uuid not null references public.profiles (id) on delete cascade,
  task_id text not null references public.daily_tasks (id) on delete cascade,
  day date not null,
  reward numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, task_id, day)
);

-- Add codes with e.g.: insert into public.promo_codes (code, reward) values ('APEX10', 10);
create table public.promo_codes (
  code text primary key check (code = upper(code) and code ~ '^[A-Z0-9_-]{3,32}$'),
  reward numeric(14, 2) not null check (reward > 0),
  max_redemptions int check (max_redemptions is null or max_redemptions > 0),
  redemptions int not null default 0,
  starts_at timestamptz,
  expires_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.promo_redemptions (
  user_id uuid not null references public.profiles (id) on delete cascade,
  code text not null references public.promo_codes (code) on delete cascade,
  reward numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, code)
);

-- Referrals --------------------------------------------------------------------

create table public.referral_bonus_claims (
  user_id uuid not null references public.profiles (id) on delete cascade,
  milestone int not null check (milestone > 0),
  amount numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, milestone)
);

-- Games ------------------------------------------------------------------------

-- One row per Red or Black / Bottle Flip round. Aviator bets live in aviator_bets.
create table public.game_rounds (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null check (game in ('red_or_black', 'bottle_flip')),
  stake numeric(14, 2) not null check (stake > 0),
  payout numeric(14, 2) not null default 0,
  won boolean not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index game_rounds_user_idx on public.game_rounds (user_id, game, created_at desc);
create index game_rounds_wins_idx on public.game_rounds (created_at desc) where won;

create table public.game_stats (
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null,
  played int not null default 0,
  won int not null default 0,
  streak int not null default 0,
  best_streak int not null default 0,
  primary key (user_id, game)
);

-- Each player's Red or Black deck: 52 shuffled cards drawn in order, reshuffled when empty.
create table public.rb_decks (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  cards text[] not null,
  position int not null default 0
);

-- Aviator runs shared rounds: everyone sees the same plane and the same crash.
-- Rounds are created on demand: 5 s of betting, the flight, then a 3 s pause.
create table public.aviator_rounds (
  id bigint generated always as identity primary key,
  crash_point numeric(10, 2) not null check (crash_point >= 1),
  betting_opens_at timestamptz not null,
  flight_starts_at timestamptz not null,
  crash_at timestamptz not null,
  ends_at timestamptz not null,
  settled_at timestamptz,
  created_at timestamptz not null default now()
);
create index aviator_rounds_crash_idx on public.aviator_rounds (crash_at desc);
create index aviator_rounds_unsettled_idx on public.aviator_rounds (id) where settled_at is null;

create table public.aviator_bets (
  id bigint generated always as identity primary key,
  -- null while queued for the next round
  round_id bigint references public.aviator_rounds (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  slot smallint not null check (slot in (0, 1)),
  amount numeric(14, 2) not null check (amount > 0),
  auto_cashout numeric(10, 2) check (auto_cashout is null or auto_cashout >= 1.01),
  status text not null default 'placed' check (status in ('queued', 'placed', 'cashed', 'lost', 'cancelled')),
  cashout_multiplier numeric(10, 2),
  payout numeric(14, 2) not null default 0,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create unique index aviator_bets_live_slot_idx on public.aviator_bets (user_id, slot) where status in ('queued', 'placed');
create index aviator_bets_round_idx on public.aviator_bets (round_id);
create index aviator_bets_user_idx on public.aviator_bets (user_id, created_at desc);
create index aviator_bets_queued_idx on public.aviator_bets (created_at) where status = 'queued';
create index aviator_bets_cashed_idx on public.aviator_bets (settled_at desc) where status = 'cashed';

-- The lobby's game list. Only games that have a page in the app belong here
-- (slug = the URL segment, e.g. /games/aviator).
create table public.games (
  slug text primary key check (slug ~ '^[a-z0-9-]+$'),
  title text not null,
  studio text not null default 'Apex Originals',
  subtitle text not null default '',
  category text not null check (category in ('crash', 'cards', 'skill')),
  tag text not null default '',
  tag_style text not null default 'primary' check (tag_style in ('primary', 'secondary', 'tertiary')),
  active boolean not null default true,
  sort int not null default 0
);

insert into public.games (slug, title, studio, subtitle, category, tag, tag_style, sort) values
  ('aviator', 'Aviator', 'Apex Originals • Crash', 'Crash Multiplier', 'crash', 'Up to 1000x', 'primary', 1),
  ('red-or-black', 'Red or Black', 'Apex Originals • Cards', 'Instant Flip', 'cards', 'Double x2', 'secondary', 2),
  ('bottle-flip', 'Bottle Flip', 'Apex Originals • Skill', 'Physics Flip', 'skill', 'Skill Win x2', 'tertiary', 3);

create table public.favorite_games (
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null check (char_length(game) between 1 and 40),
  created_at timestamptz not null default now(),
  primary key (user_id, game)
);

-- Invest -----------------------------------------------------------------------

create table public.investment_pools (
  id text primary key,
  name text not null,
  blurb text not null default '',
  tag text not null default '',
  daily_rate numeric(8, 5) not null check (daily_rate > 0 and daily_rate < 1),
  term_days int not null check (term_days > 0),
  min_stake numeric(14, 2) not null check (min_stake > 0),
  max_stake numeric(14, 2) check (max_stake is null or max_stake > 0),
  -- Most GHS the pool takes across all active stakes.
  capacity numeric(16, 2) not null check (capacity > 0),
  -- true: yield compounds daily on the stake until it is harvested.
  compounding boolean not null default false,
  active boolean not null default true,
  sort int not null default 0
);

insert into public.investment_pools (id, name, blurb, tag, daily_rate, term_days, min_stake, capacity, compounding, sort) values
  ('starter', 'Starter Liquidity Pool', 'Capital returned at maturity', 'Low Risk', 0.012, 7, 150, 250000, false, 1),
  ('gaming-vault', 'Gaming Vault Staking', 'Daily auto-compound enabled', 'POPULAR', 0.018, 30, 750, 500000, true, 2),
  ('syndicate', 'Apex Syndicate', 'Highest daily rate, 60-day lock', 'VIP Tier', 0.024, 60, 3000, 1000000, false, 3);

create table public.investments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  pool_id text not null references public.investment_pools (id),
  amount numeric(14, 2) not null check (amount > 0),
  daily_rate numeric(8, 5) not null,
  term_days int not null,
  compounding boolean not null,
  started_at timestamptz not null default now(),
  matures_at timestamptz not null,
  last_harvest_at timestamptz not null default now(),
  harvested numeric(14, 2) not null default 0,
  status text not null default 'active' check (status in ('active', 'closed')),
  closed_at timestamptz
);
create index investments_user_idx on public.investments (user_id, status);
create index investments_pool_idx on public.investments (pool_id) where status = 'active';
create index investments_maturity_idx on public.investments (matures_at) where status = 'active';
create index investments_started_idx on public.investments (started_at desc);

-- Payments ---------------------------------------------------------------------
-- Deposits are confirmed by an admin (Admin screen, or set status = 'completed'
-- in the table editor): the trigger below credits the wallet exactly once.

create table public.deposits (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  user_id uuid not null references public.profiles (id) on delete cascade,
  method text not null check (method in ('mtn', 'telecel', 'at', 'crypto')),
  network text check (network in ('TRC20', 'BEP20', 'ERC20', 'BTC')),
  -- GHS credited to the wallet when completed
  amount numeric(14, 2) not null check (amount > 0),
  usd_amount numeric(14, 2),
  payer_phone text,
  pay_to text,
  -- MoMo transaction id or blockchain transaction hash, from the player
  tx_reference text,
  status text not null default 'awaiting_payment' check (status in (
    'awaiting_payment', 'pending', 'completed', 'rejected', 'cancelled')),
  admin_note text,
  reviewed_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((method = 'crypto') = (network is not null))
);
create index deposits_user_idx on public.deposits (user_id, created_at desc);
create index deposits_open_idx on public.deposits (created_at) where status in ('awaiting_payment', 'pending');
-- The same MoMo transaction / blockchain transaction can't be claimed twice.
create unique index deposits_tx_reference_idx on public.deposits (method, lower(tx_reference))
  where tx_reference is not null and status in ('pending', 'completed');

create table public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  user_id uuid not null references public.profiles (id) on delete cascade,
  method text not null check (method in ('mtn', 'telecel', 'at', 'usdt_trc20')),
  destination text not null,
  -- taken from the wallet when requested; refunded if rejected or cancelled
  amount numeric(14, 2) not null check (amount > 0),
  fee numeric(14, 2) not null default 0 check (fee >= 0),
  net_amount numeric(14, 2) not null check (net_amount > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'rejected', 'cancelled')),
  admin_note text,
  payout_reference text,
  reviewed_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz
);
create index withdrawals_user_idx on public.withdrawals (user_id, created_at desc);
create index withdrawals_open_idx on public.withdrawals (created_at) where status = 'pending';

-- =============================================================================
-- Row level security
-- RLS is on everywhere. Players can read a few of their own rows directly
-- (needed for live updates); all writes go through the functions below.
-- =============================================================================

alter table public.app_settings enable row level security;
alter table public.profiles enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.device_claims enable row level security;
alter table public.device_events enable row level security;
alter table public.verified_sessions enable row level security;
alter table public.check_ins enable row level security;
alter table public.daily_tasks enable row level security;
alter table public.task_claims enable row level security;
alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;
alter table public.referral_bonus_claims enable row level security;
alter table public.game_rounds enable row level security;
alter table public.game_stats enable row level security;
alter table public.rb_decks enable row level security;
alter table public.aviator_rounds enable row level security;
alter table public.aviator_bets enable row level security;
alter table public.games enable row level security;
alter table public.favorite_games enable row level security;
alter table public.investment_pools enable row level security;
alter table public.investments enable row level security;
alter table public.deposits enable row level security;
alter table public.withdrawals enable row level security;

create policy "Players read their own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "Players read their own wallet" on public.wallets
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players read their own transactions" on public.wallet_transactions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players read their own deposits" on public.deposits
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players read their own withdrawals" on public.withdrawals
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players read their own investments" on public.investments
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players read their own favorites" on public.favorite_games
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Players add their own favorites" on public.favorite_games
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Players remove their own favorites" on public.favorite_games
  for delete to authenticated using (user_id = (select auth.uid()));

-- =============================================================================
-- Helpers (private)
-- =============================================================================

create function public.setting(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select value from public.app_settings where key = p_key
$$;

create function public.setting_num(p_key text, p_default numeric) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::numeric from public.app_settings where key = p_key), p_default)
$$;

create function public.epoch_ms(p_at timestamptz) returns bigint
language sql immutable set search_path = '' as $$
  select (extract(epoch from p_at) * 1000)::bigint
$$;

-- Uniform double in [0, 1) from 53 cryptographically random bits.
create function public.secure_random() returns double precision
language sql volatile set search_path = '' as $$
  select (('x' || encode(extensions.gen_random_bytes(7), 'hex'))::bit(56)::bigint >> 3)::double precision
         / 9007199254740992.0
$$;

-- Random code from an alphabet without look-alike characters (no 0/O, 1/I).
create function public.random_code(p_length int) returns text
language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(r.bytes, i) % 32 + 1, 1), '' order by i)
  from (select extensions.gen_random_bytes(p_length) as bytes) as r, generate_series(0, p_length - 1) as i
$$;

create function public.new_reference(p_prefix text) returns text
language sql volatile set search_path = '' as $$
  select p_prefix || '-' || public.random_code(8)
$$;

-- "Kwame Mensah" -> "Kwame M."
create function public.mask_name(p_full_name text) returns text
language sql immutable set search_path = '' as $$
  select case
    when array_length(s.parts, 1) > 1
      then s.parts[1] || ' ' || upper(left(s.parts[array_length(s.parts, 1)], 1)) || '.'
    else s.parts[1]
  end
  from (select regexp_split_to_array(btrim(p_full_name), '\s+') as parts) as s
$$;

-- "Kwame Mensah", "+233241234567" -> "k***7"
create function public.mask_handle(p_full_name text, p_phone text) returns text
language sql immutable set search_path = '' as $$
  select lower(left(btrim(p_full_name), 1)) || '***' || right(p_phone, 1)
$$;

create function public.local_day_start(p_tz text) returns timestamptz
language sql stable set search_path = '' as $$
  select date_trunc('day', now() at time zone p_tz) at time zone p_tz
$$;

create function public.local_today(p_tz text) returns date
language sql stable set search_path = '' as $$
  select (now() at time zone p_tz)::date
$$;

-- IPv4: the address. IPv6: its /64 network (one subscriber line).
create function public.ip_key(p_ip inet) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_ip is null then null
    when family(p_ip) = 4 then host(p_ip)
    else network(set_masklen(p_ip, 64))::text
  end
$$;

create function public.safe_inet(p_ip text) returns inet
language plpgsql immutable set search_path = '' as $$
begin
  return nullif(btrim(p_ip), '')::inet;
exception when others then
  return null;
end;
$$;

-- Device keys for a set of device ids and a full fingerprint, sorted.
create function public.device_keys(p_device_ids text[], p_fp_full text) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(k order by k), '{}')
  from (
    select distinct 'did:' || lower(d) as k
      from unnest(coalesce(p_device_ids, '{}')) as d
     where d ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    union
    select 'fp:' || p_fp_full where p_fp_full ~ '^[0-9a-f]{64}$'
  ) as keys
$$;

-- Applies a signed amount to a wallet and writes the ledger. Returns the new balance.
create function public.wallet_apply(
  p_user uuid, p_amount numeric, p_kind text, p_reference text default null, p_note text default null
) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_balance numeric(14, 2);
begin
  if v_amount is null or v_amount = 0 then
    select balance into v_balance from public.wallets where user_id = p_user;
    return v_balance;
  end if;
  update public.wallets
     set balance = balance + v_amount, updated_at = now()
   where user_id = p_user and balance + v_amount >= 0
  returning balance into v_balance;
  if not found then
    if exists (select 1 from public.wallets where user_id = p_user) then
      raise exception 'insufficient_funds';
    end if;
    raise exception 'wallet_missing';
  end if;
  insert into public.wallet_transactions (user_id, amount, balance_after, kind, reference, note)
  values (p_user, v_amount, v_balance, p_kind, p_reference, p_note);
  return v_balance;
end;
$$;

create function public.balance_of(p_user uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select balance from public.wallets where user_id = p_user
$$;

create function public.session_verified(p_user uuid, p_session uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.verified_sessions where session_id = p_session and user_id = p_user)
$$;

-- Signed-in player with an active profile (reads).
create function public.require_profile() returns uuid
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
  return v_uid;
end;
$$;

-- Signed-in player whose session passed the device check (anything that moves money).
create function public.require_player() returns uuid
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

create function public.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
begin
  if not exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    raise exception 'forbidden';
  end if;
  return v_uid;
end;
$$;

-- =============================================================================
-- Account
-- =============================================================================

create function public.me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_result jsonb;
begin
  if v_uid is null then
    return null;
  end if;
  select jsonb_build_object(
      'id', p.id,
      'full_name', p.full_name,
      'phone', p.phone,
      'country_code', p.country_code,
      'timezone', p.timezone,
      'referral_code', p.referral_code,
      'role', p.role,
      'status', p.status,
      'tier', p.tier,
      'created_at', p.created_at,
      'balance', coalesce(w.balance, 0),
      'session_verified', v_session is not null and public.session_verified(p.id, v_session))
    into v_result
    from public.profiles p
    left join public.wallets w on w.user_id = p.id
   where p.id = v_uid;
  return v_result;
end;
$$;

create function public.get_public_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.app_settings where is_public
$$;

-- Sign-up step 1 (server only): checks the device and network and reserves
-- the device keys so two sign-ups can't race each other.
create function public.device_reserve_signup(
  p_device_ids text[], p_fp_full text, p_fp_hardware text, p_ip text, p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_keys text[] := public.device_keys(p_device_ids, p_fp_full);
  v_ip inet := public.safe_inet(p_ip);
  v_ip_key text := public.ip_key(public.safe_inet(p_ip));
  v_limit int := public.setting_num('signup_max_per_ip_per_day', 3)::int;
  v_reservation uuid := gen_random_uuid();
  v_reason text;
  v_key text;
begin
  if p_fp_full is null or p_fp_full !~ '^[0-9a-f]{64}$' then
    v_reason := 'device_unidentified';
  end if;

  -- Serialize sign-ups that share a device key or a network (keys are sorted,
  -- the network lock comes last, so this can't deadlock).
  foreach v_key in array v_keys loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;
  if v_ip_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('ip:' || v_ip_key, 0));
  end if;

  -- Forget sign-ups that never finished.
  delete from public.device_claims
   where user_id is null and reservation is not null and created_at < now() - interval '15 minutes';

  if v_reason is null and exists (select 1 from public.device_claims where key = any (v_keys)) then
    v_reason := 'device_taken';
  end if;

  if v_reason is null and p_fp_hardware ~ '^[0-9a-f]{64}$' and v_ip_key is not null and exists (
    select 1 from public.device_events e
     where e.fp_hardware = p_fp_hardware and e.ip_key = v_ip_key
       and e.user_id is not null and e.event in ('signup', 'login')
  ) then
    v_reason := 'device_taken';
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
  select k, v_reservation, v_ip_key from unnest(v_keys) as k;

  return jsonb_build_object('ok', true, 'reservation', v_reservation);
end;
$$;

-- Sign-up step 2 (server only), after the auth user exists: profile, wallet,
-- referral link, and the reserved device keys now belong to the account.
create function public.complete_signup(
  p_user uuid, p_reservation uuid, p_full_name text, p_phone text, p_country text, p_timezone text,
  p_referral_code text, p_device_ids text[], p_fp_full text, p_fp_hardware text, p_ip text,
  p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ip inet := public.safe_inet(p_ip);
  v_country text := upper(btrim(p_country));
  v_tz text := 'Africa/Accra';
  v_referrer uuid;
  v_code text;
begin
  if p_timezone is not null and exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    v_tz := p_timezone;
  end if;
  if nullif(btrim(p_referral_code), '') is not null then
    select id into v_referrer from public.profiles where referral_code = upper(btrim(p_referral_code));
  end if;
  loop
    v_code := 'APEX-' || v_country || '-' || public.random_code(4);
    exit when not exists (select 1 from public.profiles where referral_code = v_code);
  end loop;

  insert into public.profiles (id, full_name, phone, country_code, timezone, referral_code, referred_by)
  values (p_user, btrim(regexp_replace(p_full_name, '\s+', ' ', 'g')), p_phone, v_country, v_tz, v_code, v_referrer);
  insert into public.wallets (user_id) values (p_user);

  update public.device_claims
     set user_id = p_user, reservation = null, ip_key = null
   where reservation = p_reservation and user_id is null;
  if not found then
    raise exception 'reservation_expired';
  end if;

  insert into public.device_events (user_id, event, ip, ip_key, user_agent, device_ids, fp_full, fp_hardware, components)
  values (p_user, 'signup', v_ip, public.ip_key(v_ip), left(p_user_agent, 512), coalesce(p_device_ids, '{}'),
          p_fp_full, p_fp_hardware, p_components);

  return jsonb_build_object('ok', true, 'referral_code', v_code, 'referred', v_referrer is not null);
end;
$$;

-- Undo a reservation when creating the auth user failed (server only).
create function public.device_release(p_reservation uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.device_claims where reservation = p_reservation and user_id is null
$$;

-- Every login (server only): the device must not belong to another account.
-- Marks the session as verified and binds any new device keys to this account.
create function public.device_verify_session(
  p_user uuid, p_session uuid, p_device_ids text[], p_fp_full text, p_fp_hardware text,
  p_ip text, p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_keys text[] := public.device_keys(p_device_ids, p_fp_full);
  v_ip inet := public.safe_inet(p_ip);
  v_ip_key text := public.ip_key(public.safe_inet(p_ip));
  v_status text;
  v_reason text;
  v_device_id text;
  v_key text;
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

  if array_length(v_keys, 1) is null then
    v_reason := 'device_unidentified';
  end if;

  foreach v_key in array v_keys loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;

  if v_reason is null and exists (
    select 1 from public.device_claims c where c.key = any (v_keys) and c.user_id is distinct from p_user
  ) then
    v_reason := 'device_taken';
  end if;

  -- Same hardware on the same network as another account in the last 30 days
  -- (e.g. a second browser on a phone that already has an account).
  if v_reason is null and p_fp_hardware ~ '^[0-9a-f]{64}$' and v_ip_key is not null and exists (
    select 1 from public.device_events e
     where e.fp_hardware = p_fp_hardware and e.ip_key = v_ip_key
       and e.user_id is not null and e.user_id <> p_user
       and e.event in ('signup', 'login') and e.created_at > now() - interval '30 days'
  ) then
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

  insert into public.verified_sessions (session_id, user_id)
  values (p_session, p_user)
  on conflict (session_id) do update set user_id = excluded.user_id, verified_at = now();

  -- Old verifications are re-checked automatically by the app.
  delete from public.verified_sessions where user_id = p_user and verified_at < now() - interval '90 days';

  insert into public.device_events (user_id, event, ip, ip_key, user_agent, device_ids, fp_full, fp_hardware, components)
  values (p_user, 'login', v_ip, v_ip_key, left(p_user_agent, 512), coalesce(p_device_ids, '{}'),
          p_fp_full, p_fp_hardware, p_components);

  select substr(c.key, 5) into v_device_id
    from public.device_claims c
   where c.user_id = p_user and c.key = any (v_keys) and c.key like 'did:%'
   order by c.created_at, c.key
   limit 1;

  return jsonb_build_object('ok', true, 'device_id', v_device_id);
end;
$$;

-- =============================================================================
-- Free Money: daily check-in, daily tasks, promo codes
-- =============================================================================

create function public.task_progress(p_user uuid, p_metric text, p_since timestamptz) returns int
language sql stable security definer set search_path = '' as $$
  select (case p_metric
    when 'aviator_bets' then (select count(*) from public.aviator_bets
                               where user_id = p_user and created_at >= p_since and status <> 'cancelled')
    when 'rb_rounds' then (select count(*) from public.game_rounds
                            where user_id = p_user and game = 'red_or_black' and created_at >= p_since)
    when 'rb_wins' then (select count(*) from public.game_rounds
                          where user_id = p_user and game = 'red_or_black' and won and created_at >= p_since)
    when 'bf_flips' then (select count(*) from public.game_rounds
                           where user_id = p_user and game = 'bottle_flip' and created_at >= p_since)
    when 'bf_wins' then (select count(*) from public.game_rounds
                          where user_id = p_user and game = 'bottle_flip' and won and created_at >= p_since)
    when 'deposits' then (select count(*) from public.deposits
                           where user_id = p_user and status = 'completed' and completed_at >= p_since)
    else 0
  end)::int
$$;

create function public.rewards_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_tz text;
  v_today date;
  v_since timestamptz;
  v_last public.check_ins;
  v_streak int := 0;
  v_claimed_today boolean := false;
  v_tasks jsonb;
  v_codes int;
  v_earned numeric;
begin
  select timezone into v_tz from public.profiles where id = v_uid;
  v_today := public.local_today(v_tz);
  v_since := public.local_day_start(v_tz);

  select * into v_last from public.check_ins where user_id = v_uid order by day desc limit 1;
  if found then
    if v_last.day = v_today then
      v_streak := v_last.streak;
      v_claimed_today := true;
    elsif v_last.day = v_today - 1 then
      v_streak := v_last.streak;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id,
      'title', t.title,
      'detail', t.detail,
      'icon', t.icon,
      'reward', t.reward,
      'goal', t.goal,
      'href', t.href,
      'available', t.available,
      'progress', case when t.available then public.task_progress(v_uid, t.metric, v_since) else 0 end,
      'claimed', exists (select 1 from public.task_claims c
                          where c.user_id = v_uid and c.task_id = t.id and c.day = v_today)
    ) order by t.sort, t.id), '[]'::jsonb)
    into v_tasks
    from public.daily_tasks t
   where t.active;

  select count(*) into v_codes from public.promo_redemptions where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_earned
    from public.wallet_transactions
   where user_id = v_uid and kind in ('check_in', 'task') and created_at >= v_since;

  return jsonb_build_object(
    'today', v_today,
    'check_in', jsonb_build_object(
      'streak', v_streak,
      'claimed_today', v_claimed_today,
      'rewards', coalesce(public.setting('check_in_rewards'), '[]'::jsonb)),
    'tasks', v_tasks,
    'codes_used', v_codes,
    'earned_today', v_earned);
end;
$$;

create function public.claim_check_in() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_rewards jsonb := coalesce(public.setting('check_in_rewards'), '[]'::jsonb);
  v_days int := jsonb_array_length(coalesce(public.setting('check_in_rewards'), '[]'::jsonb));
  v_tz text;
  v_today date;
  v_previous int;
  v_streak int;
  v_reward numeric(14, 2);
  v_balance numeric;
begin
  if v_days = 0 then
    raise exception 'check_in_unavailable';
  end if;
  select timezone into v_tz from public.profiles where id = v_uid;
  v_today := public.local_today(v_tz);
  select streak into v_previous from public.check_ins where user_id = v_uid and day = v_today - 1;
  v_streak := coalesce(v_previous, 0) + 1;
  v_reward := (v_rewards ->> ((v_streak - 1) % v_days))::numeric;

  insert into public.check_ins (user_id, day, streak, reward)
  values (v_uid, v_today, v_streak, v_reward)
  on conflict do nothing;
  if not found then
    raise exception 'already_claimed';
  end if;

  v_balance := public.wallet_apply(v_uid, v_reward, 'check_in', 'Day ' || ((v_streak - 1) % v_days + 1));
  return jsonb_build_object(
    'day', (v_streak - 1) % v_days + 1, 'streak', v_streak, 'reward', v_reward, 'balance', v_balance);
end;
$$;

create function public.claim_task(p_task text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_tz text;
  v_task public.daily_tasks;
  v_balance numeric;
begin
  select timezone into v_tz from public.profiles where id = v_uid;
  select * into v_task from public.daily_tasks where id = p_task and active;
  if not found then
    raise exception 'task_not_found';
  end if;
  if not v_task.available then
    raise exception 'task_locked';
  end if;
  if public.task_progress(v_uid, v_task.metric, public.local_day_start(v_tz)) < v_task.goal then
    raise exception 'task_incomplete';
  end if;

  insert into public.task_claims (user_id, task_id, day, reward)
  values (v_uid, v_task.id, public.local_today(v_tz), v_task.reward)
  on conflict do nothing;
  if not found then
    raise exception 'already_claimed';
  end if;

  v_balance := public.wallet_apply(v_uid, v_task.reward, 'task', v_task.id);
  return jsonb_build_object('task', v_task.id, 'reward', v_task.reward, 'balance', v_balance);
end;
$$;

create function public.redeem_promo(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_promo public.promo_codes;
  v_balance numeric;
begin
  select * into v_promo from public.promo_codes where code = v_code for update;
  if not found or not v_promo.active or (v_promo.starts_at is not null and v_promo.starts_at > now()) then
    raise exception 'invalid_code';
  end if;
  if v_promo.expires_at is not null and v_promo.expires_at <= now() then
    raise exception 'code_expired';
  end if;
  if v_promo.max_redemptions is not null and v_promo.redemptions >= v_promo.max_redemptions then
    raise exception 'code_exhausted';
  end if;

  insert into public.promo_redemptions (user_id, code, reward)
  values (v_uid, v_promo.code, v_promo.reward)
  on conflict do nothing;
  if not found then
    raise exception 'code_used';
  end if;
  update public.promo_codes set redemptions = redemptions + 1 where code = v_promo.code;

  v_balance := public.wallet_apply(v_uid, v_promo.reward, 'promo', v_promo.code);
  return jsonb_build_object('code', v_promo.code, 'reward', v_promo.reward, 'balance', v_balance);
end;
$$;

-- =============================================================================
-- My Team (referrals)
-- A referred friend qualifies once they have a completed deposit and have
-- played at least one round, and their account is active.
-- =============================================================================

create function public.referral_qualified_count(p_user uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int
    from public.profiles p
   where p.referred_by = p_user
     and p.status = 'active'
     and exists (select 1 from public.deposits d where d.user_id = p.id and d.status = 'completed')
     and (exists (select 1 from public.game_rounds g where g.user_id = p.id)
          or exists (select 1 from public.aviator_bets b where b.user_id = p.id and b.status in ('cashed', 'lost')))
$$;

create function public.team_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_target int := greatest(1, public.setting_num('referral_target', 10)::int);
  v_bonus numeric := public.setting_num('referral_bonus', 75);
  v_code text;
  v_members jsonb;
  v_invited int;
  v_qualified int;
  v_active int;
  v_claimed int;
  v_earned numeric;
begin
  select referral_code into v_code from public.profiles where id = v_uid;

  with m as (
    select p.id, p.full_name, p.country_code, p.created_at, p.status,
           exists (select 1 from public.deposits d where d.user_id = p.id and d.status = 'completed') as deposited,
           (exists (select 1 from public.game_rounds g where g.user_id = p.id)
            or exists (select 1 from public.aviator_bets b
                        where b.user_id = p.id and b.status in ('cashed', 'lost'))) as played,
           greatest(
             (select max(g.created_at) from public.game_rounds g where g.user_id = p.id),
             (select max(b.created_at) from public.aviator_bets b
               where b.user_id = p.id and b.status <> 'cancelled')) as last_played
      from public.profiles p
     where p.referred_by = v_uid
  )
  select coalesce(jsonb_agg(jsonb_build_object(
             'name', public.mask_name(m.full_name),
             'country_code', m.country_code,
             'joined_at', m.created_at,
             'deposited', m.deposited,
             'played', m.played,
             'qualified', m.status = 'active' and m.deposited and m.played,
             'active_today', coalesce(m.last_played > now() - interval '24 hours', false)
           ) order by m.created_at desc), '[]'::jsonb),
         count(*),
         count(*) filter (where m.status = 'active' and m.deposited and m.played),
         count(*) filter (where m.last_played > now() - interval '24 hours')
    into v_members, v_invited, v_qualified, v_active
    from m;

  select count(*) into v_claimed from public.referral_bonus_claims where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_earned
    from public.wallet_transactions where user_id = v_uid and kind = 'referral_bonus';

  return jsonb_build_object(
    'referral_code', v_code,
    'target', v_target,
    'bonus', v_bonus,
    'invited', v_invited,
    'qualified', v_qualified,
    'active_today', v_active,
    'claimed', v_claimed,
    'claimable', greatest(0, v_qualified / v_target - v_claimed),
    'progress', least(v_target, greatest(0, v_qualified - v_claimed * v_target)),
    'earned', v_earned,
    'members', v_members);
end;
$$;

create function public.claim_referral_bonus() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_target int := greatest(1, public.setting_num('referral_target', 10)::int);
  v_bonus numeric(14, 2) := public.setting_num('referral_bonus', 75);
  v_claimed int;
  v_balance numeric;
begin
  -- One claim at a time per player.
  perform 1 from public.profiles where id = v_uid for update;
  select count(*) into v_claimed from public.referral_bonus_claims where user_id = v_uid;
  if public.referral_qualified_count(v_uid) / v_target <= v_claimed then
    raise exception 'not_eligible';
  end if;
  insert into public.referral_bonus_claims (user_id, milestone, amount) values (v_uid, v_claimed + 1, v_bonus);
  v_balance := public.wallet_apply(v_uid, v_bonus, 'referral_bonus', 'Milestone ' || (v_claimed + 1));
  return jsonb_build_object('amount', v_bonus, 'milestone', v_claimed + 1, 'balance', v_balance);
end;
$$;

-- =============================================================================
-- Deposits and withdrawals
-- =============================================================================

-- Mobile money: creates a request with the merchant number to pay; the player
-- then submits the MoMo transaction id. Crypto: the player sends first, then
-- submits the USD value and the transaction hash.
create function public.create_deposit(
  p_method text, p_amount numeric, p_payer_phone text default null, p_network text default null,
  p_tx_reference text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_limits jsonb := coalesce(public.setting('deposit_limits'), '{}'::jsonb);
  v_fx numeric := public.setting_num('fx_ghs_per_usd', 14.6);
  v_pay_to text;
  v_open int;
  v_row public.deposits;
begin
  if p_method in ('mtn', 'telecel', 'at') then
    if v_amount is null or v_amount < coalesce((v_limits ->> 'min')::numeric, 1)
       or v_amount > coalesce((v_limits ->> 'max')::numeric, 1000000) then
      raise exception 'amount_out_of_range';
    end if;
    if p_payer_phone is null or p_payer_phone !~ '^\+?[0-9]{9,15}$' then
      raise exception 'invalid_phone';
    end if;
    v_pay_to := nullif(btrim(public.setting('momo_accounts') #>> array[p_method, 'number']), '');
    if v_pay_to is null then
      raise exception 'method_unavailable';
    end if;
    select count(*) into v_open from public.deposits where user_id = v_uid and status = 'awaiting_payment';
    if v_open >= 3 then
      raise exception 'too_many_open_deposits';
    end if;
    insert into public.deposits (reference, user_id, method, amount, payer_phone, pay_to, status)
    values (public.new_reference('DEP'), v_uid, p_method, v_amount, p_payer_phone, v_pay_to, 'awaiting_payment')
    returning * into v_row;
  elsif p_method = 'crypto' then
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

create function public.submit_deposit_reference(p_deposit uuid, p_tx_reference text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_row public.deposits;
begin
  if p_tx_reference is null or char_length(btrim(p_tx_reference)) < 4 or char_length(btrim(p_tx_reference)) > 120 then
    raise exception 'invalid_reference';
  end if;
  update public.deposits
     set tx_reference = btrim(p_tx_reference), status = 'pending'
   where id = p_deposit and user_id = v_uid and status = 'awaiting_payment'
  returning * into v_row;
  if not found then
    raise exception 'deposit_not_open';
  end if;
  return to_jsonb(v_row);
exception when unique_violation then
  raise exception 'reference_used';
end;
$$;

create function public.cancel_deposit(p_deposit uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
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

-- Credits the wallet when a deposit becomes 'completed' (from any path) and
-- keeps finished deposits from changing.
create function public.deposits_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if old.status in ('completed', 'rejected', 'cancelled')
       and (new.status is distinct from old.status or new.amount is distinct from old.amount) then
      raise exception 'deposit_finalized';
    end if;
    new.updated_at := now();
  end if;
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    new.completed_at := now();
    perform public.wallet_apply(new.user_id, new.amount, 'deposit', new.reference);
  end if;
  return new;
end;
$$;

create trigger deposits_guard
before insert or update on public.deposits
for each row execute function public.deposits_guard();

create function public.request_withdrawal(p_method text, p_destination text, p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_limits jsonb := coalesce(public.setting('withdraw_limits'), '{}'::jsonb);
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_fee numeric(14, 2);
  v_destination text := regexp_replace(btrim(coalesce(p_destination, '')), '\s+', '', 'g');
  v_reference text := public.new_reference('WDR');
  v_balance numeric;
  v_row public.withdrawals;
begin
  if p_method in ('mtn', 'telecel', 'at') then
    if v_destination !~ '^(0[0-9]{9}|\+?233[0-9]{9})$' then
      raise exception 'invalid_destination';
    end if;
  elsif p_method = 'usdt_trc20' then
    if v_destination !~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then
      raise exception 'invalid_destination';
    end if;
  else
    raise exception 'invalid_method';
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

  v_fee := round(v_amount * coalesce((v_limits ->> 'fee_rate')::numeric, 0), 2);
  v_balance := public.wallet_apply(v_uid, -v_amount, 'withdrawal', v_reference);
  insert into public.withdrawals (reference, user_id, method, destination, amount, fee, net_amount)
  values (v_reference, v_uid, p_method, v_destination, v_amount, v_fee, v_amount - v_fee)
  returning * into v_row;
  return to_jsonb(v_row) || jsonb_build_object('balance', v_balance);
end;
$$;

create function public.cancel_withdrawal(p_withdrawal uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_row public.withdrawals;
begin
  update public.withdrawals set status = 'cancelled'
   where id = p_withdrawal and user_id = v_uid and status = 'pending'
  returning * into v_row;
  if not found then
    raise exception 'withdrawal_not_pending';
  end if;
  return to_jsonb(v_row) || jsonb_build_object('balance', public.balance_of(v_uid));
end;
$$;

-- Refunds rejected / cancelled withdrawals and keeps finished ones from changing.
create function public.withdrawals_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'pending'
     and (new.status is distinct from old.status or new.amount is distinct from old.amount) then
    raise exception 'withdrawal_finalized';
  end if;
  if old.status = 'pending' and new.status in ('rejected', 'cancelled') then
    perform public.wallet_apply(new.user_id, new.amount, 'withdrawal_refund', new.reference);
    new.processed_at := now();
  elsif old.status = 'pending' and new.status = 'paid' then
    new.processed_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger withdrawals_guard
before update on public.withdrawals
for each row execute function public.withdrawals_guard();

-- =============================================================================
-- Games
-- =============================================================================

create function public.check_stake(p_game text, p_stake numeric) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare
  v_stake numeric(14, 2) := round(p_stake, 2);
  v_limits jsonb := public.setting('game_limits') -> p_game;
begin
  if v_stake is null or v_stake <= 0
     or v_stake < coalesce((v_limits ->> 'min')::numeric, 1)
     or v_stake > coalesce((v_limits ->> 'max')::numeric, 1000) then
    raise exception 'stake_out_of_range';
  end if;
  return v_stake;
end;
$$;

create function public.game_stats_json(p_user uuid, p_game text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('played', played, 'won', won, 'streak', streak, 'best', best_streak)
       from public.game_stats where user_id = p_user and game = p_game),
    jsonb_build_object('played', 0, 'won', 0, 'streak', 0, 'best', 0))
$$;

create function public.record_game_stats(p_user uuid, p_game text, p_won boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_stats public.game_stats;
begin
  insert into public.game_stats as s (user_id, game, played, won, streak, best_streak)
  values (p_user, p_game, 1, p_won::int, p_won::int, p_won::int)
  on conflict (user_id, game) do update set
    played = s.played + 1,
    won = s.won + p_won::int,
    streak = case when p_won then s.streak + 1 else 0 end,
    best_streak = greatest(s.best_streak, case when p_won then s.streak + 1 else 0 end)
  returning * into v_stats;
  return jsonb_build_object(
    'played', v_stats.played, 'won', v_stats.won, 'streak', v_stats.streak, 'best', v_stats.best_streak);
end;
$$;

-- Red or Black -----------------------------------------------------------------

-- Cards are rank + suit letter: 'AH', '10S', 'QD', ...
create function public.shuffled_deck() returns text[]
language sql volatile set search_path = '' as $$
  select array_agg(r || s order by public.secure_random())
  from unnest(array['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) as r,
       unnest(array['H', 'D', 'C', 'S']) as s
$$;

create function public.rb_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_left int;
  v_recent jsonb;
begin
  select 52 - position into v_left from public.rb_decks where user_id = v_uid;
  select coalesce(jsonb_agg(c.card order by c.id desc), '[]'::jsonb) into v_recent
    from (select id, detail ->> 'card' as card from public.game_rounds
           where user_id = v_uid and game = 'red_or_black' order by id desc limit 16) as c;
  return jsonb_build_object(
    'deck_left', coalesce(v_left, 52),
    'recent', v_recent,
    'stats', public.game_stats_json(v_uid, 'red_or_black'));
end;
$$;

create function public.rb_play(p_stake numeric, p_pick text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_stake numeric(14, 2);
  v_deck public.rb_decks;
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

  if not exists (select 1 from public.rb_decks where user_id = v_uid) then
    insert into public.rb_decks (user_id, cards, position)
    values (v_uid, public.shuffled_deck(), 0)
    on conflict (user_id) do nothing;
  end if;
  select * into v_deck from public.rb_decks where user_id = v_uid for update;
  if v_deck.position >= coalesce(array_length(v_deck.cards, 1), 0) then
    update public.rb_decks set cards = public.shuffled_deck(), position = 0
     where user_id = v_uid
    returning * into v_deck;
  end if;
  v_card := v_deck.cards[v_deck.position + 1];
  update public.rb_decks set position = position + 1 where user_id = v_uid;

  v_color := case when right(v_card, 1) in ('H', 'D') then 'red' else 'black' end;
  v_won := v_color = p_pick;
  if v_won then
    v_payout := v_stake * 2;
    v_balance := public.wallet_apply(v_uid, v_payout, 'win', 'red_or_black');
  end if;

  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (v_uid, 'red_or_black', v_stake, v_payout, v_won, jsonb_build_object('card', v_card, 'pick', p_pick));
  v_stats := public.record_game_stats(v_uid, 'red_or_black', v_won);

  return jsonb_build_object(
    'card', v_card, 'color', v_color, 'won', v_won, 'stake', v_stake, 'payout', v_payout,
    'balance', v_balance, 'deck_left', 52 - (v_deck.position + 1), 'stats', v_stats);
end;
$$;

-- Bottle Flip ------------------------------------------------------------------
-- The app server re-runs the flip physics from the player's swipe and calls
-- this with the outcome (server only).

create function public.bottle_flip_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
begin
  return jsonb_build_object('stats', public.game_stats_json(v_uid, 'bottle_flip'));
end;
$$;

create function public.bottle_flip_settle(
  p_user uuid, p_session uuid, p_stake numeric, p_won boolean, p_detail jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_stake numeric(14, 2);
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
  if p_won then
    v_payout := v_stake * 2;
    v_balance := public.wallet_apply(p_user, v_payout, 'win', 'bottle_flip');
  end if;
  insert into public.game_rounds (user_id, game, stake, payout, won, detail)
  values (p_user, 'bottle_flip', v_stake, v_payout, p_won, coalesce(p_detail, '{}'::jsonb));
  v_stats := public.record_game_stats(p_user, 'bottle_flip', p_won);
  return jsonb_build_object(
    'won', p_won, 'stake', v_stake, 'payout', v_payout, 'balance', v_balance, 'stats', v_stats);
end;
$$;

-- Aviator ----------------------------------------------------------------------
-- The multiplier grows as e^(0.09 t), t in seconds (2x after ~7.7 s).
-- Crash points: 0.99 / (1 - u) rounded down to cents (P(crash >= x) ~ 0.99 / x), capped at 1000x:
-- about 2% of rounds end at 1.00x and the house edge is roughly 1-2% depending on the target.

create function public.aviator_multiplier(p_flight_start timestamptz, p_at timestamptz) returns numeric
language sql immutable set search_path = '' as $$
  select (floor(exp(0.09 * greatest(0, extract(epoch from (p_at - p_flight_start)))::double precision) * 100) / 100)::numeric(10, 2)
$$;

create function public.aviator_crash_point() returns numeric
language sql volatile set search_path = '' as $$
  select greatest(1.00, least(1000.00, floor((0.99 / (1 - public.secure_random())) * 100) / 100))::numeric(10, 2)
$$;

-- Pays a placed bet at a multiplier, once.
create function public.aviator_pay(p_bet public.aviator_bets, p_multiplier numeric) returns public.aviator_bets
language plpgsql security definer set search_path = '' as $$
declare
  v_bet public.aviator_bets;
  v_payout numeric(14, 2) := round(p_bet.amount * p_multiplier, 2);
begin
  update public.aviator_bets
     set status = 'cashed', cashout_multiplier = p_multiplier, payout = v_payout, settled_at = now()
   where id = p_bet.id and status = 'placed'
  returning * into v_bet;
  if found then
    perform public.wallet_apply(v_bet.user_id, v_payout, 'win', 'aviator #' || v_bet.round_id);
  end if;
  return v_bet;
end;
$$;

-- In flight: pays auto cash-outs the multiplier has passed.
-- After the crash: auto cash-outs below the crash point win, the rest lose.
create function public.aviator_settle_round(p_round public.aviator_rounds) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_bet public.aviator_bets;
begin
  if p_round.crash_at > now() then
    if now() >= p_round.flight_starts_at then
      for v_bet in
        select * from public.aviator_bets
         where round_id = p_round.id and status = 'placed' and auto_cashout is not null
           and auto_cashout <= public.aviator_multiplier(p_round.flight_starts_at, now())
         for update skip locked
      loop
        perform public.aviator_pay(v_bet, v_bet.auto_cashout);
      end loop;
    end if;
    return;
  end if;

  for v_bet in select * from public.aviator_bets where round_id = p_round.id and status = 'placed' for update loop
    if v_bet.auto_cashout is not null and v_bet.auto_cashout < p_round.crash_point then
      perform public.aviator_pay(v_bet, v_bet.auto_cashout);
    else
      update public.aviator_bets set status = 'lost', settled_at = now() where id = v_bet.id and status = 'placed';
    end if;
  end loop;
  update public.aviator_rounds set settled_at = now() where id = p_round.id and settled_at is null;
end;
$$;

create function public.aviator_settle_ended() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_round public.aviator_rounds;
begin
  for v_round in
    select * from public.aviator_rounds where settled_at is null and crash_at <= now() order by id for update skip locked
  loop
    perform public.aviator_settle_round(v_round);
  end loop;
end;
$$;

-- The round in progress, starting a new one when the last has ended.
create function public.aviator_current_round() returns public.aviator_rounds
language plpgsql security definer set search_path = '' as $$
declare
  v_round public.aviator_rounds;
  v_bet public.aviator_bets;
  v_open timestamptz;
  v_crash numeric(10, 2);
  v_flight timestamptz;
  v_crash_at timestamptz;
begin
  select * into v_round from public.aviator_rounds order by id desc limit 1;
  if found and v_round.ends_at > now() then
    return v_round;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apex:aviator:round', 0));
  select * into v_round from public.aviator_rounds order by id desc limit 1;
  if found and v_round.ends_at > now() then
    return v_round;
  end if;

  perform public.aviator_settle_ended();

  -- Bets queued long ago go back to their owners instead of flying unattended.
  for v_bet in
    select * from public.aviator_bets where status = 'queued' and created_at < now() - interval '2 minutes' for update
  loop
    update public.aviator_bets set status = 'cancelled', settled_at = now() where id = v_bet.id;
    perform public.wallet_apply(v_bet.user_id, v_bet.amount, 'bet_refund', 'aviator');
  end loop;

  -- Rounds run back to back while people are watching; after a quiet spell the next one starts now.
  v_open := case
    when v_round.id is not null and v_round.ends_at > now() - interval '2 seconds' then v_round.ends_at
    else now()
  end;
  v_crash := public.aviator_crash_point();
  v_flight := v_open + interval '5 seconds';
  v_crash_at := v_flight + make_interval(secs => ln(v_crash::double precision) / 0.09);

  insert into public.aviator_rounds (crash_point, betting_opens_at, flight_starts_at, crash_at, ends_at)
  values (v_crash, v_open, v_flight, v_crash_at, v_crash_at + interval '3 seconds')
  returning * into v_round;

  update public.aviator_bets set round_id = v_round.id, status = 'placed' where status = 'queued';
  return v_round;
end;
$$;

-- Everything the Aviator screen shows. Times are epoch milliseconds.
-- The crash point of the round in progress is only revealed once it has crashed.
create function public.aviator_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_round public.aviator_rounds;
  v_last public.aviator_rounds;
  v_phase text;
  v_round_json jsonb;
  v_history jsonb;
  v_bets jsonb;
  v_previous jsonb;
  v_mine jsonb;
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
    'previous', v_previous,
    'mine', v_mine,
    'balance', public.balance_of(v_uid));
end;
$$;

-- Bets during the betting window join the current round; later bets wait for the next one.
create function public.aviator_bet(p_slot int, p_amount numeric, p_auto_cashout numeric default null) returns jsonb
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

create function public.aviator_cancel(p_bet bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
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

create function public.aviator_cashout(p_bet bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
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

create function public.aviator_history(p_limit int default 30) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'round_id', b.round_id, 'amount', b.amount, 'status', b.status,
      'cashout_multiplier', b.cashout_multiplier, 'payout', b.payout, 'created_at', b.created_at)
    order by b.id desc), '[]'::jsonb)
  from (select * from public.aviator_bets
         where user_id = public.require_profile() and status in ('cashed', 'lost')
         order by id desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) as b
$$;

-- Lobby ------------------------------------------------------------------------

-- The game list with how many rounds were played on each in the last 24 hours.
create function public.games_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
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
      end
    ) order by g.sort, g.slug), '[]'::jsonb)
  from public.games g
  where g.active
$$;

create function public.games_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_since timestamptz;
  v_top jsonb;
begin
  perform public.require_profile();
  v_since := public.local_day_start(coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'));
  select jsonb_build_object('amount', w.payout, 'game', w.game) into v_top
    from (select payout, game from public.game_rounds where won and created_at >= v_since
          union all
          select payout, 'aviator' from public.aviator_bets where status = 'cashed' and settled_at >= v_since) as w
   order by w.payout desc
   limit 1;
  return jsonb_build_object(
    'top_win_today', v_top,
    'aviator_last', (select crash_point from public.aviator_rounds where crash_at <= now() order by id desc limit 1),
    'aviator_peak_hour', (select max(crash_point) from public.aviator_rounds
                           where crash_at <= now() and crash_at > now() - interval '1 hour'));
end;
$$;

-- Recent wins and stakes for the lobby ticker, with names shortened ("Kwame M.").
create function public.activity_feed(p_limit int default 12) returns jsonb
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
    ) as u
    order by u.at desc
    limit least(greatest(coalesce(p_limit, 12), 1), 30)
  ) as f
$$;

-- =============================================================================
-- Invest
-- Yield accrues continuously from the last harvest up to maturity:
--   simple pools:      stake * rate * days
--   compounding pools: stake * ((1 + rate) ^ days - 1)
-- At maturity the remaining yield and the stake go back to the wallet.
-- =============================================================================

create function public.investment_accrued(p_inv public.investments, p_at timestamptz) returns numeric
language sql immutable set search_path = '' as $$
  select case
    when p_inv.status <> 'active' then 0
    when p_inv.compounding then
      p_inv.amount * (power(1 + p_inv.daily_rate,
        greatest(0, extract(epoch from (least(p_at, p_inv.matures_at) - p_inv.last_harvest_at)) / 86400)) - 1)
    else
      p_inv.amount * p_inv.daily_rate
        * greatest(0, extract(epoch from (least(p_at, p_inv.matures_at) - p_inv.last_harvest_at)) / 86400)
  end
$$;

-- Takes the accrued yield off an active stake (closing it if it has matured).
-- Returns what is owed; the caller credits the wallet.
create function public.investment_collect(
  p_inv public.investments, out o_yield numeric, out o_principal numeric
)
language plpgsql security definer set search_path = '' as $$
begin
  o_yield := floor(public.investment_accrued(p_inv, now()) * 100) / 100;
  o_principal := 0;
  if now() >= p_inv.matures_at then
    update public.investments
       set harvested = harvested + o_yield, last_harvest_at = matures_at, status = 'closed', closed_at = now()
     where id = p_inv.id and status = 'active';
    if not found then
      o_yield := 0;
      return;
    end if;
    o_principal := p_inv.amount;
  elsif o_yield > 0 then
    update public.investments
       set harvested = harvested + o_yield, last_harvest_at = now()
     where id = p_inv.id and status = 'active';
    if not found then
      o_yield := 0;
    end if;
  end if;
end;
$$;

-- Returns matured stakes for one player.
create function public.invest_settle_user(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.investments;
  v_yield numeric := 0;
  v_principal numeric := 0;
  v_c record;
begin
  for v_inv in
    select * from public.investments
     where user_id = p_user and status = 'active' and matures_at <= now()
     for update skip locked
  loop
    select * into v_c from public.investment_collect(v_inv);
    v_yield := v_yield + v_c.o_yield;
    v_principal := v_principal + v_c.o_principal;
  end loop;
  if v_yield > 0 then
    perform public.wallet_apply(p_user, v_yield, 'yield', 'matured');
  end if;
  if v_principal > 0 then
    perform public.wallet_apply(p_user, v_principal, 'stake_return', 'matured');
  end if;
  return jsonb_build_object('yield', v_yield, 'principal', v_principal);
end;
$$;

-- Returns every matured stake (scheduled job).
create function public.invest_settle_matured() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_count int := 0;
begin
  for v_user in
    select distinct user_id from public.investments where status = 'active' and matures_at <= now()
  loop
    perform public.invest_settle_user(v_user);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function public.invest_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_now timestamptz := now();
  v_pools jsonb;
  v_active jsonb;
  v_history jsonb;
  v_totals jsonb;
begin
  perform public.invest_settle_user(v_uid);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', ip.id, 'name', ip.name, 'blurb', ip.blurb, 'tag', ip.tag,
      'daily_rate', ip.daily_rate, 'term_days', ip.term_days,
      'min_stake', ip.min_stake, 'max_stake', ip.max_stake,
      'capacity', ip.capacity, 'compounding', ip.compounding,
      'filled', coalesce((select sum(i.amount) from public.investments i
                           where i.pool_id = ip.id and i.status = 'active'), 0)
    ) order by ip.sort, ip.id), '[]'::jsonb)
    into v_pools
    from public.investment_pools ip
   where ip.active;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id, 'pool_id', i.pool_id, 'pool_name', ip.name, 'amount', i.amount,
      'daily_rate', i.daily_rate, 'term_days', i.term_days, 'compounding', i.compounding,
      'started_at', public.epoch_ms(i.started_at), 'matures_at', public.epoch_ms(i.matures_at),
      'last_harvest_at', public.epoch_ms(i.last_harvest_at),
      'harvested', i.harvested, 'unclaimed', public.investment_accrued(i, v_now)
    ) order by i.matures_at), '[]'::jsonb)
    into v_active
    from public.investments i
    join public.investment_pools ip on ip.id = i.pool_id
   where i.user_id = v_uid and i.status = 'active';

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'pool_id', h.pool_id, 'pool_name', h.name, 'amount', h.amount,
      'daily_rate', h.daily_rate, 'term_days', h.term_days,
      'started_at', public.epoch_ms(h.started_at), 'closed_at', public.epoch_ms(h.closed_at),
      'harvested', h.harvested
    ) order by h.closed_at desc), '[]'::jsonb)
    into v_history
    from (select i.*, ip.name from public.investments i
            join public.investment_pools ip on ip.id = i.pool_id
           where i.user_id = v_uid and i.status = 'closed'
           order by i.closed_at desc limit 20) as h;

  select jsonb_build_object(
      'invested', coalesce(sum(i.amount) filter (where i.status = 'active'), 0),
      'returns', coalesce(sum(i.harvested), 0),
      'active_count', count(*) filter (where i.status = 'active'),
      'daily_profit', coalesce(sum(i.amount * i.daily_rate) filter (where i.status = 'active'), 0),
      'unclaimed', coalesce(sum(public.investment_accrued(i, v_now)) filter (where i.status = 'active'), 0),
      'next_maturity', public.epoch_ms(min(i.matures_at) filter (where i.status = 'active')))
    into v_totals
    from public.investments i
   where i.user_id = v_uid;

  return jsonb_build_object(
    'server_time', public.epoch_ms(v_now),
    'pools', v_pools,
    'active', v_active,
    'history', v_history,
    'totals', v_totals,
    'balance', public.balance_of(v_uid));
end;
$$;

create function public.invest_stake(p_pool text, p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_pool public.investment_pools;
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_filled numeric;
  v_balance numeric;
  v_inv public.investments;
begin
  select * into v_pool from public.investment_pools where id = p_pool and active for update;
  if not found then
    raise exception 'pool_not_found';
  end if;
  if v_amount is null or v_amount < v_pool.min_stake then
    raise exception 'below_min_stake';
  end if;
  if v_pool.max_stake is not null and v_amount > v_pool.max_stake then
    raise exception 'above_max_stake';
  end if;
  select coalesce(sum(amount), 0) into v_filled
    from public.investments where pool_id = v_pool.id and status = 'active';
  if v_filled + v_amount > v_pool.capacity then
    raise exception 'pool_full';
  end if;

  v_balance := public.wallet_apply(v_uid, -v_amount, 'stake', v_pool.id);
  insert into public.investments (user_id, pool_id, amount, daily_rate, term_days, compounding,
                                  started_at, matures_at, last_harvest_at)
  values (v_uid, v_pool.id, v_amount, v_pool.daily_rate, v_pool.term_days, v_pool.compounding,
          now(), now() + make_interval(days => v_pool.term_days), now())
  returning * into v_inv;
  return jsonb_build_object('investment_id', v_inv.id, 'balance', v_balance);
end;
$$;

create function public.invest_harvest() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_inv public.investments;
  v_c record;
  v_yield numeric := 0;
  v_principal numeric := 0;
  v_balance numeric;
begin
  for v_inv in select * from public.investments where user_id = v_uid and status = 'active' for update loop
    select * into v_c from public.investment_collect(v_inv);
    v_yield := v_yield + v_c.o_yield;
    v_principal := v_principal + v_c.o_principal;
  end loop;
  if v_yield = 0 and v_principal = 0 then
    raise exception 'nothing_to_harvest';
  end if;
  if v_yield > 0 then
    v_balance := public.wallet_apply(v_uid, v_yield, 'yield', 'harvest');
  end if;
  if v_principal > 0 then
    v_balance := public.wallet_apply(v_uid, v_principal, 'stake_return', 'matured');
  end if;
  return jsonb_build_object('yield', v_yield, 'principal', v_principal, 'balance', public.balance_of(v_uid));
end;
$$;

-- =============================================================================
-- Admin (profiles.role = 'admin')
-- Make someone an admin: update public.profiles set role = 'admin' where phone = '+233...';
-- =============================================================================

create function public.admin_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'deposits', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', d.id, 'reference', d.reference, 'method', d.method, 'network', d.network,
          'amount', d.amount, 'usd_amount', d.usd_amount, 'payer_phone', d.payer_phone, 'pay_to', d.pay_to,
          'tx_reference', d.tx_reference, 'status', d.status, 'created_at', d.created_at,
          'player', p.full_name, 'player_phone', p.phone) order by d.created_at), '[]'::jsonb)
        from public.deposits d join public.profiles p on p.id = d.user_id
       where d.status in ('pending', 'awaiting_payment')),
    'withdrawals', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', w.id, 'reference', w.reference, 'method', w.method, 'destination', w.destination,
          'amount', w.amount, 'fee', w.fee, 'net_amount', w.net_amount, 'status', w.status,
          'created_at', w.created_at, 'player', p.full_name, 'player_phone', p.phone,
          'balance', public.balance_of(w.user_id)) order by w.created_at), '[]'::jsonb)
        from public.withdrawals w join public.profiles p on p.id = w.user_id
       where w.status = 'pending'));
end;
$$;

create function public.admin_review_deposit(
  p_deposit uuid, p_approve boolean, p_amount numeric default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.deposits;
begin
  update public.deposits
     set status = case when p_approve then 'completed' else 'rejected' end,
         amount = case when p_approve and p_amount is not null and p_amount > 0 then round(p_amount, 2) else amount end,
         admin_note = nullif(btrim(coalesce(p_note, '')), ''),
         reviewed_by = v_admin
   where id = p_deposit and status in ('awaiting_payment', 'pending')
  returning * into v_row;
  if not found then
    raise exception 'not_pending';
  end if;
  return to_jsonb(v_row);
end;
$$;

create function public.admin_review_withdrawal(
  p_withdrawal uuid, p_paid boolean, p_payout_reference text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.withdrawals;
begin
  update public.withdrawals
     set status = case when p_paid then 'paid' else 'rejected' end,
         payout_reference = nullif(btrim(coalesce(p_payout_reference, '')), ''),
         admin_note = nullif(btrim(coalesce(p_note, '')), ''),
         reviewed_by = v_admin
   where id = p_withdrawal and status = 'pending'
  returning * into v_row;
  if not found then
    raise exception 'not_pending';
  end if;
  return to_jsonb(v_row);
end;
$$;

-- =============================================================================
-- Privileges
-- Nothing in this file is reachable by default; then the player API is opened up.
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
         'setting', 'setting_num', 'epoch_ms', 'secure_random', 'random_code', 'new_reference', 'mask_name',
         'mask_handle', 'local_day_start', 'local_today', 'ip_key', 'safe_inet', 'device_keys', 'wallet_apply',
         'balance_of', 'session_verified', 'require_profile', 'require_player', 'require_admin', 'me',
         'get_public_settings', 'device_reserve_signup', 'complete_signup', 'device_release',
         'device_verify_session', 'task_progress', 'rewards_state', 'claim_check_in', 'claim_task',
         'redeem_promo', 'referral_qualified_count', 'team_state', 'claim_referral_bonus', 'create_deposit',
         'submit_deposit_reference', 'cancel_deposit', 'deposits_guard', 'request_withdrawal',
         'cancel_withdrawal', 'withdrawals_guard', 'check_stake', 'game_stats_json', 'record_game_stats',
         'shuffled_deck', 'rb_state', 'rb_play', 'bottle_flip_state', 'bottle_flip_settle',
         'aviator_multiplier', 'aviator_crash_point', 'aviator_pay', 'aviator_settle_round',
         'aviator_settle_ended', 'aviator_current_round', 'aviator_state', 'aviator_bet', 'aviator_cancel',
         'aviator_cashout', 'aviator_history', 'games_catalog', 'games_overview', 'activity_feed', 'investment_accrued',
         'investment_collect', 'invest_settle_user', 'invest_settle_matured', 'invest_state', 'invest_stake',
         'invest_harvest', 'admin_queue', 'admin_review_deposit', 'admin_review_withdrawal')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Player API
grant execute on function public.get_public_settings() to anon, authenticated;
grant execute on function public.me() to authenticated;
grant execute on function public.rewards_state() to authenticated;
grant execute on function public.claim_check_in() to authenticated;
grant execute on function public.claim_task(text) to authenticated;
grant execute on function public.redeem_promo(text) to authenticated;
grant execute on function public.team_state() to authenticated;
grant execute on function public.claim_referral_bonus() to authenticated;
grant execute on function public.create_deposit(text, numeric, text, text, text) to authenticated;
grant execute on function public.submit_deposit_reference(uuid, text) to authenticated;
grant execute on function public.cancel_deposit(uuid) to authenticated;
grant execute on function public.request_withdrawal(text, text, numeric) to authenticated;
grant execute on function public.cancel_withdrawal(uuid) to authenticated;
grant execute on function public.rb_state() to authenticated;
grant execute on function public.rb_play(numeric, text) to authenticated;
grant execute on function public.bottle_flip_state() to authenticated;
grant execute on function public.aviator_state() to authenticated;
grant execute on function public.aviator_bet(int, numeric, numeric) to authenticated;
grant execute on function public.aviator_cancel(bigint) to authenticated;
grant execute on function public.aviator_cashout(bigint) to authenticated;
grant execute on function public.aviator_history(int) to authenticated;
grant execute on function public.games_catalog() to authenticated;
grant execute on function public.games_overview() to authenticated;
grant execute on function public.activity_feed(int) to authenticated;
grant execute on function public.invest_state() to authenticated;
grant execute on function public.invest_stake(text, numeric) to authenticated;
grant execute on function public.invest_harvest() to authenticated;
grant execute on function public.admin_queue() to authenticated;
grant execute on function public.admin_review_deposit(uuid, boolean, numeric, text) to authenticated;
grant execute on function public.admin_review_withdrawal(uuid, boolean, text, text) to authenticated;

-- Tables: players get read access to their own rows (RLS above) and can manage
-- their favourites; the server key (service_role) can do everything.
revoke all on table
  public.app_settings, public.profiles, public.wallets, public.wallet_transactions, public.device_claims,
  public.device_events, public.verified_sessions, public.check_ins, public.daily_tasks, public.task_claims,
  public.promo_codes, public.promo_redemptions, public.referral_bonus_claims, public.game_rounds,
  public.game_stats, public.rb_decks, public.aviator_rounds, public.aviator_bets, public.games, public.favorite_games,
  public.investment_pools, public.investments, public.deposits, public.withdrawals
from anon, authenticated;

grant select on table
  public.profiles, public.wallets, public.wallet_transactions, public.deposits, public.withdrawals,
  public.investments, public.favorite_games
to authenticated;
grant insert, delete on table public.favorite_games to authenticated;

grant all on table
  public.app_settings, public.profiles, public.wallets, public.wallet_transactions, public.device_claims,
  public.device_events, public.verified_sessions, public.check_ins, public.daily_tasks, public.task_claims,
  public.promo_codes, public.promo_redemptions, public.referral_bonus_claims, public.game_rounds,
  public.game_stats, public.rb_decks, public.aviator_rounds, public.aviator_bets, public.games, public.favorite_games,
  public.investment_pools, public.investments, public.deposits, public.withdrawals
to service_role;

-- =============================================================================
-- Live updates (Supabase Realtime) and background jobs
-- =============================================================================

do $$
begin
  alter publication supabase_realtime add table public.wallets, public.deposits, public.withdrawals;
exception when others then
  raise notice 'Realtime publication not updated (%): balances refresh on actions instead.', sqlerrm;
end $$;

-- Every minute: return matured stakes and settle finished Aviator rounds.
-- Without pg_cron this still happens, just lazily when players open those screens.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('apex-settle', '* * * * *',
    'select public.invest_settle_matured(); select public.aviator_settle_ended();');
exception when others then
  raise notice 'pg_cron not available (%): settlement happens when players open the screens.', sqlerrm;
end $$;

notify pgrst, 'reload schema';
