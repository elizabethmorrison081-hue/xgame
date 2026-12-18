'use client';

import { useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { useLive } from '@/lib/live';
import { num, parseTime, timeAgo } from '@/lib/money';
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

/** My Team: progress to the next referral bonus, the invite code to share, and who has joined. */
export function TeamView() {
  const { profile, setBalance, money } = useApp();
  const { data: team, error: loadError, reload: load } = useRemote(fetchTeam, Boolean(profile));
  // The referral target and bonus are settings; 'me' covers the player's own account.
  useLive(['settings', 'me'], load);
  const [claiming, setClaiming] = useState(false);
  const [notice, setNotice] = useState('');

  async function claim() {
    setClaiming(true);
    setNotice('');
    try {
      const result = await rpc<{ amount: number; balance: number }>('claim_referral_bonus');
      setBalance(num(result.balance));
      setNotice(`Bonus claimed: +${money.format(num(result.amount))}`);
      load();
    } catch (error) {
      setNotice(friendlyMessage(error));
    } finally {
      setClaiming(false);
    }
  }

  if (!team) {
    return (
      <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={load} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-36 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  const target = Math.max(1, team.target);
  const bonus = num(team.bonus);
  const progress = Math.min(target, team.progress);
  const canClaim = team.claimable > 0;

  return (
    <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
      {/* Progress to the next bonus */}
      <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-sm">
        <div>
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
            Refer &amp; Earn{team.claimed > 0 ? ` · bonus ${team.claimed + 1}` : ''}
          </span>
          <h1 className="font-headline-md text-headline-md text-on-surface">
            Invite {target} friends, get <span className="text-tertiary">{money.format(bonus)}</span>
          </h1>
        </div>
        <div className="flex flex-col gap-1">
          <div className="h-2 rounded-full bg-surface-container-highest overflow-hidden">
            <div className="h-full rounded-full bg-primary transition-all duration-700" style={{ width: `${(progress / target) * 100}%` }} />
          </div>
          <div className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant">
            <span>
              {progress} of {target} qualified
            </span>
            <span className={canClaim ? 'text-primary font-bold' : ''}>{canClaim ? 'Ready to claim' : `${target - progress} to go`}</span>
          </div>
        </div>
        {canClaim && (
          <button
            type="button"
            onClick={claim}
            disabled={claiming}
            className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70"
          >
            {claiming && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
            Claim {money.format(bonus)}
          </button>
        )}
        {notice && <p className="font-body-sm text-body-sm text-center text-on-surface-variant">{notice}</p>}
      </section>

      <ReferralHub code={team.referral_code} />

      {/* Team */}
      <section className="rounded-lg bg-surface-container">
        <div className="px-space-md pt-space-md pb-space-sm flex flex-col gap-space-sm">
          <h2 className="font-label-lg text-label-lg text-on-surface font-bold">My team</h2>
          <div className="grid grid-cols-3 text-center">
            <Figure label="Invited" value={String(team.invited)} />
            <Figure label="Active today" value={String(team.active_today)} />
            <Figure label="Earned" value={money.format(num(team.earned))} tone="text-primary" />
          </div>
        </div>
        {team.members.length === 0 ? (
          <p className="px-space-md pb-space-md font-body-sm text-body-sm text-on-surface-variant text-center">
            No friends yet. Share your invite code to start your team.
          </p>
        ) : (
          <ul className="divide-y divide-white/5 border-t border-white/5">
            {team.members.map((member, i) => (
              <MemberRow key={`${member.name}-${member.joined_at}`} member={member} index={i} />
            ))}
          </ul>
        )}
      </section>

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        A friend counts once they sign up with your code, make a deposit and play a game. Several accounts on one device
        or network are blocked from rewards.
      </p>
    </div>
  );
}

function Figure({ label, value, tone = 'text-on-surface' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col">
      <span className={`font-label-lg text-label-lg font-bold tabular-nums ${tone}`}>{value}</span>
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
    </div>
  );
}

function MemberRow({ member, index }: { member: Member; index: number }) {
  const status = member.qualified
    ? member.active_today
      ? { label: 'Playing today', className: 'bg-secondary-container/20 text-secondary' }
      : { label: 'Qualified', className: 'bg-primary/15 text-primary' }
    : member.deposited
      ? { label: 'No game yet', className: 'bg-surface-container-highest text-on-surface-variant' }
      : { label: 'No deposit yet', className: 'bg-surface-container-highest text-on-surface-variant' };

  return (
    <li className="px-space-md py-space-sm flex items-center gap-space-sm">
      <div
        className={`w-9 h-9 shrink-0 rounded-full bg-surface-container-highest ${INITIAL_TONES[index % INITIAL_TONES.length]} flex items-center justify-center font-label-md text-label-md font-bold`}
      >
        {initials(member.name)}
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{member.name}</p>
        <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
          Joined {timeAgo(parseTime(member.joined_at))} · {countryName(member.country_code)}
        </p>
      </div>
      <span className={`shrink-0 px-2 py-0.5 rounded-full font-label-sm text-label-sm font-semibold ${status.className}`}>{status.label}</span>
    </li>
  );
}
