'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMoney, useWallet } from '@/components/app/app-provider';
import { formatMoney } from '@/lib/money';
import { BrandMark, Wordmark } from './brand-logo';
import { Icon } from './icon';

const SECTION_LABELS: Record<string, string> = {
  '/': 'Home',
  '/games': 'Games',
  '/invest': 'Invest',
  '/free-money': 'Free Money',
};

/** Top bar of the tab screens: brand, section name, wallet balance and deposit shortcut. */
export function TabHeader() {
  const pathname = usePathname();
  const section = SECTION_LABELS[pathname] ?? 'Home';
  const { balance, fx } = useWallet();
  const money = useMoney();

  return (
    // --app-strip: the admins' maintenance strip above it (see maintenance-gate.tsx).
    <header className="fixed top-[var(--app-strip,0px)] inset-x-0 z-50 bg-surface-container-lowest/90 backdrop-blur-xl pt-safe shadow-[0_4px_20px_rgba(0,0,0,0.5)]">
      <div className="h-16 px-space-md flex items-center justify-between gap-space-xs">
        <Link href="/" aria-label="XGAME home" className="flex items-center gap-space-sm">
          <BrandMark className="h-8 w-8 shrink-0" cutout="#070b17" />
          <div className="flex flex-col">
            <Wordmark className="text-[16px] leading-tight" />
            <span className="font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant font-bold leading-none">
              {section}
            </span>
          </div>
        </Link>
        <div className="flex items-center gap-space-xs">
          <div className="flex flex-col items-end px-space-sm py-1 rounded bg-surface-container-low shadow-inner">
            <div className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
              <span className="font-label-md text-label-md text-on-surface font-bold">
                {balance === null ? '$—' : `$${formatMoney(balance / fx)}`}
              </span>
            </div>
            <span className="font-label-sm text-label-sm text-on-surface-variant font-medium whitespace-nowrap">
              {balance === null ? `— ${money.code}` : `${money.whole(balance)} ${money.code}`}
            </span>
          </div>
          <Link
            href="/deposit"
            className="h-9 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center justify-center gap-1 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all"
          >
            <Icon name="add_circle" className="text-[16px]" />
            <span>Deposit</span>
          </Link>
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
