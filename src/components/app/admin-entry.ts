'use client';

import { getJson } from '@/lib/api';
import { useRemote } from '@/lib/use-remote';
import { useApp } from './app-provider';

async function fetchAdminAddress() {
  return (await getJson<{ path: string }>('/api/admin/entry')).path;
}

/**
 * The admin dashboard's secret address, asked of the server, which tells admins only (it is in
 * none of the app's code). `path` is null until it arrives; `code` says why it didn't.
 */
export function useAdminEntry() {
  const { profile } = useApp();
  const admin = profile?.role === 'admin';
  const { data, errorCode: code } = useRemote(fetchAdminAddress, admin);
  return { admin, path: admin ? data : null, code: admin ? code : null };
}
