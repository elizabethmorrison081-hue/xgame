'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { ago, Chip, when } from './admin-ui';
import { actorLabel, changedKeys, entryPlayer, keyLabel, showValue, type AuditRow } from './ops-format';

/** What each kind of entry is about, for the filter chips and the row's label. */
export const AUDIT_TYPES: { id: string; label: string; one: string; icon: IconName }[] = [
  { id: 'player', label: 'Players', one: 'Player', icon: 'person' },
  { id: 'wallet', label: 'Wallets', one: 'Wallet', icon: 'account_balance_wallet' },
  { id: 'withdrawal', label: 'Withdrawals', one: 'Withdrawal', icon: 'arrow_outward' },
  { id: 'deposit', label: 'Deposits', one: 'Deposit', icon: 'add_card' },
  { id: 'sms', label: 'SMS', one: 'SMS', icon: 'chat' },
  { id: 'device', label: 'Devices', one: 'Device', icon: 'devices' },
  { id: 'setting', label: 'Settings', one: 'Setting', icon: 'tune' },
  { id: 'game', label: 'Games', one: 'Game', icon: 'sports_esports' },
  { id: 'plan', label: 'Plans', one: 'Plan', icon: 'savings' },
  { id: 'task', label: 'Tasks', one: 'Task', icon: 'task_alt' },
  { id: 'promo', label: 'Promos', one: 'Promo', icon: 'redeem' },
];

const TYPE_INFO = new Map(AUDIT_TYPES.map((t) => [t.id, t]));

/**
 * One change in the activity log: when, who, what, and (on tap) only the values that changed.
 * `onOpenPlayer` turns the entry's player into a link; `onAdmin` makes the admin's name a filter.
 */
export function AuditEntry({
  row,
  onOpenPlayer,
  onAdmin,
  showType = true,
}: {
  row: AuditRow;
  onOpenPlayer?: (id: string) => void;
  onAdmin?: (id: string, name: string) => void;
  showType?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const changes = open ? changedKeys(row.before, row.after) : [];
  const player = onOpenPlayer ? entryPlayer(row) : null;
  const type = TYPE_INFO.get(row.target_type);
  const who = actorLabel(row);
  const hasDetails = row.before != null || row.after != null;

  return (
    <li className="py-space-sm flex flex-col gap-1 min-w-0">
      <div className="flex items-start gap-space-sm min-w-0">
        <span className="w-8 h-8 shrink-0 rounded-full bg-surface-container-highest text-on-surface-variant flex items-center justify-center">
          <Icon name={row.actor === 'sql' ? 'policy' : (type?.icon ?? 'history')} className="text-[17px]" />
        </span>
        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
          <p className="font-body-md text-body-md text-on-surface break-words">{row.summary || row.action}</p>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-body-sm text-body-sm text-on-surface-variant">
            {onAdmin && row.actor !== 'sql' && row.admin_id ? (
              <button
                type="button"
                onClick={() => onAdmin(row.admin_id as string, who)}
                title={`Show only ${who}'s changes`}
                className="font-semibold text-on-surface underline decoration-white/20 underline-offset-2"
              >
                {who}
              </button>
            ) : (
              <span className={`font-semibold ${row.actor === 'sql' ? 'text-tertiary' : 'text-on-surface'}`}>{who}</span>
            )}
            <span aria-hidden="true">·</span>
            <time dateTime={row.at} title={when(row.at)}>
              {ago(row.at)}
            </time>
            {showType && type && <Chip>{type.one}</Chip>}
          </p>
          {(player || hasDetails) && (
            <div className="flex flex-wrap items-center gap-x-space-sm gap-y-1 pt-0.5">
              {player && onOpenPlayer && (
                <button
                  type="button"
                  onClick={() => onOpenPlayer(player)}
                  className="flex items-center gap-1 font-label-md text-label-md text-secondary font-bold"
                >
                  <Icon name="person" className="text-[15px]" />
                  Open player
                </button>
              )}
              {hasDetails && (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpen((o) => !o)}
                  className="flex items-center gap-0.5 font-label-md text-label-md text-on-surface-variant font-bold"
                >
                  {open ? 'Hide changes' : 'Show changes'}
                  <Icon name="expand_more" className={`text-[16px] transition-transform ${open ? 'rotate-180' : ''}`} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {open && (
        <div className="ml-10 rounded bg-surface-container-lowest p-space-sm flex flex-col gap-1.5 min-w-0">
          {changes.length === 0 ? (
            <p className="font-body-sm text-body-sm text-on-surface-variant">No values changed.</p>
          ) : (
            changes.map((c) => (
              <div key={c.key || 'value'} className="flex flex-col min-w-0 font-body-sm text-body-sm">
                <span className="text-on-surface-variant">{c.key ? keyLabel(c.key) : 'Value'}</span>
                <span className="flex flex-wrap items-baseline gap-x-1.5 text-on-surface break-all">
                  <span className="text-on-surface-variant line-through decoration-white/30">{showValue(c.before)}</span>
                  <Icon name="arrow_forward" className="text-[13px] text-on-surface-variant self-center" />
                  <span className="font-semibold">{showValue(c.after)}</span>
                </span>
              </div>
            ))
          )}
          <p className="font-body-sm text-[11px] text-on-surface-variant">{when(row.at)}</p>
        </div>
      )}
    </li>
  );
}
