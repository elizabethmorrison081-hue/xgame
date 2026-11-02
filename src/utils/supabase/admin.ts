import 'server-only';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { resilientFetch } from './resilient-fetch';

/**
 * Server-only client with the secret key: bypasses RLS and can create users.
 * Used by the sign-up, device-check and Bottle Flip route handlers, never in the browser.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) {
    throw new MissingSecretKeyError();
  }
  return createSupabaseClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: resilientFetch },
  });
}

export class MissingSecretKeyError extends Error {
  constructor() {
    super('SUPABASE_SECRET_KEY is not set. Add it to .env.local (Supabase Dashboard -> Project Settings -> API Keys).');
    this.name = 'MissingSecretKeyError';
  }
}
