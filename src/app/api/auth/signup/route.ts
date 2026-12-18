import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { isCountryCode, parseMobile, phoneToAuthEmail } from '@/lib/phone';
import { DEVICE_COOKIE, deviceCookieOptions, readDeviceSignals } from '@/lib/server/device-signals';
import { visitorCountry, withVisitorCountry } from '@/lib/server/geo';
import { crossSite, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';

/**
 * Creates an account: checks the device and network (one account per device), creates the
 * Supabase Auth user, then the profile and wallet. The browser signs in afterwards.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  // Where they're connecting from, looked up while the rest is checked; kept with the device details.
  const visitor = visitorCountry(request.headers).catch(() => ({ country: null, source: null }));
  const body = await readJson(request);
  if (!body) return json({ ok: false, reason: 'invalid_request' }, 400);

  const fullName = String(body.fullName ?? '').trim().replace(/\s+/g, ' ');
  if (fullName.length < 2 || fullName.length > 60 || !/\p{L}/u.test(fullName)) {
    return json({ ok: false, reason: 'invalid_name' }, 400);
  }
  if (!isCountryCode(body.country)) return json({ ok: false, reason: 'invalid_country' }, 400);
  const phone = parseMobile(String(body.phone ?? ''), body.country);
  if (!phone) return json({ ok: false, reason: 'invalid_phone' }, 400);
  const password = String(body.password ?? '');
  if (password.length < 8 || password.length > 72) return json({ ok: false, reason: 'weak_password' }, 400);
  if (body.confirmPassword !== undefined && body.confirmPassword !== password) {
    return json({ ok: false, reason: 'password_mismatch' }, 400);
  }
  const referralCode = typeof body.referralCode === 'string' ? body.referralCode.trim().slice(0, 32) : '';
  const timezone = typeof body.timezone === 'string' ? body.timezone.slice(0, 64) : null;

  const cookieStore = await cookies();
  const device = readDeviceSignals(body.device, request.headers, cookieStore.get(DEVICE_COOKIE)?.value);
  if (device.automated) return json({ ok: false, reason: 'automated' }, 403);

  let admin;
  try {
    admin = createAdminClient();
  } catch (error) {
    console.error(error);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }

  const connectsFrom = await visitor;
  const deviceArgs = {
    p_device_ids: device.deviceIds,
    p_fp_full: device.fpFull,
    p_fp_hardware: device.fpHardware,
    p_ip: device.ip,
    p_user_agent: device.userAgent,
    // Kept with the device details. When the phone country check is on (Admin > Settings),
    // the database refuses a number from another country than the one they connect from.
    p_components: { ...withVisitorCountry(device.components, connectsFrom), phoneCountry: phone.country },
  };

  const reserved = await admin.rpc('device_reserve_signup', deviceArgs);
  if (reserved.error) {
    if (isMissingSchema(reserved.error)) {
      console.error(
        'Database not set up: run supabase/migrations/20261031120000_apex_backend.sql in the Supabase SQL Editor.',
      );
      return json({ ok: false, reason: 'database_not_ready' }, 503);
    }
    console.error('device_reserve_signup', reserved.error);
    return json({ ok: false, reason: 'server_error' }, 500);
  }
  if (!reserved.data?.ok) {
    const reason: string = reserved.data?.reason ?? 'device_taken';
    // The form names both countries: "This number is from …, but you're connecting from …".
    const countries = reason === 'country_mismatch' ? { phoneCountry: phone.country, connectsFrom: connectsFrom.country } : {};
    return json({ ok: false, reason, ...countries }, 409);
  }
  const reservation: string = reserved.data.reservation;

  const email = phoneToAuthEmail(phone.e164);
  const created = await admin.auth.admin.createUser({
    email,
    phone: phone.e164,
    password,
    email_confirm: true,
    phone_confirm: true,
    user_metadata: { full_name: fullName },
    app_metadata: { apex_player: true },
  });
  if (created.error || !created.data.user) {
    await admin.rpc('device_release', { p_reservation: reservation });
    const code = (created.error as { code?: string } | null)?.code ?? '';
    const message = created.error?.message ?? '';
    if (code === 'email_exists' || code === 'phone_exists' || /already (been )?registered|already exists/i.test(message)) {
      return json({ ok: false, reason: 'phone_taken' }, 409);
    }
    if (code === 'weak_password') return json({ ok: false, reason: 'weak_password' }, 400);
    console.error('createUser', created.error);
    return json({ ok: false, reason: 'server_error' }, 500);
  }

  const userId = created.data.user.id;
  const completed = await admin.rpc('complete_signup', {
    p_user: userId,
    p_reservation: reservation,
    p_full_name: fullName,
    p_phone: phone.e164,
    p_country: phone.country,
    p_timezone: timezone,
    p_referral_code: referralCode || null,
    ...deviceArgs,
  });
  if (completed.error) {
    console.error('complete_signup', completed.error);
    await admin.auth.admin.deleteUser(userId);
    await admin.rpc('device_release', { p_reservation: reservation });
    return json({ ok: false, reason: 'server_error' }, 500);
  }

  cookieStore.set(DEVICE_COOKIE, device.deviceIds[0], deviceCookieOptions());
  return json({ ok: true, email, deviceId: device.deviceIds[0] });
}
