'use client';

import { useEffect, useRef, useState } from 'react';
import { useApp, useMoney } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { useLive } from '@/lib/live';
import { num } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { BuySheet } from './buy-sheet';
import { EmptyNote, MyPlans, PlanHistory } from './my-plans';
import { PlanCard } from './plan-card';
import { countdown, normalizeOrder, normalizePlan, TIERS, type Plan, type PlansState, type PlanTier } from './types';
import { useNow } from './use-now';

type Tab = 'plans' | 'mine' | 'history';

/** Invest screen data plus the server-minus-local clock offset, so countdowns run on server time. */
async function fetchPlans() {
  const sent = Date.now();
  const state = await rpc<PlansState>('plans_state');
  return { state, clockOffset: num(state.server_time) - (sent + Date.now()) / 2 };
}

/**
 * Investment plans, as in Kinetic: each plan has a price, a daily income and a cycle in days.
 * The player pays the price from their balance and gets the daily income at 12am each day for
 * the whole cycle (total return = daily income x days).
 */
export function InvestView() {
  const { profile, setBalance } = useApp();
  const { data, error: loadError, reload } = useRemote(fetchPlans, Boolean(profile));
  const state = data?.state ?? null;
  // Plans an admin added or changed, and the player's own plans (paid out, bought elsewhere).
  useLive(['plans', 'me'], reload);

  // Opening the screen pays any income that was due, which can change the balance.
  useEffect(() => {
    if (state) setBalance(num(state.balance));
  }, [state, setBalance]);

  if (!data) {
    return (
      <div className="flex flex-col w-full px-space-md pt-space-sm gap-space-md">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={reload} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-32 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }
  // The clock only starts once there is data, so nothing reads the time while the page is prerendered.
  return <PlansScreen state={data.state} clockOffset={data.clockOffset} reload={reload} />;
}

function PlansScreen({ state, clockOffset, reload }: { state: PlansState; clockOffset: number; reload: () => void }) {
  const money = useMoney();
  const [tab, setTab] = useState<Tab>('plans');
  const [tier, setTier] = useState<PlanTier | null>(null);
  const [buying, setBuying] = useState<{ plan: Plan; key: number } | null>(null);
  const [toast, setToast] = useState({ message: '', visible: false });
  const reloadedFor = useRef<number | null>(null);
  const now = useNow(clockOffset);

  // When the next income is due, load again so it is paid and shown.
  const nextIncome = state.totals.next_income_at == null ? null : num(state.totals.next_income_at);
  useEffect(() => {
    if (nextIncome === null || now < nextIncome + 1500 || reloadedFor.current === nextIncome) return;
    reloadedFor.current = nextIncome;
    reload();
  }, [now, nextIncome, reload]);

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2600);
    return () => clearTimeout(id);
  }, [toast]);

  const plans = state.plans.map(normalizePlan);
  const active = state.active.map(normalizeOrder);
  const completed = state.completed.map(normalizeOrder);
  const totals = {
    count: num(state.totals.active_count),
    invested: num(state.totals.invested),
    daily: num(state.totals.daily_income),
    earned: num(state.totals.earned),
    toCome: num(state.totals.to_come),
  };
  // Tier tabs only when plans are spread over more than one tier.
  const tiers = TIERS.filter((t) => plans.some((p) => p.tier === t.id));
  const shownTier = tier && tiers.some((t) => t.id === tier) ? tier : (tiers[0]?.id ?? null);
  const shown = tiers.length > 1 ? plans.filter((p) => p.tier === shownTier) : plans;

  const tabs: { id: Tab; label: string }[] = [
    { id: 'plans', label: 'Plans' },
    { id: 'mine', label: active.length ? `My plans (${active.length})` : 'My plans' },
    { id: 'history', label: 'History' },
  ];

  return (
    <div className="flex flex-col w-full px-space-md pt-space-sm pb-space-md gap-space-md">
      <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">Invest</h1>

      {/* Summary */}
      <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-md">
        {totals.count > 0 ? (
          <>
            <div className="flex items-end justify-between gap-space-sm">
              <div className="min-w-0">
                <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Daily income</span>
                <div className="flex items-baseline gap-1.5">
                  <span className="font-headline-lg text-headline-lg text-primary font-extrabold tabular-nums">+{money.number(totals.daily)}</span>
                  <span className="font-label-md text-label-md text-on-surface-variant">{money.code} a day</span>
                </div>
              </div>
              {nextIncome !== null && (
                <div className="shrink-0 text-right">
                  <span className="block font-label-sm text-label-sm text-on-surface-variant">Next income in</span>
                  <span className="block font-label-lg text-label-lg text-on-surface font-bold font-mono">
                    {nextIncome <= now ? 'arriving…' : countdown(nextIncome - now)}
                  </span>
                </div>
              )}
            </div>
            <div className="grid grid-cols-3 text-center border-t border-white/5 pt-space-sm">
              <Figure label="Invested" value={`${money.whole(totals.invested)} ${money.code}`} />
              <Figure label="Earned" value={money.format(totals.earned)} tone="text-primary" />
              <Figure label="Still to come" value={money.format(totals.toCome)} />
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-space-sm">
            <div className="flex items-center gap-space-sm">
              <div className="w-10 h-10 shrink-0 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                <Icon name="trending_up" className="text-[22px]" />
              </div>
              <div>
                <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Earn every day</h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant">
                  {totals.earned > 0 ? `You have earned ${money.format(totals.earned)} from plans so far.` : 'Buy a plan once, get paid daily.'}
                </p>
              </div>
            </div>
            <ol className="grid grid-cols-3 gap-space-xs text-center font-body-sm text-[11px] leading-snug text-on-surface-variant">
              <Step n={1} text="Pick a plan" />
              <Step n={2} text="Pay from your balance" />
              <Step n={3} text="Income lands at 12am daily" />
            </ol>
          </div>
        )}
      </section>

      {/* Plans / My plans / History */}
      <div className="flex p-1 bg-surface-container-lowest rounded-full" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 py-2 text-center rounded-full font-label-md text-label-md font-bold transition-all ${tab === t.id ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant hover:text-on-surface'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'plans' && (
        <div className="flex flex-col gap-space-sm">
          {tiers.length > 1 && (
            <div className="flex justify-center gap-space-xs">
              {tiers.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTier(t.id)}
                  aria-pressed={shownTier === t.id}
                  className={`h-8 px-3.5 rounded-full font-label-md text-label-md font-semibold transition-all ${shownTier === t.id ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
          {shown.map((plan) => (
            <PlanCard key={plan.id} plan={plan} onBuy={() => setBuying({ plan, key: Date.now() })} />
          ))}
          {plans.length === 0 && <EmptyNote icon="savings" text="No plans are on sale right now. Check back soon!" />}
        </div>
      )}
      {tab === 'mine' && <MyPlans orders={active} now={now} onBrowse={() => setTab('plans')} />}
      {tab === 'history' && <PlanHistory orders={completed} />}

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        A plan pays its daily income into your wallet at 12am (Ghana time) each day, starting the first midnight after you
        buy it, for its whole cycle. The price is part of the total return, not paid back separately.
      </p>

      {buying && (
        <BuySheet
          key={buying.key}
          // The plan as it is now: an admin may change its terms while the sheet is open.
          plan={plans.find((p) => p.id === buying.plan.id) ?? buying.plan}
          onClose={() => setBuying(null)}
          onBought={(message) => {
            setBuying(null);
            setToast({ message, visible: true });
            setTab('mine');
            reload();
          }}
        />
      )}

      <div
        role="status"
        aria-live="polite"
        className={`fixed bottom-20 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_8px_24px_rgba(163,230,53,0.4)] transition-all duration-300 z-50 flex items-center gap-1.5 whitespace-nowrap max-w-[92vw] ${toast.visible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      >
        <Icon name="check_circle" className="text-[18px]" />
        <span className="truncate">{toast.message}</span>
      </div>
    </div>
  );
}

function Figure({ label, value, tone = 'text-on-surface' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className={`font-label-lg text-label-lg font-bold tabular-nums truncate ${tone}`}>{value}</span>
    </div>
  );
}

function Step({ n, text }: { n: number; text: string }) {
  return (
    <li className="rounded-lg bg-surface-container-low px-1.5 py-space-xs flex flex-col items-center gap-1">
      <span className="w-5 h-5 rounded-full bg-primary text-on-primary font-label-sm text-[11px] font-bold flex items-center justify-center">{n}</span>
      {text}
    </li>
  );
}
