'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { NetworkLogo } from '@/components/payments/network-logo';
import { rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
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

/**
 * Calls database function `fn` with `args`, again whenever the args change or `reload()` is
 * called. Data loaded for other args is not shown.
 */
export function useLoad<T>(fn: string, args: Record<string, unknown> = {}, enabled = true) {
  const key = JSON.stringify([fn, args]);
  const [state, setState] = useState<{ key: string; data: T | null; error: string; code: string | null }>({
    key: '',
    data: null,
    error: '',
    code: null,
  });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const [name, params] = JSON.parse(key) as [string, Record<string, unknown>];
    rpc<T>(name, params).then(
      (data) => {
        if (alive) setState({ key, data, error: '', code: null });
      },
      (err: unknown) => {
        if (alive) setState((s) => ({ ...s, error: friendlyMessage(err), code: errorCode(err) }));
      },
    );
    return () => {
      alive = false;
    };
  }, [key, version, enabled]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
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

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 shrink-0 rounded-full transition-colors ${checked ? 'bg-primary' : 'bg-surface-container-highest'}`}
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
