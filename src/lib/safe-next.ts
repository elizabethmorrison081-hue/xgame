/**
 * Where to go after logging in: the `?next=` path when it stays on this site, otherwise '/'.
 * Refuses backslashes and control characters (browsers read '/\evil.example' and '/\t/evil.example'
 * as other sites) and anything that resolves to another origin or to a '//' path.
 */
export function safeNext(raw: string | null | undefined, origin: string): string {
  if (!raw || [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 92 || c.charCodeAt(0) === 127)) return '/';
  try {
    const base = new URL(origin);
    const url = new URL(raw, base);
    if (url.origin !== base.origin) return '/';
    const path = url.pathname + url.search + url.hash;
    return path.startsWith('/') && !path.startsWith('//') ? path : '/';
  } catch {
    return '/';
  }
}
