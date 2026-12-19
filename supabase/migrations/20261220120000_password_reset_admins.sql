-- Reset password (Admin > Players): the owner and main admins only. A support admin who could set
-- a player's password could log in as them. Paste after 20261205120000_admin_control.sql; safe to
-- paste more than once.

-- Step 1 of "Reset password" (/api/admin/password): checks the admin may do it and logs it (never
-- the password). The server then sets the password and signs the player out.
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
revoke all on function public.admin_begin_password_reset(uuid) from public, anon;
grant execute on function public.admin_begin_password_reset(uuid) to authenticated;
