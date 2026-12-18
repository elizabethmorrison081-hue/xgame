import type { NextRequest } from 'next/server';
import { cryptoSetup, runTick } from '@/lib/server/crypto/setup';
import { MIN_SECRET_LENGTH, envSecret, json, sameSecret } from '@/lib/server/http';

export const maxDuration = 60;

/**
 * Runs the automatic USDT jobs once: confirms what is on its way, credits new deposits, pays the
 * USDT withdrawals that are due and moves deposits to the payout or owner wallet. Called every
 * minute by the database scheduler (pg_cron + pg_net) with the CRYPTO_CRON_SECRET in the
 * X-Cron-Secret header (32+ characters). One run at a time; each stops starting new work after 45 seconds.
 */
export async function POST(request: NextRequest) {
  const expected = envSecret('CRYPTO_CRON_SECRET');
  if (!expected) {
    if (process.env.CRYPTO_CRON_SECRET?.trim()) {
      console.error(`[crypto/tick] CRYPTO_CRON_SECRET is shorter than ${MIN_SECRET_LENGTH} characters`);
    }
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }
  if (!sameSecret(request.headers.get('x-cron-secret')?.trim() ?? '', expected)) {
    return json({ ok: false, reason: 'unauthorized' }, 401);
  }

  const setup = cryptoSetup();
  if (!setup.ok) return json({ ok: false, reason: 'not_configured', missing: setup.missing }, 503);
  return json(await runTick(setup));
}
