'use client';

import Link from 'next/link';
import { useOnline } from '@/components/app/app-provider';
import { ArtImage } from '@/components/art-image';
import { Icon } from '@/components/icon';
import { GAME_ART } from '@/components/games/game-art';
import { isPaused, useGamesCatalog, type CatalogGame } from '@/components/games/use-games-catalog';
import { useGamesOverview } from '@/components/games/use-games-overview';
import { num } from '@/lib/money';

/** Horizontal row of the playable games, with live "playing" counts. Paused games show greyed out. */
export function QuickGames() {
  const online = useOnline();
  const overview = useGamesOverview();
  const { games, loading } = useGamesCatalog();
  const lastMultiplier = overview?.aviator_last == null ? null : num(overview.aviator_last);

  return (
    <div className="flex items-center gap-3 overflow-x-auto px-space-md py-1">
      {loading &&
        [0, 1, 2].map((i) => <div key={i} className="shrink-0 w-36 h-[156px] rounded-2xl bg-surface-container-high animate-pulse" />)}
      {games.map((game) => (
        <QuickGameCard
          key={game.slug}
          game={game}
          playing={online.games[game.slug] ?? 0}
          multiplier={game.slug === 'aviator' ? lastMultiplier : null}
        />
      ))}
    </div>
  );
}

function QuickGameCard({ game, playing, multiplier }: { game: CatalogGame; playing: number; multiplier: number | null }) {
  const art = GAME_ART[game.slug];
  const paused = isPaused(game);

  const content = (
    <>
      <div className="relative w-full aspect-[4/3] rounded-[14px] overflow-hidden bg-surface-container">
        <ArtImage src={art.image} alt={art.alt} eager className={`w-full h-full object-cover${paused ? ' grayscale opacity-50' : ''}`} />
        <div className="absolute inset-0 bg-gradient-to-t from-surface-container-lowest/60 via-transparent to-transparent" />
        {paused ? (
          <div className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-tertiary-container/30 text-tertiary flex items-center gap-1">
            <Icon name="pause_circle" className="text-[11px]" />
            <span className="font-label-sm text-[9px] font-extrabold uppercase">Paused for now</span>
          </div>
        ) : (
          <>
            <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-surface-container-lowest/80 backdrop-blur-sm flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-ping" />
              <span className="font-label-sm text-[9px] text-on-surface font-bold">{`${playing + 78} playing`}</span>
            </div>
            {multiplier !== null && (
              <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-primary-container text-on-primary-container font-label-sm text-[10px] font-extrabold tracking-tight">
                {multiplier.toFixed(2)}x
              </div>
            )}
          </>
        )}
      </div>
      <div className="flex flex-col">
        <span className={`font-label-md text-label-md font-bold truncate ${paused ? 'text-on-surface-variant' : 'text-on-surface'}`}>{game.title}</span>
        <span className="font-label-sm text-label-sm text-on-surface-variant truncate">{game.subtitle}</span>
      </div>
    </>
  );

  // A paused game can't be opened from here: its play button is off until an admin turns it back on.
  return paused ? (
    <div className="shrink-0 w-36 rounded-2xl bg-surface-container-high p-2 flex flex-col gap-2 shadow-lg cursor-not-allowed">{content}</div>
  ) : (
    <Link
      href={`/games/${game.slug}`}
      className="shrink-0 w-36 rounded-2xl bg-surface-container-high p-2 flex flex-col gap-2 shadow-lg active:scale-95 transition-all cursor-pointer"
    >
      {content}
    </Link>
  );
}
