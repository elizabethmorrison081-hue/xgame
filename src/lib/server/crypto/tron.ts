// TRON: USDT (TRC-20) through TronGrid. Server only.
//
// Transactions are built by the TronGrid node, so before signing we check the result is exactly
// what was asked (TronWeb rebuilds it from the request and compares; we also check each field),
// and sign locally. Deposits are read from TronGrid's confirmed (solidified) transfer list.

import { TronWeb } from 'tronweb';
import { BroadcastRejected } from './types.ts';
import type { Chain, Incoming, Keys, Prepared, ScanTarget, TxStatus } from './types.ts';

export const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const DEFAULT_HOST = 'https://api.trongrid.io';
// Energy a USDT transfer uses when the estimate can't be had (a first transfer to a new holder).
const FALLBACK_ENERGY = 135_000;
// Bandwidth and the 1 TRX that activating a new account costs, in sun.
const BANDWIDTH_SUN = 400_000n;
const ACTIVATION_SUN = 1_100_000n;
// The most TRX (in sun) a USDT transfer may burn in fees.
const MAX_FEE_LIMIT = 100_000_000;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});

const BASE58 = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const toHex = (address: string) => TronWeb.address.toHex(address).toLowerCase();

/** A "slow down" answer from TronGrid (HTTP 429, or its message in the body). */
function rateLimited(err: unknown) {
  const e = err as { status?: number; response?: { status?: number; data?: unknown }; message?: string } | null;
  return e?.status === 429 || e?.response?.status === 429 || /rate exceeded|status code 429/i.test(String(e?.message ?? ''));
}

/** ABI data of transfer(to, amount): selector + address (20 bytes, no 41) + amount, 32 bytes each. */
export function transferData(to: string, micro: bigint) {
  const address = toHex(to).replace(/^41/, '').padStart(64, '0');
  return `a9059cbb${address}${micro.toString(16).padStart(64, '0')}`;
}

/** Throws unless `tx` is a single USDT transfer of `micro` from `from` to `to`. */
export function checkUsdtTransfer(tx: Raw, from: string, to: string, micro: bigint) {
  const raw = obj(tx.raw_data);
  const contracts = Array.isArray(raw.contract) ? raw.contract : [];
  const c = obj(contracts[0]);
  const value = obj(obj(c.parameter).value);
  const ok =
    contracts.length === 1 &&
    c.type === 'TriggerSmartContract' &&
    String(value.owner_address ?? '').toLowerCase() === toHex(from) &&
    String(value.contract_address ?? '').toLowerCase() === toHex(TRON_USDT) &&
    String(value.data ?? '').toLowerCase() === transferData(to, micro) &&
    !value.call_value &&
    !value.call_token_value &&
    // It can burn at most 100 TRX in fees.
    Number(raw.fee_limit ?? Infinity) <= MAX_FEE_LIMIT &&
    typeof tx.txID === 'string' &&
    /^[0-9a-f]{64}$/i.test(tx.txID);
  if (!ok) throw new Error('The node returned a different transaction than requested');
}

/** Throws unless `tx` is a single TRX transfer of `sun` from `from` to `to`. */
export function checkTrxTransfer(tx: Raw, from: string, to: string, sun: bigint) {
  const raw = obj(tx.raw_data);
  const contracts = Array.isArray(raw.contract) ? raw.contract : [];
  const c = obj(contracts[0]);
  const value = obj(obj(c.parameter).value);
  const ok =
    contracts.length === 1 &&
    c.type === 'TransferContract' &&
    String(value.owner_address ?? '').toLowerCase() === toHex(from) &&
    String(value.to_address ?? '').toLowerCase() === toHex(to) &&
    BigInt(String(value.amount ?? '0')) === sun &&
    typeof tx.txID === 'string';
  if (!ok) throw new Error('The node returned a different transaction than requested');
}

/**
 * Whether TronGrid takes an API key: ok, invalid (TronGrid refuses it, and then refuses every
 * request made with it), or unreachable (no answer either way).
 */
export async function checkTronGridKey(apiKey: string, host = DEFAULT_HOST): Promise<'ok' | 'invalid' | 'unreachable'> {
  try {
    const res = await fetch(`${host.replace(/\/+$/, '')}/wallet/getnowblock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'TRON-PRO-API-KEY': apiKey.trim() },
      body: '{}',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) return 'invalid';
    const body = obj(await res.json().catch(() => ({})));
    return res.ok && body.blockID ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

export function createTron(options: { apiKey?: string | null; host?: string } = {}): Chain {
  const host = (options.host ?? DEFAULT_HOST).replace(/\/+$/, '');
  const headers: Record<string, string> = options.apiKey ? { 'TRON-PRO-API-KEY': options.apiKey } : {};
  const tw = new TronWeb({ fullHost: host, headers });
  let fees: { at: number; energySun: bigint } | null = null;

  // TronGrid allows 3 requests a second without an API key (and pauses an address that asks
  // faster for 5 seconds), more with one: requests are spaced out, and retried after a pause.
  const gap = options.apiKey ? 100 : 400;
  let nextSlot = 0;
  async function api<T>(request: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const now = Date.now();
      const wait = Math.max(0, nextSlot - now);
      nextSlot = Math.max(now, nextSlot) + gap;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        return await request();
      } catch (err) {
        if (attempt >= 2 || !rateLimited(err)) throw err;
        nextSlot = Date.now() + 5_500;
      }
    }
  }

  /** Sun per unit of energy (chain parameter), kept for 10 minutes. */
  async function energyPrice() {
    if (fees && Date.now() - fees.at < 600_000) return fees.energySun;
    const params = await api(() => tw.trx.getChainParameters());
    const energy = params.find((p) => p.key === 'getEnergyFee')?.value;
    fees = { at: Date.now(), energySun: BigInt(energy ?? 210) };
    return fees.energySun;
  }

  async function constantCall(selector: string, parameters: { type: string; value: string }[], from: string) {
    return obj(await api(() => tw.transactionBuilder.triggerConstantContract(TRON_USDT, selector, {}, parameters, from)));
  }

  /** In a block that isn't solidified yet. */
  async function seenUnconfirmed(txid: string) {
    if (obj(await api(() => tw.trx.getUnconfirmedTransactionInfo(txid))).id) return true;
    try {
      return Boolean(obj(await api(() => tw.trx.getTransaction(txid))).txID);
    } catch {
      return false; // "Transaction not found"
    }
  }

  async function getJson(url: string): Promise<Raw> {
    return api(async () => {
      const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw Object.assign(new Error(`TronGrid ${res.status}`), { status: res.status });
      return obj(await res.json());
    });
  }

  const chain: Chain = {
    network: 'TRC20',
    // Each transaction stands alone and expires a minute after it is made.
    sequential: false,
    replaceDead: true,

    normalize(address) {
      const a = address.trim();
      return BASE58.test(a) && TronWeb.isAddress(a) ? a : null;
    },

    async usdtBalance(address) {
      // Read as the USDT contract itself, which always exists (a new address doesn't yet).
      const r = await constantCall('balanceOf(address)', [{ type: 'address', value: address }], TRON_USDT);
      if (!obj(r.result).result) throw new Error('TRON balanceOf failed');
      const hex = Array.isArray(r.constant_result) ? String(r.constant_result[0] ?? '') : '';
      return hex ? BigInt(`0x${hex}`) : 0n;
    },

    async gasBalance(address) {
      return BigInt(await api(() => tw.trx.getBalance(address)));
    },

    async usdtFee(from, to, micro) {
      let energy = FALLBACK_ENERGY;
      try {
        const r = await constantCall('transfer(address,uint256)', [{ type: 'address', value: to }, { type: 'uint256', value: micro.toString() }], from);
        const used = Number(r.energy_used ?? 0) + Number(r.energy_penalty ?? 0);
        if (obj(r.result).result && used > 0) energy = Math.max(used, 30_000);
      } catch {
        // keep the fallback
      }
      let own = 0;
      try {
        const res = obj(await api(() => tw.trx.getAccountResources(from)));
        own = Math.max(0, Number(res.EnergyLimit ?? 0) - Number(res.EnergyUsed ?? 0));
      } catch {
        // an account that doesn't exist yet has none
      }
      const needed = BigInt(Math.max(0, energy - own)) * (await energyPrice());
      return ((needed + BANDWIDTH_SUN) * 115n) / 100n;
    },

    async gasTransferFee() {
      return ACTIVATION_SUN + BANDWIDTH_SUN;
    },

    async prepareUsdt(keys: Keys, to: string, micro: bigint): Promise<Prepared> {
      const feeLimit = Number(await chain.usdtFee(keys.address, to, micro)) * 2;
      const built = obj(
        await api(() =>
          tw.transactionBuilder.triggerSmartContract(
            TRON_USDT,
            'transfer(address,uint256)',
            { feeLimit: Math.min(Math.max(feeLimit, 30_000_000), MAX_FEE_LIMIT), callValue: 0 },
            [{ type: 'address', value: to }, { type: 'uint256', value: micro.toString() }],
            keys.address,
          ),
        ),
      );
      if (!obj(built.result).result || !built.transaction) throw new Error('TronGrid could not build the transfer');
      const tx = obj(built.transaction);
      checkUsdtTransfer(tx, keys.address, to, micro);
      const signed = obj(await tw.trx.sign(tx as never, keys.privateKey));
      return { txid: String(signed.txID), raw: JSON.stringify(signed), expiresAt: Number(obj(signed.raw_data).expiration) || null };
    },

    async prepareGas(keys: Keys, to: string, sun: bigint): Promise<Prepared> {
      if (sun <= 0n || sun > 1_000_000_000n) throw new Error('A TRX top-up must be between 0 and 1,000 TRX');
      const tx = obj(await api(() => tw.transactionBuilder.sendTrx(to, Number(sun), keys.address)));
      checkTrxTransfer(tx, keys.address, to, sun);
      const signed = obj(await tw.trx.sign(tx as never, keys.privateKey));
      return { txid: String(signed.txID), raw: JSON.stringify(signed), expiresAt: Number(obj(signed.raw_data).expiration) || null };
    },

    async broadcast({ raw }) {
      const r = obj(await api(() => tw.trx.sendRawTransaction(JSON.parse(raw))));
      if (r.result === true || r.code === 'DUP_TRANSACTION_ERROR') return;
      let message = String(r.message ?? '');
      if (/^[0-9a-f]+$/i.test(message)) message = TronWeb.toUtf8(message);
      throw new BroadcastRejected(`${String(r.code ?? 'REJECTED')}: ${message}`.slice(0, 300));
    },

    async status(txid: string, raw?: string | null): Promise<TxStatus> {
      // Final once it is in a solidified block (about a minute after it is sent).
      const info = obj(await api(() => tw.trx.getTransactionInfo(txid)));
      if (info.id) {
        const receipt = obj(info.receipt);
        if (info.result === 'FAILED' || (receipt.result && receipt.result !== 'SUCCESS')) return 'failed';
        return 'success';
      }
      if (await seenUnconfirmed(txid)) return 'pending';
      // Not found and well past its expiry: it can never be included now. Asked a second time
      // first, so one node that is behind can't make a sent payout look lost.
      const expiration = raw ? Number(obj(obj(JSON.parse(raw)).raw_data).expiration) : NaN;
      if (!Number.isFinite(expiration) || Date.now() < expiration + 10 * 60_000) return 'missing';
      if (obj(await api(() => tw.trx.getTransactionInfo(txid))).id || (await seenUnconfirmed(txid))) return 'pending';
      return 'dead';
    },

    async startCursor() {
      return null;
    },

    async scan(targets: ScanTarget[]) {
      const transfers: Incoming[] = [];
      const cursors: Record<string, number> = {};
      for (const target of targets) {
        try {
          const since = Math.max(0, (target.cursor ?? Date.now() - 3_600_000) - 10 * 60_000);
          const seen = new Map<string, number>();
          let url =
            `${host}/v1/accounts/${target.address}/transactions/trc20?only_confirmed=true&only_to=true&limit=200` +
            `&contract_address=${TRON_USDT}&order_by=block_timestamp,asc&min_timestamp=${since}`;
          let latest = 0;
          for (let page = 0; page < 5 && url; page++) {
            const body = await getJson(url);
            const rows = Array.isArray(body.data) ? body.data.map(obj) : [];
            for (const row of rows) {
              latest = Math.max(latest, Number(row.block_timestamp) || 0);
              if (row.type !== 'Transfer' || obj(row.token_info).address !== TRON_USDT || row.to !== target.address) continue;
              const txid = String(row.transaction_id ?? '');
              const idx = seen.get(txid) ?? 0;
              seen.set(txid, idx + 1);
              transfers.push({
                txid,
                idx,
                to: target.address,
                from: typeof row.from === 'string' ? row.from : null,
                micro: BigInt(String(row.value ?? '0')),
                block: null,
                time: Number(row.block_timestamp) || null,
              });
            }
            const fingerprint = obj(body.meta).fingerprint;
            url = fingerprint ? `${url.replace(/&fingerprint=[^&]*/, '')}&fingerprint=${encodeURIComponent(String(fingerprint))}` : '';
          }
          // Confirmed data lags about a minute; the next look starts 10 minutes before this point.
          // With more pages left (a flood of transfers), only as far as was read.
          cursors[target.address] = Math.max(target.cursor ?? 0, url ? latest : Date.now() - 3 * 60_000);
        } catch {
          // Left out of `cursors`: this address is looked at again on the next run.
        }
      }
      return { transfers, cursors };
    },

    explorer(txid) {
      return `https://tronscan.org/#/transaction/${txid}`;
    },
  };
  return chain;
}
