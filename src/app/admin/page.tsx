import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AdminDashboard } from '@/components/admin/admin-dashboard';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'Admin',
};

export default function AdminPage() {
  return (
    <>
      <StackHeader title="Admin" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        {/* The open section lives in the URL (?s=...), read on the client. */}
        <Suspense fallback={<div className="h-screen" />}>
          <AdminDashboard />
        </Suspense>
      </main>
    </>
  );
}
