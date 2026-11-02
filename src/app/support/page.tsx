import type { Metadata } from 'next';
import { StackHeader } from '@/components/stack-header';
import { FaqList } from '@/components/support/faq-list';
import { SupportChannels } from '@/components/support/support-channels';

export const metadata: Metadata = {
  title: 'Support',
};

export default function SupportPage() {
  return (
    <>
      <StackHeader title="Support 24/7" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
          <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
            <div className="absolute -right-10 -top-10 w-40 h-40 rounded-full bg-tertiary-container/15 blur-2xl pointer-events-none" />
            <div className="relative space-y-space-xs">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-container-lowest text-primary shadow-sm">
                <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
                <span className="font-label-sm text-label-sm uppercase tracking-wider">We&apos;re here to help</span>
              </div>
              <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">How can we help?</h1>
              <p className="font-body-md text-body-md text-on-surface-variant">
                Check the quick answers below, or reach an agent on your favourite channel.
              </p>
            </div>
          </div>

          <SupportChannels />

          <div className="space-y-space-xs">
            <div className="flex items-center gap-2 px-1">
              <span className="w-1.5 h-4 rounded-full bg-primary" />
              <h2 className="font-headline-md text-headline-md text-on-surface">Quick Answers</h2>
            </div>
            <FaqList />
          </div>
        </div>
      </main>
    </>
  );
}
