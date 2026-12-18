'use client';

import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { Icon } from '@/components/icon';
import { formatWhole, num, parseTime } from '@/lib/money';
import { BTN_PRIMARY, BTN_QUIET, Card, Chip, Empty, ErrorNote, Field, ghs, INPUT, Loading, Toggle, useAction, useConfirm, useLoad, when } from './admin-ui';
import { CardHead, Notice } from './settings-kit';
import { promoProblem, type PromoDraft } from './settings-rules';

type Promo = {
  code: string;
  reward: number;
  max_redemptions: number | null;
  redemptions: number;
  starts_at: string | null;
  expires_at: string | null;
  active: boolean;
  created_at: string;
  expired: boolean;
};

type Draft = PromoDraft;

const EMPTY: Draft = { code: '', reward: '', max: '', starts: '', expires: '', active: true };

/** yyyy-mm-dd in local time, for a date input. */
function dateInput(value: string | null) {
  const t = parseTime(value);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// A clock that ticks every 30 seconds, to tell scheduled codes from live ones.
let clock = 0;
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;
function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (!clockTimer) {
    clockTimer = setInterval(() => {
      clock = Date.now();
      clockListeners.forEach((l) => l());
    }, 30_000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}
function readClock() {
  if (clock === 0) clock = Date.now();
  return clock;
}

type Status = { label: string; tone: 'muted' | 'good' | 'warn' | 'bad' };

function statusOf(p: Promo, now: number): Status {
  if (!p.active) return { label: 'Off', tone: 'muted' };
  if (p.expired || parseTime(p.expires_at) < now) return { label: 'Ended', tone: 'bad' };
  if (p.max_redemptions !== null && num(p.redemptions) >= p.max_redemptions) return { label: 'Used up', tone: 'warn' };
  if (parseTime(p.starts_at) > now) return { label: 'Scheduled', tone: 'warn' };
  return { label: 'Live', tone: 'good' };
}

/** Promo codes: create, edit, schedule, switch off and delete. */
export function PromosPanel() {
  const { data, error, code, reload } = useLoad<Promo[]>('admin_promos', undefined, true, { live: ['promos'] });
  const action = useAction(reload);
  const confirm = useConfirm();
  const now = useSyncExternalStore(subscribeClock, readClock, () => 0);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const problem = promoProblem(draft);
  const touched = draft.code.trim() !== '' || draft.reward.trim() !== '';

  async function save(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    setNote('');
    const result = await action.run('save', 'admin_save_promo', {
      p_code: draft.code.trim().toUpperCase(),
      p_reward: Number(draft.reward),
      p_max_redemptions: draft.max.trim() ? Number(draft.max) : null,
      // The end of the chosen day, in the admin's time zone.
      p_expires_at: draft.expires ? new Date(`${draft.expires}T23:59:59`).toISOString() : null,
      p_active: draft.active,
      // Sent only when set, so an older database without start dates still saves codes.
      ...(draft.starts ? { p_starts_at: new Date(`${draft.starts}T00:00:00`).toISOString() } : {}),
    });
    if (result) {
      setNote(`${draft.code.trim().toUpperCase()} saved · live for players now.`);
      setDraft(EMPTY);
      setEditing(false);
    }
  }

  function edit(p: Promo) {
    setNote('');
    action.setError('');
    setDraft({
      code: p.code,
      reward: String(num(p.reward)),
      max: p.max_redemptions === null ? '' : String(p.max_redemptions),
      starts: dateInput(p.starts_at),
      expires: dateInput(p.expires_at),
      active: p.active,
    });
    setEditing(true);
  }

  async function remove(p: Promo) {
    const used = num(p.redemptions);
    const ok = await confirm({
      title: `Delete ${p.code}?`,
      body:
        used > 0
          ? `It was used ${formatWhole(used)} times, so it will be switched off instead and the players’ history stays.`
          : 'Players can no longer redeem it. This can’t be undone.',
      confirmLabel: used > 0 ? 'Switch it off' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    setNote('');
    const result = await action.run<{ deleted?: boolean }>('delete:' + p.code, 'admin_delete_promo', { p_code: p.code });
    if (result) {
      setNote(result.deleted === false ? `${p.code} had been used, so it was switched off instead of deleted.` : `${p.code} was deleted.`);
      if (editing && draft.code === p.code) {
        setDraft(EMPTY);
        setEditing(false);
      }
    }
  }

  return (
    <Card className="gap-space-md">
      <CardHead icon="redeem" title="Promo codes" help="Codes players type in Free Money for a bonus. Bonus money must be played through before it can be withdrawn." />

      <form onSubmit={save} noValidate className={`rounded-lg bg-surface-container-low p-space-sm flex flex-col gap-space-sm${editing ? ' ring-1 ring-secondary-container/50' : ''}`}>
        <h3 className="font-label-md text-label-md text-on-surface font-bold">{editing ? `Edit ${draft.code}` : 'New promo code'}</h3>
        <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-space-sm">
          <Field label="Code">
            <input
              type="text"
              value={draft.code}
              onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value.toUpperCase() }))}
              readOnly={editing}
              placeholder="WELCOME50"
              maxLength={32}
              spellCheck={false}
              autoCapitalize="characters"
              className={`${INPUT} font-mono uppercase${editing ? ' opacity-70' : ''}`}
            />
          </Field>
          <Field label="Reward (GHS)">
            <input type="number" inputMode="decimal" value={draft.reward} onChange={(e) => setDraft((d) => ({ ...d, reward: e.target.value }))} className={INPUT} />
          </Field>
          <Field label="Max uses" hint="Empty = unlimited">
            <input type="number" inputMode="numeric" step="1" value={draft.max} onChange={(e) => setDraft((d) => ({ ...d, max: e.target.value }))} className={INPUT} />
          </Field>
          <Field label="Starts" hint="Empty = now">
            <input type="date" value={draft.starts} onChange={(e) => setDraft((d) => ({ ...d, starts: e.target.value }))} className={INPUT} />
          </Field>
          <Field label="Ends" hint="Empty = never">
            <input type="date" value={draft.expires} onChange={(e) => setDraft((d) => ({ ...d, expires: e.target.value }))} className={INPUT} />
          </Field>
          <div className="flex items-center justify-between gap-space-sm min-[360px]:self-end min-[360px]:h-10">
            <span className="font-label-md text-label-md text-on-surface">On</span>
            <Toggle checked={draft.active} onChange={(v) => setDraft((d) => ({ ...d, active: v }))} label="Code on" />
          </div>
        </div>
        {touched && problem && (
          <p role="alert" className="flex items-start gap-1.5 font-body-sm text-body-sm text-error">
            <Icon name="warning" className="text-[16px] shrink-0 mt-px" />
            {problem}
          </p>
        )}
        <ErrorNote message={action.error} />
        <div className="flex flex-wrap gap-space-xs">
          <button type="submit" disabled={action.busy !== null || Boolean(problem)} className={BTN_PRIMARY}>
            {action.busy === 'save' && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            {editing ? 'Save changes' : 'Create code'}
          </button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setDraft(EMPTY);
                setEditing(false);
                action.setError('');
              }}
              className={BTN_QUIET}
            >
              Cancel
            </button>
          )}
        </div>
      </form>

      {note && (
        <Notice tone="muted" icon="check_circle">
          {note}
        </Notice>
      )}
      {code === 'database_not_ready' && !data ? (
        <Notice icon="construction">Promo codes need the latest database update.</Notice>
      ) : (
        <ErrorNote message={data ? '' : error} />
      )}
      {!data ? (
        error ? null : <Loading rows={1} />
      ) : data.length === 0 ? (
        <Empty text="No promo codes yet. Create one above." icon="redeem" />
      ) : (
        <ul className="rounded-lg bg-surface-container-low divide-y divide-white/5">
          {data.map((p) => {
            const status = statusOf(p, now);
            const dates = [
              p.starts_at && parseTime(p.starts_at) > now ? `starts ${when(p.starts_at)}` : '',
              p.expires_at ? `${status.label === 'Ended' ? 'ended' : 'until'} ${when(p.expires_at)}` : '',
            ].filter(Boolean);
            return (
              <li key={p.code} className="px-space-sm py-space-sm flex flex-wrap items-center gap-space-sm">
                <span className="min-w-[10rem] flex-1">
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono font-bold text-label-lg text-on-surface break-all">{p.code}</span>
                    <Chip tone={status.tone}>{status.label}</Chip>
                  </span>
                  <span className="block font-body-sm text-body-sm text-on-surface-variant">
                    {ghs(p.reward)} · used {formatWhole(num(p.redemptions))}
                    {p.max_redemptions !== null ? ` of ${formatWhole(p.max_redemptions)}` : ''}
                    {dates.length > 0 ? ` · ${dates.join(' · ')}` : ''}
                  </span>
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-space-xs">
                  <button type="button" onClick={() => edit(p)} className={`${BTN_QUIET} h-8`}>
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(p)}
                    disabled={action.busy !== null}
                    aria-label={`Delete ${p.code}`}
                    title="Delete"
                    className="w-8 h-8 rounded-full flex items-center justify-center text-error hover:bg-surface-container-highest disabled:opacity-40"
                  >
                    <Icon name="delete" className="text-[18px]" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
