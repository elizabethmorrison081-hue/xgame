/**
 * The admin dashboard's secret address, e.g. "/xg-3f9a1c0b7d2e4a5b6c7d8e9f". The dashboard is
 * never served at /admin (the proxy shows "not found" there); it is served at this address, which
 * only admins are told (Profile > Admin dashboard). Server only.
 *
 * ADMIN_PATH on the server chooses it: 12 to 64 lowercase letters, digits and dashes. Without it
 * the address is worked out from SUPABASE_SECRET_KEY, so it can't be guessed and stays the same
 * between deploys. Null when neither works, and then Admin can't be opened.
 */
export const ADMIN_BASE_HEADER = 'x-xgame-admin-base';

const CHOSEN = /^[a-z0-9][a-z0-9-]{10,62}[a-z0-9]$/;

let memo: { from: string; path: Promise<string | null> } | undefined;

export function adminPath(): Promise<string | null> {
  const chosen = chosenPath();
  const key = process.env.SUPABASE_SECRET_KEY ?? '';
  const from = `${chosen}\n${key}`;
  if (memo?.from !== from) memo = { from, path: workOut(chosen, key) };
  return memo.path;
}

/** ADMIN_PATH as set (without slashes), or ''. */
export function chosenPath() {
  return (process.env.ADMIN_PATH ?? '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
}

async function workOut(chosen: string, key: string): Promise<string | null> {
  if (chosen) return CHOSEN.test(chosen) ? `/${chosen}` : null;
  if (!key) return null;
  const encoder = new TextEncoder();
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, encoder.encode('xgame admin path v1')));
  return `/xg-${Array.from(mac.subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
