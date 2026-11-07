// Bottle flip physics, kept free of React so it can be tuned and tested on its own.
// Units: scene units (the scene is 360 x 560), milliseconds, degrees. y grows downwards.

export const WORLD = {
  width: 360,
  height: 560,
  /** Table top: where a standing bottle's base rests. */
  surfaceY: 392,
  /** Left and right ends of the table top. */
  tableLeft: 20,
  tableRight: 340,
  floorY: 548,
  gravity: 0.0026,
};

/** Bottle size and centre of mass (fraction of height measured from the base: water sits low). */
export const BOTTLE = { w: 40.5, h: 112, com: 0.36 };

export const REST = { x: WORLD.width / 2, y: WORLD.surfaceY - BOTTLE.h * BOTTLE.com };

export type Body = { x: number; y: number; angle: number; vx: number; vy: number; va: number };

export type Landing =
  | { kind: 'upright'; wobble: number }
  | { kind: 'topple'; side: 1 | -1 }
  | { kind: 'floor' };

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Angle folded into (-180, 180]. */
export function normalize(angle: number) {
  let a = angle % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}

/** The four corners of the bottle's outline, in scene units. */
export function corners(b: Body) {
  const { w, h, com } = BOTTLE;
  const c = Math.cos(rad(b.angle));
  const s = Math.sin(rad(b.angle));
  const local: [number, number][] = [
    [-w / 2, h * com],
    [w / 2, h * com],
    [-w / 2 * 0.55, -h * (1 - com)],
    [w / 2 * 0.55, -h * (1 - com)],
  ];
  return local.map(([lx, ly]) => ({ x: b.x + lx * c - ly * s, y: b.y + lx * s + ly * c }));
}

/** Centre of the bottle's base. */
export function baseCenter(b: Body) {
  const { h, com } = BOTTLE;
  return { x: b.x - h * com * Math.sin(rad(b.angle)), y: b.y + h * com * Math.cos(rad(b.angle)) };
}

const lowest = (b: Body) => corners(b).reduce((low, p) => (p.y > low.y ? p : low));
export const overTable = (x: number) => x >= WORLD.tableLeft && x <= WORLD.tableRight;

/**
 * How clean a landing must be to stand (set by the admin as the game's difficulty): the most the
 * bottle may lean (degrees), how fast it may still be spinning (degrees per ms), and how far its
 * base must stay from either end of the table.
 */
export type Difficulty = 'easy' | 'normal' | 'hard' | 'expert';
export type Tolerance = { lean: number; spin: number; margin: number };

export const DIFFICULTY: Record<Difficulty, Tolerance & { label: string }> = {
  easy: { label: 'Easy', lean: 42, spin: 1.4, margin: 2 },
  normal: { label: 'Normal', lean: 30, spin: 1, margin: 6 },
  hard: { label: 'Hard', lean: 20, spin: 0.8, margin: 16 },
  expert: { label: 'Expert', lean: 12, spin: 0.6, margin: 30 },
};

export const isDifficulty = (value: unknown): value is Difficulty => typeof value === 'string' && value in DIFFICULTY;

/** Turns a swipe (scene units per ms, up is positive) into the launch velocities. */
export function launch(from: { x: number; y: number }, swipe: { vx: number; vy: number }): Body {
  const vy = -Math.min(1.25, Math.max(0.45, swipe.vy * 0.55));
  const vx = Math.max(-0.22, Math.min(0.22, swipe.vx * 0.22));
  // Harder flicks spin faster; the bottle turns towards the side the finger moves.
  const dir = swipe.vx < -0.15 ? -1 : 1;
  return { x: from.x, y: from.y, angle: 0, vx, vy, va: dir * 0.62 * -vy };
}

/**
 * Advances a bottle in flight by dt. Returns a landing once it touches the table or the floor.
 * On the way down the water sloshes to the base, which slows the spin and helps it land flat.
 */
export function stepFlight(b: Body, dt: number, tolerance: Tolerance = DIFFICULTY.normal): { body: Body; landing?: Landing } {
  const vy = b.vy + WORLD.gravity * dt;
  const va = vy > 0 ? b.va * Math.exp(-dt / 480) : b.va;
  const body = { x: b.x + b.vx * dt, y: b.y + vy * dt, angle: b.angle + va * dt, vx: b.vx, vy, va };

  const low = lowest(body);
  if (vy > 0 && low.y >= WORLD.surfaceY && b.y < WORLD.surfaceY && overTable(low.x)) {
    const settled = { ...body, y: body.y - (low.y - WORLD.surfaceY) };
    const a = normalize(body.angle);
    const base = baseCenter(settled);
    const { lean, spin, margin } = tolerance;
    if (Math.abs(a) <= lean && Math.abs(va) < spin && base.x > WORLD.tableLeft + margin && base.x < WORLD.tableRight - margin) {
      return { body: settled, landing: { kind: 'upright', wobble: a } };
    }
    return { body: settled, landing: { kind: 'topple', side: a >= 0 ? 1 : -1 } };
  }
  if (low.y >= WORLD.floorY) {
    return { body: { ...body, y: body.y - (low.y - WORLD.floorY) }, landing: { kind: 'floor' } };
  }
  return { body };
}

// ---------------------------------------------------------------------------
// Flips are simulated in fixed 4 ms steps, so the page's animation and the server's
// re-run of the same swipe follow exactly the same path. The server's result is the one
// that counts.

/** Length of one simulation step, in ms. */
export const STEP_MS = 4;
/** Highest the bottle can be lifted before the flick, in scene units. */
export const MAX_LIFT = 140;
const MAX_FLIGHT_STEPS = 6000;

/** What the page sends for a flip: lift before letting go, release speed (units/ms, up positive), tilt in degrees. */
export type Launch = { lift: number; vx: number; vy: number; tilt: number };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** The bottle at the moment it leaves the hand, or null when the swipe is too slow or short to be a flip. */
export function launchBody(input: Launch): Body | null {
  const lift = clamp(input.lift, 0, MAX_LIFT);
  if (![input.lift, input.vx, input.vy, input.tilt].every(Number.isFinite)) return null;
  if (lift < 24 || input.vy < 0.45) return null;
  const start = launch({ x: REST.x, y: REST.y - lift }, { vx: input.vx, vy: input.vy });
  return { ...start, angle: clamp(input.tilt, -12, 12) };
}

/** Flies a launched bottle step by step until it first touches the table or the floor. */
export function simulateFlight(start: Body, tolerance: Tolerance = DIFFICULTY.normal): { landing: Landing; body: Body; steps: number } {
  let body = start;
  for (let steps = 1; steps <= MAX_FLIGHT_STEPS; steps++) {
    const step = stepFlight(body, STEP_MS, tolerance);
    body = step.body;
    if (step.landing) return { landing: step.landing, body, steps };
  }
  return { landing: { kind: 'floor' }, body, steps: MAX_FLIGHT_STEPS };
}

/** Moves the bottle up or down so its lowest point rests on `surfaceY`. */
export function restOn(b: Body, surfaceY: number): Body {
  const low = lowest(b);
  return { ...b, y: b.y - (low.y - surfaceY) };
}

/** Which surface is under x: the table top, or the floor. */
export const surfaceUnder = (x: number) => (overTable(x) ? WORLD.surfaceY : WORLD.floorY);

/**
 * One frame of a bottle tipping over onto its side around the corner that touched down.
 * `progress` runs 0 → 1; gravity makes the fall speed up, so the angle eases in.
 */
export function toppleFrame(start: Body, target: number, progress: number, surfaceY: number): Body {
  const eased = progress * progress;
  const angle = start.angle + (target - start.angle) * eased;
  // Keep the touching corner pinned while the bottle rotates around it.
  const pivot = lowest(start);
  const before = corners(start);
  const index = before.findIndex((p) => p.x === pivot.x && p.y === pivot.y);
  const turned = corners({ ...start, angle });
  const body = { ...start, angle, x: start.x + (pivot.x - turned[index].x), y: start.y + (pivot.y - turned[index].y) };
  return restOn(body, surfaceY);
}

/** Angle a toppled bottle comes to rest at, lying on its side. */
export function lyingAngle(angle: number, side: 1 | -1) {
  const a = normalize(angle);
  const target = side > 0 ? 90 : -90;
  return angle + (target - a);
}
