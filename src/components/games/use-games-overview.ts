'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { rpc } from '@/lib/api';
import type { GamesOverview } from '@/lib/games';

/** Top win of the day and recent Aviator multipliers, refreshed every 30 s. */
export function useGamesOverview() {
  const { profile } = useApp();
  const [overview, setOverview] = useState<GamesOverview | null>(null);

  useEffect(() => {
    if (!profile) return;
    let alive = true;
    const load = () =>
      rpc<GamesOverview>('games_overview')
        .then((data) => alive && setOverview(data))
        .catch(() => {});
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [profile]);

  return overview;
}
