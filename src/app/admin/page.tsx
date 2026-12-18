import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AdminDashboard } from '@/components/admin/admin-dashboard';
import { AdminShellFallback } from '@/components/admin/admin-shell';

export const metadata: Metadata = {
  title: 'Admin',
};

export default function AdminPage() {
  return (
    // The open section lives in the URL (?s=...), read on the client.
    <Suspense fallback={<AdminShellFallback />}>
      <AdminDashboard />
    </Suspense>
  );
}
