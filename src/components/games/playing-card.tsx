// A classic playing card drawn in SVG: white linen stock, corner indexes and the standard pip
// layout for each rank, so it scales cleanly to any size. The back carries the XGAME design.

import { MarkShapes } from '@/components/brand-logo';

export type Suit = 'hearts' | 'diamonds' | 'clubs' | 'spades';
export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';
export type Card = { rank: Rank; suit: Suit };

export const SUITS: Suit[] = ['hearts', 'diamonds', 'clubs', 'spades'];
export const RANKS: Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export const isRed = (suit: Suit) => suit === 'hearts' || suit === 'diamonds';

const RED = '#e3191f';
const BLACK = '#141414';

// Card is 250 x 350 units. Pip columns and rows follow a standard (Bicycle-style) layout.
const W = 250;
const H = 350;
const L = 78;
const C = 125;
const R = 172;

const PIPS: Record<string, [number, number][]> = {
  '2': [[C, 80], [C, 270]],
  '3': [[C, 80], [C, 175], [C, 270]],
  '4': [[L, 80], [R, 80], [L, 270], [R, 270]],
  '5': [[L, 80], [R, 80], [C, 175], [L, 270], [R, 270]],
  '6': [[L, 80], [R, 80], [L, 175], [R, 175], [L, 270], [R, 270]],
  '7': [[L, 80], [R, 80], [C, 127], [L, 175], [R, 175], [L, 270], [R, 270]],
  '8': [[L, 80], [R, 80], [C, 127], [L, 175], [R, 175], [C, 223], [L, 270], [R, 270]],
  '9': [[L, 80], [R, 80], [L, 143], [R, 143], [C, 175], [L, 207], [R, 207], [L, 270], [R, 270]],
  '10': [[L, 80], [R, 80], [C, 112], [L, 143], [R, 143], [L, 207], [R, 207], [C, 238], [L, 270], [R, 270]],
};

/** One suit symbol, drawn in a 100 x 100 box centred on (cx, cy). */
function SuitShape({ suit, cx, cy, size, flip }: { suit: Suit; cx: number; cy: number; size: number; flip?: boolean }) {
  const s = size / 100;
  const transform = `${flip ? `rotate(180 ${cx} ${cy}) ` : ''}translate(${cx - size / 2} ${cy - size / 2}) scale(${s})`;
  const fill = isRed(suit) ? RED : BLACK;

  return (
    <g transform={transform} fill={fill}>
      {suit === 'hearts' && (
        <path d="M50 94 C 22 70, 0 50, 0 28 C 0 11, 13 0, 28 0 C 39 0, 46 7, 50 17 C 54 7, 61 0, 72 0 C 87 0, 100 11, 100 28 C 100 50, 78 70, 50 94 Z" />
      )}
      {suit === 'diamonds' && <path d="M50 0 C 60 18, 74 36, 86 50 C 74 64, 60 82, 50 100 C 40 82, 26 64, 14 50 C 26 36, 40 18, 50 0 Z" />}
      {suit === 'spades' && (
        <path d="M50 0 C 62 22, 100 40, 100 62 C 100 77, 89 86, 76 86 C 66 86, 58 81, 54 74 C 55 86, 60 94, 70 100 L 30 100 C 40 94, 45 86, 46 74 C 42 81, 34 86, 24 86 C 11 86, 0 77, 0 62 C 0 40, 38 22, 50 0 Z" />
      )}
      {suit === 'clubs' && (
        <>
          <circle cx="50" cy="25" r="23" />
          <circle cx="24" cy="60" r="23" />
          <circle cx="76" cy="60" r="23" />
          <path d="M42 45 L58 45 L56 62 C 57 80, 61 92, 70 100 L 30 100 C 39 92, 43 80, 44 62 Z" />
        </>
      )}
    </g>
  );
}

function CornerIndex({ card, flip }: { card: Card; flip?: boolean }) {
  const color = isRed(card.suit) ? RED : BLACK;
  const ten = card.rank === '10';

  return (
    <g transform={flip ? `rotate(180 ${W / 2} ${H / 2})` : undefined}>
      <text
        x={ten ? 27 : 24}
        y={48}
        textAnchor="middle"
        fill={color}
        fontFamily="'Helvetica Neue', Arial, sans-serif"
        fontSize={ten ? 34 : 40}
        letterSpacing={ten ? -3 : 0}
        fontWeight={400}
      >
        {card.rank}
      </text>
      <SuitShape suit={card.suit} cx={25} cy={70} size={24} />
    </g>
  );
}

function FaceArt({ card }: { card: Card }) {
  const color = isRed(card.suit) ? RED : BLACK;

  return (
    <g>
      <rect x={52} y={52} width={146} height={246} rx={6} fill="none" stroke={color} strokeWidth={2.5} />
      <rect x={58} y={58} width={134} height={234} rx={4} fill={isRed(card.suit) ? '#fdecea' : '#eef0f3'} />
      <text
        x={C}
        y={196}
        textAnchor="middle"
        fill={color}
        fontFamily="Georgia, 'Times New Roman', serif"
        fontSize={110}
        fontWeight={700}
      >
        {card.rank}
      </text>
      <SuitShape suit={card.suit} cx={C} cy={95} size={40} />
      <SuitShape suit={card.suit} cx={C} cy={255} size={40} flip />
      {/* Crown band for K and Q, a sash for J */}
      {card.rank === 'J' ? (
        <path d="M70 230 L180 120" stroke="#d4a017" strokeWidth={6} strokeLinecap="round" opacity={0.75} />
      ) : (
        <path d="M95 128 L105 110 L115 124 L125 104 L135 124 L145 110 L155 128 Z" fill="#d4a017" />
      )}
    </g>
  );
}

type PlayingCardProps = {
  card: Card;
  className?: string;
};

/** Face of a card. Give it a width; the height follows the 5:7 card ratio. */
export function PlayingCard({ card, className }: PlayingCardProps) {
  const face = card.rank === 'J' || card.rank === 'Q' || card.rank === 'K';
  const label = `${card.rank} of ${card.suit}`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} role="img" aria-label={label}>
      <defs>
        {/* Fine cross-hatch like linen-finish card stock */}
        <pattern id="linen" width="4" height="4" patternUnits="userSpaceOnUse">
          <path d="M0 0.5 H4 M0.5 0 V4" stroke="#000" strokeOpacity={0.035} strokeWidth={1} />
        </pattern>
      </defs>
      <rect x={1} y={1} width={W - 2} height={H - 2} rx={16} fill="#fbfbf8" stroke="#d6d6d0" strokeWidth={1.5} />
      <rect x={1} y={1} width={W - 2} height={H - 2} rx={16} fill="url(#linen)" />
      <CornerIndex card={card} />
      <CornerIndex card={card} flip />
      {card.rank === 'A' && <SuitShape suit={card.suit} cx={C} cy={175} size={card.suit === 'spades' ? 110 : 80} />}
      {face && <FaceArt card={card} />}
      {PIPS[card.rank]?.map(([x, y], i) => (
        <SuitShape key={i} suit={card.suit} cx={x} cy={y} size={50} flip={y > 175} />
      ))}
    </svg>
  );
}

/** Back of a card: the XGAME design, a Midnight panel with a faint lime lattice and the mark. */
export function CardBack({ className }: { className?: string }) {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} role="img" aria-label="Face-down card">
      <defs>
        <pattern id="xgame-card-back" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="22" height="22" fill="#10172b" />
          <path d="M0 11 H22 M11 0 V22" stroke="#a3e635" strokeOpacity={0.16} strokeWidth={1.4} />
        </pattern>
      </defs>
      <rect x={1} y={1} width={W - 2} height={H - 2} rx={16} fill="#eaf0ff" stroke="#c3cde0" strokeWidth={1.5} />
      <rect x={14} y={14} width={W - 28} height={H - 28} rx={9} fill="url(#xgame-card-back)" />
      <rect x={25} y={25} width={W - 50} height={H - 50} rx={6} fill="none" stroke="#a3e635" strokeWidth={3} />
      <g transform={`translate(${C - 42} ${H / 2 - 42}) scale(0.84)`}>
        <MarkShapes cutout="#10172b" />
      </g>
    </svg>
  );
}

const SUIT_LETTERS: Record<string, Suit> = { H: 'hearts', D: 'diamonds', C: 'clubs', S: 'spades' };

/** A card from the server's code: rank then suit letter, e.g. 'AH', '10S', 'QD'. */
export function cardFromCode(code: string): Card | null {
  const rank = code.slice(0, -1) as Rank;
  const suit = SUIT_LETTERS[code.slice(-1)];
  return suit && RANKS.includes(rank) ? { rank, suit } : null;
}
