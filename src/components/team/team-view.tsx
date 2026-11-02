'use client';

import { useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { countryName } from '@/lib/phone';
import { useRemote } from '@/lib/use-remote';
import { ReferralHub } from './referral-hub';

type Member = {
  name: string;
  country_code: string;
  joined_at: string;
  deposited: boolean;
  played: boolean;
  qualified: boolean;
  active_today: boolean;
};

type TeamState = {
  referral_code: string;
  target: number;
  bonus: number;
  invited: number;
  qualified: number;
  active_today: number;
  claimed: number;
  claimable: number;
  progress: number;
  earned: number;
  members: Member[];
};

// Ring progress: circumference of r=20.
const RING_CIRCUMFERENCE = 125.66;
const INITIAL_TONES = ['text-primary', 'text-secondary', 'text-tertiary', 'text-primary-container'];

function initials(name: string) {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .replace(/[^\p{L}]/gu, '')
    .slice(0, 2)
    .toUpperCase();
}

const fetchTeam = () => rpc<TeamState>('team_state');

export function TeamView() {
  const { profile, setBalance, settings } = useApp();
  const fx = settings.fxGhsPerUsd;
  const { data: team, error: loadError, reload: load } = useRemote(fetchTeam, Boolean(profile));
  const [claiming, setClaiming] = useState(false);
  const [notice, setNotice] = useState('');

  async function claim() {
    setClaiming(true);
    setNotice('');
    try {
      const result = await rpc<{ amount: number; balance: number }>('claim_referral_bonus');
      setBalance(num(result.balance));
      setNotice(`Bonus claimed: +${formatMoney(num(result.amount))} GHS`);
      load();
    } catch (error) {
      setNotice(friendlyMessage(error));
    } finally {
      setClaiming(false);
    }
  }

  if (!team) {
    return (
      <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={load} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-40 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  const target = Math.max(1, team.target);
  const bonus = num(team.bonus);
  const progress = Math.min(target, team.progress);
  const pct = Math.round((progress / target) * 100);
  const canClaim = team.claimable > 0;
  const perFriend = bonus / target;

  return (
    <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
      {/* Campaign hero */}
      <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
        <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-primary/10 blur-2xl pointer-events-none" />
        <div className="absolute right-0 bottom-0 w-32 h-32 rounded-full bg-secondary-container/15 blur-xl pointer-events-none" />
        <div className="relative z-10 flex flex-col space-y-space-xs">
          <div className="inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-full bg-surface-container-lowest text-primary shadow-sm">
            <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
            <span className="font-label-sm text-label-sm uppercase tracking-wider">Refer &amp; Earn</span>
          </div>
          <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">
            Invite {target} Real People, Get <span className="text-primary">${formatMoney(bonus / fx)}</span>
          </h1>
          <p className="font-body-md text-body-md text-on-surface-variant">
            Equivalent to <strong className="text-tertiary font-bold">{formatMoney(bonus)} GHS</strong> paid straight into
            your XGAME wallet, for every {target} friends who qualify.
          </p>
          <div className="pt-space-xs flex items-center gap-space-xs text-on-surface-variant font-label-sm text-label-sm">
            <Icon name="bolt" className="text-[16px] text-primary" filled />
            <span>Claim it the moment your {target}th friend qualifies.</span>
          </div>
        </div>
      </div>

      {/* Milestone progress */}
      <div className="rounded-lg bg-surface-container p-space-lg space-y-space-md shadow-lg">
        <div className="flex items-center justify-between">
          <div>
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider block">
              Campaign Milestone{team.claimed > 0 ? ` #${team.claimed + 1}` : ''}
            </span>
            <h2 className="font-headline-md text-headline-md text-on-surface">
              {progress} of {target} Friends Verified
            </h2>
          </div>
          <div className="relative w-14 h-14 flex items-center justify-center shrink-0">
            <svg className="w-full h-full transform -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
              <circle className="text-surface-container-highest" cx="24" cy="24" fill="none" r="20" stroke="currentColor" strokeWidth="4.5" />
              <circle
                className="text-primary transition-all duration-700"
                cx="24"
                cy="24"
                fill="none"
                r="20"
                stroke="currentColor"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress / target)}
                strokeLinecap="round"
                strokeWidth="4.5"
              />
            </svg>
            <span className="absolute font-label-md text-label-md font-bold text-on-surface">{pct}%</span>
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="w-full h-2.5 rounded-full bg-surface-container-highest overflow-hidden p-0.5">
            <div
              className="h-full rounded-full bg-primary transition-all duration-700 ease-out shadow-[0_0_12px_rgba(163,230,53,0.6)]"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant">
            <span className="flex items-center gap-1 text-on-surface font-semibold">
              <Icon name="group_add" className="text-[14px] text-primary" />
              {canClaim ? 'Milestone reached!' : `Invite ${target - progress} more active friends to unlock`}
            </span>
            <span className="text-primary font-bold">{canClaim ? 'Ready' : `${target - progress} Left`}</span>
          </div>
        </div>
        {canClaim ? (
          <button
            type="button"
            onClick={claim}
            disabled={claiming}
            className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70"
          >
            <Icon name={claiming ? 'progress_activity' : 'redeem'} className={`text-[20px]${claiming ? ' animate-spin' : ''}`} />
            <span>
              Claim ${formatMoney(bonus / fx)} ({formatMoney(bonus)} GHS)
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled
            className="w-full h-12 rounded-full bg-surface-container-highest text-on-surface-variant font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 cursor-not-allowed opacity-75 transition-all"
          >
            <Icon name="lock" className="text-[20px]" />
            <span>
              Claim ${formatMoney(bonus / fx)} ({formatMoney(bonus)} GHS) - {pct}% Done
            </span>
          </button>
        )}
        {notice && <p className="font-body-sm text-body-sm text-center text-on-surface-variant">{notice}</p>}
      </div>

      <ReferralHub code={team.referral_code} bonus={bonus} />

      {/* Stats + team */}
      <div className="space-y-space-sm">
        <div className="grid grid-cols-3 gap-space-xs">
          <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
            <span className="font-label-sm text-label-sm text-on-surface-variant">Total Invited</span>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="font-headline-md text-headline-md text-on-surface">{team.invited}</span>
              <span className="font-label-sm text-label-sm text-primary">{team.invited === 1 ? 'user' : 'users'}</span>
            </div>
          </div>
          <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
            <span className="font-label-sm text-label-sm text-on-surface-variant">Active Today</span>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="font-headline-md text-headline-md text-secondary">{team.active_today}</span>
              <span className="w-1.5 h-1.5 rounded-full bg-primary inline-block" />
            </div>
          </div>
          <div className="rounded-lg bg-surface-container p-space-sm flex flex-col justify-between shadow-md">
            <span className="font-label-sm text-label-sm text-on-surface-variant">Earned Cash</span>
            <div className="mt-1 flex flex-col">
              <span className="font-headline-md text-headline-md text-primary">${formatMoney(num(team.earned) / fx)}</span>
              <span className="font-label-sm text-label-sm text-on-surface-variant">{formatMoney(num(team.earned))} GHS</span>
            </div>
          </div>
        </div>

        <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
          <div className="p-space-md bg-surface-container-high flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Icon name="diversity_3" className="text-[20px] text-primary" />
              <h2 className="font-headline-md text-headline-md text-on-surface">My Team Members</h2>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-label-sm text-label-sm">
              {team.members.length} {team.members.length === 1 ? 'Member' : 'Members'}
            </span>
          </div>
          {team.members.length === 0 ? (
            <div className="p-space-lg flex flex-col items-center gap-space-xs text-center">
              <Icon name="group_add" className="text-[32px] text-on-surface-variant" />
              <p className="font-body-md text-body-md text-on-surface-variant">
                No friends yet. Share your link above to start your team.
              </p>
            </div>
          ) : (
            <div>
              {team.members.map((member, i) => (
                <MemberRow key={`${member.name}-${member.joined_at}`} member={member} index={i} perFriend={perFriend} />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Rules */}
      <div className="rounded-lg bg-surface-container-low p-space-md space-y-space-xs shadow-inner">
        <div className="flex items-center gap-1.5 text-tertiary">
          <Icon name="verified_user" className="text-[18px]" />
          <h3 className="font-label-lg text-label-lg font-bold">Campaign Rules &amp; Anti-Fraud Policy</h3>
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant leading-relaxed">
          A friend counts once they have signed up with your link or code, made a deposit and played at least one game
          round. Every {target} qualified friends unlock one {formatMoney(bonus)} GHS bonus.
        </p>
        <div className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
          <Icon name="warning" className="text-[18px] shrink-0 mt-0.5" />
          <span>
            Strict Policy: Multiple or duplicate accounts on the same device or IP address are flagged immediately and
            reward eligibility will be revoked permanently.
          </span>
        </div>
      </div>
    </div>
  );
}

function MemberRow({ member, index, perFriend }: { member: Member; index: number; perFriend: number }) {
  let status: { label: string; icon: IconName; filled: boolean; className: string };
  if (member.qualified && member.active_today) {
    status = { label: 'Active in Games', icon: 'sports_esports', filled: true, className: 'bg-secondary-container/20 text-secondary font-bold' };
  } else if (member.qualified) {
    status = { label: 'Verified & Deposited', icon: 'check_circle', filled: true, className: 'bg-primary/15 text-primary font-bold' };
  } else if (member.deposited) {
    status = { label: 'Deposited, No Games Yet', icon: 'pending', filled: false, className: 'bg-surface-container-highest text-on-surface-variant font-semibold' };
  } else {
    status = { label: 'Waiting for Deposit', icon: 'pending', filled: false, className: 'bg-surface-container-highest text-on-surface-variant font-semibold' };
  }

  return (
    <div
      className={`p-space-md flex items-center justify-between gap-space-sm hover:bg-surface-container-high transition-colors${index % 2 ? ' bg-surface-container-low/40' : ''}`}
    >
      <div className="flex items-center gap-space-sm min-w-0">
        <div
          className={`w-10 h-10 shrink-0 rounded-full bg-surface-container-highest ${INITIAL_TONES[index % INITIAL_TONES.length]} flex items-center justify-center font-label-lg text-label-lg font-bold shadow-inner`}
        >
          {initials(member.name)}
        </div>
        <div className="flex flex-col min-w-0">
          <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{member.name}</span>
          <span className="font-body-sm text-body-sm text-on-surface-variant truncate">
            Joined {timeAgo(parseTime(member.joined_at))} • {countryName(member.country_code)}
          </span>
        </div>
      </div>
      <div className="flex flex-col items-end gap-1 shrink-0">
        <span className={`px-2 py-0.5 rounded-full ${status.className} font-label-sm text-label-sm flex items-center gap-1`}>
          <Icon name={status.icon} className="text-[12px]" filled={status.filled} />
          {status.label}
        </span>
        <span className={`font-label-sm text-label-sm ${member.qualified ? 'text-primary font-semibold' : 'text-on-surface-variant'}`}>
          {member.qualified ? `+${formatMoney(perFriend)} GHS toward bonus` : 'Not counted yet'}
        </span>
      </div>
    </div>
  );
}
