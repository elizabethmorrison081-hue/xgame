import type { IconName } from '@/components/icon-names';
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

export type Section =
  | 'withdrawals'
  | 'deposits'
  | 'crypto'
  | 'sms'
  | 'players'
  | 'devices'
  | 'games'
  | 'plans'
  | 'rewards'
  | 'payments'
  | 'withdraw-rules'
  | 'support';

type SectionInfo = {
  label: string;
  icon: IconName;
  /** One line on the dashboard tile and under the section's title. */
  blurb: string;
  /** Count shown on the tile: things waiting for the admin. */
  badge?: (o: Overview) => number;
};

export const SECTIONS: Record<Section, SectionInfo> = {
  withdrawals: {
    label: 'Withdrawals',
    icon: 'arrow_outward',
    blurb: 'Approve or decline requests: one, a selection or all. Approved USDT is sent for you; mobile money you send by hand.',
    badge: (o) => num(o.pending_withdrawals) + num(o.crypto_attention),
  },
  deposits: {
    label: 'Deposits',
    icon: 'add_card',
    blurb: 'Payments that did not confirm themselves. Check and approve.',
    badge: (o) => num(o.pending_deposits),
  },
  crypto: {
    label: 'Crypto wallets',
    icon: 'account_balance_wallet',
    blurb: 'Automatic USDT: deposit addresses, the daily payouts, wallet balances and the scheduler.',
  },
  sms: {
    label: 'Payment SMS',
    icon: 'chat',
    blurb: 'MoMo messages from your merchant phones that matched no deposit.',
    badge: (o) => num(o.unmatched_sms),
  },
  players: { label: 'Players', icon: 'groups', blurb: 'Find a player, see their money and history, suspend or credit them.' },
  devices: { label: 'Devices', icon: 'devices', blurb: 'Sign-ups and logins refused by the device and country checks.' },
  games: { label: 'Games', icon: 'sports_esports', blurb: 'Win chance, difficulty and stakes for each game, real results and live players.' },
  plans: { label: 'Investment plans', icon: 'savings', blurb: 'The packages players buy: price, daily income and days.' },
  rewards: { label: 'Rewards & promo codes', icon: 'redeem', blurb: 'Daily check-in, referral bonus and promo codes.' },
  payments: { label: 'Payment methods', icon: 'payments', blurb: 'MoMo numbers, crypto addresses and deposit limits.' },
  'withdraw-rules': { label: 'Withdrawal rules', icon: 'schedule', blurb: 'Limits, fee, opening hours and bonus wagering.' },
  support: { label: 'Support & security', icon: 'verified_user', blurb: 'Support contacts, sign-up checks and time zone.' },
};

/** The dashboard's menu, in the order money and players flow through the app. */
export const GROUPS: { title: string; sections: Section[] }[] = [
  { title: 'Money in and out', sections: ['withdrawals', 'deposits', 'crypto', 'sms'] },
  { title: 'Players', sections: ['players', 'devices'] },
  { title: 'Games and plans', sections: ['games', 'plans', 'rewards'] },
  { title: 'Settings', sections: ['payments', 'withdraw-rules', 'support'] },
];

export const isSection = (value: string | null): value is Section => value !== null && value in SECTIONS;
