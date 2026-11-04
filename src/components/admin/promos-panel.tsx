'use client';

import { useState, type FormEvent } from 'react';
import { Icon } from '@/components/icon';
import { formatWhole, num, parseTime } from '@/lib/money';
import { BTN_PRIMARY, BTN_QUIET, Card, Chip, Empty, ErrorNote, Field, ghs, INPUT, Loading, Toggle, useAction, useLoad, when } from './admin-ui';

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

type Draft = { code: string; reward: string; max: string; expires: string; active: boolean };

const EMPTY: Draft = { code: '', reward: '', max: '', expires: '', active: true };

/** yyyy-mm-dd in local time, for a date input. */
function dateInput(value: string | null) {
  const t = parseTime(value);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function PromosPanel() {
  const { data, error, reload } = useLoad<Promo[]>('admin_promos');
  const action = useAction(reload);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const result = await action.run('save', 'admin_save_promo', {
      p_code: draft.code,
      p_reward: parseFloat(draft.reward),
      p_max_redemptions: draft.max.trim() ? parseInt(draft.max, 10) : null,
      // The end of the chosen day, in the admin's time zone.
      p_expires_at: draft.expires ? new Date(`${draft.expires}T23:59:59`).toISOString() : null,
      p_active: draft.active,
    });
    if (result) {
      setDraft(EMPTY);
      setEditing(false);
    }
  }

  function edit(p: Promo) {
    setDraft({
      code: p.code,
      reward: String(num(p.reward)),
      max: p.max_redemptions === null ? '' : String(p.max_redemptions),
      expires: dateInput(p.expires_at),
      active: p.active,
    });
    setEditing(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <div className="flex flex-col gap-space-sm">
      <form onSubmit={save}>
        <Card>
          <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
            <Icon name="redeem" className="text-[20px] text-primary" />
            {editing ? `Edit ${draft.code}` : 'New promo code'}
          </h2>
          <div className="grid grid-cols-2 gap-space-xs">
            <Field label="Code">
              <input
                type="text"
                value={draft.code}
                onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value.toUpperCase() }))}
                readOnly={editing}
                placeholder="WELCOME50"
                className={`${INPUT} font-mono uppercase`}
              />
            </Field>
            <Field label="Reward (GHS)">
              <input type="number" inputMode="decimal" value={draft.reward} onChange={(e) => setDraft((d) => ({ ...d, reward: e.target.value }))} className={INPUT} />
            </Field>
            <Field label="Max uses" hint="Empty = unlimited">
              <input type="number" inputMode="numeric" step="1" value={draft.max} onChange={(e) => setDraft((d) => ({ ...d, max: e.target.value }))} className={INPUT} />
            </Field>
            <Field label="Expires" hint="Empty = never">
              <input type="date" value={draft.expires} onChange={(e) => setDraft((d) => ({ ...d, expires: e.target.value }))} className={INPUT} />
            </Field>
          </div>
          <div className="flex items-center justify-between">
            <span className="font-label-md text-label-md text-on-surface">Active</span>
            <Toggle checked={draft.active} onChange={(v) => setDraft((d) => ({ ...d, active: v }))} label="Active" />
          </div>
          <ErrorNote message={action.error} />
          <div className="flex gap-space-xs">
            <button type="submit" disabled={action.busy !== null || draft.code.trim().length < 3 || !(parseFloat(draft.reward) > 0)} className={BTN_PRIMARY}>
              {editing ? 'Save changes' : 'Create code'}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setDraft(EMPTY);
                  setEditing(false);
                }}
                className={BTN_QUIET}
              >
                Cancel
              </button>
            )}
          </div>
        </Card>
      </form>

      <ErrorNote message={data ? '' : error} />
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <Empty text="No promo codes yet." icon="redeem" />
      ) : (
        <ul className="rounded-lg bg-surface-container divide-y divide-white/5">
          {data.map((p) => {
            const expired = p.expired;
            const used = p.max_redemptions !== null && num(p.redemptions) >= p.max_redemptions;
            return (
              <li key={p.code} className="px-space-md py-space-sm flex items-center justify-between gap-space-sm">
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono font-bold text-label-lg text-on-surface">{p.code}</span>
                    {!p.active ? <Chip>Off</Chip> : expired ? <Chip tone="bad">Expired</Chip> : used ? <Chip tone="warn">Used up</Chip> : <Chip tone="good">Live</Chip>}
                  </span>
                  <span className="block font-body-sm text-body-sm text-on-surface-variant">
                    {ghs(p.reward)} · used {formatWhole(num(p.redemptions))}
                    {p.max_redemptions !== null ? ` of ${formatWhole(p.max_redemptions)}` : ''}
                    {p.expires_at ? ` · until ${when(p.expires_at)}` : ''}
                  </span>
                </span>
                <button type="button" onClick={() => edit(p)} className={`${BTN_QUIET} h-8 shrink-0`}>
                  Edit
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
