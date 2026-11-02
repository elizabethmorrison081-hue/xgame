-- =============================================================================
-- XGAME rebrand: the app was renamed from Apex to XGAME (2026-11-02).
-- Run once in the Supabase SQL Editor after 20261031120000_apex_backend.sql.
-- Safe to run more than once.
-- =============================================================================

-- Names shown in the app --------------------------------------------------------

alter table public.games alter column studio set default 'XGAME Originals';
update public.games
   set studio = replace(studio, 'Apex Originals', 'XGAME Originals')
 where studio like 'Apex Originals%';
update public.investment_pools set name = 'XGAME Syndicate' where id = 'syndicate' and name = 'Apex Syndicate';

-- Referral codes ------------------------------------------------------------------
-- Existing APEX-<country>-<code> codes become XGAME-<country>-<code> (same letters).
-- Runs before complete_signup below starts issuing XGAME- codes, so the renamed codes
-- can't collide with new ones.

update public.profiles
   set referral_code = 'XGAME-' || substr(referral_code, 6)
 where referral_code like 'APEX-%';

-- Sign-up step 2 (server only), as in 20261031120000_apex_backend.sql, with two changes:
-- new codes start with XGAME-, and an old APEX- code (from an invite shared before the
-- rename) still finds the friend who shared it. Replacing keeps the function's grants.
create or replace function public.complete_signup(
  p_user uuid, p_reservation uuid, p_full_name text, p_phone text, p_country text, p_timezone text,
  p_referral_code text, p_device_ids text[], p_fp_full text, p_fp_hardware text, p_ip text,
  p_user_agent text, p_components jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ip inet := public.safe_inet(p_ip);
  v_country text := upper(btrim(p_country));
  v_tz text := 'Africa/Accra';
  v_ref text := upper(btrim(coalesce(p_referral_code, '')));
  v_referrer uuid;
  v_code text;
begin
  if p_timezone is not null and exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    v_tz := p_timezone;
  end if;
  if v_ref like 'APEX-%' then
    v_ref := 'XGAME-' || substr(v_ref, 6);
  end if;
  if v_ref <> '' then
    select id into v_referrer from public.profiles where referral_code = v_ref;
  end if;
  loop
    v_code := 'XGAME-' || v_country || '-' || public.random_code(4);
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

notify pgrst, 'reload schema';
