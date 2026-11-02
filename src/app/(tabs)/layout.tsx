import type { ReactNode } from 'react';
import { BottomNav } from '@/components/bottom-nav';
import { TabHeader } from '@/components/tab-header';

/** Shell shared by the tab screens: fixed header, scrolling content, fixed tab bar. */
export default function TabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <TabHeader />
      <main className="flex flex-col relative w-full pt-16 pb-24 bg-surface min-h-screen">
        {children}
      </main>
      <BottomNav />
    </>
  );
}
