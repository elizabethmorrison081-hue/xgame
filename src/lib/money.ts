export function formatMoney(value: number) {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Whole cedis with thousands separators, e.g. 35,040. */
export function formatWhole(value: number) {
  return Math.floor(value).toLocaleString('en-US');
}

/** Numbers from the database arrive as JSON numbers or numeric strings. */
export function num(value: unknown, fallback = 0) {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** Parses a timestamp from the database (ISO with microseconds) to epoch ms. */
export function parseTime(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return NaN;
  return Date.parse(value.replace(/(\.\d{3})\d+/, '$1').replace(' ', 'T'));
}

/** "2m ago", "3h ago", "yesterday", "4 days ago". */
export function timeAgo(at: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
