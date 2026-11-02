import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { launchBody, simulateFlight } from '@/components/games/bottle-physics';
import { dbErrorCode, isMissingSchema, json, readJson } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';
import { createClient } from '@/utils/supabase/server';

/**
 * Plays one flip. The outcome comes from re-running the physics here on the swipe the
 * player made, never from the page, then the stake and any win are settled in the database.
 */
export async function POST(request: NextRequest) {
  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  const sessionId = data?.claims?.session_id;
  if (!userId || !sessionId) return json({ ok: false, reason: 'not_authenticated' }, 401);

  const body = await readJson(request, 4_000);
  const launch = body?.launch as Record<string, unknown> | undefined;
  const stake = Number(body?.stake);
  const input = {
    lift: Number(launch?.lift),
    vx: Number(launch?.vx),
    vy: Number(launch?.vy),
    tilt: Number(launch?.tilt),
  };
  const start = launchBody(input);
  if (!start || !Number.isFinite(stake)) return json({ ok: false, reason: 'invalid_flip' }, 400);

  const flight = simulateFlight(start);
  const won = flight.landing.kind === 'upright';

  let admin;
  try {
    admin = createAdminClient();
  } catch (error) {
    console.error(error);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }
  const result = await admin.rpc('bottle_flip_settle', {
    p_user: userId,
    p_session: sessionId,
    p_stake: stake,
    p_won: won,
    p_detail: { landing: flight.landing.kind, launch: input, steps: flight.steps },
  });
  if (result.error) {
    if (isMissingSchema(result.error)) return json({ ok: false, reason: 'database_not_ready' }, 503);
    const code = dbErrorCode(result.error);
    if (!code) console.error('bottle_flip_settle', result.error);
    return json({ ok: false, reason: code ?? 'server_error' }, code ? 409 : 500);
  }
  return json({ ok: true, landing: flight.landing.kind, ...result.data });
}
