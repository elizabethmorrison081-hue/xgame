'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import type { LiveTopic } from '@/lib/live';
import { parseTime } from '@/lib/money';
import { BTN_PRIMARY, BTN_QUIET, Card, ErrorNote, INPUT, LiveSavedNote, Toggle, useConfirm, useLoad, type ConfirmOptions } from './admin-ui';
import { chars, stable } from './settings-rules';

// The pieces the settings screens are made of: loading admin_settings live, one form per card
// that saves only what changed, and the inputs. The checks are in settings-rules.ts.

export { chars, checkInt, checkNum, firstProblem, numOr, parse, stable } from './settings-rules';

export type SettingRow = { key: string; value: unknown; is_public: boolean; description: string | null; updated_at: string };

export type Values = Record<string, unknown>;

export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** Names of the settings, for error messages. */
export const SETTING_LABELS: Record<string, string> = {
  momo_accounts: 'MoMo accounts',
  deposit_methods: 'Deposit methods',
  deposit_limits: 'Deposit limits',
  momo_match: 'Auto-confirm',
  momo_senders: 'Trusted SMS senders',
  crypto_addresses: 'Crypto addresses',
  crypto_deposit_min_usd: 'Minimum crypto deposit',
  fx_ghs_per_usd: 'Exchange rate',
  withdraw_rules: 'Withdrawal rules',
  withdraw_limits: 'Withdrawal limits',
  withdraw_hours: 'Withdrawal hours',
  withdraw_requires_deposit: 'Deposit before withdrawing',
  bonus_wagering: 'Bonus wagering',
  check_in_rewards: 'Check-in rewards',
  referral_target: 'Friends needed',
  referral_bonus: 'Referral bonus',
  game_limits: 'Game settings',
  simulated_players: 'Simulated players',
  support_contacts: 'Support contacts',
  signup_status: 'Sign-ups',
  signup_max_per_ip_per_day: 'Sign-ups per network',
  signup_country_match: 'Phone country check',
  device_lock_mode: 'Accounts per device',
  admin_security: 'Admin sessions',
  owner_id: 'Owner',
  platform_timezone: 'Time zone',
  maintenance: 'Maintenance',
  announcement: 'Announcement',
  faq: 'FAQ',
};

// Private settings (the trusted senders, the owner, admin sessions...) signal settings_private.
const SETTINGS_LIVE: readonly LiveTopic[] = ['settings', 'settings_private'];

/**
 * admin_settings, reloaded live. Values this screen saved show at once, before the reload
 * brings them back; a newer change from elsewhere wins.
 */
export function useAdminSettings(live: readonly LiveTopic[] = SETTINGS_LIVE) {
  const { data, error, code, reload } = useLoad<SettingRow[]>('admin_settings', undefined, true, { live });
  const [mine, setMine] = useState<Record<string, { value: unknown; at: number }>>({});
  let values: Values | null = null;
  if (Array.isArray(data)) {
    values = {};
    for (const row of data) {
      const own = mine[row.key];
      values[row.key] = own && own.at > parseTime(row.updated_at) ? own.value : row.value;
    }
  }
  const remember = useCallback((key: string, value: unknown, updatedAt: unknown) => {
    setMine((m) => ({ ...m, [key]: { value, at: parseTime(updatedAt) } }));
  }, []);
  return { values, error, code, reload, remember };
}

export type SettingsApi = { values: Values; remember: (key: string, value: unknown, updatedAt: unknown) => void; reload: () => void };

export type FormSpec<F> = {
  /** The settings this card saves. */
  keys: string[];
  /** The form's starting values, from the saved settings. */
  read: (values: Values) => F;
  /** What to save. `values` are the latest saved settings, to merge a card's fields into a shared setting. */
  write: (form: F, values: Values) => [string, unknown][];
  /** What is wrong with the form ('' when it can be saved). Same limits as the server. */
  check?: (form: F) => string;
  /** A question to ask before saving, e.g. when the change stops something for players. */
  confirm?: (form: F, values: Values) => ConfirmOptions | null;
};

type Draft<F> = { form: F; start: string };

/**
 * One settings card's form. It follows the saved settings until the admin edits it; then it
 * keeps the edits, and says so when the same settings change on another device meanwhile.
 */
export function useSettingForm<F>(api: SettingsApi, spec: FormSpec<F>) {
  const { values } = api;
  const base = spec.read(values);
  const baseStamp = stable(base);
  const [draft, setDraft] = useState<Draft<F> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ask = useConfirm();

  // Edits that changed nothing don't hold the form: it keeps following the saved settings.
  const edited = draft !== null && stable(draft.form) !== draft.start;
  const form = edited ? draft.form : base;
  const dirty = edited && stable(draft.form) !== baseStamp;
  const conflict = dirty && draft.start !== baseStamp;
  const missing = spec.keys.filter((k) => !Object.hasOwn(values, k));
  const problem = dirty ? (spec.check?.(form) ?? '') : '';

  const update = (fn: (f: F) => F) => {
    setError('');
    setDraft((d) => (d && stable(d.form) !== d.start ? { ...d, form: fn(d.form) } : { form: fn(base), start: baseStamp }));
  };
  const set = (patch: Partial<F>) => update((f) => ({ ...f, ...patch }));
  const discard = () => {
    setDraft(null);
    setError('');
  };

  const save = async () => {
    if (!dirty || busy) return false;
    const wrong = spec.check?.(form) ?? '';
    if (wrong) {
      setError(wrong);
      return false;
    }
    const question = spec.confirm?.(form, values);
    if (question && !(await ask(question))) return false;
    const entries = spec.write(form, values).filter(([k, v]) => Object.hasOwn(values, k) && stable(v) !== stable(values[k]));
    if (entries.length === 0) {
      setDraft(null);
      return true;
    }
    setBusy(true);
    setError('');
    const done: Values = {};
    try {
      for (const [key, value] of entries) {
        let row: unknown;
        try {
          row = await rpc<unknown>('admin_update_setting', { p_key: key, p_value: value });
        } catch (err) {
          throw new Error(entries.length > 1 ? `${SETTING_LABELS[key] ?? key}: ${friendlyMessage(err)}` : friendlyMessage(err));
        }
        const r = obj(row);
        done[key] = Object.hasOwn(r, 'value') ? r.value : value;
        api.remember(key, done[key], r.updated_at);
      }
      setDraft(null);
      setSaved(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setSaved(false), 3000);
      api.reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : friendlyMessage(err));
      if (Object.keys(done).length > 0) {
        // What did save is not "someone else's change": the edits stay, without that warning.
        const start = stable(spec.read({ ...values, ...done }));
        setDraft((d) => d && { ...d, start });
        api.reload();
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    form,
    set,
    update,
    dirty,
    conflict,
    keys: spec.keys,
    missing,
    problem,
    busy,
    error,
    saved,
    save,
    discard,
    has: (key: string) => Object.hasOwn(values, key),
  };
}

export type SettingForm<F> = ReturnType<typeof useSettingForm<F>>;

/** An amber or muted line with an icon, e.g. "Changed on another device". */
export function Notice({ icon = 'info', tone = 'warn', children, action }: { icon?: IconName; tone?: 'warn' | 'muted'; children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="status"
      className={`flex items-start gap-space-xs rounded px-space-sm py-2 font-body-sm text-body-sm ${tone === 'warn' ? 'bg-tertiary-container/15 text-tertiary' : 'bg-surface-container-low text-on-surface-variant'}`}
    >
      <Icon name={icon} className="text-[18px] shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

/** A card's icon, title and one line of help. */
export function CardHead({ icon, title, help, aside }: { icon: IconName; title: string; help?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-start gap-space-sm">
      <span className="w-9 h-9 shrink-0 rounded-full bg-surface-container-high text-primary flex items-center justify-center">
        <Icon name={icon} className="text-[20px]" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">{title}</h2>
        {help && <p className="font-body-sm text-body-sm text-on-surface-variant">{help}</p>}
      </div>
      {aside && <div className="shrink-0">{aside}</div>}
    </div>
  );
}

/** A settings card: title, the fields, and Save / Undo with what happened. */
export function SettingCard<F>({
  form: f,
  icon,
  title,
  help,
  aside,
  saveLabel = 'Save',
  children,
}: {
  form: SettingForm<F>;
  icon: IconName;
  title: string;
  help?: ReactNode;
  aside?: ReactNode;
  saveLabel?: string;
  children: ReactNode;
}) {
  // None of its settings exist yet (the database update is not installed): nothing to save.
  const nothingSaves = f.keys.length > 0 && f.missing.length === f.keys.length;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void f.save();
      }}
    >
      <Card className="gap-space-md">
        <CardHead icon={icon} title={title} help={help} aside={aside} />
        {f.missing.length > 0 && (
          <Notice icon="construction">
            {nothingSaves ? 'This needs the latest database update. It shows the defaults and can be saved once the update is installed.' : `Needs the latest database update: ${f.missing.map((k) => SETTING_LABELS[k] ?? k).join(', ')}. Those parts show their defaults and are not saved yet.`}
          </Notice>
        )}
        {f.conflict && (
          <Notice
            icon="sync"
            action={
              <button type="button" onClick={f.discard} className="shrink-0 font-label-md text-label-md font-bold underline underline-offset-2">
                Reload
              </button>
            }
          >
            Changed on another device. Reload to see it, or save to replace it with yours.
          </Notice>
        )}
        <fieldset disabled={nothingSaves} className="min-w-0 flex flex-col gap-space-md">
          {children}
        </fieldset>
        {f.problem && (
          <p role="alert" className="flex items-start gap-1.5 font-body-sm text-body-sm text-error">
            <Icon name="warning" className="text-[16px] shrink-0 mt-px" />
            {f.problem}
          </p>
        )}
        <ErrorNote message={f.problem ? '' : f.error} />
        <div className="flex flex-wrap items-center gap-space-sm">
          <button type="submit" disabled={!f.dirty || f.busy || Boolean(f.problem) || nothingSaves} className={BTN_PRIMARY}>
            {f.busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            {saveLabel}
          </button>
          {f.dirty && !f.busy && (
            <button type="button" onClick={f.discard} className={BTN_QUIET}>
              Undo
            </button>
          )}
          <LiveSavedNote show={f.saved && !f.dirty} />
        </div>
      </Card>
    </form>
  );
}

/** A number box with its unit (GHS, hours, min, %) inside on the right. */
export function NumInput({
  value,
  onChange,
  unit,
  step = 'any',
  label,
  placeholder,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  unit?: string;
  step?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const pad = !unit ? '' : unit.length <= 3 ? ' pr-12' : ' pr-16';
  return (
    <span className="relative block min-w-0">
      <input
        type="number"
        inputMode={step === '1' ? 'numeric' : 'decimal'}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        placeholder={placeholder}
        disabled={disabled}
        className={`${INPUT} tabular-nums disabled:opacity-50${pad}`}
      />
      {unit && (
        <span aria-hidden="true" className="pointer-events-none absolute right-space-md top-1/2 -translate-y-1/2 font-label-sm text-label-sm text-on-surface-variant">
          {unit}
        </span>
      )}
    </span>
  );
}

/** A plain number box (kept for the screens that already use it). */
export function Num({ value, onChange, step = 'any', label }: { value: string; onChange: (v: string) => void; step?: string; label?: string }) {
  return <input type="number" inputMode="decimal" step={step} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={INPUT} />;
}

export function Text({
  value,
  onChange,
  placeholder,
  mono,
  label,
  disabled,
  maxLength,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  label?: string;
  disabled?: boolean;
  maxLength?: number;
}) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      maxLength={maxLength}
      spellCheck={false}
      className={`${INPUT} disabled:opacity-50${mono ? ' font-mono' : ''}`}
    />
  );
}

/** A text area with a "12/200" count that turns red past the limit. */
export function TextBox({
  value,
  onChange,
  max,
  rows = 2,
  placeholder,
  label,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  max: number;
  rows?: number;
  placeholder?: string;
  label?: string;
  disabled?: boolean;
}) {
  const n = chars(value);
  return (
    <span className="flex flex-col gap-0.5 min-w-0">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        className="w-full min-w-0 rounded-lg bg-surface-container-lowest px-space-md py-2 font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50 focus:ring-1 focus:ring-primary/60 resize-y disabled:opacity-50"
      />
      <span className={`self-end font-label-sm text-[11px] tabular-nums ${n > max ? 'text-error font-bold' : 'text-on-surface-variant/70'}`}>
        {n}/{max}
      </span>
    </span>
  );
}

/** A label (and a line of help) with a switch on the right. */
export function Switch({
  label,
  hint,
  checked,
  onChange,
  disabled,
  icon,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-space-sm min-w-0">
      <span className="min-w-0 flex items-center gap-space-xs">
        {icon}
        <span className="min-w-0">
          <span className="block font-label-md text-label-md text-on-surface">{label}</span>
          {hint && <span className="block font-body-sm text-[11px] leading-snug text-on-surface-variant">{hint}</span>}
        </span>
      </span>
      <Toggle checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </div>
  );
}

/** A few choices side by side; the chosen one is Ice. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string; icon?: IconName }[];
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-space-xs">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`h-9 px-3 rounded-full flex items-center gap-1 font-label-md text-label-md font-semibold transition-all ${value === o.id ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface-variant'}`}
        >
          {o.icon && <Icon name={o.icon} className="text-[16px]" />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A label above a group of buttons (Field is a <label>, which would press the first button). */
export function FieldGroup({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{label}</span>
      {children}
      {hint && <span className="font-body-sm text-[11px] leading-snug text-on-surface-variant/80">{hint}</span>}
    </div>
  );
}

/** Rarely used fields, folded away under one line. */
export function More({ label = 'More', children, onToggle }: { label?: string; children: ReactNode; onToggle?: (open: boolean) => void }) {
  return (
    <details className="group rounded-lg bg-surface-container-low" onToggle={onToggle ? (e) => onToggle(e.currentTarget.open) : undefined}>
      <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none h-10 px-space-sm flex items-center justify-between gap-space-sm font-label-md text-label-md font-semibold text-on-surface-variant">
        {label}
        <Icon name="expand_more" className="text-[20px] transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-space-md px-space-sm pb-space-sm pt-1">{children}</div>
    </details>
  );
}

/** Two (or three on wider screens) fields side by side. */
export function Row({ children, three = false }: { children: ReactNode; three?: boolean }) {
  return <div className={`grid grid-cols-1 min-[360px]:grid-cols-2 gap-space-sm${three ? ' sm:grid-cols-3' : ''}`}>{children}</div>;
}

/** Loading / error states shared by the settings screens. */
export function SettingsState({ error, rows = 3 }: { error: string; rows?: number }) {
  if (error) return <ErrorNote message={error} />;
  return (
    <div className="flex flex-col gap-space-sm">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-40 rounded-lg bg-surface-container animate-pulse" />
      ))}
    </div>
  );
}
