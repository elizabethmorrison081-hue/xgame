'use client';

import { useFestive } from '@/lib/festive';

// Fixed positions, sizes and timings, so the server and the browser agree and nothing jumps.
const FLAKES = [
  [4, 3, 11, 0], [11, 2, 14, 4], [19, 4, 10, 2], [27, 2, 13, 7], [34, 3, 12, 1], [42, 2, 15, 5],
  [49, 4, 11, 3], [57, 2, 14, 8], [64, 3, 12, 0.5], [71, 2, 13, 6], [79, 4, 10, 2.5], [86, 2, 15, 4.5],
  [93, 3, 12, 7.5], [8, 2, 16, 9], [38, 2, 16, 10], [68, 2, 16, 11],
] as const;

/**
 * A light snowfall over the top of a screen during the Christmas season. Decorative: it ignores
 * taps, is hidden from screen readers and stops for people who ask for less motion.
 */
export function Snowfall({ className = 'h-72' }: { className?: string }) {
  const festive = useFestive();
  if (!festive) return null;
  return (
    <div aria-hidden className={`pointer-events-none absolute inset-x-0 top-0 z-0 overflow-hidden ${className}`}>
      {FLAKES.map(([left, size, seconds, delay], i) => (
        <span
          key={i}
          className="xg-flake absolute -top-2 rounded-full bg-white/70"
          style={{ left: `${left}%`, width: size, height: size, animationDuration: `${seconds}s`, animationDelay: `-${delay}s` }}
        />
      ))}
    </div>
  );
}

/** A small six-armed snowflake, for festive labels. */
export function Snowflake({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" />
      <path d="M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5" />
    </svg>
  );
}
