'use client';

import Link from 'next/link';
import { Icon } from '@/components/icon';
import { SECTIONS } from './admin-sections';
import { Card, Field, INPUT, MethodBadge, useAdminHref } from './admin-ui';
import {
  chars,
  checkInt,
  checkNum,
  firstProblem,
  More,
  numOr,
  NumInput,
  obj,
  parse,
  Row,
  SettingCard,
  SettingsState,
  Switch,
  text,
  TextBox,
  useAdminSettings,
  useSettingForm,
  type FormSpec,
  type SettingsApi,
  type Values,
} from './settings-kit';
import { DAY_SHORT, EVERY_DAY, hourText, PAYOUT_METHODS, usdtPayoutText, WEEK_ORDER, withdrawPreview, type PayoutMethod } from './settings-withdraw';

type Rules = {
  paused: boolean;
  pause_message: string;
  max_pending: number;
  daily_count: number;
  daily_amount: number;
  cooldown_minutes: number;
  min_account_age_hours: number;
  deposit_wagering: number;
  payout_change_hold_hours: number;
  methods: Record<PayoutMethod, boolean>;
};

/** withdraw_rules with every key filled in: a missing key means "off", except 3 waiting requests. */
function rulesOf(values: Values): Rules {
  const r = obj(values.withdraw_rules);
  const m = obj(r.methods);
  return {
    paused: r.paused === true,
    pause_message: text(r.pause_message),
    max_pending: numOr(r.max_pending, 3),
    daily_count: numOr(r.daily_count, 0),
    daily_amount: numOr(r.daily_amount, 0),
    cooldown_minutes: numOr(r.cooldown_minutes, 0),
    min_account_age_hours: numOr(r.min_account_age_hours, 0),
    deposit_wagering: numOr(r.deposit_wagering, 0),
    payout_change_hold_hours: numOr(r.payout_change_hold_hours, 0),
    methods: Object.fromEntries(PAYOUT_METHODS.map((x) => [x.id, m[x.id] !== false])) as Record<PayoutMethod, boolean>,
  };
}

/** The whole withdraw_rules value with one card's fields changed (the other cards' fields stay as saved). */
const mergeRules = (values: Values, patch: Partial<Rules>): [string, unknown] => ['withdraw_rules', { ...obj(values.withdraw_rules), ...rulesOf(values), ...patch }];

// ---- Withdrawals on or paused, and each payout method -------------------------------------------

type PauseForm = { allowed: boolean; message: string; methods: Record<PayoutMethod, boolean> };

const PAUSE: FormSpec<PauseForm> = {
  keys: ['withdraw_rules'],
  read: (v) => {
    const r = rulesOf(v);
    return { allowed: !r.paused, message: r.pause_message, methods: r.methods };
  },
  write: (f, v) => [mergeRules(v, { paused: !f.allowed, pause_message: f.message.trim(), methods: f.methods })],
  check: (f) => (chars(f.message.trim()) > 200 ? 'Message: 200 characters at most.' : ''),
  confirm: (f, v) => {
    const r = rulesOf(v);
    if (!f.allowed && !r.paused) {
      return {
        title: 'Pause all withdrawals?',
        body: 'Players can’t ask for withdrawals and automatic USDT payouts wait until you turn withdrawals back on. Requests already waiting stay in the Withdrawals list.',
        confirmLabel: 'Pause withdrawals',
        danger: true,
      };
    }
    const stopped = PAYOUT_METHODS.filter((m) => r.methods[m.id] && !f.methods[m.id]).map((m) => m.name);
    if (stopped.length > 0) {
      return {
        title: `Stop withdrawals to ${stopped.join(', ')}?`,
        body: 'Players whose payout account uses it can’t ask for a withdrawal until you turn it back on.',
        confirmLabel: 'Stop them',
        danger: true,
      };
    }
    return null;
  },
};

// ---- Opening days and hours ---------------------------------------------------------------------

type HoursForm = { start: number; end: number; days: number[] };

const HOURS: FormSpec<HoursForm> = {
  keys: ['withdraw_hours'],
  read: (v) => {
    const h = obj(v.withdraw_hours);
    const days = Array.isArray(h.days) ? [...new Set(h.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))] : EVERY_DAY;
    return { start: numOr(h.start, 0), end: numOr(h.end, 24), days: [...days].sort((a, b) => a - b) };
  },
  write: (f, v) => [['withdraw_hours', { ...obj(v.withdraw_hours), start: f.start, end: f.end, days: [...f.days].sort((a, b) => a - b) }]],
  check: (f) => {
    if (f.days.length === 0) return 'Choose at least one day.';
    if (!(f.start >= 0 && f.start < f.end && f.end <= 24)) return 'Closing time must be after opening time.';
    return '';
  },
};

// ---- Amounts and fee ----------------------------------------------------------------------------

type AmountForm = { min: string; max: string; fee: string };

const AMOUNTS: FormSpec<AmountForm> = {
  keys: ['withdraw_limits'],
  read: (v) => {
    const l = obj(v.withdraw_limits);
    return { min: text(l.min), max: text(l.max), fee: text(Math.round(numOr(l.fee_rate, 0) * 10000) / 100) };
  },
  write: (f, v) => [['withdraw_limits', { ...obj(v.withdraw_limits), min: parse(f.min), max: parse(f.max), fee_rate: Math.round(parse(f.fee) * 100) / 10000 }]],
  check: (f) =>
    firstProblem(
      checkNum(f.min, 0, undefined, 'Smallest', true),
      checkNum(f.max, 0, undefined, 'Largest', true),
      parse(f.min) > parse(f.max) ? 'The smallest amount can’t be above the largest.' : '',
      checkNum(f.fee, 0, 50, 'Fee'),
    ),
};

// ---- Limits per player --------------------------------------------------------------------------

type LimitsForm = { maxPending: string; dailyCount: string; dailyAmount: string; cooldown: string };

const LIMITS: FormSpec<LimitsForm> = {
  keys: ['withdraw_rules'],
  read: (v) => {
    const r = rulesOf(v);
    return { maxPending: text(r.max_pending), dailyCount: text(r.daily_count), dailyAmount: text(r.daily_amount), cooldown: text(r.cooldown_minutes) };
  },
  write: (f, v) => [
    mergeRules(v, { max_pending: parse(f.maxPending), daily_count: parse(f.dailyCount), daily_amount: parse(f.dailyAmount), cooldown_minutes: parse(f.cooldown) }),
  ],
  check: (f) =>
    firstProblem(
      checkInt(f.maxPending, 1, 20, 'Waiting at a time'),
      checkInt(f.dailyCount, 0, 100, 'Requests a day'),
      checkNum(f.dailyAmount, 0, 100_000_000, 'Amount a day'),
      checkInt(f.cooldown, 0, 10080, 'Time between requests'),
    ),
};

// ---- Account checks and play-through ------------------------------------------------------------

type ChecksForm = { requiresDeposit: boolean; bonusWagering: string; depositWagering: string; accountAge: string; payoutHold: string };

const CHECKS: FormSpec<ChecksForm> = {
  keys: ['withdraw_requires_deposit', 'bonus_wagering', 'withdraw_rules'],
  read: (v) => {
    const r = rulesOf(v);
    return {
      requiresDeposit: v.withdraw_requires_deposit !== false,
      bonusWagering: text(numOr(v.bonus_wagering, 1)),
      depositWagering: text(r.deposit_wagering),
      accountAge: text(r.min_account_age_hours),
      payoutHold: text(r.payout_change_hold_hours),
    };
  },
  write: (f, v) => [
    ['withdraw_requires_deposit', f.requiresDeposit],
    ['bonus_wagering', parse(f.bonusWagering)],
    mergeRules(v, { deposit_wagering: parse(f.depositWagering), min_account_age_hours: parse(f.accountAge), payout_change_hold_hours: parse(f.payoutHold) }),
  ],
  check: (f) =>
    firstProblem(
      checkNum(f.bonusWagering, 0, 50, 'Bonus play-through'),
      checkNum(f.depositWagering, 0, 50, 'Deposit play-through'),
      checkInt(f.accountAge, 0, 8760, 'Account age'),
      checkInt(f.payoutHold, 0, 168, 'Payout account change'),
    ),
};

/** Everything that decides when and how much players can withdraw, with what players see. */
export function WithdrawRulesPanel() {
  const s = useAdminSettings(SECTIONS['withdraw-rules'].live);
  if (!s.values) return <SettingsState error={s.error} />;
  return <Forms api={{ values: s.values, remember: s.remember, reload: s.reload }} />;
}

function Forms({ api }: { api: SettingsApi }) {
  const adminHref = useAdminHref();
  const pause = useSettingForm(api, PAUSE);
  const hours = useSettingForm(api, HOURS);
  const amounts = useSettingForm(api, AMOUNTS);
  const limits = useSettingForm(api, LIMITS);
  const checks = useSettingForm(api, CHECKS);
  const zone = text(api.values.platform_timezone) || 'Africa/Accra';
  const rulesReady = pause.has('withdraw_rules');
  const unsaved = [pause, hours, amounts, limits, checks].some((f) => f.dirty);

  const preview = withdrawPreview({
    paused: !pause.form.allowed,
    pauseMessage: pause.form.message,
    methods: pause.form.methods,
    start: hours.form.start,
    end: hours.form.end,
    days: hours.form.days,
    min: parse(amounts.form.min),
    max: parse(amounts.form.max),
    feePercent: parse(amounts.form.fee),
    maxPending: parse(limits.form.maxPending),
    dailyCount: parse(limits.form.dailyCount),
    dailyAmount: parse(limits.form.dailyAmount),
    cooldownMinutes: parse(limits.form.cooldown),
    minAccountAgeHours: parse(checks.form.accountAge),
    payoutChangeHoldHours: parse(checks.form.payoutHold),
    requiresDeposit: checks.form.requiresDeposit,
    bonusWagering: parse(checks.form.bonusWagering),
    depositWagering: parse(checks.form.depositWagering),
  });

  const usdt = usdtPayoutText(api.values.crypto_auto, pause.form.methods);

  const toggleDay = (d: number) => hours.update((f) => ({ ...f, days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d].sort((a, b) => a - b) }));
  const sameDays = (a: number[], b: number[]) => a.length === b.length && a.every((d) => b.includes(d));

  return (
    <div className="flex flex-col gap-space-md lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
      {/* What players see, from the forms as they are now (saved or not). */}
      <Card className="lg:col-start-2 lg:row-start-1 lg:sticky lg:top-20">
        <div className="flex items-center justify-between gap-space-sm">
          <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">What players see now</h2>
          {unsaved && <span className="font-label-sm text-[11px] text-tertiary">Includes unsaved changes</span>}
        </div>
        <p className={`flex items-center gap-1.5 font-label-lg text-label-lg font-bold ${preview.open ? 'text-primary' : 'text-tertiary'}`}>
          <Icon name={preview.open ? 'check_circle' : 'pause_circle'} filled className="text-[20px]" />
          {preview.headline}
        </p>
        {preview.note && <p className="font-body-sm text-body-sm text-on-surface whitespace-pre-line break-words">{preview.note}</p>}
        {preview.open && preview.headline !== 'Open any time' && <p className="font-body-sm text-[11px] text-on-surface-variant -mt-1">Times are in {zone}.</p>}
        <ul className="flex flex-col gap-1.5">
          {preview.lines.map((line) => (
            <li key={line.text} className={`flex items-start gap-1.5 font-body-sm text-body-sm ${line.tone === 'warn' ? 'text-tertiary' : 'text-on-surface-variant'}`}>
              <Icon name={line.icon} className="text-[16px] shrink-0 mt-0.5" />
              <span className="min-w-0">{line.text}</span>
            </li>
          ))}
        </ul>
        {/* Set in Crypto wallets, shown here because it changes what players get and when. */}
        {preview.open && usdt && (
          <p className="flex items-start gap-1.5 border-t border-white/5 pt-space-xs font-body-sm text-body-sm text-on-surface-variant">
            <Icon name="currency_bitcoin" className="text-[16px] shrink-0 mt-0.5" />
            <span className="min-w-0">
              {usdt} ·{' '}
              <Link href={adminHref('?s=crypto')} className="text-secondary font-semibold underline underline-offset-2">
                change in Crypto wallets
              </Link>
            </span>
          </p>
        )}
      </Card>

      <div className="flex flex-col gap-space-md min-w-0 lg:col-start-1 lg:row-start-1">
        <SettingCard
          form={pause}
          icon="pause_circle"
          title="Withdrawals on or paused"
          help="Pausing stops new requests and the automatic USDT payouts for everyone at once."
        >
          <Switch
            label="Withdrawals allowed"
            hint={pause.form.allowed ? 'Players can ask for withdrawals.' : 'Paused: players see your message below.'}
            checked={pause.form.allowed}
            onChange={(v) => pause.set({ allowed: v })}
          />
          {!pause.form.allowed && (
            <Field label="Message while paused">
              <TextBox
                value={pause.form.message}
                onChange={(v) => pause.set({ message: v })}
                max={200}
                placeholder="Withdrawals are paused for a system update. Back by 6 PM."
              />
            </Field>
          )}
          <div className="flex flex-col gap-space-xs">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Payout methods</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-space-md gap-y-space-sm">
              {PAYOUT_METHODS.map((m) => (
                <Switch
                  key={m.id}
                  label={m.name}
                  icon={<MethodBadge method={m.id} size="w-7 h-7" />}
                  checked={pause.form.methods[m.id]}
                  onChange={(v) => pause.update((f) => ({ ...f, methods: { ...f.methods, [m.id]: v } }))}
                />
              ))}
            </div>
          </div>
        </SettingCard>

        <SettingCard form={hours} icon="schedule" title="Opening days and hours" help={`Players can ask for withdrawals only then. Times are in ${zone} (App & content).`}>
          <div className="flex flex-col gap-space-xs">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Days</span>
            <div className="flex flex-wrap gap-space-xs" role="group" aria-label="Opening days">
              {WEEK_ORDER.map((d) => {
                const on = hours.form.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleDay(d)}
                    className={`h-9 min-w-11 px-2.5 rounded-full font-label-md text-label-md font-semibold transition-all ${on ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface-variant'}`}
                  >
                    {DAY_SHORT[d]}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-x-space-md gap-y-1">
              {[
                { label: 'Every day', days: EVERY_DAY },
                { label: 'Mon–Fri', days: [1, 2, 3, 4, 5] },
                { label: 'Mon–Sat', days: [1, 2, 3, 4, 5, 6] },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  disabled={sameDays(hours.form.days, p.days)}
                  onClick={() => hours.set({ days: p.days })}
                  className="font-label-md text-label-md font-semibold text-secondary underline underline-offset-2 disabled:no-underline disabled:text-on-surface-variant/60"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <Row>
            <Field label="Opens at">
              <select value={hours.form.start} onChange={(e) => hours.set({ start: Number(e.target.value) })} className={INPUT}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {hourText(h)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Closes at" hint={hours.form.start === 0 && hours.form.end === 24 ? 'Open all day.' : undefined}>
              <select value={hours.form.end} onChange={(e) => hours.set({ end: Number(e.target.value) })} className={INPUT}>
                {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => (
                  <option key={h} value={h} disabled={h <= hours.form.start}>
                    {h === 24 ? '24:00 (midnight)' : hourText(h)}
                  </option>
                ))}
              </select>
            </Field>
          </Row>
        </SettingCard>

        <SettingCard form={amounts} icon="payments" title="Amounts and fee" help="For each request. The fee is taken from the amount the player asks for.">
          <Row three>
            <Field label="Smallest">
              <NumInput value={amounts.form.min} onChange={(v) => amounts.set({ min: v })} unit="GHS" />
            </Field>
            <Field label="Largest">
              <NumInput value={amounts.form.max} onChange={(v) => amounts.set({ max: v })} unit="GHS" />
            </Field>
            <Field label="Fee" hint="0 to 50.">
              <NumInput value={amounts.form.fee} onChange={(v) => amounts.set({ fee: v })} unit="%" />
            </Field>
          </Row>
        </SettingCard>

        <SettingCard form={limits} icon="hourglass_top" title="Limits per player" help="Counted in the platform’s day. 0 means no limit.">
          <Row>
            <Field label="Waiting at a time" hint="Requests not yet paid (1 to 20).">
              <NumInput value={limits.form.maxPending} onChange={(v) => limits.set({ maxPending: v })} step="1" disabled={!rulesReady} />
            </Field>
            <Field label="Time between requests" hint="Up to 10080 (a week).">
              <NumInput value={limits.form.cooldown} onChange={(v) => limits.set({ cooldown: v })} step="1" unit="min" disabled={!rulesReady} />
            </Field>
            <Field label="Requests a day" hint="Up to 100.">
              <NumInput value={limits.form.dailyCount} onChange={(v) => limits.set({ dailyCount: v })} step="1" disabled={!rulesReady} />
            </Field>
            <Field label="Amount a day">
              <NumInput value={limits.form.dailyAmount} onChange={(v) => limits.set({ dailyAmount: v })} unit="GHS" disabled={!rulesReady} />
            </Field>
          </Row>
        </SettingCard>

        <SettingCard form={checks} icon="verified_user" title="Deposit and play-through" help="What players must do before their money can leave.">
          <Switch
            label="Deposit before the first withdrawal"
            hint="Players need one credited deposit."
            checked={checks.form.requiresDeposit}
            onChange={(v) => checks.set({ requiresDeposit: v })}
          />
          <Row>
            <Field label="Bonus play-through" hint="Bonus money (check-ins, tasks, codes, referrals) is bet this many times first. 0 = off.">
              <NumInput value={checks.form.bonusWagering} onChange={(v) => checks.set({ bonusWagering: v })} unit="times" />
            </Field>
            <Field label="Deposit play-through" hint="Deposited money is bet this many times first. 0 = off.">
              <NumInput value={checks.form.depositWagering} onChange={(v) => checks.set({ depositWagering: v })} unit="times" disabled={!rulesReady} />
            </Field>
          </Row>
          <More label="New accounts and payout account changes">
            <Row>
              <Field label="Account age" hint="Hours after sign-up before the first withdrawal. 0 = off.">
                <NumInput value={checks.form.accountAge} onChange={(v) => checks.set({ accountAge: v })} step="1" unit="hours" disabled={!rulesReady} />
              </Field>
              <Field label="After a payout account change" hint="Hours to wait when a player who withdrew before switches account. Up to 168. 0 = off.">
                <NumInput value={checks.form.payoutHold} onChange={(v) => checks.set({ payoutHold: v })} step="1" unit="hours" disabled={!rulesReady} />
              </Field>
            </Row>
          </More>
        </SettingCard>
      </div>
    </div>
  );
}
