'use client';

import { usePathname, useRouter } from 'next/navigation';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { rpc, setSessionLostHandler } from '@/lib/api';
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
  depositMethods: { momo: boolean; crypto: boolean };
  withdrawLimits: { min: number; max: number; feeRate: number };
  withdrawRequiresDeposit: boolean;
  /** Hours (platform time zone) when withdrawals can be requested: start until end. */
  withdrawHours: { start: number; end: number };
  /** Times bonus money must be bet before it can be withdrawn (0 = no lock). */
  bonusWagering: number;
  /** Stakes per round, and the house edge (share of the stakes kept on average; null if not set). */
  gameLimits: Record<'aviator' | 'red_or_black' | 'bottle_flip', { min: number; max: number; edge: number | null }>;
  supportContacts: { whatsapp: string; telegram: string; liveChatUrl: string };
};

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
  depositMethods: { momo: true, crypto: true },
  withdrawLimits: { min: 20, max: 20000, feeRate: 0.01 },
  withdrawRequiresDeposit: true,
  withdrawHours: { start: 0, end: 24 },
  bonusWagering: 0,
  gameLimits: {
    aviator: { min: 1, max: 1000, edge: null },
    red_or_black: { min: 1, max: 5000, edge: null },
    bottle_flip: { min: 1, max: 2000, edge: null },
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
  const game = (v: unknown, fallback: { min: number; max: number }) => {
    const edge = obj(v).edge;
    return { ...limits(v, fallback), edge: typeof edge === 'number' && Number.isFinite(edge) ? edge : null };
  };
  const momo = obj(raw.momo_accounts);
  const account = (key: 'mtn' | 'telecel' | 'at') => ({
    number: String(obj(momo[key]).number ?? ''),
    name: String(obj(momo[key]).name ?? ''),
    enabled: obj(momo[key]).enabled !== false,
  });
  const crypto = obj(raw.crypto_addresses);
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
      aviator: game(games.aviator, d.gameLimits.aviator),
      red_or_black: game(games.red_or_black, d.gameLimits.red_or_black),
      bottle_flip: game(games.bottle_flip, d.gameLimits.bottle_flip),
    },
    supportContacts: {
      whatsapp: String(support.whatsapp ?? ''),
      telegram: String(support.telegram ?? ''),
      liveChatUrl: String(support.live_chat_url ?? ''),
    },
  };
}

type Online = { total: number; games: Record<string, number> };

type AppState = {
  /** The signed-in player, once loaded and the device check has passed. */
  profile: Profile | null;
  /** Wallet balance in GHS; null until loaded. */
  balance: number | null;
  settings: Settings;
  online: Online;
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
 * settings and who's online. Sends the visitor back to the login page if the session is
 * gone, the device check fails or the account is suspended.
 */
export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const isPublic = PUBLIC_PAGES.includes(pathname);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [balance, setBalanceState] = useState<number | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [online, setOnline] = useState<Online>({ total: 0, games: {} });
  const presence = useRef<RealtimeChannel | null>(null);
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

  // Who's online and which game they're on (Supabase Realtime Presence).
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    const channel = supabase.channel('apex:online', { config: { presence: { key: userId } } });
    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState<{ g?: string | null }>();
        const games: Record<string, number> = {};
        const keys = Object.keys(state);
        for (const key of keys) {
          const playing = new Set(state[key].map((meta) => meta.g).filter((g): g is string => Boolean(g)));
          playing.forEach((g) => (games[g] = (games[g] ?? 0) + 1));
        }
        setOnline({ total: keys.length, games });
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void channel.track({ g: gameFromPath(pathRef.current) });
      });
    presence.current = channel;
    return () => {
      presence.current = null;
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  useEffect(() => {
    pathRef.current = pathname;
    void presence.current?.track({ g: gameFromPath(pathname) });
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

  const value = useMemo<AppState>(
    () => ({ profile, balance, settings, online, setBalance, refresh, signOut }),
    [profile, balance, settings, online, setBalance, refresh, signOut],
  );

  return <AppContext value={value}>{children}</AppContext>;
}
