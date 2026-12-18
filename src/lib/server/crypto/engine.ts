// The automatic USDT jobs, run every minute (and when a player has the deposit screen open).
// Server only. The database decides what is due and records every step; this signs and sends.
//
// Safety:
// - every signed transaction is recorded before it is broadcast, and a payout can only be claimed
//   once, so nothing is paid twice; one that may still land is never replaced by a new one;
// - swept USDT goes to the payout wallet (up to its float) or the owner's own wallet, whose address
//   is set on the server only;
// - limits on a single payout and on 24 hours of payouts are set on the server only;
// - a different deposit seed than the one first used stops every job.

import { BroadcastRejected, NETWORKS } from './types.ts';
import type { Chain, Db, Network, Prepared, TxStatus } from './types.ts';
import { fromMicro, minBig, toMicro, usdtText } from './units.ts';
import type { Wallets } from './wallets.ts';

export type Limits = {
  /** The largest payout sent automatically; larger ones are paid by hand. */
  maxPayout: bigint;
  /** The most paid out per network in 24 hours. */
  dailyPayout: bigint;
  /** USDT the payout wallet keeps on hand; swept USDT beyond it goes to the owner's wallet. */
  hotTarget: bigint;
};

export type Engine = {
  db: Db;
  chains: Record<Network, Chain>;
  wallets: Wallets;
  /** The owner's own wallets (where swept USDT goes once the payout wallet is full). */
  cold: Record<Network, string>;
  limits: Limits;
  /** Stop starting new work after this time (epoch ms). */
  deadline: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type Settings = {
  auto: { networks?: Partial<Record<Network, boolean>>; payout_hour?: number };
  rules: { sweep_min?: Partial<Record<Network, number>> };
};

type Target = { address: string; cursor: number | string | null; pending: number | string; network?: Network };
type Due = { due: boolean; sent_24h?: number | string; items?: { id: string; reference: string; destination: string; amount: number | string }[] };
type Sending = { id: string; reference: string; txid: string; raw: string; amount: number | string; sent_at: number };
type Candidate = { address: string; hd_index: number; credited_unswept: number | string };
type ActiveSweep = {
  id: number;
  address: string;
  hd_index: number;
  amount: number | string;
  destination: string;
  state: 'funding' | 'sending';
  gas_txid: string | null;
  txid: string | null;
  raw: string | null;
  created_at: number;
};

export type NetworkReport = {
  scanned: number;
  credited: number;
  paid: number;
  sent: number;
  failed: number;
  sweeps: number;
  swept: number;
  notes: string[];
  errors: string[];
};

export type TickReport = { ok: boolean; error?: string; networks: Partial<Record<Network, NetworkReport | { skipped: string }>> };

// Error texts are kept for the admin to read; an RPC URL in them can carry the provider's key.
const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/\b(?:https?|wss?):\/\/[^\s"'`<>)\]},]+/gi, '<url>').slice(0, 300);
const newReport = (): NetworkReport => ({ scanned: 0, credited: 0, paid: 0, sent: 0, failed: 0, sweeps: 0, swept: 0, notes: [], errors: [] });
const micro = (v: number | string) => toMicro(String(v));
const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const gasName = (network: Network) => (network === 'TRC20' ? 'TRX' : 'BNB');

function clock(e: Engine) {
  const now = e.now ?? Date.now;
  return { now, left: () => e.deadline - now(), sleep: e.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))) };
}

/** The keys the deposit seed gives must be the ones first used, or nothing runs. */
async function keysMatch(e: Pick<Engine, 'db' | 'wallets'>) {
  return e.db.rpc<boolean>('crypto_check_keys', {
    p_tron_hot: e.wallets.hot('TRC20').address,
    p_bsc_hot: e.wallets.hot('BEP20').address,
  });
}

type Step = (e: Engine, network: Network, r: NetworkReport, settings: Settings) => Promise<void>;

/** One run: confirm what is on its way, read deposits, pay what is due, move deposits on. */
export async function tick(e: Engine): Promise<TickReport> {
  if (!(await keysMatch(e))) return { ok: false, error: 'keys_changed', networks: {} };
  const settings = await e.db.rpc<Settings>('crypto_settings');
  const report: TickReport = { ok: true, networks: {} };
  for (const network of NETWORKS) {
    // A network turned off starts nothing new, but still sees through what is on its way.
    const on = settings.auto.networks?.[network] === true;
    const r = newReport();
    for (const step of on ? STEPS : FINISHING) {
      if (clock(e).left() < 5_000) {
        r.notes.push('Out of time; the next run carries on');
        break;
      }
      try {
        await step(e, network, r, settings);
      } catch (err) {
        r.errors.push(`${step.name}: ${message(err)}`);
      }
    }
    const busy = r.paid + r.failed + r.swept > 0 || r.notes.length > 0 || r.errors.length > 0;
    report.networks[network] = on || busy ? r : { skipped: 'off' };
  }
  return report;
}

/** The player's deposit addresses, stored and watched for the next 7 days. */
export async function openAddresses(e: Pick<Engine, 'db' | 'chains' | 'wallets'>, userId: string) {
  if (!(await keysMatch(e))) throw new Error('keys_changed');
  const index = await e.db.rpc<number>('crypto_hd_index', { p_user: userId });
  const tron = e.wallets.deposit('TRC20', index).address;
  const bsc = e.wallets.deposit('BEP20', index).address;
  let block: number | null = null;
  try {
    block = await e.chains.BEP20.startCursor();
  } catch {
    // a little later is fine: the scan then starts from its own head
  }
  await e.db.rpc('crypto_register_addresses', { p_user: userId, p_index: index, p_tron: tron, p_bsc: bsc, p_bsc_block: block });
  return { TRC20: tron, BEP20: bsc };
}

/** Reads one player's addresses now (their deposit screen is open), at most every 10 seconds. */
export async function scanUser(e: Engine, userId: string, networks: Network[]) {
  const targets = await e.db.rpc<(Target & { network: Network })[]>('crypto_user_targets', { p_user: userId, p_gap: 10 });
  const r = newReport();
  for (const network of networks) {
    const mine = targets.filter((t) => t.network === network);
    if (mine.length === 0) continue;
    try {
      await scanAndSettle(e, network, mine, r);
    } catch (err) {
      r.errors.push(message(err));
    }
  }
  return r;
}

// --- deposits -----------------------------------------------------------------------------

async function scanDue(e: Engine, network: Network, r: NetworkReport) {
  const targets = await e.db.rpc<Target[]>('crypto_scan_targets', { p_network: network, p_limit: 40 });
  if (targets.length) await scanAndSettle(e, network, targets, r);
}

async function scanAndSettle(e: Engine, network: Network, targets: Target[], r: NetworkReport) {
  const chain = e.chains[network];
  const { transfers, cursors } = await chain.scan(
    targets.map((t) => ({ address: t.address, cursor: t.cursor === null || t.cursor === undefined ? null : Number(t.cursor) })),
  );
  r.scanned += targets.length;
  const fresh = new Set<string>();
  for (const t of transfers) {
    const isNew = await e.db.rpc<boolean>('crypto_record_transfer', {
      p_network: network,
      p_txid: t.txid,
      p_idx: t.idx,
      p_address: t.to,
      p_from: t.from,
      p_amount: fromMicro(t.micro),
      p_block: t.block,
      p_time: iso(t.time),
    });
    if (isNew) fresh.add(t.to);
  }
  for (const target of targets) {
    if (fresh.has(target.address) || Number(target.pending) > 0) {
      // Credited only if the address really holds it: its balance on the chain right now.
      const balance = await chain.usdtBalance(target.address);
      const settled = await e.db.rpc<{ credited: number | string }>('crypto_settle_address', {
        p_network: network,
        p_address: target.address,
        p_balance: fromMicro(balance),
      });
      if (Number(settled.credited) > 0) r.credited += 1;
    }
    if (cursors[target.address] !== undefined) {
      await e.db.rpc('crypto_scanned', { p_network: network, p_address: target.address, p_cursor: cursors[target.address] });
    }
  }
}

// --- payouts ------------------------------------------------------------------------------

/** Waits up to `ms` for a transaction to land. */
async function settleSoon(e: Engine, chain: Chain, prepared: Prepared, ms: number): Promise<TxStatus> {
  const { now, sleep, left } = clock(e);
  const until = now() + ms;
  let status: TxStatus = 'pending';
  while (now() < until && left() > 4_000) {
    await sleep(2_500);
    status = await chain.status(prepared.txid, prepared.raw);
    if (status === 'success' || status === 'failed') return status;
  }
  return status;
}

/**
 * A node refused a transaction. On TRON it then expires unseen within a minute (found dead later,
 * and replaced). On BNB Smart Chain it would wait forever, so once it is found nowhere it is given
 * up on.
 */
async function refusedForGood(chain: Chain, err: unknown, tx: { txid: string; raw: string | null }) {
  if (!(err instanceof BroadcastRejected) || !chain.sequential) return false;
  const status = await chain.status(tx.txid, tx.raw);
  return status === 'missing' || status === 'dead';
}

async function confirmPayouts(e: Engine, network: Network, r: NetworkReport) {
  const chain = e.chains[network];
  const sending = await e.db.rpc<Sending[]>('crypto_payouts_sending', { p_network: network });
  for (const p of sending) {
    if (clock(e).left() < 4_000) break;
    const status = await chain.status(p.txid, p.raw);
    if (status === 'success') {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: p.id, p_result: 'paid' });
      r.paid += 1;
    } else if (status === 'failed') {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: p.id, p_result: 'failed', p_note: 'The transaction failed on the chain' });
      r.failed += 1;
    } else if (status === 'dead' && !chain.replaceDead) {
      await e.db.rpc('crypto_payout_result', {
        p_withdrawal: p.id,
        p_result: 'failed',
        p_note: `Not found on the chain although the payout wallet has sent past it. Check ${chain.explorer(p.txid)} before retrying`,
      });
      r.failed += 1;
    } else if (status === 'dead') {
      // Provably never sent (expired unseen): back in the queue, paid with a new transaction.
      // Only once it was sent more than 10 minutes ago, however sure the chain looks.
      if (clock(e).now() - Number(p.sent_at) > 10 * 60_000) {
        await e.db.rpc('crypto_payout_result', { p_withdrawal: p.id, p_result: 'requeue', p_note: 'The transaction never reached the chain' });
      }
    } else if (status === 'missing') {
      // Send the very same signed transaction again; it can only land once.
      try {
        await chain.broadcast(p);
      } catch (err) {
        if (await refusedForGood(chain, err, p)) {
          await e.db.rpc('crypto_payout_result', { p_withdrawal: p.id, p_result: 'failed', p_note: `Refused by the network: ${message(err)}` });
          r.failed += 1;
        } else {
          r.notes.push(`${p.reference}: ${message(err)}`);
        }
      }
    }
  }
}

/**
 * On BNB Smart Chain the payout wallet's transactions are numbered, so it sends one at a time:
 * nothing new while a payout or a fee top-up of its own is still on its way.
 */
async function hotBusy(e: Engine, network: Network) {
  if (!e.chains[network].sequential) return false;
  const [sending, sweeps] = await Promise.all([
    e.db.rpc<Sending[]>('crypto_payouts_sending', { p_network: network }),
    e.db.rpc<ActiveSweep[]>('crypto_sweeps_active', { p_network: network }),
  ]);
  return sending.length > 0 || sweeps.some((s) => s.state === 'funding');
}

async function payDue(e: Engine, network: Network, r: NetworkReport) {
  const due = await e.db.rpc<Due>('crypto_payout_due', { p_network: network });
  const items = due.items ?? [];
  if (!due.due || items.length === 0) return;
  const chain = e.chains[network];
  const hot = e.wallets.hot(network);
  if (await hotBusy(e, network)) {
    r.notes.push("Payouts wait for the payout wallet's last transaction to confirm");
    return;
  }
  let usdt = await chain.usdtBalance(hot.address);
  let gas = await chain.gasBalance(hot.address);
  let sent24 = micro(due.sent_24h ?? 0);

  for (const item of items) {
    if (clock(e).left() < 20_000) {
      r.notes.push('Out of time; the next run pays the rest');
      break;
    }
    const amount = micro(item.amount);
    const to = chain.normalize(item.destination);
    if (amount > e.limits.maxPayout) {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: item.id, p_result: 'hold', p_note: "Above the server's automatic payout limit: pay it by hand" });
      continue;
    }
    if (!to || to === hot.address || to === e.cold[network]) {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: item.id, p_result: 'hold', p_note: 'The payout address is not valid on this network' });
      continue;
    }
    if (sent24 + amount > e.limits.dailyPayout) {
      r.notes.push('The 24-hour payout limit is reached; the rest wait');
      break;
    }
    if (amount > usdt) {
      r.notes.push(`The payout wallet is short of USDT: ${usdtText(usdt)} for ${item.reference} (${usdtText(amount)})`);
      break;
    }
    const fee = await chain.usdtFee(hot.address, to, amount);
    if (fee > gas) {
      r.notes.push(`The payout wallet needs ${gasName(network)} for fees`);
      break;
    }

    const prepared = await chain.prepareUsdt(hot, to, amount);
    const claimed = await e.db.rpc<boolean>('crypto_payout_claim', {
      p_withdrawal: item.id,
      p_txid: prepared.txid,
      p_raw: prepared.raw,
      p_from: hot.address,
      p_expires: iso(prepared.expiresAt),
    });
    if (!claimed) continue; // cancelled or changed meanwhile: nothing was sent
    usdt -= amount;
    gas -= fee;
    sent24 += amount;
    try {
      await chain.broadcast(prepared);
    } catch (err) {
      if (await refusedForGood(chain, err, prepared)) {
        await e.db.rpc('crypto_payout_result', { p_withdrawal: item.id, p_result: 'failed', p_note: `Refused by the network: ${message(err)}` });
        r.failed += 1;
      } else {
        // Recorded as on its way: the next run sees whether it landed, can never land, or needs
        // sending again.
        r.notes.push(`${item.reference}: ${err instanceof BroadcastRejected ? 'refused' : 'outcome unknown'}: ${message(err)}`);
      }
      break; // stop here rather than pile up more
    }
    r.sent += 1;
    // TRON confirms in about a minute: the next runs see it. BNB Smart Chain in seconds, and the
    // next payout waits for it.
    if (!chain.sequential) continue;
    const status = await settleSoon(e, chain, prepared, 15_000);
    if (status === 'success') {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: item.id, p_result: 'paid' });
      r.paid += 1;
    } else if (status === 'failed') {
      await e.db.rpc('crypto_payout_result', { p_withdrawal: item.id, p_result: 'failed', p_note: 'The transaction failed on the chain' });
      r.failed += 1;
      break;
    } else {
      r.notes.push(`${item.reference} is on its way; the next payout waits for it`);
      break;
    }
  }
}

// --- sweeps -------------------------------------------------------------------------------

/** Broadcasts a deposit address's USDT transfer; one refused for good ends its sweep. */
async function sendSweep(e: Engine, chain: Chain, id: number, tx: Prepared, r: NetworkReport) {
  try {
    await chain.broadcast(tx);
  } catch (err) {
    if (await refusedForGood(chain, err, tx)) {
      await e.db.rpc('crypto_sweep_update', { p_id: id, p_state: 'failed', p_error: `Refused by the network: ${message(err)}` });
    }
    r.notes.push(`Sweep ${id}: ${message(err)}`);
  }
}

async function sweepTransfer(e: Engine, network: Network, s: { id: number; address: string; hd_index: number; destination: string; amount: bigint }, r: NetworkReport) {
  const chain = e.chains[network];
  const keys = e.wallets.deposit(network, s.hd_index);
  if (keys.address !== s.address) throw new Error('The deposit address does not match the seed');
  const balance = await chain.usdtBalance(s.address);
  const amount = minBig(balance, s.amount);
  if (amount <= 0n) {
    await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'failed', p_error: 'Nothing to move' });
    return;
  }
  const fee = await chain.usdtFee(s.address, s.destination, amount);
  if ((await chain.gasBalance(s.address)) < fee) {
    await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'failed', p_error: 'Not enough for the fee yet; tried again later' });
    return;
  }
  const tx = await chain.prepareUsdt(keys, s.destination, amount);
  await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'sending', p_txid: tx.txid, p_raw: tx.raw, p_amount: fromMicro(amount) });
  await sendSweep(e, chain, s.id, tx, r);
}

async function advanceSweeps(e: Engine, network: Network, r: NetworkReport) {
  const chain = e.chains[network];
  const { now } = clock(e);
  const active = await e.db.rpc<ActiveSweep[]>('crypto_sweeps_active', { p_network: network });
  for (const s of active) {
    if (clock(e).left() < 8_000) break;
    if (s.state === 'funding' && s.gas_txid) {
      const status = await chain.status(s.gas_txid);
      if (status === 'success') {
        await sweepTransfer(e, network, { id: s.id, address: s.address, hd_index: s.hd_index, destination: s.destination, amount: micro(s.amount) }, r);
      } else if (status === 'failed' || ((status === 'missing' || status === 'dead') && now() - s.created_at > 10 * 60_000)) {
        // Extra gas arriving later only stays on our own deposit address.
        await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'failed', p_error: 'The fee top-up did not arrive' });
      }
    } else if (s.state === 'sending' && s.txid) {
      const status = await chain.status(s.txid, s.raw);
      if (status === 'success') {
        await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'done' });
        r.swept += 1;
      } else if (status === 'failed' || status === 'dead') {
        // The USDT is still on the deposit address; a new sweep is started later.
        await e.db.rpc('crypto_sweep_update', { p_id: s.id, p_state: 'failed', p_error: status === 'failed' ? 'Failed on the chain' : 'Never reached the chain' });
      } else if (status === 'missing' && s.raw) {
        await sendSweep(e, chain, s.id, { txid: s.txid, raw: s.raw, expiresAt: null }, r);
      }
    }
  }
}

async function startSweeps(e: Engine, network: Network, r: NetworkReport, settings: Settings) {
  const chain = e.chains[network];
  const min = micro(settings.rules.sweep_min?.[network] ?? 50);
  const candidates = await e.db.rpc<Candidate[]>('crypto_sweep_candidates', { p_network: network, p_min: fromMicro(min), p_limit: 5 });
  if (candidates.length === 0) return;
  const hot = e.wallets.hot(network);
  let hotUsdt = await chain.usdtBalance(hot.address);
  let hotGas = await chain.gasBalance(hot.address);
  // USDT already on its way to the payout wallet counts towards its float.
  const inbound = await e.db.rpc<ActiveSweep[]>('crypto_sweeps_active', { p_network: network });
  for (const s of inbound) if (s.destination === hot.address) hotUsdt += micro(s.amount);
  // The payout wallet pays fee top-ups; on BNB Smart Chain one at a time, after its payouts.
  let mayFund = !(await hotBusy(e, network));

  for (const c of candidates) {
    if (clock(e).left() < 15_000) break;
    const keys = e.wallets.deposit(network, c.hd_index);
    if (keys.address !== c.address) {
      r.errors.push(`Deposit address ${c.address} does not match the seed`);
      continue;
    }
    const credited = micro(c.credited_unswept);
    const balance = await chain.usdtBalance(c.address);
    const amount = minBig(balance, credited);
    if (amount < min) {
      if (balance < credited) r.errors.push(`${c.address} holds ${usdtText(balance)} USDT, less than the ${usdtText(credited)} credited`);
      continue;
    }
    const toHot = hotUsdt + amount <= e.limits.hotTarget;
    const destination = toHot ? hot.address : e.cold[network];
    const fee = await chain.usdtFee(c.address, destination, amount);
    const has = await chain.gasBalance(c.address);

    if (has >= fee) {
      const tx = await chain.prepareUsdt(keys, destination, amount);
      const id = await e.db.rpc<number>('crypto_sweep_start', {
        p_network: network, p_address: c.address, p_amount: fromMicro(amount), p_destination: destination,
        p_kind: toHot ? 'hot' : 'cold', p_state: 'sending', p_txid: tx.txid, p_raw: tx.raw,
      });
      await sendSweep(e, chain, id, tx, r);
    } else {
      // Send the address what the transfer's fee needs first; the next run moves the USDT.
      if (!mayFund) continue;
      const topUp = fee - has;
      if (hotGas < topUp + (await chain.gasTransferFee())) {
        r.notes.push(`The payout wallet needs ${gasName(network)} to pay for moving deposits`);
        break;
      }
      const gasTx = await chain.prepareGas(hot, c.address, topUp);
      const id = await e.db.rpc<number>('crypto_sweep_start', {
        p_network: network, p_address: c.address, p_amount: fromMicro(amount), p_destination: destination,
        p_kind: toHot ? 'hot' : 'cold', p_state: 'funding', p_gas_txid: gasTx.txid, p_gas_amount: topUp.toString(),
      });
      try {
        await chain.broadcast(gasTx);
      } catch (err) {
        if (err instanceof BroadcastRejected) {
          await e.db.rpc('crypto_sweep_update', { p_id: id, p_state: 'failed', p_error: message(err) });
        }
        r.notes.push(`Fee top-up for ${c.address}: ${message(err)}`);
        continue;
      }
      hotGas -= topUp;
      if (chain.sequential) mayFund = false;
    }
    r.sweeps += 1;
    if (toHot) hotUsdt += amount;
  }
}

const STEPS: Step[] = [confirmPayouts, advanceSweeps, scanDue, payDue, startSweeps];
const FINISHING: Step[] = [confirmPayouts, advanceSweeps];

/** The payout wallets' balances and what a transfer costs now, for the admin. */
export async function walletStatus(e: Pick<Engine, 'chains' | 'wallets' | 'cold'>) {
  const out: Partial<Record<Network, unknown>> = {};
  for (const network of NETWORKS) {
    const chain = e.chains[network];
    const hot = e.wallets.hot(network);
    try {
      const [usdt, gas, fee] = await Promise.all([
        chain.usdtBalance(hot.address),
        chain.gasBalance(hot.address),
        chain.usdtFee(hot.address, e.cold[network], 10_000_000n),
      ]);
      out[network] = { hot: hot.address, cold: e.cold[network], usdt: fromMicro(usdt), gas: gas.toString(), transfer_fee: fee.toString() };
    } catch (err) {
      out[network] = { hot: hot.address, cold: e.cold[network], error: message(err) };
    }
  }
  return out;
}
