'use client';

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { NetworkLogo } from '@/components/payments/network-logo';
import { rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { useLive, useLiveStatus, type LiveTopic } from '@/lib/live';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { countryName, flagEmoji } from '@/lib/phone';

// Small pieces shared by the admin screens.

/** "🇬🇭 Ghana" for a country code, or null. */
export function place(code: string | null | undefined) {
  return code && /^[A-Z]{2}$/.test(code) ? `${flagEmoji(code)} ${countryName(code)}` : null;
}

export const METHOD_NAMES: Record<string, string> = {
  mtn: 'MTN MoMo',
  telecel: 'Telecel Cash',
  at: 'AT Money',
  crypto: 'Crypto',
  usdt_trc20: 'USDT TRC-20',
  usdt_bep20: 'USDT BEP-20',
};

export const ghs = (value: unknown) => `${formatMoney(num(value))} GHS`;
export const ago = (value: unknown) => timeAgo(parseTime(value));

/** "3 Nov, 14:05" in the admin's own time zone. */
export function when(value: unknown) {
  const t = parseTime(value);
  if (!Number.isFinite(t)) return '—';
  return new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export type PersonRef = { id: string; name: string; phone: string };

export const BTN_PRIMARY =
  'h-10 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5';
export const BTN_QUIET =
  'h-10 px-space-md rounded-full bg-surface-container-highest text-on-surface font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5';
export const BTN_DANGER =
  'h-10 px-space-md rounded-full bg-surface-container-highest text-error font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5';
export const INPUT =
  'h-10 w-full min-w-0 rounded-full bg-surface-container-lowest px-space-md font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50 focus:ring-1 focus:ring-primary/60';

/** Runs admin actions one at a time, remembering which one is busy and the last error. */
export function useAction(onDone?: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const run = useCallback(
    async <T,>(id: string, fn: string, args: Record<string, unknown>): Promise<T | null> => {
      setBusy(id);
      setError('');
      try {
        const result = await rpc<T>(fn, args);
        onDone?.();
        return result;
      } catch (err) {
        setError(friendlyMessage(err));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [onDone],
  );
  return { busy, error, setError, run };
}

const NO_TOPICS: readonly LiveTopic[] = [];

/**
 * Calls database function `fn` with `args`, again whenever the args change or `reload()` is
 * called. Data loaded for other args is not shown. With `live`, it also loads again when one of
 * those topics changes on the server (at most every `debounceMs`, default 400), and every
 * `pollMs` (default a minute) in case a signal was missed.
 */
export function useLoad<T>(
  fn: string,
  args: Record<string, unknown> = {},
  enabled = true,
  opts: { live?: readonly LiveTopic[]; pollMs?: number; debounceMs?: number } = {},
) {
  const key = JSON.stringify([fn, args]);
  const [state, setState] = useState<{ key: string; data: T | null; error: string; code: string | null }>({
    key: '',
    data: null,
    error: '',
    code: null,
  });
  const [version, setVersion] = useState(0);
  // Loads can overlap when a live topic is busy. Each answer shows unless the answer to a later
  // load already did, so the screen keeps up even when loads are slower than the changes.
  const sent = useRef(0);
  const shown = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const run = ++sent.current;
    const [name, params] = JSON.parse(key) as [string, Record<string, unknown>];
    rpc<T>(name, params).then(
      (data) => {
        if (run < shown.current) return;
        shown.current = run;
        setState({ key, data, error: '', code: null });
      },
      (err: unknown) => {
        if (run < shown.current) return;
        shown.current = run;
        setState((s) => ({ ...s, error: friendlyMessage(err), code: errorCode(err) }));
      },
    );
  }, [key, version, enabled]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const live = opts.live ?? NO_TOPICS;
  useLive(
    live,
    () => {
      if (enabled) reload();
    },
    opts.debounceMs,
  );
  const pollMs = opts.pollMs ?? (live.length > 0 ? 60_000 : 0);
  useEffect(() => {
    if (!enabled || !(pollMs > 0)) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, pollMs);
    return () => clearInterval(id);
  }, [enabled, pollMs, reload]);

  return { data: state.key === key ? state.data : null, error: state.error, code: state.code, reload };
}

/** Calls `reload` every `ms` while the screen is visible. */
export function usePoll(reload: () => void, ms = 15_000) {
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, ms);
    return () => clearInterval(id);
  }, [reload, ms]);
}

/** The network's logo for mobile money, a coin for crypto. */
export function MethodBadge({ method, size = 'w-9 h-9' }: { method: string; size?: string }) {
  if (method === 'crypto' || method === 'usdt_trc20' || method === 'usdt_bep20') {
    return (
      <span className={`${size} shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center`}>
        <Icon name="currency_bitcoin" className="text-[20px]" />
      </span>
    );
  }
  return <NetworkLogo network={method} className={size} />;
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg bg-surface-container p-space-md flex flex-col gap-space-sm ${className}`}>{children}</div>;
}

export function Detail({ label, value, mono, children }: { label: string; value?: ReactNode; mono?: boolean; children?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-space-sm font-body-sm text-body-sm">
      <span className="text-on-surface-variant shrink-0">{label}</span>
      <span className={`text-on-surface text-right break-all${mono ? ' font-mono' : ''}`}>{value ?? children}</span>
    </div>
  );
}

export function Empty({ text, icon = 'task_alt' }: { text: string; icon?: IconName }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center">
      <Icon name={icon} className="text-[30px] text-primary" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
      <Icon name="warning" className="text-[18px] shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function Loading({ rows = 2 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-space-sm">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-32 rounded-lg bg-surface-container animate-pulse" />
      ))}
    </div>
  );
}

/** A small figure: a label, the value and an optional line under it. */
export function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'warn' | 'bad' }) {
  const ring = tone === 'bad' ? ' ring-1 ring-error/60' : tone === 'warn' ? ' ring-1 ring-tertiary/60' : '';
  return (
    <div className={`rounded-lg bg-surface-container-high px-space-sm py-2 flex flex-col min-w-0${ring}`}>
      <span className="font-label-sm text-[11px] text-on-surface-variant uppercase tracking-wider truncate">{label}</span>
      <span className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums truncate">{value}</span>
      {sub && <span className="font-body-sm text-[11px] text-on-surface-variant truncate">{sub}</span>}
    </div>
  );
}

export function Chip({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'good' | 'warn' | 'bad' }) {
  const tones = {
    muted: 'bg-surface-container-highest text-on-surface-variant',
    good: 'bg-primary/15 text-primary',
    warn: 'bg-tertiary-container/25 text-tertiary',
    bad: 'bg-error-container/40 text-error',
  };
  return <span className={`px-2 py-0.5 rounded-full font-label-sm text-label-sm font-semibold whitespace-nowrap ${tones[tone]}`}>{children}</span>;
}

/** A row of filter buttons. */
export function Filters<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string; count?: number }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex gap-space-xs overflow-x-auto [scrollbar-width:none] -mx-space-md px-space-md">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          aria-pressed={value === o.id}
          className={`shrink-0 h-8 px-3 rounded-full font-label-md text-label-md font-semibold transition-all ${value === o.id ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container text-on-surface-variant'}`}
        >
          {o.label}
          {o.count ? ` (${o.count})` : ''}
        </button>
      ))}
    </div>
  );
}

/** Search field that reports what was typed after a short pause. */
export function SearchBox({ placeholder, onSearch }: { placeholder: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState('');
  useEffect(() => {
    const id = setTimeout(() => onSearch(text.trim()), 350);
    return () => clearTimeout(id);
  }, [text, onSearch]);
  return (
    <label className="flex items-center gap-2 h-10 rounded-full bg-surface-container-lowest px-space-md">
      <Icon name="search" className="text-[18px] text-on-surface-variant" />
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-transparent outline-none font-body-sm text-body-sm text-on-surface placeholder:text-on-surface-variant/50"
      />
    </label>
  );
}

/** A player's name and number that opens their page. */
export function PlayerLink({ person, onOpen }: { person: PersonRef | null; onOpen: (id: string) => void }) {
  if (!person) return <span className="text-on-surface-variant">—</span>;
  return (
    <button type="button" onClick={() => onOpen(person.id)} className="flex flex-col items-start min-w-0 text-left">
      <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate max-w-full underline decoration-white/20 underline-offset-2">
        {person.name}
      </span>
      <span className="font-body-sm text-body-sm text-on-surface-variant">{person.phone}</span>
    </button>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="shrink-0 h-7 px-2.5 rounded-full bg-surface-container-highest text-secondary font-label-sm text-label-sm font-bold flex items-center gap-1"
    >
      <Icon name={done ? 'check' : 'content_copy'} className="text-[14px]" />
      {done ? 'Copied' : label}
    </button>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 shrink-0 rounded-full transition-colors disabled:opacity-50 ${checked ? 'bg-primary' : 'bg-surface-container-highest'}`}
    >
      <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  );
}

/** Label above an input. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{label}</span>
      {children}
      {hint && <span className="font-body-sm text-[11px] leading-snug text-on-surface-variant/80">{hint}</span>}
    </label>
  );
}

/** Amber count of things waiting (99+ above 99); nothing when there are none. */
export function CountBadge({ n, className = '' }: { n: number; className?: string }) {
  if (!(n > 0)) return null;
  return (
    <span
      className={`min-w-5 h-5 px-1.5 shrink-0 rounded-full bg-tertiary text-on-tertiary font-label-sm text-[11px] font-bold tabular-nums flex items-center justify-center ${className}`}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}

/** Whether live updates are coming in: a dot and a word, or the dot alone when `compact`. */
export function LivePill({ compact = false }: { compact?: boolean }) {
  const status = useLiveStatus();
  const label = status === 'live' ? 'Live' : status === 'offline' ? 'Reconnecting…' : 'Connecting…';
  const hint =
    status === 'live'
      ? 'Changes show up here as they happen.'
      : 'Live updates are paused for a moment. The page still refreshes every minute.';
  const dot = (
    <span
      aria-hidden="true"
      className={`w-2 h-2 shrink-0 rounded-full ${status === 'live' ? 'bg-primary' : status === 'offline' ? 'bg-tertiary motion-safe:animate-pulse' : 'bg-outline motion-safe:animate-pulse'}`}
    />
  );
  if (compact) {
    return (
      <span title={`${label}. ${hint}`} className="w-8 h-8 shrink-0 flex items-center justify-center">
        {dot}
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  const tone =
    status === 'live' ? 'bg-primary/10 text-primary' : status === 'offline' ? 'bg-tertiary/15 text-tertiary' : 'bg-surface-container-high text-on-surface-variant';
  return (
    <span title={hint} className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full font-label-md text-label-md font-semibold whitespace-nowrap ${tone}`}>
      {dot}
      {label}
    </span>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** onKeyDown for a dialog: Tab and Shift+Tab go round inside it instead of leaving it. */
export function keepFocusInside(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !e.currentTarget.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export type ConfirmOptions = {
  title: string;
  body?: ReactNode;
  /** The confirm button's words (default "Confirm"). */
  confirmLabel?: string;
  /** Red confirm button, for actions that are hard to undo or stop something for players. */
  danger?: boolean;
  /** The admin types this word before the confirm button works. */
  requireText?: string;
};

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/** The text of a dialog body, for the browser's own confirm box. */
function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainText).join('');
  return '';
}

/** Outside ConfirmProvider: the browser's own confirm (or prompt, to type the word). */
const browserConfirm: ConfirmFn = async (opts) => {
  if (typeof window === 'undefined') return false;
  const message = [opts.title, plainText(opts.body)].filter(Boolean).join('\n\n');
  if (opts.requireText) {
    const typed = window.prompt(`${message}\n\nType ${opts.requireText} to confirm.`);
    return typed?.trim().toUpperCase() === opts.requireText.toUpperCase();
  }
  return window.confirm(message);
};

/**
 * Asks before a dangerous action: `if (!(await confirm({ title: 'Suspend Ama?', danger: true }))) return;`.
 * Shows the styled dialog inside AdminShell, the browser's confirm box anywhere else.
 */
export function useConfirm(): ConfirmFn {
  return use(ConfirmContext) ?? browserConfirm;
}

const AdminBaseContext = createContext('');

/** The dashboard's secret address, from the server (Admin is never at /admin). */
export function AdminBaseProvider({ base, children }: { base: string; children: ReactNode }) {
  return <AdminBaseContext value={base}>{children}</AdminBaseContext>;
}

/** A link inside Admin: `href('?s=games')` is the Games section at the secret address. */
export function useAdminHref() {
  const base = use(AdminBaseContext);
  return useCallback((query = '') => `${base}${query}`, [base]);
}

/** True for a support admin: they see money but can't approve, decline or change it (the database refuses them too). */
export function useMoneyLocked() {
  return useApp().profile?.admin_level === 'support';
}

/** Turns off every button and field inside it for a support admin. */
export function MoneyLock({ children, className = '' }: { children: ReactNode; className?: string }) {
  const locked = useMoneyLocked();
  return (
    <fieldset disabled={locked} className={`min-w-0 ${className}`}>
      {children}
    </fieldset>
  );
}

/** At the top of a money screen, for a support admin. */
export function ViewOnlyNote() {
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-tertiary/30 bg-tertiary/10 px-space-md py-space-sm font-body-sm text-body-sm text-on-surface">
      <Icon name="visibility" className="text-[18px] shrink-0 text-tertiary" />
      <span>
        <b className="font-semibold">View only.</b> Support admins can see money here but can&apos;t approve, decline or change it.
      </span>
    </p>
  );
}

/** Shows the dialogs asked for with useConfirm. AdminShell renders it around the admin screens. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<{ id: number; opts: ConfirmOptions; opener: HTMLElement | null } | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const count = useRef(0);

  const confirm = useCallback<ConfirmFn>(
    (opts) =>
      new Promise<boolean>((resolve) => {
        // A new question replaces one still open.
        resolver.current?.(false);
        resolver.current = resolve;
        const id = ++count.current;
        // Focus goes back to the button that asked, once the dialog closes.
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setRequest((current) => ({ id, opts, opener: current?.opener ?? opener }));
      }),
    [],
  );

  const answer = useCallback((ok: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setRequest(null);
    resolve?.(ok);
  }, []);

  return (
    <ConfirmContext value={confirm}>
      {/* Everything behind the dialog is out of reach while it is open. */}
      <div inert={request !== null}>{children}</div>
      {request && <ConfirmDialog key={request.id} opts={request.opts} opener={request.opener} onAnswer={answer} />}
    </ConfirmContext>
  );
}

const BTN_DESTRUCTIVE =
  'h-10 px-space-md rounded-full bg-error text-on-error font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5';

function ConfirmDialog({
  opts,
  opener,
  onAnswer,
}: {
  opts: ConfirmOptions;
  opener: HTMLElement | null;
  onAnswer: (ok: boolean) => void;
}) {
  const { title, body, confirmLabel = 'Confirm', danger = false, requireText } = opts;
  const [typed, setTyped] = useState('');
  const titleId = useId();
  const bodyId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ready = !requireText || typed.trim().toUpperCase() === requireText.toUpperCase();
  const typing = Boolean(requireText);

  useEffect(() => {
    (typing ? inputRef.current : confirmRef.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAnswer(false);
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      // By now the page behind is no longer inert, so the opener can take focus again.
      if (opener?.isConnected) opener.focus();
    };
  }, [onAnswer, typing, opener]);

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-space-md pb-[calc(env(safe-area-inset-bottom,0px)_+_0.75rem)]">
      <div aria-hidden="true" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => onAnswer(false)} />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={body ? bodyId : undefined}
        onKeyDown={keepFocusInside}
        className="relative w-full max-w-sm max-h-[85vh] overflow-y-auto rounded-lg bg-surface-container-high p-space-lg flex flex-col gap-space-md shadow-[0_8px_40px_rgba(0,0,0,0.6)]"
      >
        <div className="flex items-start gap-space-sm">
          <span
            className={`w-10 h-10 shrink-0 rounded-full flex items-center justify-center ${danger ? 'bg-error-container/40 text-error' : 'bg-tertiary/15 text-tertiary'}`}
          >
            <Icon name="warning" className="text-[22px]" />
          </span>
          <div className="min-w-0 flex flex-col gap-1 pt-1">
            <h2 id={titleId} className="font-headline-md text-headline-md text-on-surface">
              {title}
            </h2>
            {body && (
              <div id={bodyId} className="font-body-md text-body-md text-on-surface-variant break-words">
                {body}
              </div>
            )}
          </div>
        </div>
        {requireText && (
          <Field label={`Type ${requireText} to confirm`}>
            <input
              ref={inputRef}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ready) onAnswer(true);
              }}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className={INPUT}
            />
          </Field>
        )}
        <div className="flex flex-wrap justify-end gap-space-sm">
          <button type="button" onClick={() => onAnswer(false)} className={BTN_QUIET}>
            Cancel
          </button>
          <button ref={confirmRef} type="button" disabled={!ready} onClick={() => onAnswer(true)} className={danger ? BTN_DESTRUCTIVE : BTN_PRIMARY}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Shown instead of an admin screen when the admin's session is too old for admin work. */
export function ReauthNotice() {
  const { signOut } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-sm text-center">
      <span className="w-14 h-14 rounded-full bg-tertiary/15 text-tertiary flex items-center justify-center">
        <Icon name="lock_reset" className="text-[30px]" />
      </span>
      <h2 className="font-headline-md text-headline-md text-on-surface">For your safety, log in again</h2>
      <p className="font-body-md text-body-md text-on-surface-variant max-w-sm">
        Your admin session has been open for a long time. Log in again to keep using Admin.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          // Back to this same admin page after logging in.
          void signOut(`${window.location.pathname}${window.location.search}`);
        }}
        className={BTN_PRIMARY}
      >
        <Icon name="login" className="text-[18px]" />
        Log in again
      </button>
    </div>
  );
}

/** "Saved · live for players now", for a moment after a save. */
export function LiveSavedNote({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p role="status" className="flex items-center gap-1 font-label-md text-label-md font-semibold text-primary">
      <Icon name="check_circle" filled className="text-[16px]" />
      Saved · live for players now
    </p>
  );
}
