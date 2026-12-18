import type { IconName } from '@/components/icon-names';

// Words for the withdrawal rules, for the admin's "What players see now" preview.

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday first, the way people read a week. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** "every day", "Mon–Fri", "Fri–Sun", "Sat, Sun", "Mon, Wed, Fri" (0 = Sunday). */
export function daysText(days: number[]) {
  const open = new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  if (open.size === 0) return 'no day';
  if (open.size >= 7) return 'every day';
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
    .map((run) => (run.length >= 3 ? `${DAY_SHORT[run[0]]}–${DAY_SHORT[run[run.length - 1]]}` : run.map((d) => DAY_SHORT[d]).join(', ')))
    .join(', ');
}

/** "08:00", "24:00". */
export const hourText = (h: number) => `${String(Math.max(0, Math.min(24, h))).padStart(2, '0')}:00`;

/** "45 min", "2 h", "1 h 30 min", "3 days". */
export function minutesText(m: number) {
  if (m < 60) return `${m} min`;
  if (m % 1440 === 0) return m === 1440 ? '1 day' : `${m / 1440} days`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/** "12 hours", "2 days", "36 hours". */
export function hoursText(h: number) {
  if (h >= 48 && h % 24 === 0) return `${h / 24} days`;
  return h === 1 ? '1 hour' : `${h} hours`;
}

/** "1,500 GHS", "2.50 GHS". */
export function ghsText(n: number) {
  const whole = Number.isInteger(n);
  return `${n.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })} GHS`;
}

/** "1×", "1.5×". */
export const timesText = (n: number) => `${Number.isInteger(n) ? n : Math.round(n * 100) / 100}×`;

export const PAYOUT_METHODS = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
  { id: 'usdt_trc20', name: 'USDT TRC-20' },
  { id: 'usdt_bep20', name: 'USDT BEP-20' },
] as const;

export type PayoutMethod = (typeof PAYOUT_METHODS)[number]['id'];

export type WithdrawPreviewInput = {
  paused: boolean;
  pauseMessage: string;
  methods: Record<PayoutMethod, boolean>;
  start: number;
  end: number;
  days: number[];
  min: number;
  max: number;
  /** Percent, e.g. 2 for 2 %. */
  feePercent: number;
  maxPending: number;
  dailyCount: number;
  dailyAmount: number;
  cooldownMinutes: number;
  minAccountAgeHours: number;
  payoutChangeHoldHours: number;
  requiresDeposit: boolean;
  bonusWagering: number;
  depositWagering: number;
};

export type PreviewLine = { icon: IconName; text: string; tone?: 'warn' };

const USDT_NETWORKS = [
  { id: 'TRC20', method: 'usdt_trc20', name: 'TRON' },
  { id: 'BEP20', method: 'usdt_bep20', name: 'BNB Chain' },
] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * "USDT payouts: fee 2 USDT on TRON, 0.1 USDT on BNB Chain, sent at 16:00" from the crypto_auto
 * setting, for the USDT payout methods that are on; null when both are off.
 */
export function usdtPayoutText(cryptoAuto: unknown, methods: Partial<Record<PayoutMethod, boolean>>): string | null {
  const auto = isObj(cryptoAuto) ? cryptoAuto : {};
  const fees = isObj(auto.network_fee) ? auto.network_fee : {};
  const networks = isObj(auto.networks) ? auto.networks : {};
  const shown = USDT_NETWORKS.filter((n) => methods[n.method] !== false);
  if (shown.length === 0) return null;
  // The same defaults as the server: no fee, payouts at 16:00.
  const fee = (id: string) => {
    const v = Number(fees[id]);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  };
  const hour = Number.isInteger(auto.payout_hour) && (auto.payout_hour as number) >= 0 && (auto.payout_hour as number) <= 23 ? (auto.payout_hour as number) : 16;
  const feeText = shown.map((n) => `${fee(n.id)} USDT on ${n.name}`).join(', ');
  const automatic = shown.filter((n) => networks[n.id] === true);
  const byHand = shown.filter((n) => networks[n.id] !== true);
  const when =
    byHand.length === 0
      ? `sent at ${hourText(hour)}`
      : automatic.length === 0
        ? 'sent by hand (automatic payouts are off)'
        : `sent at ${hourText(hour)} on ${automatic.map((n) => n.name).join(', ')}, by hand on ${byHand.map((n) => n.name).join(', ')}`;
  return `USDT payouts: fee ${feeText}, ${when}`;
}

/** What a player is told about withdrawing with these rules: a headline and one line per rule. */
export function withdrawPreview(p: WithdrawPreviewInput): { open: boolean; headline: string; note: string; lines: PreviewLine[] } {
  const ok = (n: number) => Number.isFinite(n);
  const lines: PreviewLine[] = [];
  const allDay = p.start <= 0 && p.end >= 24;
  const everyDay = new Set(p.days).size >= 7;

  const on = PAYOUT_METHODS.filter((m) => p.methods[m.id] !== false);
  const off = PAYOUT_METHODS.filter((m) => p.methods[m.id] === false);
  if (p.paused) {
    return {
      open: false,
      headline: 'Withdrawals are paused',
      note: p.pauseMessage.trim() || 'Withdrawals are paused for now. Please check back later.',
      lines: [{ icon: 'pause_circle', text: 'No one can ask for a withdrawal. Automatic USDT payouts wait too.', tone: 'warn' }],
    };
  }
  if (on.length === 0) {
    return {
      open: false,
      headline: 'Every payout method is off',
      note: 'Players can save a payout account, but no request goes through.',
      lines: [{ icon: 'block', text: 'Turn on at least one payout method.', tone: 'warn' }],
    };
  }

  const headline =
    allDay && everyDay
      ? 'Open any time'
      : `Open ${daysText(p.days)}${allDay ? ', all day' : `, ${hourText(p.start)}–${hourText(p.end)}`}`;

  if (ok(p.min) && ok(p.max)) {
    const fee = ok(p.feePercent) && p.feePercent > 0 ? `, fee ${Math.round(p.feePercent * 100) / 100}%` : ', no fee';
    lines.push({ icon: 'payments', text: `${ghsText(p.min)} to ${ghsText(p.max)} a request${fee}` });
  }
  if (ok(p.maxPending)) lines.push({ icon: 'hourglass_top', text: `Up to ${p.maxPending} waiting at a time` });
  const perDay: string[] = [];
  if (ok(p.dailyCount) && p.dailyCount > 0) perDay.push(p.dailyCount === 1 ? '1 request' : `${p.dailyCount} requests`);
  if (ok(p.dailyAmount) && p.dailyAmount > 0) perDay.push(`up to ${ghsText(p.dailyAmount)}`);
  lines.push({ icon: 'calendar_month', text: perDay.length ? `A day: ${perDay.join(', ')}` : 'No daily limit' });
  if (ok(p.cooldownMinutes) && p.cooldownMinutes > 0) lines.push({ icon: 'timer', text: `${minutesText(p.cooldownMinutes)} between requests` });
  if (ok(p.minAccountAgeHours) && p.minAccountAgeHours > 0) lines.push({ icon: 'person', text: `Accounts can withdraw ${hoursText(p.minAccountAgeHours)} after sign-up` });
  if (ok(p.payoutChangeHoldHours) && p.payoutChangeHoldHours > 0) {
    lines.push({ icon: 'lock', text: `A changed payout account waits ${hoursText(p.payoutChangeHoldHours)}` });
  }
  if (p.requiresDeposit) lines.push({ icon: 'add_card', text: 'A deposit is needed before the first withdrawal' });
  if (ok(p.bonusWagering) && p.bonusWagering > 0) lines.push({ icon: 'redeem', text: `Bonus money must be bet ${timesText(p.bonusWagering)} first` });
  if (ok(p.depositWagering) && p.depositWagering > 0) lines.push({ icon: 'casino', text: `Deposits must be bet ${timesText(p.depositWagering)} first` });
  if (off.length > 0) lines.push({ icon: 'block', text: `Paused: ${off.map((m) => m.name).join(', ')}`, tone: 'warn' });

  return { open: true, headline, note: '', lines };
}
