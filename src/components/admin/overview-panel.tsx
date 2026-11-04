'use client';

import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { ago, Card, Loading } from './admin-ui';
import type { Tab } from './admin-dashboard';

export type Overview = {
  users: number;
  users_today: number;
  suspended: number;
  wallets_total: number;
  deposited: number;
  deposited_today: number;
  deposits_today: number;
  auto_confirmed_today: number;
  withdrawn: number;
  withdrawn_today: number;
  fees: number;
  pending_deposits: number;
  awaiting_deposits: number;
  pending_withdrawals: number;
  pending_withdrawals_total: number;
  unmatched_sms: number;
  blocked_today: number;
  bets_today: number;
  wins_today: number;
  bonuses_today: number;
  recent_users: { id: string; name: string; phone: string; created_at: string }[];
};

export function OverviewPanel({
  overview: o,
  onTab,
  onOpenPlayer,
}: {
  overview: Overview | null;
  onTab: (tab: Tab) => void;
  onOpenPlayer: (id: string) => void;
}) {
  if (!o) return <Loading rows={3} />;
  const houseToday = num(o.bets_today) - num(o.wins_today);
  const todo = [
    { n: num(o.pending_withdrawals), text: `withdrawal${num(o.pending_withdrawals) === 1 ? '' : 's'} to pay (${formatMoney(num(o.pending_withdrawals_total))} GHS)`, tab: 'withdrawals' as Tab, icon: 'arrow_outward' as IconName },
    { n: num(o.pending_deposits), text: `deposit${num(o.pending_deposits) === 1 ? '' : 's'} waiting for a check`, tab: 'deposits' as Tab, icon: 'add_card' as IconName },
    { n: num(o.unmatched_sms), text: `payment SMS not matched to a deposit`, tab: 'sms' as Tab, icon: 'chat' as IconName },
  ].filter((t) => t.n > 0);

  return (
    <div className="flex flex-col gap-space-md">
      <Card>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">To do</h2>
        {todo.length === 0 ? (
          <p className="flex items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
            <Icon name="task_alt" className="text-[18px] text-primary" />
            Nothing waiting. Deposits with the right reference confirm themselves.
          </p>
        ) : (
          todo.map((t) => (
            <button
              key={t.tab}
              type="button"
              onClick={() => onTab(t.tab)}
              className="flex items-center gap-space-sm rounded-lg bg-surface-container-high px-space-md py-space-sm text-left active:scale-[0.99] transition-all"
            >
              <Icon name={t.icon} className="text-[20px] text-tertiary" />
              <span className="flex-1 font-body-md text-body-md text-on-surface">
                <strong className="tabular-nums">{t.n}</strong> {t.text}
              </span>
              <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
            </button>
          ))
        )}
        {num(o.awaiting_deposits) > 0 && (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {num(o.awaiting_deposits)} deposit request{num(o.awaiting_deposits) === 1 ? ' is' : 's are'} waiting for the player to pay.
          </p>
        )}
      </Card>

      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">Today</h2>
        <div className="grid grid-cols-2 gap-space-xs">
          <Stat label="Deposited" value={formatMoney(num(o.deposited_today))} unit="GHS" note={`${num(o.deposits_today)} deposits · ${num(o.auto_confirmed_today)} by SMS`} />
          <Stat label="Withdrawn" value={formatMoney(num(o.withdrawn_today))} unit="GHS" />
          <Stat label="Bets" value={formatMoney(num(o.bets_today))} unit="GHS" note={`Won back ${formatMoney(num(o.wins_today))}`} />
          <Stat label="House result" value={formatMoney(houseToday)} unit="GHS" tone={houseToday < 0 ? 'bad' : 'good'} />
          <Stat label="New players" value={formatWhole(num(o.users_today))} />
          <Stat label="Bonuses paid" value={formatMoney(num(o.bonuses_today))} unit="GHS" />
          <Stat label="Blocked sign-ups" value={formatWhole(num(o.blocked_today))} note="Device and country checks" onClick={() => onTab('devices')} />
        </div>
      </section>

      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">All time</h2>
        <div className="grid grid-cols-2 gap-space-xs">
          <Stat label="Players" value={formatWhole(num(o.users))} note={num(o.suspended) ? `${num(o.suspended)} suspended` : undefined} onClick={() => onTab('players')} />
          <Stat label="Player balances" value={formatMoney(num(o.wallets_total))} unit="GHS" note="Owed to players" />
          <Stat label="Deposited" value={formatMoney(num(o.deposited))} unit="GHS" />
          <Stat label="Withdrawn" value={formatMoney(num(o.withdrawn))} unit="GHS" note={`Fees ${formatMoney(num(o.fees))}`} />
        </div>
      </section>

      {o.recent_users.length > 0 && (
        <Card>
          <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Newest players</h2>
          <ul className="flex flex-col divide-y divide-white/5">
            {o.recent_users.map((u) => (
              <li key={u.id}>
                <button type="button" onClick={() => onOpenPlayer(u.id)} className="w-full py-2 flex items-center justify-between gap-space-sm text-left">
                  <span className="min-w-0">
                    <span className="block font-label-lg text-label-lg text-on-surface truncate">{u.name}</span>
                    <span className="block font-body-sm text-body-sm text-on-surface-variant">{u.phone}</span>
                  </span>
                  <span className="font-body-sm text-body-sm text-on-surface-variant shrink-0">{ago(u.created_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  unit,
  note,
  tone,
  onClick,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: string;
  tone?: 'good' | 'bad';
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className={`font-headline-md text-headline-md font-bold tabular-nums ${tone === 'bad' ? 'text-error' : tone === 'good' ? 'text-primary' : 'text-on-surface'}`}>
        {value}
        {unit && <span className="ml-1 font-label-sm text-label-sm text-on-surface-variant font-semibold">{unit}</span>}
      </span>
      {note && <span className="font-body-sm text-[11px] text-on-surface-variant">{note}</span>}
    </>
  );
  const className = 'rounded-lg bg-surface-container p-space-sm flex flex-col gap-0.5 text-left min-w-0';
  return onClick ? (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}
