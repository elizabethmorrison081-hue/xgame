'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useMoney, useWallet } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { num } from '@/lib/money';
import { multiple, planIcon, TIER_TONE, type Plan } from './types';

type BuySheetProps = {
  plan: Plan;
  onClose: () => void;
  onBought: (message: string) => void;
};

/** "Confirm your investment": the plan's terms against the wallet balance, then pay. */
export function BuySheet({ plan, onClose, onBought }: BuySheetProps) {
  const { balance, setBalance } = useWallet();
  const money = useMoney();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const short = balance !== null && balance < plan.price;
  const tone = TIER_TONE[plan.tier] ?? TIER_TONE.primary;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function pay() {
    setBusy(true);
    setError('');
    try {
      const result = await rpc<{ balance: number }>('plan_buy', { p_plan: plan.id });
      setBalance(num(result.balance));
      onBought(`${plan.name} bought. First income at 12am (Ghana time).`);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/70 flex items-end justify-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Buy ${plan.name}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-2xl bg-surface-container-high p-space-lg pb-safe flex flex-col gap-space-md shadow-[0_-12px_32px_rgba(0,0,0,0.6)]"
      >
        <div className="flex items-start gap-space-sm">
          <div className={`w-12 h-12 shrink-0 rounded-full ${tone.icon} flex items-center justify-center`}>
            <Icon name={planIcon(plan.icon)} className="text-[26px]" filled />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="font-headline-md text-headline-md text-on-surface truncate">{plan.name}</h2>
            <p className="font-body-sm text-body-sm text-on-surface-variant">Confirm your investment</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-variant/40"
          >
            <Icon name="close" className="text-[20px]" />
          </button>
        </div>

        <dl className="rounded-lg bg-surface-container-lowest p-space-md flex flex-col gap-space-xs font-body-md text-body-md">
          <Row label="Price" value={money.format(plan.price)} strong />
          <Row label="Daily income" value={`+${money.format(plan.daily_income)}`} tone="text-primary" />
          <Row label="Cycle" value={`${plan.days} ${plan.days === 1 ? 'day' : 'days'}`} />
          <Row label="Total return" value={`${money.format(plan.total_return)} (${multiple(plan.price, plan.total_return)})`} />
          <div className="border-t border-white/10 pt-space-xs mt-0.5">
            <Row
              label="Your balance"
              value={balance === null ? '—' : money.format(balance)}
              tone={short ? 'text-error' : 'text-on-surface'}
              strong
            />
          </div>
        </dl>

        <p className="-mt-space-xs font-body-sm text-body-sm text-on-surface-variant">
          The price is paid from your balance now. You get {money.format(plan.daily_income)} every day at 12am (Ghana time)
          for {plan.days} {plan.days === 1 ? 'day' : 'days'}, {money.format(plan.total_return)} in all, straight into your wallet.
        </p>

        {error && (
          <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
            <Icon name="warning" className="text-[18px] shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-space-sm">
          <button
            type="button"
            onClick={onClose}
            className="h-12 rounded-full bg-surface-container-highest text-on-surface font-label-lg text-label-lg font-bold active:scale-95 transition-all"
          >
            Cancel
          </button>
          {short ? (
            <Link
              href="/deposit"
              className="h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
            >
              <Icon name="add_card" className="text-[20px]" />
              Deposit
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => void pay()}
              disabled={busy || balance === null}
              className="h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-1.5 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70"
            >
              {busy && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
              {busy ? 'Paying…' : 'Confirm & pay'}
            </button>
          )}
        </div>
        {short && (
          <p className="-mt-space-xs font-body-sm text-body-sm text-error text-center">
            You need {money.format(plan.price - (balance ?? 0))} more for this plan.
          </p>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, tone = 'text-on-surface', strong }: { label: string; value: string; tone?: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-space-sm">
      <dt className="text-on-surface-variant">{label}</dt>
      <dd className={`tabular-nums text-right ${tone}${strong ? ' font-bold' : ''}`}>{value}</dd>
    </div>
  );
}
