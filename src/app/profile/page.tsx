import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { AccountSection, AdminLink, ProfileBalance, ProfileIdentity } from '@/components/profile/profile-balance';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'Profile',
};

const MENU: { section: string; items: { label: string; detail: string; href: string; icon: IconName; tone: string }[] }[] = [
  {
    section: 'Wallet',
    items: [
      { label: 'Deposit', detail: 'Mobile money or crypto', href: '/deposit', icon: 'add_card', tone: 'text-primary' },
      { label: 'Withdraw', detail: 'Cash out to MoMo or USDT', href: '/withdraw', icon: 'arrow_outward', tone: 'text-secondary' },
    ],
  },
  {
    section: 'Rewards',
    items: [
      { label: 'Free Money', detail: 'Daily check-in, tasks and codes', href: '/free-money', icon: 'redeem', tone: 'text-tertiary' },
    ],
  },
  {
    section: 'Help',
    items: [
      { label: 'Support 24/7', detail: 'FAQ, live chat and WhatsApp', href: '/support', icon: 'support_agent', tone: 'text-tertiary' },
      { label: 'About XGAME', detail: 'Who we are and how play works', href: '/about', icon: 'verified_user', tone: 'text-primary' },
    ],
  },
];

export default function ProfilePage() {
  return (
    <>
      <StackHeader title="Profile" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
          {/* Identity */}
          <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
            <div className="absolute -right-10 -top-10 w-40 h-40 rounded-full bg-primary/10 blur-2xl pointer-events-none" />
            <div className="relative flex items-center gap-space-md">
              <div className="w-16 h-16 shrink-0 rounded-full bg-primary flex items-center justify-center shadow-[0_4px_16px_rgba(163,230,53,0.35)]">
                <Icon name="person" className="text-on-primary text-[34px]" />
              </div>
              <ProfileIdentity />
            </div>
            <ProfileBalance />
          </div>

          <AdminLink />

          {/* Menu */}
          {MENU.map((group) => (
            <div key={group.section} className="space-y-space-xs">
              <span className="px-1 font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{group.section}</span>
              <div className="rounded-lg bg-surface-container overflow-hidden shadow-md">
                {group.items.map((item, i) => (
                  <Link
                    key={item.label}
                    href={item.href}
                    className={`p-space-md flex items-center gap-space-sm hover:bg-surface-container-high transition-colors${i % 2 ? ' bg-surface-container-low/40' : ''}`}
                  >
                    <div className={`w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center shrink-0 ${item.tone}`}>
                      <Icon name={item.icon} className="text-[20px]" />
                    </div>
                    <div className="flex-1 flex flex-col">
                      <span className="font-label-lg text-label-lg text-on-surface font-semibold">{item.label}</span>
                      <span className="font-body-sm text-body-sm text-on-surface-variant">{item.detail}</span>
                    </div>
                    <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
                  </Link>
                ))}
              </div>
            </div>
          ))}

          <AccountSection />
        </div>
      </main>
    </>
  );
}
