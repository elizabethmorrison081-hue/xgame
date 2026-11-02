import type { Metadata } from 'next';
import Link from 'next/link';
import { DailyRewards } from '@/components/free-money/daily-rewards';
import { Icon } from '@/components/icon';

export const metadata: Metadata = {
  title: 'Free Money',
};

export default function FreeMoneyPage() {
  return (
    <div className="flex flex-col w-full px-space-md space-y-space-md">
      {/* Program hero */}
      <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
        <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-tertiary-container/15 blur-2xl pointer-events-none" />
        <div className="absolute right-0 bottom-0 w-32 h-32 rounded-full bg-primary/10 blur-xl pointer-events-none" />
        <div className="relative z-10 flex flex-col space-y-space-xs">
          <div className="inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-full bg-surface-container-lowest text-tertiary shadow-sm">
            <span className="w-2 h-2 rounded-full bg-tertiary animate-ping" />
            <span className="font-label-sm text-label-sm uppercase tracking-wider">Daily Rewards</span>
          </div>
          <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">
            Free Bonuses <span className="text-primary">Every Day</span>
          </h1>
          <p className="font-body-md text-body-md text-on-surface-variant">
            Check in daily, finish quick tasks and redeem promo codes. No invites needed: this is your own bonus
            program.
          </p>
          <div className="pt-space-xs flex items-center gap-space-xs text-on-surface-variant font-label-sm text-label-sm">
            <Icon name="bolt" className="text-[16px] text-primary" filled />
            <span>Rewards land in your balance as soon as you claim them.</span>
          </div>
        </div>
      </div>

      <DailyRewards />

      {/* Pointer to the referral program, which lives on the Home dashboard */}
      <Link
        href="/"
        className="rounded-lg bg-surface-container-low p-space-md flex items-center gap-space-sm shadow-inner active:scale-[0.98] transition-all"
      >
        <div className="w-10 h-10 rounded-full bg-secondary-container/20 text-secondary flex items-center justify-center shrink-0">
          <Icon name="groups" className="text-[22px]" />
        </div>
        <div className="flex-1 flex flex-col">
          <span className="font-label-lg text-label-lg text-on-surface font-bold">Looking for Refer &amp; Earn?</span>
          <span className="font-body-sm text-body-sm text-on-surface-variant">
            Inviting friends is a separate program: open My Team on your Home dashboard.
          </span>
        </div>
        <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
      </Link>

      {/* Rules */}
      <div className="rounded-lg bg-surface-container-low p-space-md space-y-space-xs shadow-inner">
        <div className="flex items-center gap-1.5 text-tertiary">
          <Icon name="verified_user" className="text-[18px]" />
          <h3 className="font-label-lg text-label-lg font-bold">Program Rules</h3>
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant leading-relaxed">
          One check-in per day per account. Daily tasks reset at midnight local time. Bonus amounts and codes can change
          during promotions.
        </p>
        <div className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
          <Icon name="warning" className="text-[18px] shrink-0 mt-0.5" />
          <span>Multiple accounts on the same device lose access to daily rewards.</span>
        </div>
      </div>
    </div>
  );
}
