'use client';

import Link from 'next/link';
import christmasLights from '@/assets/art/christmas-lights.jpg';
import dailyRewardArt from '@/assets/art/daily-reward.svg';
import { useApp } from '@/components/app/app-provider';
import { ArtImage } from '@/components/art-image';
import { stepsOfOne } from '@/components/festive/festive';
import { Snowflake } from '@/components/festive/snowfall';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { useLive } from '@/lib/live';
import { useFestive } from '@/lib/festive';
import { num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';

type CheckIn = { check_in: { streak: number; claimed_today: boolean } };

const fetchCheckIn = () => rpc<CheckIn>('rewards_state');

/** Lobby banner for the daily check-in bonus, with the amounts set in app_settings. */
export function HomePromo() {
  const { profile, settings, money } = useApp();
  const festive = useFestive();
  const { data, reload } = useRemote(fetchCheckIn, Boolean(profile));
  // The check-in rewards are settings: an admin's change shows straight away.
  useLive('settings', reload);
  const rewards = settings.checkInRewards.map((r) => num(r));
  const days = Math.max(1, rewards.length);
  const total = rewards.reduce((sum, r) => sum + r, 0);
  const plusOne = stepsOfOne(rewards);
  const status = !data
    ? 'Claim once a day'
    : data.check_in.claimed_today
      ? 'Claimed today'
      : `Day ${(data.check_in.streak % days) + 1} ready`;

  return (
    <div className="relative w-full rounded-2xl bg-gradient-to-r from-surface-container-high via-surface-container to-surface-container-low overflow-hidden shadow-xl p-space-md flex flex-col justify-between">
      {festive ? (
        <>
          {/* Christmas lights behind the text, darkened on the left so it stays readable. */}
          <ArtImage src={christmasLights} alt="" eager className="absolute inset-0 w-full h-full object-cover object-[70%_60%] pointer-events-none" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0B1020] via-[#0B1020]/85 to-[#0B1020]/30 pointer-events-none" />
        </>
      ) : (
        <>
          <div className="absolute -right-8 -top-8 w-40 h-40 bg-primary/10 rounded-full blur-2xl pointer-events-none" />
          <div className="absolute -left-6 -bottom-6 w-32 h-32 bg-secondary-container/20 rounded-full blur-xl pointer-events-none" />
        </>
      )}
      <div className="relative z-10 flex items-start justify-between gap-2">
        <div className="flex flex-col max-w-[65%]">
          {festive ? (
            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#C0392B]/90 text-white w-fit mb-1">
              <Snowflake className="w-3 h-3" />
              <span className="font-label-sm text-label-sm uppercase tracking-wide">Merry Christmas</span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tertiary-container/30 text-tertiary w-fit mb-1">
              <Icon name="local_fire_department" className="text-[12px]" />
              <span className="font-label-sm text-label-sm uppercase tracking-wide">Daily Rewards</span>
            </div>
          )}
          <h2 className="font-headline-md text-headline-md text-on-surface leading-tight tracking-tight">
            {festive ? 'Christmas Daily Reward' : 'Check-in Bonus'}{' '}
            <span className="text-primary font-headline-xl text-headline-lg">+{money.whole(total)} {money.code}</span>
          </h2>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
            {festive && plusOne ? '+1 more every day' : `Check in ${days} days in a row`}: {rewards.map((r) => money.whole(r)).join(' + ')} {money.code}. Plus daily tasks and promo codes.
          </p>
        </div>
        <div className="relative w-24 h-24 shrink-0 rounded-2xl overflow-hidden shadow-md ring-1 ring-primary/20">
          <ArtImage src={dailyRewardArt} alt="A gift box bursting open with cedi coins" eager className="w-full h-full object-cover" />
          {festive && <Snowflake className="absolute top-1.5 right-1.5 w-4 h-4 text-white drop-shadow" />}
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
