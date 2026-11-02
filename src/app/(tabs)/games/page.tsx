import type { Metadata } from 'next';
import { Suspense } from 'react';
import { GamesView } from '@/components/games/games-view';

export const metadata: Metadata = {
  title: 'Games',
};

export default function GamesPage() {
  return (
    // The category filter lives in the URL (?category=...), read on the client.
    <Suspense fallback={<div className="h-screen" />}>
      <GamesView />
    </Suspense>
  );
}
