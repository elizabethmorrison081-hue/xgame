'use client';

import { useCallback, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { TIMEZONE_COUNTRY } from '@/lib/geo/timezone-country';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { countryName } from '@/lib/phone';
import { SECTIONS } from './admin-sections';
import { ago, BTN_QUIET, Card, Chip, Detail, Empty, ErrorNote, ghs, Loading, METHOD_NAMES, place, SearchBox, useLoad, when } from './admin-ui';
import { AuditEntry } from './ops-audit';
import type { AuditPage } from './ops-format';
import { AccountControls, type AdminLevel } from './ops-player-actions';
import type { Linked } from './withdrawals-panel';

type UserRow = {
  id: string;
  name: string;
  phone: string;
  country: string;
  role: 'player' | 'admin';
  status: 'active' | 'suspended';
  referral_code: string;
  created_at: string;
  balance: number;
  deposited: number;
  withdrawn: number;
  last_seen: string | null;
  /** Newer databases only. */
  withdraw_hold?: boolean;
  play_hold?: boolean;
  is_owner?: boolean;
  admin_level?: AdminLevel | null;
};

type UserDetail = {
  profile: {
    id: string;
    name: string;
    phone: string;
    country: string;
    timezone: string | null;
    role: 'player' | 'admin';
    status: 'active' | 'suspended';
    tier: string | null;
    referral_code: string;
    created_at: string;
    payout_method: string | null;
    payout_destination: string | null;
    payout_name: string | null;
    payout_updated_at: string | null;
    referred_by: string | null;
    /** Newer databases only (holds, sign-out everywhere and the owner). */
    withdraw_hold?: boolean;
    withdraw_hold_reason?: string | null;
    play_hold?: boolean;
    play_hold_reason?: string | null;
    sessions_revoked_at?: string | null;
    is_owner?: boolean;
    admin_level?: AdminLevel | null;
  };
  balance: number;
  bonus_locked: number;
  deposited: number;
  withdrawn: number;
  invited: number;
  qualified: number;
  /** Newer databases only: false when only the owner may change this account. */
  can_manage?: boolean;
  /** Newer databases only: whether the caller may make this user an admin or change their level, and the caller's own level. */
  can_set_role?: boolean;
  my_level?: AdminLevel | null;
  /** Newer databases only: the plans they bought, newest first. */
  orders?: PlanOrder[];
  transactions: { id: number; amount: number; balance_after: number; kind: string; reference: string | null; note: string | null; created_at: string }[];
  devices: {
    event: string;
    reason: string | null;
    ip: string | null;
    created_at: string;
    browser: string | null;
    os: string | null;
    model: string | null;
    screen: number[] | null;
    /** Where the sign-up or login came from (the server's lookup of the address). */
    country: string | null;
    timezone: string | null;
  }[];
  linked: Linked[];
};

type PlanOrder = {
  id: string;
  plan_name: string;
  price: number;
  daily_income: number;
  days_paid: number;
  days: number;
  status: 'active' | 'completed' | string;
  next_income_at: string | null;
  created_at: string;
};

const PAGE = 50;
const LIVE = SECTIONS.players.live;
const HISTORY = 20;

const KINDS: Record<string, string> = {
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  withdrawal_refund: 'Withdrawal refund',
  bet: 'Bet',
  bet_refund: 'Bet refund',
  win: 'Win',
  check_in: 'Check-in',
  task: 'Task reward',
  promo: 'Promo code',
  referral_bonus: 'Referral bonus',
  adjustment: 'Admin adjustment',
  stake: 'Invested',
  stake_return: 'Investment returned',
  yield: 'Investment yield',
};

const EVENTS: Record<string, string> = {
  signup: 'Signed up',
  login: 'Logged in',
  signup_blocked: 'Sign-up refused',
  login_blocked: 'Login refused',
};

export function UsersPanel({ selected, onSelect }: { selected: string | null; onSelect: (id: string | null) => void }) {
  if (selected) return <UserDetailView id={selected} onBack={() => onSelect(null)} onOpen={onSelect} />;
  return <UserList onOpen={onSelect} />;
}

function UserList({ onOpen }: { onOpen: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState(1);
  const onSearch = useCallback((q: string) => {
    setSearch(q);
    setPages(1);
  }, []);
  const { data, error } = useLoad<{ total: number; users: UserRow[] }>(
    'admin_users',
    { p_search: search || null, p_limit: PAGE * pages, p_offset: 0 },
    true,
    { live: LIVE },
  );

  return (
    <div className="flex flex-col gap-space-sm">
      <SearchBox placeholder="Name, phone or referral code" onSearch={onSearch} />
      <ErrorNote message={data ? '' : error} />
      {!data ? (
        <Loading />
      ) : data.users.length === 0 ? (
        <Empty text="No players found." icon="person" />
      ) : (
        <>
          <p className="font-body-sm text-body-sm text-on-surface-variant px-1">{formatWhole(num(data.total))} players</p>
          <ul className="rounded-lg bg-surface-container divide-y divide-white/5">
            {data.users.map((u) => (
              <li key={u.id}>
                <button type="button" onClick={() => onOpen(u.id)} className="w-full px-space-md py-space-sm flex items-center justify-between gap-space-sm text-left">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate max-w-full">{u.name}</span>
                      <StatusChips p={u} />
                    </span>
                    <span className="block font-body-sm text-body-sm text-on-surface-variant">
                      {u.phone} · joined {ago(u.created_at)}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-label-md text-label-md text-on-surface tabular-nums">{formatMoney(num(u.balance))}</span>
                    <span className="block font-body-sm text-[11px] text-on-surface-variant tabular-nums">
                      in {formatMoney(num(u.deposited))} · out {formatMoney(num(u.withdrawn))}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {data.users.length < num(data.total) && (
            <button type="button" onClick={() => setPages((p) => p + 1)} className={`${BTN_QUIET} self-center`}>
              Show more
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** Admin, owner, suspended and hold chips, in the list and on the player's page. */
function StatusChips({
  p,
  showActive = false,
}: {
  p: Pick<UserRow, 'role' | 'status' | 'withdraw_hold' | 'play_hold' | 'is_owner' | 'admin_level'>;
  showActive?: boolean;
}) {
  return (
    <>
      {p.is_owner ? (
        <Chip tone="good">Owner</Chip>
      ) : (
        p.role === 'admin' && <Chip tone="good">{p.admin_level === 'support' ? 'Support admin' : p.admin_level === 'main' ? 'Main admin' : 'Admin'}</Chip>
      )}
      {p.status === 'suspended' ? <Chip tone="bad">Suspended</Chip> : showActive && <Chip>Active</Chip>}
      {p.withdraw_hold && <Chip tone="warn">Withdrawals held</Chip>}
      {p.play_hold && <Chip tone="warn">Play held</Chip>}
    </>
  );
}

function UserDetailView({ id, onBack, onOpen }: { id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const { profile: me } = useApp();
  const { data, error, reload } = useLoad<UserDetail>('admin_user', { p_user: id }, true, { live: LIVE });

  const back = (
    <button type="button" onClick={onBack} className="self-start flex items-center gap-1 font-label-md text-label-md text-secondary font-bold">
      <Icon name="arrow_back_ios_new" className="text-[14px]" />
      All players
    </button>
  );
  if (!data) {
    return (
      <div className="flex flex-col gap-space-sm">
        {back}
        {error ? <ErrorNote message={error} /> : <Loading rows={3} />}
      </div>
    );
  }

  const p = data.profile;
  const self = me?.id === p.id;
  // The latest sign-up or login whose location the server looked up.
  const connectsFrom = data.devices.find((d) => d.country)?.country ?? null;

  return (
    <div className="flex flex-col gap-space-sm">
      {back}
      <Card>
        <div className="flex items-start justify-between gap-space-sm">
          <div className="min-w-0">
            <h2 className="font-headline-md text-headline-md text-on-surface font-bold truncate">{p.name}</h2>
            <p className="font-body-md text-body-md text-on-surface-variant">{p.phone}</p>
          </div>
          <div className="flex flex-wrap justify-end items-center gap-1 max-w-[50%]">
            <StatusChips p={p} showActive />
          </div>
        </div>
        <Detail label="Joined" value={`${when(p.created_at)} · ${ago(p.created_at)}`} />
        <Detail label="Phone country" value={place(p.country) ?? p.country} />
        <Detail label="Connects from">
          {connectsFrom ? (
            <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
              {place(connectsFrom)}
              {connectsFrom !== p.country && <Chip tone="warn">Not the phone&apos;s country</Chip>}
            </span>
          ) : (
            'Not recorded yet'
          )}
        </Detail>
        <Detail label="Referral code" value={p.referral_code} mono />
        {p.tier && <Detail label="Tier" value={p.tier} />}
        {p.sessions_revoked_at && <Detail label="Signed out everywhere" value={`${when(p.sessions_revoked_at)} · ${ago(p.sessions_revoked_at)}`} />}
        {p.referred_by && <Detail label="Invited by" value={p.referred_by} />}
        <Detail label="Invited" value={`${num(data.invited)} (${num(data.qualified)} qualified)`} />
      </Card>

      <div className="grid grid-cols-2 gap-space-xs">
        <Money label="Balance" value={data.balance} note={num(data.bonus_locked) > 0 ? `${formatMoney(num(data.bonus_locked))} bonus locked` : undefined} />
        <Money label="Deposited" value={data.deposited} />
        <Money label="Withdrawn" value={data.withdrawn} />
        <Money label="Net" value={num(data.deposited) - num(data.withdrawn)} />
      </div>

      {Array.isArray(data.orders) && <PlansCard orders={data.orders} />}

      <Card>
        <h3 className="font-label-lg text-label-lg text-on-surface font-bold">Payout account</h3>
        {p.payout_destination ? (
          <>
            <Detail label="Method" value={METHOD_NAMES[p.payout_method ?? ''] ?? p.payout_method} />
            <Detail label="Number" value={p.payout_destination} mono />
            <Detail label="Name" value={p.payout_name ?? '—'} />
            {p.payout_updated_at && <Detail label="Set" value={ago(p.payout_updated_at)} />}
          </>
        ) : (
          <p className="font-body-sm text-body-sm text-on-surface-variant">Not added yet.</p>
        )}
      </Card>

      {data.linked.length > 0 && (
        <Card className="ring-1 ring-error/40">
          <h3 className="flex items-center gap-1.5 font-label-lg text-label-lg text-error font-bold">
            <Icon name="warning" className="text-[18px]" />
            Linked accounts
          </h3>
          {data.linked.map((l) => (
            <button key={l.id} type="button" onClick={() => onOpen(l.id)} className="flex items-center justify-between gap-space-sm text-left">
              <span className="min-w-0">
                <span className="block font-label-md text-label-md text-on-surface truncate underline decoration-white/20 underline-offset-2">{l.name}</span>
                <span className="block font-body-sm text-body-sm text-on-surface-variant">
                  {l.phone} · same {l.reasons.join(', ')}
                </span>
              </span>
              {l.status === 'suspended' && <Chip tone="bad">Suspended</Chip>}
            </button>
          ))}
        </Card>
      )}

      <AccountControls player={p} self={self} canManage={data.can_manage} canSetRole={data.can_set_role} myLevel={data.my_level} onDone={reload} />

      <Card>
        <h3 className="font-label-lg text-label-lg text-on-surface font-bold">Latest transactions</h3>
        {data.transactions.length === 0 ? (
          <p className="font-body-sm text-body-sm text-on-surface-variant">None yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/5">
            {data.transactions.map((t) => (
              <li key={t.id} className="py-1.5 flex items-start justify-between gap-space-sm">
                <span className="min-w-0">
                  <span className="block font-label-md text-label-md text-on-surface">{KINDS[t.kind] ?? t.kind}</span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant truncate">
                    {when(t.created_at)}
                    {t.note ? ` · ${t.note}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className={`block font-label-md text-label-md tabular-nums ${num(t.amount) < 0 ? 'text-error' : 'text-primary'}`}>
                    {num(t.amount) > 0 ? '+' : ''}
                    {formatMoney(num(t.amount))}
                  </span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant tabular-nums">{formatMoney(num(t.balance_after))}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <h3 className="font-label-lg text-label-lg text-on-surface font-bold">Devices and logins</h3>
        {data.devices.length === 0 ? (
          <p className="font-body-sm text-body-sm text-on-surface-variant">None recorded.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/5">
            {data.devices.map((d, i) => (
              <li key={i} className="py-1.5 flex items-start justify-between gap-space-sm font-body-sm text-body-sm">
                <span className="min-w-0">
                  <span className={`block font-label-md text-label-md ${d.event.endsWith('_blocked') ? 'text-error' : 'text-on-surface'}`}>
                    {EVENTS[d.event] ?? d.event}
                    {d.reason ? ` · ${d.reason.replace(/_/g, ' ')}` : ''}
                  </span>
                  <span className="block text-[11px] text-on-surface-variant truncate">
                    {[place(d.country), d.model, d.os, d.browser, d.screen ? d.screen.join('×') : null, d.ip].filter(Boolean).join(' · ')}
                  </span>
                  <ClockNote device={d} />
                </span>
                <span className="shrink-0 text-[11px] text-on-surface-variant">{ago(d.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <PlayerHistory id={p.id} />
    </div>
  );
}

/** The investment plans a player bought: what each pays, how far along it is and the next payment. */
function PlansCard({ orders }: { orders: PlanOrder[] }) {
  const running = orders.filter((o) => o.status === 'active');
  const owed = running.reduce((sum, o) => sum + Math.max(0, num(o.days) - num(o.days_paid)) * num(o.daily_income), 0);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-space-sm">
        <h3 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
          <Icon name="savings" className="text-[18px] text-on-surface-variant" />
          Plans
        </h3>
        {orders.length > 0 && (
          <span className="font-body-sm text-body-sm text-on-surface-variant">
            {running.length} running · {orders.length - running.length} finished
          </span>
        )}
      </div>
      {orders.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">No plans bought yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-white/5">
          {orders.map((o) => {
            const active = o.status === 'active';
            const paid = num(o.days_paid);
            return (
              <li key={o.id} className="py-1.5 flex items-start justify-between gap-space-sm">
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-label-md text-label-md text-on-surface font-semibold break-words">{o.plan_name}</span>
                    <Chip tone={active ? 'good' : 'muted'}>{active ? 'Running' : 'Finished'}</Chip>
                  </span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant">
                    {ghs(o.price)} · {formatMoney(num(o.daily_income))} a day · bought {when(o.created_at)}
                  </span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant">
                    {paid} of {num(o.days)} days paid
                    {active && o.next_income_at ? ` · next ${when(o.next_income_at)}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-label-md text-label-md text-primary tabular-nums">+{formatMoney(paid * num(o.daily_income))}</span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant">paid so far</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {owed > 0 && <Detail label="Still to pay on running plans" value={ghs(owed)} />}
    </Card>
  );
}

/** What admins changed on this player's account, newest first (from the activity log). */
function PlayerHistory({ id }: { id: string }) {
  const [limit, setLimit] = useState(HISTORY);
  const { data, error, code } = useLoad<AuditPage>('admin_audit_log', { p_target: id, p_limit: limit }, true, { live: SECTIONS.audit.live });
  return (
    <Card>
      <h3 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
        <Icon name="history" className="text-[18px] text-on-surface-variant" />
        History
      </h3>
      {code === 'database_not_ready' ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">The history needs the latest database update.</p>
      ) : !data ? (
        error ? <ErrorNote message={error} /> : <div className="h-16 rounded bg-surface-container-high animate-pulse" />
      ) : data.rows.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">No admin has changed this account yet.</p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-white/5 -my-space-xs">
            {data.rows.map((row) => (
              <AuditEntry key={row.id} row={row} />
            ))}
          </ul>
          {data.next !== null && limit < 100 && (
            <button type="button" onClick={() => setLimit((l) => Math.min(100, l + HISTORY * 2))} className={`${BTN_QUIET} self-center`}>
              Show older
            </button>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * A device whose time zone is in another country than the one it connects from: a clock set
 * wrong, a VPN or proxy, or a time zone changer.
 */
function ClockNote({ device: d }: { device: UserDetail['devices'][number] }) {
  const zoneCountry = d.timezone ? TIMEZONE_COUNTRY[d.timezone] : undefined;
  if (!zoneCountry || !d.country || zoneCountry === d.country) return null;
  return (
    <span className="block text-[11px] text-tertiary">
      Device clock set to {countryName(zoneCountry)} time ({d.timezone})
    </span>
  );
}

function Money({ label, value, note }: { label: string; value: unknown; note?: string }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-sm flex flex-col gap-0.5 min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums">{ghs(value)}</span>
      {note && <span className="font-body-sm text-[11px] text-tertiary">{note}</span>}
    </div>
  );
}
