'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { onApiError } from '@/lib/api';
import type { LiveTopic } from '@/lib/live';
import { num } from '@/lib/money';
import { AdminHome } from './admin-home';
import { MONEY_SECTIONS, STATS_POLL_MS, toSection, type Overview, type Section } from './admin-sections';
import { AdminShell } from './admin-shell';
import { BTN_PRIMARY, ErrorNote, Loading, ReauthNotice, useAdminHref, useLoad, useMoneyLocked } from './admin-ui';
import { AppContentPanel } from './app-panel';
import { AuditPanel } from './audit-panel';
import { CryptoPanel } from './crypto-panel';
import { DepositSettingsPanel } from './deposit-settings-panel';
import { DepositsPanel } from './deposits-panel';
import { DevicesPanel } from './devices-panel';
import { GamesPanel } from './games-panel';
import { PlansPanel } from './plans-panel';
import { RewardsPanel } from './rewards-panel';
import { SecurityPanel } from './security-panel';
import { SmsPanel } from './sms-panel';
import { UsersPanel } from './users-panel';
import { WithdrawRulesPanel } from './withdraw-rules-panel';
import { WithdrawalsPanel } from './withdrawals-panel';

/** Changes that move the dashboard's numbers or the menu's counts. */
const OVERVIEW_TOPICS: LiveTopic[] = ['withdrawals', 'deposits', 'sms', 'players', 'devices', 'orders', 'settings', 'games', 'crypto', 'promos'];

/**
 * The admin: a sidebar menu (a drawer on phones) and the open section, kept in the URL
 * (/admin?s=withdrawals, and &player=<id> for one player) so links and the back button work.
 * Everything reloads by itself when something changes on the server.
 */
export function AdminDashboard() {
  const { profile } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const isAdmin = profile?.role === 'admin';
  const moneyLocked = useMoneyLocked();
  const adminHref = useAdminHref();

  // Any admin call refused because the session is too old: the admin logs in again first.
  const [reauth, setReauth] = useState(false);
  useEffect(
    () =>
      onApiError((code) => {
        if (code === 'admin_reauth_required') setReauth(true);
      }),
    [],
  );

  const raw = params.get('s');
  const section = toSection(raw);
  const player = params.get('player');

  // Live, at most once a second (it is a big query). Figures with no signal of their own, like
  // bets, load again every 15 s on the dashboard and every minute elsewhere (the menu's counts).
  const {
    data: overview,
    error,
    code: errorCode,
    reload,
  } = useLoad<Overview>('admin_overview', undefined, isAdmin, {
    live: OVERVIEW_TOPICS,
    debounceMs: 1000,
    pollMs: section === null ? STATS_POLL_MS : 60_000,
  });

  // Old links: Support & security is now Sign-up & security.
  useEffect(() => {
    if (raw === 'support') router.replace(adminHref('?s=security'));
  }, [raw, router, adminHref]);

  const open = useCallback(
    (next: Section | null, extra?: Record<string, string>) => {
      const query = next ? `?${new URLSearchParams({ s: next, ...extra })}` : '';
      router.push(adminHref(query));
      window.scrollTo({ top: 0 });
    },
    [router, adminHref],
  );
  const openPlayer = useCallback((id: string) => open('players', { player: id }), [open]);

  // Still finding out who this is.
  if (!profile) {
    return (
      <AdminShell current={null} overview={null}>
        <Loading rows={3} />
      </AdminShell>
    );
  }

  if (!isAdmin || errorCode === 'forbidden') {
    return (
      <main className="w-full min-h-screen flex items-center justify-center px-space-md py-space-lg">
        <div className="w-full max-w-sm rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-sm text-center">
          <Icon name="lock" className="text-[30px] text-on-surface-variant" />
          <p className="font-body-md text-body-md text-on-surface-variant">This screen is for XGAME admins only.</p>
          <Link href="/" className={BTN_PRIMARY}>
            Back to app
          </Link>
        </div>
      </main>
    );
  }

  let body: ReactNode;
  if (reauth || errorCode === 'admin_reauth_required') {
    body = <ReauthNotice />;
  } else {
    switch (section) {
      case null:
        body = (
          <>
            {error && !overview && <ErrorNote message={error} />}
            <AdminHome overview={overview} onOpen={open} onOpenPlayer={openPlayer} />
          </>
        );
        break;
      case 'audit':
        body = <AuditPanel onOpenPlayer={openPlayer} />;
        break;
      case 'withdrawals':
        body = <WithdrawalsPanel onOpenPlayer={openPlayer} onChange={reload} />;
        break;
      case 'deposits':
        body = <DepositsPanel onOpenPlayer={openPlayer} onChange={reload} />;
        break;
      case 'sms':
        body = <SmsPanel onOpenPlayer={openPlayer} onChange={reload} untrusted={num(overview?.untrusted_sms)} />;
        break;
      case 'crypto':
        body = <CryptoPanel onChange={reload} />;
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
        body = <RewardsPanel />;
        break;
      case 'withdraw-rules':
        body = <WithdrawRulesPanel />;
        break;
      case 'payments':
        body = <DepositSettingsPanel />;
        break;
      case 'security':
        body = <SecurityPanel />;
        break;
      case 'app':
        body = <AppContentPanel />;
        break;
    }
  }

  // Support admins have no money screens, also when one is opened by its address.
  if (moneyLocked && section !== null && MONEY_SECTIONS.has(section) && !reauth) {
    body = (
      <div role="alert" className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-sm text-center">
        <Icon name="lock" className="text-[30px] text-on-surface-variant" />
        <h2 className="font-headline-md text-headline-md text-on-surface">Not available to support admins</h2>
        <p className="font-body-md text-body-md text-on-surface-variant max-w-sm">Money is handled by the owner and main admins.</p>
        <button type="button" onClick={() => open(null)} className={BTN_PRIMARY}>
          Back to the dashboard
        </button>
      </div>
    );
  }

  return (
    <AdminShell current={section ?? 'home'} overview={overview}>
      {body}
    </AdminShell>
  );
}
