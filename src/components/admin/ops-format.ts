// Pure helpers for the admin's operations screens (no React, so they are easy to test).

/** One entry of the activity log (admin_audit_log). */
export type AuditRow = {
  id: number;
  at: string;
  /** 'sql': changed straight in the database (SQL or table editor), not through Admin. */
  actor: 'admin' | 'sql' | string;
  admin_id: string | null;
  admin_name: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  before: unknown;
  after: unknown;
};

export type AuditPage = { rows: AuditRow[]; next: number | null };

export type Change = { key: string; before: unknown; after: unknown };

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What changed between `before` and `after`, as dotted keys ("methods.mtn"). Objects are
 * compared key by key (a few levels deep); anything else, lists included, as a whole. A value
 * that is not an object at all comes back under the key ''.
 */
export function changedKeys(before: unknown, after: unknown, depth = 3): Change[] {
  const out: Change[] = [];
  const walk = (a: unknown, b: unknown, path: string, level: number) => {
    if (same(a, b)) return;
    // Something created or removed: every key it has, but only one level.
    if ((isPlain(a) || a == null) && (isPlain(b) || b == null) && level < depth && (isPlain(a) || isPlain(b))) {
      const keys = [...new Set([...Object.keys(isPlain(a) ? a : {}), ...Object.keys(isPlain(b) ? b : {})])].sort();
      for (const k of keys) {
        walk(isPlain(a) ? a[k] : undefined, isPlain(b) ? b[k] : undefined, path ? `${path}.${k}` : k, level + 1);
      }
      return;
    }
    out.push({ key: path, before: a, after: b });
  };
  walk(before, after, '', 0);
  return out;
}

/** A logged value in a few words: "Yes", "120", "(empty)", "—". */
export function showValue(value: unknown, max = 80): string {
  if (value === undefined || value === null) return '—';
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    if (value === '') return '(empty)';
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }
  const text = JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** "withdraw_hold_reason" → "withdraw hold reason". */
export const keyLabel = (key: string) => key.replace(/_/g, ' ').replace(/\./g, ' › ');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The player an entry is about, when there is one: the player or wallet itself, or a row's user_id. */
export function entryPlayer(row: Pick<AuditRow, 'target_type' | 'target_id' | 'before' | 'after'>): string | null {
  if ((row.target_type === 'player' || row.target_type === 'wallet') && row.target_id && UUID.test(row.target_id)) {
    return row.target_id;
  }
  for (const side of [row.after, row.before]) {
    if (isPlain(side) && typeof side.user_id === 'string' && UUID.test(side.user_id)) return side.user_id;
  }
  return null;
}

/** Who made a change: the admin's name, or "Database editor" for direct database edits. */
export function actorLabel(row: Pick<AuditRow, 'actor' | 'admin_name'>): string {
  if (row.actor === 'sql') return 'Database editor';
  return row.admin_name?.trim() || 'An admin';
}

/**
 * The activity log as shown: the newest page (which reloads live) followed by the older pages
 * loaded with "Load more". Older rows already in the newest page are left out. `gap` is true
 * when changes came in since the older pages were loaded and some rows between the two are
 * missing (the screen then offers to start again from the newest).
 */
export function mergeAuditPages(
  head: AuditPage,
  older: { from: number; rows: AuditRow[] } | null,
  filler: AuditPage | null = null,
): { rows: AuditRow[]; gap: boolean } {
  if (!older || older.rows.length === 0) return { rows: head.rows, gap: false };
  const seen = new Set<number>();
  const rows: AuditRow[] = [];
  for (const r of [...head.rows, ...(filler?.rows ?? []), ...older.rows]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    rows.push(r);
  }
  rows.sort((a, b) => b.id - a.id);
  // Older pages start just below `from` (the oldest row of the newest page when they were
  // loaded). The rows above `from` that are shown must reach down to it.
  const above = rows.filter((r) => r.id >= older.from);
  const lowest = above.length > 0 ? above[above.length - 1].id : Infinity;
  const complete = head.next === null || (filler !== null && filler.next === null);
  const gap = !complete && lowest > older.from;
  return { rows: gap ? head.rows : rows, gap };
}

/** A whole number within limits from a form field, or null. */
export function wholeIn(text: string, min: number, max: number): number | null {
  if (!/^\s*-?\d+\s*$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** A GHS amount from a form field (up to 2 decimals; "+50" allowed), or null. */
export function amountIn(text: string, opts: { min?: number; max?: number; allowNegative?: boolean } = {}): number | null {
  const t = text.trim();
  if (!(opts.allowNegative ? /^[+-]?\d+(\.\d{1,2})?$/ : /^\+?\d+(\.\d{1,2})?$/).test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  if (opts.min !== undefined && n < opts.min) return null;
  if (opts.max !== undefined && n > opts.max) return null;
  return n;
}

// ---- Players ------------------------------------------------------------------------------------

/** The tiers a player can have (admin_set_player_tier), lowest first. */
export const PLAYER_TIERS = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond'] as const;

/** A name the way sign-up stores it: spaces trimmed and runs of spaces made one. */
export const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ');

/** What is wrong with a player's new name ('' when fine): 2 to 60 characters with a letter, like sign-up. */
export function nameProblem(name: string) {
  const n = [...cleanName(name)].length;
  if (n < 2 || n > 60) return 'A name is 2 to 60 characters.';
  if (!/\p{L}/u.test(name)) return 'A name needs at least one letter.';
  return '';
}

/** No look-alikes (0 O o, 1 I l), so the password can be read out or typed from a screen. */
const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

const browserRandom = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/**
 * A temporary password like "Kp7m-3xQa-9TbW": 12 random characters in groups of four, with
 * capitals, small letters and digits. `random` gives n random bytes (the browser's own by default).
 */
export function makeTempPassword(random: (n: number) => Uint8Array = browserRandom): string {
  // Bytes from 224 up are skipped, so every character is equally likely (224 = 4 × 56).
  const limit = 256 - (256 % PASSWORD_CHARS.length);
  for (;;) {
    let out = '';
    while (out.length < 12) {
      for (const b of random(16)) {
        if (b < limit && out.length < 12) out += PASSWORD_CHARS[b % PASSWORD_CHARS.length];
      }
    }
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
  }
}

// ---- Games --------------------------------------------------------------------------------------

/** The tag colours a game can have, with the names admins see. */
export const TAG_COLOURS = [
  { id: 'primary', label: 'Lime' },
  { id: 'secondary', label: 'Ice' },
  { id: 'tertiary', label: 'Amber' },
] as const;

/** What is wrong with a game's name ('' when fine): 2 to 40 characters. */
export function gameTitleProblem(title: string) {
  const n = [...title.trim()].length;
  return n < 2 || n > 40 ? 'A game name is 2 to 40 characters.' : '';
}

/** One game as admin_games_catalog returns it. */
export type CatalogGame = {
  slug: string;
  title: string;
  subtitle: string;
  tag: string;
  tag_style: 'primary' | 'secondary' | 'tertiary' | string;
  category: string;
  active: boolean;
  sort: number;
};

/**
 * The sort values that put `games` in the order with `slug` moved one place up or down:
 * the two games swap values, or everything is renumbered when values are shared.
 */
export function reorder(games: CatalogGame[], slug: string, dir: -1 | 1): { slug: string; sort: number }[] {
  const list = [...games].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
  const i = list.findIndex((g) => g.slug === slug);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return [];
  const distinct = new Set(list.map((g) => g.sort)).size === list.length;
  if (distinct) {
    return [
      { slug: list[i].slug, sort: list[j].sort },
      { slug: list[j].slug, sort: list[i].sort },
    ];
  }
  [list[i], list[j]] = [list[j], list[i]];
  return list.map((g, k) => ({ slug: g.slug, sort: k + 1 })).filter((u) => games.find((g) => g.slug === u.slug)?.sort !== u.sort);
}
