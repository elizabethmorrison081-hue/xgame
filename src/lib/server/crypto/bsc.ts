// BNB Smart Chain: USDT (BEP-20) through JSON-RPC nodes. Server only.
//
// Transactions are built and signed here (a node only relays them and can't change them), then
// sent and looked up through one node. Deposits are read as USDT Transfer logs to our addresses,
// a few blocks behind the head, through another, because the official nodes don't serve log
// searches.

import { dataSlice, getAddress, id, Interface, isAddress, JsonRpcProvider, keccak256, Transaction, Wallet, zeroPadValue } from 'ethers';
import type { TransactionReceipt } from 'ethers';
import { BroadcastRejected } from './types.ts';
import type { Chain, Incoming, Keys, Prepared, ScanTarget, TxStatus } from './types.ts';

export const BSC_USDT = '0x55d398326f99059fF775485246999027B3197955';
/** Sends and looks up transactions (BNB Chain's own public node). */
export const DEFAULT_BSC_RPC = 'https://bsc-dataseed.bnbchain.org';
/** Searches USDT transfers for deposits. */
export const DEFAULT_BSC_LOGS_RPC = 'https://bsc-rpc.publicnode.com';
const CHAIN_ID = 56n;
const TRANSFER_TOPIC = id('Transfer(address,address,uint256)');
// BEP-20 USDT has 18 decimals; amounts here are 6.
const SCALE = 10n ** 12n;
// Blocks a deposit must be under before it counts, blocks read in one go, and in one go for a
// single address that is far behind (the free public node allows 50,000).
const CONFIRMATIONS = 15;
const MAX_RANGE = 5000;
const CATCH_UP_RANGE = 50_000;
const ADDRESSES_PER_QUERY = 50;
const usdt = new Interface(['function transfer(address to, uint256 amount) returns (bool)', 'function balanceOf(address who) view returns (uint256)']);

const errorText = (err: unknown) => {
  const e = err as { info?: { responseBody?: string }; shortMessage?: string; message?: string } | null;
  return String(e?.info?.responseBody ?? e?.shortMessage ?? e?.message ?? err);
};

/** Some nodes answer a lookup of a hash they don't know with null, some refuse it ("archive"). */
async function orNull<T>(lookup: Promise<T | null>): Promise<T | null> {
  try {
    return await lookup;
  } catch (err) {
    if (/archive|not found|unknown transaction/i.test(errorText(err))) return null;
    throw err;
  }
}

export function createBsc(options: { rpcUrl?: string; logsRpcUrl?: string } = {}): Chain {
  const make = (url: string) => new JsonRpcProvider(url, Number(CHAIN_ID), { staticNetwork: true, batchMaxCount: 1 });
  const provider = make(options.rpcUrl || DEFAULT_BSC_RPC);
  const logs = make(options.logsRpcUrl || DEFAULT_BSC_LOGS_RPC);

  async function gasPrice() {
    const price = BigInt(await provider.send('eth_gasPrice', []));
    // Never below 0.05 gwei, the network's floor.
    return price < 50_000_000n ? 50_000_000n : price;
  }

  async function estimateTransfer(from: string, to: string, micro: bigint) {
    const data = usdt.encodeFunctionData('transfer', [to, micro * SCALE]);
    try {
      return await provider.estimateGas({ from, to: BSC_USDT, data });
    } catch {
      // The sender may not hold the USDT yet (estimates run before funding): a plain transfer's cost.
      return 65_000n;
    }
  }

  async function sign(keys: Keys, request: { to: string; data: string; value: bigint; gasLimit: bigint }): Promise<Prepared> {
    const wallet = new Wallet(`0x${keys.privateKey}`);
    if (wallet.address !== keys.address) throw new Error('Key and address do not match');
    const nonce = await provider.getTransactionCount(wallet.address, 'pending');
    const tx = Transaction.from({
      type: 0,
      chainId: CHAIN_ID,
      nonce,
      to: request.to,
      data: request.data,
      value: request.value,
      gasLimit: request.gasLimit,
      gasPrice: await gasPrice(),
    });
    const raw = await wallet.signTransaction(tx);
    return { txid: keccak256(raw), raw, expiresAt: null };
  }

  /** The receipt from either node (two operators: one that lost it can't hide it). */
  async function receipt(txid: string): Promise<TransactionReceipt | null> {
    return (await orNull(provider.getTransactionReceipt(txid))) ?? (await orNull(logs.getTransactionReceipt(txid)));
  }

  async function fromReceipt(txid: string): Promise<TxStatus | null> {
    const r = await receipt(txid);
    if (!r) return null;
    if ((await provider.getBlockNumber()) - r.blockNumber < 3) return 'pending';
    return r.status === 1 ? 'success' : 'failed';
  }

  const chain: Chain = {
    network: 'BEP20',
    // Transactions from one wallet are numbered (nonces): the payout wallet sends one at a time.
    sequential: true,
    // A payout that can't be found although its number was used goes to an admin, never resent.
    replaceDead: false,

    normalize(address) {
      const a = address.trim();
      if (!/^0x[0-9a-fA-F]{40}$/.test(a) || !isAddress(a)) return null;
      const checksummed = getAddress(a);
      return /^0x0{40}$/i.test(checksummed) ? null : checksummed;
    },

    async usdtBalance(address) {
      const data = usdt.encodeFunctionData('balanceOf', [address]);
      return BigInt(await provider.call({ to: BSC_USDT, data })) / SCALE;
    },

    async gasBalance(address) {
      return provider.getBalance(address);
    },

    async usdtFee(from, to, micro) {
      const gas = await estimateTransfer(from, to, micro);
      return ((gas * 13n) / 10n) * (await gasPrice());
    },

    async gasTransferFee() {
      return 21_000n * (await gasPrice());
    },

    async prepareUsdt(keys, to, micro) {
      if (micro <= 0n) throw new Error('Nothing to send');
      const gas = await estimateTransfer(keys.address, to, micro);
      const gasLimit = (gas * 13n) / 10n < 60_000n ? 60_000n : (gas * 13n) / 10n;
      const prepared = await sign(keys, { to: BSC_USDT, data: usdt.encodeFunctionData('transfer', [to, micro * SCALE]), value: 0n, gasLimit });
      // What was signed is exactly that transfer.
      const check = Transaction.from(prepared.raw);
      const args = usdt.decodeFunctionData('transfer', check.data);
      if (check.to !== BSC_USDT || getAddress(args[0]) !== getAddress(to) || args[1] !== micro * SCALE || check.value !== 0n || check.chainId !== CHAIN_ID) {
        throw new Error('Signed transaction does not match the transfer');
      }
      return prepared;
    },

    async prepareGas(keys, to, wei) {
      if (wei <= 0n || wei > 10n ** 17n) throw new Error('A BNB top-up must be between 0 and 0.1 BNB');
      return sign(keys, { to, data: '0x', value: wei, gasLimit: 21_000n });
    },

    async broadcast({ txid, raw }) {
      try {
        await provider.broadcastTransaction(raw);
      } catch (err) {
        const message = errorText(err);
        if (/already known|known transaction|already imported|already exists/i.test(message)) return;
        if (/nonce too low/i.test(message)) {
          // Either this very transaction is already in, or another one used its number.
          if (await receipt(txid)) return;
          throw new BroadcastRejected(message.slice(0, 300));
        }
        if (/insufficient funds|intrinsic gas|gas too low|underpriced|invalid sender|exceeds block gas limit|invalid chain|replacement/i.test(message)) {
          throw new BroadcastRejected(message.slice(0, 300));
        }
        throw err;
      }
    },

    async status(txid: string, raw?: string | null): Promise<TxStatus> {
      const known = await fromReceipt(txid);
      if (known) return known;
      if (await orNull(provider.getTransaction(txid))) return 'pending';
      if (!raw) return 'missing';
      const tx = Transaction.from(raw);
      if (!tx.from || (await provider.getTransactionCount(tx.from, 'latest')) <= tx.nonce) return 'missing';
      // Its number is used: by this transaction (receipt not found yet) or by another one.
      // Asked again, of both nodes, before calling it dead.
      const again = await fromReceipt(txid);
      if (again) return again;
      if ((await orNull(provider.getTransaction(txid))) || (await orNull(logs.getTransaction(txid)))) return 'pending';
      return 'dead';
    },

    async startCursor() {
      return logs.getBlockNumber();
    },

    async scan(targets: ScanTarget[]) {
      const transfers: Incoming[] = [];
      const cursors: Record<string, number> = {};
      if (targets.length === 0) return { transfers, cursors };
      const safe = (await logs.getBlockNumber()) - CONFIRMATIONS;
      const startOf = (t: ScanTarget) => (t.cursor ?? safe - 200) + 1;
      const search = async (chunk: ScanTarget[], fromBlock: number, toBlock: number) => {
        const wanted = new Map(chunk.map((t) => [t.address.toLowerCase(), t]));
        const found = await logs.getLogs({
          address: BSC_USDT,
          topics: [TRANSFER_TOPIC, null, chunk.map((t) => zeroPadValue(t.address, 32))],
          fromBlock,
          toBlock,
        });
        for (const log of found) {
          const target = wanted.get(getAddress(dataSlice(log.topics[2], 12)).toLowerCase());
          if (!target || log.blockNumber < startOf(target) || getAddress(log.address) !== BSC_USDT || log.removed) continue;
          transfers.push({
            txid: log.transactionHash,
            idx: log.index,
            to: target.address,
            from: getAddress(dataSlice(log.topics[1], 12)),
            micro: BigInt(log.data) / SCALE,
            block: log.blockNumber,
            time: null,
          });
        }
      };

      // Addresses read recently: together, up to the head.
      const current = targets.filter((t) => startOf(t) > safe - MAX_RANGE);
      const from = current.length ? Math.min(...current.map(startOf)) : safe + 1;
      for (let i = 0; i < current.length && from <= safe; i += ADDRESSES_PER_QUERY) {
        await search(current.slice(i, i + ADDRESSES_PER_QUERY), from, safe);
      }
      for (const t of current) cursors[t.address] = Math.max(t.cursor ?? 0, safe);

      // Addresses not read for a while (not watched for a week): a few at a time, each on its own
      // and in big steps, so they don't hold up the others. The rest wait for the next look.
      for (const t of targets.filter((x) => startOf(x) <= safe - MAX_RANGE).slice(0, 3)) {
        for (let range = CATCH_UP_RANGE; ; range = Math.floor(range / 2)) {
          const to = Math.min(safe, startOf(t) + range - 1);
          try {
            await search([t], startOf(t), to);
            cursors[t.address] = to;
            break;
          } catch {
            if (range <= MAX_RANGE) break; // left for the next look
          }
        }
      }
      return { transfers, cursors };
    },

    explorer(txid) {
      return `https://bscscan.com/tx/${txid}`;
    },
  };
  return chain;
}
