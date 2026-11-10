import 'server-only';
import { createAdminClient } from '@/utils/supabase/admin';
import { createBsc } from './bsc.ts';
import { tick, type Engine, type Limits } from './engine.ts';
import { createTron } from './tron.ts';
import type { Chain, Db, Network } from './types.ts';
import { toMicro } from './units.ts';
import { validPhrase, walletsFrom, type Wallets } from './wallets.ts';

// Server environment for the automatic USDT (set where the app is hosted, never in the database):
//   CRYPTO_MNEMONIC      24 words: the deposit seed (player deposit addresses and the payout wallet)
//   CRYPTO_COLD_TRON     the owner's own TRON address, where collected USDT goes
//   CRYPTO_COLD_BSC      the owner's own BNB Smart Chain address, where collected USDT goes
//   CRYPTO_CRON_SECRET   what the database scheduler sends to /api/crypto/tick
//   TRONGRID_API_KEY     a free TronGrid key (strongly recommended)
//   BSC_RPC_URL          optional BNB Smart Chain node for sending (BNB Chain's own free one by default)
//   BSC_LOGS_RPC_URL     optional BNB Smart Chain node for reading deposits (a free public one by default)
//   CRYPTO_MAX_PAYOUT_USD, CRYPTO_DAILY_PAYOUT_USD, CRYPTO_HOT_TARGET_USD   optional limits

export type CryptoSetup =
  | { ok: true; wallets: Wallets; chains: Record<Network, Chain>; cold: Record<Network, string>; limits: Limits; cronSecret: string | null }
  | { ok: false; missing: string[] };

function usd(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return toMicro(Number.isFinite(value) && value > 0 ? value : fallback);
}

let cached: { key: string; setup: CryptoSetup } | null = null;

export function cryptoSetup(): CryptoSetup {
  const env = process.env;
  const key = [env.CRYPTO_MNEMONIC, env.CRYPTO_COLD_TRON, env.CRYPTO_COLD_BSC, env.TRONGRID_API_KEY, env.BSC_RPC_URL, env.BSC_LOGS_RPC_URL, env.CRYPTO_CRON_SECRET,
    env.CRYPTO_MAX_PAYOUT_USD, env.CRYPTO_DAILY_PAYOUT_USD, env.CRYPTO_HOT_TARGET_USD].join('|');
  if (cached?.key === key) return cached.setup;

  const missing: string[] = [];
  const phrase = env.CRYPTO_MNEMONIC?.trim() ?? '';
  if (!phrase || !validPhrase(phrase) || phrase.split(/\s+/).length < 24) missing.push('CRYPTO_MNEMONIC');
  const chains: Record<Network, Chain> = {
    TRC20: createTron({ apiKey: env.TRONGRID_API_KEY?.trim() || null }),
    BEP20: createBsc({ rpcUrl: env.BSC_RPC_URL?.trim() || undefined, logsRpcUrl: env.BSC_LOGS_RPC_URL?.trim() || undefined }),
  };
  const coldTron = chains.TRC20.normalize(env.CRYPTO_COLD_TRON ?? '');
  const coldBsc = chains.BEP20.normalize(env.CRYPTO_COLD_BSC ?? '');
  if (!coldTron) missing.push('CRYPTO_COLD_TRON');
  if (!coldBsc) missing.push('CRYPTO_COLD_BSC');

  let setup: CryptoSetup;
  if (missing.length || !coldTron || !coldBsc) {
    setup = { ok: false, missing };
  } else {
    const wallets = walletsFrom(phrase);
    // The owner's wallet must be their own, not the payout wallet the server holds keys for.
    if (coldTron === wallets.hot('TRC20').address) missing.push('CRYPTO_COLD_TRON');
    if (coldBsc === wallets.hot('BEP20').address) missing.push('CRYPTO_COLD_BSC');
    setup = missing.length
      ? { ok: false, missing }
      : {
          ok: true,
          wallets,
          chains,
          cold: { TRC20: coldTron, BEP20: coldBsc },
          limits: {
            maxPayout: usd('CRYPTO_MAX_PAYOUT_USD', 500),
            dailyPayout: usd('CRYPTO_DAILY_PAYOUT_USD', 3000),
            hotTarget: usd('CRYPTO_HOT_TARGET_USD', 200),
          },
          cronSecret: env.CRYPTO_CRON_SECRET?.trim() || null,
        };
  }
  cached = { key, setup };
  return setup;
}

/** Database functions with the server key; errors come back as their code. */
export function serverDb(): Db {
  const admin = createAdminClient();
  return {
    async rpc<T>(fn: string, args?: Record<string, unknown>) {
      const { data, error } = await admin.rpc(fn, args);
      if (error) throw new Error(/^[a-z_]+$/.test(error.message) ? error.message : `${fn}: ${error.message}`);
      return data as T;
    },
  };
}

export type ReadySetup = Extract<CryptoSetup, { ok: true }>;

export function engineFor(setup: ReadySetup, db: Db, seconds: number): Engine {
  return { db, chains: setup.chains, wallets: setup.wallets, cold: setup.cold, limits: setup.limits, deadline: Date.now() + seconds * 1000 };
}

/** One run of the jobs under the lock (one at a time), its report saved for Admin > Crypto wallets. */
export async function runTick(setup: ReadySetup) {
  const db = serverDb();
  if (!(await db.rpc<boolean>('crypto_lease', { p_key: 'tick', p_seconds: 58 }))) return { ok: true, skipped: 'busy' };
  let report: Record<string, unknown>;
  try {
    report = { ...(await tick(engineFor(setup, db, 45))) };
  } catch (err) {
    console.error('[crypto] tick', err);
    report = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    await db.rpc('crypto_release', { p_key: 'tick', p_result: { ...report, at: new Date().toISOString() } });
  } catch (err) {
    console.error('[crypto] release', err);
  }
  return report;
}
