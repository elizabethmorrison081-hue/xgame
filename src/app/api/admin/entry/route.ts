import { cookies } from 'next/headers';
import { adminPath, chosenPath } from '@/lib/server/admin-path';
import { json } from '@/lib/server/http';
import { createClient } from '@/utils/supabase/server';

/**
 * The admin dashboard's secret address, for admins only (Profile > Admin dashboard).
 * Returns { ok: true, path } or { ok: false, reason }.
 */
export async function GET() {
  const supabase = createClient(await cookies());
  const { data, error } = await supabase.rpc('me');
  if (error || !data) return json({ ok: false, reason: 'not_authenticated' }, 401);
  // Any admin: a support admin too, and one whose admin session needs a new login (the dashboard says so).
  if ((data as { role?: unknown }).role !== 'admin') return json({ ok: false, reason: 'forbidden' }, 403);
  const path = await adminPath();
  if (!path) return json({ ok: false, reason: chosenPath() ? 'admin_path_invalid' : 'admin_path_missing' }, 503);
  return json({ ok: true, path });
}
