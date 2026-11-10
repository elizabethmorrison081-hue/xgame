'use client';

import { useCallback, useEffect } from 'react';
import { useApp } from '@/components/app/app-provider';
import { useRemote } from '@/lib/use-remote';
import { createClient } from '@/utils/supabase/client';

// Players may read only these columns of their withdrawals (not the payout internals).
const COLUMNS: Record<'deposits' | 'withdrawals', string> = {
  deposits: '*',
  withdrawals:
    'id, reference, user_id, method, destination, account_name, amount, fee, net_amount, status, admin_note, payout_reference, ' +
    'created_at, updated_at, processed_at, network, crypto_amount, crypto_fee, crypto_state, crypto_txid, crypto_sent_at',
};

/**
 * The player's latest rows from `table` (RLS limits them to their own), kept live with
 * Supabase Realtime so status changes made by an admin show up straight away.
 */
export function useOwnRows<T extends { id: string }>(table: 'deposits' | 'withdrawals', limit = 10) {
  const { profile } = useApp();

  const fetchRows = useCallback(async () => {
    const read = (columns: string) =>
      createClient().from(table).select(columns).order('created_at', { ascending: false }).limit(limit);
    let { data, error } = await read(COLUMNS[table]);
    // 42703: a column that isn't there yet (the database is a migration behind): everything.
    if (error?.code === '42703') ({ data, error } = await read('*'));
    if (error) throw error;
    return (data ?? []) as unknown as T[];
  }, [table, limit]);

  const { data: rows, reload, update } = useRemote(fetchRows, Boolean(profile));

  useEffect(() => {
    if (!profile) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`${table}:${profile.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${profile.id}` }, () => reload())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [profile, table, reload]);

  /** Puts a row the app just created or changed at the top without waiting. */
  const upsert = useCallback(
    (row: T) => update((current) => [row, ...(current ?? []).filter((r) => r.id !== row.id)].slice(0, limit)),
    [update, limit],
  );

  return { rows, reload, upsert };
}
