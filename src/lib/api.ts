'use client';

import { verifyDeviceOnce } from '@/lib/device/verify';
import { ApiError } from '@/lib/errors';
import { createClient } from '@/utils/supabase/client';

type Handler = (reason: string) => void;
let onSessionLost: Handler | null = null;

/** Called when the session can't be used any more (logged out, device refused, account suspended). */
export function setSessionLostHandler(handler: Handler | null) {
  onSessionLost = handler;
}

// 'maintenance' is not here: the app shows the maintenance screen instead.
const SESSION_ENDING = new Set(['not_authenticated', 'profile_missing', 'account_suspended', 'session_revoked']);
const DEVICE_REFUSALS = new Set([
  'device_taken',
  'device_unidentified',
  'automated',
  'profile_missing',
  'account_suspended',
  'not_authenticated',
  'session_revoked',
]);

type CodeListener = (code: string) => void;
const errorListeners = new Set<CodeListener>();

/**
 * Calls `fn` with the code of every refused call, wherever it was made: lets the app react in one
 * place (e.g. maintenance, or an admin who must log in again). Returns the unsubscribe function.
 */
export function onApiError(fn: CodeListener): () => void {
  errorListeners.add(fn);
  return () => {
    errorListeners.delete(fn);
  };
}

function fail(code: string): ApiError {
  errorListeners.forEach((fn) => {
    try {
      fn(code);
    } catch (err) {
      console.error(err);
    }
  });
  return new ApiError(code);
}

function toCode(error: { message?: string; code?: string } | null): string {
  const message = error?.message ?? '';
  if (/^[a-z_]+$/.test(message)) return message;
  if (error?.code === 'PGRST202' || error?.code === 'PGRST205') return 'database_not_ready';
  if (/fetch|network|timeout/i.test(message)) return 'network_error';
  if (error?.code === 'PGRST301' || /JWT/i.test(message)) return 'not_authenticated';
  return 'server_error';
}

/**
 * Calls a database function as the signed-in player. If the session hasn't passed the
 * device check yet, runs it and retries once.
 */
export async function rpc<T>(fn: string, args?: Record<string, unknown>, retry = true): Promise<T> {
  const { data, error } = await createClient().rpc(fn, args);
  if (!error) return data as T;

  const code = toCode(error);
  if (code === 'device_not_verified' && retry) {
    const check = await verifyDeviceOnce();
    if (check.ok) return rpc<T>(fn, args, false);
    if (DEVICE_REFUSALS.has(check.reason)) onSessionLost?.(check.reason);
    throw fail(check.reason);
  }
  if (SESSION_ENDING.has(code)) onSessionLost?.(code);
  throw fail(code);
}

/** GETs one of our API routes and returns its body, throwing ApiError on failure. */
export async function getJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
  } catch {
    throw fail('network_error');
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
  if (!res.ok || data.ok === false) throw fail(data.reason ?? 'server_error');
  return data as T;
}

/** POSTs JSON to one of our API routes and returns its body, throwing ApiError on failure. */
export async function postJson<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw fail('network_error');
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
  if (!res.ok || data.ok === false) {
    const reason = data.reason ?? 'server_error';
    if (reason === 'device_not_verified') {
      const check = await verifyDeviceOnce();
      if (check.ok) return postJson<T>(url, body);
      onSessionLost?.(check.reason);
      throw fail(check.reason);
    }
    if (SESSION_ENDING.has(reason)) onSessionLost?.(reason);
    throw fail(reason);
  }
  return data as T;
}
