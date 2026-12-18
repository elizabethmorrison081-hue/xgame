import type { ReactNode } from 'react';
import { AnnouncementBanner } from '@/components/app/announcement-banner';
import { BottomNav } from '@/components/bottom-nav';
import { TabHeader } from '@/components/tab-header';

/** Shell shared by the tab screens: fixed header, the admin's announcement, scrolling content, fixed tab bar. */
export default function TabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <TabHeader />
      <main className="flex flex-col relative w-full pt-16 pb-24 bg-surface min-h-screen">
        <AnnouncementBanner className="px-space-md pt-space-sm" />
        {children}
      </main>
      <BottomNav />
    </>
  );
}
