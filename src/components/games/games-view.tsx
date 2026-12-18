'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import liveMultiplierArt from '@/assets/art/live-multiplier.svg';
import { useApp } from '@/components/app/app-provider';
import { ArtImage } from '@/components/art-image';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { GAME_NAMES } from '@/lib/games';
import { num } from '@/lib/money';
import { createClient } from '@/utils/supabase/client';
import { GAME_ART } from './game-art';
import { PausedNotice } from './paused-notice';
import { isPaused, useGamesCatalog, type CatalogGame, type GameCategory } from './use-games-catalog';
import { useGamesOverview } from './use-games-overview';

type Filter = GameCategory | 'popular';

const FILTERS: Record<Filter, { label: string; icon: IconName; iconClassName: string }> = {
  crash: { label: 'Crash Games', icon: 'rocket_launch', iconClassName: 'text-primary' },
  cards: { label: 'Card & Dice', icon: 'playing_cards', iconClassName: 'text-tertiary' },
  skill: { label: 'Skill Games', icon: 'sports_bar', iconClassName: 'text-secondary' },
  popular: { label: 'Popular Today', icon: 'local_fire_department', iconClassName: 'text-tertiary' },
};

const isFilter = (value: string | null): value is Filter => value !== null && value in FILTERS;

const TAG_STYLES = {
  primary: 'bg-primary/20 text-primary',
  secondary: 'bg-secondary-container/30 text-secondary',
  tertiary: 'bg-tertiary-container/30 text-tertiary',
} as const;

const PILL_ACTIVE =
  'shrink-0 px-3.5 py-1.5 rounded-full bg-secondary-container text-on-secondary-container font-label-md text-label-md shadow-[0_2px_12px_rgba(234,240,255,0.18)] flex items-center gap-1.5';
const PILL_IDLE =
  'shrink-0 px-3.5 py-1.5 rounded-full bg-surface-container hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface font-label-md text-label-md transition-colors flex items-center gap-1';

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function speechRecognition(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const noSubscription = () => () => {};

export function GamesView() {
  const { profile, online, settings, money } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const overview = useGamesOverview();
  const { games, loading } = useGamesCatalog();
  const [query, setQuery] = useState('');
  const [listening, setListening] = useState(false);
  const [favorites, setFavorites] = useState<ReadonlySet<string>>(new Set());
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const canListen = useSyncExternalStore(noSubscription, () => speechRecognition() !== null, () => false);
  const category = params.get('category');
  const filter: Filter | null = isFilter(category) ? category : null;
  // Titles only, case-insensitive (as in the Stitch script).
  const term = query.toLowerCase();

  // Favourites are saved to the player's account.
  useEffect(() => {
    if (!profile) return;
    void createClient()
      .from('favorite_games')
      .select('game')
      .then(({ data }) => data && setFavorites(new Set(data.map((row: { game: string }) => row.game))));
  }, [profile]);

  useEffect(() => () => recognition.current?.stop(), []);

  async function favorite(game: string) {
    if (!profile) return;
    const on = !favorites.has(game);
    const flip = (add: boolean) =>
      setFavorites((current) => {
        const next = new Set(current);
        if (add) next.add(game);
        else next.delete(game);
        return next;
      });
    flip(on);
    const table = createClient().from('favorite_games');
    const { error } = on
      ? await table.insert({ user_id: profile.id, game })
      : await table.delete().eq('user_id', profile.id).eq('game', game);
    if (error && !/duplicate/i.test(error.message)) flip(!on);
  }

  function listen() {
    const Recognition = speechRecognition();
    if (!Recognition) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const r = new Recognition();
    r.lang = navigator.language || 'en-US';
    r.interimResults = false;
    r.onresult = (event) => setQuery(event.results[0]?.[0]?.transcript.trim() ?? '');
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    recognition.current = r;
    setListening(true);
    r.start();
  }

  function choose(next: Filter | null) {
    router.replace(next ? `/games?category=${next}` : '/games', { scroll: false });
  }

  const categories = (Object.keys(FILTERS) as Filter[]).filter(
    (f) => f === 'popular' || games.some((game) => game.category === f),
  );
  let shown = games.filter((game) => game.title.toLowerCase().includes(term));
  if (filter === 'popular') shown = [...shown].sort((a, b) => num(b.plays_24h) - num(a.plays_24h));
  else if (filter) shown = shown.filter((game) => game.category === filter);

  const peak = overview?.aviator_peak_hour == null ? null : num(overview.aviator_peak_hour);
  const topWin = overview?.top_win_today ?? null;
  const topWinSlug = (topWin?.game ?? 'aviator').replace(/_/g, '-');
  const pausedSlug = (slug: string) => games.some((game) => game.slug === slug && isPaused(game));

  return (
    <div className="flex flex-col w-full pb-12">
      {/* An admin has put this player's playing on hold: every game refuses new rounds. */}
      {profile?.play_held && <PausedNotice reason="held" holdReason={profile.play_hold_reason} className="mx-margin mt-space-md" />}

      {/* Search */}
      <div className="px-margin pt-space-md flex items-center gap-space-sm">
        <div className="flex-1 relative flex items-center bg-surface-container rounded-full px-space-md py-2.5 shadow-inner">
          <Icon name="search" className="text-on-surface-variant text-[20px] mr-2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={listening ? 'Listening…' : 'Search games...'}
            aria-label="Search games"
            className="bg-transparent border-none outline-none font-body-sm text-body-sm text-on-surface placeholder:text-on-surface-variant/60 w-full"
          />
          {canListen && (
            <button
              type="button"
              aria-label={listening ? 'Stop voice search' : 'Voice search'}
              aria-pressed={listening}
              onClick={listen}
              className={`transition-colors flex items-center ${listening ? 'text-primary animate-pulse' : 'text-on-surface-variant hover:text-primary'}`}
            >
              <Icon name="mic" className="text-[18px]" />
            </button>
          )}
        </div>
      </div>

      {/* Category filter pills */}
      <div className="mt-space-md overflow-x-auto flex gap-space-xs px-margin">
        <button type="button" onClick={() => choose(null)} aria-pressed={filter === null} className={filter === null ? PILL_ACTIVE : PILL_IDLE}>
          <span>All</span>
          <span
            className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${filter === null ? 'text-on-secondary-container/80 bg-midnight/10' : 'bg-surface-container-high'}`}
          >
            {games.length}
          </span>
        </button>
        {categories.map((f) => (
          <button key={f} type="button" onClick={() => choose(f)} aria-pressed={filter === f} className={filter === f ? PILL_ACTIVE : PILL_IDLE}>
            <Icon name={FILTERS[f].icon} className={`text-[16px] ${filter === f ? '' : FILTERS[f].iconClassName}`} />
            <span>{FILTERS[f].label}</span>
          </button>
        ))}
      </div>

      {/* Live highlight */}
      <div className="px-margin mt-space-md">
        <div className="relative w-full rounded-2xl overflow-hidden bg-surface-container p-space-md flex items-center justify-between shadow-lg">
          <div className="flex flex-col z-10 max-w-[62%]">
            <div className="flex items-center gap-1.5 mb-1">
              <span className="px-2 py-0.5 rounded-full bg-primary/20 text-primary font-label-sm text-label-sm uppercase tracking-wider flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-primary animate-ping" /> Live Multiplier
              </span>
            </div>
            <h2 className="font-headline-md text-headline-md text-on-surface tracking-tight">Aviator Rush Hour</h2>
            <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
              {peak !== null ? `Top multiplier this hour: ${peak.toFixed(2)}x` : 'A new round takes off every few seconds'}
            </p>
            <div className="mt-space-sm flex items-center gap-2">
              {pausedSlug('aviator') ? (
                <span className="px-space-md py-1.5 rounded-full bg-surface-container-highest text-on-surface-variant font-label-md text-label-md font-bold">
                  Paused for now
                </span>
              ) : (
                <Link
                  href="/games/aviator"
                  className="px-space-md py-1.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_4px_14px_rgba(163,230,53,0.3)] active:scale-95 transition-all"
                >
                  Bet Now
                </Link>
              )}
              <span className="font-label-sm text-label-sm text-on-surface-variant">
                Min: {money.format(settings.gameLimits.aviator.min)}
              </span>
            </div>
          </div>
          <div className="w-24 h-24 shrink-0 relative flex items-center justify-center">
            <div className="absolute inset-0 bg-primary/10 rounded-full blur-xl animate-pulse" />
            <ArtImage
              src={liveMultiplierArt}
              alt="The Aviator plane climbing inside a gauge"
              eager
              className="relative w-24 h-24 object-contain drop-shadow-[0_8px_16px_rgba(0,0,0,0.6)]"
            />
          </div>
        </div>
      </div>

      {/* Section title */}
      <div className="px-margin mt-space-lg flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="font-headline-md text-headline-md text-on-surface">
            {filter ? FILTERS[filter].label : 'Trending Games'}
          </h3>
          <span className="w-2 h-2 rounded-full bg-primary" />
        </div>
        <div className="flex items-center gap-1 text-on-surface-variant font-label-sm text-label-sm">
          <Icon name="groups" className="text-[16px] text-primary" />
          <span>{online.total.toLocaleString('en-US')} Online</span>
        </div>
      </div>

      {/* Game grid */}
      <div className="px-margin mt-space-sm grid grid-cols-2 gap-space-sm">
        {loading && [0, 1, 2, 3].map((i) => <div key={i} className="h-56 rounded-2xl bg-surface-container animate-pulse" />)}
        {shown.map((game, i) => (
          <GameCard
            key={game.slug}
            game={game}
            aboveFold={i < 4}
            favorite={favorites.has(game.slug)}
            onFavorite={() => void favorite(game.slug)}
            playing={online.games[game.slug] ?? 0}
          />
        ))}
      </div>
      {!loading && shown.length === 0 && (
        <p className="px-margin mt-space-md text-center font-body-md text-body-md text-on-surface-variant">
          No games match “{query}”.
        </p>
      )}

      {/* Catalogue size */}
      {!loading && (
        <div className="px-margin mt-space-lg flex flex-col items-center justify-center">
          <span className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
            Showing {shown.length} of {games.length} games
          </span>
        </div>
      )}

      {/* Top win toast (sticks to the bottom while scrolling) */}
      <div className="px-margin mt-space-lg sticky bottom-2 z-40">
        <div className="w-full bg-surface-container-highest/95 backdrop-blur-md rounded-2xl p-space-sm px-space-md shadow-[0_12px_28px_rgba(0,0,0,0.6)] flex items-center justify-between">
          <div className="flex items-center gap-space-sm">
            <div className="w-9 h-9 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
              <Icon name="emoji_events" className="text-primary text-[20px]" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="font-label-sm text-[10px] text-tertiary uppercase font-bold tracking-wider">Top Win Today</span>
                <span className="w-1.5 h-1.5 rounded-full bg-primary" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="font-label-lg text-label-lg text-on-surface font-black">
                  {topWin ? money.format(num(topWin.amount)) : 'No wins yet'}
                </span>
                <span className="font-body-sm text-[11px] text-on-surface-variant">
                  {topWin ? `on ${GAME_NAMES[topWin.game] ?? topWin.game}` : 'be the first today'}
                </span>
              </div>
            </div>
          </div>
          {pausedSlug(topWinSlug) ? (
            <span className="shrink-0 px-3 py-1.5 rounded-full bg-surface-container text-on-surface-variant font-label-sm text-label-sm font-bold">
              Paused
            </span>
          ) : (
            <Link
              href={`/games/${topWinSlug}`}
              className="shrink-0 px-3 py-1.5 rounded-full bg-surface-container text-secondary font-label-sm text-label-sm font-bold flex items-center gap-0.5 hover:bg-secondary-container hover:text-on-secondary-container transition-all active:scale-95"
            >
              <span>Play</span>
              <Icon name="arrow_forward" className="text-[14px]" />
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

type GameCardProps = {
  game: CatalogGame;
  /** First two rows are on screen at load, so their art loads right away. */
  aboveFold: boolean;
  favorite: boolean;
  onFavorite: () => void;
  /** Players on this game right now. */
  playing: number;
};

function GameCard({ game, aboveFold, favorite, onFavorite, playing }: GameCardProps) {
  // Brief scale-up on every tap of the heart.
  const [popping, setPopping] = useState(false);
  const art = GAME_ART[game.slug];
  const href = `/games/${game.slug}`;
  // Paused by an admin: still listed, greyed out, and it can't be opened to play.
  const paused = isPaused(game);

  function tapHeart() {
    setPopping(true);
    setTimeout(() => setPopping(false), 200);
    onFavorite();
  }

  return (
    <div className={`group relative flex flex-col rounded-2xl bg-surface-container overflow-hidden shadow-md transition-all${paused ? '' : ' active:scale-[0.98]'}`}>
      <div className="relative w-full aspect-[4/3] bg-surface-container-high overflow-hidden">
        <ArtImage src={art.image} alt={art.alt} eager={aboveFold} className={`w-full h-full object-cover${paused ? ' grayscale opacity-50' : ''}`} />
        <div className="absolute inset-0 bg-gradient-to-t from-surface-container via-surface-container/20 to-transparent" />
        {/* Live players */}
        <div className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-container-lowest/80 backdrop-blur-md">
          <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
          <span className="font-label-sm text-[10px] text-on-surface font-bold">{playing}</span>
        </div>
        <button
          type="button"
          aria-label={`Favorite ${game.title}`}
          aria-pressed={favorite}
          onClick={tapHeart}
          className={`absolute top-2 right-2 w-7 h-7 rounded-full bg-surface-container-lowest/80 backdrop-blur-md flex items-center justify-center hover:text-tertiary transition-colors ${favorite ? 'text-tertiary' : 'text-on-surface-variant'}${popping ? ' scale-125' : ''}`}
        >
          <Icon name="favorite" className="text-[16px]" filled={favorite} />
        </button>
        {paused ? (
          <div className="absolute bottom-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded bg-tertiary-container/30 text-tertiary">
            <Icon name="pause_circle" className="text-[12px]" />
            <span className="font-label-sm text-[9px] font-extrabold uppercase">Paused for now</span>
          </div>
        ) : (
          game.tag && (
            <div className="absolute bottom-2 left-2 flex items-center gap-1">
              <span className={`px-1.5 py-0.5 rounded ${TAG_STYLES[game.tag_style] ?? TAG_STYLES.primary} font-label-sm text-[9px] font-extrabold uppercase`}>
                {game.tag}
              </span>
            </div>
          )
        )}
      </div>
      <div className="p-space-sm flex flex-col justify-between flex-1">
        <div>
          <h4 className={`font-label-lg text-label-lg truncate ${paused ? 'text-on-surface-variant' : 'text-on-surface'}`}>{game.title}</h4>
          <p className="font-body-sm text-body-sm text-on-surface-variant text-[11px] truncate">{game.studio}</p>
        </div>
        <div className="mt-space-sm flex items-center gap-1.5 pt-1">
          {paused ? (
            <span className="flex-1 py-1.5 rounded-full bg-surface-container-highest text-on-surface-variant font-label-md text-label-md font-bold flex items-center justify-center cursor-not-allowed">
              Paused
            </span>
          ) : (
            <Link
              href={href}
              className="flex-1 py-1.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center justify-center shadow-[0_2px_10px_rgba(163,230,53,0.3)] active:scale-95 transition-all"
            >
              Play
            </Link>
          )}
          <span className="px-2 py-1.5 rounded-full bg-surface-container-high text-on-surface-variant font-label-sm text-label-sm tabular-nums" title="Rounds played in the last 24 hours">
            {num(game.plays_24h).toLocaleString('en-US')} today
          </span>
        </div>
      </div>
    </div>
  );
}
