'use client';

import type { RealtimeChannel } from '@supabase/supabase-js';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isDifficulty, type Difficulty } from '@/components/games/bottle-physics';
import { onApiError, rpc, setSessionLostHandler } from '@/lib/api';
import { currencyOf, freshRates, makeMoney, savedRates, type Money, type Rates } from '@/lib/currency';
import { verifyDeviceOnce } from '@/lib/device/verify';
import { emitAllLive, emitLive, isLiveTopic, setLiveStatus, useLive } from '@/lib/live';
import { num } from '@/lib/money';
import { createClient } from '@/utils/supabase/client';

export type Profile = {
  id: string;
  full_name: string;
  phone: string;
  country_code: string;
  timezone: string;
  referral_code: string;
  role: 'player' | 'admin';
  /** For admins: 'owner', 'main' or 'support' (missing on an older database). */
  admin_level?: 'owner' | 'main' | 'support' | null;
  status: 'active' | 'suspended';
  tier: string;
  created_at: string;
  /** An admin has put this player's playing on hold, with an optional message for them (missing on an older database). */
  play_held?: boolean;
  play_hold_reason?: string | null;
};

type Me = Profile & { balance: number; session_verified: boolean };

export type WithdrawMethod = 'mtn' | 'telecel' | 'at' | 'usdt_trc20' | 'usdt_bep20';
export const WITHDRAW_METHODS: readonly WithdrawMethod[] = ['mtn', 'telecel', 'at', 'usdt_trc20', 'usdt_bep20'];

/** The admin's withdrawal rules (withdraw_rules). The server enforces the same rules. */
export type WithdrawRules = {
  /** Every request refused for now, with pauseMessage shown to players. */
  paused: boolean;
  pauseMessage: string;
  /** Requests a player may have waiting at once. */
  maxPending: number;
  /** Requests (waiting or paid) per day; 0 = no limit. */
  dailyCount: number;
  /** GHS requested per day; 0 = no limit. */
  dailyAmount: number;
  /** Minutes to wait between two requests. */
  cooldownMinutes: number;
  /** How old an account must be before it can withdraw. */
  minAccountAgeHours: number;
  /** Times deposits must be bet before they can be withdrawn (0 = no rule). */
  depositWagering: number;
  /** Payout methods that take requests. */
  methods: Record<WithdrawMethod, boolean>;
};

export type Settings = {
  fxGhsPerUsd: number;
  checkInRewards: number[];
  referralTarget: number;
  referralBonus: number;
  depositLimits: { min: number; max: number };
  cryptoDepositMinUsd: number;
  momoAccounts: Record<'mtn' | 'telecel' | 'at', { number: string; name: string; enabled: boolean }>;
  cryptoAddresses: Record<'TRC20' | 'BEP20' | 'ERC20' | 'BTC', string>;
  /**
   * Automatic USDT: networks where each player gets their own deposit address and withdrawals are
   * paid by the server every day at payoutHour (platform time), less networkFee USDT.
   */
  cryptoAuto: { networks: { TRC20: boolean; BEP20: boolean }; payoutHour: number; networkFee: { TRC20: number; BEP20: number } };
  depositMethods: { momo: boolean; crypto: boolean };
  withdrawLimits: { min: number; max: number; feeRate: number };
  withdrawRequiresDeposit: boolean;
  /** Hours (platform time zone) when withdrawals can be requested: start until end, on `days` (0 = Sunday). */
  withdrawHours: { start: number; end: number; days: number[] };
  withdrawRules: WithdrawRules;
  /** Times bonus money must be bet before it can be withdrawn (0 = no lock). */
  bonusWagering: number;
  /**
   * Stakes per round and each game's odds: the win chance (Aviator: of flying past 2x; Bottle
   * Flip: that an upright landing stays standing), what a win pays and Bottle Flip's difficulty.
   */
  gameLimits: Record<GameKey, GameLimits>;
  supportContacts: { whatsapp: string; telegram: string; liveChatUrl: string };
  /** Whether new accounts can sign up; `message` is shown on the sign-up page when not. */
  signupStatus: { open: boolean; message: string };
  /** Maintenance mode: players see `message` instead of the app, admins keep working. */
  maintenance: { enabled: boolean; message: string };
  /** A banner for every player. `link` is '', a path in the app or an https:// address. */
  announcement: { enabled: boolean; text: string; tone: 'info' | 'warning' | 'promo'; link: string };
  /** The admin's own questions and answers, shown before the built-in ones (when showBuiltin). */
  faq: { showBuiltin: boolean; items: { q: string; a: string }[] };
};

export type GameKey = 'aviator' | 'red_or_black' | 'bottle_flip';
export type GameLimits = { min: number; max: number; winChance: number; payout: number; difficulty: Difficulty };

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const DEFAULT_SETTINGS: Settings = {
  fxGhsPerUsd: 14.6,
  checkInRewards: [1, 2, 3, 5, 8, 10, 20],
  referralTarget: 10,
  referralBonus: 75,
  depositLimits: { min: 10, max: 20000 },
  cryptoDepositMinUsd: 10,
  momoAccounts: {
    mtn: { number: '', name: '', enabled: true },
    telecel: { number: '', name: '', enabled: true },
    at: { number: '', name: '', enabled: true },
  },
  cryptoAddresses: { TRC20: '', BEP20: '', ERC20: '', BTC: '' },
  cryptoAuto: { networks: { TRC20: false, BEP20: false }, payoutHour: 16, networkFee: { TRC20: 2, BEP20: 0.1 } },
  depositMethods: { momo: true, crypto: true },
  withdrawLimits: { min: 20, max: 20000, feeRate: 0.01 },
  withdrawRequiresDeposit: true,
  withdrawHours: { start: 0, end: 24, days: EVERY_DAY },
  withdrawRules: {
    paused: false,
    pauseMessage: '',
    maxPending: 3,
    dailyCount: 0,
    dailyAmount: 0,
    cooldownMinutes: 0,
    minAccountAgeHours: 0,
    depositWagering: 0,
    methods: { mtn: true, telecel: true, at: true, usdt_trc20: true, usdt_bep20: true },
  },
  bonusWagering: 0,
  gameLimits: {
    aviator: { min: 5, max: 1000, winChance: 0.485, payout: 2, difficulty: 'normal' },
    red_or_black: { min: 5, max: 5000, winChance: 0.5, payout: 1.9, difficulty: 'normal' },
    bottle_flip: { min: 5, max: 2000, winChance: 0.475, payout: 2, difficulty: 'normal' },
  },
  supportContacts: { whatsapp: '', telegram: '', liveChatUrl: '' },
  signupStatus: { open: true, message: '' },
  maintenance: { enabled: false, message: '' },
  announcement: { enabled: false, text: '', tone: 'info', link: '' },
  faq: { showBuiltin: true, items: [] },
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Withdrawal days: distinct 0..6 (0 = Sunday); every day when missing or empty. */
function parseDays(v: unknown): number[] {
  if (!Array.isArray(v)) return EVERY_DAY;
  const days = [...new Set(v.map((d) => num(d, -1)))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length > 0 ? days.sort((a, b) => a - b) : EVERY_DAY;
}

/** '' unless `v` is a path in the app or an https:// address (never javascript:, data: or //host). */
function safeLink(v: unknown): string {
  const link = str(v).trim();
  if (/^\/(?!\/)[A-Za-z0-9/_?=&.-]*$/.test(link)) return link;
  if (link.length > 300 || !/^https:\/\//i.test(link)) return '';
  try {
    return new URL(link).protocol === 'https:' ? link : '';
  } catch {
    return '';
  }
}

function parseSettings(raw: Raw): Settings {
  const d = DEFAULT_SETTINGS;
  const limits = (v: unknown, fallback: { min: number; max: number }) => ({
    min: num(obj(v).min, fallback.min),
    max: num(obj(v).max, fallback.max),
  });
  // Before the odds migration a game only had a house edge; its win chance and payout follow from it.
  const game = (key: GameKey, v: unknown): GameLimits => {
    const g = obj(v);
    const fallback = d.gameLimits[key];
    const edge = typeof g.edge === 'number' ? g.edge : null;
    const winChance =
      typeof g.win_chance === 'number' ? g.win_chance : edge === null || key === 'red_or_black' ? fallback.winChance : (1 - edge) / 2;
    const payout =
      typeof g.payout === 'number' ? g.payout : key === 'red_or_black' && edge !== null ? Math.round(200 * (1 - edge)) / 100 : fallback.payout;
    return { ...limits(g, fallback), winChance, payout, difficulty: isDifficulty(g.difficulty) ? g.difficulty : 'normal' };
  };
  const momo = obj(raw.momo_accounts);
  const account = (key: 'mtn' | 'telecel' | 'at') => ({
    number: String(obj(momo[key]).number ?? ''),
    name: String(obj(momo[key]).name ?? ''),
    enabled: obj(momo[key]).enabled !== false,
  });
  const crypto = obj(raw.crypto_addresses);
  const auto = obj(raw.crypto_auto);
  const autoNetworks = obj(auto.networks);
  const autoFees = obj(auto.network_fee);
  const games = obj(raw.game_limits);
  const withdraw = obj(raw.withdraw_limits);
  const hours = obj(raw.withdraw_hours);
  const methods = obj(raw.deposit_methods);
  const support = obj(raw.support_contacts);
  // Keys added by the admin-control migration; an older database has none of them.
  const rules = obj(raw.withdraw_rules);
  const payoutMethods = obj(rules.methods);
  const r = d.withdrawRules;
  const signup = obj(raw.signup_status);
  const maintenance = obj(raw.maintenance);
  const announcement = obj(raw.announcement);
  const faq = obj(raw.faq);
  return {
    fxGhsPerUsd: num(raw.fx_ghs_per_usd, d.fxGhsPerUsd),
    checkInRewards: Array.isArray(raw.check_in_rewards) ? raw.check_in_rewards.map((v) => num(v)) : d.checkInRewards,
    referralTarget: num(raw.referral_target, d.referralTarget),
    referralBonus: num(raw.referral_bonus, d.referralBonus),
    depositLimits: limits(raw.deposit_limits, d.depositLimits),
    cryptoDepositMinUsd: num(raw.crypto_deposit_min_usd, d.cryptoDepositMinUsd),
    momoAccounts: { mtn: account('mtn'), telecel: account('telecel'), at: account('at') },
    cryptoAddresses: {
      TRC20: String(crypto.TRC20 ?? ''),
      BEP20: String(crypto.BEP20 ?? ''),
      ERC20: String(crypto.ERC20 ?? ''),
      BTC: String(crypto.BTC ?? ''),
    },
    cryptoAuto: {
      networks: { TRC20: autoNetworks.TRC20 === true, BEP20: autoNetworks.BEP20 === true },
      payoutHour: num(auto.payout_hour, d.cryptoAuto.payoutHour),
      networkFee: { TRC20: num(autoFees.TRC20, d.cryptoAuto.networkFee.TRC20), BEP20: num(autoFees.BEP20, d.cryptoAuto.networkFee.BEP20) },
    },
    withdrawLimits: {
      min: num(withdraw.min, d.withdrawLimits.min),
      max: num(withdraw.max, d.withdrawLimits.max),
      feeRate: num(withdraw.fee_rate, d.withdrawLimits.feeRate),
    },
    withdrawRequiresDeposit: raw.withdraw_requires_deposit !== false,
    depositMethods: { momo: methods.momo !== false, crypto: methods.crypto !== false },
    withdrawHours: {
      start: num(hours.start, d.withdrawHours.start),
      end: num(hours.end, d.withdrawHours.end),
      days: parseDays(hours.days),
    },
    withdrawRules: {
      paused: rules.paused === true,
      pauseMessage: str(rules.pause_message),
      maxPending: Math.max(1, num(rules.max_pending, r.maxPending)),
      dailyCount: Math.max(0, num(rules.daily_count, r.dailyCount)),
      dailyAmount: Math.max(0, num(rules.daily_amount, r.dailyAmount)),
      cooldownMinutes: Math.max(0, num(rules.cooldown_minutes, r.cooldownMinutes)),
      minAccountAgeHours: Math.max(0, num(rules.min_account_age_hours, r.minAccountAgeHours)),
      depositWagering: Math.max(0, num(rules.deposit_wagering, r.depositWagering)),
      methods: {
        mtn: payoutMethods.mtn !== false,
        telecel: payoutMethods.telecel !== false,
        at: payoutMethods.at !== false,
        usdt_trc20: payoutMethods.usdt_trc20 !== false,
        usdt_bep20: payoutMethods.usdt_bep20 !== false,
      },
    },
    bonusWagering: num(raw.bonus_wagering, d.bonusWagering),
    gameLimits: {
      aviator: game('aviator', games.aviator),
      red_or_black: game('red_or_black', games.red_or_black),
      bottle_flip: game('bottle_flip', games.bottle_flip),
    },
    supportContacts: {
      whatsapp: String(support.whatsapp ?? ''),
      telegram: String(support.telegram ?? ''),
      liveChatUrl: String(support.live_chat_url ?? ''),
    },
    signupStatus: { open: signup.open !== false, message: str(signup.message) },
    maintenance: { enabled: maintenance.enabled === true, message: str(maintenance.message) },
    announcement: {
      enabled: announcement.enabled === true && str(announcement.text).trim() !== '',
      text: str(announcement.text),
      tone: announcement.tone === 'warning' || announcement.tone === 'promo' ? announcement.tone : 'info',
      link: safeLink(announcement.link),
    },
    faq: {
      showBuiltin: faq.show_builtin !== false,
      items: (Array.isArray(faq.items) ? faq.items : [])
        .map((item) => ({ q: str(obj(item).q).trim(), a: str(obj(item).a).trim() }))
        .filter((item) => item.q !== '' && item.a !== '')
        .slice(0, 30),
    },
  };
}

type Counts = { total: number; games: Record<string, number> };
/** Players online and per game (slug). For admins these are the real numbers, and `shown` is what players see. */
export type Online = Counts & { real?: boolean; shown?: Counts };

function parseCounts(v: unknown): Counts {
  const games = obj(obj(v).games);
  return { total: num(obj(v).total), games: Object.fromEntries(Object.entries(games).map(([k, n]) => [k, num(n)])) };
}

function parseOnline(v: unknown): Online {
  const raw = obj(v);
  return raw.real === true ? { ...parseCounts(raw), real: true, shown: parseCounts(raw.shown) } : parseCounts(raw);
}

/** How often the app reports in (and refreshes the player counts). */
const HEARTBEAT_MS = 15_000;
/** Back after longer than this in another tab or app: every screen loads again. */
const LONG_HIDDEN_MS = 30_000;

let channelCount = 0;

/**
 * Listens to the new rows of one signal table through Supabase Realtime and keeps listening:
 * supabase-js rejoins by itself after errors and time-outs, and a channel the server closed is
 * opened again. The signal tables only ever get new rows (old ones are deleted in bulk, and those
 * deletes must not reach anyone), so only inserts are watched.
 * Every call gets its own channel name: supabase-js hands back a channel that is still closing
 * when a name is reused (React runs effects twice in development).
 */
function watchTable(name: string, table: string, filter: string | null, onRow: (row: Raw) => void, onLive?: (live: boolean) => void) {
  const supabase = createClient();
  let channel: RealtimeChannel | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = 0;
  const open = () => {
    const current = supabase.channel(`${name}#${++channelCount}`);
    channel = current;
    current
      .on(
        'postgres_changes',
        filter ? { event: 'INSERT', schema: 'public', table, filter } : { event: 'INSERT', schema: 'public', table },
        (payload) => onRow(obj(payload.new)),
      )
      .subscribe((state) => {
        if (channel !== current) return; // stopped or replaced
        if (state === 'SUBSCRIBED') {
          closed = 0;
          onLive?.(true);
          return;
        }
        onLive?.(false);
        if (state === 'CLOSED') {
          channel = null;
          retry = setTimeout(open, Math.min(60_000, 5_000 * 2 ** closed++));
        }
      });
  };
  open();
  return () => {
    clearTimeout(retry);
    const current = channel;
    channel = null;
    if (current) void supabase.removeChannel(current);
  };
}

type AppState = {
  /** The signed-in player, once loaded and the device check has passed. */
  profile: Profile | null;
  /** Wallet balance in GHS; null until loaded. */
  balance: number | null;
  settings: Settings;
  online: Online;
  /** How amounts are shown: the player's own currency (the ledger stays in GHS). */
  money: Money;
  /** Updates the balance right away from a function's result (Realtime confirms it). */
  setBalance: (balance: number) => void;
  refresh: () => Promise<void>;
  /** Logs out of this device; `next` is a page in the app to come back to after logging in. */
  signOut: (next?: string) => Promise<void>;
};

const AppContext = createContext<AppState | null>(null);

export function useApp() {
  const value = use(AppContext);
  if (!value) throw new Error('useApp must be used inside <AppProvider>');
  return value;
}

export function useWallet() {
  const { balance, setBalance, refresh, settings } = useApp();
  return { balance, setBalance, refresh, fx: settings.fxGhsPerUsd };
}

export const useSettings = () => useApp().settings;
export const useMoney = () => useApp().money;
export const useOnline = () => useApp().online;

/** Which game page a path is, for the "playing now" counts. */
function gameFromPath(path: string) {
  const match = path.match(/^\/games\/([a-z-]+)/);
  return match ? match[1] : null;
}

/** Pages that work without an account; nothing is loaded for them. */
export const PUBLIC_PAGES = ['/login', '/signup', '/about', '/support'];

/**
 * Loads the signed-in player for every app screen: profile, live wallet balance, public
 * settings and how many are playing. Sends the visitor back to the login page if the session
 * is gone, the device check fails or the account is suspended. Also runs the live signals
 * (src/lib/live.ts) that tell screens to load again when something changes on the server.
 */
export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const isPublic = PUBLIC_PAGES.includes(pathname);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [balance, setBalanceState] = useState<number | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [online, setOnline] = useState<Online>({ total: 0, games: {} });
  // Exchange rates saved on this device (none on the server), refreshed below when needed.
  const [rates, setRates] = useState<Rates | null>(savedRates);
  const heartbeat = useRef<(() => void) | null>(null);
  const pathRef = useRef(pathname);
  const leaving = useRef(false);
  const settingsRun = useRef(0);

  const clear = useCallback(() => {
    setProfile(null);
    setBalanceState(null);
  }, []);

  const leave = useCallback(
    async (reason: string) => {
      if (leaving.current) return;
      leaving.current = true;
      await createClient().auth.signOut({ scope: 'local' }).catch(() => {});
      clear();
      router.replace(`/login?reason=${encodeURIComponent(reason)}`);
    },
    [router, clear],
  );

  const refresh = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    if (!data.session) return leave('signed_out');
    let me: Me | null;
    try {
      me = await rpc<Me | null>('me');
    } catch {
      return; // network blip: keep what we have
    }
    if (!me) return leave('profile_missing');
    if (me.status !== 'active') return leave('account_suspended');
    if (!me.session_verified) {
      const check = await verifyDeviceOnce();
      if (!check.ok) return leave(check.reason);
    }
    const next: Profile = {
      id: me.id,
      full_name: me.full_name,
      phone: me.phone,
      country_code: me.country_code,
      timezone: me.timezone,
      referral_code: me.referral_code,
      role: me.role,
      // An admin's level (owner, main or support); missing on an older database.
      admin_level: me.role === 'admin' && ['owner', 'main', 'support'].includes(me.admin_level as string) ? me.admin_level : null,
      status: me.status,
      tier: me.tier,
      created_at: me.created_at,
      play_held: me.play_held === true,
      play_hold_reason: typeof me.play_hold_reason === 'string' && me.play_hold_reason.trim() ? me.play_hold_reason.trim() : null,
    };
    // Unchanged: keep the same object, so screens that depend on it don't run again.
    setProfile((current) => (current && JSON.stringify(current) === JSON.stringify(next) ? current : next));
    setBalanceState(num(me.balance));
  }, [leave]);

  const loadSettings = useCallback(() => {
    const run = ++settingsRun.current;
    rpc<Raw>('get_public_settings').then(
      (raw) => {
        if (run !== settingsRun.current) return; // a newer load is on its way
        const next = parseSettings(raw ?? {});
        setSettings((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      },
      () => {},
    );
  }, []);

  useEffect(loadSettings, [loadSettings]);
  // An admin changed a setting: players see it straight away.
  useLive('settings', loadSettings);
  // Refused for maintenance: load the settings again so the maintenance screen shows, even if
  // the live signal was missed (at most every 10 s).
  useEffect(() => {
    let last = 0;
    return onApiError((code) => {
      if (code !== 'maintenance' || Date.now() - last < 10_000) return;
      last = Date.now();
      loadSettings();
    });
  }, [loadSettings]);

  useEffect(() => {
    if (isPublic) return;
    leaving.current = false;
    setSessionLostHandler((reason) => void leave(reason));
    // Supabase reports the stored session as INITIAL_SESSION when we subscribe. Calls back into
    // Supabase are deferred out of the callback, which runs while the auth client holds its lock.
    const { data } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        setTimeout(() => void leave('signed_out'), 0);
      } else if (event === 'INITIAL_SESSION') {
        setTimeout(() => void (session ? refresh() : leave('signed_out')), 0);
      }
    });
    return () => {
      setSessionLostHandler(null);
      data.subscription.unsubscribe();
    };
  }, [isPublic, leave, refresh]);

  const userId = profile?.id;
  const isAdmin = profile?.role === 'admin';

  // Live signals for signed-in players and admins. A message says which topic changed; the screens
  // showing it load again. Everyone but admins asks for the public topics only, so admin-only
  // changes are never even checked for them. Visitors who aren't signed in get no Realtime
  // connection (each one would hold a connection); their pages load again when they come back.
  useEffect(() => {
    let wasOffline = false;
    let hiddenAt = 0;
    const stop = userId
      ? watchTable(
          'live-topics',
          'live_topics',
          isAdmin ? null : 'audience=eq.public',
          (row) => {
            if (isLiveTopic(row.topic) && row.topic !== 'me') emitLive(row.topic);
          },
          (live) => {
            setLiveStatus(live ? 'live' : 'offline');
            // Changes made while the connection was down never arrive: every screen loads again.
            if (live && wasOffline) emitAllLive();
            wasOffline = !live;
          },
        )
      : () => {};
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > LONG_HIDDEN_MS) emitAllLive();
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [userId, isAdmin]);

  // The player's own signal: one of their deposits, withdrawals or plans, or their account, changed.
  useEffect(() => {
    if (!userId) return;
    return watchTable(`live-user:${userId}`, 'live_user_signals', `user_id=eq.${userId}`, () => emitLive('me'));
  }, [userId]);

  // Load the player again: this also notices a suspended account or a session an admin signed
  // out (the session-lost handler then sends them to the login page).
  useLive('me', () => {
    if (userId && !isPublic) void refresh();
  });

  // Live balance: every ledger write updates the wallet row.
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`wallet:${userId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'wallets', filter: `user_id=eq.${userId}` },
        (payload) => {
          const next = num((payload.new as Raw).balance, NaN);
          if (Number.isFinite(next)) setBalanceState(next);
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  // Who's playing: the app tells the server which game screen it's on and gets back the counts
  // to show, every 15 s while the app is in view and on every screen change.
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    const beat = () => {
      rpc<unknown>('players_now', { p_game: gameFromPath(pathRef.current) }).then(
        (data) => alive && setOnline(parseOnline(data)),
        () => {},
      );
    };
    const onVisible = () => document.visibilityState === 'visible' && beat();
    heartbeat.current = beat;
    beat();
    const id = setInterval(() => document.visibilityState === 'visible' && beat(), HEARTBEAT_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      heartbeat.current = null;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId]);

  useEffect(() => {
    pathRef.current = pathname;
    heartbeat.current?.();
  }, [pathname]);

  const signOut = useCallback(
    async (next?: string) => {
      leaving.current = true;
      // This device only; the player's other devices stay logged in.
      await createClient().auth.signOut({ scope: 'local' }).catch(() => {});
      clear();
      const back = typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : null;
      router.replace(back ? `/login?next=${encodeURIComponent(back)}` : '/login');
    },
    [router, clear],
  );

  const setBalance = useCallback((next: number) => {
    if (Number.isFinite(next)) setBalanceState(next);
  }, []);

  // Amounts in the player's own currency; cedis until the profile is loaded.
  const currency = profile ? currencyOf(profile.country_code) : 'GHS';
  const needsRates = currency !== 'GHS' && currency !== 'USD';
  useEffect(() => {
    if (!needsRates) return;
    let alive = true;
    void freshRates().then((next) => {
      if (alive && next) setRates(next);
    });
    return () => {
      alive = false;
    };
  }, [needsRates]);
  const money = useMemo(() => makeMoney(currency, settings.fxGhsPerUsd, rates), [currency, settings.fxGhsPerUsd, rates]);

  const value = useMemo<AppState>(
    () => ({ profile, balance, settings, online, money, setBalance, refresh, signOut }),
    [profile, balance, settings, online, money, setBalance, refresh, signOut],
  );

  return <AppContext value={value}>{children}</AppContext>;
}
