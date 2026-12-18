'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApp, useMoney } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { stepsOfOne } from '@/components/festive/festive';
import { Snowflake } from '@/components/festive/snowfall';
import { ICON_NAMES, type IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import type { Money } from '@/lib/currency';
import { useFestive } from '@/lib/festive';
import { useLive } from '@/lib/live';
import { num } from '@/lib/money';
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
/** "2 GHS", "2.50 GHS" or "184 NGN": in the player's own currency. */
const amount = (money: Money, value: number) => `${money.number(value).replace(/\.00$/, '')} ${money.code}`;

const fetchRewards = () => rpc<RewardsState>('rewards_state');

/** The Free Money screen: daily check-in streak, daily tasks and the promo code box. */
export function DailyRewards() {
  const { profile, setBalance, money } = useApp();
  const festive = useFestive();
  const { data: state, error: loadError, reload: load } = useRemote(fetchRewards, Boolean(profile));
  // Tasks an admin added or changed, the check-in rewards (a setting), and the player's own
  // deposits and account, which some tasks count.
  useLive(['tasks', 'settings', 'me'], load);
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
      showToast(`Day ${result.day} claimed: +${money.format(num(result.reward))}`);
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
      showToast(`Task done: +${money.format(num(result.reward))}`);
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
      const result = await rpc<{ ok?: boolean; error?: string; code: string; reward: number; balance: number }>('redeem_promo', {
        p_code: normalized,
      });
      // A code that doesn't work comes back as { ok: false, error } (the attempt is counted), not as a failure.
      if (result.ok === false) return setCodeError(friendlyMessage(result.error || 'invalid_code'));
      setBalance(num(result.balance));
      setCode('');
      setCodeError('');
      showToast(`Code ${result.code} redeemed: +${money.format(num(result.reward))}`);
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
        <div className="h-48 rounded-lg bg-surface-container animate-pulse" />
        <div className="h-56 rounded-lg bg-surface-container animate-pulse" />
      </>
    );
  }

  const rewards = state.check_in.rewards.map((r) => num(r));
  const days = Math.max(1, rewards.length);
  const { streak, claimed_today: claimedToday } = state.check_in;
  const daysDone = claimedToday ? ((streak - 1) % days) + 1 : streak % days;
  const nextIndex = streak % days;

  return (
    <>
      {/* Daily check-in */}
      <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-md">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-label-lg text-label-lg text-on-surface font-bold flex items-center gap-1.5">
              {festive && <Snowflake className="w-4 h-4 text-[#E74C3C]" />}
              {festive ? 'Christmas Daily Reward' : 'Daily check-in'}
            </h2>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              {daysDone} of {days} days{festive && stepsOfOne(rewards) ? ' · +1 more every day' : ''} · miss a day and it starts again
            </p>
          </div>
          {streak > 0 && (
            <span className="shrink-0 px-2 py-0.5 rounded-full bg-tertiary-container/25 text-tertiary font-label-sm text-label-sm flex items-center gap-1">
              <Icon name="local_fire_department" className="text-[14px]" />
              {streak}
            </span>
          )}
        </div>

        <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${days}, minmax(0, 1fr))` }}>
          {rewards.map((reward, i) => {
            const done = i < daysDone;
            const next = !claimedToday && i === nextIndex;
            const bonus = i === days - 1;
            return (
              <div
                key={i}
                className={`flex flex-col items-center gap-0.5 rounded-lg py-2 ${
                  done
                    ? 'bg-primary/15 text-primary'
                    : next
                      ? 'bg-secondary-container text-on-secondary-container'
                      : bonus
                        ? 'bg-surface-container-high text-tertiary'
                        : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                <span className="font-label-sm text-[9px] uppercase">Day {i + 1}</span>
                {done ? (
                  <Icon name="check" className="text-[18px] leading-5" />
                ) : (
                  <span className="font-label-md text-label-md font-bold leading-5">{reward}</span>
                )}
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
              ? 'w-full h-12 rounded-full bg-surface-container-highest text-on-surface-variant font-label-lg text-label-lg font-bold cursor-not-allowed'
              : 'w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70'
          }
        >
          {claimedToday ? (
            'Come back tomorrow'
          ) : (
            <>
              {busy === 'check-in' && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
              {`Claim ${amount(money, rewards[nextIndex] ?? 0)}`}
            </>
          )}
        </button>
      </section>

      {/* Daily tasks */}
      <section className="rounded-lg bg-surface-container">
        <div className="flex items-center justify-between px-space-md pt-space-md pb-space-xs">
          <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Daily tasks</h2>
          <span className="font-label-sm text-label-sm text-on-surface-variant">Resets at midnight</span>
        </div>
        <ul className="divide-y divide-white/5">
          {state.tasks.map((task) => (
            <TaskRow key={task.id} task={task} busy={busy === task.id} onClaim={() => void claimTask(task)} />
          ))}
        </ul>
      </section>

      {/* Promo code */}
      <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-xs">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Promo code</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void redeem();
          }}
          className="flex items-center gap-space-xs"
        >
          <input
            type="text"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setCodeError('');
            }}
            placeholder="Enter a code"
            aria-label="Promo code"
            maxLength={32}
            className="min-w-0 flex-1 h-11 rounded-full bg-surface-container-lowest px-space-md text-on-surface font-label-lg text-label-lg tracking-wider uppercase placeholder:normal-case placeholder:tracking-normal placeholder:font-normal placeholder:text-on-surface-variant/60 outline-none"
          />
          <button
            type="submit"
            disabled={busy === 'promo' || !code.trim()}
            className="shrink-0 h-11 px-space-md rounded-full bg-secondary-container text-on-secondary-container font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50"
          >
            {busy === 'promo' ? '…' : 'Redeem'}
          </button>
        </form>
        {codeError && <p className="font-body-sm text-body-sm text-error">{codeError}</p>}
      </section>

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

function TaskRow({ task, busy, onClaim }: { task: Task; busy: boolean; onClaim: () => void }) {
  const money = useMoney();
  const complete = task.progress >= task.goal;
  const showProgress = task.available && !task.claimed && task.goal > 1;
  return (
    <li className="px-space-md py-space-sm flex items-center gap-space-sm">
      <Icon name={iconOf(task.icon)} className="text-[20px] text-secondary shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{task.title}</span>
          <span className="font-label-md text-label-md text-primary font-bold shrink-0">+{amount(money, num(task.reward))}</span>
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
          {task.detail}
          {showProgress && ` · ${Math.min(task.progress, task.goal)}/${task.goal}`}
        </p>
      </div>
      {!task.available ? (
        <span className="shrink-0 font-label-sm text-label-sm text-on-surface-variant">Soon</span>
      ) : task.claimed ? (
        <span className="shrink-0 flex">
          <Icon name="check_circle" className="text-[22px] text-primary" filled />
          <span className="sr-only">Done</span>
        </span>
      ) : complete ? (
        <button
          type="button"
          onClick={onClaim}
          disabled={busy}
          className="shrink-0 h-8 px-3 rounded-full bg-primary text-on-primary font-label-sm text-label-sm font-bold active:scale-95 transition-all disabled:opacity-70"
        >
          {busy ? '…' : 'Claim'}
        </button>
      ) : (
        <Link
          href={task.href ?? '/games'}
          className="shrink-0 h-8 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold flex items-center active:scale-95 transition-all"
        >
          Go
        </Link>
      )}
    </li>
  );
}
