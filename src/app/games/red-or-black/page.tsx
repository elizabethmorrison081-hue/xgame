import type { Metadata } from 'next';
import { RedOrBlackGame } from '@/components/games/red-or-black-game';
import { SoundButtons } from '@/components/games/sound-buttons';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'Red or Black',
};

export default function RedOrBlackPage() {
  return (
    <>
      <StackHeader title="Red or Black" actions={<SoundButtons music />} />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <RedOrBlackGame />
      </main>
    </>
  );
}
