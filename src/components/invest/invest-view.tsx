'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { RoiForecast } from './roi-forecast';
import { StakeSheet } from './stake-sheet';
import { accruedAt, countdown, type ActiveStake, type ClosedStake, type InvestState, type Pool } from './types';
import { VaultTabs, type VaultTab } from './vault-tabs';
import { YieldStreamer } from './yield-streamer';

type PoolStyle = {
  icon: IconName;
  iconWrapClassName: string;
  blurbClassName: string;
  tagClassName: string;
  filledClassName: string;
  barClassName: string;
  featured?: boolean;
};

// Each pool's look from the design; pools added later use the first style.
const POOL_STYLES: Record<string, PoolStyle> = {
  starter: {
    icon: 'water_drop',
    iconWrapClassName: 'bg-surface-container-high text-primary',
    blurbClassName: 'text-on-surface-variant',
    tagClassName: 'bg-surface-container-highest text-primary',
    filledClassName: 'text-primary',
    barClassName: 'bg-primary',
  },
  'gaming-vault': {
    icon: 'casino',
    iconWrapClassName: 'bg-secondary-container/20 text-secondary',
    blurbClassName: 'text-secondary font-medium',
    tagClassName: 'bg-tertiary-container text-on-tertiary-container shadow-[0_2px_8px_rgba(245,158,11,0.35)]',
    filledClassName: 'text-tertiary-container',
    barClassName: 'bg-tertiary-container',
    featured: true,
  },
  syndicate: {
    icon: 'workspace_premium',
    iconWrapClassName: 'bg-surface-container-high text-tertiary-container',
    blurbClassName: 'text-on-surface-variant',
    tagClassName: 'bg-surface-container-highest text-secondary',
    filledClassName: 'text-primary',
    barClassName: 'bg-primary',
  },
};

const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;

/** Invest screen data plus the server-minus-local clock offset, so yield ticks from server time. */
async function fetchInvest() {
  const sent = Date.now();
  const state = await rpc<InvestState>('invest_state');
  return { state, clockOffset: num(state.server_time) - (sent + Date.now()) / 2 };
}

export function InvestView() {
  const { profile, setBalance, settings } = useApp();
  const fx = settings.fxGhsPerUsd;
  const { data, error: loadError, reload: load } = useRemote(fetchInvest, Boolean(profile));
  const state = data?.state ?? null;
  const clockOffset = data?.clockOffset ?? 0;
  const [tab, setTab] = useState<VaultTab>('pools');
  const [sheet, setSheet] = useState<{ pool: Pool; amount?: number; key: number } | null>(null);
  const [toast, setToast] = useState({ message: '', visible: false });

  // Opening the screen settles matured stakes, which can change the balance.
  useEffect(() => {
    if (state) setBalance(num(state.balance));
  }, [state, setBalance]);

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2400);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = (message: string) => setToast({ message, visible: true });

  async function harvest() {
    try {
      const result = await rpc<{ yield: number; principal: number; balance: number }>('invest_harvest');
      setBalance(num(result.balance));
      const principal = num(result.principal);
      showToast(
        principal > 0
          ? `+${formatMoney(num(result.yield))} GHS yield and ${formatMoney(principal)} GHS stake returned`
          : `+${formatMoney(num(result.yield))} GHS harvested`,
      );
      load();
      return true;
    } catch (error) {
      showToast(friendlyMessage(error));
      return false;
    }
  }

  if (!state) {
    return (
      <div className="flex flex-col w-full px-space-md gap-space-lg">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={load} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-40 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  const active = state.active.map(normalizeActive);
  const pools = state.pools.map(normalizePool);
  const invested = num(state.totals.invested);
  const returns = num(state.totals.returns);
  const dailyProfit = num(state.totals.daily_profit);
  const avgRate =
    invested > 0
      ? dailyProfit / invested
      : pools.length
        ? pools.reduce((sum, p) => sum + p.daily_rate, 0) / pools.length
        : 0;

  return (
    <div className="flex flex-col w-full px-space-md gap-space-lg">
      {/* Portfolio summary */}
      <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
        <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-primary/10 blur-3xl pointer-events-none" />
        <div className="absolute -left-10 -bottom-10 w-44 h-44 rounded-full bg-secondary-container/15 blur-3xl pointer-events-none" />
        <div className="relative flex flex-col gap-space-md">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-space-xs">
              <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
              <span className="font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">
                Live Staking Engine
              </span>
            </div>
            <div className="flex items-center gap-1 px-space-sm py-0.5 rounded-full bg-primary/15 text-primary font-label-md text-label-md shadow-inner">
              <Icon name="trending_up" className="text-[14px]" />
              <span>+{(avgRate * 100).toFixed(2)}%/day Avg</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-space-md pt-space-xs">
            <div className="flex flex-col">
              <span className="font-body-sm text-body-sm text-on-surface-variant">Total Invested</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">
                  ${formatMoney(invested / fx)}
                </span>
              </div>
              <span className="font-label-sm text-label-sm text-primary font-semibold">{formatWhole(invested)} GHS</span>
            </div>
            <div className="flex flex-col">
              <span className="font-body-sm text-body-sm text-on-surface-variant">Total Returns</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className="font-headline-lg text-headline-lg text-primary font-extrabold tracking-tight">
                  +${formatMoney(returns / fx)}
                </span>
              </div>
              <span className="font-label-sm text-label-sm text-on-surface-variant font-medium">
                {formatWhole(returns)} GHS realized
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between pt-space-sm bg-surface-container-low/70 px-space-md py-space-sm">
            <div className="flex items-center gap-space-xs">
              <Icon name="verified" className="text-secondary text-[18px]" />
              <span className="font-label-sm text-label-sm text-on-surface-variant">
                {active.length} Active {active.length === 1 ? 'Vault' : 'Vaults'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-label-sm text-label-sm text-on-surface-variant">24h Est. Profit:</span>
              <span className="font-label-md text-label-md text-primary font-bold">+${formatMoney(dailyProfit / fx)}</span>
            </div>
          </div>
        </div>
      </div>

      <YieldStreamer stakes={active} clockOffset={clockOffset} fx={fx} onHarvest={harvest} />

      <VaultTabs value={tab} onChange={setTab} mineCount={active.length} />

      {tab === 'pools' && (
        <div className="flex flex-col gap-space-md">
          {pools.map((pool) => (
            <PoolCard key={pool.id} pool={pool} fx={fx} onStake={() => setSheet({ pool, key: Date.now() })} />
          ))}
          {pools.length === 0 && <EmptyNote icon="savings" text="No pools are open right now." />}
        </div>
      )}
      {tab === 'mine' && <MyStakes stakes={active} clockOffset={clockOffset} />}
      {tab === 'history' && <History stakes={state.history.map(normalizeClosed)} />}

      <RoiForecast pools={pools} fx={fx} onConfirm={(pool, amount) => setSheet({ pool, amount, key: Date.now() })} />

      {/* How staking works */}
      <div className="flex items-center gap-space-md bg-surface-container-lowest p-space-md rounded-lg shadow-sm">
        <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <Icon name="gavel" className="text-[24px]" />
        </div>
        <div className="flex flex-col">
          <span className="font-label-md text-label-md text-on-surface font-bold">How staking works</span>
          <span className="font-body-sm text-body-sm text-on-surface-variant leading-tight mt-0.5">
            Your stake is locked for the pool&apos;s term. Yield builds up every second and can be harvested any time; the
            stake returns to your wallet when it matures.
          </span>
        </div>
      </div>

      {sheet && (
        <StakeSheet
          key={sheet.key}
          pool={sheet.pool}
          initialAmount={sheet.amount}
          onClose={() => setSheet(null)}
          onStaked={(message) => {
            setSheet(null);
            showToast(message);
            setTab('mine');
            load();
          }}
        />
      )}

      <div
        role="status"
        aria-live="polite"
        className={`fixed bottom-20 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_8px_24px_rgba(163,230,53,0.4)] transition-all duration-300 z-50 flex items-center gap-1.5 whitespace-nowrap max-w-[92vw] ${toast.visible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      >
        <Icon name="check_circle" className="text-[18px]" />
        <span className="truncate">{toast.message}</span>
      </div>
    </div>
  );
}

function normalizePool(p: Pool): Pool {
  return {
    ...p,
    daily_rate: num(p.daily_rate),
    min_stake: num(p.min_stake),
    max_stake: p.max_stake === null ? null : num(p.max_stake),
    capacity: num(p.capacity),
    filled: num(p.filled),
  };
}

function normalizeActive(s: ActiveStake): ActiveStake {
  return {
    ...s,
    amount: num(s.amount),
    daily_rate: num(s.daily_rate),
    started_at: num(s.started_at),
    matures_at: num(s.matures_at),
    last_harvest_at: num(s.last_harvest_at),
    harvested: num(s.harvested),
    unclaimed: num(s.unclaimed),
  };
}

function normalizeClosed(s: ClosedStake): ClosedStake {
  return {
    ...s,
    amount: num(s.amount),
    daily_rate: num(s.daily_rate),
    started_at: num(s.started_at),
    closed_at: num(s.closed_at),
    harvested: num(s.harvested),
  };
}

function PoolCard({ pool, fx, onStake }: { pool: Pool; fx: number; onStake: () => void }) {
  const style = POOL_STYLES[pool.id] ?? POOL_STYLES.starter;
  const filled = Math.min(100, Math.round((pool.filled / pool.capacity) * 100));
  const full = pool.filled >= pool.capacity - pool.min_stake;

  return (
    <div
      className={`relative flex flex-col bg-surface-container rounded-lg p-space-md gap-space-sm ${style.featured ? 'shadow-xl' : 'shadow-md'} overflow-hidden`}
    >
      {style.featured && (
        <div className="absolute -right-8 -top-8 w-28 h-28 bg-secondary-container/20 rounded-full blur-2xl pointer-events-none" />
      )}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-space-sm">
          <div className={`w-10 h-10 rounded-full ${style.iconWrapClassName} flex items-center justify-center shadow-inner`}>
            <Icon name={style.icon} className="text-[22px]" />
          </div>
          <div className="flex flex-col">
            <span className="font-headline-md text-headline-md text-on-surface">{pool.name}</span>
            <span className={`font-body-sm text-body-sm ${style.blurbClassName}`}>{pool.blurb}</span>
          </div>
        </div>
        {pool.tag && (
          <span className={`px-space-sm py-0.5 rounded-full ${style.tagClassName} font-label-sm text-label-sm font-bold`}>
            {pool.tag}
          </span>
        )}
      </div>
      <div className="grid grid-cols-3 gap-space-xs py-space-xs text-center bg-surface-container-low">
        <div className="flex flex-col p-1">
          <span className="font-body-sm text-body-sm text-on-surface-variant">Daily ROI</span>
          <span className="font-label-lg text-label-lg text-primary font-bold">{pct(pool.daily_rate)}</span>
        </div>
        <div className="flex flex-col p-1">
          <span className="font-body-sm text-body-sm text-on-surface-variant">Lock Term</span>
          <span className="font-label-lg text-label-lg text-on-surface font-bold">{pool.term_days} Days</span>
        </div>
        <div className="flex flex-col p-1">
          <span className="font-body-sm text-body-sm text-on-surface-variant">Min Stake</span>
          <span className="font-label-lg text-label-lg text-on-surface font-bold">{formatWhole(pool.min_stake)} GHS</span>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between font-label-sm text-label-sm">
          <span className="text-on-surface-variant">Pool Capacity</span>
          <span className={`${style.filledClassName} font-bold`}>
            {filled}% Filled{filled >= 90 ? ' (Almost Full)' : ''}
          </span>
        </div>
        <div className="w-full h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
          <div className={`h-full ${style.barClassName} rounded-full`} style={{ width: `${filled}%` }} />
        </div>
      </div>
      <div className="flex items-center justify-between pt-space-xs">
        <span className="font-body-sm text-body-sm text-on-surface-variant">
          Min. entry ~${Math.round(pool.min_stake / fx).toLocaleString('en-US')} USD
        </span>
        <button
          type="button"
          onClick={onStake}
          disabled={full}
          className={
            style.featured
              ? 'h-9 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-50'
              : 'h-9 px-space-md rounded-full bg-surface-container-highest text-on-surface font-label-md text-label-md font-bold hover:bg-primary hover:text-on-primary transition-all active:scale-95 disabled:opacity-50'
          }
        >
          {full ? 'Pool Full' : 'Stake Now'}
        </button>
      </div>
    </div>
  );
}

function MyStakes({ stakes, clockOffset }: { stakes: ActiveStake[]; clockOffset: number }) {
  const [now, setNow] = useState(() => Date.now() + clockOffset);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + clockOffset), 1000);
    return () => clearInterval(id);
  }, [clockOffset]);

  if (stakes.length === 0) return <EmptyNote icon="savings" text="No active stakes yet. Pick a pool to start earning." />;

  return (
    <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
      {stakes.map((stake, i) => {
        const term = stake.matures_at - stake.started_at;
        const done = Math.min(100, Math.max(0, ((now - stake.started_at) / term) * 100));
        return (
          <div key={stake.id} className={`p-space-md flex flex-col gap-space-xs${i % 2 ? ' bg-surface-container-low/40' : ''}`}>
            <div className="flex items-center justify-between">
              <span className="font-label-lg text-label-lg text-on-surface font-semibold">{stake.pool_name}</span>
              <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums">{formatMoney(stake.amount)} GHS</span>
            </div>
            <div className="flex items-center justify-between font-body-sm text-body-sm text-on-surface-variant">
              <span>
                {pct(stake.daily_rate)} daily{stake.compounding ? ' · compounding' : ''}
              </span>
              <span className="text-primary font-semibold tabular-nums">+{formatMoney(accruedAt(stake, now))} GHS unclaimed</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
              <div className="h-full bg-primary rounded-full" style={{ width: `${done}%` }} />
            </div>
            <div className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant">
              <span>Harvested {formatMoney(stake.harvested)} GHS</span>
              <span className="font-mono">Matures in {countdown(stake.matures_at - now)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function History({ stakes }: { stakes: ClosedStake[] }) {
  if (stakes.length === 0) return <EmptyNote icon="history" text="Finished stakes will show up here." />;
  return (
    <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
      {stakes.map((stake, i) => (
        <div key={stake.id} className={`p-space-md flex items-center justify-between${i % 2 ? ' bg-surface-container-low/40' : ''}`}>
          <div className="flex flex-col">
            <span className="font-label-lg text-label-lg text-on-surface font-semibold">{stake.pool_name}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              {formatMoney(stake.amount)} GHS · {stake.term_days} days · closed{' '}
              {new Date(stake.closed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
            </span>
          </div>
          <span className="font-label-lg text-label-lg text-primary font-bold tabular-nums">+{formatMoney(stake.harvested)} GHS</span>
        </div>
      ))}
    </div>
  );
}

function EmptyNote({ icon, text }: { icon: IconName; text: string }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center shadow-md">
      <Icon name={icon} className="text-[30px] text-on-surface-variant" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
    </div>
  );
}
