import type { Metadata } from 'next';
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
        <AdminDashboard />
      </main>
    </>
  );
}
