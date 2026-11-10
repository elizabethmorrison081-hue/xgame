'use client';

import { Icon } from '@/components/icon';
import { useMoney } from '@/components/app/app-provider';
import { multiple, planIcon, TIER_TONE, type Plan } from './types';

/** One plan on sale, laid out as in Kinetic: its terms on the left, its icon and the buy button on the right. */
export function PlanCard({ plan, onBuy }: { plan: Plan; onBuy: () => void }) {
  const money = useMoney();
  const tone = TIER_TONE[plan.tier] ?? TIER_TONE.primary;
  const soldOut = plan.max_per_user !== null && plan.owned >= plan.max_per_user;
  const open = plan.status === 'open' && !soldOut;
  const profit = plan.total_return - plan.price;

  return (
    <article className="rounded-lg bg-surface-container overflow-hidden">
      <div className="p-space-md flex items-start gap-space-sm">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-space-xs">
            <h3 className="font-label-lg text-label-lg text-on-surface font-bold truncate">{plan.name}</h3>
            {plan.badge && (
              <span className={`shrink-0 px-1.5 py-px rounded-full ${tone.chip} font-label-sm text-[10px] font-bold uppercase`}>{plan.badge}</span>
            )}
          </div>
          <dl className="flex flex-col gap-0.5 font-body-sm text-body-sm">
            <Term label="Price" value={money.format(plan.price)} />
            <Term label="Daily income" value={money.format(plan.daily_income)} tone="text-primary font-bold" />
            <Term label="Total return" value={money.format(plan.total_return)} />
            <Term label="Cycle" value={`${plan.days} ${plan.days === 1 ? 'day' : 'days'}`} />
          </dl>
        </div>
        <div className="shrink-0 flex flex-col items-center gap-space-sm">
          <div className={`w-16 h-16 rounded-full ${tone.icon} flex items-center justify-center`}>
            <Icon name={planIcon(plan.icon)} className="text-[32px]" filled />
          </div>
          <button
            type="button"
            onClick={onBuy}
            disabled={!open}
            className="h-9 min-w-[5.5rem] px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_4px_14px_rgba(163,230,53,0.3)] active:scale-95 transition-all disabled:bg-surface-container-highest disabled:text-on-surface-variant disabled:shadow-none"
          >
            {plan.status === 'soon' ? 'Opening soon' : soldOut ? 'Limit reached' : 'Invest'}
          </button>
        </div>
      </div>
      <div className="px-space-md py-2 bg-surface-container-high/60 flex items-center justify-between gap-space-sm font-label-sm text-label-sm">
        <span className="text-on-surface-variant">
          Returns <strong className="text-on-surface">{multiple(plan.price, plan.total_return)}</strong> your money
        </span>
        <span className={profit >= 0 ? 'text-primary font-bold' : 'text-error font-bold'}>
          {profit >= 0 ? '+' : '−'}
          {money.format(Math.abs(profit))} {profit >= 0 ? 'profit' : 'loss'}
        </span>
      </div>
      {plan.max_per_user !== null && (
        <p className="px-space-md pb-2 -mt-0.5 bg-surface-container-high/60 font-body-sm text-[11px] text-on-surface-variant">
          Limit {plan.max_per_user} per player{plan.owned ? ` · you have ${plan.owned}` : ''}
        </p>
      )}
    </article>
  );
}

function Term({ label, value, tone = 'text-on-surface' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-on-surface-variant w-24 shrink-0">{label}</dt>
      <dd className={`tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}
