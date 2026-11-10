'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, type ReactNode } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { useRemote } from '@/lib/use-remote';
import { AdminHome } from './admin-home';
import { CryptoPanel } from './crypto-panel';
import { isSection, SECTIONS, type Overview, type Section } from './admin-sections';
import { ErrorNote, usePoll } from './admin-ui';
import { DepositsPanel } from './deposits-panel';
import { DevicesPanel } from './devices-panel';
import { GamesPanel } from './games-panel';
import { PlansPanel } from './plans-panel';
import { PromosPanel } from './promos-panel';
import { SettingsSection } from './settings-panel';
import { SmsPanel } from './sms-panel';
import { UsersPanel } from './users-panel';
import { WithdrawalsPanel } from './withdrawals-panel';

const fetchOverview = () => rpc<Overview>('admin_overview');

/**
 * Admin dashboard. The start page shows what is waiting, today's numbers and a menu of every
 * section; a section opens on its own page (?s=withdrawals) with a way back, so the phone's back
 * button works too.
 */
export function AdminDashboard() {
  const { profile } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const isAdmin = profile?.role === 'admin';
  const { data: overview, error, errorCode, reload } = useRemote(fetchOverview, isAdmin);
  usePoll(reload, 20_000);

  const raw = params.get('s');
  const section: Section | null = isSection(raw) ? raw : null;
  const player = params.get('player');

  const open = useCallback(
    (next: Section | null, extra?: Record<string, string>) => {
      const query = next ? `?${new URLSearchParams({ s: next, ...extra })}` : '';
      router.push(`/admin${query}`);
      window.scrollTo({ top: 0 });
    },
    [router],
  );
  const openPlayer = useCallback((id: string) => open('players', { player: id }), [open]);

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

  if (!section) {
    return (
      <div className="flex flex-col w-full max-w-3xl mx-auto px-space-md py-space-sm gap-space-md pb-12">
        {error && !overview && <ErrorNote message={error} />}
        <AdminHome overview={overview} onOpen={(s) => open(s)} onOpenPlayer={openPlayer} />
      </div>
    );
  }

  const info = SECTIONS[section];
  const count = overview && info.badge ? info.badge(overview) : 0;
  let body: ReactNode;
  switch (section) {
    case 'withdrawals':
      body = <WithdrawalsPanel onOpenPlayer={openPlayer} onChange={reload} />;
      break;
    case 'deposits':
      body = <DepositsPanel onOpenPlayer={openPlayer} onChange={reload} />;
      break;
    case 'crypto':
      body = <CryptoPanel onChange={reload} />;
      break;
    case 'sms':
      body = <SmsPanel onOpenPlayer={openPlayer} onChange={reload} />;
      break;
    case 'players':
      body = <UsersPanel selected={player} onSelect={(id) => (id ? openPlayer(id) : open('players'))} />;
      break;
    case 'devices':
      body = <DevicesPanel onOpenPlayer={openPlayer} />;
      break;
    case 'games':
      body = <GamesPanel />;
      break;
    case 'plans':
      body = <PlansPanel />;
      break;
    case 'rewards':
      body = (
        <>
          <SettingsSection groups={['rewards']} />
          <PromosPanel />
        </>
      );
      break;
    case 'payments':
      body = <SettingsSection groups={['momo', 'crypto']} />;
      break;
    case 'withdraw-rules':
      body = <SettingsSection groups={['withdraw']} />;
      break;
    case 'support':
      body = <SettingsSection groups={['support', 'security']} />;
      break;
  }

  return (
    <div className="flex flex-col w-full max-w-3xl mx-auto px-space-md py-space-sm gap-space-md pb-12">
      <div className="flex flex-col gap-space-xs">
        <button
          type="button"
          onClick={() => open(null)}
          className="self-start h-8 pl-2 pr-3 rounded-full bg-surface-container text-secondary font-label-md text-label-md font-bold flex items-center gap-1 active:scale-95 transition-all"
        >
          <Icon name="arrow_back_ios_new" className="text-[14px]" />
          Dashboard
        </button>
        <div className="flex items-start gap-space-sm">
          <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-high text-primary flex items-center justify-center">
            <Icon name={info.icon} className="text-[22px]" />
          </span>
          <div className="min-w-0">
            <h1 className="flex items-center gap-1.5 font-headline-md text-headline-md text-on-surface">
              {info.label}
              {count > 0 && (
                <span className="min-w-6 h-6 px-1.5 rounded-full bg-tertiary text-on-tertiary font-label-md text-label-md font-bold flex items-center justify-center">
                  {count}
                </span>
              )}
            </h1>
            <p className="font-body-sm text-body-sm text-on-surface-variant">{info.blurb}</p>
          </div>
        </div>
      </div>
      {body}
    </div>
  );
}
