import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { openAddresses, scanUser } from '@/lib/server/crypto/engine';
import { cryptoSetup, engineFor, serverDb } from '@/lib/server/crypto/setup';
import { NETWORKS, type Network } from '@/lib/server/crypto/types';
import { json, readJson } from '@/lib/server/http';
import { createClient } from '@/utils/supabase/server';

export const maxDuration = 30;

type Settings = { auto: { networks?: Partial<Record<Network, boolean>> }; min_deposit: number; fx: number };

/**
 * The player's own USDT deposit addresses (TRC-20 and BEP-20), and their recent USDT transfers.
 * Body { open: true } when the deposit screen opens: the addresses are made if needed and
 * watched for the next 7 days. Every call (the screen asks every 15 s) also reads the player's
 * addresses on the chain, at most every 10 seconds, so a deposit is credited right away.
 */
export async function POST(request: NextRequest) {
  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return json({ ok: false, reason: 'not_authenticated' }, 401);
  // Like every player action: an active account on a device that passed the device check.
  const { data: me } = await supabase.rpc('me');
  const player = me as { id?: string; status?: string; session_verified?: boolean } | null;
  if (!player?.id || player.id !== userId) return json({ ok: false, reason: 'profile_missing' }, 403);
  if (player.status !== 'active') return json({ ok: false, reason: 'account_suspended' }, 403);
  if (!player.session_verified) return json({ ok: false, reason: 'device_not_verified' }, 403);
  const body = await readJson(request, 1_000);

  const setup = cryptoSetup();
  if (!setup.ok) return json({ ok: true, configured: false });
  const db = serverDb();
  try {
    const settings = await db.rpc<Settings>('crypto_settings');
    const networks = NETWORKS.filter((n) => settings.auto.networks?.[n]);
    if (networks.length === 0) return json({ ok: true, configured: false });
    const engine = engineFor(setup, db, 20);
    const addresses = body?.open === true ? await openAddresses(engine, userId) : null;
    await scanUser(engine, userId, networks);
    const transfers = await db.rpc('crypto_user_transfers', { p_user: userId });
    return json({ ok: true, configured: true, networks, addresses, min_usd: settings.min_deposit, fx: settings.fx, transfers });
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (code === 'account_suspended' || code === 'profile_missing') return json({ ok: false, reason: code }, 403);
    if (code === 'keys_changed') {
      console.error('[crypto/deposit] the deposit seed does not match the one first used');
      return json({ ok: true, configured: false });
    }
    console.error('[crypto/deposit]', err);
    return json({ ok: false, reason: 'server_error' }, 500);
  }
}
