import type { IconName } from '@/components/icon-names';
import type { LiveTopic } from '@/lib/live';
import { num } from '@/lib/money';

/** Admin dashboard figures (admin_overview). */
export type Overview = {
  users: number;
  users_today: number;
  suspended: number;
  /** Real players with the app open right now. */
  online?: number;
  wallets_total: number;
  deposited: number;
  deposited_today: number;
  deposits_today: number;
  auto_confirmed_today: number;
  withdrawn: number;
  withdrawn_today: number;
  fees: number;
  pending_deposits: number;
  awaiting_deposits: number;
  pending_withdrawals: number;
  pending_withdrawals_total: number;
  unmatched_sms: number;
  /** Payment SMS from senders not on the trusted list in the last 7 days (newer databases). */
  untrusted_sms?: number;
  blocked_today: number;
  bets_today: number;
  wins_today: number;
  bonuses_today: number;
  plans_sold_today?: number;
  plans_sold_today_total?: number;
  plan_income_today?: number;
  plans_active?: number;
  plans_owed?: number;
  /** Automatic USDT payouts held or failed, and collections retried in the last day. */
  crypto_attention?: number;
  /** Automatic USDT payouts waiting for the payout time or on their way. */
  crypto_queued?: number;
  recent_users: { id: string; name: string; phone: string; created_at: string }[];
};

/**
 * Bets, wins, check-ins and logins send no live signal (too frequent), so the screens with those
 * figures (the dashboard, Games) load again this often while they are open and visible.
 */
export const STATS_POLL_MS = 15_000;

/** The admin's sections, opened with /admin?s=<id>. The dashboard itself is /admin. */
export type Section =
  | 'audit'
  | 'withdrawals'
  | 'deposits'
  | 'sms'
  | 'crypto'
  | 'players'
  | 'devices'
  | 'games'
  | 'plans'
  | 'rewards'
  | 'withdraw-rules'
  | 'payments'
  | 'security'
  | 'app';

export type SectionInfo = {
  label: string;
  icon: IconName;
  /** One line under the section's title. */
  blurb: string;
  /** Count on the menu item: things waiting for the admin. */
  badge?: (o: Overview) => number;
  /** Topics whose changes reload the section. */
  live?: LiveTopic[];
};

/** The dashboard (/admin), first in the menu. */
export const HOME: SectionInfo = {
  label: 'Dashboard',
  icon: 'dashboard',
  blurb: 'What is waiting for you, the main switches and today in numbers.',
};

export const SECTIONS: Record<Section, SectionInfo> = {
  audit: {
    label: 'Activity log',
    icon: 'receipt_long',
    blurb: 'Every change made by an admin: who, what and when.',
    live: ['audit'],
  },
  withdrawals: {
    label: 'Withdrawals',
    icon: 'arrow_outward',
    blurb: 'Approve or decline requests: one, a selection or all. Approved USDT is sent for you; mobile money you send by hand.',
    badge: (o) => num(o.pending_withdrawals) + num(o.crypto_attention),
    live: ['withdrawals'],
  },
  deposits: {
    label: 'Deposits',
    icon: 'add_card',
    blurb: 'Payments that did not confirm themselves. Check and approve.',
    badge: (o) => num(o.pending_deposits),
    live: ['deposits', 'sms'],
  },
  sms: {
    label: 'Payment SMS',
    icon: 'chat',
    blurb: 'MoMo messages from your merchant phones that matched no deposit or came from a sender you don’t trust.',
    badge: (o) => num(o.unmatched_sms) + num(o.untrusted_sms),
    live: ['sms', 'deposits'],
  },
  crypto: {
    label: 'Crypto wallets',
    icon: 'account_balance_wallet',
    blurb: 'Automatic USDT: deposit addresses, the daily payouts, wallet balances and the scheduler.',
    live: ['crypto', 'withdrawals', 'deposits', 'settings', 'settings_private'],
  },
  players: {
    label: 'Players',
    icon: 'groups',
    blurb: 'Find a player, see their money, plans and history; hold, suspend or credit them, or set a new password.',
    // settings_private: the owner (who may change admins' accounts).
    live: ['players', 'withdrawals', 'deposits', 'orders', 'settings_private'],
  },
  devices: {
    label: 'Devices',
    icon: 'devices',
    blurb: 'Sign-ups and logins refused by the device and country checks.',
    live: ['devices'],
  },
  games: {
    label: 'Games',
    icon: 'sports_esports',
    blurb: 'Turn games on or off, their order, name and tag, win chance, stakes and live players.',
    // settings_private: the simulated players.
    live: ['games', 'settings', 'settings_private'],
  },
  plans: {
    label: 'Investment plans',
    icon: 'savings',
    blurb: 'The packages players buy: price, daily income and days.',
    live: ['plans', 'orders'],
  },
  rewards: {
    label: 'Rewards & tasks',
    icon: 'redeem',
    blurb: 'Daily check-in, referral bonus, daily tasks and promo codes.',
    live: ['settings', 'tasks', 'promos'],
  },
  'withdraw-rules': {
    label: 'Withdrawal rules',
    icon: 'rule',
    blurb: 'Pause, limits, fee, opening days and hours, waiting time and wagering. Applies straight away.',
    live: ['settings'],
  },
  payments: {
    label: 'Deposit settings',
    icon: 'payments',
    blurb: 'MoMo numbers, deposit methods and limits, auto-confirm, trusted SMS senders, crypto addresses and the exchange rate.',
    // settings_private: auto-confirm and the trusted senders.
    live: ['settings', 'settings_private'],
  },
  security: {
    label: 'Sign-up & security',
    icon: 'shield',
    blurb: 'Open or pause sign-ups, the phone country and network checks, device lock, admin sessions and the owner.',
    // Most of these settings are private.
    live: ['settings', 'settings_private'],
  },
  app: {
    label: 'App & content',
    icon: 'tune',
    blurb: 'Maintenance mode, announcement, support contacts, FAQ and time zone.',
    live: ['settings'],
  },
};

/** Money: support admins have none of these (no menu item, link or screen). */
export const MONEY_SECTIONS: ReadonlySet<Section> = new Set<Section>(['withdrawals', 'deposits', 'sms', 'crypto', 'withdraw-rules', 'payments']);

/** Whether an admin of this level may open a section (support admins: everything but money). */
export const sectionAllowed = (id: Section | 'home', level: string | null | undefined) =>
  id === 'home' || level !== 'support' || !MONEY_SECTIONS.has(id);

/** The sidebar menu, grouped by what each section is for. */
export const GROUPS: { title: string; items: (Section | 'home')[] }[] = [
  { title: 'Overview', items: ['home', 'audit'] },
  { title: 'Money', items: ['withdrawals', 'deposits', 'sms', 'crypto'] },
  { title: 'Players', items: ['players', 'devices'] },
  { title: 'Play & earn', items: ['games', 'plans', 'rewards'] },
  { title: 'Rules & settings', items: ['withdraw-rules', 'payments', 'security', 'app'] },
];

export const isSection = (value: string | null): value is Section => value !== null && Object.hasOwn(SECTIONS, value);

/** The section a ?s= value opens. Old links keep working: 'support' is now 'security'. */
export function toSection(raw: string | null): Section | null {
  if (raw === 'support') return 'security';
  return isSection(raw) ? raw : null;
}

/** The menu group a section is in. */
export function groupOf(id: Section | 'home') {
  return GROUPS.find((g) => g.items.includes(id))?.title ?? '';
}
