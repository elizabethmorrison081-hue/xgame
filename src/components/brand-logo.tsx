// The XGAME logo, redrawn as vectors from the brand board ("03 · Power Pad"): two crossed
// rounded keys, the top-right arm in Lime, an arrow cut into each arm end, a grey hub.
// Drawn on a 100×100 grid: each key is 113 × 35, crossing at the centre at ±45°.

const ARROW = 'M98.6 50 86.4 57.8 86.4 42.2Z'; // pointing along +x, near the end of an arm
const ARMS = [-135, -45, 45, 135]; // top-left, top-right, bottom-right, bottom-left

type BrandMarkProps = {
  className?: string;
  /** Colour of the arrow cut-outs: the background the mark sits on. */
  cutout?: string;
};

/** The mark's shapes on their 100×100 grid, for drawing the mark inside another SVG. */
export function MarkShapes({ cutout = '#0b1020' }: { cutout?: string }) {
  return (
    <>
      <rect x="-6.5" y="32.5" width="113" height="35" rx="7.5" transform="rotate(-45 50 50)" fill="#eaf0ff" />
      <rect x="50" y="32.5" width="56.5" height="35" rx="7.5" transform="rotate(-45 50 50)" fill="#a3e635" />
      <rect x="-6.5" y="32.5" width="113" height="35" rx="7.5" transform="rotate(45 50 50)" fill="#eaf0ff" />
      <circle cx="50" cy="50" r="8" fill="#c3cde0" />
      {ARMS.map((angle) => (
        <path key={angle} d={ARROW} transform={`rotate(${angle} 50 50)`} fill={cutout} />
      ))}
    </>
  );
}

/** The XGAME mark. Decorative: pair it with the wordmark or an accessible label. */
export function BrandMark({ className, cutout = '#0b1020' }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true" focusable="false">
      <MarkShapes cutout={cutout} />
    </svg>
  );
}

/** "XGAME" in the brand face, the X in Lime. */
export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`font-display font-bold uppercase tracking-[0.04em] text-on-surface ${className}`}>
      <span className="text-primary">X</span>GAME
    </span>
  );
}
