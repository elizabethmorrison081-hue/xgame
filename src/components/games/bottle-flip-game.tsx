'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApp } from '@/components/app/app-provider';
import { MarkShapes } from '@/components/brand-logo';
import { Icon } from '@/components/icon';
import { postJson, rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { useLive } from '@/lib/live';
import { num } from '@/lib/money';
import { playSound, useMusic, usePreloadSounds, type Playing } from '@/lib/sound';
import {
  BOTTLE,
  DIFFICULTY,
  MAX_LIFT,
  REST,
  STEP_MS,
  WORLD,
  baseCenter,
  corners,
  isDifficulty,
  launchBody,
  lyingAngle,
  normalize,
  overTable,
  restOn,
  stepFlight,
  surfaceUnder,
  toppleFrame,
  type Body,
  type Difficulty,
  type Launch,
} from './bottle-physics';
import { BOTTLE_FLIP, BOTTLE_FLIP_MUSIC, BOTTLE_FLIP_PRELOAD } from './game-sounds';
import { PausedNotice } from './paused-notice';
import { StakeInput } from './stake-input';
import { useGamePause } from './use-games-catalog';

const STILL: Body = { x: REST.x, y: REST.y, angle: 0, vx: 0, vy: 0, va: 0 };
const showRate = (rate: number) => String(Number(rate.toFixed(2)));
/** After this long without the server's answer the round ends here and the answer is shown when it comes. */
const LATE_MS = 20_000;
/** Waiting longer than this for the answer shows "Checking the landing…". */
const CHECKING_MS = 1_200;
const wait = (ms: number) => new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), ms));

type Phase = 'idle' | 'dragging' | 'flying' | 'settling' | 'toppling' | 'sliding' | 'falling' | 'result';
type Outcome = { won: boolean; title: string; detail: string; amount: number; neutral?: boolean };
type Stats = { played: number; won: number; streak: number; best: number };
type FlipResult = {
  won: boolean;
  landing: string;
  /** Landed upright but didn't stay up: the house edge (see bottle_flip_settle). */
  tipped?: boolean;
  stake: number;
  payout: number;
  balance: number;
  stats: Stats;
};

export function BottleFlipGame() {
  const { profile, balance, setBalance, refresh, settings, money } = useApp();
  const limits = settings.gameLimits.bottle_flip;
  const { paused, reason, holdReason, recheck } = useGamePause('bottle-flip');
  const [picked, setStake] = useState<number | null>(null);
  // Until the player sets one: a round amount in their currency, about 5 cedis.
  const stake = picked ?? Math.min(limits.max, Math.max(limits.min, money.toGhs(money.nice(5))));
  const [body, setBody] = useState<Body>(STILL);
  const [phase, setPhase] = useState<Phase>('idle');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState('');
  // The server's answer is taking a while: say so rather than leave the bottle looking decided.
  const [checking, setChecking] = useState(false);
  // The result of a flip whose answer came after its round had ended.
  const [lateNote, setLateNote] = useState('');
  const [stats, setStats] = useState<Stats>({ played: 0, won: 0, streak: 0, best: 0 });
  // The odds from the server when this page opened, else the settings: the chance an upright
  // landing stays standing, what a win pays, and how clean a landing must be (the server
  // replays every flick at this difficulty).
  const [server, setServer] = useState<{ stay: number; rate: number; difficulty: Difficulty } | null>(null);
  const stayChance = server?.stay ?? limits.winChance;
  const payout = server?.rate ?? limits.payout;
  const difficulty = server?.difficulty ?? limits.difficulty;
  const tolerance = DIFFICULTY[difficulty];

  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ startX: number; startY: number; samples: { t: number; x: number; y: number }[] } | null>(null);
  const anim = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>[]>([]);
  // The server's verdict on the flip in the air; it decides the result and the payout.
  const verdict = useRef<Promise<FlipResult> | null>(null);
  // The victory sound, cut short by the next flip or by leaving the page.
  const fanfare = useRef<{ sound: Playing | null }>({ sound: null });

  usePreloadSounds(BOTTLE_FLIP_PRELOAD);
  useMusic(BOTTLE_FLIP_MUSIC);

  useEffect(() => {
    const timers = later.current;
    const victory = fanfare.current;
    return () => {
      cancelAnimationFrame(anim.current);
      timers.forEach(clearTimeout);
      victory.sound?.stop();
    };
  }, []);

  // The stats and the odds; only the odds again when an admin changes the settings, so a flip in
  // the air keeps its own result.
  const loadState = useCallback(
    (withStats: boolean) => {
      if (!profile) return;
      rpc<{ stats: Stats; stay_chance?: number; rate?: number; difficulty?: string }>('bottle_flip_state')
        .then((state) => {
          if (withStats) setStats(state.stats);
          if (state.stay_chance !== undefined) {
            setServer({
              stay: num(state.stay_chance),
              rate: num(state.rate, 2),
              difficulty: isDifficulty(state.difficulty) ? state.difficulty : 'normal',
            });
          }
        })
        .catch(() => {});
    },
    [profile],
  );
  useEffect(() => loadState(true), [loadState]);
  useLive('settings', () => loadState(false));

  /** Pointer position in scene units. */
  function toScene(e: ReactPointerEvent) {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: p.x, y: p.y };
  }

  function resetSoon() {
    later.current.push(
      setTimeout(() => {
        setBody(STILL);
        setPhase('idle');
      }, 2200),
    );
  }

  /** Shows the result once the server has settled the flip. */
  async function finish(localWon: boolean, title: string, detail: string) {
    const pending = verdict.current;
    verdict.current = null;
    let result: FlipResult;
    const slow = setTimeout(() => setChecking(true), CHECKING_MS);
    try {
      if (!pending) throw new Error('no flip');
      const first = await Promise.race([pending, wait(LATE_MS)]);
      if (first === 'late') {
        clearTimeout(slow);
        setChecking(false);
        lateResult(pending);
        return;
      }
      result = first;
    } catch (err) {
      clearTimeout(slow);
      setChecking(false);
      setOutcome(null);
      setError(`Flip not counted: ${friendlyMessage(err)}`);
      setPhase('result');
      resetSoon();
      // Paused or put on hold while this page was open: show it straight away.
      if (errorCode(err) === 'game_paused' || errorCode(err) === 'play_held') recheck();
      return;
    }
    clearTimeout(slow);
    setChecking(false);
    const won = result.won;
    const amount = won ? num(result.payout) - num(result.stake) : num(result.stake);
    if (won) fanfare.current.sound = playSound(BOTTLE_FLIP.victory);
    setBalance(num(result.balance));
    setStats(result.stats);
    setOutcome({
      won,
      title: won === localWon ? title : won ? 'It landed upright!' : 'It fell over',
      detail: won ? `Perfect flip. You won +${money.format(amount)}` : won === localWon ? detail : '',
      amount,
    });
    setPhase('result');
    resetSoon();
  }

  /**
   * The server hasn't answered in LATE_MS (a very slow connection): end the round without a
   * result, and say how the flip went once the answer arrives. The flip itself is settled on the
   * server as usual; nothing here changes its outcome.
   */
  function lateResult(pending: Promise<FlipResult>) {
    setOutcome({
      won: false,
      neutral: true,
      title: 'Still checking this flip',
      detail: 'Your connection is slow. Your balance updates as soon as the result is in.',
      amount: 0,
    });
    setPhase('result');
    resetSoon();
    pending.then(
      (result) => {
        const won = result.won;
        const amount = won ? num(result.payout) - num(result.stake) : num(result.stake);
        if (won) fanfare.current.sound = playSound(BOTTLE_FLIP.victory);
        setLateNote(
          won
            ? `Your last flip stayed standing: you won +${money.format(amount)}.`
            : `Your last flip didn't stay up: you lost ${money.format(amount)}.`,
        );
        // Fresh figures rather than this answer's, in case a newer flip has settled since.
        void refresh();
        loadState(true);
      },
      (err) => {
        setLateNote(`Your last flip wasn't counted: ${friendlyMessage(err)}`);
        void refresh();
      },
    );
  }

  /** Runs `frame(elapsed, dt)` every animation frame until it returns false. */
  function animate(frame: (elapsed: number, dt: number) => boolean) {
    cancelAnimationFrame(anim.current);
    const start = performance.now();
    let last = start;
    const tick = (now: number) => {
      const dt = Math.min(32, now - last);
      last = now;
      if (frame(now - start, dt)) anim.current = requestAnimationFrame(tick);
    };
    anim.current = requestAnimationFrame(tick);
  }

  /** Spin advice from how far the bottle turned compared with one clean flip. */
  function spinAdvice(b: Body, dir: number) {
    return b.angle * dir < 360 ? 'Not enough spin: flick a little harder.' : 'Too much spin: flick a little softer.';
  }

  function fallOff(from: Body, title: string) {
    setPhase('falling');
    let b = { ...from, vy: Math.max(from.vy, 0) };
    animate((_, dt) => {
      const vy = b.vy + WORLD.gravity * dt;
      b = { ...b, x: b.x + b.vx * dt, y: b.y + vy * dt, vy, angle: b.angle + b.va * dt };
      const floorHit = Math.max(...corners(b).map((c) => c.y)) >= WORLD.floorY;
      if (floorHit) {
        // Thud onto the floor, lying on its side.
        playSound(BOTTLE_FLIP.fall, { rate: 0.9 });
        const side = normalize(b.angle) >= 0 ? 1 : -1;
        setBody(restOn({ ...b, angle: lyingAngle(b.angle, side) }, WORLD.floorY));
        void finish(false, title, 'The bottle went over the edge.');
        return false;
      }
      setBody(b);
      return true;
    });
  }

  function topple(
    from: Body,
    side: 1 | -1,
    surfaceY: number,
    dir: number,
    onFloor: boolean,
    say?: { title: string; detail: string },
  ) {
    setPhase('toppling');
    const target = lyingAngle(from.angle, side);
    const advice = say?.detail ?? (onFloor ? 'Aim for the middle of the table.' : spinAdvice(from, dir));
    animate((elapsed) => {
      const progress = Math.min(1, elapsed / 380);
      const b = toppleFrame(from, target, progress, surfaceY);
      setBody(b);
      if (progress < 1) return true;
      // Slaps down on its side (softer on the floor, where it already hit once), then skids along
      // the top a little before friction stops it.
      playSound(BOTTLE_FLIP.fall, { volume: onFloor ? 0.6 : 1 });
      setPhase('sliding');
      let slide = { ...b, vx: from.vx * 0.7 + side * 0.07 };
      animate((ms, dt) => {
        slide = { ...slide, x: slide.x + slide.vx * dt, vx: slide.vx * Math.exp(-dt / 220) };
        setBody(slide);
        if (!onFloor && !overTable(slide.x)) {
          fallOff({ ...slide, vy: 0, va: side * 0.25 }, 'Slipped off the table');
          return false;
        }
        if (ms > 650 || Math.abs(slide.vx) < 0.005) {
          void finish(false, say?.title ?? (onFloor ? 'Missed the table' : 'It fell over'), advice);
          return false;
        }
        return true;
      });
      return false;
    });
  }

  /**
   * The bottle landed upright and wobbles. The server decides whether it stays standing; if it
   * doesn't, the wobble grows to one side and it goes over.
   */
  function settleUpright(from: Body, wobble: number, dir: number) {
    setPhase('settling');
    // The server's answer: whether it stays up ('error' is reported by finish()). Until it comes
    // the bottle keeps teetering, so it never looks settled one way and then goes the other.
    const pending = verdict.current;
    let answer: 'stays' | 'falls' | 'error' | null = pending ? null : 'error';
    pending?.then(
      (result) => {
        answer = result.won ? 'stays' : 'falls';
      },
      () => {
        answer = 'error';
      },
    );
    const side: 1 | -1 = wobble >= 0 ? 1 : -1;
    let checkingShown = false;
    animate((elapsed) => {
      const t = elapsed / 1000;
      // The wobble dies down; while the answer is on its way the bottle keeps teetering a little.
      const swing = Math.max(Math.abs(wobble) * Math.exp(-5.5 * t), answer === null ? 2 : 0);
      const b = restOn({ ...from, angle: side * swing * Math.cos(17 * t), vx: 0, vy: 0, va: 0 }, WORLD.surfaceY);
      setBody(b);
      if (answer === null) {
        if (!checkingShown && elapsed >= CHECKING_MS) {
          checkingShown = true;
          setChecking(true);
        }
        if (elapsed < LATE_MS || !pending) return true;
        // No answer at all: stand it still and report the result when it arrives.
        verdict.current = null;
        setChecking(false);
        setBody(restOn({ ...from, angle: 0 }, WORLD.surfaceY));
        lateResult(pending);
        return false;
      }
      if (checkingShown) {
        checkingShown = false;
        setChecking(false);
      }
      // Didn't stay up (the house edge, or the server's replay of the flick disagreed): it goes over.
      if (answer === 'falls') {
        if (elapsed < 350) return true;
        tipOver(b, side, dir);
        return false;
      }
      if (elapsed < 900) return true;
      setBody(restOn({ ...from, angle: 0 }, WORLD.surfaceY));
      void finish(true, 'It landed upright!', '');
      return false;
    });
  }

  /** An upright bottle leans further and further to one side, then topples. */
  function tipOver(from: Body, side: 1 | -1, dir: number) {
    const start = from.angle;
    animate((elapsed) => {
      const k = Math.min(1, elapsed / 260);
      const b = restOn({ ...from, angle: start + (side * 16 - start) * k * k }, WORLD.surfaceY);
      setBody(b);
      if (k < 1) return true;
      topple(b, side, WORLD.surfaceY, dir, false, {
        title: 'It tipped over',
        detail: 'It landed upright, then wobbled over. Not every clean landing stays standing.',
      });
      return false;
    });
  }

  /** Flies the bottle in the same fixed steps the server uses, whatever the frame rate. */
  function fly(start: Body) {
    setPhase('flying');
    const dir = Math.sign(start.va) || 1;
    let b = start;
    let carry = 0;
    animate((_, dt) => {
      carry += dt;
      while (carry >= STEP_MS) {
        carry -= STEP_MS;
        const step = stepFlight(b, STEP_MS, tolerance);
        b = step.body;
        if (step.landing) {
          setBody(b);
          const landing = step.landing;
          // Touchdown: a clean thunk on the table (lighter when it lands tilted), a thud on the floor.
          if (landing.kind === 'floor') playSound(BOTTLE_FLIP.fall, { rate: 0.9 });
          else playSound(BOTTLE_FLIP.land, { volume: landing.kind === 'upright' ? 1 : 0.7 });
          if (landing.kind === 'upright') settleUpright(b, landing.wobble, dir);
          else if (landing.kind === 'topple') topple(b, landing.side, WORLD.surfaceY, dir, false);
          else topple(b, normalize(b.angle) >= 0 ? 1 : -1, WORLD.floorY, dir, true);
          return false;
        }
      }
      setBody(b);
      return true;
    });
  }

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if ((phase !== 'idle' && phase !== 'result') || paused) return;
    if (phase === 'result') {
      // Next flip straight away: cancel the pending reset and stand the bottle back up.
      later.current.splice(0).forEach(clearTimeout);
      setBody(STILL);
    }
    if (balance !== null && stake > balance) {
      setError(friendlyMessage('insufficient_funds'));
      return;
    }
    setError('');
    setLateNote('');
    setOutcome(null);
    fanfare.current.sound?.stop(0.3);
    fanfare.current.sound = null;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toScene(e);
    drag.current = { startX: p.x, startY: p.y, samples: [{ t: performance.now(), ...p }] };
    setPhase('dragging');
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d || phase !== 'dragging') return;
    const p = toScene(e);
    const now = performance.now();
    d.samples.push({ t: now, ...p });
    while (d.samples.length > 2 && now - d.samples[0].t > 110) d.samples.shift();
    const lift = Math.max(0, Math.min(MAX_LIFT, d.startY - p.y));
    const tilt = Math.max(-12, Math.min(12, (p.x - d.startX) * 0.12));
    setBody({ ...STILL, y: REST.y - lift, angle: tilt });
  }

  function onPointerUp(e: ReactPointerEvent<SVGSVGElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d || phase !== 'dragging') return;
    const p = toScene(e);
    const first = d.samples[0];
    const dt = Math.max(16, performance.now() - first.t);
    const launch: Launch = {
      lift: Math.max(0, Math.min(MAX_LIFT, d.startY - p.y)),
      vx: (p.x - first.x) / dt,
      vy: (first.y - p.y) / dt,
      tilt: Math.max(-12, Math.min(12, (p.x - d.startX) * 0.12)),
    };
    const start = launchBody(launch);

    // A slow lift or a tap just sets the bottle back down; no bet is placed.
    if (!start) {
      const from = REST.y - launch.lift;
      animate((elapsed) => {
        const k = Math.min(1, elapsed / 220);
        setBody({ ...STILL, y: from + (REST.y - from) * k * k });
        if (k < 1) return true;
        if (launch.lift > 6) playSound(BOTTLE_FLIP.land, { volume: 0.45 });
        setPhase('idle');
        return false;
      });
      return;
    }

    // The stake is placed as the bottle leaves the hand; the server replays this exact flick.
    verdict.current = postJson<FlipResult>('/api/games/bottle-flip', { stake, launch });
    verdict.current.catch(() => {});
    // Whoosh and slosh as it leaves the hand, a touch higher for a harder flick (vy runs -0.45 to -1.25).
    playSound(BOTTLE_FLIP.flip, { rate: 0.9 + 0.25 * Math.min(1, Math.max(0, (-start.vy - 0.45) / 0.8)) });
    fly(start);
  }

  // Contact shadow: darker and tighter the closer the bottle is to whatever is under it.
  const base = baseCenter(body);
  const under = surfaceUnder(base.x);
  const height = Math.max(0, under - (body.y + BOTTLE.h * BOTTLE.com));
  const shadowOpacity = Math.max(0, 0.45 - height / 500);
  const shadowRx = BOTTLE.w * 0.62 + height * 0.06;
  const busy = phase !== 'idle' && phase !== 'result';

  return (
    <div className="flex flex-col w-full px-space-md py-space-md gap-space-md pb-12">
      {/* Balance + stats */}
      <div className="flex items-center justify-between rounded-lg bg-surface-container-high px-space-md py-space-sm shadow-md">
        <div className="flex flex-col">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Balance</span>
          <span className="font-headline-md text-headline-md text-on-surface font-extrabold tabular-nums">
            {balance === null ? '—' : money.number(balance)} <span className="font-label-md text-label-md text-primary">{money.code}</span>
          </span>
        </div>
        <div className="flex items-center gap-space-md text-center">
          <Stat label="Flips" value={stats.played} />
          <Stat label="Landed" value={stats.won} tone="text-primary" />
          <Stat label="Best run" value={stats.best} tone="text-tertiary" />
        </div>
      </div>

      {reason && <PausedNotice game="Bottle Flip" reason={reason} holdReason={holdReason} />}

      {/* Scene */}
      <section className="relative rounded-2xl overflow-hidden shadow-xl">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WORLD.width} ${WORLD.height}`}
          className={`block w-full h-auto touch-none select-none ${paused ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          role="img"
          aria-label="Bottle on a table. Swipe up on it to flip."
        >
          <SceneDefs />

          {/* Stage: Midnight wall under a lime spotlight, light beam, skirting and floor */}
          <rect width={WORLD.width} height={WORLD.height} fill="url(#bf-wall)" />
          <rect width={WORLD.width} height={WORLD.height} fill="url(#bf-spot)" />
          <path d="M120 0H240L300 470H60Z" fill="url(#bf-beam)" />
          <rect y={468} width={WORLD.width} height={2} fill="#a3e635" opacity={0.35} />
          <rect y={470} width={WORLD.width} height={WORLD.height - 470} fill="url(#bf-floor)" />
          <ellipse cx={180} cy={WORLD.floorY} rx={120} ry={10} fill="#a3e635" opacity={0.12} filter="url(#bf-blur)" />

          <Table />

          {/* Contact shadow under the bottle */}
          {shadowOpacity > 0 && (
            <ellipse cx={base.x} cy={under + 1} rx={shadowRx} ry={4.5} fill="#020409" opacity={shadowOpacity} filter="url(#bf-blur)" />
          )}

          {/* The bottle, rotated around its centre of mass */}
          <g transform={`translate(${body.x} ${body.y}) rotate(${body.angle})`}>
            <Bottle />
          </g>

          {phase === 'idle' && paused && (
            <text x={180} y={200} textAnchor="middle" fill="#ffc15e" fontSize={15} fontWeight={700} style={{ fontFamily: 'var(--font-jakarta)' }}>
              {reason === 'held' ? 'Playing is on hold' : 'Paused for now'}
            </text>
          )}

          {checking && (
            <text x={180} y={150} textAnchor="middle" fill="#fff" fontSize={14} fontWeight={700} opacity={0.85} className="animate-pulse" style={{ fontFamily: 'var(--font-jakarta)' }}>
              Checking the landing…
            </text>
          )}

          {/* Swipe hint */}
          {phase === 'idle' && !paused && (
            <g className="animate-pulse" pointerEvents="none">
              <path d="M180 250 L180 200 M168 212 L180 198 L192 212" stroke="#fff" strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={0.9} />
              <text x={180} y={180} textAnchor="middle" fill="#fff" fontSize={15} fontWeight={700} style={{ fontFamily: 'var(--font-jakarta)' }}>
                Swipe up to flip
              </text>
            </g>
          )}
        </svg>

        {/* Result banner */}
        <div className="absolute inset-x-0 top-3 flex justify-center pointer-events-none px-space-md">
          {outcome && (
            <div
              role="status"
              className={`rounded-2xl px-space-md py-2 text-center shadow-lg backdrop-blur-md ${outcome.won ? 'bg-primary/90 text-on-primary' : 'bg-surface-container-lowest/85 text-on-surface'}`}
            >
              <div className="font-label-lg text-[16px] font-extrabold">{outcome.title}</div>
              <div className={`font-body-sm text-body-sm ${outcome.won ? '' : 'text-on-surface-variant'}`}>
                {outcome.won || outcome.neutral ? outcome.detail : `You lost ${money.format(outcome.amount)}. ${outcome.detail}`}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Stake */}
      <section className="rounded-2xl bg-surface-container p-space-md flex flex-col gap-space-sm shadow-lg">
        <div className="flex items-center gap-space-md">
          <StakeInput value={stake} onChange={setStake} quick={[5, 10, 20, 50]} min={limits.min} max={limits.max} disabled={busy} />
          <div className="flex-1 flex flex-col gap-1">
            <Row label="Stake" value={money.format(stake)} />
            <Row label="Standing pays" value={`${showRate(payout)}x`} tone="text-primary" />
            <Row label="Possible win" value={money.format(Math.round(stake * payout * 100) / 100)} tone="text-primary" />
            <Row label="Difficulty" value={tolerance.label} />
          </div>
        </div>
        {error && <p className="font-body-sm text-body-sm text-error text-center">{error}</p>}
        {lateNote && (
          <p role="status" className="font-body-sm text-body-sm text-on-surface text-center">
            {lateNote}
          </p>
        )}
      </section>

      {/* How to play */}
      <section className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-xs shadow-inner">
        <div className="flex items-center gap-1.5 text-secondary">
          <Icon name="info" className="text-[18px]" />
          <h3 className="font-label-lg text-label-lg font-bold">How to play</h3>
        </div>
        <ol className="list-decimal pl-5 font-body-sm text-body-sm text-on-surface-variant space-y-1">
          <li>Set your stake.</li>
          <li>Put your finger on the scene and swipe up: the bottle rises with your finger.</li>
          <li>Let go to flip it. Your stake is placed when the bottle leaves your hand.</li>
          <li>Lands upright and stays standing: you win {showRate(payout)}x. Falls over, or slips off the table: you lose the stake.</li>
          <li>
            Difficulty {tolerance.label}: the bottle must land within {tolerance.lean}° of upright, spinning slowly, away from the
            table&apos;s ends.
          </li>
          <li>An upright landing can still wobble and tip over: about {Math.round(stayChance * 100)} in 100 stay standing.</li>
        </ol>
      </section>
    </div>
  );
}

function Stat({ label, value, tone = 'text-on-surface' }: { label: string; value: number; tone?: string }) {
  return (
    <div className="flex flex-col">
      <span className={`font-label-lg text-label-lg font-extrabold ${tone}`}>{value}</span>
      <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
    </div>
  );
}

function Row({ label, value, tone = 'text-on-surface' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-center justify-between font-label-md text-label-md">
      <span className="text-on-surface-variant">{label}</span>
      <span className={`font-bold tabular-nums ${tone}`}>{value}</span>
    </div>
  );
}

/** Gradients and the blur used by the scene (one scene per page, so fixed ids are fine). */
function SceneDefs() {
  return (
    <defs>
      <linearGradient id="bf-wall" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#18234f" />
        <stop offset="0.84" stopColor="#0f1733" />
      </linearGradient>
      <radialGradient id="bf-spot" cx="0.5" cy="0" r="0.95">
        <stop offset="0" stopColor="#a3e635" stopOpacity="0.16" />
        <stop offset="1" stopColor="#a3e635" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="bf-beam" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#eaf0ff" stopOpacity="0.08" />
        <stop offset="1" stopColor="#eaf0ff" stopOpacity="0" />
      </linearGradient>
      <linearGradient id="bf-floor" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#0b1020" />
        <stop offset="1" stopColor="#070b17" />
      </linearGradient>
      <linearGradient id="bf-top" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#2c3655" />
        <stop offset="1" stopColor="#1c2440" />
      </linearGradient>
      <linearGradient id="bf-stem" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#0b1020" />
        <stop offset="0.45" stopColor="#2c3655" />
        <stop offset="1" stopColor="#0b1020" />
      </linearGradient>
      <linearGradient id="bf-plastic" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#eaf0ff" stopOpacity="0.6" />
        <stop offset="0.3" stopColor="#eaf0ff" stopOpacity="0.22" />
        <stop offset="0.75" stopColor="#eaf0ff" stopOpacity="0.14" />
        <stop offset="1" stopColor="#eaf0ff" stopOpacity="0.5" />
      </linearGradient>
      <linearGradient id="bf-water" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#c7d4ff" />
        <stop offset="0.5" stopColor="#8ea2f0" />
        <stop offset="1" stopColor="#5d74d6" />
      </linearGradient>
      <linearGradient id="bf-cap" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#84cc16" />
        <stop offset="0.45" stopColor="#d9f99d" />
        <stop offset="1" stopColor="#6b9a1c" />
      </linearGradient>
      <linearGradient id="bf-label" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#1c2440" />
        <stop offset="0.45" stopColor="#2b3a70" />
        <stop offset="1" stopColor="#0b1020" />
      </linearGradient>
      <filter id="bf-blur" x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur stdDeviation="3" />
      </filter>
    </defs>
  );
}

// Fluting on the table's pedestal.
const FLUTES = Array.from({ length: 10 }, (_, i) => `M${135 + i * 10} ${WORLD.surfaceY + 20}V${WORLD.floorY - 24}`).join('');

/** Pedestal table. Its top runs from tableLeft to tableRight at surfaceY, as in bottle-physics. */
function Table() {
  const { surfaceY: y, tableLeft: l, tableRight: r, floorY } = WORLD;
  const cx = (l + r) / 2;
  const rx = (r - l) / 2;
  return (
    <g>
      <ellipse cx={cx} cy={floorY} rx={92} ry={8} fill="#000" opacity={0.5} filter="url(#bf-blur)" />
      <rect x={cx - 55} y={y + 14} width={110} height={floorY - y - 18} fill="url(#bf-stem)" />
      <path d={FLUTES} stroke="#0b1020" strokeOpacity={0.5} strokeWidth={2} />
      <rect x={cx - 55} y={floorY - 20} width={110} height={3} fill="#a3e635" opacity={0.6} />
      <ellipse cx={cx} cy={floorY - 4} rx={55} ry={6} fill="#151c33" />
      <ellipse cx={cx} cy={y + 16} rx={55} ry={6} fill="#070b17" opacity={0.85} />
      {/* top: the front edge, the face, a neon rim along the front and a soft highlight at the back */}
      <path d={`M${l} ${y}A${rx} 13 0 0 0 ${r} ${y}V${y + 10}A${rx} 13 0 0 1 ${l} ${y + 10}Z`} fill="#151c33" />
      <ellipse cx={cx} cy={y} rx={rx} ry={13} fill="url(#bf-top)" />
      <path d={`M${l} ${y}A${rx} 13 0 0 0 ${r} ${y}`} fill="none" stroke="#a3e635" strokeWidth={2} opacity={0.8} />
      <path d={`M${l + 8} ${y}A${rx - 8} 10 0 0 1 ${r - 8} ${y}`} fill="none" stroke="#eaf0ff" strokeOpacity={0.18} strokeWidth={1.5} />
    </g>
  );
}

const HALF = BOTTLE.w / 2;

/**
 * The XGAME bottle: lime cap, Midnight label with the mark, water low in the bottle. Drawn in
 * the physics box (BOTTLE.w × BOTTLE.h) with the origin at its centre of mass.
 */
function Bottle() {
  return (
    <g transform={`translate(0 ${BOTTLE.h * BOTTLE.com})`}>
      {/* base at y 0, top of the cap at y -BOTTLE.h */}
      <path
        d={`M-7-101H7V-94C7-88 ${HALF}-84 ${HALF}-72V-7C${HALF}-3 17 0 13 0H-13C-17 0-${HALF}-3-${HALF}-7V-72C-${HALF}-84-7-88-7-94Z`}
        fill="url(#bf-plastic)"
        stroke="#eaf0ff"
        strokeOpacity={0.8}
        strokeWidth={1.5}
      />
      <path
        d={`M-${HALF - 1.5}-38C-10-42 8-34 ${HALF - 1.5}-39V-7C${HALF - 1.5}-3.5 16-1.5 12.5-1.5H-12.5C-16-1.5-${HALF - 1.5}-3.5-${HALF - 1.5}-7Z`}
        fill="url(#bf-water)"
        opacity={0.92}
      />
      <path d={`M-${HALF - 1.5}-38C-10-42 8-34 ${HALF - 1.5}-39`} fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={1.2} />
      <rect x={-HALF} y={-68} width={BOTTLE.w} height={22} fill="url(#bf-label)" />
      <path d={`M-${HALF}-68H${HALF}M-${HALF}-46H${HALF}`} stroke="#a3e635" strokeWidth={2} />
      <g transform="translate(-8 -65) scale(0.16)">
        <MarkShapes cutout="#1c2440" />
      </g>
      <path d="M-13-74V-70M-13-42V-10" stroke="#fff" strokeOpacity={0.6} strokeWidth={2.5} strokeLinecap="round" />
      <path d={`M-${HALF}-28H${HALF}M-${HALF}-18H${HALF}`} stroke="#eaf0ff" strokeOpacity={0.2} strokeWidth={1} />
      <rect x={-8} y={-112} width={16} height={12} rx={2.5} fill="url(#bf-cap)" />
      <path d="M-4.5-110V-102M-1.5-110V-102M1.5-110V-102M4.5-110V-102" stroke="#3f6212" strokeOpacity={0.55} strokeWidth={1.2} />
    </g>
  );
}
