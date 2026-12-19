import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { crossSite, dbErrorCode, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';
import { createClient } from '@/utils/supabase/server';

/** Refusals that mean "log in again" rather than "not allowed". */
const LOGIN_AGAIN = new Set(['not_authenticated', 'session_revoked', 'admin_reauth_required']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The HTTP status for a refusal code from the database. */
function statusOf(reason: string) {
  if (LOGIN_AGAIN.has(reason)) return 401;
  if (reason === 'user_not_found') return 404;
  if (reason === 'invalid_request') return 400;
  return 403;
}

/**
 * Admin > Players > Reset password. Body: { user, password } (8 to 72 characters, as at sign-up).
 * The database checks the admin (owner or main admin, session age, owner rule, not their own account)
 * and writes the audit row without the password; then the password is set with the server key and
 * the player is signed out everywhere, so they log in with the new password.
 * Returns { ok: true, signed_out } (signed_out false: sign them out by hand).
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  const body = await readJson(request, 2_000);
  if (!body) return json({ ok: false, reason: 'invalid_request' }, 400);
  const user = typeof body.user === 'string' ? body.user.trim() : '';
  if (!UUID.test(user)) return json({ ok: false, reason: 'invalid_request' }, 400);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8 || password.length > 72) return json({ ok: false, reason: 'weak_password' }, 400);

  // The server key first: without it nothing changes and nothing is logged.
  let service;
  try {
    service = createAdminClient();
  } catch (error) {
    console.error(error);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }

  const supabase = createClient(await cookies());
  const begun = await supabase.rpc('admin_begin_password_reset', { p_user: user });
  if (begun.error) {
    if (isMissingSchema(begun.error)) return json({ ok: false, reason: 'database_not_ready' }, 503);
    // 42501: not signed in, so not allowed to call it at all.
    const code = dbErrorCode(begun.error) ?? (begun.error.code === '42501' ? 'forbidden' : null);
    if (!code) {
      console.error('[admin/password] admin_begin_password_reset', begun.error);
      return json({ ok: false, reason: 'server_error' }, 500);
    }
    return json({ ok: false, reason: code }, statusOf(code));
  }

  const updated = await service.auth.admin.updateUserById(user, { password });
  if (updated.error) {
    const code = (updated.error as { code?: string }).code ?? '';
    if (code === 'weak_password') return json({ ok: false, reason: 'weak_password' }, 400);
    if (code === 'user_not_found' || updated.error.status === 404) return json({ ok: false, reason: 'user_not_found' }, 404);
    console.error('[admin/password] updateUserById', updated.error.status, code || updated.error.message);
    return json({ ok: false, reason: 'server_error' }, 500);
  }

  // Their sessions end, so the old password's logins stop working too.
  const ended = await supabase.rpc('admin_sign_out_user', { p_user: user });
  if (ended.error) console.error('[admin/password] admin_sign_out_user', ended.error);
  return json({ ok: true, signed_out: !ended.error });
}
