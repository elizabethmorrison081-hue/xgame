'use client';

import type { ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { useMoney } from '@/components/app/app-provider';
import { countdown, planIcon, shortDate, TIER_TONE, type PlanOrder } from './types';

/** The player's running plans: how far through the cycle, what they've earned, when the next income lands. */
export function MyPlans({ orders, now, onBrowse }: { orders: PlanOrder[]; now: number; onBrowse: () => void }) {
  if (orders.length === 0) {
    return (
      <EmptyNote icon="savings" text="You have no running plans. Buy one to start earning every day.">
        <button type="button" onClick={onBrowse} className="mt-space-xs h-9 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold">
          See the plans
        </button>
      </EmptyNote>
    );
  }
  return (
    <div className="flex flex-col gap-space-sm">
      {orders.map((o) => (
        <OrderCard key={o.id} order={o} now={now} />
      ))}
    </div>
  );
}

function OrderCard({ order: o, now }: { order: PlanOrder; now: number }) {
  const money = useMoney();
  const tone = TIER_TONE[o.tier] ?? TIER_TONE.primary;
  const done = Math.min(100, (o.days_paid / Math.max(1, o.days)) * 100);
  const next = o.next_income_at;

  return (
    <article className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-sm">
      <div className="flex items-start gap-space-sm">
        <div className={`w-10 h-10 shrink-0 rounded-full ${tone.icon} flex items-center justify-center`}>
          <Icon name={planIcon(o.icon)} className="text-[22px]" filled />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="font-label-lg text-label-lg text-on-surface font-bold truncate">{o.name}</h3>
            <span className="shrink-0 flex items-center gap-1 px-1.5 py-px rounded-full bg-primary/15 text-primary font-label-sm text-[10px] font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
              ACTIVE
            </span>
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant">Bought {shortDate(o.started_at)}</p>
        </div>
        <div className="shrink-0 text-right">
          <span className="block font-label-lg text-label-lg text-primary font-extrabold tabular-nums">+{money.number(o.earned)}</span>
          <span className="block font-label-sm text-label-sm text-on-surface-variant">earned {money.code}</span>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex justify-between font-label-sm text-label-sm text-on-surface-variant">
          <span>
            Day {o.days_paid} of {o.days}
          </span>
          <span className="tabular-nums">
            {money.number(o.earned)} / {money.format(o.total_return)}
          </span>
        </div>
        <div className="h-2 rounded-full bg-surface-container-highest overflow-hidden">
          <div className="h-full bg-primary rounded-full transition-[width] duration-700" style={{ width: `${done}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-space-xs pt-space-xs border-t border-white/5 text-center">
        <Figure label="Paid" value={money.number(o.price)} />
        <Figure label="Daily" value={`+${money.number(o.daily_income)}`} tone="text-primary" />
        <Figure label="Next income" value={next === null ? '—' : next <= now ? 'Arriving…' : countdown(next - now)} mono />
      </div>
    </article>
  );
}

/** Plans that have paid all their days. */
export function PlanHistory({ orders }: { orders: PlanOrder[] }) {
  const money = useMoney();
  if (orders.length === 0) return <EmptyNote icon="history" text="Plans that have finished their cycle will show up here." />;
  return (
    <ul className="rounded-lg bg-surface-container divide-y divide-white/5">
      {orders.map((o) => (
        <li key={o.id} className="p-space-md flex items-center justify-between gap-space-sm">
          <div className="flex flex-col min-w-0">
            <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{o.name}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              Paid {money.format(o.price)} · {o.days} days · finished {shortDate(o.completed_at)}
            </span>
          </div>
          <span className="font-label-lg text-label-lg text-primary font-bold tabular-nums">+{money.format(o.earned)}</span>
        </li>
      ))}
    </ul>
  );
}

function Figure({ label, value, tone = 'text-on-surface', mono }: { label: string; value: string; tone?: string; mono?: boolean }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className={`font-label-md text-label-md font-bold tabular-nums truncate ${tone}${mono ? ' font-mono' : ''}`}>{value}</span>
    </div>
  );
}

export function EmptyNote({ icon, text, children }: { icon: IconName; text: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center">
      <Icon name={icon} className="text-[30px] text-on-surface-variant" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
      {children}
    </div>
  );
}
