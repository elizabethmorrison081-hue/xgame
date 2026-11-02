import type { StaticImageData } from 'next/image';
import atMoneyLogo from '@/assets/payments/at-money.png';
import mtnLogo from '@/assets/payments/mtn.png';
import telecelLogo from '@/assets/payments/telecel.png';
import { ArtImage } from '@/components/art-image';

// The networks' own logos, cut to 128px squares that read well as round badges.
const LOGOS: Record<string, StaticImageData> = {
  mtn: mtnLogo,
  telecel: telecelLogo,
  at: atMoneyLogo,
};

/** Round logo of a mobile money network ('mtn', 'telecel' or 'at'), shown next to its name. */
export function NetworkLogo({ network, className = 'w-9 h-9' }: { network: string; className?: string }) {
  const logo = LOGOS[network];
  if (!logo) return null;
  // Decorative: the network's name is always written beside it.
  return <ArtImage src={logo} alt="" eager className={`${className} shrink-0 rounded-full object-cover bg-white`} />;
}
