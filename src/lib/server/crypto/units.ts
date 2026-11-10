// USDT amounts as bigint micro units (6 decimals), and back.

export const MICRO = 1_000_000n;

/** "12.3456789" or 12.34 -> 12345678n (extra decimals are dropped, never rounded up). */
export function toMicro(value: string | number): bigint {
  const text = typeof value === 'number' ? value.toFixed(6) : value.trim();
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) throw new Error(`not an amount: ${value}`);
  const whole = BigInt(match[1]);
  const frac = (match[2] ?? '').slice(0, 6).padEnd(6, '0');
  return whole * MICRO + BigInt(frac);
}

/** 12345678n -> "12.345678" */
export function fromMicro(micro: bigint): string {
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const text = `${abs / MICRO}.${(abs % MICRO).toString().padStart(6, '0')}`;
  return negative ? `-${text}` : text;
}

/** For messages: 12345678n -> "12.35". */
export const usdtText = (micro: bigint) => Number(fromMicro(micro)).toFixed(2);

export const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
export const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);
