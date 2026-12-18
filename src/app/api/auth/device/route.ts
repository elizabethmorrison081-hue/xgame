import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { DEVICE_COOKIE, deviceCookieOptions, readDeviceSignals } from '@/lib/server/device-signals';
import { visitorCountry, withVisitorCountry } from '@/lib/server/geo';
import { crossSite, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';
import { createClient } from '@/utils/supabase/server';

/**
 * Device check for the current login session. Passes when this device isn't tied to another
 * account; the session is then allowed to move money. Otherwise the session is revoked.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  // Where they're connecting from, looked up while the session is checked; kept with the device details.
  const visitor = visitorCountry(request.headers).catch(() => ({ country: null, source: null }));
  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  const sessionId = data?.claims?.session_id;
  if (!userId || !sessionId) return json({ ok: false, reason: 'not_authenticated' }, 401);

  const body = await readJson(request);
  if (!body) return json({ ok: false, reason: 'invalid_request' }, 400);
  const device = readDeviceSignals(body, request.headers, cookieStore.get(DEVICE_COOKIE)?.value);

  let admin;
  try {
    admin = createAdminClient();
  } catch (error) {
    console.error(error);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }

  // A login from before "sign out everywhere" (or a suspension) is refused even though its token is still valid.
  let reason: string | null = (await revoked(admin, userId, signedInAt(data?.claims?.amr))) ? 'session_revoked' : null;
  if (!reason && device.automated) reason = 'automated';
  let deviceId = device.deviceIds[0];
  if (!reason) {
    const result = await admin.rpc('device_verify_session', {
      p_user: userId,
      p_session: sessionId,
      p_device_ids: device.deviceIds,
      p_fp_full: device.fpFull,
      p_fp_hardware: device.fpHardware,
      p_ip: device.ip,
      p_user_agent: device.userAgent,
      p_components: withVisitorCountry(device.components, await visitor),
    });
    if (result.error) {
      if (isMissingSchema(result.error)) return json({ ok: false, reason: 'database_not_ready' }, 503);
      console.error('device_verify_session', result.error);
      return json({ ok: false, reason: 'server_error' }, 500);
    }
    if (result.data?.ok) deviceId = result.data.device_id ?? deviceId;
    else reason = result.data?.reason ?? 'device_taken';
  }

  if (reason) {
    // Ends this login on the server and clears its cookies.
    await supabase.auth.signOut({ scope: 'local' });
    return json({ ok: false, reason }, 403);
  }

  cookieStore.set(DEVICE_COOKIE, deviceId, deviceCookieOptions());
  return json({ ok: true, deviceId });
}

type AdminClient = ReturnType<typeof createAdminClient>;

/** When this login was made, in epoch seconds: the newest sign-in in the token's amr (kept across refreshes). */
function signedInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .map((entry) => Number((entry as { timestamp?: unknown } | null)?.timestamp))
    .filter((t) => Number.isFinite(t) && t > 0);
  return times.length ? Math.floor(Math.max(...times)) : null;
}

/** True when the player's sessions were ended after this login. Unknown (older database, error) = false. */
async function revoked(admin: AdminClient, userId: string, at: number | null) {
  if (at === null) return false;
  const { data, error } = await admin.rpc('session_revoked', { p_user: userId, p_signed_in_at: at });
  if (error) {
    if (!isMissingSchema(error)) console.error('session_revoked', error);
    return false;
  }
  return data === true;
}
