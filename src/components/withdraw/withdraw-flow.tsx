'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useApp, type Settings, type WithdrawMethod } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { NetworkLogo } from '@/components/payments/network-logo';
import { StatusPill, withdrawalStatus } from '@/components/payments/status-pill';
import { useOwnRows } from '@/components/payments/use-own-rows';
import { rpc } from '@/lib/api';
import type { Money } from '@/lib/currency';
import { friendlyMessage } from '@/lib/errors';
import { useLive } from '@/lib/live';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { METHOD_NETWORK, NETWORK_NAMES, txLink, usdtFor, type UsdtNetwork } from '@/lib/usdt';

type Method = WithdrawMethod;

type Withdrawal = {
  id: string;
  reference: string;
  method: Method;
  destination: string;
  account_name: string | null;
  amount: number;
  fee: number;
  net_amount: number;
  status: 'pending' | 'paid' | 'rejected' | 'cancelled';
  admin_note: string | null;
  payout_reference?: string | null;
  created_at: string;
  network?: UsdtNetwork | null;
  /** USDT sent, fixed when requested. */
  crypto_amount?: number | null;
  /** review: waits for approval; queued: approved, paid at its payout time; held / failed: our team checks it; sending: on its way. */
  crypto_state?: 'review' | 'queued' | 'held' | 'sending' | 'failed' | null;
  crypto_txid?: string | null;
};

type Account = { method: Method; destination: string; name: string; updated_at: string };

/** withdraw_state().rules: the admin's withdrawal rules as they apply to this player now. Times are epoch ms. */
type ServerRules = {
  paused?: boolean;
  pause_message?: string;
  held?: boolean;
  held_reason?: string | null;
  method_enabled?: boolean;
  max_pending?: number;
  pending?: number;
  daily_count?: number;
  daily_amount?: number;
  today_count?: number;
  today_amount?: number;
  cooldown_minutes?: number;
  cooldown_until?: number | null;
  min_account_age_hours?: number;
  account_ok_at?: number | null;
  /** Hours withdrawals to a changed payout account wait, and when this player's may start (null: no wait). */
  payout_change_hold_hours?: number;
  payout_ok_at?: number | null;
  days?: number[];
  start?: number;
  end?: number;
  next_open_at?: number | null;
  deposit_wagering?: number;
};

type WithdrawState = {
  balance: number;
  withdrawable: number;
  bonus_locked: number;
  account: Account | null;
  open_now: boolean;
  has_deposit: boolean;
  pending: number;
  /** Automatic USDT payouts (missing before that migration). */
  crypto?: {
    networks: Partial<Record<UsdtNetwork, boolean>>;
    payout_hour: number;
    network_fee: Partial<Record<UsdtNetwork, number>>;
    fx: number;
    /** When the next automatic payout starts (epoch ms). */
    next_payout_at: number;
  };
  /** Missing before the admin-control migration: the rules in the settings apply then. */
  rules?: ServerRules;
};

/** The rules this screen works with; the server checks the same ones when a request is made. */
type Rules = {
  paused: boolean;
  pauseMessage: string;
  held: boolean;
  heldReason: string;
  /** Whether the saved payout method takes requests. */
  methodEnabled: boolean;
  maxPending: number;
  pending: number;
  /** Daily limits (0 = none) and what was requested today (null: not known, older database). */
  dailyCount: number;
  dailyAmount: number;
  todayCount: number | null;
  todayAmount: number | null;
  /**
   * When the next request may be made, the account may withdraw, a changed payout account may be
   * withdrawn to, withdrawals open again (epoch ms).
   */
  cooldownUntil: number | null;
  accountOkAt: number | null;
  payoutOkAt: number | null;
  nextOpenAt: number | null;
  /** Hours withdrawals to a changed payout account wait (0 = no wait). */
  payoutChangeHoldHours: number;
  /** Opening hours in the platform's time zone: start until end, on these days (0 = Sunday). */
  days: number[];
  start: number;
  end: number;
  depositWagering: number;
};

/** Why no withdrawal can be requested right now, for the status card. */
type Block = {
  code: string;
  icon: IconName;
  title: string;
  detail: string;
  /** A second line, e.g. the opening hours. */
  note?: string;
  action?: { label: string; href: string; primary?: boolean };
};

const METHODS: { id: Method; name: string }[] = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
  { id: 'usdt_trc20', name: 'USDT TRC-20' },
  { id: 'usdt_bep20', name: 'USDT BEP-20' },
];

const QUICK = [50, 100, 250, 500];
const HOUR = 3_600_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Refused by the server before the amount is looked at (request_withdrawal checks in this order). */
const BEFORE_AMOUNT = new Set([
  'maintenance',
  'withdrawals_paused',
  'withdrawals_held',
  'withdraw_method_paused',
  'withdrawals_closed',
  'account_too_new',
  'payout_recently_changed',
]);

const methodName = (m: Method) => METHODS.find((x) => x.id === m)?.name ?? 'MoMo';
const isCrypto = (m: Method) => m === 'usdt_trc20' || m === 'usdt_bep20';
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** Epoch ms from a number or a timestamp; null when missing. */
function epoch(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const ms = num(v, NaN);
  if (Number.isFinite(ms)) return ms;
  const at = parseTime(v);
  return Number.isFinite(at) ? at : null;
}

function masked(method: Method, destination: string) {
  if (isCrypto(method)) return `${destination.slice(0, 6)}…${destination.slice(-4)}`;
  const digits = destination.replace(/\D/g, '');
  return `${digits.slice(0, 3)} ••• ${digits.slice(-4)}`;
}

function parseDays(v: unknown, fallback: number[]) {
  if (!Array.isArray(v)) return fallback;
  const days = [...new Set(v.map((d) => num(d, -1)))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length > 0 ? days.sort((a, b) => a - b) : EVERY_DAY;
}

/** The rules from the server, or (older database, no `rules`) the ones in the settings. */
function readRules(state: WithdrawState, settings: Settings, method: Method | null, createdAt: number): Rules {
  const s = settings.withdrawRules;
  const hours = settings.withdrawHours;
  const r = state.rules;
  if (!r || typeof r !== 'object') {
    return {
      paused: s.paused,
      pauseMessage: s.pauseMessage,
      held: false,
      heldReason: '',
      methodEnabled: method ? s.methods[method] !== false : true,
      maxPending: s.maxPending,
      pending: num(state.pending),
      dailyCount: s.dailyCount,
      dailyAmount: s.dailyAmount,
      todayCount: null,
      todayAmount: null,
      cooldownUntil: null,
      accountOkAt: s.minAccountAgeHours > 0 && Number.isFinite(createdAt) ? createdAt + s.minAccountAgeHours * HOUR : null,
      payoutOkAt: null,
      nextOpenAt: null,
      payoutChangeHoldHours: 0,
      days: hours.days,
      start: hours.start,
      end: hours.end,
      depositWagering: s.depositWagering,
    };
  }
  return {
    paused: r.paused === true,
    pauseMessage: typeof r.pause_message === 'string' ? r.pause_message : '',
    held: r.held === true,
    heldReason: typeof r.held_reason === 'string' ? r.held_reason : '',
    methodEnabled: r.method_enabled !== false,
    maxPending: Math.max(1, num(r.max_pending, s.maxPending)),
    pending: num(r.pending, num(state.pending)),
    dailyCount: Math.max(0, num(r.daily_count)),
    dailyAmount: Math.max(0, num(r.daily_amount)),
    todayCount: r.today_count === undefined || r.today_count === null ? null : num(r.today_count),
    todayAmount: r.today_amount === undefined || r.today_amount === null ? null : num(r.today_amount),
    cooldownUntil: epoch(r.cooldown_until),
    accountOkAt: epoch(r.account_ok_at),
    payoutOkAt: epoch(r.payout_ok_at),
    nextOpenAt: epoch(r.next_open_at),
    payoutChangeHoldHours: Math.max(0, num(r.payout_change_hold_hours)),
    days: parseDays(r.days, hours.days),
    start: num(r.start, hours.start),
    end: num(r.end, hours.end),
    depositWagering: Math.max(0, num(r.deposit_wagering)),
  };
}

/** "today at 4:00 PM", "tomorrow at 9:00 AM", "on Monday at 9:00 AM", "on 9 Dec at 9:00 AM": in the player's own time. */
function whenText(at: number, now: number) {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = new Date(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (day(date) === day(today)) return `today at ${time}`;
  if (day(date) === day(tomorrow)) return `tomorrow at ${time}`;
  if (at - now < 6 * 24 * HOUR) return `on ${date.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
  return `on ${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
}

/** "12 min", "2 h 5 min", "3 days". */
function durationText(ms: number) {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.round(h / 24);
  return `${d} ${d === 1 ? 'day' : 'days'}`;
}

/** "1 hour", "24 hours", "3 days" (whole days from 48 hours). */
function hoursText(hours: number) {
  if (hours >= 48 && hours % 24 === 0) return `${hours / 24} days`;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** Minutes the time zone is ahead of UTC at `at`; null for a zone this browser doesn't know. */
function zoneOffset(zone: string, at: number): number | null {
  try {
    const t = Math.floor(at / 60_000) * 60_000;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(t);
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
    const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'));
    return Number.isFinite(wall) ? Math.round((wall - t) / 60_000) : null;
  } catch {
    return null;
  }
}

/** The zone's short name, e.g. "GMT". */
function zoneName(zone: string, at: number) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** Minutes this browser's time zone is ahead of UTC at `at`. */
const localOffset = (at: number) => -new Date(at).getTimezoneOffset();

/** A time of day from minutes after midnight: "9:00 AM", "midnight". */
function clockText(minutes: number) {
  if (minutes > 0 && minutes % 1440 === 0) return 'midnight';
  const m = ((minutes % 1440) + 1440) % 1440;
  return new Date(Date.UTC(2000, 0, 1, 0, m)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}

/** "every day", "Mon–Fri", "Fri–Sun", "Sat, Sun", "Mon, Wed, Fri". */
function daysText(days: number[]) {
  const open = new Set(days);
  if (open.size === 0 || open.size >= 7) return 'every day';
  // Walk the week from a closed day, so a run like Fri–Sun stays together.
  const closed = EVERY_DAY.find((d) => !open.has(d)) ?? 0;
  const runs: number[][] = [];
  for (let i = 1; i <= 7; i++) {
    const d = (closed + i) % 7;
    if (!open.has(d)) continue;
    const last = runs[runs.length - 1];
    if (last && (last[last.length - 1] + 1) % 7 === d) last.push(d);
    else runs.push([d]);
  }
  return runs
    .map((run) => (run.length >= 3 ? `${DAY_NAMES[run[0]]}–${DAY_NAMES[run[run.length - 1]]}` : run.map((d) => DAY_NAMES[d]).join(', ')))
    .join(', ');
}

/**
 * The opening hours, e.g. "Mon–Fri, 9:00 AM – 6:00 PM", or null when withdrawals are open any time.
 * They are set in the platform's time zone; `shift` (minutes the player is ahead of it, null when
 * unknown) moves them to the player's own time, unless that splits them over two days: then they
 * stay in platform time, named by `zoneLabel`.
 */
function scheduleText(rules: Rules, shift: number | null, zoneLabel: string) {
  const allDay = rules.start <= 0 && rules.end >= 24;
  if (allDay && rules.days.length >= 7) return null;
  let days = rules.days;
  let from = rules.start * 60;
  let to = rules.end * 60;
  let label = '';
  if (shift !== null && shift !== 0) {
    const f = from + shift;
    const t = to + shift;
    if (!allDay && f >= 0 && t <= 1440) {
      from = f;
      to = t;
    } else if (!allDay && f >= 1440) {
      from = f - 1440;
      to = t - 1440;
      days = days.map((d) => (d + 1) % 7);
    } else if (!allDay && t <= 0) {
      from = f + 1440;
      to = t + 1440;
      days = days.map((d) => (d + 6) % 7);
    } else if (zoneLabel) {
      label = ` (${zoneLabel})`;
    }
  }
  return `${daysText(days)}, ${allDay ? 'all day' : `${clockText(from)} – ${clockText(to)}`}${label}`;
}

type BlockInput = {
  rules: Rules;
  state: WithdrawState;
  account: Account | null;
  now: number;
  money: Money;
  schedule: string | null;
  requiresDeposit: boolean;
  /** Maintenance mode is on (for players): no new requests, a waiting one can still be cancelled. */
  maintenance: boolean;
};

/** The first rule that stops a request right now, in the order the server checks them (amounts aside). */
function blockOf({ rules, state, account, now, money, schedule, requiresDeposit, maintenance }: BlockInput): Block | null {
  if (maintenance) {
    return {
      code: 'maintenance',
      icon: 'construction',
      title: 'Withdrawals are paused during maintenance',
      detail: "Your balance is safe. New requests open again as soon as we're done.",
      note: rules.pending > 0 ? 'You can still cancel a waiting request below.' : undefined,
    };
  }
  if (rules.paused) {
    return {
      code: 'withdrawals_paused',
      icon: 'pause_circle',
      title: 'Withdrawals are paused',
      detail: rules.pauseMessage.trim() || 'Please try again a little later. Your balance is safe.',
    };
  }
  if (rules.held) {
    return {
      code: 'withdrawals_held',
      icon: 'lock',
      title: 'Withdrawals are on hold for your account',
      detail: rules.heldReason.trim() || 'Please contact support to find out more.',
      action: { label: 'Contact support', href: '/support' },
    };
  }
  if (account && !rules.methodEnabled) {
    return {
      code: 'withdraw_method_paused',
      icon: 'block',
      title: `Withdrawals to ${methodName(account.method)} are paused`,
      detail: 'Try again later, or change your payout account below to another method.',
    };
  }
  if (!state.open_now) {
    return {
      code: 'withdrawals_closed',
      icon: 'schedule',
      title: 'Withdrawals are closed now',
      detail:
        rules.nextOpenAt !== null && rules.nextOpenAt > now
          ? `They open again ${whenText(rules.nextOpenAt, now)}.`
          : 'Please come back during withdrawal hours.',
      note: schedule ? `Withdrawal hours: ${schedule}.` : undefined,
    };
  }
  if (rules.accountOkAt !== null && now < rules.accountOkAt) {
    return {
      code: 'account_too_new',
      icon: 'hourglass_top',
      title: 'Your account is too new to withdraw',
      detail: `You can withdraw from ${whenText(rules.accountOkAt, now)}.`,
    };
  }
  if (rules.payoutOkAt !== null && now < rules.payoutOkAt) {
    return {
      code: 'payout_recently_changed',
      icon: 'lock',
      title: 'Your new payout account is on a short safety hold',
      detail: `You can withdraw to it ${whenText(rules.payoutOkAt, now)} (in ${durationText(rules.payoutOkAt - now)}).`,
      note: 'This keeps your money safe if someone else changes your account.',
    };
  }
  if (requiresDeposit && !state.has_deposit) {
    return {
      code: 'deposit_required',
      icon: 'add_card',
      title: 'Make your first deposit',
      detail: 'Your first withdrawal needs a completed deposit.',
      action: { label: 'Deposit', href: '/deposit', primary: true },
    };
  }
  if (rules.pending >= rules.maxPending) {
    return {
      code: 'too_many_pending',
      icon: 'pending',
      title: `${rules.pending} ${rules.pending === 1 ? 'withdrawal is' : 'withdrawals are'} waiting`,
      detail: 'That is the most you can have at once. You can ask for another once one is processed.',
    };
  }
  if (rules.cooldownUntil !== null && now < rules.cooldownUntil) {
    return {
      code: 'withdraw_cooldown',
      icon: 'timer',
      title: 'Please wait a little',
      detail: `You can ask for your next withdrawal ${whenText(rules.cooldownUntil, now)} (in ${durationText(rules.cooldownUntil - now)}).`,
    };
  }
  if (rules.dailyCount > 0 && rules.todayCount !== null && rules.todayCount >= rules.dailyCount) {
    return {
      code: 'daily_withdraw_count',
      icon: 'event_busy',
      title: "You've reached today's limit",
      detail: `${rules.dailyCount} ${rules.dailyCount === 1 ? 'withdrawal' : 'withdrawals'} a day. Please try again tomorrow.`,
    };
  }
  if (rules.dailyAmount > 0 && rules.todayAmount !== null && rules.todayAmount >= rules.dailyAmount) {
    return {
      code: 'daily_withdraw_amount',
      icon: 'event_busy',
      title: "You've reached today's limit",
      detail: `Up to ${money.format(rules.dailyAmount)} a day. Please try again tomorrow.`,
    };
  }
  return null;
}

const CRYPTO_STATE: Record<string, string> = {
  review: 'waiting for approval',
  queued: 'approved, sent at the payout time',
  held: 'being checked by our team',
  sending: 'on its way',
  failed: 'being checked by our team',
};

const fetchState = () => rpc<WithdrawState>('withdraw_state');

// The platform's time zone (the opening hours are set in it), to show them in the player's own time.
const fetchZone = () =>
  rpc<Record<string, unknown> | null>('get_public_settings').then((raw) => {
    const zone = raw?.platform_timezone;
    return typeof zone === 'string' && zone ? zone : 'Africa/Accra';
  });

/** Looks again this often while the screen is in view, for what no live signal reports (e.g. the hours ending). */
const POLL_MS = 60_000;
const NOTICE_MS = 8_000;

export function WithdrawFlow() {
  const { profile, setBalance, settings, money } = useApp();
  const { rows: requests, upsert, reload: reloadRequests } = useOwnRows<Withdrawal>('withdrawals');
  const { data: state, error: loadError, reload } = useRemote(fetchState, Boolean(profile));
  const { data: zone, reload: reloadZone } = useRemote(fetchZone, true);
  const [editing, setEditing] = useState(false);
  const [typed, setAmount] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // Set in the browser once the page is up (reading the clock while the page is pre-rendered is
  // refused); nothing time-based shows before the server's withdrawal state arrives anyway.
  const [now, setNow] = useState(0);

  // Live: the admin's rules are settings; the player's own withdrawals and account are 'me'.
  const [armed, setArmed] = useState(false);
  useLive('settings', () => {
    // Only once the screen shows the rules, so the settings' first load isn't taken for a change.
    if (state) setArmed(true);
    reload();
    reloadZone();
  });
  useLive('me', reload);

  // "Withdrawal rules were just updated": the withdrawal settings changed after a live signal
  // (not when they first load).
  const rulesKey = JSON.stringify([
    settings.withdrawRules,
    settings.withdrawHours,
    settings.withdrawLimits,
    settings.withdrawRequiresDeposit,
    settings.bonusWagering,
  ]);
  const [seenRules, setSeenRules] = useState(rulesKey);
  const [rulesNotice, setRulesNotice] = useState(0);
  if (seenRules !== rulesKey) {
    setSeenRules(rulesKey);
    if (armed) {
      setArmed(false);
      setRulesNotice((n) => n + 1);
    }
  }
  useEffect(() => {
    if (!rulesNotice) return;
    const id = setTimeout(() => setRulesNotice(0), NOTICE_MS);
    return () => clearTimeout(id);
  }, [rulesNotice]);

  // The clock for waits ("in 12 min"), and a look at the server now and then while in view (also
  // for a database without live signals yet).
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const poll = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      reload();
      reloadRequests();
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [reload, reloadRequests]);

  const account = state?.account ?? null;
  const rules = state ? readRules(state, settings, account?.method ?? null, profile ? parseTime(profile.created_at) : NaN) : null;

  // When a wait ends (cooldown, account age, payout account hold, opening time), ask the server again.
  const nextChange = rules
    ? Math.min(
        ...[rules.cooldownUntil, rules.accountOkAt, rules.payoutOkAt, rules.nextOpenAt].filter((t): t is number => t !== null && t > now),
        Infinity,
      )
    : Infinity;
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return;
    const wait = nextChange - Date.now() + 1000;
    if (wait > 24 * HOUR) return; // the regular look covers it until it is closer
    const id = setTimeout(() => {
      setNow(Date.now());
      reload();
    }, Math.max(0, wait));
    return () => clearTimeout(id);
  }, [nextChange, reload]);

  const { min, max, feeRate } = settings.withdrawLimits;
  const amount = typed ?? String(money.nice(100));
  // What is sent: cedis, from the amount typed in the player's currency.
  const value = money.toGhs(parseFloat(amount) || 0);
  const fee = Math.round(value * feeRate * 100) / 100;
  const withdrawable = state ? num(state.withdrawable) : null;
  // Paid by the server at the daily payout time, in USDT: the player's network and its fee.
  const network = account ? (METHOD_NETWORK[account.method] ?? null) : null;
  const auto = network && state?.crypto?.networks[network] ? state.crypto : null;
  const networkFee = auto && network ? num(auto.network_fee[network]) : 0;
  const usdt = auto ? usdtFor(value, feeRate, num(auto.fx), networkFee) : null;

  // Opening hours in the player's own time (as before when the platform's zone isn't known).
  const platformOffset = zone ? zoneOffset(zone, now) : null;
  const shift = platformOffset === null ? null : localOffset(now) - platformOffset;
  const schedule = rules ? scheduleText(rules, shift, zone ? zoneName(zone, now) : '') : null;
  // Maintenance: the server takes no new request (or payout account) from players, but a waiting
  // request can still be cancelled.
  const maintenance = settings.maintenance.enabled && profile?.role !== 'admin';
  const block =
    rules && state
      ? blockOf({ rules, state, account, now, money, schedule, requiresDeposit: settings.withdrawRequiresDeposit, maintenance })
      : null;
  // Changing an account that was withdrawn from before holds withdrawals to the new one.
  const changeHoldHours = rules && account && (requests === null || requests.length > 0) ? rules.payoutChangeHoldHours : 0;
  // What is left of the daily limits (null: no limit, or not known).
  const countLeft = rules && rules.dailyCount > 0 && rules.todayCount !== null ? Math.max(0, rules.dailyCount - rules.todayCount) : null;
  const amountLeft = rules && rules.dailyAmount > 0 && rules.todayAmount !== null ? Math.max(0, rules.dailyAmount - rules.todayAmount) : null;
  const leftToday = [
    countLeft !== null && rules ? `${countLeft} of ${rules.dailyCount} ${rules.dailyCount === 1 ? 'request' : 'requests'}` : '',
    amountLeft !== null ? money.format(amountLeft) : '',
  ].filter(Boolean);

  /** The same checks as the server, in the same order, so a request it would refuse isn't sent. */
  function check(): string | null {
    if (block && BEFORE_AMOUNT.has(block.code)) return `${block.title}. ${block.detail}`;
    if (value < min) return `The minimum withdrawal is ${money.format(min)}.`;
    if (value > max) return `The maximum withdrawal is ${money.format(max)}.`;
    if (block) return `${block.title}. ${block.detail}`;
    if (amountLeft !== null && value > amountLeft) {
      return `That is over today's limit: you can withdraw up to ${money.format(amountLeft)} more today.`;
    }
    if (withdrawable !== null && value > withdrawable) {
      return num(state?.bonus_locked) > 0 && value <= num(state?.balance)
        ? friendlyMessage('bonus_locked')
        : 'That is more than you can withdraw right now.';
    }
    if (usdt !== null && usdt < 1) return friendlyMessage('crypto_amount_too_small');
    return null;
  }

  function review(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    const problem = check();
    setError(problem ?? '');
    if (!problem) setConfirming(true);
  }

  async function submit() {
    setBusy('submit');
    setError('');
    try {
      const result = await rpc<Withdrawal & { balance: number }>('request_withdrawal', { p_amount: value });
      setBalance(num(result.balance));
      upsert(result);
      setConfirming(false);
      setNotice(
        (result.crypto_state === 'review' || result.crypto_state === 'queued') && auto
          ? `Request ${result.reference} received. Once it's approved, ${formatMoney(num(result.crypto_amount))} USDT is sent to your wallet, ${whenText(auto.next_payout_at, now)} at the earliest.`
          : `Request ${result.reference} received. You'll get ${money.format(num(result.net_amount))} once it's sent.`,
      );
      reload();
    } catch (err) {
      setError(friendlyMessage(err));
      // A rule may have changed since the screen loaded: show the current state.
      reload();
    } finally {
      setBusy(null);
    }
  }

  async function cancel(w: Withdrawal) {
    setBusy(w.id);
    try {
      const result = await rpc<Withdrawal & { balance: number }>('cancel_withdrawal', { p_withdrawal: w.id });
      setBalance(num(result.balance));
      upsert(result);
      reload();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(null);
    }
  }

  // The admin's announcement shows above this (StackHeader).
  if (!state || !rules) {
    return (
      <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={reload} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1].map((i) => <div key={i} className="h-36 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  const locked = num(state.bonus_locked);
  const blocked = block !== null;

  return (
    <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
      {rulesNotice > 0 && (
        <div role="status" className="flex items-center gap-space-xs rounded border border-secondary-container/40 bg-surface-container-low px-space-md py-2">
          <Icon name="info" className="text-[16px] text-secondary shrink-0" />
          <span className="flex-1 font-body-sm text-body-sm text-on-surface">Withdrawal rules were just updated.</span>
          <button type="button" aria-label="Dismiss" onClick={() => setRulesNotice(0)} className="shrink-0 -mr-1 text-on-surface-variant">
            <Icon name="close" className="text-[16px]" />
          </button>
        </div>
      )}

      {/* What can be withdrawn */}
      <section className="rounded-lg bg-surface-container-high p-space-md flex flex-col gap-space-xs">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Available to withdraw</span>
        <div className="flex items-baseline gap-2">
          <span className="font-headline-lg text-headline-lg text-on-surface font-extrabold tabular-nums">{money.number(num(state.withdrawable))}</span>
          <span className="font-label-md text-label-md text-primary font-bold">{money.code}</span>
        </div>
        {locked > 0 && (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {rules.depositWagering > 0
              ? `${money.format(locked)} of your ${money.format(num(state.balance))} balance has to be played before it can be withdrawn: deposits ${times(rules.depositWagering)}${settings.bonusWagering > 0 ? `, bonus money ${times(settings.bonusWagering)}` : ''}.`
              : `${money.format(locked)} of your ${money.format(num(state.balance))} balance is bonus money: play it${settings.bonusWagering > 1 ? ` ${settings.bonusWagering} times` : ''} to unlock it.`}
          </p>
        )}
        {/* The hours and what is left today, while nothing stops a request (the card below says why otherwise). */}
        {!blocked && (
          <p className="font-label-sm text-label-sm text-on-surface-variant flex items-start gap-1.5">
            <Icon name="schedule" className="text-[14px] shrink-0" />
            <span>{schedule ? `Open now · ${schedule}` : 'Withdrawals are open any time.'}</span>
          </p>
        )}
        {!blocked && leftToday.length > 0 && (
          <p className="font-label-sm text-label-sm text-on-surface-variant flex items-start gap-1.5">
            <Icon name="rule" className="text-[14px] shrink-0" />
            <span>Left today: {leftToday.join(' · ')}</span>
          </p>
        )}
      </section>

      {block && <StatusCard block={block} />}

      {/* Where the money goes (it can't be changed during maintenance) */}
      {(!account || editing) && !maintenance ? (
        <PayoutForm
          account={account}
          defaultName={profile?.full_name ?? ''}
          defaultNumber={profile?.phone.startsWith('+233') ? `0${profile.phone.slice(4)}` : ''}
          canCancel={Boolean(account)}
          holdHours={changeHoldHours}
          methodOn={(m) => settings.withdrawRules.methods[m] !== false}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : account ? (
        <section className="rounded-lg bg-surface-container p-space-md flex items-center gap-space-sm">
          {isCrypto(account.method) ? (
            <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
              <Icon name="currency_bitcoin" className="text-[20px]" />
            </span>
          ) : (
            <NetworkLogo network={account.method} className="w-10 h-10" />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Paid to</p>
            <p className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{account.name}</p>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              {methodName(account.method)} · {masked(account.method, account.destination)}
            </p>
            {auto && (
              <p className="font-body-sm text-body-sm text-primary flex items-center gap-1">
                <Icon name="bolt" className="text-[14px]" />
                Sent once approved, at the earliest {whenText(auto.next_payout_at, now)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={state.pending > 0 || maintenance}
            title={maintenance ? friendlyMessage('maintenance') : state.pending > 0 ? friendlyMessage('withdrawal_pending') : undefined}
            className="shrink-0 h-8 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold disabled:opacity-50"
          >
            Change
          </button>
        </section>
      ) : null}

      {/* Amount, then confirm */}
      {account && (!editing || maintenance) && (
        <form onSubmit={review} className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-sm">
          {confirming ? (
            <>
              <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Confirm withdrawal</h2>
              <dl className="font-label-md text-label-md flex flex-col gap-1">
                <Line label="To" value={`${account.name} · ${masked(account.method, account.destination)}`} />
                <Line label="Amount" value={money.format(value)} />
                <Line label={`Fee (${Math.round(feeRate * 1000) / 10}%)`} value={`−${money.format(fee)}`} />
                {auto && usdt !== null ? (
                  <>
                    <Line label="Network fee" value={`−${formatMoney(networkFee)} USDT`} />
                    <Line label="You receive" value={`${formatMoney(Math.max(0, usdt))} USDT`} strong />
                    <Line label="Sent once approved" value={`from ${whenText(auto.next_payout_at, now)}`} />
                  </>
                ) : (
                  <Line label="You receive" value={money.format(Math.max(0, value - fee))} strong />
                )}
              </dl>
              {auto && network && (
                <p className="font-body-sm text-body-sm text-on-surface-variant">
                  USDT on {NETWORK_NAMES[network]}, at {money.format(num(auto.fx))} per USDT. Once approved, requests made before
                  the daily payout time are sent that day; later ones the next day.
                </p>
              )}
              {error && <ErrorNote message={error} />}
              <button
                type="button"
                onClick={submit}
                disabled={busy === 'submit' || blocked}
                className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-50"
              >
                {busy === 'submit' && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
                Confirm withdrawal
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="font-label-md text-label-md text-on-surface-variant">
                Back
              </button>
            </>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Amount ({money.code})</span>
                <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-14 shadow-inner">
                  <span className="font-headline-md text-headline-md text-on-surface-variant mr-2">{money.symbol}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setError('');
                    }}
                    className="w-full min-w-0 bg-transparent outline-none font-headline-md text-headline-md text-on-surface"
                  />
                  <button
                    type="button"
                    onClick={() => setAmount(String(Math.floor(money.of(Math.min(withdrawable ?? 0, max, amountLeft ?? Infinity)))))}
                    className="shrink-0 px-3 py-1 rounded-full bg-surface-container-high text-secondary font-label-sm text-label-sm font-bold"
                  >
                    MAX
                  </button>
                </div>
              </label>
              <div className="grid grid-cols-4 gap-space-xs">
                {[...new Set(QUICK.map((q) => money.nice(q)))].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setAmount(String(q))}
                    className={`py-2 rounded-full font-label-md text-label-md active:scale-95 transition-all ${parseFloat(amount) === q ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface'}`}
                  >
                    {q.toLocaleString('en-US')}
                  </button>
                ))}
              </div>
              <div className="flex justify-between gap-space-sm font-label-md text-label-md text-on-surface-variant">
                <span>
                  Fee {Math.round(feeRate * 1000) / 10}% · limits {money.number(min)}–{money.number(max)}
                </span>
                <span className="text-primary font-bold tabular-nums text-right">
                  {usdt !== null ? `You get ≈ ${formatMoney(Math.max(0, usdt))} USDT` : `You get ${money.number(Math.max(0, value - fee))}`}
                </span>
              </div>
              {error && <ErrorNote message={error} />}
              {notice && (
                <div role="status" className="flex items-start gap-1.5 p-2 rounded bg-primary/10 text-primary font-body-sm text-body-sm">
                  <Icon name="check_circle" className="text-[18px] shrink-0" />
                  <span>{notice}</span>
                </div>
              )}
              <button
                type="submit"
                disabled={blocked}
                className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-50"
              >
                <Icon name="arrow_outward" className="text-[20px]" />
                Continue
              </button>
            </>
          )}
        </form>
      )}

      {requests && requests.length > 0 && (
        <section className="rounded-lg bg-surface-container">
          <h2 className="px-space-md pt-space-md pb-space-xs font-label-lg text-label-lg text-on-surface font-bold">Recent requests</h2>
          <ul className="divide-y divide-white/5">
            {requests.map((r) => (
              <li key={r.id} className="px-space-md py-space-sm flex items-center justify-between gap-space-sm">
                <div className="min-w-0">
                  <p className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums">{money.format(num(r.amount))}</p>
                  <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
                    {methodName(r.method)} · {masked(r.method, r.destination)} · {timeAgo(parseTime(r.created_at))}
                  </p>
                  {r.crypto_amount !== null && r.crypto_amount !== undefined && r.network && (
                    <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
                      {formatMoney(num(r.crypto_amount))} USDT
                      {r.status === 'pending' && r.crypto_state ? ` · ${CRYPTO_STATE[r.crypto_state]}` : ''}
                      {r.status === 'paid' && (r.payout_reference ?? r.crypto_txid) && (
                        <>
                          {' · '}
                          <a
                            href={txLink(r.network, String(r.payout_reference ?? r.crypto_txid))}
                            target="_blank"
                            rel="noreferrer"
                            className="text-secondary underline decoration-white/20 underline-offset-2"
                          >
                            View transfer
                          </a>
                        </>
                      )}
                    </p>
                  )}
                  {r.status === 'rejected' && r.admin_note && <p className="font-body-sm text-body-sm text-error truncate">{r.admin_note}</p>}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <StatusPill status={withdrawalStatus(r)} />
                  {r.status === 'pending' && r.crypto_state !== 'sending' && (
                    <button type="button" onClick={() => cancel(r)} disabled={busy === r.id} className="font-label-sm text-label-sm text-secondary font-bold">
                      {busy === r.id ? 'Cancelling…' : 'Cancel'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Why a withdrawal can't be requested right now, with what the player can do about it. */
function StatusCard({ block }: { block: Block }) {
  return (
    <section role="status" className="rounded-lg border border-tertiary/40 bg-tertiary-container/10 p-space-md flex items-start gap-space-sm">
      <span className="w-10 h-10 shrink-0 rounded-full bg-tertiary-container/20 text-tertiary flex items-center justify-center">
        <Icon name={block.icon} className="text-[22px]" />
      </span>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">{block.title}</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant whitespace-pre-line break-words">{block.detail}</p>
        {block.note && <p className="font-body-sm text-body-sm text-on-surface-variant/80">{block.note}</p>}
        {block.action && (
          <Link
            href={block.action.href}
            className={`mt-space-xs self-start h-8 px-3 rounded-full font-label-sm text-label-sm font-bold flex items-center gap-0.5 active:scale-95 transition-all ${block.action.primary ? 'bg-primary text-on-primary' : 'bg-secondary-container text-on-secondary-container'}`}
          >
            {block.action.label}
            <Icon name="chevron_right" className="text-[16px]" />
          </Link>
        )}
      </div>
    </section>
  );
}

function PayoutForm({
  account,
  defaultName,
  defaultNumber,
  canCancel,
  holdHours,
  methodOn,
  onSaved,
  onCancel,
}: {
  account: Account | null;
  defaultName: string;
  defaultNumber: string;
  canCancel: boolean;
  /** Hours withdrawals to a changed account wait (0: no wait, e.g. nothing was withdrawn yet). */
  holdHours: number;
  /** Whether withdrawals to a method are on (an admin can pause a method). */
  methodOn: (m: Method) => boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [method, setMethod] = useState<Method>(account?.method ?? 'mtn');
  const [destination, setDestination] = useState(account?.destination ?? defaultNumber);
  const [name, setName] = useState(account?.name ?? defaultName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const crypto = isCrypto(method);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await rpc('set_payout_account', { p_method: method, p_destination: destination, p_name: name });
      onSaved();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-sm">
      <div>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">{account ? 'Change payout account' : 'Where should we send your money?'}</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant">Withdrawals are only sent to this account.</p>
      </div>
      {account && holdHours > 0 && (
        <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-tertiary">
          <Icon name="lock" className="text-[16px] shrink-0" />
          <span>For your safety, withdrawals to a new account wait {hoursText(holdHours)} after the change.</span>
        </p>
      )}
      <div className="grid grid-cols-3 gap-space-xs">
        {METHODS.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMethod(m.id)}
            aria-pressed={method === m.id}
            className={`rounded-lg p-space-xs flex flex-col items-center gap-1 transition-all ${method === m.id ? 'bg-surface-container-high ring-1 ring-primary/60' : 'bg-surface-container opacity-80'}`}
          >
            {isCrypto(m.id) ? (
              <span className="w-8 h-8 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
                <Icon name="currency_bitcoin" className="text-[18px]" />
              </span>
            ) : (
              <NetworkLogo network={m.id} className="w-8 h-8" />
            )}
            <span className="font-label-sm text-[10px] text-on-surface font-semibold text-center leading-tight">{m.name}</span>
            {!methodOn(m.id) && <span className="font-label-sm text-[9px] text-tertiary font-bold uppercase leading-none">Paused</span>}
          </button>
        ))}
      </div>
      {!methodOn(method) && (
        <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-tertiary">
          <Icon name="pause_circle" className="text-[16px] shrink-0" />
          <span>Withdrawals to {methodName(method)} are paused for now. You can still save it, or pick another method.</span>
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
          {method === 'usdt_trc20' ? 'USDT address (TRON TRC-20)' : method === 'usdt_bep20' ? 'USDT address (BNB Smart Chain BEP-20)' : 'Mobile money number'}
        </span>
        <input
          type={crypto ? 'text' : 'tel'}
          inputMode={crypto ? 'text' : 'tel'}
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder={method === 'usdt_trc20' ? 'T…' : method === 'usdt_bep20' ? '0x…' : '024 123 4567'}
          spellCheck={false}
          className={`h-12 rounded-lg bg-surface-container-lowest px-space-md shadow-inner outline-none text-on-surface placeholder:text-on-surface-variant/50 ${crypto ? 'font-body-sm text-body-sm font-mono' : 'font-label-lg text-label-lg'}`}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
          {crypto ? 'Your name' : 'Name on the mobile money account'}
        </span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          maxLength={60}
          className="h-12 rounded-lg bg-surface-container-lowest px-space-md shadow-inner outline-none font-label-lg text-label-lg text-on-surface"
        />
      </label>
      {crypto ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Paste the address from your own wallet, for USDT on {method === 'usdt_trc20' ? 'TRON (TRC-20)' : 'BNB Smart Chain (BEP-20)'} only.
          USDT sent to a wrong address or network can&apos;t be recovered.
        </p>
      ) : (
        <p className="font-body-sm text-body-sm text-on-surface-variant">The name must match the one registered with your network, or the payout may be delayed.</p>
      )}
      {error && <ErrorNote message={error} />}
      <button
        type="submit"
        disabled={busy}
        className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70"
      >
        {busy && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
        Save account
      </button>
      {canCancel && (
        <button type="button" onClick={onCancel} className="font-label-md text-label-md text-on-surface-variant">
          Keep the current account
        </button>
      )}
    </form>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-space-sm">
      <dt className="text-on-surface-variant">{label}</dt>
      <dd className={`text-right tabular-nums ${strong ? 'text-primary font-bold' : 'text-on-surface'}`}>{value}</dd>
    </div>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
      <Icon name="warning" className="text-[18px] shrink-0" />
      <span>{message}</span>
    </div>
  );
}
