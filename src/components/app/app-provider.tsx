'use client';

import { usePathname, useRouter } from 'next/navigation';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isDifficulty, type Difficulty } from '@/components/games/bottle-physics';
import { rpc, setSessionLostHandler } from '@/lib/api';
import { currencyOf, freshRates, makeMoney, savedRates, type Money, type Rates } from '@/lib/currency';
import { verifyDeviceOnce } from '@/lib/device/verify';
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
  status: 'active' | 'suspended';
  tier: string;
  created_at: string;
};

type Me = Profile & { balance: number; session_verified: boolean };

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
  /** Hours (platform time zone) when withdrawals can be requested: start until end. */
  withdrawHours: { start: number; end: number };
  /** Times bonus money must be bet before it can be withdrawn (0 = no lock). */
  bonusWagering: number;
  /**
   * Stakes per round and each game's odds: the win chance (Aviator: of flying past 2x; Bottle
   * Flip: that an upright landing stays standing), what a win pays and Bottle Flip's difficulty.
   */
  gameLimits: Record<GameKey, GameLimits>;
  supportContacts: { whatsapp: string; telegram: string; liveChatUrl: string };
};

export type GameKey = 'aviator' | 'red_or_black' | 'bottle_flip';
export type GameLimits = { min: number; max: number; winChance: number; payout: number; difficulty: Difficulty };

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
  withdrawHours: { start: 0, end: 24 },
  bonusWagering: 0,
  gameLimits: {
    aviator: { min: 1, max: 1000, winChance: 0.485, payout: 2, difficulty: 'normal' },
    red_or_black: { min: 1, max: 5000, winChance: 0.5, payout: 1.9, difficulty: 'normal' },
    bottle_flip: { min: 1, max: 2000, winChance: 0.475, payout: 2, difficulty: 'normal' },
  },
  supportContacts: { whatsapp: '', telegram: '', liveChatUrl: '' },
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});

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
    withdrawHours: { start: num(hours.start, d.withdrawHours.start), end: num(hours.end, d.withdrawHours.end) },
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
  signOut: () => Promise<void>;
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
 * is gone, the device check fails or the account is suspended.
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
    setProfile({
      id: me.id,
      full_name: me.full_name,
      phone: me.phone,
      country_code: me.country_code,
      timezone: me.timezone,
      referral_code: me.referral_code,
      role: me.role,
      status: me.status,
      tier: me.tier,
      created_at: me.created_at,
    });
    setBalanceState(num(me.balance));
  }, [leave]);

  useEffect(() => {
    rpc<Raw>('get_public_settings')
      .then((raw) => setSettings(parseSettings(raw ?? {})))
      .catch(() => {});
  }, []);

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

  const signOut = useCallback(async () => {
    leaving.current = true;
    // This device only; the player's other devices stay logged in.
    await createClient().auth.signOut({ scope: 'local' }).catch(() => {});
    clear();
    router.replace('/login');
  }, [router, clear]);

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
