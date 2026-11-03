'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { PortfolioCard } from './portfolio-card';
import { StakeSheet } from './stake-sheet';
import { accruedAt, countdown, type ActiveStake, type ClosedStake, type InvestState, type Pool } from './types';
import { VaultTabs, type VaultTab } from './vault-tabs';

type PoolStyle = { icon: IconName; iconClassName: string; tagClassName: string; featured?: boolean };

// Each pool's look; pools added later use the first style.
const POOL_STYLES: Record<string, PoolStyle> = {
  starter: {
    icon: 'water_drop',
    iconClassName: 'bg-surface-container-high text-primary',
    tagClassName: 'bg-surface-container-highest text-primary',
  },
  'gaming-vault': {
    icon: 'casino',
    iconClassName: 'bg-secondary-container/20 text-secondary',
    tagClassName: 'bg-tertiary-container text-on-tertiary-container',
    featured: true,
  },
  syndicate: {
    icon: 'workspace_premium',
    iconClassName: 'bg-surface-container-high text-tertiary-container',
    tagClassName: 'bg-surface-container-highest text-secondary',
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
  const [sheet, setSheet] = useState<{ pool: Pool; key: number } | null>(null);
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
      <div className="flex flex-col w-full px-space-md pt-space-sm gap-space-md">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={load} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-32 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  const active = state.active.map(normalizeActive);
  const pools = state.pools.map(normalizePool);

  return (
    <div className="flex flex-col w-full px-space-md pt-space-sm pb-space-md gap-space-md">
      <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">Invest</h1>

      <PortfolioCard
        stakes={active}
        invested={num(state.totals.invested)}
        returns={num(state.totals.returns)}
        dailyProfit={num(state.totals.daily_profit)}
        clockOffset={clockOffset}
        fx={fx}
        onHarvest={harvest}
      />

      <VaultTabs value={tab} onChange={setTab} mineCount={active.length} />

      {tab === 'pools' && (
        <div className="flex flex-col gap-space-sm">
          {pools.map((pool) => (
            <PoolCard key={pool.id} pool={pool} onStake={() => setSheet({ pool, key: Date.now() })} />
          ))}
          {pools.length === 0 && <EmptyNote icon="savings" text="No pools are open right now." />}
        </div>
      )}
      {tab === 'mine' && <MyStakes stakes={active} clockOffset={clockOffset} />}
      {tab === 'history' && <History stakes={state.history.map(normalizeClosed)} />}

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        A stake is locked for its pool&apos;s term. Yield builds every second and can be harvested any time; the stake
        comes back to your wallet when it matures.
      </p>

      {sheet && (
        <StakeSheet
          key={sheet.key}
          pool={sheet.pool}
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

function PoolCard({ pool, onStake }: { pool: Pool; onStake: () => void }) {
  const style = POOL_STYLES[pool.id] ?? POOL_STYLES.starter;
  const filled = Math.min(100, Math.round((pool.filled / pool.capacity) * 100));
  const full = pool.filled >= pool.capacity - pool.min_stake;

  return (
    <div className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-sm">
      <div className="flex items-center gap-space-sm">
        <div className={`w-10 h-10 shrink-0 rounded-full ${style.iconClassName} flex items-center justify-center`}>
          <Icon name={style.icon} className="text-[22px]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-label-lg text-label-lg text-on-surface font-bold truncate">{pool.name}</span>
            {pool.tag && (
              <span className={`shrink-0 px-1.5 py-px rounded-full ${style.tagClassName} font-label-sm text-[10px] font-bold`}>{pool.tag}</span>
            )}
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            <span className="text-primary font-bold">{pct(pool.daily_rate)} daily</span> · {pool.term_days} days · from{' '}
            {formatWhole(pool.min_stake)} GHS
          </p>
        </div>
        <button
          type="button"
          onClick={onStake}
          disabled={full}
          className={`shrink-0 h-9 px-space-md rounded-full font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 ${
            style.featured ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface hover:bg-primary hover:text-on-primary'
          }`}
        >
          {full ? 'Full' : 'Stake'}
        </button>
      </div>
      <div className="flex items-center gap-space-xs">
        <div className="flex-1 h-1 rounded-full bg-surface-container-highest overflow-hidden">
          <div className="h-full bg-primary rounded-full" style={{ width: `${filled}%` }} />
        </div>
        <span className="font-label-sm text-label-sm text-on-surface-variant tabular-nums">{filled}% full</span>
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
    <ul className="rounded-lg bg-surface-container divide-y divide-white/5">
      {stakes.map((stake) => {
        const term = stake.matures_at - stake.started_at;
        const done = Math.min(100, Math.max(0, ((now - stake.started_at) / term) * 100));
        return (
          <li key={stake.id} className="p-space-md flex flex-col gap-space-xs">
            <div className="flex items-center justify-between gap-space-sm">
              <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{stake.pool_name}</span>
              <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums">{formatMoney(stake.amount)} GHS</span>
            </div>
            <div className="h-1 rounded-full bg-surface-container-highest overflow-hidden">
              <div className="h-full bg-primary rounded-full" style={{ width: `${done}%` }} />
            </div>
            <div className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant">
              <span className="text-primary font-semibold tabular-nums">+{formatMoney(accruedAt(stake, now))} GHS to harvest</span>
              <span className="font-mono">{countdown(stake.matures_at - now)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function History({ stakes }: { stakes: ClosedStake[] }) {
  if (stakes.length === 0) return <EmptyNote icon="history" text="Finished stakes will show up here." />;
  return (
    <ul className="rounded-lg bg-surface-container divide-y divide-white/5">
      {stakes.map((stake) => (
        <li key={stake.id} className="p-space-md flex items-center justify-between gap-space-sm">
          <div className="flex flex-col min-w-0">
            <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{stake.pool_name}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              {formatMoney(stake.amount)} GHS · closed{' '}
              {new Date(stake.closed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
            </span>
          </div>
          <span className="font-label-lg text-label-lg text-primary font-bold tabular-nums">+{formatMoney(stake.harvested)} GHS</span>
        </li>
      ))}
    </ul>
  );
}

function EmptyNote({ icon, text }: { icon: IconName; text: string }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center">
      <Icon name={icon} className="text-[30px] text-on-surface-variant" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
    </div>
  );
}
