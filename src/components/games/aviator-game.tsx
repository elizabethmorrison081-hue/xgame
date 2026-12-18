'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import aviatorSky from '@/assets/art/aviator-sky.svg';
import { AnnouncementBanner } from '@/components/app/announcement-banner';
import { useApp, useMoney } from '@/components/app/app-provider';
import { BrandMark } from '@/components/brand-logo';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { ApiError, errorCode, friendlyMessage } from '@/lib/errors';
import { num } from '@/lib/money';
import { playSound, setSoundSettings, useMusic, usePreloadSounds, useSoundSettings, type Playing } from '@/lib/sound';
import { AVIATOR, AVIATOR_MUSIC, AVIATOR_PRELOAD } from './game-sounds';
import { PausedNotice } from './paused-notice';
import { StakeInput } from './stake-input';
import { useGamePause } from './use-games-catalog';

// Rounds run on the server and are shared by every player. The multiplier grows as
// e^(0.09 t) with t in seconds (2x after ~7.7 s). The crash point stays on the server until
// the plane flies away; the page polls for it and cash-outs are priced by the server clock.
const GROWTH_PER_MS = 0.00009;
const WAIT_MS = 5000;
const CLIMB_MS = 12000;

const multiplierAt = (ms: number) => Math.floor(Math.exp(GROWTH_PER_MS * Math.max(0, ms)) * 100) / 100;

/** Multiplier colours: Ice-blue under 2x, Lime from 2x, Amber from 10x. */
function historyColor(m: number) {
  if (m < 2) return 'text-secondary';
  if (m < 10) return 'text-primary';
  return 'text-tertiary';
}

/** Where the plane sits, in % of the scene, after `ms` of flight. */
function planePosition(ms: number) {
  const p = Math.min(ms / CLIMB_MS, 1);
  let x = 4 + 42 * p;
  let y = 94 - 34 * Math.pow(p, 1.8);
  if (ms > CLIMB_MS) {
    const b = (ms - CLIMB_MS) / 1000;
    x += Math.sin(b * 1.3) * 2.5;
    y += Math.sin(b * 1.7) * 4;
  }
  return { x, y };
}

type Phase = 'waiting' | 'flying' | 'crashed';

type ServerRound = {
  id: number;
  betting_opens_at: number;
  flight_starts_at: number;
  phase: Phase;
  crash_point?: number;
  crash_at?: number;
  ends_at?: number;
};

type PublicBet = {
  id: number;
  user: string;
  amount: number;
  status: 'placed' | 'cashed' | 'lost' | 'queued';
  cashout_multiplier: number | null;
  payout: number;
  mine: boolean;
};

type MyBet = {
  id: number;
  slot: 0 | 1;
  round_id: number | null;
  amount: number;
  auto_cashout: number | null;
  status: 'queued' | 'placed' | 'cashed' | 'lost' | 'cancelled';
  cashout_multiplier: number | null;
  payout: number;
};

type AviatorState = {
  server_time: number;
  round: ServerRound;
  history: number[];
  /** The biggest bets of the round (the player's own first). */
  bets: PublicBet[];
  /** All bets in the round, how many have cashed out and what they won (more than `bets` lists). */
  bets_total?: number;
  bets_cashed?: number;
  bets_win?: number;
  /** The chance a round flies past 2x. */
  win_chance?: number;
  previous: { id: number; crash_point: number; bets: PublicBet[] } | null;
  mine: MyBet[];
  balance: number;
};

type HistoryBet = { id: number; round_id: number; amount: number; status: 'cashed' | 'lost'; cashout_multiplier: number | null; payout: number };

/** What each of the two bet panels is set to on this device. */
type SlotSettings = { amount: number; tab: 'bet' | 'auto'; autoBet: boolean; autoCashout: boolean; autoCashoutAt: number };

type Frame = { phase: Phase; waitLeft: number; flightMs: number; crashedMs: number; multiplier: number };

/** As kept: the stake is null until the player sets one. */
type SlotState = Omit<SlotSettings, 'amount'> & { amount: number | null };
const START_SLOT: SlotState = { amount: null, tab: 'bet', autoBet: false, autoCashout: false, autoCashoutAt: 2 };

export function AviatorGame() {
  const { profile, balance, setBalance, online, settings, money } = useApp();
  const limits = settings.gameLimits.aviator;
  // Paused by an admin, play on hold or maintenance: no new bets; rounds keep flying and bets
  // already placed can cash out.
  const { paused, reason, holdReason, recheck } = useGamePause('aviator');
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [myHistory, setMyHistory] = useState<HistoryBet[] | null>(null);
  const [state, setState] = useState<AviatorState | null>(null);
  const [frame, setFrame] = useState<Frame>({ phase: 'waiting', waitLeft: 1, flightMs: 0, crashedMs: 0, multiplier: 1 });
  const [slotState, setSlots] = useState<SlotState[]>([START_SLOT, START_SLOT]);
  // Paused: auto bet stops (as when a bet is refused), so it doesn't start betting by itself later.
  const [pausedBefore, setPausedBefore] = useState(paused);
  if (pausedBefore !== paused) {
    setPausedBefore(paused);
    if (paused) setSlots((all) => all.map((s) => (s.autoBet ? { ...s, autoBet: false } : s)));
  }
  // Stakes not set yet: a round amount in the player's currency, about 1 cedi.
  const startAmount = Math.min(limits.max, Math.max(limits.min, money.toGhs(money.nice(5))));
  const slots = useMemo<SlotSettings[]>(
    () => slotState.map((s) => ({ ...s, amount: s.amount ?? startAmount })),
    [slotState, startAmount],
  );
  const [showSecond, setShowSecond] = useState(true);
  const [listTab, setListTab] = useState<'all' | 'previous' | 'top'>('all');
  const [pending, setPending] = useState<[boolean, boolean]>([false, false]);
  const [connection, setConnection] = useState<'ok' | 'retrying'>('ok');
  const [toast, setToast] = useState<{ id: number; text: string; win?: string; tone: 'win' | 'error' } | null>(null);

  // Clock offset (server - local) taken from the fastest round trip seen so far.
  const clock = useRef({ offset: 0, rtt: Infinity });
  const stateRef = useRef<AviatorState | null>(null);
  const slotsRef = useRef(slots);
  const pollNow = useRef<() => void>(() => {});
  const announced = useRef(new Set<number>());
  const autoBetRound = useRef<[number, number]>([0, 0]);
  const toastIds = useRef(0);
  const sound = useSoundSettings();

  usePreloadSounds(AVIATOR_PRELOAD);
  useMusic(AVIATOR_MUSIC);

  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = useCallback((text: string, tone: 'win' | 'error', win?: string) => {
    setToast({ id: ++toastIds.current, text, win, tone });
  }, []);

  // Poll the shared round: quickly while the plane is in the air, slower otherwise.
  useEffect(() => {
    if (!profile) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(poll, ms);
    };

    async function poll() {
      const sent = Date.now();
      try {
        const next = await rpc<AviatorState>('aviator_state');
        if (!alive) return;
        const received = Date.now();
        const rtt = received - sent;
        if (rtt <= clock.current.rtt * 1.5 || !Number.isFinite(clock.current.rtt)) {
          clock.current = { offset: num(next.server_time) - (sent + received) / 2, rtt: Math.min(rtt, clock.current.rtt) };
        }
        stateRef.current = next;
        setState(next);
        setBalance(num(next.balance));
        setConnection('ok');
        failures = 0;

        const now = Date.now() + clock.current.offset;
        const r = next.round;
        let delay = 1000;
        if (r.phase === 'flying') delay = 300;
        else if (r.phase === 'crashed' && r.ends_at) delay = Math.min(1000, Math.max(60, r.ends_at - now + 60));
        else if (r.phase === 'waiting') delay = Math.min(1000, Math.max(60, r.flight_starts_at - now + 40));
        schedule(delay);
      } catch {
        if (!alive) return;
        failures += 1;
        setConnection('retrying');
        schedule(Math.min(5000, 500 * 2 ** failures));
      }
    }

    pollNow.current = () => schedule(0);
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      pollNow.current = () => {};
    };
  }, [profile, setBalance]);

  // Animation frame: phase and multiplier from the server's timeline, with the take-off and
  // fly-away sounds as each flight starts and ends.
  useEffect(() => {
    let raf = 0;
    let seen: { round: number; phase: Phase } | null = null;
    let takeOff: Playing | null = null;
    const tick = () => {
      const s = stateRef.current;
      if (s) {
        const now = Date.now() + clock.current.offset;
        const r = s.round;
        const crashAt = r.crash_at;
        let next: Frame;
        if (crashAt !== undefined && (now >= crashAt || r.phase === 'crashed')) {
          next = {
            phase: 'crashed',
            waitLeft: 0,
            flightMs: Math.max(0, crashAt - r.flight_starts_at),
            crashedMs: Math.max(0, now - crashAt),
            multiplier: num(r.crash_point, 1),
          };
        } else if (now >= r.flight_starts_at) {
          const flightMs = now - r.flight_starts_at;
          next = { phase: 'flying', waitLeft: 0, flightMs, crashedMs: 0, multiplier: multiplierAt(flightMs) };
        } else {
          next = { phase: 'waiting', waitLeft: Math.min(1, (r.flight_starts_at - now) / WAIT_MS), flightMs: 0, crashedMs: 0, multiplier: 1 };
        }
        // Only changes seen live make a sound: not the moment the page opened on, nor one long past
        // (a slow connection, or coming back to the tab).
        if (seen && (seen.round !== r.id || seen.phase !== next.phase)) {
          if (next.phase === 'flying' && next.flightMs < 1500) {
            takeOff = playSound(AVIATOR.takeOff);
          } else if (next.phase === 'crashed' && next.crashedMs < 3000) {
            takeOff?.stop(0.15);
            playSound(AVIATOR.flewAway);
          }
        }
        seen = { round: r.id, phase: next.phase };
        setFrame(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      takeOff?.stop();
    };
  }, []);

  const mine = useMemo(() => state?.mine ?? [], [state]);
  const liveBet = (slot: number) => mine.find((b) => b.slot === slot && (b.status === 'queued' || b.status === 'placed'));

  // Toast for bets the server cashed out automatically.
  useEffect(() => {
    for (const bet of mine) {
      if (bet.status === 'cashed' && bet.auto_cashout !== null && !announced.current.has(bet.id)) {
        announced.current.add(bet.id);
        playSound(AVIATOR.cashOut);
        showToast(
          `You have cashed out! ${num(bet.cashout_multiplier).toFixed(2)}x`,
          'win',
          `Win ${money.format(num(bet.payout))}`,
        );
      }
    }
  }, [mine, showToast, money]);

  const placeBet = useCallback(
    async (slot: 0 | 1) => {
      const settingsForSlot = slotsRef.current[slot];
      setPending((p) => (slot === 0 ? [true, p[1]] : [p[0], true]));
      try {
        const result = await rpc<{ balance: number }>('aviator_bet', {
          p_slot: slot,
          p_amount: settingsForSlot.amount,
          p_auto_cashout: settingsForSlot.autoCashout ? settingsForSlot.autoCashoutAt : null,
        });
        setBalance(num(result.balance));
      } catch (err) {
        showToast(friendlyMessage(err), 'error');
        if (settingsForSlot.autoBet) setSlots((all) => all.map((s, i) => (i === slot ? { ...s, autoBet: false } : s)));
        // Paused or put on hold while this page was open: show it straight away.
        if (errorCode(err) === 'game_paused' || errorCode(err) === 'play_held') recheck();
      } finally {
        setPending((p) => (slot === 0 ? [false, p[1]] : [p[0], false]));
        pollNow.current();
      }
    },
    [setBalance, showToast, recheck],
  );

  // Auto bet: place the panel's bet once at the start of each round's betting window.
  useEffect(() => {
    if (!state || state.round.phase !== 'waiting' || paused) return;
    ([0, 1] as const).forEach((slot) => {
      if (slot === 1 && !showSecond) return;
      const settingsForSlot = slots[slot];
      if (!settingsForSlot.autoBet || autoBetRound.current[slot] === state.round.id) return;
      if (state.mine.some((b) => b.slot === slot && (b.status === 'queued' || b.status === 'placed'))) return;
      autoBetRound.current[slot] = state.round.id;
      void placeBet(slot);
    });
  }, [state, slots, showSecond, placeBet, paused]);

  async function pressMain(slot: 0 | 1) {
    const bet = liveBet(slot);
    if (!bet) return paused ? undefined : placeBet(slot);
    setPending((p) => (slot === 0 ? [true, p[1]] : [p[0], true]));
    try {
      if (bet.status === 'placed' && frame.phase === 'flying') {
        const result = await rpc<{ bet: MyBet; balance: number }>('aviator_cashout', { p_bet: bet.id });
        setBalance(num(result.balance));
        announced.current.add(result.bet.id);
        playSound(AVIATOR.cashOut);
        showToast(
          `You have cashed out! ${num(result.bet.cashout_multiplier).toFixed(2)}x`,
          'win',
          `Win ${money.format(num(result.bet.payout))}`,
        );
      } else {
        const result = await rpc<{ balance: number }>('aviator_cancel', { p_bet: bet.id });
        setBalance(num(result.balance));
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : friendlyMessage('server_error'), 'error');
    } finally {
      setPending((p) => (slot === 0 ? [false, p[1]] : [p[0], false]));
      pollNow.current();
    }
  }

  function updateSlot(index: number, patch: Partial<SlotSettings>) {
    setSlots((all) => all.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  async function openHistory() {
    setHistoryOpen(true);
    setMenuOpen(false);
    try {
      setMyHistory(await rpc<HistoryBet[]>('aviator_history', { p_limit: 30 }));
    } catch {
      setMyHistory([]);
    }
  }

  const { phase, multiplier } = frame;
  const plane = planePosition(frame.flightMs);
  const flyAway = phase === 'crashed' ? frame.crashedMs / 6 : 0;
  const history = (state?.history ?? []).map((m) => num(m));
  const bets = state?.bets ?? [];
  const cashedBets = bets.filter((b) => b.status === 'cashed');
  const betCount = Math.max(bets.length, num(state?.bets_total, bets.length));
  const cashedCount = Math.max(cashedBets.length, num(state?.bets_cashed, cashedBets.length));
  const totalWin = state?.bets_win === undefined ? cashedBets.reduce((sum, b) => sum + num(b.payout), 0) : num(state.bets_win);
  const playersOnline = online.games.aviator ?? 0;

  return (
    <div className="min-h-screen bg-surface text-on-surface flex flex-col pb-8">
      {/* Top bar */}
      <header className="sticky top-[var(--app-strip,0px)] z-40 bg-surface-container-low pt-safe shadow-[0_4px_20px_rgba(0,0,0,0.4)]">
        <div className="h-12 px-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link href="/games" aria-label="Back to games" className="w-7 h-7 -ml-1 flex items-center justify-center text-white/60">
              <Icon name="arrow_back_ios_new" className="text-[16px]" />
            </Link>
            <BrandMark className="w-6 h-6 shrink-0" cutout="#10172b" />
            <span className="font-display text-[18px] font-bold uppercase tracking-[0.08em] text-on-surface">Aviator</span>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-baseline gap-1">
              <span className="text-primary font-label-lg text-[16px] font-extrabold">{balance === null ? '—' : money.number(balance)}</span>
              <span className="text-white/60 font-label-md text-label-md">{money.code}</span>
            </div>
            <button
              type="button"
              aria-label="Menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
              className="w-8 h-8 -mr-1.5 flex flex-col items-center justify-center gap-[3px]"
            >
              <span className="block w-3.5 h-[2px] rounded bg-white/60" />
              <span className="block w-3.5 h-[2px] rounded bg-white/60" />
              <span className="block w-3.5 h-[2px] rounded bg-white/60" />
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="absolute right-2 top-full mt-1 w-56 rounded-xl bg-surface-container-high shadow-2xl overflow-hidden font-label-md text-label-md z-50">
            <MenuSwitch
              icon={sound.effects ? 'volume_up' : 'volume_off'}
              label="Sound"
              checked={sound.effects}
              onChange={(effects) => setSoundSettings({ effects })}
            />
            <MenuSwitch
              icon={sound.music ? 'music_note' : 'music_off'}
              label="Music"
              checked={sound.music}
              onChange={(music) => setSoundSettings({ music })}
            />
            <button type="button" onClick={openHistory} className="w-full px-4 py-3 text-left flex items-center gap-2 border-t border-white/10 hover:bg-white/5">
              <Icon name="history" className="text-[18px] text-white/60" />
              My Bet History
            </button>
            <Link href="/deposit" className="w-full px-4 py-3 flex items-center gap-2 hover:bg-white/5">
              <Icon name="add_card" className="text-[18px] text-white/60" />
              Deposit
            </Link>
            <Link href="/games" className="w-full px-4 py-3 flex items-center gap-2 border-t border-white/10 hover:bg-white/5">
              <Icon name="arrow_back_ios_new" className="text-[16px] text-white/60" />
              Back to Games
            </Link>
          </div>
        )}
      </header>

      <AnnouncementBanner className="px-2 pt-2" />

      {/* Previous round multipliers */}
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="flex-1 flex items-center gap-3 overflow-hidden whitespace-nowrap">
          {history.slice(0, 14).map((m, i) => (
            <span key={`${history.length - i}-${m}`} className={`font-label-md text-[12px] font-bold ${historyColor(m)}`}>
              {m.toFixed(2)}x
            </span>
          ))}
          {history.length === 0 && <span className="font-label-md text-[12px] text-white/40">First rounds coming up…</span>}
        </div>
        <span className="shrink-0 px-2 rounded-full bg-surface-container-high text-white/60 text-[12px] leading-5">•••</span>
      </div>

      {/* Game scene */}
      <section className="mx-2 rounded-2xl overflow-hidden border border-outline-variant">
        <div className="relative h-[206px] bg-midnight overflow-hidden">
          <div aria-hidden="true" className="absolute inset-0" style={{ backgroundImage: `url(${aviatorSky.src})`, backgroundSize: '100% 100%' }} />

          {/* Trail under the plane */}
          {phase === 'flying' && (
            <svg className="absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path d={`M 0 100 Q ${plane.x * 0.55} 99 ${plane.x} ${plane.y} L ${plane.x} 100 Z`} fill="#a3e635" fillOpacity={0.22} />
              <path d={`M 0 100 Q ${plane.x * 0.55} 99 ${plane.x} ${plane.y}`} fill="none" stroke="#a3e635" strokeWidth={3} vectorEffect="non-scaling-stroke" />
            </svg>
          )}

          {/* Plane */}
          <div
            className="absolute w-[88px]"
            style={{
              left: `${plane.x + flyAway * 1.2}%`,
              top: `${plane.y - flyAway}%`,
              transform: `translate(-8%, -62%) rotate(${phase === 'waiting' ? 0 : -14}deg)`,
              transformOrigin: '8% 62%',
            }}
          >
            <Plane />
          </div>

          {/* Centre read-out */}
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
            {!state ? (
              <span className="font-label-lg text-label-lg tracking-[0.2em] text-white/80">CONNECTING…</span>
            ) : phase === 'waiting' ? (
              <div className="flex flex-col items-center gap-2">
                <Propeller />
                <span className="font-label-lg text-label-lg tracking-[0.2em] text-white/90">WAITING FOR NEXT ROUND</span>
                <div className="w-40 h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div className="h-full bg-primary rounded-full" style={{ width: `${frame.waitLeft * 100}%` }} />
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center -mt-[25px]">
                {phase === 'crashed' && <span className="font-label-lg text-[18px] tracking-wide text-white font-bold mb-1">FLEW AWAY!</span>}
                <span
                  className={`font-display text-[64px] leading-none font-bold tracking-tight tabular-nums ${phase === 'crashed' ? 'text-[#ff4d5e]' : 'text-white drop-shadow-[0_0_18px_rgba(163,230,53,0.45)]'}`}
                >
                  {multiplier.toFixed(2)}x
                </span>
              </div>
            )}
          </div>

          {connection === 'retrying' && (
            <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-black/70 font-label-sm text-label-sm text-white/70">Reconnecting…</div>
          )}

          {/* Players online */}
          <div className="absolute bottom-2 right-2 flex items-center gap-1.5 bg-black/60 rounded-full pl-1 pr-2.5 py-0.5">
            <div className="flex -space-x-2">
              {[0, 3, 5].map((seed) => (
                <Avatar key={seed} seed={seed} className="w-5 h-5 border border-black" />
              ))}
            </div>
            <span className="font-label-md text-label-md text-white/90">{playersOnline}</span>
          </div>

          {/* Cash-out toast */}
          {toast && (
            <div
              key={toast.id}
              role="status"
              className={`absolute top-2 left-1/2 -translate-x-1/2 z-10 rounded-full pl-4 pr-1 py-1 flex items-center gap-3 shadow-lg whitespace-nowrap max-w-[96%] ${toast.tone === 'win' ? 'bg-[#1a2e05] border border-primary' : 'bg-[#3a0d16] border border-[#ff4d5e] pr-4'}`}
            >
              <span className="font-label-md text-label-md truncate">{toast.text}</span>
              {toast.win && <span className="rounded-full bg-primary text-on-primary px-3 py-1 font-label-md text-label-md font-extrabold">{toast.win}</span>}
            </div>
          )}
        </div>
      </section>

      {reason && (
        <PausedNotice
          game="Aviator"
          reason={reason}
          holdReason={holdReason}
          detail="New bets are off for now. A bet you already placed can still be cashed out."
          className="mx-2 mt-2"
        />
      )}

      {/* Two bet panels */}
      {([0, 1] as const).slice(0, showSecond ? 2 : 1).map((slot) => (
        <BetPanel
          key={slot}
          settings={slots[slot]}
          bet={liveBet(slot) ?? null}
          phase={phase}
          multiplier={multiplier}
          busy={pending[slot]}
          paused={paused}
          min={limits.min}
          max={limits.max}
          onChange={(patch) => updateSlot(slot, patch)}
          onPress={() => void pressMain(slot)}
          corner={slot === 1 ? 'remove' : showSecond ? undefined : 'add'}
          // A panel with a live bet stays until that bet is settled.
          onCorner={() => (slot === 1 ? !liveBet(1) && setShowSecond(false) : setShowSecond(true))}
        />
      ))}

      {/* Bets list */}
      <section className="mx-2 mt-2 rounded-2xl bg-surface-container p-2">
        <div className="flex rounded-full bg-surface-container-lowest p-0.5">
          {(
            [
              ['all', 'All Bets'],
              ['previous', 'Previous'],
              ['top', 'Top'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setListTab(id)}
              className={`flex-1 h-7 rounded-full font-label-md text-label-md transition-all ${listTab === id ? 'bg-secondary-container text-on-secondary-container' : 'text-white/50'}`}
            >
              {label}
            </button>
          ))}
        </div>

        {listTab === 'all' && (
          <>
            <div className="flex items-end justify-between px-1 pt-3 pb-2">
              <div className="flex flex-col gap-1">
                <div className="flex -space-x-2">
                  {[1, 4, 6].map((seed) => (
                    <Avatar key={seed} seed={seed} className="w-6 h-6 border border-surface-container" />
                  ))}
                </div>
                <span className="font-label-md text-label-md text-white/60 tabular-nums">
                  {cashedCount.toLocaleString('en-US')}/{betCount.toLocaleString('en-US')} Bets
                </span>
                <div className="w-28 h-1 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${betCount ? (cashedCount / betCount) * 100 : 0}%` }} />
                </div>
              </div>
              <div className="flex flex-col items-end">
                <span className="font-label-lg text-[16px] font-extrabold">{money.number(totalWin)}</span>
                <span className="font-label-sm text-label-sm text-white/50">Total win {money.code}</span>
              </div>
            </div>
            <BetTableHead />
            {bets.map((b) => (
              <BetRow
                key={b.id}
                avatar={b.id}
                name={b.mine ? 'You' : b.user}
                bet={num(b.amount)}
                cashedAt={b.status === 'cashed' ? num(b.cashout_multiplier) : null}
                lost={b.status === 'lost' || (phase === 'crashed' && b.status === 'placed')}
              />
            ))}
            {bets.length === 0 && (
              <p className="py-6 text-center font-body-sm text-body-sm text-white/40">No bets in this round yet. Be the first!</p>
            )}
          </>
        )}

        {listTab === 'previous' &&
          (state?.previous ? (
            <div className="pt-2">
              <div className="flex justify-center pb-2">
                <span className={`px-3 py-0.5 rounded-full bg-surface-container-lowest font-label-md text-label-md font-bold ${historyColor(num(state.previous.crash_point))}`}>
                  Round result {num(state.previous.crash_point).toFixed(2)}x
                </span>
              </div>
              <BetTableHead />
              {state.previous.bets.map((b) => (
                <BetRow
                  key={b.id}
                  avatar={b.id}
                  name={b.mine ? 'You' : b.user}
                  bet={num(b.amount)}
                  cashedAt={b.status === 'cashed' ? num(b.cashout_multiplier) : null}
                  lost={b.status !== 'cashed'}
                />
              ))}
              {state.previous.bets.length === 0 && (
                <p className="py-4 text-center font-body-sm text-body-sm text-white/40">Nobody bet on that round.</p>
              )}
            </div>
          ) : (
            <p className="py-6 text-center font-body-sm text-body-sm text-white/40">The last round will show up here.</p>
          ))}

        {listTab === 'top' && (
          <div className="pt-2 grid grid-cols-3 gap-1.5">
            {[...history]
              .sort((a, b) => b - a)
              .slice(0, 9)
              .map((m, i) => (
                <div key={i} className="rounded-xl bg-surface-container-lowest py-2 flex flex-col items-center">
                  <span className={`font-label-lg text-label-lg font-extrabold ${historyColor(m)}`}>{m.toFixed(2)}x</span>
                  <span className="font-label-sm text-label-sm text-white/40">Round high</span>
                </div>
              ))}
          </div>
        )}
      </section>

      {/* My bet history sheet (opened from the menu) */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-end" onClick={() => setHistoryOpen(false)}>
          <div className="w-full max-h-[70vh] overflow-y-auto rounded-t-2xl bg-surface-container p-3 pb-safe" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between pb-2">
              <span className="font-label-lg text-label-lg font-bold">My Bet History</span>
              <button type="button" aria-label="Close" onClick={() => setHistoryOpen(false)} className="text-white/60">
                <Icon name="close" className="text-[20px]" />
              </button>
            </div>
            {myHistory === null ? (
              <p className="py-6 text-center font-body-sm text-body-sm text-white/40">Loading…</p>
            ) : myHistory.length ? (
              <>
                <BetTableHead first="Round" />
                {myHistory.map((b) => (
                  <BetRow
                    key={b.id}
                    name={`#${b.round_id}`}
                    bet={num(b.amount)}
                    cashedAt={b.status === 'cashed' ? num(b.cashout_multiplier) : null}
                    lost={b.status === 'lost'}
                  />
                ))}
              </>
            ) : (
              <p className="py-6 text-center font-body-sm text-body-sm text-white/40">Your bets will show up here.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type BetPanelProps = {
  settings: SlotSettings;
  bet: MyBet | null;
  phase: Phase;
  multiplier: number;
  busy: boolean;
  /** The game is paused: no new bet, but a live one can still be cashed out or cancelled. */
  paused: boolean;
  min: number;
  max: number;
  onChange: (patch: Partial<SlotSettings>) => void;
  onPress: () => void;
  /** Small corner button: add the second panel, or remove it. */
  corner?: 'add' | 'remove';
  onCorner: () => void;
};

function BetPanel({ settings, bet, phase, multiplier, busy, paused, min, max, onChange, onPress, corner, onCorner }: BetPanelProps) {
  const money = useMoney();
  const locked = bet !== null;
  let button: { className: string; title: string; detail?: string; note?: string };

  if (!bet && paused) {
    button = { className: 'bg-surface-container-highest border-outline-variant text-on-surface-variant', title: 'Paused', note: 'No new bets for now' };
  } else if (bet?.status === 'placed' && phase === 'flying') {
    button = {
      className: 'bg-tertiary-container border-tertiary-fixed text-on-tertiary-container shadow-[0_4px_18px_rgba(245,158,11,0.35)]',
      title: 'Cash Out',
      detail: money.format(num(bet.amount) * multiplier),
    };
  } else if (bet) {
    button = {
      className: 'bg-[#d0122b] border-[#ff7d8e] text-white',
      title: 'Cancel',
      note: bet.status === 'queued' ? 'Waiting for next round' : undefined,
    };
  } else {
    button = {
      className: 'bg-primary border-primary-fixed text-on-primary shadow-[0_4px_18px_rgba(163,230,53,0.3)]',
      title: 'Bet',
      detail: money.format(settings.amount),
    };
  }

  return (
    <section className="mx-2 mt-2 rounded-2xl bg-surface-container px-3 pt-2 pb-3">
      <div className="relative flex justify-center mb-2">
        {corner && (
          <button
            type="button"
            onClick={onCorner}
            aria-label={corner === 'add' ? 'Add a second bet' : 'Remove this bet panel'}
            className="absolute right-0 top-0.5 w-5 h-5 rounded border border-white/30 text-white/60 flex items-center justify-center"
          >
            <Icon name={corner === 'add' ? 'add' : 'remove'} className="text-[14px]" />
          </button>
        )}
        <div className="flex w-40 rounded-full bg-surface-container-lowest p-0.5">
          {(['bet', 'auto'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => onChange({ tab })}
              className={`flex-1 h-6 rounded-full font-label-md text-label-md capitalize transition-all ${settings.tab === tab ? 'bg-secondary-container text-on-secondary-container' : 'text-white/50'}`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-stretch gap-2">
        <StakeInput value={settings.amount} onChange={(amount) => onChange({ amount })} min={min} max={max} disabled={locked} />
        <div className="flex-1 flex flex-col">
          {button.note && <span className="text-center font-label-sm text-label-sm text-white/50 mb-0.5">{button.note}</span>}
          <button
            type="button"
            onClick={onPress}
            disabled={busy || (bet?.status === 'placed' && phase === 'crashed') || (!bet && paused)}
            className={`flex-1 rounded-2xl border ${button.className} flex flex-col items-center justify-center active:scale-[0.98] transition-all disabled:opacity-70`}
          >
            <span className="font-display text-[20px] leading-tight font-bold">{button.title}</span>
            {button.detail && <span className="font-display text-[17px] leading-tight font-semibold tabular-nums">{button.detail}</span>}
          </button>
        </div>
      </div>

      {settings.tab === 'auto' && (
        <div className="mt-3 pt-2 border-t border-white/10 flex items-center justify-between gap-2">
          <Toggle label="Auto Bet" checked={settings.autoBet} onChange={(autoBet) => onChange({ autoBet })} />
          <div className={`flex items-center gap-2${locked ? ' opacity-50 pointer-events-none' : ''}`}>
            <Toggle label="Auto Cash Out" checked={settings.autoCashout} onChange={(autoCashout) => onChange({ autoCashout })} />
            <div className={`flex items-center h-7 rounded-full bg-surface-container-lowest px-2 ${settings.autoCashout ? '' : 'opacity-40'}`}>
              <input
                type="number"
                inputMode="decimal"
                min={1.01}
                step={0.1}
                aria-label="Auto cash out multiplier"
                disabled={!settings.autoCashout || locked}
                value={settings.autoCashoutAt}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onChange({ autoCashoutAt: v });
                }}
                onBlur={() => onChange({ autoCashoutAt: Math.min(1000, Math.max(1.01, Math.round(settings.autoCashoutAt * 100) / 100)) })}
                className="w-11 bg-transparent text-right font-label-md text-label-md text-white outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              />
              <span className="font-label-md text-label-md text-white/60">x</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex items-center gap-1.5 font-label-md text-label-md text-white/70"
    >
      <SwitchTrack checked={checked} />
      {label}
    </button>
  );
}

/** A menu row with an on/off switch at its end. */
function MenuSwitch({ icon, label, checked, onChange }: { icon: IconName; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="w-full px-4 py-3 flex items-center gap-2 hover:bg-white/5"
    >
      <Icon name={icon} className="text-[18px] text-white/60" />
      <span className="flex-1 text-left">{label}</span>
      <SwitchTrack checked={checked} />
    </button>
  );
}

function SwitchTrack({ checked }: { checked: boolean }) {
  return (
    <span className={`w-8 h-4 rounded-full p-0.5 transition-colors ${checked ? 'bg-primary' : 'bg-white/20'}`}>
      <span className={`block w-3 h-3 rounded-full bg-white transition-transform ${checked ? 'translate-x-4' : ''}`} />
    </span>
  );
}

function BetTableHead({ first = 'User' }: { first?: string }) {
  const money = useMoney();
  return (
    <div className="grid grid-cols-[1.4fr_1fr_0.8fr_1fr] px-2 pb-1 font-label-sm text-label-sm text-white/40 uppercase">
      <span>{first}</span>
      <span className="text-right">Bet {money.code}</span>
      <span className="text-center">X</span>
      <span className="text-right">Win {money.code}</span>
    </div>
  );
}

type BetRowProps = { avatar?: number; name: string; bet: number; cashedAt: number | null; lost?: boolean };

function BetRow({ avatar, name, bet, cashedAt, lost }: BetRowProps) {
  const money = useMoney();
  const won = cashedAt !== null;
  return (
    <div
      className={`grid grid-cols-[1.4fr_1fr_0.8fr_1fr] items-center px-2 h-9 mb-1 rounded-full font-label-md text-label-md ${won ? 'bg-[#1a2e05] border border-[#4d7c0f]' : 'bg-surface-container-lowest/80'}`}
    >
      <span className="flex items-center gap-1.5 text-white/80 truncate">
        {avatar !== undefined && <Avatar seed={avatar} className="w-5 h-5" />}
        {name}
      </span>
      <span className="text-right text-white/90 tabular-nums">{money.number(bet)}</span>
      <span className="text-center">
        {won ? (
          <span className={`px-1.5 rounded-full bg-midnight/60 font-bold ${historyColor(cashedAt)}`}>{cashedAt.toFixed(2)}x</span>
        ) : lost ? (
          <span className="text-white/30">—</span>
        ) : null}
      </span>
      <span className="text-right text-white/90 tabular-nums">{won ? money.number(bet * cashedAt) : ''}</span>
    </div>
  );
}

/**
 * The XGAME plane (as in src/assets/art/aviator.svg), side view, facing right. Its tail sits at
 * (8%, 62%) of the box, the point the scene pins to the end of the trail.
 */
function Plane() {
  return (
    <svg viewBox="0 0 120 60" overflow="visible" className="w-full h-auto drop-shadow-[0_4px_12px_rgba(163,230,53,0.45)]" aria-hidden="true">
      <g transform="translate(56.4 37.2) scale(0.78)">
        <path d="M16-7 4-25Q0-29-5-26L-2-7Z" fill="#8c9abb" />
        <path d="M-42-8-55-31Q-59-35-63-31L-60-5Z" fill="#dfe6f6" />
        <path d="M-55-31Q-59-35-63-31L-62-24H-54Z" fill="#a3e635" />
        <path d="M-38 3-64 10Q-67 13-62 14L-34 8Z" fill="#8c9abb" />
        <path d="M54-8Q63-6 64 1Q63 7 54 9L-36 7Q-52 5-62-3L-60-8Q-46-10-34-10Z" fill="#eaf0ff" />
        <path d="M64 1Q63 7 54 9L-36 7Q-52 5-62-3Q-46 3-36 3.5L56 4Z" fill="#a9b5d2" />
        <path d="M50 1-40 2-46 5.5 46 5.2Z" fill="#a3e635" />
        <path d="M50-6.6Q57-5.4 59-2.4L-28-6.6Q-18-8.2 50-6.6Z" fill="#ffffff" opacity={0.8} />
        <path d="M28-9.5C25-18 17-22 8-22C0-22-5-17-8-9.5Z" fill="#26357a" />
        <path d="M20-12.5C18-17 13-19.5 8-19.5" fill="none" stroke="#eaf0ff" strokeWidth={1.6} strokeLinecap="round" opacity={0.85} />
        <path d="M24 2-2 32Q-7 37-14 34L-8 4Z" fill="#dfe6f6" />
        <path d="M-2 32Q-7 37-14 34L-12 28 0 29Z" fill="#a3e635" />
        <path d="M63-6Q74 0.5 63 7Z" fill="#a3e635" />
        <ellipse cx={68} cy={0.5} rx={3} ry={26} fill="#eaf0ff" opacity={0.55} className="aviator-propeller" />
      </g>
    </svg>
  );
}

/** Spinning lime propeller shown between rounds. */
function Propeller() {
  return (
    <svg viewBox="0 0 40 40" className="w-12 h-12 animate-[spin_0.6s_linear_infinite]" aria-hidden="true">
      <ellipse cx={20} cy={9} rx={4} ry={9} fill="#a3e635" />
      <ellipse cx={20} cy={31} rx={4} ry={9} fill="#a3e635" />
      <circle cx={20} cy={20} r={4.5} fill="#eaf0ff" />
      <circle cx={20} cy={20} r={1.8} fill="#0b1020" />
    </svg>
  );
}

const AVATAR_BG = ['#a3e635', '#b4c4ff', '#ffc15e', '#84cc16', '#5d74d6', '#eaf0ff', '#3347a8', '#f59e0b'];
const SKIN = ['#f1c7a3', '#d9a27a', '#a9714b', '#7a4a2c', '#5a3520'];
const HAIR = ['#1f1308', '#3b2414', '#6b3e1c', '#c08a3e', '#111'];

/** Small illustrated player face, picked from a seed so each player keeps the same look. */
function Avatar({ seed, className }: { seed: number; className?: string }) {
  const bg = AVATAR_BG[seed % AVATAR_BG.length];
  const skin = SKIN[(seed * 3 + 1) % SKIN.length];
  const hair = HAIR[(seed * 7 + 2) % HAIR.length];
  const style = seed % 3;
  return (
    <svg viewBox="0 0 40 40" className={`rounded-full shrink-0 ${className ?? ''}`} aria-hidden="true">
      <circle cx={20} cy={20} r={20} fill={bg} />
      <path d="M6 40 C 8 30, 32 30, 34 40 Z" fill={seed % 2 ? '#1e293b' : '#f8fafc'} opacity={0.9} />
      <rect x={17} y={24} width={6} height={6} fill={skin} />
      <ellipse cx={20} cy={18} rx={8.5} ry={9.5} fill={skin} />
      {style === 0 && <path d="M11 17 C 11 8, 29 8, 29 17 C 27 12, 14 12, 11 17 Z" fill={hair} />}
      {style === 1 && <path d="M10.5 19 C 9 7, 31 7, 29.5 19 L 28 14 C 24 11, 16 11, 12 14 Z" fill={hair} />}
      {style === 2 && (
        <path d="M11 16 C 12 9, 28 9, 29 16 C 30 22, 31 26, 29 28 C 28 20, 27 14, 20 13 C 13 14, 12 20, 11 28 C 9 26, 10 22, 11 16 Z" fill={hair} />
      )}
      <circle cx={16.8} cy={18.5} r={1.1} fill="#1a1a1a" />
      <circle cx={23.2} cy={18.5} r={1.1} fill="#1a1a1a" />
      <path d="M17.5 22.5 Q 20 24.5 22.5 22.5" stroke="#6b2d1d" strokeWidth={1} fill="none" strokeLinecap="round" />
    </svg>
  );
}
