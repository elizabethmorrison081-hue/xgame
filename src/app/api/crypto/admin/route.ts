import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { walletStatus } from '@/lib/server/crypto/engine';
import { cryptoSetup, runTick } from '@/lib/server/crypto/setup';
import { checkTronGridKey } from '@/lib/server/crypto/tron';
import { fromMicro } from '@/lib/server/crypto/units';
import { crossSite, dbErrorCode, envSecret, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createClient } from '@/utils/supabase/server';

export const maxDuration = 60;

type Me = { role?: string; session_verified?: boolean } | null;
type Supabase = ReturnType<typeof createClient>;

/** Refusals that mean "log in again" rather than "not allowed". */
const LOGIN_AGAIN = new Set(['not_authenticated', 'session_revoked', 'admin_reauth_required']);

/**
 * The signed-in admin's database client, or why not. The database's own admin check decides
 * (role, device check, session age), so its code (e.g. admin_reauth_required) reaches the page.
 * `money`: an action that moves money, which support admins may not do.
 */
async function adminClient(money = false): Promise<{ supabase: Supabase; refused?: undefined } | { supabase?: undefined; refused: Response }> {
  const supabase = createClient(await cookies());
  let { error } = await supabase.rpc(money ? 'admin_money_guard' : 'admin_guard');
  // A database from before the admin levels has no admin_money_guard (and no support admins).
  if (money && error && isMissingSchema(error)) ({ error } = await supabase.rpc('admin_guard'));
  if (!error) return { supabase };
  if (!isMissingSchema(error)) {
    // 42501: not signed in, so not allowed to call it at all.
    const code = dbErrorCode(error) ?? (error.code === '42501' ? 'forbidden' : null);
    if (!code) console.error('[crypto/admin] admin_guard', error);
    const reason = code ?? 'server_error';
    return { refused: json({ ok: false, reason }, LOGIN_AGAIN.has(reason) ? 401 : code ? 403 : 500) };
  }
  // A database from before admin_guard: the older check.
  const { data } = await supabase.rpc('me');
  const me = data as Me;
  return me?.role === 'admin' && me.session_verified ? { supabase } : { refused: json({ ok: false, reason: 'forbidden' }, 403) };
}

/** Whether the scheduler's secret is set on the server, and long enough for /api/crypto/tick. */
function cronSecretStatus(): boolean | 'too_short' {
  if (envSecret('CRYPTO_CRON_SECRET') !== null) return true;
  return process.env.CRYPTO_CRON_SECRET?.trim() ? 'too_short' : false;
}

/** Admin > Crypto wallets: the database figures, the server's setup and the payout wallets' balances. */
export async function GET(request: NextRequest) {
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  const { supabase, refused } = await adminClient(true);
  if (refused) return refused;
  const { data: overview, error } = await supabase.rpc('admin_crypto_overview');
  if (error) return json({ ok: false, reason: dbErrorCode(error) ?? 'server_error' }, 500);

  const setup = cryptoSetup();
  if (!setup.ok) {
    return json({ ok: true, overview, server: { configured: false, missing: setup.missing } });
  }
  // A key TronGrid refuses stops everything on TRON, so it is checked, not just looked for.
  const key = process.env.TRONGRID_API_KEY?.trim();
  const [wallets, trongrid] = await Promise.all([walletStatus(setup), key ? checkTronGridKey(key) : Promise.resolve('missing' as const)]);
  return json({
    ok: true,
    overview,
    server: {
      configured: true,
      // true: set; false: missing; 'too_short': set, but /api/crypto/tick refuses it (under 32 characters).
      cron_secret: cronSecretStatus(),
      trongrid,
      limits: {
        max_payout: fromMicro(setup.limits.maxPayout),
        daily_payout: fromMicro(setup.limits.dailyPayout),
        hot_target: fromMicro(setup.limits.hotTarget),
      },
      wallets,
    },
  });
}

/** { action: 'run' } runs the jobs now; { action: 'schedule' } (re)creates the every-minute scheduler. */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  const { supabase, refused } = await adminClient(true);
  if (refused) return refused;
  const body = await readJson(request, 1_000);
  if (body?.action === 'schedule') {
    const { data, error } = await supabase.rpc('admin_crypto_schedule');
    if (error) return json({ ok: false, reason: dbErrorCode(error) ?? 'server_error' }, 500);
    return json({ ok: true, result: data });
  }
  if (body?.action === 'run') {
    const setup = cryptoSetup();
    if (!setup.ok) return json({ ok: false, reason: 'not_configured', missing: setup.missing }, 503);
    return json({ ok: true, report: await runTick(setup) });
  }
  return json({ ok: false, reason: 'invalid_request' }, 400);
}
