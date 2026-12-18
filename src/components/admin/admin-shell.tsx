'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useApp, useSettings } from '@/components/app/app-provider';
import { BrandMark, Wordmark } from '@/components/brand-logo';
import { Icon } from '@/components/icon';
import { GROUPS, groupOf, HOME, SECTIONS, sectionAllowed, type Overview, type Section, type SectionInfo } from './admin-sections';
import { ConfirmProvider, CountBadge, keepFocusInside, LivePill, Loading, useAdminHref } from './admin-ui';

/** A page of the admin: the dashboard ('home') or a section. */
export type AdminPlace = Section | 'home';

/** Where a menu item goes, inside the dashboard's secret address (useAdminHref). */
const hrefOf = (href: (query?: string) => string, id: AdminPlace) => (id === 'home' ? href() : href(`?s=${id}`));
const infoOf = (id: AdminPlace): SectionInfo => (id === 'home' ? HOME : SECTIONS[id]);

function countOf(id: AdminPlace, overview: Overview | null) {
  const badge = infoOf(id).badge;
  return overview && badge ? badge(overview) : 0;
}

/**
 * The admin's frame: the menu in a sidebar on wide screens and in a drawer on phones and tablets,
 * a top bar with the live status, and the open page's title above `children`. `current` is null
 * while the page is still loading. Also provides the confirm dialogs (useConfirm).
 */
export function AdminShell({
  current,
  overview,
  children,
}: {
  current: AdminPlace | null;
  /** For the counts of things waiting, on the menu. */
  overview: Overview | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const drawerId = useId();
  const count = current ? countOf(current, overview) : 0;
  const { maintenance } = useSettings();
  const adminHref = useAdminHref();

  // While the drawer is open: the page behind doesn't scroll, focus is inside the drawer, Escape
  // closes it and focus goes back to the menu button afterwards.
  useEffect(() => {
    if (!open) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => {
      const panel = drawer.current;
      (panel?.querySelector<HTMLElement>('[aria-current="page"]') ?? panel?.querySelector<HTMLElement>('a[href], button'))?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    // Wide enough for the sidebar: the drawer isn't needed any more.
    const wide = window.matchMedia('(min-width: 1024px)');
    const onWide = () => {
      if (wide.matches) setOpen(false);
    };
    wide.addEventListener('change', onWide);
    const button = menuButton.current;
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWide);
      button?.focus();
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <ConfirmProvider>
      <div className="w-full min-h-screen bg-surface">
        {/* Wide screens: the menu is always there. */}
        <aside className="hidden lg:flex fixed inset-y-0 left-0 z-30 w-64 flex-col bg-surface-container-lowest border-r border-white/5">
          <Sidebar current={current} overview={overview} />
        </aside>

        {/* Phones and tablets: a top bar, and the menu in a drawer. */}
        <header
          inert={open}
          className="lg:hidden fixed top-0 inset-x-0 z-40 bg-surface-container-lowest/90 backdrop-blur-xl pt-safe shadow-[0_4px_20px_rgba(0,0,0,0.5)]"
        >
          <div className="h-14 pl-space-xs pr-space-sm flex items-center gap-space-xs">
            <button
              ref={menuButton}
              type="button"
              aria-label="Open the admin menu"
              aria-expanded={open}
              aria-controls={drawerId}
              onClick={() => setOpen(true)}
              className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-on-surface hover:bg-surface-variant/40 active:scale-90 transition-all"
            >
              <Icon name="menu" className="text-[24px]" />
            </button>
            <span className="flex-1 min-w-0 truncate font-headline-md text-headline-md text-on-surface">
              {current ? infoOf(current).label : 'Admin'}
            </span>
            <CountBadge n={count} />
            <LivePill compact />
          </div>
        </header>
        <div className="lg:hidden">
          <div
            aria-hidden="true"
            onClick={close}
            className={`fixed inset-0 z-50 bg-black/60 transition-opacity duration-200 motion-reduce:transition-none ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
          />
          <div
            id={drawerId}
            ref={drawer}
            role="dialog"
            aria-modal="true"
            aria-label="Admin menu"
            inert={!open}
            onKeyDown={keepFocusInside}
            className={`fixed inset-y-0 left-0 z-50 w-[280px] max-w-[85vw] flex flex-col bg-surface-container-lowest pt-safe shadow-[8px_0_40px_rgba(0,0,0,0.6)] duration-200 ease-out motion-reduce:transition-none ${
              open ? 'translate-x-0 visible transition-transform' : '-translate-x-full invisible transition-[transform,visibility]'
            }`}
          >
            <Sidebar current={current} overview={overview} onNavigate={close} onClose={close} />
          </div>
        </div>

        <div inert={open} className="lg:pl-64">
          {/* Wide screens: a bar that stays at the top of the page. */}
          <div className="hidden lg:flex sticky top-0 z-20 h-14 items-center gap-space-sm px-space-xl bg-surface/85 backdrop-blur-xl border-b border-white/5">
            <p className="flex-1 min-w-0 flex items-center gap-1 font-label-lg text-label-lg">
              {current && (
                <>
                  <span className="text-on-surface-variant shrink-0">{groupOf(current)}</span>
                  <Icon name="chevron_right" className="text-[18px] text-on-surface-variant shrink-0" />
                  <span className="text-on-surface truncate">{infoOf(current).label}</span>
                  <CountBadge n={count} className="ml-1" />
                </>
              )}
            </p>
            <LivePill />
            <Link
              href="/"
              className="h-9 px-3 shrink-0 rounded-full bg-surface-container text-on-surface font-label-md text-label-md font-bold flex items-center gap-1.5 hover:bg-surface-container-high transition-colors"
            >
              <Icon name="home" className="text-[18px]" />
              Back to app
            </Link>
          </div>
          <main className="max-w-5xl mx-auto px-space-md lg:px-space-xl pt-[calc(env(safe-area-inset-top,0px)_+_4.25rem)] lg:pt-space-lg pb-[calc(env(safe-area-inset-bottom,0px)_+_4rem)] flex flex-col gap-space-md">
            {/* Players don't see the app right now (the dashboard has the switch). */}
            {maintenance.enabled && current && current !== 'home' && (
              <Link
                href={adminHref()}
                className="flex items-center gap-1.5 rounded-lg bg-tertiary-container/20 px-space-md py-2 font-label-md text-label-md font-semibold text-tertiary hover:bg-tertiary-container/30 transition-colors"
              >
                <Icon name="construction" className="text-[18px] shrink-0" />
                <span className="flex-1 min-w-0">Maintenance mode is on: players see the maintenance screen.</span>
                <span className="shrink-0 underline underline-offset-2">Manage</span>
              </Link>
            )}
            {current && <PageHeader current={current} count={count} />}
            {children}
          </main>
        </div>
      </div>
    </ConfirmProvider>
  );
}

/** The frame with placeholders, while the admin page loads. */
export function AdminShellFallback() {
  return (
    <AdminShell current={null} overview={null}>
      <Loading rows={3} />
    </AdminShell>
  );
}

function PageHeader({ current, count }: { current: AdminPlace; count: number }) {
  const info = infoOf(current);
  return (
    <div className="flex items-start gap-space-sm">
      <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-high text-primary flex items-center justify-center">
        <Icon name={info.icon} className="text-[22px]" />
      </span>
      <div className="min-w-0 flex flex-col gap-0.5">
        <h1 className="flex items-center gap-1.5 font-headline-md text-headline-md lg:text-headline-lg text-on-surface">
          <span className="min-w-0 truncate">{info.label}</span>
          <CountBadge n={count} />
        </h1>
        <p className="font-body-sm text-body-sm text-on-surface-variant">{info.blurb}</p>
      </div>
    </div>
  );
}

function Sidebar({
  current,
  overview,
  onNavigate,
  onClose,
}: {
  current: AdminPlace | null;
  overview: Overview | null;
  /** A link was tapped (the drawer closes). */
  onNavigate?: () => void;
  /** Shows a close button (in the drawer). */
  onClose?: () => void;
}) {
  const { profile, signOut } = useApp();
  const adminHref = useAdminHref();
  // Support admins: no money items (the Money group goes altogether). Until the profile has
  // loaded, money items are left out too, so they never flash up for a support admin.
  const level = profile ? profile.admin_level : 'support';
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((id) => sectionAllowed(id, level)) })).filter((g) => g.items.length > 0);
  return (
    <>
      <div className="h-16 shrink-0 flex items-center gap-2 pl-space-lg pr-space-sm">
        <BrandMark className="h-8 w-8 shrink-0" cutout="#070b17" />
        <span className="flex-1 min-w-0 flex items-baseline gap-1.5">
          <Wordmark className="text-headline-md" />
          <span className="font-label-lg text-label-lg text-on-surface-variant">Admin</span>
        </span>
        {onClose && (
          <button
            type="button"
            aria-label="Close the menu"
            onClick={onClose}
            className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-variant/40 active:scale-90 transition-all"
          >
            <Icon name="close" className="text-[22px]" />
          </button>
        )}
      </div>
      <div className="shrink-0 px-space-lg pb-space-sm">
        <LivePill />
      </div>

      <nav aria-label="Admin sections" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-space-sm py-space-sm flex flex-col gap-space-md">
        {groups.map((group) => (
          <div key={group.title} className="flex flex-col gap-0.5">
            <p className="px-3 pb-1 font-label-sm text-label-sm text-on-surface-variant/70 uppercase tracking-wider">{group.title}</p>
            <ul className="flex flex-col gap-0.5">
              {group.items.map((id) => {
                const info = infoOf(id);
                const active = id === current;
                return (
                  <li key={id}>
                    <Link
                      href={hrefOf(adminHref, id)}
                      aria-current={active ? 'page' : undefined}
                      onClick={onNavigate}
                      className={`h-10 px-3 rounded-full flex items-center gap-3 font-label-lg text-label-lg transition-colors ${
                        active
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
                      }`}
                    >
                      <Icon name={info.icon} filled={active} className="text-[20px] shrink-0" />
                      <span className="flex-1 min-w-0 truncate">{info.label}</span>
                      <CountBadge n={countOf(id, overview)} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-white/5 px-space-md pt-space-md pb-[calc(env(safe-area-inset-bottom,0px)_+_0.75rem)] flex flex-col gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <span className="w-9 h-9 shrink-0 rounded-full bg-primary text-on-primary flex items-center justify-center">
            <Icon name="admin_panel_settings" className="text-[20px]" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block truncate font-label-lg text-label-lg text-on-surface">{profile?.full_name || 'Admin'}</span>
            <span className="block truncate font-body-sm text-body-sm text-on-surface-variant">{profile?.phone ?? ''}</span>
          </span>
        </div>
        <div className="grid grid-cols-2 gap-space-xs">
          <Link
            href="/"
            onClick={onNavigate}
            className="h-9 px-2 rounded-full bg-surface-container text-on-surface font-label-md text-label-md font-bold flex items-center justify-center gap-1 hover:bg-surface-container-high transition-colors"
          >
            <Icon name="home" className="text-[16px]" />
            Back to app
          </Link>
          <button
            type="button"
            onClick={() => void signOut()}
            className="h-9 px-2 rounded-full bg-surface-container text-on-surface font-label-md text-label-md font-bold flex items-center justify-center gap-1 hover:bg-surface-container-high transition-colors"
          >
            <Icon name="logout" className="text-[16px]" />
            Log out
          </button>
        </div>
      </div>
    </>
  );
}
