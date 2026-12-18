'use client';

import { useState } from 'react';
import { DIFFICULTY, isDifficulty, type Difficulty } from '@/components/games/bottle-physics';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { SECTIONS, STATS_POLL_MS } from './admin-sections';
import { BTN_PRIMARY, Card, Chip, ErrorNote, Field, INPUT, LiveSavedNote, Loading, Toggle, useLoad } from './admin-ui';
import { StaleNote, useFormSync, type FormSync } from './ops-form-sync';
import { LiveBetsCard } from './live-bets';
import { GamesCatalogCard } from './ops-games-catalog';
import { Num, obj, parse, text } from './settings-panel';

type GameKey = 'aviator' | 'red_or_black' | 'bottle_flip';
type Counts = { total: number; games: Record<string, number> };
type Results = { rounds: number; players: number; wins: number; staked: number; paid: number };

type AdminGames = {
  limits: Record<string, Record<string, unknown>>;
  simulated_players: { enabled?: boolean; min?: number; max?: number };
  online: Counts;
  shown: Counts;
  results: Record<GameKey, { today: Results; week: Results }>;
};

type GameInfo = {
  key: GameKey;
  slug: string;
  name: string;
  icon: IconName;
  /** What the win chance means for this game. */
  chanceHint: string;
  /** Preset win chances (Aviator, Red or Black), in %. */
  presets?: Record<Difficulty, number>;
  /** Whether the admin sets what a win pays. */
  payout: boolean;
};

const GAMES: GameInfo[] = [
  {
    key: 'aviator',
    slug: 'aviator',
    name: 'Aviator',
    icon: 'rocket_launch',
    chanceHint: 'The chance a round flies past 2x. Lower means the plane flies away earlier.',
    presets: { easy: 49.5, normal: 48.5, hard: 45, expert: 40 },
    payout: false,
  },
  {
    key: 'red_or_black',
    slug: 'red-or-black',
    name: 'Red or Black',
    icon: 'playing_cards',
    chanceHint: 'The chance a player’s guess is right.',
    presets: { easy: 52, normal: 50, hard: 45, expert: 40 },
    payout: true,
  },
  {
    key: 'bottle_flip',
    slug: 'bottle-flip',
    name: 'Bottle Flip',
    icon: 'sports_bar',
    chanceHint: 'The chance a bottle that lands upright stays standing. Landing it is up to the player’s skill.',
    payout: true,
  },
];

const LEVELS = Object.keys(DIFFICULTY) as Difficulty[];
const pct = (fraction: number) => `${Number((fraction * 100).toFixed(1))}%`;

const fetchArgs = {};

/**
 * Admin > Games: which games are on and their order, how hard each game is and what it pays,
 * its real results, and the players online: the real ones (only admins see them) and the crowd
 * players are shown. Everything reloads live; a form with unsaved edits keeps them.
 */
export function GamesPanel() {
  // Rounds and players online send no signal, so the results load again every 15 s too.
  const { data, error, code, reload } = useLoad<AdminGames>('admin_games', fetchArgs, true, { live: SECTIONS.games.live, pollMs: STATS_POLL_MS });
  // Which form was just saved; kept here because the form itself starts again from the saved values.
  const [saved, setSaved] = useState('');
  const { formFor, done } = useFormSync();
  if (!data) {
    // The games list loads on its own, so it shows (and stays) while the rest loads.
    return (
      <div className="flex flex-col gap-space-md">
        <GamesCatalogCard />
        {code === 'database_not_ready' ? (
          <ErrorNote message="Paste the new SQL (20261107120000_plans_crowds_odds.sql) in the Supabase SQL editor to set odds and stakes here." />
        ) : error ? (
          <ErrorNote message={error} />
        ) : (
          <Loading rows={3} />
        )}
      </div>
    );
  }
  const onSaved = (id: string) => () => {
    setSaved(id);
    setTimeout(() => setSaved((c) => (c === id ? '' : c)), 2500);
    done(id);
    reload();
  };
  // A form starts again from the saved values when they change, unless it has unsaved edits.
  const crowd = formFor('crowd', data.simulated_players);
  return (
    <div className="flex flex-col gap-space-md">
      <GamesCatalogCard />
      <LiveNow online={data.online} shown={data.shown} />
      <LiveBetsCard />
      {GAMES.map((g) => {
        const { key, sync } = formFor(g.key, data.limits?.[g.key]);
        return (
          <GameCard
            key={key}
            game={g}
            limits={data.limits}
            results={data.results?.[g.key]}
            saved={saved === g.key}
            onSaved={onSaved(g.key)}
            sync={sync}
          />
        );
      })}
      <CrowdCard
        key={crowd.key}
        value={data.simulated_players}
        saved={saved === 'crowd'}
        onSaved={onSaved('crowd')}
        sync={crowd.sync}
      />
      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        New odds apply from the next round. Every game shows players its win chance and what it pays.
      </p>
    </div>
  );
}

function LiveNow({ online, shown }: { online: Counts; shown: Counts }) {
  const row = (c: Counts) =>
    GAMES.map((g) => `${g.name} ${formatWhole(num(c.games?.[g.slug]))}`).join(' · ');
  return (
    <Card>
      <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
        <Icon name="sensors" className="text-[20px] text-primary" />
        Playing now
      </h2>
      <div className="grid grid-cols-2 gap-space-xs">
        <div className="rounded-lg bg-surface-container-low p-space-sm">
          <span className="font-label-sm text-label-sm text-on-surface-variant">Real players</span>
          <span className="block font-headline-md text-headline-md text-on-surface font-bold tabular-nums">{formatWhole(num(online.total))}</span>
          <span className="block font-body-sm text-[11px] text-on-surface-variant">{row(online)}</span>
          <span className="block mt-0.5 font-body-sm text-[11px] text-tertiary">Only admins see this</span>
        </div>
        <div className="rounded-lg bg-surface-container-low p-space-sm">
          <span className="font-label-sm text-label-sm text-on-surface-variant">What players see</span>
          <span className="block font-headline-md text-headline-md text-on-surface font-bold tabular-nums">{formatWhole(num(shown.total))}</span>
          <span className="block font-body-sm text-[11px] text-on-surface-variant">{row(shown)}</span>
        </div>
      </div>
    </Card>
  );
}

function GameCard({
  game,
  limits,
  results,
  saved: done,
  onSaved,
  sync,
}: {
  game: GameInfo;
  limits: AdminGames['limits'];
  results: { today: Results; week: Results } | undefined;
  saved: boolean;
  onSaved: () => void;
  sync: FormSync;
}) {
  const saved = obj(limits?.[game.key]);
  const [min, setMinRaw] = useState(text(saved.min));
  const [max, setMaxRaw] = useState(text(saved.max));
  const [win, setWinRaw] = useState(text(Math.round(num(saved.win_chance, game.key === 'red_or_black' ? 0.5 : 0.48) * 1000) / 10));
  const [payout, setPayoutRaw] = useState(text(num(saved.payout, game.key === 'red_or_black' ? 1.9 : 2)));
  const [difficulty, setDifficultyRaw] = useState<Difficulty>(isDifficulty(saved.difficulty) ? saved.difficulty : 'normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  // Every edit marks the form as changed, so live updates leave it alone.
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      if (!changed) {
        setChanged(true);
        sync.onEdit();
      }
    };
  const setMin = edit(setMinRaw);
  const setMax = edit(setMaxRaw);
  const setWin = edit(setWinRaw);
  const setPayout = edit(setPayoutRaw);
  const setDifficulty = edit(setDifficultyRaw);

  const chance = parse(win) / 100;
  const pays = parse(payout);
  // What players get back on average, as a share of their stakes.
  const back = game.key === 'aviator' ? 2 * chance : chance * pays;
  const level = game.presets ? LEVELS.find((l) => game.presets![l] === parse(win)) : difficulty;
  // The same limits as the server's check of game_limits.
  const problem =
    !Number.isFinite(parse(min)) || !Number.isFinite(parse(max))
      ? 'Enter the smallest and biggest bet in GHS.'
      : parse(min) < 5
        ? 'The smallest bet must be at least 5 GHS.'
      : parse(min) > parse(max)
        ? 'The smallest bet cannot be more than the biggest.'
        : !(chance >= 0.01 && chance <= 0.99)
          ? 'The win chance must be from 1% to 99%.'
          : game.payout && !(pays >= 1.01 && pays <= 100)
            ? 'A win must pay from 1.01x to 100x.'
            : '';

  async function save() {
    if (problem) return;
    setBusy(true);
    setError('');
    const next = { ...obj(limits[game.key]), min: parse(min), max: parse(max), win_chance: Math.round(chance * 10000) / 10000 } as Record<string, unknown>;
    delete next.edge;
    if (game.payout) next.payout = pays;
    if (game.key === 'bottle_flip') next.difficulty = difficulty;
    try {
      await rpc('admin_update_setting', { p_key: 'game_limits', p_value: { ...limits, [game.key]: next } });
      onSaved();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Card className="gap-space-md">
        <div className="flex items-center justify-between gap-space-sm">
          <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
            <Icon name={game.icon} className="text-[20px] text-primary" />
            {game.name}
          </h2>
          <Chip tone={level === 'easy' ? 'good' : level === 'hard' || level === 'expert' ? 'warn' : 'muted'}>
            {level ? DIFFICULTY[level].label : 'Custom'}
          </Chip>
        </div>

        {/* Difficulty */}
        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
            {game.key === 'bottle_flip' ? 'Landing difficulty' : 'Difficulty'}
          </span>
          <div className="grid grid-cols-4 gap-1 p-1 rounded-full bg-surface-container-lowest">
            {LEVELS.map((l) => {
              const on = level === l;
              return (
                <button
                  key={l}
                  type="button"
                  aria-pressed={on}
                  onClick={() => (game.presets ? setWin(String(game.presets[l])) : setDifficulty(l))}
                  className={`h-8 rounded-full font-label-md text-label-md font-semibold transition-all ${on ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant'}`}
                >
                  {DIFFICULTY[l].label}
                </button>
              );
            })}
          </div>
          <span className="font-body-sm text-[11px] leading-snug text-on-surface-variant/80">
            {game.presets
              ? `Sets the win chance: ${LEVELS.map((l) => `${DIFFICULTY[l].label} ${game.presets![l]}%`).join(', ')}.`
              : `How straight the bottle must land to stand: within ${DIFFICULTY[difficulty].lean}° of upright, spinning slowly, away from the table's ends. ${difficulty === 'normal' ? 'Normal is how the game has always played.' : ''}`}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-space-xs">
          <Field label="Win chance (%)" hint={game.chanceHint}>
            <Num value={win} onChange={setWin} step="0.1" label={`${game.name} win chance`} />
          </Field>
          {game.payout ? (
            <Field label="A win pays (x stake)" hint="What a winning round pays back, stake included.">
              <Num value={payout} onChange={setPayout} step="0.01" label={`${game.name} payout`} />
            </Field>
          ) : (
            <div className="rounded-lg bg-surface-container-low p-space-sm font-body-sm text-[11px] leading-snug text-on-surface-variant">
              Players choose when to cash out. The plane reaches 2x in {Number.isFinite(chance) ? pct(chance) : '…'} of rounds and 10x in{' '}
              {Number.isFinite(chance) ? pct(chance / 5) : '…'}.
            </div>
          )}
        </div>

        <ReturnNote game={game.key} back={back} />

        <div className="grid grid-cols-2 gap-space-xs">
          <Field label="Smallest bet (GHS)">
            <Num value={min} onChange={setMin} label={`${game.name} minimum`} />
          </Field>
          <Field label="Biggest bet (GHS)">
            <Num value={max} onChange={setMax} label={`${game.name} maximum`} />
          </Field>
        </div>

        {results && <ResultsRow results={results} />}

        {changed && problem && <p className="font-body-sm text-body-sm text-error">{problem}</p>}
        <StaleNote stale={sync.stale} onReload={sync.onReload} />
        <ErrorNote message={error} />
        <div className="flex flex-wrap items-center gap-space-sm">
          <button type="submit" disabled={busy || !changed || Boolean(problem)} className={BTN_PRIMARY}>
            {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            Save {game.name}
          </button>
          <LiveSavedNote show={done} />
        </div>
      </Card>
    </form>
  );
}

function ReturnNote({ game, back }: { game: GameKey; back: number }) {
  if (!Number.isFinite(back)) return null;
  const kept = 1 - back;
  return (
    <div className={`rounded-lg p-space-sm font-body-sm text-body-sm ${kept < 0 ? 'bg-error-container/30 text-error' : 'bg-surface-container-low text-on-surface'}`}>
      {game === 'bottle_flip' ? (
        <>
          Even a player whose every flick lands upright gets back at most <strong>{pct(back)}</strong> of their stakes, so the house
          keeps at least <strong>{pct(kept)}</strong>.
        </>
      ) : (
        <>
          Players get back <strong>{pct(back)}</strong> of what they stake on average. The house keeps <strong>{pct(kept)}</strong>.
        </>
      )}
      {kept < 0 && <span className="block font-bold mt-0.5">At this setting players win more than they stake: the house loses money.</span>}
    </div>
  );
}

function ResultsRow({ results }: { results: { today: Results; week: Results } }) {
  const line = (label: string, r: Results) => {
    const rounds = num(r.rounds);
    const kept = num(r.staked) - num(r.paid);
    return (
      <div className="flex flex-col">
        <span className="font-label-sm text-label-sm text-on-surface-variant">{label}</span>
        {rounds === 0 ? (
          <span className="font-body-sm text-body-sm text-on-surface-variant">No rounds</span>
        ) : (
          <span className="font-body-sm text-body-sm text-on-surface">
            {formatWhole(rounds)} rounds by {formatWhole(num(r.players))} {num(r.players) === 1 ? 'player' : 'players'}, won{' '}
            {pct(num(r.wins) / rounds)}. Kept{' '}
            <strong className={kept < 0 ? 'text-error' : 'text-primary'}>{formatMoney(kept)} GHS</strong> of {formatMoney(num(r.staked))}.
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-xs rounded-lg bg-surface-container-low p-space-sm">
      {line('Today (real players)', results.today)}
      {line('Last 7 days', results.week)}
    </div>
  );
}

function CrowdCard({
  value,
  saved: done,
  onSaved,
  sync,
}: {
  value: AdminGames['simulated_players'];
  saved: boolean;
  onSaved: () => void;
  sync: FormSync;
}) {
  const v = value ?? {};
  const [enabled, setEnabledRaw] = useState(v.enabled !== false);
  const [min, setMinRaw] = useState(text(v.min ?? 120));
  const [max, setMaxRaw] = useState(text(v.max ?? 850));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const edit =
    <T,>(set: (x: T) => void) =>
    (x: T) => {
      set(x);
      if (!changed) {
        setChanged(true);
        sync.onEdit();
      }
    };
  const setEnabled = edit(setEnabledRaw);
  const setMin = edit(setMinRaw);
  const setMax = edit(setMaxRaw);
  // The same limits as the server: whole numbers, 0 ≤ fewest ≤ most ≤ 100,000.
  const lo = parse(min);
  const hi = parse(max);
  const problem =
    !Number.isInteger(lo) || !Number.isInteger(hi)
      ? 'Use whole numbers.'
      : lo < 0 || hi > 100_000
        ? 'Use numbers from 0 to 100,000.'
        : lo > hi
          ? 'The fewest cannot be more than the most.'
          : '';

  async function save() {
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      await rpc('admin_update_setting', {
        p_key: 'simulated_players',
        p_value: { enabled, min: Math.round(parse(min)), max: Math.round(parse(max)) },
      });
      onSaved();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Card className="gap-space-md">
        <div>
          <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
            <Icon name="groups" className="text-[20px] text-primary" />
            Simulated players
          </h2>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
            Players see this many playing each game, plus the real players: the most in the evening, the fewest before dawn
            (platform time). Aviator gets the most, and its bet list fills with simulated bettors. You always see the real numbers.
          </p>
        </div>
        <div className="flex items-center justify-between gap-space-sm">
          <span className="font-label-md text-label-md text-on-surface">Show the simulated crowd</span>
          <Toggle checked={enabled} onChange={setEnabled} label="Show the simulated crowd" />
        </div>
        <div className={`grid grid-cols-2 gap-space-xs${enabled ? '' : ' opacity-50'}`}>
          <Field label="Fewest per game" hint="Never below this, at any hour.">
            <input type="number" inputMode="numeric" step="1" value={min} onChange={(e) => setMin(e.target.value)} className={INPUT} disabled={!enabled} />
          </Field>
          <Field label="Most (Aviator, busiest hour)" hint="The other games stay lower.">
            <input type="number" inputMode="numeric" step="1" value={max} onChange={(e) => setMax(e.target.value)} className={INPUT} disabled={!enabled} />
          </Field>
        </div>
        {changed && problem && <p className="font-body-sm text-body-sm text-error">{problem}</p>}
        <StaleNote stale={sync.stale} onReload={sync.onReload} />
        <ErrorNote message={error} />
        <div className="flex flex-wrap items-center gap-space-sm">
          <button type="submit" disabled={busy || !changed || Boolean(problem)} className={BTN_PRIMARY}>
            {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            Save
          </button>
          <LiveSavedNote show={done} />
        </div>
      </Card>
    </form>
  );
}
