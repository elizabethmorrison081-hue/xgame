import type { Metadata } from 'next';
import { AviatorGame } from '@/components/games/aviator-game';

export const metadata: Metadata = {
  title: 'Aviator',
};

export default function AviatorPage() {
  return (
    <main className="flex flex-col w-full min-h-screen bg-[#141517]">
      <AviatorGame />
    </main>
  );
}
