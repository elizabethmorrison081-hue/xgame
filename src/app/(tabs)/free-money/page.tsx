import type { Metadata } from 'next';
import Link from 'next/link';
import { ChristmasBanner } from '@/components/festive/festive';
import { Snowfall } from '@/components/festive/snowfall';
import { DailyRewards } from '@/components/free-money/daily-rewards';
import { Icon } from '@/components/icon';

export const metadata: Metadata = {
  title: 'Free Money',
};

export default function FreeMoneyPage() {
  return (
    <div className="relative flex flex-col w-full px-space-md pt-space-sm pb-space-md gap-space-md">
      <Snowfall />
      <div className="relative">
        <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">Free Money</h1>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Check in every day, finish quick tasks and redeem promo codes.
        </p>
      </div>

      <ChristmasBanner />

      <DailyRewards />

      <Link
        href="/team"
        className="rounded-lg bg-surface-container-low px-space-md py-space-sm flex items-center gap-space-sm active:scale-[0.98] transition-all"
      >
        <Icon name="groups" className="text-[20px] text-secondary" />
        <span className="flex-1 font-label-md text-label-md text-on-surface">Invite friends to earn more</span>
        <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
      </Link>

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        One check-in per day per account. Several accounts on one device lose access to rewards.
      </p>
    </div>
  );
}
