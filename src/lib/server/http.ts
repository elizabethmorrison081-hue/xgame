import 'server-only';
import { timingSafeEqual } from 'node:crypto';

export function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

/**
 * Parses a JSON request body, refusing anything larger than `maxBytes`. Only JSON requests are
 * accepted, which HTML forms on other sites can't send.
 */
export async function readJson(request: Request, maxBytes = 64_000): Promise<Record<string, unknown> | null> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * True for a request that another site started (a page on another origin or a sibling subdomain).
 * Browsers say so in Sec-Fetch-Site; requests without it (older browsers, servers) pass, and the
 * JSON-only bodies and SameSite cookies still stand behind this.
 */
export function crossSite(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  return site !== null && site !== 'same-origin' && site !== 'none';
}

/** Shared secrets shorter than this are refused: the route answers 503 until a longer one is set. */
export const MIN_SECRET_LENGTH = 32;

/** A shared secret from the environment, or null when it is missing or too short to be safe. */
export function envSecret(name: string): string | null {
  const value = process.env[name]?.trim() ?? '';
  return value.length >= MIN_SECRET_LENGTH ? value : null;
}

/** Compares a secret a caller sent with the expected one, in constant time. */
export function sameSecret(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when Supabase can't find the app's functions or tables: the migration hasn't been run. */
export function isMissingSchema(error: { code?: string; message?: string } | null | undefined) {
  return error?.code === 'PGRST202' || error?.code === 'PGRST205' || /schema cache/i.test(error?.message ?? '');
}

/** Error code raised by a database function (`raise exception 'code'`), if any. */
export function dbErrorCode(error: { message?: string } | null | undefined) {
  const message = error?.message ?? '';
  return /^[a-z_]+$/.test(message) ? message : null;
}
