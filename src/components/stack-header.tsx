'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { AnnouncementBanner } from './app/announcement-banner';
import { BrandMark } from './brand-logo';
import { Icon } from './icon';

/**
 * Top bar of pushed screens (no tab bar): back button, brand and screen title, then any `actions`
 * beside the profile button. The admin's announcement shows under it, at the top of the page.
 */
export function StackHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  const router = useRouter();

  function goBack() {
    // Opened straight from a link or a new tab: there's no in-app page to go back to.
    if (window.history.length > 1) router.back();
    else router.push('/');
  }

  return (
    <>
      {/* --app-strip: the admins' maintenance strip above it (see maintenance-gate.tsx). */}
      <header className="fixed top-[var(--app-strip,0px)] inset-x-0 z-50 bg-surface-container-lowest/90 backdrop-blur-xl pt-safe shadow-[0_4px_20px_rgba(0,0,0,0.5)]">
        <div className="h-16 px-space-md flex items-center justify-between gap-space-xs">
          <div className="flex items-center gap-space-xs">
            <button
              type="button"
              aria-label="Back"
              onClick={goBack}
              className="w-10 h-10 -ml-2 rounded-full flex items-center justify-center text-on-surface hover:bg-surface-variant/40 active:scale-90 transition-all"
            >
              <Icon name="arrow_back_ios_new" className="text-[20px]" />
            </button>
            <BrandMark className="h-7 w-7 shrink-0" cutout="#070b17" />
            <h1 className="font-headline-md text-headline-md tracking-tight text-on-surface leading-tight truncate max-w-[160px]">
              {title}
            </h1>
          </div>
          <div className="flex items-center gap-space-xs">
            {actions}
            <Link
              href="/profile"
              aria-label="Profile"
              className="w-8 h-8 rounded-full bg-primary flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(163,230,53,0.3)] active:scale-90 transition-all"
            >
              <Icon name="person" className="text-on-primary text-[18px]" />
            </Link>
          </div>
        </div>
      </header>
      {/* Pages start below the bar (pt-16 on their main). The banner sits in that space and gives it
          back (-mb-16), so the page follows right after it; nothing renders without an announcement.
          Positioned, so the page's background doesn't cover it. */}
      <AnnouncementBanner className="relative z-10 -mb-16 px-space-md pt-[4.5rem]" />
    </>
  );
}
