import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { walletStatus } from '@/lib/server/crypto/engine';
import { cryptoSetup, runTick } from '@/lib/server/crypto/setup';
import { checkTronGridKey } from '@/lib/server/crypto/tron';
import { fromMicro } from '@/lib/server/crypto/units';
import { json, readJson } from '@/lib/server/http';
import { createClient } from '@/utils/supabase/server';

export const maxDuration = 60;

type Me = { role?: string; session_verified?: boolean } | null;

/** The signed-in admin's database client, or null when the caller isn't an admin. */
async function adminClient() {
  const supabase = createClient(await cookies());
  const { data } = await supabase.rpc('me');
  const me = data as Me;
  return me?.role === 'admin' && me.session_verified ? supabase : null;
}

/** Admin > Crypto wallets: the database figures, the server's setup and the payout wallets' balances. */
export async function GET() {
  const supabase = await adminClient();
  if (!supabase) return json({ ok: false, reason: 'forbidden' }, 403);
  const { data: overview, error } = await supabase.rpc('admin_crypto_overview');
  if (error) return json({ ok: false, reason: /^[a-z_]+$/.test(error.message) ? error.message : 'server_error' }, 500);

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
      cron_secret: Boolean(setup.cronSecret),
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
  const supabase = await adminClient();
  if (!supabase) return json({ ok: false, reason: 'forbidden' }, 403);
  const body = await readJson(request, 1_000);
  if (body?.action === 'schedule') {
    const { data, error } = await supabase.rpc('admin_crypto_schedule');
    if (error) return json({ ok: false, reason: 'server_error' }, 500);
    return json({ ok: true, result: data });
  }
  if (body?.action === 'run') {
    const setup = cryptoSetup();
    if (!setup.ok) return json({ ok: false, reason: 'not_configured', missing: setup.missing }, 503);
    return json({ ok: true, report: await runTick(setup) });
  }
  return json({ ok: false, reason: 'invalid_request' }, 400);
}
