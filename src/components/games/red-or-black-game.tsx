'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { useLive } from '@/lib/live';
import { num } from '@/lib/money';
import { playSound, useMusic, usePreloadSounds, type Playing } from '@/lib/sound';
import { RED_OR_BLACK, RED_OR_BLACK_MUSIC, RED_OR_BLACK_PRELOAD } from './game-sounds';
import { PausedNotice } from './paused-notice';
import { CardBack, PlayingCard, cardFromCode, isRed, type Card } from './playing-card';
import { StakeInput } from './stake-input';
import { useGamePause } from './use-games-catalog';

type Color = 'red' | 'black';
type Phase = 'ready' | 'dealing' | 'revealing' | 'result';
type Outcome = { won: boolean; amount: number; pick: Color };
type Stats = { played: number; won: number; streak: number };

type PlayResult = {
  card: string;
  color: Color;
  won: boolean;
  stake: number;
  payout: number;
  /** What a right guess pays per unit staked. */
  rate?: number;
  /** The chance a guess is right. */
  win_chance?: number;
  balance: number;
  stats: Stats;
};

const showRate = (rate: number) => String(Number(rate.toFixed(2)));
const showChance = (chance: number) => `${Number((chance * 100).toFixed(1))}%`;
const DEAL_MS = 350;
const FLIP_MS = 750;

const colorOf = (card: Card): Color => (isRed(card.suit) ? 'red' : 'black');

export function RedOrBlackGame() {
  const { profile, balance, setBalance, settings, money } = useApp();
  const limits = settings.gameLimits.red_or_black;
  const { paused, reason, holdReason, recheck } = useGamePause('red-or-black');

  const [picked, setStake] = useState<number | null>(null);
  // Until the player sets one: a round amount in their currency, about 10 cedis.
  const stake = picked ?? Math.min(limits.max, Math.max(limits.min, money.toGhs(money.nice(10))));
  const [phase, setPhase] = useState<Phase>('ready');
  const [current, setCurrent] = useState<Card | null>(null);
  const [faceUp, setFaceUp] = useState(false);
  const [fan, setFan] = useState<Card[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [colors, setColors] = useState<Color[]>([]);
  // The payout and win chance the server last reported; until then, the settings.
  const [serverRate, setServerRate] = useState<number | null>(null);
  const [serverChance, setServerChance] = useState<number | null>(null);
  const rate = serverRate ?? limits.payout;
  const winChance = serverChance ?? limits.winChance;
  const [stats, setStats] = useState<Stats>({ played: 0, won: 0, streak: 0 });
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // The victory sound runs about 10 s; it's cut short when the next round starts or the page closes.
  const fanfare = useRef<{ sound: Playing | null }>({ sound: null });

  usePreloadSounds(RED_OR_BLACK_PRELOAD);
  useMusic(RED_OR_BLACK_MUSIC);

  useEffect(() => {
    const pending = timers.current;
    const victory = fanfare.current;
    return () => {
      pending.forEach(clearTimeout);
      victory.sound?.stop();
    };
  }, []);

  // The payout, recent colours and stats, kept on the server.
  useEffect(() => {
    if (!profile) return;
    let alive = true;
    rpc<{ rate?: number; win_chance?: number; recent: string[]; stats: Stats }>('rb_state').then(
      (state) => {
        if (!alive) return;
        if (state.rate !== undefined) setServerRate(num(state.rate));
        if (state.win_chance !== undefined) setServerChance(num(state.win_chance));
        setStats(state.stats);
        setColors(
          state.recent
            .map(cardFromCode)
            .filter((c): c is Card => c !== null)
            .map(colorOf),
        );
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [profile]);

  // An admin changed the odds: the payout and win chance the server uses now.
  const reloadOdds = useCallback(() => {
    if (!profile) return;
    rpc<{ rate?: number; win_chance?: number }>('rb_state').then(
      (state) => {
        if (state.rate !== undefined) setServerRate(num(state.rate));
        if (state.win_chance !== undefined) setServerChance(num(state.win_chance));
      },
      () => {},
    );
  }, [profile]);
  useLive('settings', reloadOdds);

  const later = (ms: number, fn: () => void) => timers.current.push(setTimeout(fn, ms));

  async function predict(pick: Color) {
    if (phase === 'dealing' || phase === 'revealing' || paused) return;
    playSound(RED_OR_BLACK.choice);
    fanfare.current.sound?.stop(0.3);
    fanfare.current.sound = null;
    if (balance !== null && stake > balance) {
      setError(friendlyMessage('insufficient_funds'));
      return;
    }
    setError('');
    setOutcome(null);

    // Last round's card slides into the fan and a face-down card is dealt while the server draws.
    if (current) setFan((f) => [current, ...f].slice(0, 3));
    setCurrent(null);
    setFaceUp(false);
    setRound((r) => r + 1);
    setPhase('dealing');
    const dealtAt = performance.now();

    let result: PlayResult;
    try {
      result = await rpc<PlayResult>('rb_play', { p_stake: stake, p_pick: pick });
    } catch (err) {
      setError(friendlyMessage(err));
      setPhase('ready');
      // Paused or put on hold while this page was open: show it straight away.
      if (errorCode(err) === 'game_paused' || errorCode(err) === 'play_held') recheck();
      return;
    }
    const card = cardFromCode(result.card);
    if (!card) {
      setError(friendlyMessage('server_error'));
      setPhase('ready');
      return;
    }

    setCurrent(card);
    const wait = Math.max(0, DEAL_MS - (performance.now() - dealtAt));
    later(wait, () => {
      setFaceUp(true);
      setPhase('revealing');
    });
    later(wait + FLIP_MS, () => {
      const won = result.won;
      if (won) fanfare.current.sound = playSound(RED_OR_BLACK.victory);
      else playSound(RED_OR_BLACK.failed);
      setBalance(num(result.balance));
      setOutcome({ won, amount: won ? num(result.payout) - num(result.stake) : num(result.stake), pick });
      setColors((c) => [colorOf(card), ...c].slice(0, 16));
      setStats(result.stats);
      if (result.rate !== undefined) setServerRate(num(result.rate));
      if (result.win_chance !== undefined) setServerChance(num(result.win_chance));
      setPhase('result');
    });
  }

  const busy = phase === 'dealing' || phase === 'revealing';
  // Oldest card on the left, the card in play on top at the right (as in a hand fan).
  const hand: (Card | null)[] = [...[...fan].reverse(), current];
  const mid = (hand.length - 1) / 2;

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
          <Stat label="Played" value={stats.played} />
          <Stat label="Won" value={stats.won} tone="text-primary" />
          <Stat label="Streak" value={stats.streak} tone="text-tertiary" />
        </div>
      </div>

      {reason && <PausedNotice game="Red or Black" reason={reason} holdReason={holdReason} />}

      {/* Card table */}
      <section className="relative rounded-2xl overflow-hidden shadow-xl bg-midnight ring-1 ring-primary/25">
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 50% 45%, rgba(163,230,53,0.14) 0%, rgba(163,230,53,0) 45%), radial-gradient(ellipse at 50% 40%, #1f2c63 0%, #0b1020 72%), repeating-linear-gradient(0deg, rgba(234,240,255,0.02) 0 1px, transparent 1px 3px)',
          }}
        />

        <div className="relative flex items-center justify-between px-space-md pt-space-md">
          <div className="flex items-center gap-2">
            <div className="relative w-8 h-11">
              <CardBack className="absolute inset-0 w-full h-full translate-x-1 -translate-y-1 opacity-60" />
              <CardBack className="absolute inset-0 w-full h-full" />
            </div>
            <div className="flex flex-col">
              <span className="font-label-sm text-label-sm text-white/50 uppercase tracking-wider">Win chance</span>
              <span className="font-label-md text-label-md text-white font-bold">{showChance(winChance)} a round</span>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-1 max-w-[50%]" aria-label="Last colours drawn">
            {colors.map((c, i) => (
              <span
                key={`${colors.length - i}-${c}`}
                className={`w-3 h-3 rounded-full ${c === 'red' ? 'bg-[#e3191f]' : 'bg-[#f2f2f2]/15 ring-1 ring-white/40'}`}
              />
            ))}
          </div>
        </div>

        <div className="relative h-[270px]">
          {hand.map((card, i) => {
            const isCurrent = i === hand.length - 1;
            const offset = (i - mid) * 36;
            const angle = (i - mid) * 12;
            return (
              <div
                key={isCurrent ? `current-${round}` : `fan-${fan.length - i}-${card?.rank}${card?.suit}`}
                className="absolute left-1/2 bottom-6 w-[128px] transition-transform duration-300"
                style={{
                  transform: `translateX(-50%) translateX(${offset}px) rotate(${angle}deg)`,
                  transformOrigin: '50% 115%',
                  zIndex: i,
                }}
              >
                {isCurrent ? (
                  <div className={`card-3d w-full${phase === 'dealing' ? ' animate-[deal_0.35s_ease-out]' : ''}`}>
                    <div
                      className="card-3d-inner w-full aspect-[5/7]"
                      style={{ transform: faceUp && card ? 'rotateY(0deg)' : 'rotateY(180deg)' }}
                    >
                      <div className="card-3d-face drop-shadow-[0_10px_20px_rgba(0,0,0,0.7)]">
                        {card && <PlayingCard card={card} className="w-full h-full" />}
                      </div>
                      <div className="card-3d-face drop-shadow-[0_10px_20px_rgba(0,0,0,0.7)]" style={{ transform: 'rotateY(180deg)' }}>
                        <CardBack className="w-full h-full" />
                      </div>
                    </div>
                  </div>
                ) : (
                  card && <PlayingCard card={card} className="w-full h-auto drop-shadow-[0_8px_16px_rgba(0,0,0,0.7)]" />
                )}
              </div>
            );
          })}
        </div>

        {/* Result banner */}
        <div className="relative px-space-md pb-space-md">
          <div
            role="status"
            aria-live="polite"
            className={`rounded-full py-2 px-space-md text-center font-label-lg text-label-lg font-bold transition-colors ${
              outcome ? (outcome.won ? 'bg-primary/20 text-primary' : 'bg-error-container/40 text-error') : 'bg-white/5 text-white/70'
            }`}
          >
            {busy
              ? 'Revealing the card…'
              : paused && !outcome
                ? reason === 'held'
                  ? 'Playing is on hold'
                  : 'Paused for now'
                : outcome
                ? outcome.won
                  ? `${outcome.pick === 'red' ? 'Red' : 'Black'} it is! You won +${money.format(outcome.amount)}`
                  : `It was ${outcome.pick === 'red' ? 'black' : 'red'}. You lost ${money.format(outcome.amount)}`
                : 'Predict the colour of the next card'}
          </div>
        </div>
      </section>

      {/* Controls */}
      <section className="rounded-2xl bg-surface-container p-space-md flex flex-col gap-space-md shadow-lg">
        <div className="flex items-center gap-space-md">
          <StakeInput value={stake} onChange={setStake} quick={[5, 10, 20, 50]} min={limits.min} max={limits.max} disabled={busy} />
          <div className="flex-1 flex flex-col gap-1">
            <div className="flex items-center justify-between font-label-md text-label-md">
              <span className="text-on-surface-variant">Stake</span>
              <span className="text-on-surface font-bold tabular-nums">{money.format(stake)}</span>
            </div>
            <div className="flex items-center justify-between font-label-md text-label-md">
              <span className="text-on-surface-variant">Pays</span>
              <span className="text-primary font-bold">{showRate(rate)}x</span>
            </div>
            <div className="flex items-center justify-between font-label-md text-label-md">
              <span className="text-on-surface-variant">Possible win</span>
              <span className="text-primary font-bold tabular-nums">{money.format(Math.round(stake * rate * 100) / 100)}</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-space-sm">
          <button
            type="button"
            disabled={busy || paused}
            onClick={() => void predict('red')}
            className="h-16 rounded-2xl bg-[#c8102e] text-white flex flex-col items-center justify-center shadow-[0_6px_20px_rgba(200,16,46,0.4)] active:scale-95 transition-all disabled:opacity-50"
          >
            <span className="text-[18px] leading-none tracking-widest">♥ ♦</span>
            <span className="font-label-lg text-[16px] font-extrabold tracking-wider mt-1">RED</span>
          </button>
          <button
            type="button"
            disabled={busy || paused}
            onClick={() => void predict('black')}
            className="h-16 rounded-2xl bg-midnight border border-ice/30 text-ice flex flex-col items-center justify-center shadow-[0_6px_20px_rgba(0,0,0,0.5)] active:scale-95 transition-all disabled:opacity-50"
          >
            <span className="text-[18px] leading-none tracking-widest">♠ ♣</span>
            <span className="font-label-lg text-[16px] font-extrabold tracking-wider mt-1">BLACK</span>
          </button>
        </div>

        {error && <p className="font-body-sm text-body-sm text-error text-center">{error}</p>}
      </section>

      {/* How to play */}
      <section className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-xs shadow-inner">
        <div className="flex items-center gap-1.5 text-secondary">
          <Icon name="info" className="text-[18px]" />
          <h3 className="font-label-lg text-label-lg font-bold">How to play</h3>
        </div>
        <ol className="list-decimal pl-5 font-body-sm text-body-sm text-on-surface-variant space-y-1">
          <li>Set your stake.</li>
          <li>Predict the colour of the next card: red (hearts, diamonds) or black (spades, clubs).</li>
          <li>The card is turned over. Guess right and you&apos;re paid {showRate(rate)}x your stake; guess wrong and you lose it.</li>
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
