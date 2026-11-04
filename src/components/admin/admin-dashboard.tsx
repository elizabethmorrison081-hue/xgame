'use client';

import { useCallback, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { ErrorNote, usePoll } from './admin-ui';
import { DepositsPanel } from './deposits-panel';
import { DevicesPanel } from './devices-panel';
import { OverviewPanel, type Overview } from './overview-panel';
import { PoolsPanel } from './pools-panel';
import { PromosPanel } from './promos-panel';
import { SettingsPanel } from './settings-panel';
import { SmsPanel } from './sms-panel';
import { UsersPanel } from './users-panel';
import { WithdrawalsPanel } from './withdrawals-panel';

export type Tab = 'overview' | 'deposits' | 'withdrawals' | 'sms' | 'players' | 'devices' | 'settings' | 'promos' | 'pools';

const TABS: { id: Tab; label: string; icon: IconName; badge?: (o: Overview) => number }[] = [
  { id: 'overview', label: 'Overview', icon: 'trending_up' },
  { id: 'withdrawals', label: 'Withdrawals', icon: 'arrow_outward', badge: (o) => num(o.pending_withdrawals) },
  { id: 'deposits', label: 'Deposits', icon: 'add_card', badge: (o) => num(o.pending_deposits) },
  { id: 'sms', label: 'SMS', icon: 'chat', badge: (o) => num(o.unmatched_sms) },
  { id: 'players', label: 'Players', icon: 'groups' },
  { id: 'devices', label: 'Devices', icon: 'devices' },
  { id: 'settings', label: 'Settings', icon: 'tune' },
  { id: 'promos', label: 'Promos', icon: 'redeem' },
  { id: 'pools', label: 'Pools', icon: 'savings' },
];

const fetchOverview = () => rpc<Overview>('admin_overview');

/**
 * Admin dashboard: what needs doing (withdrawals to pay, deposits to check, SMS that didn't
 * match), the players, and every setting that runs the platform.
 */
export function AdminDashboard() {
  const { profile } = useApp();
  const isAdmin = profile?.role === 'admin';
  const { data: overview, error, errorCode, reload } = useRemote(fetchOverview, isAdmin);
  const [tab, setTab] = useState<Tab>('overview');
  const [player, setPlayer] = useState<string | null>(null);
  usePoll(reload, 20_000);

  const openPlayer = useCallback((id: string) => {
    setPlayer(id);
    setTab('players');
    window.scrollTo({ top: 0 });
  }, []);

  if (profile && (!isAdmin || errorCode === 'forbidden')) {
    return (
      <div className="px-space-md py-space-lg">
        <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center">
          <Icon name="lock" className="text-[30px] text-on-surface-variant" />
          <p className="font-body-md text-body-md text-on-surface-variant">This screen is for XGAME admins only.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full max-w-3xl mx-auto px-space-md py-space-sm gap-space-md pb-12">
      <nav
        aria-label="Admin sections"
        className="sticky top-[calc(4rem+env(safe-area-inset-top,0px))] z-40 -mx-space-md px-space-md py-space-xs bg-surface/95 backdrop-blur flex gap-space-xs overflow-x-auto [scrollbar-width:none]"
      >
        {TABS.map((t) => {
          const count = overview && t.badge ? t.badge(overview) : 0;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                if (t.id !== 'players') setPlayer(null);
              }}
              aria-current={active ? 'page' : undefined}
              className={`shrink-0 h-9 pl-2.5 pr-3 rounded-full flex items-center gap-1.5 font-label-md text-label-md font-semibold transition-all ${active ? 'bg-secondary-container text-on-secondary-container shadow-md' : 'bg-surface-container text-on-surface-variant'}`}
            >
              <Icon name={t.icon} className="text-[16px]" />
              {t.label}
              {count > 0 && (
                <span className="min-w-5 h-5 px-1 rounded-full bg-tertiary text-on-tertiary font-label-sm text-[11px] font-bold flex items-center justify-center">
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {tab === 'overview' && (
        <>
          {error && !overview && <ErrorNote message={error} />}
          <OverviewPanel overview={overview} onTab={setTab} onOpenPlayer={openPlayer} />
        </>
      )}
      {tab === 'deposits' && <DepositsPanel onOpenPlayer={openPlayer} onChange={reload} />}
      {tab === 'withdrawals' && <WithdrawalsPanel onOpenPlayer={openPlayer} onChange={reload} />}
      {tab === 'sms' && <SmsPanel onOpenPlayer={openPlayer} onChange={reload} />}
      {tab === 'players' && <UsersPanel selected={player} onSelect={setPlayer} />}
      {tab === 'devices' && <DevicesPanel onOpenPlayer={openPlayer} />}
      {tab === 'settings' && <SettingsPanel />}
      {tab === 'promos' && <PromosPanel />}
      {tab === 'pools' && <PoolsPanel />}
    </div>
  );
}
