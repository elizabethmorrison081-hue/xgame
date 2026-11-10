'use client';

import Link from 'next/link';
import dailyRewardArt from '@/assets/art/daily-reward.svg';
import { useApp } from '@/components/app/app-provider';
import { ArtImage } from '@/components/art-image';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';

type CheckIn = { check_in: { streak: number; claimed_today: boolean } };

const fetchCheckIn = () => rpc<CheckIn>('rewards_state');

/** Lobby banner for the daily check-in bonus, with the amounts set in app_settings. */
export function HomePromo() {
  const { profile, settings, money } = useApp();
  const { data } = useRemote(fetchCheckIn, Boolean(profile));
  const rewards = settings.checkInRewards.map((r) => num(r));
  const days = Math.max(1, rewards.length);
  const total = rewards.reduce((sum, r) => sum + r, 0);
  const status = !data
    ? 'Claim once a day'
    : data.check_in.claimed_today
      ? 'Claimed today'
      : `Day ${(data.check_in.streak % days) + 1} ready`;

  return (
    <div className="relative w-full rounded-2xl bg-gradient-to-r from-surface-container-high via-surface-container to-surface-container-low overflow-hidden shadow-xl p-space-md flex flex-col justify-between">
      <div className="absolute -right-8 -top-8 w-40 h-40 bg-primary/10 rounded-full blur-2xl pointer-events-none" />
      <div className="absolute -left-6 -bottom-6 w-32 h-32 bg-secondary-container/20 rounded-full blur-xl pointer-events-none" />
      <div className="relative z-10 flex items-start justify-between gap-2">
        <div className="flex flex-col max-w-[65%]">
          <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tertiary-container/30 text-tertiary w-fit mb-1">
            <Icon name="local_fire_department" className="text-[12px]" />
            <span className="font-label-sm text-label-sm uppercase tracking-wide">Daily Rewards</span>
          </div>
          <h2 className="font-headline-md text-headline-md text-on-surface leading-tight tracking-tight">
            Check-in Bonus <span className="text-primary font-headline-xl text-headline-lg">+{money.whole(total)} {money.code}</span>
          </h2>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
            Check in {days} days in a row: {rewards.map((r) => money.whole(r)).join(' + ')} {money.code}. Plus daily tasks and promo codes.
          </p>
        </div>
        <div className="relative w-24 h-24 shrink-0 rounded-2xl overflow-hidden shadow-md ring-1 ring-primary/20">
          <ArtImage src={dailyRewardArt} alt="A gift box bursting open with cedi coins" eager className="w-full h-full object-cover" />
        </div>
      </div>
      <div className="relative z-10 mt-3 pt-2 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-full bg-primary${data?.check_in.claimed_today ? '' : ' animate-ping'}`} />
          <span className="font-label-sm text-label-sm text-primary font-bold uppercase tracking-wider">{status}</span>
        </div>
        <Link
          href="/free-money"
          className="px-4 py-1.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center gap-1 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all"
        >
          <span>{data?.check_in.claimed_today ? 'View Rewards' : 'Claim Now'}</span>
          <Icon name="bolt" className="text-[16px]" />
        </Link>
      </div>
    </div>
  );
}
