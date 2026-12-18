'use client';

import christmasTruck from '@/assets/art/christmas-truck.jpg';
import { ArtImage } from '@/components/art-image';
import { useFestive } from '@/lib/festive';

/** `festive` during the Christmas season, `plain` the rest of the year. */
export function FestiveText({ festive, plain }: { festive: string; plain: string }) {
  return <>{useFestive() ? festive : plain}</>;
}

/** Whether the rewards go up by exactly 1 each day (1, 2, 3, ...). */
export function stepsOfOne(rewards: number[]) {
  return rewards.length > 1 && rewards.every((r, i) => i === 0 || r - rewards[i - 1] === 1);
}

/** The Merry Christmas picture at the top of Free Money during the season. */
export function ChristmasBanner() {
  const festive = useFestive();
  if (!festive) return null;
  return (
    <div className="relative w-full overflow-hidden rounded-2xl shadow-lg ring-1 ring-white/10">
      <ArtImage
        src={christmasTruck}
        alt="Merry Christmas: a red pickup truck carrying a decorated Christmas tree in the snow"
        eager
        className="w-full h-40 sm:h-52 object-cover object-[50%_12%]"
      />
    </div>
  );
}
