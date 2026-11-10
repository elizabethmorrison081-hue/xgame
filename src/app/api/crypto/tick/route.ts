import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { cryptoSetup, runTick } from '@/lib/server/crypto/setup';
import { json } from '@/lib/server/http';

export const maxDuration = 60;

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Runs the automatic USDT jobs once: confirms what is on its way, credits new deposits, pays the
 * USDT withdrawals that are due and moves deposits to the payout or owner wallet. Called every
 * minute by the database scheduler (pg_cron + pg_net) with the CRYPTO_CRON_SECRET in the
 * X-Cron-Secret header. One run at a time; each stops starting new work after 45 seconds.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.CRYPTO_CRON_SECRET?.trim();
  if (!expected) return json({ ok: false, reason: 'server_not_configured' }, 503);
  if (!same(request.headers.get('x-cron-secret')?.trim() ?? '', expected)) return json({ ok: false, reason: 'unauthorized' }, 401);

  const setup = cryptoSetup();
  if (!setup.ok) return json({ ok: false, reason: 'not_configured', missing: setup.missing }, 503);
  return json(await runTick(setup));
}
