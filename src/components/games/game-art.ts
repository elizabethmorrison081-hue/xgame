import type { StaticImageData } from 'next/image';
import aviatorArt from '@/assets/art/aviator.svg';
import bottleFlipArt from '@/assets/art/bottle-flip.svg';
import redOrBlackArt from '@/assets/art/red-or-black.svg';

/**
 * XGAME artwork (4:3) for each game that has a page in the app, keyed by its slug in the
 * `games` table. Used by the Quick Games row and the game cards. The lobby only lists
 * catalogue entries that appear here.
 */
export const GAME_ART: Record<string, { image: StaticImageData; alt: string }> = {
  aviator: {
    image: aviatorArt,
    alt: 'A white plane climbing a glowing lime multiplier curve',
  },
  'red-or-black': {
    image: redOrBlackArt,
    alt: 'The ace of hearts and the ace of spades fanned over an XGAME card',
  },
  'bottle-flip': {
    image: bottleFlipArt,
    alt: 'A water bottle spinning toward a landing spot on a table',
  },
};
