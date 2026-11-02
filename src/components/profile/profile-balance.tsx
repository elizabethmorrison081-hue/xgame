'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { formatMoney } from '@/lib/money';
import { countryName, flagEmoji } from '@/lib/phone';

/** Name, referral code and tier of the signed-in player. */
export function ProfileIdentity() {
  const { profile } = useApp();
  return (
    <div className="flex flex-col min-w-0">
      <span className="font-headline-md text-headline-md text-on-surface truncate">{profile?.full_name ?? '…'}</span>
      <span className="font-body-sm text-body-sm text-on-surface-variant">
        Referral code {profile?.referral_code ?? '…'}
      </span>
      <span className="mt-1 self-start px-2 py-0.5 rounded-full bg-tertiary-container/30 text-tertiary font-label-sm text-label-sm flex items-center gap-1">
        <Icon name="workspace_premium" className="text-[12px]" />
        {profile?.tier ?? 'Bronze'} Tier
      </span>
    </div>
  );
}

/** Balance row of the profile card. */
export function ProfileBalance() {
  const { balance } = useApp();

  return (
    <div className="relative mt-space-md flex items-center justify-between rounded bg-surface-container-low/70 px-space-md py-space-sm">
      <div className="flex flex-col">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Wallet balance</span>
        <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums">
          {balance === null ? '—' : `${formatMoney(balance)} GHS`}
        </span>
      </div>
      <Link
        href="/deposit"
        className="px-3 py-1.5 rounded-full bg-primary text-on-primary font-label-sm text-label-sm font-bold active:scale-95 transition-all"
      >
        Add funds
      </Link>
    </div>
  );
}

/** Admin shortcut, shown to admins only. */
export function AdminLink() {
  const { profile } = useApp();
  if (profile?.role !== 'admin') return null;
  return (
    <Link
      href="/admin"
      className="rounded-lg bg-surface-container p-space-md flex items-center gap-space-sm shadow-md hover:bg-surface-container-high transition-colors"
    >
      <div className="w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center shrink-0 text-tertiary">
        <Icon name="admin_panel_settings" className="text-[20px]" />
      </div>
      <div className="flex-1 flex flex-col">
        <span className="font-label-lg text-label-lg text-on-surface font-semibold">Admin queue</span>
        <span className="font-body-sm text-body-sm text-on-surface-variant">Confirm deposits and pay out withdrawals</span>
      </div>
      <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
    </Link>
  );
}

/** Phone, region, member-since and the log-out button. */
export function AccountSection() {
  const { profile, signOut } = useApp();
  const [leaving, setLeaving] = useState(false);

  return (
    <div className="space-y-space-xs">
      <span className="px-1 font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Account</span>
      <div className="rounded-lg bg-surface-container overflow-hidden shadow-md">
        <Row icon="call" label="Phone number" value={profile?.phone ?? '…'} />
        <Row
          icon="public"
          label="Region"
          value={profile ? `${flagEmoji(profile.country_code)} ${countryName(profile.country_code)}` : '…'}
          striped
        />
        <Row
          icon="calendar_month"
          label="Member since"
          value={
            profile
              ? new Date(profile.created_at.replace(/(\.\d{3})\d+/, '$1')).toLocaleDateString('en-GB', {
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                })
              : '…'
          }
        />
        <Row icon="devices" label="Devices" value="One account per device" striped />
      </div>
      <button
        type="button"
        onClick={async () => {
          setLeaving(true);
          await signOut();
        }}
        disabled={leaving}
        className="w-full h-12 mt-space-sm rounded-full bg-surface-container-highest text-error font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70"
      >
        <Icon name="logout" className="text-[20px]" />
        {leaving ? 'Logging out…' : 'Log Out'}
      </button>
    </div>
  );
}

function Row({ icon, label, value, striped }: { icon: 'call' | 'public' | 'calendar_month' | 'devices'; label: string; value: string; striped?: boolean }) {
  return (
    <div className={`p-space-md flex items-center gap-space-sm${striped ? ' bg-surface-container-low/40' : ''}`}>
      <div className="w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center shrink-0 text-secondary">
        <Icon name={icon} className="text-[20px]" />
      </div>
      <div className="flex-1 flex flex-col min-w-0">
        <span className="font-body-sm text-body-sm text-on-surface-variant">{label}</span>
        <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{value}</span>
      </div>
    </div>
  );
}
