'use client';

import { useState } from 'react';
import { DIFFICULTY, isDifficulty, type Difficulty } from '@/components/games/bottle-physics';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { Card, Chip, ErrorNote, Field, INPUT, Loading, Toggle, useLoad } from './admin-ui';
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
 * Admin > Games: how hard each game is and what it pays, its real results, and the players online:
 * the real ones (only admins see them) and the crowd players are shown.
 */
export function GamesPanel() {
  const { data, error, code, reload } = useLoad<AdminGames>('admin_games', fetchArgs);
  // Which form was just saved; kept here because the form itself starts again from the saved values.
  const [saved, setSaved] = useState('');
  if (!data) {
    if (code === 'database_not_ready') {
      return <ErrorNote message="Paste the new SQL (20261107120000_plans_crowds_odds.sql) in the Supabase SQL editor to use this screen." />;
    }
    return error ? <ErrorNote message={error} /> : <Loading rows={3} />;
  }
  const onSaved = (id: string) => () => {
    setSaved(id);
    setTimeout(() => setSaved((c) => (c === id ? '' : c)), 2500);
    reload();
  };
  // Each form starts again from the saved values after a save.
  const stamp = JSON.stringify(data.limits);
  return (
    <div className="flex flex-col gap-space-md">
      <LiveNow online={data.online} shown={data.shown} />
      {GAMES.map((g) => (
        <GameCard
          key={`${g.key}:${stamp}`}
          game={g}
          limits={data.limits}
          results={data.results[g.key]}
          saved={saved === g.key}
          onSaved={onSaved(g.key)}
        />
      ))}
      <CrowdCard key={JSON.stringify(data.simulated_players)} value={data.simulated_players} saved={saved === 'crowd'} onSaved={onSaved('crowd')} />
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
}: {
  game: GameInfo;
  limits: AdminGames['limits'];
  results: { today: Results; week: Results } | undefined;
  saved: boolean;
  onSaved: () => void;
}) {
  const saved = obj(limits[game.key]);
  const [min, setMin] = useState(text(saved.min));
  const [max, setMax] = useState(text(saved.max));
  const [win, setWin] = useState(text(Math.round(num(saved.win_chance, game.key === 'red_or_black' ? 0.5 : 0.48) * 1000) / 10));
  const [payout, setPayout] = useState(text(num(saved.payout, game.key === 'red_or_black' ? 1.9 : 2)));
  const [difficulty, setDifficulty] = useState<Difficulty>(isDifficulty(saved.difficulty) ? saved.difficulty : 'normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const chance = parse(win) / 100;
  const pays = parse(payout);
  // What players get back on average, as a share of their stakes.
  const back = game.key === 'aviator' ? 2 * chance : chance * pays;
  const level = game.presets ? LEVELS.find((l) => game.presets![l] === parse(win)) : difficulty;

  async function save() {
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

        <ErrorNote message={error} />
        <div className="flex items-center gap-space-sm">
          <button
            type="submit"
            disabled={busy}
            className="h-10 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            Save {game.name}
          </button>
          {done && (
            <span role="status" className="flex items-center gap-1 font-label-md text-label-md text-primary">
              <Icon name="check_circle" className="text-[16px]" />
              Saved
            </span>
          )}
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

function CrowdCard({ value, saved: done, onSaved }: { value: AdminGames['simulated_players']; saved: boolean; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(value.enabled !== false);
  const [min, setMin] = useState(text(value.min ?? 120));
  const [max, setMax] = useState(text(value.max ?? 850));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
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
        <ErrorNote message={error} />
        <div className="flex items-center gap-space-sm">
          <button
            type="submit"
            disabled={busy}
            className="h-10 px-space-md rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            Save
          </button>
          {done && (
            <span role="status" className="flex items-center gap-1 font-label-md text-label-md text-primary">
              <Icon name="check_circle" className="text-[16px]" />
              Saved
            </span>
          )}
        </div>
      </Card>
    </form>
  );
}
