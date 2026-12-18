'use client';

import { useCallback } from 'react';
import { useApp } from '@/components/app/app-provider';
import { rpc } from '@/lib/api';
import { useLive } from '@/lib/live';
import { useRemote } from '@/lib/use-remote';
import { GAME_ART } from './game-art';

export type GameCategory = 'crash' | 'cards' | 'skill';

export type CatalogGame = {
  slug: string;
  title: string;
  studio: string;
  subtitle: string;
  category: GameCategory;
  tag: string;
  tag_style: 'primary' | 'secondary' | 'tertiary';
  plays_24h: number;
  /** False while an admin has the game paused (missing on an older database: playable). */
  active?: boolean;
};

const fetchCatalog = () => rpc<CatalogGame[]>('games_catalog');

/** The games with a page in the app, for listing one that the catalogue leaves out while it is paused. */
const KNOWN: Record<string, Pick<CatalogGame, 'title' | 'subtitle' | 'category'>> = {
  aviator: { title: 'Aviator', subtitle: 'Crash Multiplier', category: 'crash' },
  'red-or-black': { title: 'Red or Black', subtitle: 'Instant Flip', category: 'cards' },
  'bottle-flip': { title: 'Bottle Flip', subtitle: 'Physics Flip', category: 'skill' },
};

export const isPaused = (game: CatalogGame) => game.active === false;

/**
 * The games from the `games` table, with rounds played in the last 24 hours. Paused games stay
 * listed (with active: false); it loads again when an admin changes a game or the settings.
 */
export function useGamesCatalog() {
  const { profile } = useApp();
  const { data, error, reload } = useRemote(fetchCatalog, Boolean(profile));
  useLive(['games', 'settings'], reload);

  const listed = (data ?? []).filter((game) => GAME_ART[game.slug]);
  // A catalogue that only lists the games on (an older one does) leaves the paused ones out:
  // they are listed last, paused.
  const missing: CatalogGame[] = data
    ? Object.keys(GAME_ART)
        .filter((slug) => KNOWN[slug] && !listed.some((game) => game.slug === slug))
        .map((slug) => ({ ...KNOWN[slug], slug, studio: 'XGAME Originals', tag: '', tag_style: 'primary', plays_24h: 0, active: false }))
    : [];

  return {
    games: [...listed, ...missing],
    loading: data === null && !error,
    error,
    reload,
  };
}

/** Why no new round can be played: maintenance (players only), the game is paused, or the player's play is on hold. */
export type PauseReason = 'maintenance' | 'paused' | 'held';

/**
 * Whether new rounds of the game with this slug can be played, and if not why, in the order the
 * server checks (maintenance, the games table, the player's hold). `holdReason` is the admin's
 * message for a held player. `recheck` loads the catalogue and the player again, e.g. after the
 * server refused a bet with 'game_paused' or 'play_held'.
 */
export function useGamePause(slug: string) {
  const { profile, settings, refresh } = useApp();
  const { games, reload } = useGamesCatalog();
  const game = games.find((g) => g.slug === slug);
  const reason: PauseReason | null =
    settings.maintenance.enabled && profile !== null && profile.role !== 'admin'
      ? 'maintenance'
      : game && isPaused(game)
        ? 'paused'
        : profile?.play_held
          ? 'held'
          : null;
  const recheck = useCallback(() => {
    reload();
    void refresh();
  }, [reload, refresh]);
  return { paused: reason !== null, reason, holdReason: profile?.play_hold_reason ?? null, recheck };
}
