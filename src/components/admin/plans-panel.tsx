'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@/components/icon';
import { PlanCard } from '@/components/invest/plan-card';
import { multiple, PLAN_ICONS, planIcon, TIER_TONE, TIERS, tierLabel, type PlanTier } from '@/components/invest/types';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { SECTIONS } from './admin-sections';
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, Card, Empty, ErrorNote, Field, INPUT, Loading, useAction, useConfirm, useLoad } from './admin-ui';
import { StaleNote } from './ops-form-sync';

type Status = 'open' | 'soon' | 'hidden';

type AdminPlan = {
  id: string;
  name: string;
  tier: PlanTier;
  icon: string;
  price: number;
  daily_income: number;
  days: number;
  total_return: number;
  badge: string;
  max_per_user: number | null;
  status: Status;
  sort: number;
  /** Bought and still paying. */
  active: number;
  sold: number;
  buyers: number;
  revenue: number;
  paid_out: number;
  /** Income still to pay on the running purchases. */
  owed: number;
};

const STATUSES: { id: Status; label: string; hint: string }[] = [
  { id: 'open', label: 'On sale', hint: 'Players can buy it.' },
  { id: 'soon', label: 'Opening soon', hint: 'Shown, but the button is off.' },
  { id: 'hidden', label: 'Hidden', hint: 'Players don’t see it.' },
];

type Draft = {
  id: string | null;
  name: string;
  tier: PlanTier;
  icon: string;
  price: string;
  daily: string;
  days: string;
  badge: string;
  limit: string;
  status: Status;
  sort: string;
};

const NEW_PLAN: Draft = {
  id: null,
  name: '',
  tier: 'primary',
  icon: 'savings',
  price: '100',
  daily: '5',
  days: '30',
  badge: '',
  limit: '',
  status: 'open',
  sort: '0',
};

const NO_ARGS = {};
const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

const toDraft = (p: AdminPlan): Draft => ({
  id: p.id,
  name: p.name,
  tier: p.tier,
  icon: p.icon,
  price: String(num(p.price)),
  daily: String(num(p.daily_income)),
  days: String(num(p.days)),
  badge: p.badge,
  limit: p.max_per_user === null ? '' : String(p.max_per_user),
  status: p.status,
  sort: String(num(p.sort)),
});

const args = (d: Draft) => ({
  p_id: d.id,
  p_name: d.name,
  p_tier: d.tier,
  p_icon: d.icon,
  p_price: parseFloat(d.price),
  p_daily_income: parseFloat(d.daily),
  p_days: parseInt(d.days, 10),
  p_badge: d.badge,
  p_max_per_user: d.limit.trim() ? parseInt(d.limit, 10) : null,
  p_status: d.status,
  p_sort: parseInt(d.sort, 10) || 0,
});

/**
 * Admin > Investment plans, as in Kinetic: create the packages players buy (a price, a daily
 * income and a number of days; total return = daily income x days), open or close them, and see
 * what each has sold and still has to pay.
 */
export function PlansPanel() {
  const { data, error, code, reload } = useLoad<AdminPlan[]>('admin_plans', NO_ARGS, true, { live: SECTIONS.plans.live });
  const [editing, setEditing] = useState<Draft | null>(null);

  if (!data) {
    if (code === 'database_not_ready') {
      return <ErrorNote message="Paste the new SQL (20261107120000_plans_crowds_odds.sql) in the Supabase SQL editor to use this screen." />;
    }
    return error ? <ErrorNote message={error} /> : <Loading rows={3} />;
  }

  const plans = data.map((p) => ({
    ...p,
    price: num(p.price),
    daily_income: num(p.daily_income),
    days: num(p.days),
    total_return: num(p.total_return),
    active: num(p.active),
    sold: num(p.sold),
    buyers: num(p.buyers),
    revenue: num(p.revenue),
    paid_out: num(p.paid_out),
    owed: num(p.owed),
  }));
  const onSale = plans.filter((p) => p.status === 'open').length;
  // The plan being edited as it is saved now, to tell when someone changed it meanwhile.
  const latest = editing?.id ? plans.find((p) => p.id === editing.id) : undefined;
  const running = plans.reduce((n, p) => n + p.active, 0);
  const owed = plans.reduce((n, p) => n + p.owed, 0);

  return (
    <div className="flex flex-col gap-space-sm">
      <Card>
        <div className="flex items-center justify-between gap-space-sm">
          <div className="min-w-0">
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              {formatWhole(onSale)} on sale · {formatWhole(running)} running · {formatMoney(owed)} GHS income still to pay
            </p>
          </div>
          <button type="button" onClick={() => setEditing({ ...NEW_PLAN })} className={`${BTN_PRIMARY} shrink-0`}>
            <Icon name="add" className="text-[18px]" />
            New plan
          </button>
        </div>
        <p className="font-body-sm text-[12px] leading-snug text-on-surface-variant">
          Players pay the price once and get the daily income at 12am (Ghana time) each day for the plan&apos;s days, starting the
          first midnight after buying. Changing a plan only changes it for new buyers; plans already bought keep their terms.
        </p>
      </Card>

      {plans.length === 0 ? (
        <Empty text="No plans yet. Create the first one players can buy." icon="savings" />
      ) : (
        plans.map((p) => <AdminPlanCard key={`${p.id}:${p.status}:${p.price}:${p.daily_income}:${p.days}`} plan={p} onEdit={() => setEditing(toDraft(p))} onChanged={reload} />)
      )}

      {editing && (
        <PlanEditor
          key={editing.id ?? 'new'}
          draft={editing}
          latest={latest ? toDraft(latest) : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function AdminPlanCard({ plan: p, onEdit, onChanged }: { plan: AdminPlan; onEdit: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const action = useAction(onChanged);
  const tone = TIER_TONE[p.tier] ?? TIER_TONE.primary;
  const setStatus = async (status: Status) => {
    if (p.status === 'open') {
      const ok = await confirm({
        title: `Stop selling ${p.name}?`,
        body:
          status === 'hidden'
            ? 'Players no longer see it. Plans already bought keep paying.'
            : 'Players still see it, but cannot buy it. Plans already bought keep paying.',
        confirmLabel: status === 'hidden' ? 'Hide plan' : 'Stop sales',
        danger: true,
      });
      if (!ok) return;
    }
    await action.run(`status:${status}`, 'admin_save_plan', args({ ...toDraft(p), status }));
  };

  return (
    <Card>
      <div className="flex items-start gap-space-sm">
        <div className={`w-12 h-12 shrink-0 rounded-full ${tone.icon} flex items-center justify-center`}>
          <Icon name={planIcon(p.icon)} className="text-[26px]" filled />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h2 className="font-label-lg text-label-lg text-on-surface font-bold truncate">{p.name}</h2>
            {p.badge && <span className={`px-1.5 py-px rounded-full ${tone.chip} font-label-sm text-[10px] font-bold uppercase`}>{p.badge}</span>}
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {tierLabel(p.tier)}
            {p.max_per_user !== null ? ` · limit ${p.max_per_user} per player` : ''}
          </p>
        </div>
      </div>

      <p className="font-body-md text-body-md text-on-surface tabular-nums">
        {formatMoney(p.price)} GHS → <span className="text-primary font-bold">{formatMoney(p.daily_income)}</span> a day × {p.days} days ={' '}
        <strong>{formatMoney(p.total_return)} GHS</strong> <span className="text-on-surface-variant">({multiple(p.price, p.total_return)})</span>
      </p>

      <div className="grid grid-cols-3 gap-space-xs rounded-lg bg-surface-container-low p-space-sm text-center">
        <Figure label="Sold" value={formatWhole(p.sold)} note={`${formatWhole(p.buyers)} ${p.buyers === 1 ? 'buyer' : 'buyers'}`} />
        <Figure label="Taken in" value={formatMoney(p.revenue)} note={`paid out ${formatMoney(p.paid_out)}`} />
        <Figure label="Still to pay" value={formatMoney(p.owed)} note={`${formatWhole(p.active)} running`} />
      </div>

      <div className="grid grid-cols-3 gap-1 p-1 rounded-full bg-surface-container-lowest" role="group" aria-label="Status">
        {STATUSES.map((s) => (
          <button
            key={s.id}
            type="button"
            title={s.hint}
            aria-pressed={p.status === s.id}
            disabled={action.busy !== null}
            onClick={() => {
              if (p.status !== s.id) void setStatus(s.id);
            }}
            className={`h-8 rounded-full font-label-md text-label-md font-semibold transition-all ${p.status === s.id ? (s.id === 'open' ? 'bg-primary text-on-primary' : 'bg-secondary-container text-on-secondary-container') : 'text-on-surface-variant'}`}
          >
            {action.busy === `status:${s.id}` ? '…' : s.label}
          </button>
        ))}
      </div>

      <ErrorNote message={action.error} />
      <div className="flex items-center gap-space-xs">
        <button type="button" onClick={onEdit} className={BTN_QUIET}>
          <Icon name="tune" className="text-[16px]" />
          Edit
        </button>
        {p.sold === 0 && (
          <button
            type="button"
            disabled={action.busy !== null}
            onClick={async () => {
              const ok = await confirm({ title: `Delete ${p.name}?`, body: "Nobody has bought it yet. This can't be undone.", confirmLabel: 'Delete plan', danger: true });
              if (ok) void action.run('delete', 'admin_delete_plan', { p_id: p.id });
            }}
            className={BTN_DANGER}
          >
            {action.busy === 'delete' ? '…' : 'Delete'}
          </button>
        )}
      </div>
    </Card>
  );
}

function PlanEditor({
  draft: start,
  latest,
  onClose,
  onSaved,
}: {
  draft: Draft;
  /** The plan as saved now (null for a new plan). */
  latest: Draft | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  // Until the first edit the form shows the plan as saved now, following live changes. After
  // it, the edits stay, and a change saved elsewhere meanwhile is pointed out.
  const saved = latest ?? start;
  const [edit, setEdit] = useState<{ draft: Draft; from: Draft } | null>(null);
  const d = edit?.draft ?? saved;
  const changed = edit !== null && !sameDraft(edit.draft, edit.from);
  const stale = edit !== null && latest !== null && !sameDraft(latest, edit.from);
  const action = useAction();
  const set = (patch: Partial<Draft>) => setEdit((e) => ({ draft: { ...(e?.draft ?? saved), ...patch }, from: e?.from ?? saved }));
  const price = parseFloat(d.price);
  const daily = parseFloat(d.daily);
  const days = parseInt(d.days, 10);
  const total = Math.round(daily * days * 100) / 100;
  const valid = Number.isFinite(price) && price > 0 && Number.isFinite(daily) && daily > 0 && Number.isFinite(days) && days >= 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const result = await action.run('save', 'admin_save_plan', args(d));
    if (result) onSaved();
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/70 flex items-end sm:items-center justify-center" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={d.id ? `Edit ${start.name}` : 'New plan'}
        onClick={(e) => e.stopPropagation()}
        onSubmit={save}
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-surface-container-high p-space-lg pb-safe flex flex-col gap-space-md shadow-[0_-12px_32px_rgba(0,0,0,0.6)]"
      >
        <div className="flex items-center justify-between gap-space-sm">
          <h2 className="font-headline-md text-headline-md text-on-surface">{d.id ? `Edit ${start.name}` : 'New plan'}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="w-9 h-9 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-variant/40">
            <Icon name="close" className="text-[20px]" />
          </button>
        </div>

        <Field label="Plan name">
          <input type="text" value={d.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Gold Plan" className={INPUT} required />
        </Field>

        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Tier (the tabs players see)</span>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-full bg-surface-container-lowest">
            {TIERS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={d.tier === t.id}
                onClick={() => set({ tier: t.id })}
                className={`h-8 rounded-full font-label-md text-label-md font-semibold ${d.tier === t.id ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Icon</span>
          <div className="grid grid-cols-5 gap-space-xs">
            {PLAN_ICONS.map((icon) => (
              <button
                key={icon}
                type="button"
                aria-label={icon.replace(/_/g, ' ')}
                aria-pressed={d.icon === icon}
                onClick={() => set({ icon })}
                className={`h-11 rounded-lg flex items-center justify-center ${d.icon === icon ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant'}`}
              >
                <Icon name={icon} className="text-[22px]" filled={d.icon === icon} />
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-space-xs">
          <Field label="Price (GHS)">
            <input type="number" inputMode="decimal" min="0.01" step="0.01" value={d.price} onChange={(e) => set({ price: e.target.value })} className={INPUT} required />
          </Field>
          <Field label="Daily income">
            <input type="number" inputMode="decimal" min="0.01" step="0.01" value={d.daily} onChange={(e) => set({ daily: e.target.value })} className={INPUT} required />
          </Field>
          <Field label="Days">
            <input type="number" inputMode="numeric" min="1" step="1" value={d.days} onChange={(e) => set({ days: e.target.value })} className={INPUT} required />
          </Field>
        </div>

        {valid && (
          <p className={`rounded-lg p-space-sm font-body-sm text-body-sm ${total < price ? 'bg-error-container/30 text-error' : 'bg-surface-container-lowest text-on-surface'}`}>
            {formatMoney(daily)} GHS × {days} days = <strong>{formatMoney(total)} GHS</strong> total return: {multiple(price, total)} the price,{' '}
            {total >= price ? `${formatMoney(total - price)} GHS profit for the player` : `${formatMoney(price - total)} GHS less than they pay`}.
          </p>
        )}

        <div className="grid grid-cols-2 gap-space-xs">
          <Field label="Badge (optional)" hint="e.g. Popular, New, VIP">
            <input type="text" value={d.badge} maxLength={20} onChange={(e) => set({ badge: e.target.value })} className={INPUT} />
          </Field>
          <Field label="Limit per player" hint="Times one player can buy it. Empty: no limit.">
            <input type="number" inputMode="numeric" min="1" step="1" value={d.limit} onChange={(e) => set({ limit: e.target.value })} className={INPUT} />
          </Field>
          <Field label="Order" hint="Lower numbers show first.">
            <input type="number" inputMode="numeric" step="1" value={d.sort} onChange={(e) => set({ sort: e.target.value })} className={INPUT} />
          </Field>
        </div>

        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Status</span>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-full bg-surface-container-lowest">
            {STATUSES.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={d.status === s.id}
                onClick={() => set({ status: s.id })}
                className={`h-8 rounded-full font-label-md text-label-md font-semibold ${d.status === s.id ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant'}`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <span className="font-body-sm text-[11px] text-on-surface-variant/80">{STATUSES.find((s) => s.id === d.status)?.hint}</span>
        </div>

        {valid && d.name.trim().length >= 2 && (
          <div className="flex flex-col gap-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">How players see it</span>
            <div className="pointer-events-none">
              <PlanCard
                plan={{
                  id: 'preview',
                  name: d.name.trim(),
                  tier: d.tier,
                  icon: d.icon,
                  price,
                  daily_income: daily,
                  days,
                  total_return: total,
                  badge: d.badge.trim(),
                  status: d.status === 'soon' ? 'soon' : 'open',
                  max_per_user: d.limit.trim() ? parseInt(d.limit, 10) : null,
                  owned: 0,
                }}
                onBuy={() => {}}
              />
            </div>
          </div>
        )}

        <StaleNote stale={stale} onReload={() => setEdit(null)} />
        <ErrorNote message={action.error} />
        <div className="grid grid-cols-2 gap-space-sm">
          <button type="button" onClick={onClose} className={BTN_QUIET}>
            Cancel
          </button>
          <button type="submit" disabled={action.busy !== null || !valid || (d.id !== null && !changed)} className={BTN_PRIMARY}>
            {action.busy === 'save' && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            {d.id ? 'Save plan' : 'Create plan'}
          </button>
        </div>
      </form>
    </div>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className="font-label-lg text-label-lg text-on-surface font-bold tabular-nums truncate">{value}</span>
      <span className="font-body-sm text-[11px] text-on-surface-variant truncate">{note}</span>
    </div>
  );
}
