// Shared types for the automatic USDT deposits and payouts. Server only.
//
// Amounts of USDT are bigint "micro" units (6 decimals), the way TRC-20 USDT counts; BEP-20 USDT
// (18 decimals) is converted at the edge. Gas is in the chain's own unit: sun (TRX) or wei (BNB).

export type Network = 'TRC20' | 'BEP20';
export const NETWORKS: readonly Network[] = ['TRC20', 'BEP20'];

/** Calls a database function with the server key. */
export type Db = {
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
};

export type Keys = { address: string; privateKey: string };

/** A signed transaction, kept so it can be broadcast again (it is idempotent) until it lands. */
export type Prepared = { txid: string; raw: string; expiresAt: number | null };

/**
 * success / failed: in a block. pending: known to the network, not in a block yet. missing: not
 * found (send it again). dead: not found and can never be included now (expired on TRON; its
 * nonce used by another transaction on BNB Smart Chain), so it is safe to make a new one.
 */
export type TxStatus = 'pending' | 'success' | 'failed' | 'missing' | 'dead';

/** A USDT transfer into one of our addresses, as read from the chain. */
export type Incoming = {
  txid: string;
  /** Position of the transfer in its transaction (log index), so two in one transaction stay apart. */
  idx: number;
  to: string;
  from: string | null;
  micro: bigint;
  block: number | null;
  time: number | null;
};

export type ScanTarget = { address: string; cursor: number | null };

/** What one network needs: reading balances and transfers, and signing and sending. */
export interface Chain {
  network: Network;
  /** Transactions from one wallet are numbered in order (BNB Smart Chain): the payout wallet sends one at a time. */
  sequential: boolean;
  /** A payout found dead may be replaced by a new transaction automatically (TRON); otherwise it goes to an admin. */
  replaceDead: boolean;
  /** The address in its canonical form, or null when it is not a valid address on this chain. */
  normalize(address: string): string | null;
  usdtBalance(address: string): Promise<bigint>;
  gasBalance(address: string): Promise<bigint>;
  /** Gas (sun / wei) that sending `micro` USDT from `from` to `to` costs, with a margin. */
  usdtFee(from: string, to: string, micro: bigint): Promise<bigint>;
  /** Gas for a plain TRX / BNB transfer (what a top-up costs the payout wallet). */
  gasTransferFee(): Promise<bigint>;
  /** Signs a USDT transfer, checking the built transaction is exactly that transfer. Not sent. */
  prepareUsdt(keys: Keys, to: string, micro: bigint): Promise<Prepared>;
  /** Signs a TRX / BNB transfer for a sweep's fee. Not sent. */
  prepareGas(keys: Keys, to: string, amount: bigint): Promise<Prepared>;
  /** Sends a signed transaction (again is fine). Throws BroadcastRejected when the network refuses it. */
  broadcast(prepared: Pick<Prepared, 'txid' | 'raw'>): Promise<void>;
  /** Where a transaction is; `raw` (the signed transaction) tells a dead one from a missing one. */
  status(txid: string, raw?: string | null): Promise<TxStatus>;
  /** Where reading a new address starts (BNB Smart Chain: the current block); null: from an hour ago. */
  startCursor(): Promise<number | null>;
  /** New transfers into the targets, and how far each target was read. */
  scan(targets: ScanTarget[]): Promise<{ transfers: Incoming[]; cursors: Record<string, number> }>;
  /** Where to look at a transaction. */
  explorer(txid: string): string;
}

/** The network refused the transaction outright: it was not accepted and will not land. */
export class BroadcastRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BroadcastRejected';
  }
}
