import type { IconName } from '@/components/icon-names';
import { num } from '@/lib/money';

export type PlanTier = 'primary' | 'intermediate' | 'advanced';

/** A plan on sale (status 'soon': shown, can't be bought yet). */
export type Plan = {
  id: string;
  name: string;
  tier: PlanTier;
  icon: string;
  price: number;
  daily_income: number;
  days: number;
  total_return: number;
  badge: string;
  status: 'open' | 'soon';
  /** Times one player can buy it; null: no limit. */
  max_per_user: number | null;
  /** Times this player has bought it. */
  owned: number;
};

/** A plan the player bought, with the terms it had then. Times are epoch ms. */
export type PlanOrder = {
  id: string;
  plan_id: string;
  name: string;
  tier: PlanTier;
  icon: string;
  price: number;
  daily_income: number;
  days: number;
  days_paid: number;
  earned: number;
  total_return: number;
  status: 'active' | 'completed';
  started_at: number;
  next_income_at: number | null;
  completed_at: number | null;
};

export type PlansState = {
  server_time: number;
  plans: Plan[];
  active: PlanOrder[];
  completed: PlanOrder[];
  totals: {
    active_count: number;
    invested: number;
    daily_income: number;
    earned: number;
    /** Income still to come from the active plans. */
    to_come: number;
    next_income_at: number | null;
  };
  balance: number;
};

export const TIERS: { id: PlanTier; label: string }[] = [
  { id: 'primary', label: 'Primary' },
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'advanced', label: 'Advanced' },
];

export const tierLabel = (tier: string) => TIERS.find((t) => t.id === tier)?.label ?? tier;

/** Icons an admin can give a plan. */
export const PLAN_ICONS: IconName[] = [
  'savings',
  'diamond',
  'workspace_premium',
  'rocket_launch',
  'bolt',
  'local_fire_department',
  'monetization_on',
  'emoji_events',
  'trending_up',
  'verified',
];

export const planIcon = (icon: string): IconName => (PLAN_ICONS as string[]).includes(icon) ? (icon as IconName) : 'savings';

/** Colours by tier: Ice, Lime, Amber (the brand's accent order). */
export const TIER_TONE: Record<PlanTier, { icon: string; chip: string }> = {
  primary: { icon: 'bg-secondary-container/15 text-secondary', chip: 'bg-secondary-container text-on-secondary-container' },
  intermediate: { icon: 'bg-primary/15 text-primary', chip: 'bg-primary text-on-primary' },
  advanced: { icon: 'bg-tertiary-container/20 text-tertiary', chip: 'bg-tertiary-container text-on-tertiary-container' },
};

/** How many times the price the plan pays back in all: 750 for 500 -> "1.5x". */
export function multiple(price: number, total: number) {
  if (price <= 0) return '';
  return `${Number((total / price).toFixed(2))}x`;
}

/** "2d 04h 12m" over a day, else "13h 22m 05s". */
export function countdown(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${pad(h)}h ${pad(m)}m` : `${pad(h)}h ${pad(m)}m ${pad(s % 60)}s`;
}

export const shortDate = (ms: number | null) =>
  ms === null ? '—' : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// Numbers from the database arrive as JSON numbers or numeric strings.
export function normalizePlan(p: Plan): Plan {
  return {
    ...p,
    price: num(p.price),
    daily_income: num(p.daily_income),
    days: num(p.days),
    total_return: num(p.total_return),
    max_per_user: p.max_per_user === null ? null : num(p.max_per_user),
    owned: num(p.owned),
  };
}

export function normalizeOrder(o: PlanOrder): PlanOrder {
  return {
    ...o,
    price: num(o.price),
    daily_income: num(o.daily_income),
    days: num(o.days),
    days_paid: num(o.days_paid),
    earned: num(o.earned),
    total_return: num(o.total_return),
    started_at: num(o.started_at),
    next_income_at: o.next_income_at === null ? null : num(o.next_income_at),
    completed_at: o.completed_at === null ? null : num(o.completed_at),
  };
}
