import type { Metadata } from 'next';
import { BottleFlipGame } from '@/components/games/bottle-flip-game';
import { SoundButtons } from '@/components/games/sound-buttons';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'Bottle Flip',
};

export default function BottleFlipPage() {
  return (
    <>
      <StackHeader title="Bottle Flip" actions={<SoundButtons music />} />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <BottleFlipGame />
      </main>
    </>
  );
}
