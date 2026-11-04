-- =============================================================================
-- Payments and admin (2026-11-03)
--
-- 1. One account per device, across browsers. Every browser on an iPhone is WebKit, and
--    Chrome, Edge and Samsung Internet on one Android phone are all Blink, so they report
--    the same device apart from what each browser says about itself. That browser-free
--    "device signature" now counts like a device id (strict mode, the default), or only
--    when the accounts share a network (balanced mode). Admins can allow a device.
-- 2. Mobile money deposits confirm themselves from the receiving phone's SMS, forwarded to
--    /api/momo/sms (as in Kinetic): the short pay code + amount, the transaction id the
--    player gives + amount, or, for cross-network transfers, the sender's name + amount.
--    Anything else waits for an admin, who also sees every SMS.
-- 3. Withdrawals go to the player's saved payout account, only during withdrawal hours,
--    and bonus money has to be played before it can be withdrawn.
-- 4. Functions for the admin dashboard: overview, deposits, withdrawals, SMS log, users,
--    wallet adjustments, settings, promo codes, pools and device blocks.
-- 5. An optional sign-up rule (signup_country_match, off by default): the phone number must
--    be from the country the visitor connects from, as the server works it out.
--
-- Run once in the Supabase SQL Editor after the earlier migrations. Safe to run again.
-- =============================================================================

set check_function_bodies = off;

-- Settings ---------------------------------------------------------------------

insert into public.app_settings (key, value, is_public, description) values
  ('device_lock_mode', '"strict"', false,
    'strict: once a device is linked to an account, no other account can sign up or log in on it, from any browser or network (this also stops other people with an identical phone model and settings; allow them in Admin > Devices). balanced: browser fingerprints only count when the accounts share a network; device ids always count.'),
  ('momo_match', '{"window_minutes": 120, "name_window_minutes": 30}', false,
    'Automatic MoMo confirmation from forwarded SMS: minutes after a deposit request in which an SMS with its pay code or transaction id confirms it, and the shorter window for cross-network matches by sender name.'),
  ('deposit_methods', '{"momo": true, "crypto": true}', true,
    'Deposit methods players can use. Turn one off to pause it without removing its numbers or addresses.'),
  ('withdraw_hours', '{"start": 9, "end": 18}', true,
    'Hours (platform time zone, 24-hour clock) when withdrawals can be requested: from start until end. 0 and 24 = any time.'),
  ('bonus_wagering', '1', true,
    'Bonus money (check-ins, tasks, promo codes, referral bonuses) must be bet this many times over before it can be withdrawn. 0 = bonuses can be withdrawn straight away.'),
  ('signup_country_match', 'false', false,
    'true: refuse a sign-up when the phone number is from another country than the one the visitor connects from (worked out by the server from their internet address), e.g. on a VPN or with a foreign SIM. Sign-ups the server cannot place are let through.')
on conflict (key) do nothing;

-- =============================================================================
-- 1. Device locks
-- =============================================================================

alter table public.device_events
  add column if not exists sig text,
  add column if not exists hw_sig text;
create index if not exists device_events_sig_idx on public.device_events (sig) where sig is not null;
create index if not exists device_events_hw_sig_idx on public.device_events (hw_sig, ip_key) where hw_sig is not null;
create index if not exists device_events_fp_full_idx on public.device_events (fp_full) where fp_full is not null;

-- Device keys an admin has allowed (e.g. two people with identical phones): they no longer
-- tie a device to one account. Keys look like sig:<hash>, fp:<hash> or hw:<hash>.
create table if not exists public.device_allow (
  key text primary key,
  note text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.device_allow enable row level security;

-- The device as every browser on it that shares an engine sees it: the full fingerprint
-- without the browser's own name, the OS version it reports, and the time zone and languages
-- (settings anyone can change, and nearly the same for every player). iPhones also leave out
-- the canvas, which WebKit draws two ways. Null when the browser sent too little to tell
-- devices apart.
create or replace function public.device_signature(p_c jsonb) returns text
language sql stable set search_path = '' as $$
  select case
    when jsonb_typeof(p_c -> 'screen') = 'array' and coalesce(p_c ->> 'timezone', '') <> ''
     and (coalesce(p_c ->> 'audio', '') <> '' or coalesce(p_c ->> 'canvas', '') <> '' or jsonb_typeof(p_c -> 'gpu') = 'array')
    then encode(pg_catalog.sha256(convert_to(concat_ws(chr(31),
      'sig1',
      coalesce(p_c ->> 'os', ''),
      coalesce(p_c ->> 'model', ''),
      coalesce((p_c -> 'screen')::text, ''),
      case when p_c ->> 'os' in ('ios', 'android') then coalesce(p_c ->> 'dpr', '') else '' end,
      coalesce(p_c ->> 'colorDepth', ''),
      coalesce(lower((p_c -> 'gpu')::text), ''),
      coalesce(p_c ->> 'cores', ''),
      coalesce(p_c ->> 'memory', ''),
      coalesce(p_c ->> 'touch', ''),
      case when p_c ->> 'os' = 'ios' then '' else coalesce(p_c ->> 'canvas', '') end,
      coalesce(p_c -> 'webgl' ->> 0, ''),
      coalesce(p_c -> 'webgl' ->> 2, ''),
      coalesce(p_c ->> 'audio', ''),
      coalesce((p_c -> 'fonts')::text, ''),
      coalesce(p_c ->> 'math', ''),
      coalesce(p_c ->> 'media', ''),
      coalesce(p_c ->> 'pdf', '')), 'UTF8')), 'hex')
  end
$$;

-- The hardware alone, the same in every browser on the device (even other engines). Only
-- used together with a network.
create or replace function public.device_hw_signature(p_c jsonb) returns text
language sql stable set search_path = '' as $$
  select case
    when jsonb_typeof(p_c -> 'screen') = 'array' and coalesce(p_c ->> 'timezone', '') <> ''
    then encode(pg_catalog.sha256(convert_to(concat_ws(chr(31),
      'hw1',
      coalesce(p_c ->> 'os', ''),
      coalesce((p_c -> 'screen')::text, ''),
      case when p_c ->> 'os' in ('ios', 'android') then coalesce(p_c ->> 'dpr', '') else '' end,
      coalesce(p_c ->> 'colorDepth', ''),
      coalesce(p_c ->> 'cores', ''),
      coalesce(p_c ->> 'touch', '')), 'UTF8')), 'hex')
  end
$$;

-- Every device event carries both signatures.
create or replace function public.device_events_sign() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.sig := coalesce(new.sig, public.device_signature(new.components));
  new.hw_sig := coalesce(new.hw_sig, public.device_hw_signature(new.components));
  return new;
end;
$$;

drop trigger if exists device_events_sign on public.device_events;
create trigger device_events_sign
before insert on public.device_events
for each row execute function public.device_events_sign();

create or replace function public.device_strict() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.setting('device_lock_mode') #>> '{}', 'strict') <> 'balanced'
$$;

-- Keys that tie a device to one account: device ids, the browser fingerprint and the device
-- signature. Sorted, without keys an admin has allowed.
create or replace function public.device_lock_keys(p_device_ids text[], p_fp_full text, p_components jsonb) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(k order by k), '{}')
  from (
    select unnest(public.device_keys(p_device_ids, p_fp_full)) as k
    union
    select 'sig:' || s from (select public.device_signature(p_components) as s) x where s is not null
  ) keys
  where not exists (select 1 from public.device_allow a where a.key = keys.k)
$$;

-- True when another account than p_user signed up or logged in from this network with the
-- same browser fingerprint, device signature or hardware (within p_days; null = ever).
create or replace function public.device_seen_on_network(
  p_user uuid, p_ip_key text, p_fp_full text, p_fp_hardware text, p_sig text, p_hw text, p_days int
) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_ip_key is not null and exists (
    select 1 from public.device_events e
     where e.ip_key = p_ip_key
       and e.user_id is not null and e.user_id is distinct from p_user
       and e.event in ('signup', 'login')
       and (p_days is null or e.created_at > now() - make_interval(days => p_days))
       and (
         (p_hw is not null and e.hw_sig = p_hw
          and not exists (select 1 from public.device_allow a where a.key = 'hw:' || p_hw))
         or (p_sig is not null and e.sig = p_sig
          and not exists (select 1 from public.device_allow a where a.key = 'sig:' || p_sig))
         or (p_fp_full ~ '^[0-9a-f]{64}$' and e.fp_full = p_fp_full
          and not exists (select 1 from public.device_allow a where a.key = 'fp:' || p_fp_full))
         or (p_fp_hardware ~ '^[0-9a-f]{64}$' and e.fp_hardware = p_fp_hardware)
       ))
$$;

-- Sign-up step 1 (server only), now across browsers. See device_lock_mode.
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

-- Every login (server only): the device must not belong to another account.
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

  insert into public.verified_sessions (session_id, user_id)
  values (p_session, p_user)
  on conflict (session_id) do update set user_id = excluded.user_id, verified_at = now();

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

-- Existing events get their signatures; each signature goes to the account that used it
-- first, and accounts that share a device with an older account are checked again on their
-- next request (and refused in strict mode).
update public.device_events
   set sig = coalesce(sig, public.device_signature(components)),
       hw_sig = coalesce(hw_sig, public.device_hw_signature(components))
 where sig is null or hw_sig is null;

insert into public.device_claims (key, user_id, created_at)
select distinct on (x.key) x.key, x.user_id, x.created_at
  from (
    select 'sig:' || e.sig as key, e.user_id, e.created_at
      from public.device_events e
     where e.sig is not null and e.user_id is not null and e.event in ('signup', 'login')
  ) x
 order by x.key, x.created_at
on conflict (key) do nothing;

delete from public.verified_sessions v
 where public.device_strict()
   and exists (
     select 1
       from public.device_events e
       join public.device_claims c on c.key = 'sig:' || e.sig
      where e.user_id = v.user_id and e.event in ('signup', 'login') and c.user_id is distinct from v.user_id
   );

-- =============================================================================
-- 2. Deposits confirmed from forwarded MoMo SMS
-- =============================================================================

alter table public.deposits
  add column if not exists pay_code text,
  add column if not exists payer_name text,
  add column if not exists confirmed_via text check (confirmed_via in ('sms', 'admin')),
  add column if not exists match_rule text;
create unique index if not exists deposits_pay_code_idx on public.deposits (pay_code)
  where pay_code is not null and status in ('awaiting_payment', 'pending');

-- Every SMS the receiving phones forward. 'matched' ones confirmed a deposit.
create table if not exists public.momo_sms (
  id uuid primary key default gen_random_uuid(),
  sender text not null,
  body text not null,
  -- network of the phone that received it, when the sender id or text gives it away
  network text check (network in ('mtn', 'telecel', 'at')),
  amount numeric(14, 2),
  transaction_id text,
  sender_name text,
  sender_phone text,
  reference text,
  cross_network boolean not null default false,
  status text not null default 'unmatched' check (status in ('unmatched', 'matched', 'ignored')),
  deposit_id uuid references public.deposits (id) on delete set null,
  match_rule text,
  note text,
  reviewed_by uuid references public.profiles (id) on delete set null,
  -- the forwarding phone's own timestamp, as sent
  received_at timestamptz,
  created_at timestamptz not null default now()
);
-- The same SMS forwarded twice is stored once.
create unique index if not exists momo_sms_body_idx on public.momo_sms (md5(body));
create unique index if not exists momo_sms_deposit_idx on public.momo_sms (deposit_id) where deposit_id is not null;
create index if not exists momo_sms_created_idx on public.momo_sms (created_at desc);
create index if not exists momo_sms_unmatched_idx on public.momo_sms (amount, created_at) where status = 'unmatched';
alter table public.momo_sms enable row level security;

-- Short code players type in the MoMo reference: two letters and three digits, e.g. KX472.
create or replace function public.new_pay_code() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_code text;
begin
  loop
    v_code := substr(v_letters, 1 + floor(public.secure_random() * 24)::int, 1)
           || substr(v_letters, 1 + floor(public.secure_random() * 24)::int, 1)
           || (100 + floor(public.secure_random() * 900)::int)::text;
    exit when not exists (
      select 1 from public.deposits where pay_code = v_code and status in ('awaiting_payment', 'pending'));
  end loop;
  return v_code;
end;
$$;

-- p_token appears in p_body as a whole word (letters and digits), ignoring case.
create or replace function public.momo_has_token(p_body text, p_token text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(char_length(p_token) >= 4, false)
     and upper(p_body) ~ ('(^|[^A-Z0-9])' || regexp_replace(upper(p_token), '([^A-Z0-9])', '\\\1', 'g') || '([^A-Z0-9]|$)')
$$;

-- Upper-case words of a name, at least p_min letters long.
create or replace function public.name_words(p_name text, p_min int) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(w), '{}')
    from regexp_split_to_table(upper(coalesce(p_name, '')), '[^A-Z]+') as w
   where char_length(w) >= p_min
$$;

-- One word of the name the player gave is in the SMS sender's name.
create or replace function public.name_overlaps(p_sms_name text, p_payer text) returns boolean
language sql immutable set search_path = '' as $$
  select public.name_words(p_payer, 3) && public.name_words(p_sms_name, 3)
$$;

-- Every word of the name the player gave is in the SMS sender's name.
create or replace function public.name_contains_all(p_sms_name text, p_payer text) returns boolean
language sql immutable set search_path = '' as $$
  select cardinality(public.name_words(p_payer, 2)) > 0
     and public.name_words(p_payer, 2) <@ public.name_words(p_sms_name, 2)
$$;

create or replace function public.momo_window(p_key text, p_default int) returns interval
language sql stable security definer set search_path = '' as $$
  select make_interval(mins => greatest(1, coalesce((public.setting('momo_match') ->> p_key)::int, p_default)))
$$;

-- Links an SMS to a deposit and completes the deposit (the deposits trigger credits the wallet).
create or replace function public.momo_confirm(p_sms uuid, p_deposit uuid, p_rule text, p_via text, p_admin uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_sender text;
begin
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
-- submits their transaction id). Returns the SMS id, or null.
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
  if not found then
    return null;
  end if;

  -- 1. Our pay code is in the SMS, same amount.
  select s.* into v_s from public.momo_sms s
   where s.status = 'unmatched' and s.amount = v_d.amount and v_d.pay_code is not null
     and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_window
     and public.momo_has_token(s.body, v_d.pay_code)
   order by s.created_at
   limit 1
     for update skip locked;
  if found then
    v_rule := 'code';
  end if;

  -- 2. The transaction id the player gave, same amount (and a matching name when both are known).
  if v_rule is null and v_d.tx_reference is not null then
    select s.* into v_s from public.momo_sms s
     where s.status = 'unmatched' and s.amount = v_d.amount
       and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_window
       and (upper(s.transaction_id) = upper(v_d.tx_reference) or public.momo_has_token(s.body, v_d.tx_reference))
       and (s.sender_name is null or v_d.payer_name is null or public.name_overlaps(s.sender_name, v_d.payer_name))
     order by s.created_at
     limit 1
       for update skip locked;
    if found then
      v_rule := 'transaction_id';
    end if;
  end if;

  -- 3. Cross-network transfers carry no code: the sender's full name and the same amount,
  --    only when no other open deposit fits the same SMS.
  if v_rule is null and v_d.payer_name is not null then
    select s.* into v_s from public.momo_sms s
     where s.status = 'unmatched' and s.cross_network and s.amount = v_d.amount
       and s.created_at between v_d.created_at - interval '10 minutes' and v_d.created_at + v_name_window
       and public.name_contains_all(s.sender_name, v_d.payer_name)
       and not exists (
         select 1 from public.deposits o
          where o.id <> v_d.id and o.status in ('awaiting_payment', 'pending') and o.method in ('mtn', 'telecel', 'at')
            and o.amount = s.amount and public.name_contains_all(s.sender_name, o.payer_name)
            and s.created_at between o.created_at - interval '10 minutes' and o.created_at + v_name_window)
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
  if not found or v_s.amount is null then
    return null;
  end if;

  -- 1. An open deposit whose pay code is in the SMS, same amount.
  select d.* into v_d from public.deposits d
   where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
     and d.amount = v_s.amount and d.pay_code is not null
     and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_window
     and public.momo_has_token(v_s.body, d.pay_code)
   order by d.created_at
   limit 1
     for update skip locked;
  if found then
    v_rule := 'code';
  end if;

  -- 2. A submitted deposit whose transaction id is in the SMS, same amount, name not contradicting.
  if v_rule is null then
    select d.* into v_d from public.deposits d
     where d.status = 'pending' and d.method in ('mtn', 'telecel', 'at') and d.amount = v_s.amount
       and d.tx_reference is not null
       and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_window
       and (upper(d.tx_reference) = upper(v_s.transaction_id) or public.momo_has_token(v_s.body, d.tx_reference))
       and (v_s.sender_name is null or d.payer_name is null or public.name_overlaps(v_s.sender_name, d.payer_name))
     order by d.created_at
     limit 1
       for update skip locked;
    if found then
      v_rule := 'transaction_id';
    end if;
  end if;

  -- 3. Cross-network: the only open deposit with this amount and the sender's full name.
  if v_rule is null and v_s.cross_network and v_s.sender_name is not null then
    select count(*) into v_candidates from public.deposits d
     where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
       and d.amount = v_s.amount and public.name_contains_all(v_s.sender_name, d.payer_name)
       and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_name_window;
    if v_candidates = 1 then
      select d.* into v_d from public.deposits d
       where d.status in ('awaiting_payment', 'pending') and d.method in ('mtn', 'telecel', 'at')
         and d.amount = v_s.amount and public.name_contains_all(v_s.sender_name, d.payer_name)
         and v_s.created_at between d.created_at - interval '10 minutes' and d.created_at + v_name_window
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
drop function if exists public.momo_sms_ingest(text, text, timestamptz, text, numeric, text, text, text, text, boolean);
create or replace function public.momo_sms_ingest(
  p_sender text, p_body text, p_received_at timestamptz default null, p_network text default null,
  p_amount numeric default null, p_transaction_id text default null, p_sender_name text default null,
  p_sender_phone text default null, p_reference text default null, p_cross_network boolean default false,
  p_ignore boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_body text := left(btrim(coalesce(p_body, '')), 2000);
  v_id uuid;
  v_deposit uuid;
  v_existing public.momo_sms;
begin
  if v_body = '' then
    raise exception 'invalid_request';
  end if;
  insert into public.momo_sms (status, sender, body, network, amount, transaction_id, sender_name, sender_phone, reference,
                               cross_network, received_at)
  values (case when p_ignore then 'ignored' else 'unmatched' end,
          left(coalesce(nullif(btrim(p_sender), ''), 'unknown'), 64), v_body,
          case when p_network in ('mtn', 'telecel', 'at') then p_network end,
          case when p_amount > 0 then round(p_amount, 2) end,
          nullif(left(btrim(coalesce(p_transaction_id, '')), 64), ''),
          nullif(left(btrim(regexp_replace(coalesce(p_sender_name, ''), '\s+', ' ', 'g')), 120), ''),
          nullif(left(btrim(coalesce(p_sender_phone, '')), 20), ''),
          nullif(left(btrim(coalesce(p_reference, '')), 64), ''),
          coalesce(p_cross_network, false), p_received_at)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_existing from public.momo_sms where md5(body) = md5(v_body);
    return jsonb_build_object('id', v_existing.id, 'duplicate', true, 'status', v_existing.status,
                              'deposit_id', v_existing.deposit_id);
  end if;

  v_deposit := public.momo_match_sms(v_id);
  return jsonb_build_object('id', v_id, 'duplicate', false,
                            'status', case when v_deposit is not null then 'matched'
                                           when p_ignore then 'ignored' else 'unmatched' end,
                            'deposit_id', v_deposit);
end;
$$;

-- Mobile money: a request with the merchant number and a short pay code to put in the MoMo
-- reference; the player then submits who paid and the transaction id. Crypto: the player
-- sends first, then submits the USD value and the transaction hash.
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
  if p_method in ('mtn', 'telecel', 'at') then
    v_account := public.setting('momo_accounts') -> p_method;
    v_pay_to := nullif(btrim(v_account ->> 'number'), '');
    if v_pay_to is null or coalesce((v_account ->> 'enabled')::boolean, true) is false
       or coalesce((v_methods ->> 'momo')::boolean, true) is false then
      raise exception 'method_unavailable';
    end if;
    if v_amount is null or v_amount < coalesce((v_limits ->> 'min')::numeric, 1)
       or v_amount > coalesce((v_limits ->> 'max')::numeric, 1000000) then
      raise exception 'amount_out_of_range';
    end if;
    if p_payer_phone is null or p_payer_phone !~ '^\+?[0-9]{9,15}$' then
      raise exception 'invalid_phone';
    end if;
    select count(*) into v_open from public.deposits where user_id = v_uid and status = 'awaiting_payment';
    if v_open >= 3 then
      raise exception 'too_many_open_deposits';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('pay_code', 0));
    insert into public.deposits (reference, pay_code, user_id, method, amount, payer_phone, pay_to, status)
    values (public.new_reference('DEP'), public.new_pay_code(), v_uid, p_method, v_amount, p_payer_phone, v_pay_to,
            'awaiting_payment')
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

-- The player says they paid: the payer's name and the MoMo transaction id. Confirms at once
-- when the receiving phone's SMS is already in.
drop function if exists public.submit_deposit_reference(uuid, text);
create or replace function public.submit_deposit_reference(p_deposit uuid, p_tx_reference text, p_payer_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_tx text := regexp_replace(btrim(coalesce(p_tx_reference, '')), '\s+', '', 'g');
  v_name text := nullif(btrim(regexp_replace(coalesce(p_payer_name, ''), '\s+', ' ', 'g')), '');
  v_row public.deposits;
begin
  if char_length(v_tx) < 4 or char_length(v_tx) > 120 then
    raise exception 'invalid_reference';
  end if;
  if v_name is not null and (char_length(v_name) < 2 or char_length(v_name) > 80 or v_name !~ '[[:alpha:]]') then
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

-- Admin approval also records how the deposit was confirmed.
create or replace function public.admin_review_deposit(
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
         confirmed_via = case when p_approve then 'admin' else confirmed_via end,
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

-- Admin: confirm an open MoMo deposit with an SMS by hand (credits the amount in the SMS).
create or replace function public.admin_match_sms(p_sms uuid, p_deposit uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_s public.momo_sms;
  v_d public.deposits;
begin
  select * into v_s from public.momo_sms where id = p_sms and status <> 'matched' for update;
  if not found then
    raise exception 'sms_not_open';
  end if;
  select * into v_d from public.deposits
   where id = p_deposit and status in ('awaiting_payment', 'pending') and method in ('mtn', 'telecel', 'at')
     for update;
  if not found then
    raise exception 'not_pending';
  end if;
  if v_s.amount is not null and v_s.amount <> v_d.amount then
    update public.deposits set amount = v_s.amount where id = v_d.id;
  end if;
  perform public.momo_confirm(v_s.id, v_d.id, 'admin', 'admin', v_admin);
  select * into v_d from public.deposits where id = p_deposit;
  return to_jsonb(v_d);
end;
$$;

create or replace function public.admin_set_sms_status(p_sms uuid, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.momo_sms;
begin
  if p_status not in ('unmatched', 'ignored') then
    raise exception 'invalid_status';
  end if;
  update public.momo_sms
     set status = p_status, note = nullif(btrim(coalesce(p_note, '')), ''), reviewed_by = v_admin
   where id = p_sms and status <> 'matched'
  returning * into v_row;
  if not found then
    raise exception 'sms_not_open';
  end if;
  if p_status = 'unmatched' then
    perform public.momo_match_sms(p_sms);
    select * into v_row from public.momo_sms where id = p_sms;
  end if;
  return to_jsonb(v_row);
end;
$$;

-- =============================================================================
-- 3. Withdrawals to a saved payout account, within hours, bonus money played first
-- =============================================================================

alter table public.profiles
  add column if not exists payout_method text check (payout_method in ('mtn', 'telecel', 'at', 'usdt_trc20')),
  add column if not exists payout_destination text,
  add column if not exists payout_name text,
  add column if not exists payout_updated_at timestamptz;
alter table public.withdrawals add column if not exists account_name text;

-- A MoMo number in local form (0XXXXXXXXX) or a TRON address; null when it isn't valid.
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
    return case when v ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then v end;
  end if;
  return null;
end;
$$;

-- Bonus money not played through yet: bonuses x bonus_wagering, minus everything bet.
create or replace function public.bonus_locked(p_user uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(0, round(
      coalesce(sum(t.amount) filter (where t.kind in ('check_in', 'task', 'promo', 'referral_bonus')), 0)
        * greatest(0, public.setting_num('bonus_wagering', 1))
      - (coalesce(-sum(t.amount) filter (where t.kind = 'bet'), 0) - coalesce(sum(t.amount) filter (where t.kind = 'bet_refund'), 0)),
    2))
    from public.wallet_transactions t
   where t.user_id = p_user
$$;

-- Whether withdrawals can be requested right now (withdraw_hours, platform time zone).
create or replace function public.withdraw_open_now() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    extract(hour from now() at time zone coalesce(public.setting('platform_timezone') #>> '{}', 'Africa/Accra'))::int
      between coalesce((h ->> 'start')::int, 0) and coalesce((h ->> 'end')::int, 24) - 1,
    true)
  from (select public.setting('withdraw_hours') as h) s
$$;

create or replace function public.withdraw_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_profile();
  v_p public.profiles;
  v_balance numeric := coalesce(public.balance_of(v_uid), 0);
  v_locked numeric := least(coalesce(public.balance_of(v_uid), 0), public.bonus_locked(v_uid));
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
    'pending', (select count(*) from public.withdrawals where user_id = v_uid and status = 'pending'));
end;
$$;

-- Saves where the player's withdrawals go. Not while a withdrawal is waiting.
create or replace function public.set_payout_account(p_method text, p_destination text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_destination text := public.payout_destination(p_method, p_destination);
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if p_method is null or p_method not in ('mtn', 'telecel', 'at', 'usdt_trc20') then
    raise exception 'invalid_method';
  end if;
  if v_destination is null then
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

-- Takes the amount from the wallet now; paid out by an admin, refunded if rejected or cancelled.
drop function if exists public.request_withdrawal(text, text, numeric);
create or replace function public.request_withdrawal(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_player();
  v_p public.profiles;
  v_limits jsonb := coalesce(public.setting('withdraw_limits'), '{}'::jsonb);
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_fee numeric(14, 2);
  v_reference text := public.new_reference('WDR');
  v_balance numeric;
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
  v_balance := public.wallet_apply(v_uid, -v_amount, 'withdrawal', v_reference);
  insert into public.withdrawals (reference, user_id, method, destination, account_name, amount, fee, net_amount)
  values (v_reference, v_uid, v_p.payout_method, v_p.payout_destination, v_p.payout_name, v_amount, v_fee, v_amount - v_fee)
  returning * into v_row;
  return to_jsonb(v_row) || jsonb_build_object('balance', v_balance);
end;
$$;

-- =============================================================================
-- 4. Admin dashboard
-- =============================================================================

-- Other accounts that share something with this one: the device, the browser, the hardware
-- on the same network, a device id, or the payout number.
create or replace function public.linked_accounts(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with mine as (
    select e.sig, e.hw_sig, e.ip_key, e.fp_full, e.device_ids
      from public.device_events e
     where e.user_id = p_user and e.event in ('signup', 'login', 'login_blocked')
  ),
  links as (
    select e.user_id, 'device' as reason
      from public.device_events e join mine m on e.sig = m.sig
     where e.user_id <> p_user
    union
    select e.user_id, 'browser'
      from public.device_events e join mine m on e.fp_full = m.fp_full
     where e.user_id <> p_user
    union
    select e.user_id, 'same network'
      from public.device_events e join mine m on e.hw_sig = m.hw_sig and e.ip_key = m.ip_key
     where e.user_id <> p_user
    union
    select e.user_id, 'device id'
      from public.device_events e join mine m on e.device_ids && m.device_ids
     where e.user_id <> p_user
    union
    select p.id, 'payout number'
      from public.profiles p join public.profiles me on me.id = p_user
     where p.id <> p_user and me.payout_destination is not null and p.payout_destination = me.payout_destination
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'name', p.full_name, 'phone', p.phone, 'status', p.status, 'created_at', p.created_at,
           'reasons', to_jsonb(l.reasons)) order by p.created_at), '[]'::jsonb)
    from (select user_id, array_agg(distinct reason order by reason) as reasons
            from links where user_id is not null group by user_id) l
    join public.profiles p on p.id = l.user_id
$$;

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
    'recent_users', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'phone', phone,
                                                                  'created_at', created_at) order by created_at desc), '[]'::jsonb)
                       from (select id, full_name, phone, created_at from public.profiles order by created_at desc limit 5) u));
end;
$$;

create or replace function public.admin_deposits(p_status text default 'open', p_search text default null, p_limit int default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(x.row order by x.sort)
      from (
        select jsonb_build_object(
            'id', d.id, 'reference', d.reference, 'pay_code', d.pay_code, 'method', d.method, 'network', d.network,
            'amount', d.amount, 'usd_amount', d.usd_amount, 'payer_phone', d.payer_phone, 'payer_name', d.payer_name,
            'pay_to', d.pay_to, 'tx_reference', d.tx_reference, 'status', d.status, 'confirmed_via', d.confirmed_via,
            'match_rule', d.match_rule, 'admin_note', d.admin_note, 'created_at', d.created_at,
            'completed_at', d.completed_at, 'user_id', d.user_id, 'player', p.full_name, 'player_phone', p.phone,
            'sms', case when s.id is null then null else jsonb_build_object(
              'id', s.id, 'body', s.body, 'sender_name', s.sender_name, 'amount', s.amount, 'created_at', s.created_at) end
          ) as row,
          case when p_status = 'open' then extract(epoch from d.created_at) else -extract(epoch from d.created_at) end as sort
          from public.deposits d
          join public.profiles p on p.id = d.user_id
          left join public.momo_sms s on s.deposit_id = d.id
         where (case coalesce(p_status, 'open')
                  when 'open' then d.status in ('awaiting_payment', 'pending')
                  when 'all' then true
                  else d.status = p_status end)
           and (v_q is null
                or d.reference ilike '%' || v_q || '%' or d.pay_code ilike v_q or d.tx_reference ilike '%' || v_q || '%'
                or p.full_name ilike '%' || v_q || '%' or d.payer_name ilike '%' || v_q || '%'
                or p.phone like '%' || ltrim(regexp_replace(v_q, '\D', '', 'g'), '0') || '%' and regexp_replace(v_q, '\D', '', 'g') <> '')
         order by case when p_status = 'open' then d.created_at end asc, d.created_at desc
         limit least(greatest(coalesce(p_limit, 50), 1), 200)
      ) x), '[]'::jsonb);
end;
$$;

create or replace function public.admin_withdrawals(p_status text default 'pending', p_search text default null, p_limit int default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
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
            'player', p.full_name, 'player_phone', p.phone, 'balance', public.balance_of(w.user_id),
            'deposited', (select coalesce(sum(amount), 0) from public.deposits where user_id = w.user_id and status = 'completed'),
            'linked', case when w.status = 'pending' then public.linked_accounts(w.user_id) else '[]'::jsonb end
          ) as row,
          case when p_status = 'pending' then extract(epoch from w.created_at) else -extract(epoch from w.created_at) end as sort
          from public.withdrawals w
          join public.profiles p on p.id = w.user_id
         where (case coalesce(p_status, 'pending') when 'all' then true else w.status = p_status end)
           and (v_q is null
                or w.reference ilike '%' || v_q || '%' or w.destination like '%' || v_q || '%'
                or p.full_name ilike '%' || v_q || '%' or w.account_name ilike '%' || v_q || '%'
                or p.phone like '%' || ltrim(regexp_replace(v_q, '\D', '', 'g'), '0') || '%' and regexp_replace(v_q, '\D', '', 'g') <> '')
         order by case when p_status = 'pending' then w.created_at end asc, w.created_at desc
         limit least(greatest(coalesce(p_limit, 50), 1), 200)
      ) x), '[]'::jsonb);
end;
$$;

create or replace function public.admin_sms(p_status text default 'unmatched', p_search text default null, p_limit int default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public.require_admin();
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
                 'unmatched', count(*) filter (where status = 'unmatched'),
                 'matched', count(*) filter (where status = 'matched'),
                 'ignored', count(*) filter (where status = 'ignored'))
                 from public.momo_sms),
    'rows', coalesce((
      select jsonb_agg(x.row order by x.created_at desc)
        from (
          select s.created_at, jsonb_build_object(
              'id', s.id, 'sender', s.sender, 'body', s.body, 'network', s.network, 'amount', s.amount,
              'transaction_id', s.transaction_id, 'sender_name', s.sender_name, 'sender_phone', s.sender_phone,
              'reference', s.reference, 'cross_network', s.cross_network, 'status', s.status, 'match_rule', s.match_rule,
              'note', s.note, 'received_at', s.received_at, 'created_at', s.created_at,
              'deposit', case when d.id is null then null else jsonb_build_object(
                'id', d.id, 'reference', d.reference, 'pay_code', d.pay_code, 'amount', d.amount, 'player', p.full_name) end
            ) as row
            from public.momo_sms s
            left join public.deposits d on d.id = s.deposit_id
            left join public.profiles p on p.id = d.user_id
           where (coalesce(p_status, 'all') = 'all' or s.status = p_status)
             and (v_q is null or s.body ilike '%' || v_q || '%' or s.sender ilike '%' || v_q || '%')
           order by s.created_at desc
           limit least(greatest(coalesce(p_limit, 50), 1), 200)
        ) x), '[]'::jsonb));
end;
$$;

create or replace function public.admin_users(p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := ltrim(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '0');
begin
  perform public.require_admin();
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
              'last_seen', (select max(created_at) from public.device_events where user_id = p.id and event = 'login')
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

create or replace function public.admin_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_p public.profiles;
begin
  perform public.require_admin();
  select * into v_p from public.profiles where id = p_user;
  if not found then
    raise exception 'user_not_found';
  end if;
  return jsonb_build_object(
    'profile', jsonb_build_object(
      'id', v_p.id, 'name', v_p.full_name, 'phone', v_p.phone, 'country', v_p.country_code, 'timezone', v_p.timezone,
      'role', v_p.role, 'status', v_p.status, 'tier', v_p.tier, 'referral_code', v_p.referral_code,
      'created_at', v_p.created_at, 'payout_method', v_p.payout_method, 'payout_destination', v_p.payout_destination,
      'payout_name', v_p.payout_name, 'payout_updated_at', v_p.payout_updated_at,
      'referred_by', (select full_name from public.profiles where id = v_p.referred_by)),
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

create or replace function public.admin_update_user(p_user uuid, p_status text default null, p_role text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_row public.profiles;
begin
  if p_status is not null and p_status not in ('active', 'suspended') then
    raise exception 'invalid_status';
  end if;
  if p_role is not null and p_role not in ('player', 'admin') then
    raise exception 'invalid_role';
  end if;
  if p_user = v_admin and (p_status = 'suspended' or p_role = 'player') then
    raise exception 'cannot_change_self';
  end if;
  update public.profiles
     set status = coalesce(p_status, status), role = coalesce(p_role, role)
   where id = p_user
  returning * into v_row;
  if not found then
    raise exception 'user_not_found';
  end if;
  -- A suspended player's sessions stop working at once.
  if v_row.status = 'suspended' then
    delete from public.verified_sessions where user_id = p_user;
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'role', v_row.role);
end;
$$;

-- Credits (or, with a negative amount, debits) a wallet by hand, with a note in the ledger.
create or replace function public.admin_adjust_wallet(p_user uuid, p_amount numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_amount numeric(14, 2) := round(p_amount, 2);
  v_note text := btrim(coalesce(p_note, ''));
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
  v_balance := public.wallet_apply(p_user, v_amount, 'adjustment', public.new_reference('ADJ'),
    v_note || ' (' || (select full_name from public.profiles where id = v_admin) || ')');
  return jsonb_build_object('balance', v_balance);
end;
$$;

create or replace function public.admin_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('key', key, 'value', value, 'is_public', is_public,
                                                       'description', description, 'updated_at', updated_at) order by key)
                     from public.app_settings), '[]'::jsonb);
end;
$$;

-- Whether p_value has the right shape for setting p_key.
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
      v_ok := jsonb_typeof(p_value) = 'object'
              and not exists (select 1 from jsonb_each(p_value) e
                               where jsonb_typeof(e.value -> 'min') <> v_num or jsonb_typeof(e.value -> 'max') <> v_num
                                  or (e.value ->> 'min')::numeric <= 0 or (e.value ->> 'min')::numeric > (e.value ->> 'max')::numeric);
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

-- Changes one setting after checking its shape.
create or replace function public.admin_update_setting(p_key text, p_value jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.app_settings;
begin
  perform public.require_admin();
  if not exists (select 1 from public.app_settings where key = p_key) then
    raise exception 'invalid_setting';
  end if;
  if not public.setting_valid(p_key, p_value) then
    raise exception 'invalid_setting_value';
  end if;
  update public.app_settings set value = p_value, updated_at = now() where key = p_key returning * into v_row;
  return jsonb_build_object('key', v_row.key, 'value', v_row.value, 'updated_at', v_row.updated_at);
end;
$$;

create or replace function public.admin_promos() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
                     'code', code, 'reward', reward, 'max_redemptions', max_redemptions, 'redemptions', redemptions,
                     'starts_at', starts_at, 'expires_at', expires_at, 'active', active, 'created_at', created_at,
                     'expired', expires_at is not null and expires_at < now())
                   order by created_at desc) from public.promo_codes), '[]'::jsonb);
end;
$$;

create or replace function public.admin_save_promo(
  p_code text, p_reward numeric, p_max_redemptions int default null, p_expires_at timestamptz default null,
  p_active boolean default true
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
  if p_max_redemptions is not null and p_max_redemptions <= 0 then
    raise exception 'invalid_setting_value';
  end if;
  insert into public.promo_codes (code, reward, max_redemptions, expires_at, active)
  values (v_code, round(p_reward, 2), p_max_redemptions, p_expires_at, coalesce(p_active, true))
  on conflict (code) do update
     set reward = excluded.reward, max_redemptions = excluded.max_redemptions, expires_at = excluded.expires_at,
         active = excluded.active
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.admin_pools() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
                     'id', ip.id, 'name', ip.name, 'blurb', ip.blurb, 'tag', ip.tag, 'daily_rate', ip.daily_rate,
                     'term_days', ip.term_days, 'min_stake', ip.min_stake, 'max_stake', ip.max_stake,
                     'capacity', ip.capacity, 'compounding', ip.compounding, 'active', ip.active,
                     'filled', (select coalesce(sum(amount), 0) from public.investments where pool_id = ip.id and status = 'active'),
                     'stakers', (select count(distinct user_id) from public.investments where pool_id = ip.id and status = 'active'))
                   order by ip.sort, ip.id) from public.investment_pools ip), '[]'::jsonb);
end;
$$;

create or replace function public.admin_update_pool(
  p_id text, p_daily_rate numeric, p_term_days int, p_min_stake numeric, p_max_stake numeric, p_capacity numeric,
  p_active boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.investment_pools;
begin
  perform public.require_admin();
  if p_daily_rate is null or p_daily_rate <= 0 or p_daily_rate >= 0.2 or p_term_days is null or p_term_days < 1
     or p_term_days > 3650 or p_min_stake is null or p_min_stake <= 0 or p_capacity is null or p_capacity <= 0
     or (p_max_stake is not null and p_max_stake < p_min_stake) then
    raise exception 'invalid_setting_value';
  end if;
  update public.investment_pools
     set daily_rate = p_daily_rate, term_days = p_term_days, min_stake = round(p_min_stake, 2),
         max_stake = round(p_max_stake, 2), capacity = round(p_capacity, 2), active = coalesce(p_active, active)
   where id = p_id
  returning * into v_row;
  if not found then
    raise exception 'pool_not_found';
  end if;
  return to_jsonb(v_row);
end;
$$;

-- Recent sign-ups and logins refused because the device belongs to another account (with
-- that account), and sign-ups refused for a phone number from another country.
create or replace function public.admin_device_blocks(p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(x.row order by x.created_at desc)
      from (
        select e.created_at, jsonb_build_object(
            'id', e.id, 'event', e.event, 'reason', e.reason, 'created_at', e.created_at, 'ip', host(e.ip),
            'browser', e.components ->> 'browser', 'os', e.components ->> 'os', 'screen', e.components -> 'screen',
            'country', e.components ->> 'ipCountry',
            'phone_country', e.components ->> 'phoneCountry',
            'user', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'phone', p.phone)
                       from public.profiles p where p.id = e.user_id),
            'holder', case when e.reason = 'device_taken' then (
                        select jsonb_build_object('id', p.id, 'name', p.full_name, 'phone', p.phone)
                          from public.device_claims c join public.profiles p on p.id = c.user_id
                         where c.key in ('sig:' || e.sig, 'fp:' || e.fp_full) or c.key = any (
                           select 'did:' || lower(d) from unnest(e.device_ids) d)
                         order by c.created_at limit 1) end,
            'allowed', exists (select 1 from public.device_allow a where a.key in ('sig:' || e.sig, 'fp:' || e.fp_full))
          ) as row
          from public.device_events e
         where e.event in ('signup_blocked', 'login_blocked') and e.reason in ('device_taken', 'country_mismatch')
         order by e.created_at desc
         limit least(greatest(coalesce(p_limit, 50), 1), 200)
      ) x), '[]'::jsonb);
end;
$$;

-- Lets the device from a refused sign-up or login be used by another account (identical
-- phones, a shared family device). Its device id stays with the account that has it.
create or replace function public.admin_allow_device(p_event bigint, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := public.require_admin();
  v_e public.device_events;
  v_added int;
begin
  select * into v_e from public.device_events where id = p_event and event in ('signup_blocked', 'login_blocked');
  if not found then
    raise exception 'event_not_found';
  end if;
  insert into public.device_allow (key, note, created_by)
  select k, nullif(btrim(coalesce(p_note, '')), ''), v_admin
    from unnest(array['sig:' || v_e.sig, 'fp:' || v_e.fp_full, 'hw:' || v_e.hw_sig]) as k
   where k is not null
  on conflict (key) do nothing;
  get diagnostics v_added = row_count;
  return jsonb_build_object('allowed', v_added);
end;
$$;

-- =============================================================================
-- Privileges: internal functions are server-only; the player and admin API is opened up.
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
         'device_signature', 'device_hw_signature', 'device_events_sign', 'device_strict', 'device_lock_keys',
         'device_seen_on_network', 'device_reserve_signup', 'device_verify_session', 'new_pay_code',
         'momo_has_token', 'name_words', 'name_overlaps', 'name_contains_all', 'momo_window', 'momo_confirm',
         'momo_match_deposit', 'momo_match_sms', 'momo_sms_ingest', 'create_deposit', 'submit_deposit_reference',
         'admin_review_deposit', 'admin_match_sms', 'admin_set_sms_status', 'payout_destination', 'bonus_locked',
         'withdraw_open_now', 'withdraw_state', 'set_payout_account', 'request_withdrawal', 'linked_accounts',
         'admin_overview', 'admin_deposits', 'admin_withdrawals', 'admin_sms', 'admin_users', 'admin_user',
         'admin_update_user', 'admin_adjust_wallet', 'admin_settings', 'setting_valid', 'admin_update_setting', 'admin_promos',
         'admin_save_promo', 'admin_pools', 'admin_update_pool', 'admin_device_blocks', 'admin_allow_device')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- Player API
grant execute on function public.create_deposit(text, numeric, text, text, text) to authenticated;
grant execute on function public.submit_deposit_reference(uuid, text, text) to authenticated;
grant execute on function public.withdraw_state() to authenticated;
grant execute on function public.set_payout_account(text, text, text) to authenticated;
grant execute on function public.request_withdrawal(numeric) to authenticated;

-- Admin API (each function checks the admin role itself)
grant execute on function public.admin_review_deposit(uuid, boolean, numeric, text) to authenticated;
grant execute on function public.admin_match_sms(uuid, uuid) to authenticated;
grant execute on function public.admin_set_sms_status(uuid, text, text) to authenticated;
grant execute on function public.admin_overview() to authenticated;
grant execute on function public.admin_deposits(text, text, int) to authenticated;
grant execute on function public.admin_withdrawals(text, text, int) to authenticated;
grant execute on function public.admin_sms(text, text, int) to authenticated;
grant execute on function public.admin_users(text, int, int) to authenticated;
grant execute on function public.admin_user(uuid) to authenticated;
grant execute on function public.admin_update_user(uuid, text, text) to authenticated;
grant execute on function public.admin_adjust_wallet(uuid, numeric, text) to authenticated;
grant execute on function public.admin_settings() to authenticated;
grant execute on function public.admin_update_setting(text, jsonb) to authenticated;
grant execute on function public.admin_promos() to authenticated;
grant execute on function public.admin_save_promo(text, numeric, int, timestamptz, boolean) to authenticated;
grant execute on function public.admin_pools() to authenticated;
grant execute on function public.admin_update_pool(text, numeric, int, numeric, numeric, numeric, boolean) to authenticated;
grant execute on function public.admin_device_blocks(int) to authenticated;
grant execute on function public.admin_allow_device(bigint, text) to authenticated;

revoke all on table public.momo_sms, public.device_allow from anon, authenticated;
grant all on table public.momo_sms, public.device_allow to service_role;

notify pgrst, 'reload schema';
