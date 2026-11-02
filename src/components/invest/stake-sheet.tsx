'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useWallet } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num } from '@/lib/money';
import { termProfit, type Pool } from './types';

type StakeSheetProps = {
  pool: Pool;
  /** Amount to start with (GHS), e.g. from the ROI calculator. */
  initialAmount?: number;
  onClose: () => void;
  onStaked: (message: string) => void;
};

/** Bottom sheet to stake into a pool. Mount it with a fresh `key` each time it opens. */
export function StakeSheet({ pool, initialAmount, onClose, onStaked }: StakeSheetProps) {
  const { balance, setBalance, fx } = useWallet();
  const [amount, setAmount] = useState(() => {
    const start = initialAmount && initialAmount >= num(pool.min_stake) ? initialAmount : num(pool.min_stake);
    return String(Math.round(start * 100) / 100);
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const value = Math.round((parseFloat(amount) || 0) * 100) / 100;
  const room = Math.max(0, num(pool.capacity) - num(pool.filled));
  const daily = value * num(pool.daily_rate);
  const profit = termProfit(pool, value);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (value < num(pool.min_stake)) return setError(`The minimum stake is ${formatMoney(num(pool.min_stake))} GHS.`);
    if (balance !== null && value > balance) return setError(friendlyMessage('insufficient_funds'));
    setBusy(true);
    setError('');
    try {
      const result = await rpc<{ balance: number }>('invest_stake', { p_pool: pool.id, p_amount: value });
      setBalance(num(result.balance));
      onStaked(`Staked ${formatMoney(value)} GHS in ${pool.name}`);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const quick = [num(pool.min_stake), num(pool.min_stake) * 2, num(pool.min_stake) * 5];

  return (
    <div className="fixed inset-0 z-[60] bg-black/70 flex items-end justify-center" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={`Stake in ${pool.name}`}
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-full max-w-md rounded-t-2xl bg-surface-container-high p-space-lg pb-safe flex flex-col gap-space-md shadow-[0_-12px_32px_rgba(0,0,0,0.6)]"
      >
        <div className="flex items-start justify-between gap-space-sm">
          <div>
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Stake in</span>
            <h2 className="font-headline-md text-headline-md text-on-surface">{pool.name}</h2>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              {(num(pool.daily_rate) * 100).toFixed(1)}% daily for {pool.term_days} days
              {pool.compounding ? ', compounding' : ''}. Stake returned at maturity.
            </span>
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

        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
            Amount (GHS)
            <span className="normal-case tracking-normal">
              Balance: {balance === null ? '—' : `${formatMoney(balance)} GHS`}
            </span>
          </span>
          <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-14 shadow-inner">
            <span className="font-headline-md text-headline-md text-on-surface-variant mr-2">₵</span>
            <input
              type="number"
              inputMode="decimal"
              min={num(pool.min_stake)}
              step="0.01"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setError('');
              }}
              className="w-full bg-transparent outline-none font-headline-md text-headline-md text-on-surface"
            />
            <button
              type="button"
              onClick={() => setAmount(String(Math.floor(Math.min(balance ?? 0, room))))}
              className="shrink-0 px-3 py-1 rounded-full bg-surface-container-high text-secondary font-label-sm text-label-sm font-bold"
            >
              MAX
            </button>
          </div>
        </label>
        <div className="grid grid-cols-3 gap-space-xs">
          {quick.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => setAmount(String(q))}
              className={`py-2 rounded-full font-label-md text-label-md active:scale-95 transition-all ${value === q ? 'bg-secondary-container text-on-secondary-container shadow-md' : 'bg-surface-container text-on-surface'}`}
            >
              {q.toLocaleString('en-US')} GHS
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-space-xs p-space-sm bg-surface-container-low rounded">
          <div className="flex flex-col items-center text-center">
            <span className="font-body-sm text-body-sm text-on-surface-variant">Daily</span>
            <span className="font-label-lg text-label-lg text-on-surface font-bold">{formatMoney(daily)}</span>
          </div>
          <div className="flex flex-col items-center text-center">
            <span className="font-body-sm text-body-sm text-on-surface-variant">≈ USD</span>
            <span className="font-label-lg text-label-lg text-on-surface font-bold">${formatMoney(value / fx)}</span>
          </div>
          <div className="flex flex-col items-center text-center bg-primary/10 rounded">
            <span className="font-body-sm text-body-sm text-primary font-bold">Net Profit</span>
            <span className="font-label-lg text-label-lg text-primary font-extrabold">+{formatMoney(profit)}</span>
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
            <Icon name="warning" className="text-[18px] shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70"
        >
          <Icon name={busy ? 'progress_activity' : 'savings'} className={`text-[20px]${busy ? ' animate-spin' : ''}`} />
          {busy ? 'Staking…' : `Stake ${formatMoney(value)} GHS`}
        </button>
        <p className="font-body-sm text-body-sm text-on-surface-variant/80 text-center">
          The stake is locked for {pool.term_days} days. Yield can be harvested any time.
        </p>
      </form>
    </div>
  );
}
