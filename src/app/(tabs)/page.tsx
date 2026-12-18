import type { Metadata } from 'next';
import Link from 'next/link';
import { FestiveText } from '@/components/festive/festive';
import { Snowfall } from '@/components/festive/snowfall';
import { HomePromo } from '@/components/home/home-promo';
import { LiveTicker } from '@/components/home/live-ticker';
import { QuickGames } from '@/components/home/quick-games';
import { RefreshBalanceButton, WalletBalance } from '@/components/home/wallet-balance';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

export const metadata: Metadata = {
  title: 'Lobby',
};

const CATEGORIES: { label: string; href: string; icon: IconName; iconClassName?: string }[] = [
  { label: 'All', href: '/games', icon: 'apps' },
  { label: 'Casino', href: '/games?category=cards', icon: 'casino' },
  { label: 'Quick Games', href: '/games?category=crash', icon: 'rocket_launch' },
  { label: 'Invest Plans', href: '/invest', icon: 'monetization_on' },
  { label: 'Live Bets', href: '/games/aviator', icon: 'sensors', iconClassName: 'text-primary' },
];

const SHORTCUTS: { label: string; href: string; icon: IconName; tone: string; dot?: boolean }[] = [
  { label: 'My Team', href: '/team', icon: 'groups', tone: 'text-secondary' },
  { label: 'About XGAME', href: '/about', icon: 'verified_user', tone: 'text-primary' },
  { label: 'Support 24/7', href: '/support', icon: 'support_agent', tone: 'text-tertiary', dot: true },
];

export default function HomePage() {
  return (
    <div className="relative flex flex-col w-full pb-6 space-y-4">
      <Snowfall />
      {/* Category quick selector */}
      <section className="relative w-full px-space-md pt-2">
        <div className="flex items-center gap-space-xs overflow-x-auto py-1">
          {CATEGORIES.map((category, i) => (
            <Link
              key={category.label}
              href={category.href}
              className={
                i === 0
                  ? 'shrink-0 px-4 py-2 rounded-full bg-secondary-container text-on-secondary-container font-label-md text-label-md flex items-center gap-1.5 shadow-[0_4px_16px_rgba(234,240,255,0.18)] active:scale-95 transition-all'
                  : 'shrink-0 px-4 py-2 rounded-full bg-surface-container text-on-surface-variant hover:text-on-surface font-label-md text-label-md flex items-center gap-1.5 active:scale-95 transition-all'
              }
            >
              <Icon
                name={category.icon}
                className={category.iconClassName ? `text-[16px] ${category.iconClassName}` : 'text-[16px]'}
              />
              <span>{category.label}</span>
            </Link>
          ))}
        </div>
      </section>

      {/* Promo banner: the daily check-in bonus */}
      <section className="w-full px-space-md">
        <HomePromo />
      </section>

      {/* Wallet strip */}
      <section className="w-full px-space-md">
        <div className="w-full rounded-2xl bg-surface-container-high p-space-md shadow-md flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex flex-col">
              <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider font-semibold">
                Total Liquid Balance
              </span>
              <WalletBalance />
            </div>
            <RefreshBalanceButton />
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1">
            <Link
              href="/deposit"
              className="py-2 px-2 rounded-xl bg-primary text-on-primary font-label-md text-label-md flex items-center justify-center gap-1 font-bold shadow-[0_4px_12px_rgba(163,230,53,0.25)] active:scale-95 transition-all"
            >
              <Icon name="add_card" className="text-[18px]" />
              <span>Deposit</span>
            </Link>
            <Link
              href="/withdraw"
              className="py-2 px-2 rounded-xl bg-surface-container-low text-on-surface font-label-md text-label-md flex items-center justify-center gap-1 font-bold active:scale-95 transition-all"
            >
              <Icon name="arrow_outward" className="text-[18px] text-secondary" />
              <span>Withdraw</span>
            </Link>
            <Link
              href="/free-money"
              className="py-2 px-2 rounded-xl bg-surface-container text-tertiary-fixed font-label-md text-label-md flex items-center justify-center gap-1 font-bold active:scale-95 transition-all relative overflow-hidden"
            >
              <Icon name="card_giftcard" className="text-[18px] text-tertiary" />
              <span>
                <FestiveText festive="Christmas" plain="Check-in" />
              </span>
              <span className="absolute top-0 right-0 w-2 h-2 rounded-full bg-tertiary" />
            </Link>
          </div>
        </div>
      </section>

      {/* Live payout feed */}
      <section className="w-full px-space-md">
        <div className="w-full rounded-xl bg-surface-container-lowest px-3 py-2 flex items-center gap-2 overflow-hidden shadow-inner">
          <div className="flex items-center gap-1 shrink-0 text-primary">
            <Icon name="campaign" className="text-[16px] animate-pulse" />
            <span className="font-label-sm text-label-sm font-bold uppercase tracking-wider">Live</span>
          </div>
          <LiveTicker />
        </div>
      </section>

      {/* Quick games row */}
      <section className="w-full flex flex-col space-y-2">
        <div className="flex items-center justify-between px-space-md">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-4 rounded-full bg-primary" />
            <h3 className="font-headline-md text-headline-md text-on-surface">Quick Games</h3>
          </div>
          <Link
            href="/games"
            className="font-label-md text-label-md text-secondary flex items-center gap-0.5 active:translate-x-0.5 transition-transform"
          >
            <span>View All</span>
            <Icon name="chevron_right" className="text-[16px]" />
          </Link>
        </div>
        <QuickGames />
      </section>

      {/* Plans preview: intentionally empty in the design, but it keeps the section spacing. */}
      <section className="w-full px-space-md" />

      {/* Shortcuts */}
      <section className="w-full px-space-md pt-2">
        <div className="grid grid-cols-3 gap-2.5">
          {SHORTCUTS.map((shortcut) => (
            <Link
              key={shortcut.label}
              href={shortcut.href}
              className={`p-3 rounded-2xl bg-surface-container flex flex-col items-center justify-center gap-1.5 active:scale-95 transition-all text-center${shortcut.dot ? ' relative' : ''}`}
            >
              <div
                className={`w-10 h-10 rounded-full bg-surface-container-high flex items-center justify-center ${shortcut.tone}`}
              >
                <Icon name={shortcut.icon} className="text-[20px]" />
              </div>
              <span className="font-label-md text-label-md text-on-surface font-semibold">{shortcut.label}</span>
              {shortcut.dot && <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-primary" />}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
