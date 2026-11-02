'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from './icon';
import type { IconName } from './icon-names';

type Tab = { href: string; label: string; icon: IconName };

// My Team (refer & earn) isn't a tab: it opens from the shortcut on the Home dashboard.
const TABS: Tab[] = [
  { href: '/', label: 'Home', icon: 'home' },
  { href: '/games', label: 'Games', icon: 'sports_esports' },
  { href: '/invest', label: 'Invest', icon: 'trending_up' },
  { href: '/free-money', label: 'Free Money', icon: 'redeem' },
];

const TAB = 'flex flex-col items-center justify-center gap-0.5 w-16 h-full';
const ACTIVE =
  "transition-all active:scale-90 text-primary relative before:content-[''] before:absolute before:top-1 before:w-6 before:h-0.5 before:bg-primary before:rounded-full before:shadow-[0_0_12px_#a3e635]";
const INACTIVE = 'text-on-surface-variant hover:text-on-surface transition-all active:scale-90';

export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav className="fixed bottom-0 inset-x-0 z-50 pb-safe bg-surface-container-low/95 backdrop-blur-xl shadow-[0_-8px_24px_rgba(0,0,0,0.6)]">
      <div className="flex justify-around items-center h-16 px-space-xs">
        {TABS.map((tab) => {
          const active = tab.href === pathname;
          return (
            <Link
              key={tab.label}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              className={`${TAB} ${active ? ACTIVE : INACTIVE}`}
            >
              <Icon name={tab.icon} className="text-[22px]" />
              <span className="font-label-sm text-label-sm">{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
