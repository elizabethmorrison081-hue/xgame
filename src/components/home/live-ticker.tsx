'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import type { Money } from '@/lib/currency';
import { rpc } from '@/lib/api';
import { useFestive } from '@/lib/festive';
import { GAME_NAMES } from '@/lib/games';
import { num, parseTime, timeAgo } from '@/lib/money';

type FeedItem = {
  /** Part of the player's phone number, e.g. "+23354XXXXXX76". */
  name: string;
  kind: 'win' | 'withdrawal' | 'stake';
  amount: number;
  game: string | null;
  multiplier: number | null;
  pool: string | null;
  at: string;
};

/** One line of the strip: something a player did, or a tip (no `who`). */
type Line = { key: string; who?: string; action: string; tone: string; detail?: string };

/** With fewer real entries than this, tips are mixed in so the same ones don't come round so soon. */
const ENOUGH = 8;

function toLine(item: FeedItem, i: number, money: Money): Line {
  const ago = timeAgo(parseTime(item.at));
  const amount = `${money.code}${money.whole(num(item.amount))}`;
  // Before its update the database sends names, which are never shown.
  const who = item.name?.startsWith('+') ? item.name : 'A player';
  const key = `${item.kind}-${item.at}-${i}`;
  if (item.kind === 'withdrawal') return { key, who, action: `withdrew ${amount}`, tone: 'text-tertiary', detail: ago };
  if (item.kind === 'stake') {
    return { key, who, action: `invested ${amount}`, tone: 'text-secondary', detail: `${item.pool ?? 'a plan'} · ${ago}` };
  }
  const multiplier = num(item.multiplier);
  const game = GAME_NAMES[item.game ?? ''] ?? 'a game';
  return {
    key,
    who,
    action: `won ${amount}`,
    tone: 'text-primary',
    detail: `${game}${multiplier > 0 ? ` ${multiplier.toFixed(2)}x` : ''} · ${ago}`,
  };
}

function tips(festive: boolean): Line[] {
  return [
    festive ? 'Your Christmas Daily Reward is in Free Money' : 'Your daily check-in reward is in Free Money',
    'Invite friends with your link in My Team',
    'Got a promo code? Redeem it in Free Money',
    'Only play with money you can afford to lose',
  ].map((action) => ({ key: action, action, tone: 'text-on-surface-variant' }));
}

/** The real entries in order; when there are few, a tip after each and the rest at the end. */
function mix(real: Line[], extra: Line[]): Line[] {
  if (real.length >= ENOUGH) return real;
  const lines: Line[] = [];
  for (let i = 0; i < Math.max(real.length, extra.length); i++) {
    if (real[i]) lines.push(real[i]);
    if (extra[i]) lines.push(extra[i]);
  }
  return lines;
}

/** Recent wins, withdrawals and investments from real players, one at a time. */
export function LiveTicker() {
  const { profile, money } = useApp();
  const festive = useFestive();
  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [ticks, setTicks] = useState(0);

  useEffect(() => {
    if (!profile) return;
    let alive = true;
    const load = () =>
      rpc<FeedItem[]>('activity_feed', { p_limit: 20 })
        .then((rows) => alive && setItems(rows ?? []))
        .catch(() => alive && setItems((current) => current ?? []));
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

  if (items === null) {
    return <div className="w-full h-5 truncate font-body-sm text-body-sm text-on-surface-variant">Loading live wins…</div>;
  }

  // In the player's own currency, so worked out as it is shown.
  const lines = mix(
    items.map((item, i) => toLine(item, i, money)),
    tips(festive),
  );
  const line = lines[ticks % lines.length];

  return (
    <div className="relative w-full min-w-0 overflow-hidden h-5">
      <div
        key={`${ticks}-${line.key}`}
        data-ticker={line.who ? 'player' : 'tip'}
        className="xg-ticker-line flex items-center gap-1.5 h-5 whitespace-nowrap font-body-sm text-body-sm"
      >
        {line.who && <span className="shrink-0 text-on-surface font-medium">{line.who}</span>}
        <span className={line.who ? `shrink-0 font-bold ${line.tone}` : `min-w-0 truncate ${line.tone}`}>{line.action}</span>
        {line.detail && <span className="min-w-0 truncate text-on-surface-variant text-[11px]">{line.detail}</span>}
      </div>
    </div>
  );
}
