'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { formatMoney, formatWhole } from '@/lib/money';
import { accruedAt, countdown, type ActiveStake } from './types';

type HarvestState = 'idle' | 'harvesting' | 'claimed';

type PortfolioCardProps = {
  stakes: ActiveStake[];
  invested: number;
  returns: number;
  dailyProfit: number;
  /** server time - local time, so the numbers tick from the server's clock. */
  clockOffset: number;
  fx: number;
  onHarvest: () => Promise<boolean>;
};

/** The player's staking at a glance: yield ticking up live with a one-tap harvest, then the totals. */
export function PortfolioCard({ stakes, invested, returns, dailyProfit, clockOffset, fx, onHarvest }: PortfolioCardProps) {
  const [now, setNow] = useState(() => Date.now() + clockOffset);
  const [harvest, setHarvest] = useState<HarvestState>('idle');

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + clockOffset), 1000);
    return () => clearInterval(id);
  }, [clockOffset]);

  useEffect(() => {
    if (harvest !== 'claimed') return;
    const id = setTimeout(() => setHarvest('idle'), 2000);
    return () => clearTimeout(id);
  }, [harvest]);

  const gains = stakes.reduce((sum, stake) => sum + accruedAt(stake, now), 0);
  const nextMaturity = stakes.length ? Math.min(...stakes.map((s) => s.matures_at)) : null;

  async function harvestProfit() {
    if (gains < 0.01 || harvest === 'harvesting') return;
    setHarvest('harvesting');
    const ok = await onHarvest();
    setHarvest(ok ? 'claimed' : 'idle');
  }

  return (
    <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-md">
      <div className="flex items-center justify-between gap-space-sm">
        <div className="min-w-0">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Unclaimed yield</span>
          <div className="flex items-baseline gap-1.5">
            <span className="font-headline-lg text-headline-lg text-primary font-extrabold tabular-nums">{formatMoney(gains)}</span>
            <span className="font-label-md text-label-md text-on-surface-variant">GHS</span>
          </div>
          <span className="font-label-sm text-label-sm text-on-surface-variant tabular-nums">≈ ${(gains / fx).toFixed(2)}</span>
        </div>
        <button
          type="button"
          onClick={harvestProfit}
          disabled={harvest === 'harvesting' || gains < 0.01}
          className="shrink-0 h-10 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center gap-1.5 active:scale-95 transition-all disabled:opacity-50 disabled:active:scale-100"
        >
          {harvest === 'harvesting' && <Icon name="refresh" className="text-[18px] animate-spin" />}
          {harvest === 'claimed' && <Icon name="check_circle" className="text-[18px]" />}
          <span>{harvest === 'harvesting' ? 'Harvesting…' : harvest === 'claimed' ? 'Claimed' : 'Harvest'}</span>
        </button>
      </div>

      <div className="grid grid-cols-3 text-center border-t border-white/5 pt-space-sm">
        <Figure label="Invested" value={`${formatWhole(invested)} GHS`} />
        <Figure label="Per day" value={`+${formatMoney(dailyProfit)} GHS`} tone="text-primary" />
        <Figure label="Earned" value={`${formatWhole(returns)} GHS`} />
      </div>

      {nextMaturity !== null && (
        <p className="-mt-space-xs font-label-sm text-label-sm text-on-surface-variant text-center">
          Next stake returns in <span className="font-mono">{countdown(nextMaturity - now)}</span>
        </p>
      )}
    </section>
  );
}

function Figure({ label, value, tone = 'text-on-surface' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col">
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className={`font-label-lg text-label-lg font-bold tabular-nums ${tone}`}>{value}</span>
    </div>
  );
}
