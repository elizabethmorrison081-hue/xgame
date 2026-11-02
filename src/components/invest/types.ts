export type Pool = {
  id: string;
  name: string;
  blurb: string;
  tag: string;
  daily_rate: number;
  term_days: number;
  min_stake: number;
  max_stake: number | null;
  capacity: number;
  compounding: boolean;
  filled: number;
};

export type ActiveStake = {
  id: string;
  pool_id: string;
  pool_name: string;
  amount: number;
  daily_rate: number;
  term_days: number;
  compounding: boolean;
  started_at: number;
  matures_at: number;
  last_harvest_at: number;
  harvested: number;
  unclaimed: number;
};

export type ClosedStake = {
  id: string;
  pool_id: string;
  pool_name: string;
  amount: number;
  daily_rate: number;
  term_days: number;
  started_at: number;
  closed_at: number;
  harvested: number;
};

export type InvestState = {
  server_time: number;
  pools: Pool[];
  active: ActiveStake[];
  history: ClosedStake[];
  totals: {
    invested: number;
    returns: number;
    active_count: number;
    daily_profit: number;
    unclaimed: number;
    next_maturity: number | null;
  };
  balance: number;
};

const DAY_MS = 86_400_000;

/** Yield a stake has earned since its last harvest, at time `at` (same formula as the database). */
export function accruedAt(stake: ActiveStake, at: number) {
  const days = Math.max(0, (Math.min(at, stake.matures_at) - stake.last_harvest_at) / DAY_MS);
  return stake.compounding
    ? stake.amount * (Math.pow(1 + stake.daily_rate, days) - 1)
    : stake.amount * stake.daily_rate * days;
}

/** Profit over a full term for a stake of `amount`. */
export function termProfit(pool: Pick<Pool, 'daily_rate' | 'term_days' | 'compounding'>, amount: number) {
  return pool.compounding
    ? amount * (Math.pow(1 + pool.daily_rate, pool.term_days) - 1)
    : amount * pool.daily_rate * pool.term_days;
}

/** "06d 14h 22m 45s" */
export function countdown(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 86400))}d ${pad(Math.floor((s % 86400) / 3600))}h ${pad(Math.floor((s % 3600) / 60))}m ${pad(s % 60)}s`;
}
