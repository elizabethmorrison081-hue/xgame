'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { rpc } from '@/lib/api';
import { GAME_NAMES } from '@/lib/games';
import { formatWhole, num, parseTime, timeAgo } from '@/lib/money';

type FeedItem = {
  name: string;
  kind: 'win' | 'stake';
  amount: number;
  game: string | null;
  multiplier: number | null;
  pool: string | null;
  at: string;
};

type TickerEvent = { key: string; name: string; action: string; tone: string; detail: string };

function toEvent(item: FeedItem, i: number): TickerEvent {
  const ago = timeAgo(parseTime(item.at));
  if (item.kind === 'stake') {
    return {
      key: `${i}-${item.at}`,
      name: item.name,
      action: `invested ${formatWhole(num(item.amount))} GHS`,
      tone: 'text-secondary',
      detail: `in ${item.pool ?? 'a plan'}`,
    };
  }
  const game = GAME_NAMES[item.game ?? ''] ?? 'a game';
  const multiplier = num(item.multiplier);
  return {
    key: `${i}-${item.at}`,
    name: item.name,
    action: multiplier >= 5 ? `hit ${multiplier.toFixed(2)}x` : `won ${formatWhole(num(item.amount))} GHS`,
    tone: 'text-primary',
    detail: `in ${game} ${ago}`,
  };
}

/**
 * Recent wins and stakes from real players. The row moves the way the Stitch script drives it:
 * it starts shifted up out of view (translateY(-20px)); every 3.2s offset = (offset + 1) % count
 * and the row shifts by -offset * 20px.
 */
export function LiveTicker() {
  const { profile } = useApp();
  const [events, setEvents] = useState<TickerEvent[] | null>(null);
  const [ticks, setTicks] = useState(0);

  useEffect(() => {
    if (!profile) return;
    let alive = true;
    const load = () =>
      rpc<FeedItem[]>('activity_feed', { p_limit: 12 })
        .then((items) => alive && setEvents((items ?? []).map(toEvent)))
        .catch(() => alive && setEvents((current) => current ?? []));
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [profile]);

  useEffect(() => {
    const id = setInterval(() => setTicks((t) => t + 1), 3200);
    return () => clearInterval(id);
  }, []);

  if (!events?.length) {
    return (
      <div className="relative w-full overflow-hidden h-5 font-body-sm text-body-sm text-on-surface-variant whitespace-nowrap truncate">
        {events === null ? 'Loading live wins…' : 'No wins yet this week. Be the first on the board!'}
      </div>
    );
  }

  const transform = ticks === 0 ? 'translateY(-20px)' : `translateY(-${(ticks % events.length) * 20}px)`;

  return (
    <div className="relative w-full overflow-hidden h-5">
      <div
        className="absolute flex items-center gap-8 whitespace-nowrap transition-transform duration-700 font-body-sm text-body-sm text-on-surface-variant"
        style={{ transform }}
      >
        {events.map((event) => (
          <div key={event.key} className="flex items-center gap-1.5 shrink-0">
            <span className="text-on-surface font-medium">{event.name}</span>
            <span className={`${event.tone} font-bold`}>{event.action}</span>
            <span className="text-on-surface-variant text-[11px]">{event.detail}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
