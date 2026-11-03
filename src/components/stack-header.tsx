'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { BrandMark } from './brand-logo';
import { Icon } from './icon';

/** Top bar of pushed screens (no tab bar): back button, brand and screen title, then any `actions` beside the profile button. */
export function StackHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  const router = useRouter();

  function goBack() {
    // Opened straight from a link or a new tab: there's no in-app page to go back to.
    if (window.history.length > 1) router.back();
    else router.push('/');
  }

  return (
    <header className="fixed top-0 inset-x-0 z-50 bg-surface-container-lowest/90 backdrop-blur-xl pt-safe shadow-[0_4px_20px_rgba(0,0,0,0.5)]">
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
  );
}
