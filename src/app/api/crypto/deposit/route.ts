import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { openAddresses, scanUser } from '@/lib/server/crypto/engine';
import { cryptoSetup, engineFor, serverDb } from '@/lib/server/crypto/setup';
import { NETWORKS, type Network } from '@/lib/server/crypto/types';
import { crossSite, dbErrorCode, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';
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
  if (crossSite(request)) return json({ ok: false, reason: 'forbidden' }, 403);
  const body = await readJson(request, 1_000);
  if (!body) return json({ ok: false, reason: 'invalid_request' }, 400);
  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return json({ ok: false, reason: 'not_authenticated' }, 401);
  const refused = await playerRefusal(supabase, userId);
  if (refused) return refused;

  const setup = cryptoSetup();
  if (!setup.ok) return json({ ok: true, configured: false });
  const db = serverDb();
  try {
    const settings = await db.rpc<Settings>('crypto_settings');
    const networks = NETWORKS.filter((n) => settings.auto.networks?.[n]);
    if (networks.length === 0) return json({ ok: true, configured: false });
    const engine = engineFor(setup, db, 20);
    const addresses = body.open === true ? await addressesFor(engine, userId) : null;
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

type Supabase = ReturnType<typeof createClient>;

/**
 * Like every player action: an active account, on a device that passed the device check, outside
 * maintenance. The database's own player check decides, so its code reaches the page.
 */
async function playerRefusal(supabase: Supabase, userId: string): Promise<Response | null> {
  const { data, error } = await supabase.rpc('player_guard');
  if (!error) return data === userId ? null : json({ ok: false, reason: 'profile_missing' }, 403);
  if (!isMissingSchema(error)) {
    const code = dbErrorCode(error);
    if (!code) console.error('[crypto/deposit] player_guard', error);
    const reason = code ?? 'server_error';
    return json({ ok: false, reason }, reason === 'not_authenticated' || reason === 'session_revoked' ? 401 : code ? 403 : 500);
  }
  // A database from before player_guard: the older check.
  const { data: me } = await supabase.rpc('me');
  const player = me as { id?: string; status?: string; session_verified?: boolean } | null;
  if (!player?.id || player.id !== userId) return json({ ok: false, reason: 'profile_missing' }, 403);
  if (player.status !== 'active') return json({ ok: false, reason: 'account_suspended' }, 403);
  if (!player.session_verified) return json({ ok: false, reason: 'device_not_verified' }, 403);
  return null;
}

/**
 * The player's deposit addresses. Opening them (made if needed, watched for 7 days, the BEP-20 start
 * block read from the chain) runs at most once a minute per player; in between, the stored ones.
 */
async function addressesFor(engine: Parameters<typeof openAddresses>[0], userId: string) {
  const admin = createAdminClient();
  const due = await admin.rpc('crypto_open_due', { p_user: userId });
  if (due.error && !isMissingSchema(due.error)) console.error('[crypto/deposit] crypto_open_due', due.error);
  if (due.error || due.data !== false) return openAddresses(engine, userId);
  const { data } = await admin.from('deposit_addresses').select('network, address').eq('user_id', userId);
  const rows = (data ?? []) as { network: string; address: string }[];
  const tron = rows.find((r) => r.network === 'TRC20')?.address;
  const bsc = rows.find((r) => r.network === 'BEP20')?.address;
  return tron && bsc ? { TRC20: tron, BEP20: bsc } : openAddresses(engine, userId);
}
