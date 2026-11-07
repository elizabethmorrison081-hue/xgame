'use client';

import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { ago, Card, Loading } from './admin-ui';
import { GROUPS, SECTIONS, type Overview, type Section } from './admin-sections';

/**
 * The admin's start page: what is waiting for them, today's money in and out, and every
 * section of the dashboard grouped by what it is for.
 */
export function AdminHome({
  overview: o,
  onOpen,
  onOpenPlayer,
}: {
  overview: Overview | null;
  onOpen: (section: Section) => void;
  onOpenPlayer: (id: string) => void;
}) {
  if (!o) return <Loading rows={3} />;
  const plural = (n: number, one: string, many: string) => `${formatWhole(n)} ${n === 1 ? one : many}`;
  type Todo = { n: number; text: string; section: Section; icon: IconName };
  const todo = ([
    {
      n: num(o.pending_withdrawals),
      text: `${plural(num(o.pending_withdrawals), 'withdrawal', 'withdrawals')} to pay (${formatMoney(num(o.pending_withdrawals_total))} GHS)`,
      section: 'withdrawals',
      icon: 'arrow_outward',
    },
    {
      n: num(o.pending_deposits),
      text: `${plural(num(o.pending_deposits), 'deposit', 'deposits')} to check`,
      section: 'deposits',
      icon: 'add_card',
    },
    {
      n: num(o.unmatched_sms),
      text: `${plural(num(o.unmatched_sms), 'payment SMS', 'payment SMS')} not matched to a deposit`,
      section: 'sms',
      icon: 'chat',
    },
  ] satisfies Todo[]).filter((t) => t.n > 0);
  const gamesKept = num(o.bets_today) - num(o.wins_today);
  const paidOut = num(o.plan_income_today) + num(o.bonuses_today);

  return (
    <div className="flex flex-col gap-space-md">
      {/* 1. What needs doing */}
      <Card>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Waiting for you</h2>
        {todo.length === 0 ? (
          <p className="flex items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
            <Icon name="task_alt" className="text-[18px] text-primary" />
            Nothing waiting. Deposits with the right pay code confirm themselves.
          </p>
        ) : (
          todo.map((t) => (
            <button
              key={t.section}
              type="button"
              onClick={() => onOpen(t.section)}
              className="flex items-center gap-space-sm rounded-lg bg-surface-container-high px-space-md py-space-sm text-left active:scale-[0.99] transition-all"
            >
              <Icon name={t.icon} className="text-[20px] text-tertiary" />
              <span className="flex-1 font-body-md text-body-md text-on-surface">{t.text}</span>
              <Icon name="chevron_right" className="text-[20px] text-on-surface-variant" />
            </button>
          ))
        )}
        {num(o.awaiting_deposits) > 0 && (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {plural(num(o.awaiting_deposits), 'deposit request is', 'deposit requests are')} waiting for the player to pay.
          </p>
        )}
      </Card>

      {/* 2. Today in numbers */}
      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">Today</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-space-xs">
          <Stat
            label="Money in"
            value={formatMoney(num(o.deposited_today))}
            unit="GHS"
            note={`${plural(num(o.deposits_today), 'deposit', 'deposits')}, ${formatWhole(num(o.auto_confirmed_today))} by SMS`}
            onClick={() => onOpen('deposits')}
          />
          <Stat label="Money out" value={formatMoney(num(o.withdrawn_today))} unit="GHS" note="Withdrawals paid" onClick={() => onOpen('withdrawals')} />
          <Stat
            label="Games kept"
            value={formatMoney(gamesKept)}
            unit="GHS"
            tone={gamesKept < 0 ? 'bad' : 'good'}
            note={`Bets ${formatMoney(num(o.bets_today))}, won back ${formatMoney(num(o.wins_today))}`}
            onClick={() => onOpen('games')}
          />
          <Stat
            label="Plans sold"
            value={formatMoney(num(o.plans_sold_today_total))}
            unit="GHS"
            note={plural(num(o.plans_sold_today), 'plan', 'plans')}
            onClick={() => onOpen('plans')}
          />
          <Stat
            label="Paid to players"
            value={formatMoney(paidOut)}
            unit="GHS"
            note={`Plan income ${formatMoney(num(o.plan_income_today))}, bonuses ${formatMoney(num(o.bonuses_today))}`}
          />
          <Stat label="New players" value={formatWhole(num(o.users_today))} onClick={() => onOpen('players')} />
          <Stat label="Online now" value={formatWhole(num(o.online))} note="Real players" onClick={() => onOpen('games')} />
          <Stat label="Blocked sign-ups" value={formatWhole(num(o.blocked_today))} note="Device and country checks" onClick={() => onOpen('devices')} />
        </div>
      </section>

      {/* 3. Everything else, grouped */}
      {GROUPS.map((group) => (
        <section key={group.title} className="flex flex-col gap-space-xs">
          <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">{group.title}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-xs">
            {group.sections.map((id) => {
              const s = SECTIONS[id];
              const count = s.badge ? s.badge(o) : 0;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onOpen(id)}
                  className="rounded-lg bg-surface-container p-space-sm flex items-center gap-space-sm text-left active:scale-[0.99] transition-all hover:bg-surface-container-high"
                >
                  <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-high text-primary flex items-center justify-center">
                    <Icon name={s.icon} className="text-[20px]" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="font-label-lg text-label-lg text-on-surface font-bold truncate">{s.label}</span>
                      {count > 0 && (
                        <span className="min-w-5 h-5 px-1 rounded-full bg-tertiary text-on-tertiary font-label-sm text-[11px] font-bold flex items-center justify-center">
                          {count > 99 ? '99+' : count}
                        </span>
                      )}
                    </span>
                    <span className="block font-body-sm text-[12px] leading-snug text-on-surface-variant">{s.blurb}</span>
                  </span>
                  <Icon name="chevron_right" className="text-[20px] text-on-surface-variant shrink-0" />
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {/* 4. All time */}
      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">All time</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-space-xs">
          <Stat label="Players" value={formatWhole(num(o.users))} note={num(o.suspended) ? `${formatWhole(num(o.suspended))} suspended` : undefined} onClick={() => onOpen('players')} />
          <Stat label="Owed to players" value={formatMoney(num(o.wallets_total))} unit="GHS" note="Their wallet balances" />
          <Stat label="Deposited" value={formatMoney(num(o.deposited))} unit="GHS" />
          <Stat label="Withdrawn" value={formatMoney(num(o.withdrawn))} unit="GHS" note={`Fees ${formatMoney(num(o.fees))}`} />
          <Stat
            label="Plan income to come"
            value={formatMoney(num(o.plans_owed))}
            unit="GHS"
            note={`${plural(num(o.plans_active), 'running plan', 'running plans')} still to pay`}
            onClick={() => onOpen('plans')}
          />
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

export function Stat({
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
      <span className={`font-headline-md text-headline-md font-bold tabular-nums truncate ${tone === 'bad' ? 'text-error' : tone === 'good' ? 'text-primary' : 'text-on-surface'}`}>
        {value}
        {unit && <span className="ml-1 font-label-sm text-label-sm text-on-surface-variant font-semibold">{unit}</span>}
      </span>
      {note && <span className="font-body-sm text-[11px] leading-snug text-on-surface-variant">{note}</span>}
    </>
  );
  const className = 'rounded-lg bg-surface-container p-space-sm flex flex-col gap-0.5 text-left min-w-0';
  return onClick ? (
    <button type="button" onClick={onClick} className={`${className} active:scale-[0.99] transition-all hover:bg-surface-container-high`}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}
