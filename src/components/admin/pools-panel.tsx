'use client';

import { useState } from 'react';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { BTN_PRIMARY, Card, Chip, Empty, ErrorNote, Field, INPUT, Loading, Toggle, useAction, useLoad } from './admin-ui';

type Pool = {
  id: string;
  name: string;
  blurb: string | null;
  tag: string | null;
  daily_rate: number;
  term_days: number;
  min_stake: number;
  max_stake: number | null;
  capacity: number;
  compounding: boolean;
  active: boolean;
  filled: number;
  stakers: number;
};

export function PoolsPanel() {
  const { data, error, reload } = useLoad<Pool[]>('admin_pools');
  return (
    <div className="flex flex-col gap-space-sm">
      <ErrorNote message={data ? '' : error} />
      {!data ? (
        <Loading rows={3} />
      ) : data.length === 0 ? (
        <Empty text="No investment pools." icon="savings" />
      ) : (
        data.map((p) => <PoolCard key={`${p.id}:${p.daily_rate}:${p.term_days}:${p.min_stake}:${p.max_stake}:${p.capacity}:${p.active}`} pool={p} onSaved={reload} />)
      )}
      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        New rates apply to new stakes; running stakes keep the terms they started with.
      </p>
    </div>
  );
}

function PoolCard({ pool: p, onSaved }: { pool: Pool; onSaved: () => void }) {
  const action = useAction(onSaved);
  const [rate, setRate] = useState(String(Math.round(num(p.daily_rate) * 100000) / 1000));
  const [term, setTerm] = useState(String(p.term_days));
  const [min, setMin] = useState(String(num(p.min_stake)));
  const [max, setMax] = useState(p.max_stake === null ? '' : String(num(p.max_stake)));
  const [capacity, setCapacity] = useState(String(num(p.capacity)));
  const [active, setActive] = useState(p.active);
  const filled = num(p.filled);
  const total = Math.round(parseFloat(rate) * parseFloat(term) * 100) / 100;

  return (
    <Card>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="min-w-0">
          <h2 className="font-label-lg text-label-lg text-on-surface font-bold">{p.name}</h2>
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {formatMoney(filled)} of {formatMoney(num(p.capacity))} GHS staked · {formatWhole(num(p.stakers))} investors
          </p>
        </div>
        {p.active ? <Chip tone="good">Open</Chip> : <Chip>Closed</Chip>}
      </div>
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Daily return (%)" hint={Number.isFinite(total) ? `${total}% over the term` : undefined}>
          <input type="number" inputMode="decimal" step="any" value={rate} onChange={(e) => setRate(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Term (days)">
          <input type="number" inputMode="numeric" step="1" value={term} onChange={(e) => setTerm(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Min stake (GHS)">
          <input type="number" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Max stake (GHS)" hint="Empty = no limit">
          <input type="number" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Pool size (GHS)">
          <input type="number" inputMode="decimal" value={capacity} onChange={(e) => setCapacity(e.target.value)} className={INPUT} />
        </Field>
        <div className="flex items-end justify-between gap-space-xs pb-2">
          <span className="font-label-md text-label-md text-on-surface">Open for stakes</span>
          <Toggle checked={active} onChange={setActive} label="Open for stakes" />
        </div>
      </div>
      <ErrorNote message={action.error} />
      <button
        type="button"
        disabled={action.busy !== null}
        onClick={() =>
          void action.run('save', 'admin_update_pool', {
            p_id: p.id,
            p_daily_rate: Math.round(parseFloat(rate) * 1000) / 100000,
            p_term_days: parseInt(term, 10),
            p_min_stake: parseFloat(min),
            p_max_stake: max.trim() ? parseFloat(max) : null,
            p_capacity: parseFloat(capacity),
            p_active: active,
          })
        }
        className={`${BTN_PRIMARY} self-start`}
      >
        {action.busy === 'save' ? '…' : 'Save'}
      </button>
    </Card>
  );
}
