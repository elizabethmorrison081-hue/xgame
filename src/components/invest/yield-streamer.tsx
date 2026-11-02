'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { formatMoney } from '@/lib/money';
import { accruedAt, countdown, type ActiveStake } from './types';

type HarvestState = 'idle' | 'harvesting' | 'claimed';

type YieldStreamerProps = {
  stakes: ActiveStake[];
  /** server time - local time, so the numbers tick from the server's clock. */
  clockOffset: number;
  fx: number;
  onHarvest: () => Promise<boolean>;
};

/** Unclaimed staking yield ticking up live, with a one-tap harvest. */
export function YieldStreamer({ stakes, clockOffset, fx, onHarvest }: YieldStreamerProps) {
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
    <div className="flex flex-col gap-space-sm bg-surface-container rounded-lg p-space-md shadow-md">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-space-xs">
          <div className="w-2.5 h-2.5 rounded-full bg-primary animate-pulse" />
          <span className="font-headline-md text-headline-md text-on-surface">Yield Streamer</span>
        </div>
        <div className="flex items-center gap-1 text-on-surface-variant" title="Time until your next stake matures">
          <Icon name="schedule" className="text-[16px]" />
          <span className="font-label-sm text-label-sm font-mono tracking-tight">
            {nextMaturity === null ? 'No active stakes' : countdown(nextMaturity - now)}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between bg-surface-container-low p-space-md">
        <div className="flex flex-col">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase">Unclaimed Gains</span>
          <div className="flex items-baseline gap-1.5 mt-0.5">
            <span className="font-headline-lg text-headline-lg text-primary font-extrabold tabular-nums">{`$${(gains / fx).toFixed(2)}`}</span>
            <span className="font-label-sm text-label-sm text-on-surface-variant tabular-nums">{formatMoney(gains)} GHS</span>
          </div>
        </div>
        <button
          type="button"
          onClick={harvestProfit}
          disabled={harvest === 'harvesting' || gains < 0.01}
          className="h-10 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center gap-1.5 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-60 disabled:active:scale-100"
        >
          {harvest === 'harvesting' ? (
            <>
              <Icon name="refresh" className="text-[18px] animate-spin" />
              <span>Harvesting...</span>
            </>
          ) : harvest === 'claimed' ? (
            <>
              <Icon name="check_circle" className="text-[18px]" />
              <span>Claimed!</span>
            </>
          ) : (
            <>
              <Icon name="payments" className="text-[18px]" />
              <span>Harvest Profit</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
