'use client';

import { usePathname } from 'next/navigation';
import { BrandMark } from '@/components/brand-logo';

/**
 * The loading screen shown for 0.3 s each time a page is opened. The key starts it again for every
 * new page. It is in the page's HTML and its CSS animation hides it (globals.css), so it needs no
 * script to go away. While it shows, taps don't reach the page under it.
 */
export function PageLoader() {
  return (
    <div key={usePathname()} aria-hidden="true" className="xg-page-loader fixed inset-0 z-[100] bg-surface flex items-center justify-center">
      <div className="relative w-20 h-20 flex items-center justify-center">
        <span className="absolute inset-0 rounded-full border-[3px] border-white/10 border-t-primary motion-safe:animate-spin" />
        <BrandMark className="w-10 h-10" />
      </div>
    </div>
  );
}
