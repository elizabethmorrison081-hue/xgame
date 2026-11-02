'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import { num } from '@/lib/money';
import { termProfit, type Pool } from './types';

const money = (value: number) => value.toFixed(2);

type RoiForecastProps = {
  pools: Pool[];
  fx: number;
  /** Opens the stake sheet for the chosen pool with the amount converted to GHS. */
  onConfirm: (pool: Pool, amountGhs: number) => void;
};

/** Projects daily, weekly and full-term profit for a stake in one of the pools. */
export function RoiForecast({ pools, fx, onConfirm }: RoiForecastProps) {
  const [amount, setAmount] = useState('500');
  const [poolId, setPoolId] = useState<string | null>(null);

  const pool = pools.find((p) => p.id === poolId) ?? pools.find((p) => p.id === 'gaming-vault') ?? pools[0];
  if (!pool) return null;

  const usd = parseFloat(amount) || 0;
  const daily = usd * num(pool.daily_rate);

  return (
    <div className="flex flex-col bg-surface-container-high rounded-lg p-space-md gap-space-md shadow-xl">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-space-xs">
          <Icon name="calculate" className="text-primary text-[20px]" />
          <span className="font-headline-md text-headline-md text-on-surface">Interactive ROI Forecast</span>
        </div>
        <span className="font-label-sm text-label-sm text-on-surface-variant">Auto-updating</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between items-center">
          <label className="font-label-sm text-label-sm text-on-surface-variant" htmlFor="calc-amount">
            Deposit Amount (USD)
          </label>
          <span className="font-label-sm text-label-sm text-primary font-semibold">
            {`~${Math.round(usd * fx).toLocaleString('en-US')} GHS`}
          </span>
        </div>
        <div className="relative flex items-center">
          <span className="absolute left-space-md text-on-surface-variant font-headline-md text-headline-md">$</span>
          <input
            id="calc-amount"
            type="number"
            min={1}
            max={50000}
            step={10}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full h-12 bg-surface-container-low pl-8 pr-space-md font-headline-md text-headline-md text-on-surface outline-none focus:bg-surface-container-lowest transition-all"
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="font-label-sm text-label-sm text-on-surface-variant" htmlFor="pool-select">
          Select Strategy
        </label>
        <div className="relative">
          <select
            id="pool-select"
            value={pool.id}
            onChange={(e) => setPoolId(e.target.value)}
            className="w-full h-11 bg-surface-container-low text-on-surface font-label-md text-label-md px-space-md appearance-none outline-none pr-8"
          >
            {pools.map((p) => (
              <option key={p.id} value={p.id}>
                {`${p.name} (${(num(p.daily_rate) * 100).toFixed(1)}% Daily / ${p.term_days} Days)`}
              </option>
            ))}
          </select>
          <Icon name="expand_more" className="absolute right-space-md top-3 pointer-events-none text-on-surface-variant text-[18px]" />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-space-xs p-space-sm bg-surface-container-low">
        <div className="flex flex-col items-center justify-center p-space-xs text-center">
          <span className="font-body-sm text-body-sm text-on-surface-variant">Daily</span>
          <span className="font-label-lg text-label-lg text-on-surface font-bold">{`$${money(daily)}`}</span>
        </div>
        <div className="flex flex-col items-center justify-center p-space-xs text-center">
          <span className="font-body-sm text-body-sm text-on-surface-variant">Weekly</span>
          <span className="font-label-lg text-label-lg text-on-surface font-bold">{`$${money(daily * 7)}`}</span>
        </div>
        <div className="flex flex-col items-center justify-center p-space-xs text-center bg-primary/10">
          <span className="font-body-sm text-body-sm text-primary font-bold">Net Profit</span>
          <span className="font-label-lg text-label-lg text-primary font-extrabold">{`+$${money(termProfit(pool, usd))}`}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onConfirm(pool, Math.ceil(usd * fx * 100) / 100)}
        className="w-full h-11 rounded-full bg-secondary-container text-on-secondary-container font-label-md text-label-md font-bold shadow-[0_4px_16px_rgba(234,240,255,0.18)] active:scale-95 transition-all flex items-center justify-center gap-1.5"
      >
        <span>Confirm Stake Allocation</span>
        <Icon name="arrow_forward" className="text-[16px]" />
      </button>
    </div>
  );
}
