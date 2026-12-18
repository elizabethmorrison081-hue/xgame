import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AdminDashboard } from '@/components/admin/admin-dashboard';
import { AdminShellFallback } from '@/components/admin/admin-shell';
import { AdminBaseProvider } from '@/components/admin/admin-ui';
import { ADMIN_BASE_HEADER, adminPath } from '@/lib/server/admin-path';

export const metadata: Metadata = {
  title: 'Admin',
  robots: { index: false, follow: false },
};

export default function AdminPage() {
  return (
    // The open section lives in the URL (?s=...), read on the client.
    <Suspense fallback={<AdminShellFallback />}>
      <SecretAddressOnly />
    </Suspense>
  );
}

/** Only through the secret address (the proxy marks those requests); see admin-path.ts. */
async function SecretAddressOnly() {
  const base = (await headers()).get(ADMIN_BASE_HEADER);
  if (!base || base !== (await adminPath())) notFound();
  return (
    <AdminBaseProvider base={base}>
      <AdminDashboard />
    </AdminBaseProvider>
  );
}
