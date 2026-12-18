'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useAdminEntry } from '@/components/app/admin-entry';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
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
  const { balance, money } = useApp();

  return (
    <div className="relative mt-space-md flex items-center justify-between rounded bg-surface-container-low/70 px-space-md py-space-sm">
      <div className="flex flex-col">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Wallet balance</span>
        <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums">
          {balance === null ? '—' : money.format(balance)}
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

const ADMIN_LEVELS: Record<string, string> = {
  owner: 'Owner · full access',
  main: 'Main admin · everything except managing admins',
  support: 'Support admin · everything except money',
};

const ENTRY_PROBLEMS: Record<string, string> = {
  admin_path_missing: "Admin can't open: set ADMIN_PATH or SUPABASE_SECRET_KEY where the app is hosted.",
  admin_path_invalid: 'ADMIN_PATH on the server must be 12 to 64 lowercase letters, digits and dashes.',
};

/**
 * The way into the admin dashboard, for admins only. Its address is secret (Admin is not at
 * /admin): the server gives it to admins only.
 */
export function AdminLink() {
  const { profile } = useApp();
  const { admin, path, code } = useAdminEntry();
  if (!admin) return null;
  const cls = 'rounded-lg bg-surface-container p-space-md flex items-center gap-space-sm shadow-md';
  const body = (
    <>
      <div className="w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center shrink-0 text-tertiary">
        <Icon name="admin_panel_settings" className="text-[20px]" />
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="font-label-lg text-label-lg text-on-surface font-semibold">Admin dashboard</span>
        <span className={`font-body-sm text-body-sm ${path || !code ? 'text-on-surface-variant' : 'text-error'}`}>
          {path || !code
            ? (ADMIN_LEVELS[profile?.admin_level ?? ''] ?? 'Players, money and settings')
            : (ENTRY_PROBLEMS[code] ?? "Couldn't open Admin. Reload the page to try again.")}
        </span>
      </div>
      {path ? (
        <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
      ) : (
        !code && <Icon name="progress_activity" className="text-[18px] text-on-surface-variant animate-spin" />
      )}
    </>
  );
  return path ? (
    <Link href={path} className={`${cls} hover:bg-surface-container-high transition-colors`}>
      {body}
    </Link>
  ) : (
    <div aria-disabled="true" className={cls}>
      {body}
    </div>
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
