'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { useAdminEntry } from '@/components/app/admin-entry';
import { PUBLIC_PAGES, useApp } from '@/components/app/app-provider';
import { BrandMark, Wordmark } from '@/components/brand-logo';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { useLive } from '@/lib/live';
import { useRemote } from '@/lib/use-remote';
import { createClient } from '@/utils/supabase/client';

/** Height of the admins' strip; the fixed headers move down by it (var(--app-strip)). */
const STRIP_HEIGHT = '1.5rem';

/**
 * Pages players keep during maintenance: the server refuses new requests there, but an open
 * deposit can still be paid in or cancelled, and a waiting withdrawal cancelled.
 */
const OPEN_PAGES = ['/deposit', '/withdraw'];
/** Kept while the player has a bet waiting or in the air, so they can still cash it out. */
const AVIATOR_PAGE = '/games/aviator';
/** While such a bet is in play, how often to look whether it has landed. */
const BET_POLL_MS = 3_000;

type AviatorMine = { mine?: { status?: string }[] } | null;

/**
 * Whether the player has an Aviator bet waiting for its round or in the air; null while not known.
 * Looks only while `active`, and again every few seconds while there is one.
 */
function useAviatorBetInPlay(active: boolean): boolean | null {
  const [inPlay, setInPlay] = useState<boolean | null>(null);
  // Maintenance ended: what was known no longer counts the next time.
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    setInPlay(null);
  }

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const state = await rpc<AviatorMine>('aviator_state');
        if (!alive) return;
        const live = (state?.mine ?? []).some((bet) => bet.status === 'queued' || bet.status === 'placed');
        setInPlay(live);
        // No new bets can be placed during maintenance, so once there is none, that stays so.
        if (live) timer = setTimeout(look, BET_POLL_MS);
      } catch {
        if (alive) timer = setTimeout(look, BET_POLL_MS * 2);
      }
    };
    timer = setTimeout(look, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active]);

  return active ? inPlay : null;
}

/** Whether a signed-in player is kept out of this page during maintenance. */
function keptOut(pathname: string, betInPlay: boolean | null) {
  if (PUBLIC_PAGES.includes(pathname) || OPEN_PAGES.includes(pathname)) return false;
  // While it isn't known yet, the game stays (its new bets are off), so a bet in the air isn't lost.
  return !(pathname === AVIATOR_PAGE && betInPlay !== false);
}

/** The player's open deposit request and waiting withdrawal, if any (their own rows only). */
async function fetchOpenRequests() {
  const supabase = createClient();
  const [deposits, withdrawals] = await Promise.all([
    supabase.from('deposits').select('id', { count: 'exact', head: true }).eq('status', 'awaiting_payment'),
    supabase.from('withdrawals').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
  ]);
  return { deposit: (deposits.count ?? 0) > 0, withdrawal: (withdrawals.count ?? 0) > 0 };
}

/**
 * Maintenance mode (app_settings.maintenance, live). Signed-in players get the maintenance page
 * instead of the app, except on the pages that work without an account, Deposit and Withdraw (to
 * finish or cancel open requests) and Aviator while a bet of theirs is in play. Admins keep the app
 * and see a slim strip that it is on. The server refuses players' new bets and requests anyway
 * ('maintenance').
 */
export function MaintenanceGate({ children }: { children: ReactNode }) {
  const { profile, settings } = useApp();
  const pathname = usePathname();
  const { enabled, message } = settings.maintenance;
  const admin = profile?.role === 'admin';
  const player = enabled && profile !== null && !admin;
  const betInPlay = useAviatorBetInPlay(player);
  const { data: open, reload: reloadOpen } = useRemote(fetchOpenRequests, player);
  useLive('me', () => {
    if (player) reloadOpen();
  });
  const blocked = player && keptOut(pathname, betInPlay);
  // The admin dashboard shows the switch itself (at its secret address; under the hood it is /admin).
  const { path: adminBase } = useAdminEntry();
  const inAdmin = pathname === '/admin' || (adminBase !== null && (pathname === adminBase || pathname.startsWith(`${adminBase}/`)));
  const strip = enabled && admin && !inAdmin;

  useEffect(() => {
    if (!strip) return;
    const root = document.documentElement;
    root.style.setProperty('--app-strip', STRIP_HEIGHT);
    return () => {
      root.style.removeProperty('--app-strip');
    };
  }, [strip]);

  if (blocked) {
    return (
      <MaintenanceScreen
        message={message}
        betInPlay={betInPlay === true}
        openDeposit={player && open?.deposit === true}
        openWithdrawal={player && open?.withdrawal === true}
      />
    );
  }
  return (
    <>
      {strip && (
        <div role="status" className="sticky top-0 z-[60] w-full pt-safe bg-tertiary-container text-on-tertiary-container">
          <div className="h-6 px-space-md flex items-center justify-center gap-1.5 font-label-sm text-label-sm font-bold uppercase tracking-wider">
            <Icon name="construction" className="text-[14px]" />
            <span className="truncate">Maintenance mode is on</span>
            {adminBase && (
              <Link href={adminBase} className="shrink-0 underline underline-offset-2">
                Manage
              </Link>
            )}
          </div>
        </div>
      )}
      {children}
    </>
  );
}

type ScreenProps = { message: string; betInPlay: boolean; openDeposit: boolean; openWithdrawal: boolean };

function MaintenanceScreen({ message, betInPlay, openDeposit, openWithdrawal }: ScreenProps) {
  const { signOut } = useApp();

  return (
    <main className="relative flex flex-col w-full min-h-screen bg-surface overflow-hidden pt-safe pb-safe">
      <div className="absolute -right-24 -top-24 w-72 h-72 rounded-full bg-tertiary-container/10 blur-3xl pointer-events-none" />
      <div className="absolute -left-24 top-1/3 w-64 h-64 rounded-full bg-secondary-container/10 blur-3xl pointer-events-none" />

      <div className="relative flex flex-col items-center justify-center text-center w-full max-w-md mx-auto px-space-md py-space-xl gap-space-lg flex-1">
        <div className="flex items-center gap-space-sm">
          <BrandMark className="h-10 w-10 shrink-0" />
          <Wordmark className="text-[22px] leading-none" />
        </div>

        <div className="w-20 h-20 rounded-full bg-tertiary-container/15 text-tertiary flex items-center justify-center">
          <Icon name="construction" className="text-[40px]" />
        </div>

        <div className="flex flex-col gap-space-xs w-full">
          <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">We&apos;ll be right back</h1>
          <p className="font-body-md text-body-md text-on-surface-variant whitespace-pre-line break-words">
            {message.trim() || 'XGAME is getting an update. Please check back in a little while.'}
          </p>
        </div>

        <p className="flex items-start gap-1.5 text-left font-body-sm text-body-sm text-on-surface-variant">
          <Icon name="verified_user" className="text-[16px] text-primary shrink-0" />
          <span>Your balance, plans and rewards are safe. The app opens again by itself as soon as we&apos;re done.</span>
        </p>

        {(betInPlay || openDeposit || openWithdrawal) && (
          <div className="flex flex-col w-full gap-space-xs text-left">
            <span className="px-1 font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Still open for you</span>
            {betInPlay && (
              <OpenItem href={AVIATOR_PAGE} icon="rocket_launch" title="Your Aviator bet is in play" detail="Open the game to cash it out." urgent />
            )}
            {openDeposit && (
              <OpenItem href="/deposit" icon="add_card" title="Your open deposit request" detail="Already paid? Finish it there, or cancel it." />
            )}
            {openWithdrawal && (
              <OpenItem href="/withdraw" icon="arrow_outward" title="Your withdrawal is waiting" detail="See it there, or cancel it." />
            )}
          </div>
        )}

        <div className="flex flex-col w-full gap-space-sm">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all"
          >
            <Icon name="refresh" className="text-[20px]" />
            Check again
          </button>
          <Link
            href="/support"
            className="w-full h-12 rounded-full bg-secondary-container text-on-secondary-container font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all"
          >
            <Icon name="support_agent" className="text-[20px]" />
            Contact support
          </Link>
          <button type="button" onClick={() => void signOut()} className="font-label-md text-label-md text-on-surface-variant py-1">
            Log out
          </button>
        </div>
      </div>
    </main>
  );
}

/** A page the player can still use during maintenance, for something of theirs that is open. */
function OpenItem({ href, icon, title, detail, urgent }: { href: string; icon: IconName; title: string; detail: string; urgent?: boolean }) {
  return (
    <Link
      href={href}
      className={`flex items-center gap-space-sm rounded-lg bg-surface-container px-space-md py-space-sm active:scale-[0.98] transition-all ${urgent ? 'ring-1 ring-primary/60' : ''}`}
    >
      <span
        className={`w-9 h-9 shrink-0 rounded-full bg-surface-container-highest flex items-center justify-center ${urgent ? 'text-primary' : 'text-secondary'}`}
      >
        <Icon name={icon} className="text-[20px]" />
      </span>
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="font-label-lg text-label-lg text-on-surface font-semibold">{title}</span>
        <span className="font-body-sm text-body-sm text-on-surface-variant">{detail}</span>
      </span>
      <Icon name="chevron_right" className="text-[20px] text-on-surface-variant shrink-0" />
    </Link>
  );
}
