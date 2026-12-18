'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import type { LiveTopic } from '@/lib/live';
import { formatMoney, formatWhole, num, parseTime } from '@/lib/money';
import { STATS_POLL_MS, type Overview, type Section } from './admin-sections';
import {
  ago,
  Card,
  Chip,
  type ConfirmOptions,
  ErrorNote,
  Loading,
  Toggle,
  useAction,
  useAdminHref,
  useConfirm,
  useLoad,
  useMoneyLocked,
} from './admin-ui';

/**
 * The admin's start page: what is waiting for them, the switches that change the whole app
 * at once, and today's and all-time numbers. The sidebar opens everything else.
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
  // Support admins: no money queue and no way into the money screens; the totals stay.
  const locked = useMoneyLocked();
  if (!o) {
    return (
      <div className="flex flex-col gap-space-md">
        <Loading rows={1} />
        <SystemStatusCard />
        <Loading rows={2} />
      </div>
    );
  }
  const plural = (n: number, one: string, many: string) => `${formatWhole(n)} ${n === 1 ? one : many}`;
  type Todo = { n: number; text: string; section: Section; icon: IconName };
  const todo = (
    [
      {
        n: num(o.pending_withdrawals),
        text: `${plural(num(o.pending_withdrawals), 'withdrawal', 'withdrawals')} to pay (${formatMoney(num(o.pending_withdrawals_total))} GHS)`,
        section: 'withdrawals',
        icon: 'arrow_outward',
      },
      {
        n: num(o.crypto_attention),
        text: `${plural(num(o.crypto_attention), 'USDT payout', 'USDT payouts')} held or failed`,
        section: 'withdrawals',
        icon: 'currency_bitcoin',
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
      {
        n: num(o.untrusted_sms),
        text: `${plural(num(o.untrusted_sms), 'payment SMS', 'payment SMS')} from senders you don’t trust (last 7 days)`,
        section: 'sms',
        icon: 'shield',
      },
    ] satisfies Todo[]
  ).filter((t) => t.n > 0);
  const gamesKept = num(o.bets_today) - num(o.wins_today);
  const paidOut = num(o.plan_income_today) + num(o.bonuses_today);

  return (
    <div className="flex flex-col gap-space-md">
      {/* 1. What needs doing (all of it is money) */}
      {!locked && (
      <Card>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Waiting for you</h2>
        {todo.length === 0 ? (
          <p className="flex items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
            <Icon name="task_alt" className="text-[18px] text-primary" />
            Nothing waiting. Deposits with the right pay code confirm themselves.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-xs">
            {todo.map((t) => (
              <button
                key={t.text}
                type="button"
                onClick={() => onOpen(t.section)}
                className="flex items-center gap-space-sm rounded-lg bg-surface-container-high px-space-md py-space-sm text-left active:scale-[0.99] transition-all hover:bg-surface-container-highest"
              >
                <Icon name={t.icon} className="text-[20px] text-tertiary shrink-0" />
                <span className="flex-1 min-w-0 font-body-md text-body-md text-on-surface">{t.text}</span>
                <Icon name="chevron_right" className="text-[20px] text-on-surface-variant shrink-0" />
              </button>
            ))}
          </div>
        )}
        {num(o.awaiting_deposits) > 0 && (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {plural(num(o.awaiting_deposits), 'deposit request is', 'deposit requests are')} waiting for the player to pay.
          </p>
        )}
      </Card>
      )}

      {/* 2. The switches for the whole app */}
      <SystemStatusCard />

      {/* 3. Today in numbers */}
      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">Today</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-space-xs">
          <Stat
            label="Money in"
            value={formatMoney(num(o.deposited_today))}
            unit="GHS"
            note={`${plural(num(o.deposits_today), 'deposit', 'deposits')}, ${formatWhole(num(o.auto_confirmed_today))} by SMS`}
            onClick={locked ? undefined : () => onOpen('deposits')}
          />
          <Stat
            label="Money out"
            value={formatMoney(num(o.withdrawn_today))}
            unit="GHS"
            note="Withdrawals paid"
            onClick={locked ? undefined : () => onOpen('withdrawals')}
          />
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

      {/* 4. All time */}
      <section className="flex flex-col gap-space-xs">
        <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">All time</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-space-xs">
          <Stat
            label="Players"
            value={formatWhole(num(o.users))}
            note={num(o.suspended) ? `${formatWhole(num(o.suspended))} suspended` : undefined}
            onClick={() => onOpen('players')}
          />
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

      {/* 5. Newest players */}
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

// ---------------------------------------------------------------------------------------------
// System status: maintenance, sign-ups, withdrawals, deposits and each game, switched in one tap.

type SystemStatus = {
  maintenance: { enabled: boolean; message: string };
  signups: { open: boolean; message: string };
  withdrawals: { paused: boolean; openNow: boolean; nextOpenAt: number | null; pauseMessage: string };
  deposits: { momo: boolean; crypto: boolean };
  games: { slug: string; title: string; active: boolean }[];
  livePlayers: number;
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** admin_system_status(), read defensively: anything missing counts as the normal state. */
function parseStatus(raw: unknown): SystemStatus {
  const r = obj(raw);
  const maintenance = obj(r.maintenance);
  const signups = obj(r.signups);
  const withdrawals = obj(r.withdrawals);
  const deposits = obj(r.deposits);
  const next = parseTime(withdrawals.next_open_at);
  return {
    maintenance: { enabled: maintenance.enabled === true, message: str(maintenance.message) },
    signups: { open: signups.open !== false, message: str(signups.message) },
    withdrawals: {
      paused: withdrawals.paused === true,
      openNow: withdrawals.open_now !== false,
      nextOpenAt: Number.isFinite(next) ? next : null,
      pauseMessage: str(withdrawals.pause_message),
    },
    deposits: { momo: deposits.momo !== false, crypto: deposits.crypto !== false },
    games: (Array.isArray(r.games) ? r.games : [])
      .map((g) => ({ slug: str(obj(g).slug), title: str(obj(g).title) || str(obj(g).slug), active: obj(g).active !== false }))
      .filter((g) => g.slug !== ''),
    livePlayers: num(r.live_players),
  };
}

/** "Tue 08:00", in the admin's own time zone. */
function dayAndTime(at: number) {
  return new Date(at).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

const MONEY_SWITCHES: ReadonlySet<string> = new Set(['withdrawals', 'deposits_momo', 'deposits_crypto']);

type SwitchRow = {
  id: string;
  icon: IconName;
  label: string;
  /** Where the full settings for it are. */
  href: string;
  on: boolean;
  /** One line under the label, for on and off. */
  note: (on: boolean) => ReactNode;
  /** Shown with an amber edge: something players can't do right now. */
  warn: (on: boolean) => boolean;
  /** Database function and arguments that switch it. */
  call: (next: boolean) => [string, Raw];
  /** Asked first when switching to this value. */
  ask?: (next: boolean) => ConfirmOptions | undefined;
};

const STATUS_TOPICS: LiveTopic[] = ['settings', 'games'];

function SystemStatusCard() {
  // Polled for the players online now, which sends no signal.
  const status = useLoad<unknown>('admin_system_status', undefined, true, { live: STATUS_TOPICS, pollMs: STATS_POLL_MS });
  const action = useAction(status.reload);
  const adminHref = useAdminHref();
  // Support admins have no money switches (withdrawals and deposits).
  const locked = useMoneyLocked();
  const confirm = useConfirm();
  // A switch the admin just flipped shows its new state until the next load arrives.
  const [flipped, setFlipped] = useState<{ from: unknown; values: Record<string, boolean> }>({ from: null, values: {} });

  if (status.code === 'database_not_ready') {
    return (
      <p className="flex items-start gap-1.5 rounded-lg bg-surface-container px-space-md py-space-sm font-body-sm text-body-sm text-on-surface-variant">
        <Icon name="info" className="text-[18px] shrink-0" />
        Quick switches for maintenance, sign-ups, withdrawals and games appear here once the newest database update is installed.
      </p>
    );
  }
  if (!status.data) return status.error ? <ErrorNote message={status.error} /> : <Loading rows={1} />;

  const data = status.data;
  const s = parseStatus(data);
  const value = (id: string, actual: boolean) => {
    if (action.busy === id) return !actual;
    return flipped.from === data && id in flipped.values ? flipped.values[id] : actual;
  };

  async function flip(row: SwitchRow, next: boolean) {
    if (action.busy) return;
    const question = row.ask?.(next);
    if (question && !(await confirm(question))) return;
    const [fn, args] = row.call(next);
    const done = await action.run<unknown>(row.id, fn, args);
    if (done !== null) setFlipped((f) => ({ from: data, values: { ...(f.from === data ? f.values : {}), [row.id]: next } }));
  }

  const setSwitch = (name: string) => (next: boolean): [string, Raw] => ['admin_set_switch', { p_switch: name, p_on: next }];
  const w = s.withdrawals;
  const switches: SwitchRow[] = [
    {
      id: 'maintenance',
      icon: 'construction',
      label: 'Maintenance mode',
      href: adminHref('?s=app'),
      on: s.maintenance.enabled,
      note: (on) => (on ? 'On · players see the maintenance screen' : 'Off · the app is open'),
      warn: (on) => on,
      call: setSwitch('maintenance'),
      ask: (next) =>
        next
          ? {
              title: 'Turn on maintenance mode?',
              body: (
                <>
                  <p>
                    Players see the maintenance screen and can&apos;t start new bets, deposits or withdrawals until you turn it off. Bets already
                    in the air can still be cashed out, and payments already started can still be finished or cancelled. Admins keep working.
                  </p>
                  <p className="mt-2">
                    {s.maintenance.message
                      ? `Players will see: “${s.maintenance.message}”`
                      : 'Players will see the standard message. You can write your own in App & content.'}
                  </p>
                </>
              ),
              confirmLabel: 'Turn on',
              danger: true,
            }
          : undefined,
    },
    {
      id: 'signups',
      icon: 'person_add',
      label: 'Sign-ups',
      href: adminHref('?s=security'),
      on: s.signups.open,
      note: (on) => (on ? 'Open · new players can join' : 'Paused · nobody new can sign up'),
      warn: (on) => !on,
      call: setSwitch('signups'),
      ask: (next) =>
        next
          ? undefined
          : {
              title: 'Pause sign-ups?',
              body: "New players can't create an account until you open sign-ups again. Everyone else can still log in and play.",
              confirmLabel: 'Pause sign-ups',
              danger: true,
            },
    },
    {
      id: 'withdrawals',
      icon: 'arrow_outward',
      label: 'Withdrawals',
      href: adminHref('?s=withdraw-rules'),
      on: !w.paused,
      note: (on) =>
        !on
          ? `Paused${w.pauseMessage ? ` · “${w.pauseMessage}”` : ' · new requests are refused'}`
          : w.openNow
            ? 'Allowed · open now'
            : `Allowed · closed${w.nextOpenAt ? ` until ${dayAndTime(w.nextOpenAt)}` : ' right now'}`,
      warn: (on) => !on,
      call: setSwitch('withdrawals'),
      ask: (next) =>
        next
          ? undefined
          : {
              title: 'Pause withdrawals?',
              body: 'Every new withdrawal request is refused until you allow them again. Requests already waiting stay in Withdrawals for you.',
              confirmLabel: 'Pause withdrawals',
              danger: true,
            },
    },
    {
      id: 'deposits_momo',
      icon: 'add_card',
      label: 'MoMo deposits',
      href: adminHref('?s=payments'),
      on: s.deposits.momo,
      note: (on) => (on ? 'On' : "Off · players can't start MoMo deposits"),
      warn: (on) => !on,
      call: setSwitch('deposits_momo'),
      ask: (next) =>
        next
          ? undefined
          : {
              title: 'Turn off MoMo deposits?',
              body: "Players can't start new mobile money deposits. Payments already on their way can still be confirmed.",
              confirmLabel: 'Turn off',
              danger: true,
            },
    },
    {
      id: 'deposits_crypto',
      icon: 'currency_bitcoin',
      label: 'Crypto deposits',
      href: adminHref('?s=payments'),
      on: s.deposits.crypto,
      note: (on) => (on ? 'On' : "Off · players can't start crypto deposits"),
      warn: (on) => !on,
      call: setSwitch('deposits_crypto'),
      ask: (next) =>
        next
          ? undefined
          : {
              title: 'Turn off crypto deposits?',
              body: "Players can't start new crypto deposits. Transfers already on their way are still credited.",
              confirmLabel: 'Turn off',
              danger: true,
            },
    },
  ];
  const games: SwitchRow[] = s.games.map((g) => ({
    id: `game:${g.slug}`,
    icon: 'sports_esports',
    label: g.title,
    href: adminHref('?s=games'),
    on: g.active,
    note: (on) => (on ? 'On' : "Paused · players can't start new rounds"),
    warn: (on) => !on,
    call: (next) => ['admin_update_game', { p_slug: g.slug, p_active: next }],
    ask: (next) =>
      next
        ? undefined
        : {
            title: `Turn off ${g.title}?`,
            body: "Players can't start new rounds. Rounds already running finish normally.",
            confirmLabel: 'Turn off',
            danger: true,
          },
  }));

  const list = (rows: SwitchRow[]) => (
    <ul className="grid grid-cols-1 md:grid-cols-2 gap-space-xs">
      {rows.map((row) => {
        const on = value(row.id, row.on);
        const warn = row.warn(on);
        return (
          <li
            key={row.id}
            className={`flex items-center gap-space-sm rounded-lg bg-surface-container-high px-space-md py-space-sm min-w-0 ${warn ? 'ring-1 ring-tertiary/60' : ''}`}
          >
            <Icon name={row.icon} className={`text-[20px] shrink-0 ${warn ? 'text-tertiary' : 'text-on-surface-variant'}`} />
            <div className="flex-1 min-w-0">
              <Link href={row.href} className="block w-fit max-w-full truncate font-label-lg text-label-lg text-on-surface hover:underline underline-offset-2">
                {row.label}
              </Link>
              <p className={`font-body-sm text-body-sm break-words ${warn ? 'text-tertiary' : 'text-on-surface-variant'}`}>{row.note(on)}</p>
            </div>
            <Toggle
              checked={on}
              onChange={(next) => void flip(row, next)}
              label={row.label}
              disabled={action.busy !== null}
            />
          </li>
        );
      })}
    </ul>
  );

  return (
    <Card>
      <div className="flex items-center justify-between gap-space-sm">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">System status</h2>
        <Chip tone={s.livePlayers > 0 ? 'good' : 'muted'}>{formatWhole(s.livePlayers)} playing now</Chip>
      </div>
      {list(locked ? switches.filter((row) => !MONEY_SWITCHES.has(row.id)) : switches)}
      {games.length > 0 && (
        <>
          <h3 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1 pt-1">Games</h3>
          {list(games)}
        </>
      )}
      <ErrorNote message={action.error} />
    </Card>
  );
}
