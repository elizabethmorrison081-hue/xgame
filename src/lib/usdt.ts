// Automatic USDT (TRC-20 and BEP-20): names, explorer links and amounts, for the screens.

export type UsdtNetwork = 'TRC20' | 'BEP20';
export const USDT_NETWORKS: readonly UsdtNetwork[] = ['TRC20', 'BEP20'];

export const NETWORK_NAMES: Record<UsdtNetwork, string> = {
  TRC20: 'TRON (TRC-20)',
  BEP20: 'BNB Smart Chain (BEP-20)',
};

/** The coin that pays a network's fees. */
export const GAS_COIN: Record<UsdtNetwork, { symbol: string; decimals: number }> = {
  TRC20: { symbol: 'TRX', decimals: 6 },
  BEP20: { symbol: 'BNB', decimals: 18 },
};

export const isUsdtNetwork = (v: unknown): v is UsdtNetwork => v === 'TRC20' || v === 'BEP20';

/** The payout method a network's withdrawals use, and back. */
export const METHOD_NETWORK: Record<string, UsdtNetwork> = { usdt_trc20: 'TRC20', usdt_bep20: 'BEP20' };

export function txLink(network: UsdtNetwork, txid: string) {
  return network === 'TRC20' ? `https://tronscan.org/#/transaction/${txid}` : `https://bscscan.com/tx/${txid}`;
}

export function addressLink(network: UsdtNetwork, address: string) {
  return network === 'TRC20' ? `https://tronscan.org/#/address/${address}` : `https://bscscan.com/address/${address}`;
}

/** "0x55d3…7955" */
export const shortHash = (value: string, head = 6, tail = 4) => (value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value);

/** "16:00" */
export const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/**
 * The USDT a withdrawal of `ghs` sends, as the database works it out when it is requested: the
 * amount less the withdrawal fee, in USD, less the network fee, rounded down to cents.
 */
export function usdtFor(ghs: number, feeRate: number, fx: number, networkFee: number) {
  const fee = Math.round(ghs * feeRate * 100) / 100;
  if (!(fx > 0)) return 0;
  return Math.floor(((ghs - fee) / fx - networkFee) * 100 + 1e-9) / 100;
}

/** A balance in sun / wei as a short number of TRX / BNB. */
export function gasText(network: UsdtNetwork, raw: string | number | null | undefined) {
  if (raw === null || raw === undefined || raw === '') return '—';
  try {
    const value = BigInt(String(raw));
    const { decimals, symbol } = GAS_COIN[network];
    const whole = Number(value / 10n ** BigInt(decimals - 6)) / 1e6;
    return `${whole.toLocaleString('en-US', { maximumFractionDigits: network === 'TRC20' ? 2 : 6 })} ${symbol}`;
  } catch {
    return '—';
  }
}
