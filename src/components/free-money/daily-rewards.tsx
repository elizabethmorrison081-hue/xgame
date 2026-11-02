'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { ICON_NAMES, type IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';

type Task = {
  id: string;
  title: string;
  detail: string;
  icon: string;
  reward: number;
  goal: number;
  progress: number;
  href: string | null;
  available: boolean;
  claimed: boolean;
};

type RewardsState = {
  today: string;
  check_in: { streak: number; claimed_today: boolean; rewards: number[] };
  tasks: Task[];
  codes_used: number;
  earned_today: number;
};

const iconOf = (name: string): IconName => ((ICON_NAMES as readonly string[]).includes(name) ? (name as IconName) : 'task_alt');

const fetchRewards = () => rpc<RewardsState>('rewards_state');

export function DailyRewards() {
  const { profile, setBalance } = useApp();
  const { data: state, error: loadError, reload: load } = useRemote(fetchRewards, Boolean(profile));
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [toast, setToast] = useState({ message: '', visible: false });

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2200);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = (message: string) => setToast({ message, visible: true });

  async function claimCheckIn() {
    setBusy('check-in');
    try {
      const result = await rpc<{ day: number; reward: number; balance: number }>('claim_check_in');
      setBalance(num(result.balance));
      showToast(`Day ${result.day} claimed: +${formatMoney(num(result.reward))} GHS`);
    } catch (error) {
      showToast(friendlyMessage(error));
    } finally {
      setBusy(null);
      load();
    }
  }

  async function claimTask(task: Task) {
    setBusy(task.id);
    try {
      const result = await rpc<{ reward: number; balance: number }>('claim_task', { p_task: task.id });
      setBalance(num(result.balance));
      showToast(`Task done: +${formatMoney(num(result.reward))} GHS`);
    } catch (error) {
      showToast(friendlyMessage(error));
    } finally {
      setBusy(null);
      load();
    }
  }

  async function redeem() {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return;
    setBusy('promo');
    try {
      const result = await rpc<{ code: string; reward: number; balance: number }>('redeem_promo', { p_code: normalized });
      setBalance(num(result.balance));
      setCode('');
      setCodeError('');
      showToast(`Code ${result.code} redeemed: +${formatMoney(num(result.reward))} GHS`);
      load();
    } catch (error) {
      setCodeError(friendlyMessage(error));
    } finally {
      setBusy(null);
    }
  }

  if (!state) {
    return loadError ? (
      <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
        <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
        <button type="button" onClick={load} className="font-label-lg text-label-lg text-primary font-bold">
          Try again
        </button>
      </div>
    ) : (
      <>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-44 rounded-lg bg-surface-container animate-pulse" />
        ))}
      </>
    );
  }

  const rewards = state.check_in.rewards.map((r) => num(r));
  const days = Math.max(1, rewards.length);
  const { streak, claimed_today: claimedToday } = state.check_in;
  const daysDone = claimedToday ? ((streak - 1) % days) + 1 : streak % days;
  const nextIndex = streak % days;
  const tasks = state.tasks;
  const available = tasks.filter((t) => t.available);

  return (
    <>
      {/* Daily check-in */}
      <div className="rounded-lg bg-surface-container p-space-lg space-y-space-md shadow-lg">
        <div className="flex items-center justify-between">
          <div>
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider block">
              Daily Check-in
            </span>
            <h2 className="font-headline-md text-headline-md text-on-surface">
              {daysDone} of {days} Days Streak
            </h2>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-tertiary-container/30 text-tertiary font-label-sm text-label-sm flex items-center gap-1">
            <Icon name="local_fire_department" className="text-[14px]" />
            {streak} total
          </span>
        </div>

        <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${days}, minmax(0, 1fr))` }}>
          {rewards.map((reward, i) => {
            const done = i < daysDone;
            const next = !claimedToday && i === nextIndex;
            const last = i === days - 1;
            return (
              <div
                key={i}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-2 transition-all ${
                  done
                    ? 'bg-primary/15 text-primary'
                    : next
                      ? 'bg-secondary-container text-on-secondary-container shadow-[0_4px_14px_rgba(234,240,255,0.18)]'
                      : 'bg-surface-container-high text-on-surface-variant'
                }${last && !done && !next ? ' ring-1 ring-tertiary/50' : ''}`}
              >
                <span className="font-label-sm text-[9px] uppercase">Day {i + 1}</span>
                <Icon
                  name={done ? 'check_circle' : last ? 'redeem' : 'monetization_on'}
                  className={`text-[18px]${last && !done && !next ? ' text-tertiary' : ''}`}
                  filled={done}
                />
                <span className="font-label-md text-label-md font-bold">{reward}</span>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={claimCheckIn}
          disabled={claimedToday || busy === 'check-in'}
          className={
            claimedToday
              ? 'w-full h-12 rounded-full bg-surface-container-highest text-on-surface-variant font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 cursor-not-allowed opacity-75'
              : 'w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70'
          }
        >
          <Icon
            name={claimedToday ? 'schedule' : busy === 'check-in' ? 'progress_activity' : 'card_giftcard'}
            className={`text-[20px]${busy === 'check-in' ? ' animate-spin' : ''}`}
          />
          <span>
            {claimedToday ? 'Come back tomorrow' : `Claim Day ${nextIndex + 1}: ${rewards[nextIndex] ?? 0} GHS`}
          </span>
        </button>
        <p className="font-body-sm text-body-sm text-on-surface-variant text-center">
          Miss a day and the streak starts again from Day 1.
        </p>
      </div>

      {/* Daily tasks */}
      <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
        <div className="p-space-md bg-surface-container-high flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Icon name="task_alt" className="text-[20px] text-primary" />
            <h2 className="font-headline-md text-headline-md text-on-surface">Daily Tasks</h2>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-label-sm text-label-sm">
            Resets at midnight
          </span>
        </div>
        <div>
          {tasks.map((task, i) => {
            const complete = task.progress >= task.goal;
            const pct = Math.min(100, (task.progress / task.goal) * 100);
            return (
              <div key={task.id} className={`p-space-md flex items-center gap-space-sm${i % 2 ? ' bg-surface-container-low/40' : ''}`}>
                <div className="w-10 h-10 rounded-full bg-surface-container-highest text-secondary flex items-center justify-center shrink-0 shadow-inner">
                  <Icon name={iconOf(task.icon)} className="text-[20px]" />
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{task.title}</span>
                    <span className="font-label-md text-label-md text-primary font-bold shrink-0">
                      +{formatMoney(num(task.reward)).replace(/\.00$/, '')} GHS
                    </span>
                  </div>
                  <span className="font-body-sm text-body-sm text-on-surface-variant truncate">{task.detail}</span>
                  {task.available && (
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
                        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="font-label-sm text-label-sm text-on-surface-variant tabular-nums">
                        {Math.min(task.progress, task.goal)}/{task.goal}
                      </span>
                    </div>
                  )}
                </div>
                {!task.available ? (
                  <span className="shrink-0 h-8 px-3 rounded-full bg-surface-container-highest text-on-surface-variant font-label-sm text-label-sm font-bold flex items-center gap-1">
                    <Icon name="lock" className="text-[14px]" />
                    Soon
                  </span>
                ) : task.claimed ? (
                  <span className="shrink-0 h-8 px-3 rounded-full bg-primary/15 text-primary font-label-sm text-label-sm font-bold flex items-center gap-1">
                    <Icon name="check" className="text-[14px]" />
                    Done
                  </span>
                ) : complete ? (
                  <button
                    type="button"
                    onClick={() => claimTask(task)}
                    disabled={busy === task.id}
                    className="shrink-0 h-8 px-3 rounded-full bg-primary text-on-primary font-label-sm text-label-sm font-bold shadow-[0_2px_10px_rgba(163,230,53,0.3)] active:scale-95 transition-all disabled:opacity-70"
                  >
                    {busy === task.id ? '…' : 'Claim'}
                  </button>
                ) : (
                  <Link
                    href={task.href ?? '/games'}
                    className="shrink-0 h-8 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold flex items-center gap-0.5 active:scale-95 transition-all"
                  >
                    Go
                    <Icon name="chevron_right" className="text-[14px]" />
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Promo code */}
      <div className="rounded-lg bg-surface-container p-space-lg space-y-space-sm shadow-lg">
        <div className="flex items-center justify-between">
          <h2 className="font-headline-md text-headline-md text-on-surface">Promo Code</h2>
          <span className="px-2 py-0.5 rounded-full bg-surface-container-highest text-secondary font-label-sm text-label-sm">
            Instant credit
          </span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void redeem();
          }}
          className="flex items-center rounded-lg bg-surface-container-lowest p-1.5 shadow-inner"
        >
          <div className="px-2 text-on-surface-variant flex items-center">
            <Icon name="confirmation_number" className="text-[18px]" />
          </div>
          <input
            type="text"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setCodeError('');
            }}
            placeholder="Enter a promo code"
            aria-label="Promo code"
            maxLength={32}
            className="w-full bg-transparent text-on-surface font-label-lg text-label-lg tracking-wider uppercase placeholder:normal-case placeholder:tracking-normal placeholder:font-normal placeholder:text-on-surface-variant/60 outline-none"
          />
          <button
            type="submit"
            disabled={busy === 'promo'}
            className="shrink-0 h-9 px-4 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold active:scale-95 transition-all shadow-[0_2px_10px_rgba(234,240,255,0.18)] disabled:opacity-70"
          >
            {busy === 'promo' ? '…' : 'Redeem'}
          </button>
        </form>
        {codeError && <p className="font-body-sm text-body-sm text-error">{codeError}</p>}
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Codes are posted on our channels during promos. Each code works once per account.
        </p>
      </div>

      {/* Today summary */}
      <div className="grid grid-cols-3 gap-space-xs">
        <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
          <span className="font-label-sm text-label-sm text-on-surface-variant">Earned Today</span>
          <span className="mt-1 font-headline-md text-headline-md text-primary">{formatMoney(num(state.earned_today))}</span>
          <span className="font-label-sm text-label-sm text-on-surface-variant">GHS</span>
        </div>
        <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
          <span className="font-label-sm text-label-sm text-on-surface-variant">Tasks Done</span>
          <span className="mt-1 font-headline-md text-headline-md text-secondary">
            {available.filter((t) => t.claimed).length}/{available.length}
          </span>
          <span className="font-label-sm text-label-sm text-on-surface-variant">today</span>
        </div>
        <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
          <span className="font-label-sm text-label-sm text-on-surface-variant">Codes Used</span>
          <span className="mt-1 font-headline-md text-headline-md text-tertiary">{state.codes_used}</span>
          <span className="font-label-sm text-label-sm text-on-surface-variant">all time</span>
        </div>
      </div>

      <div
        role="status"
        aria-live="polite"
        className={`fixed bottom-20 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_8px_24px_rgba(163,230,53,0.4)] transition-all duration-300 z-50 flex items-center gap-1.5 whitespace-nowrap ${toast.visible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      >
        <Icon name="check_circle" className="text-[18px]" />
        <span>{toast.message}</span>
      </div>
    </>
  );
}
