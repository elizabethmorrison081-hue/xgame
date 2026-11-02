import type { Metadata } from 'next';
import { StackHeader } from '@/components/stack-header';
import { TeamView } from '@/components/team/team-view';

export const metadata: Metadata = {
  title: 'My Team',
};

// Opened from the "My Team" shortcut on the Home dashboard (it is not a tab).
export default function TeamPage() {
  return (
    <>
      <StackHeader title="My Team" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <TeamView />
      </main>
    </>
  );
}
