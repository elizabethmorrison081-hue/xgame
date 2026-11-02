import 'server-only';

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

/** True when Supabase can't find the app's functions or tables: the migration hasn't been run. */
export function isMissingSchema(error: { code?: string; message?: string } | null | undefined) {
  return error?.code === 'PGRST202' || error?.code === 'PGRST205' || /schema cache/i.test(error?.message ?? '');
}

/** Error code raised by a database function (`raise exception 'code'`), if any. */
export function dbErrorCode(error: { message?: string } | null | undefined) {
  const message = error?.message ?? '';
  return /^[a-z_]+$/.test(message) ? message : null;
}
