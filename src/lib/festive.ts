'use client';

import { useSyncExternalStore } from 'react';

/** Christmas season on the player's clock: 1 December to 6 January. */
export function isFestive(date = new Date()) {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 6);
}

const noSubscribe = () => () => {};

/**
 * Whether the festive touches show. Decided in the browser (pages are prerendered), so the server
 * render and the first paint before hydration show the everyday look.
 */
export function useFestive() {
  return useSyncExternalStore(noSubscribe, () => isFestive(), () => false);
}
