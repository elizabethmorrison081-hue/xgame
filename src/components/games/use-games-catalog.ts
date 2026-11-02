'use client';

import { useApp } from '@/components/app/app-provider';
import { rpc } from '@/lib/api';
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
};

const fetchCatalog = () => rpc<CatalogGame[]>('games_catalog');

/** The playable games from the `games` table, with rounds played in the last 24 hours. */
export function useGamesCatalog() {
  const { profile } = useApp();
  const { data, error } = useRemote(fetchCatalog, Boolean(profile));
  return {
    games: (data ?? []).filter((game) => GAME_ART[game.slug]),
    loading: data === null && !error,
    error,
  };
}
