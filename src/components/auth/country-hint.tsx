import { Icon } from '@/components/icon';
import { countryName, type CountryCode } from '@/lib/phone';
import type { CountrySource } from './use-country';

/** Line under the phone field saying where the preselected country code came from. */
export function CountryHint({ country, source }: { country: CountryCode; source: CountrySource }) {
  const name = countryName(country);
  const found = source === 'network' || source === 'manual';
  const text =
    source === 'detecting'
      ? 'Finding your location…'
      : source === 'manual'
        ? `${name} selected`
        : source === 'network'
          ? `${name} · set from your location, tap the code to change`
          : source === 'timezone'
            ? `Couldn't find your location, so ${name} is a guess: tap the code to change`
            : `Couldn't find your location: tap the code to choose your country`;
  return (
    <span className="flex items-center gap-1 font-body-sm text-body-sm text-on-surface-variant">
      <Icon
        name={source === 'detecting' ? 'progress_activity' : found ? 'near_me' : 'info'}
        className={`text-[14px] shrink-0 ${source === 'detecting' ? 'animate-spin' : found ? 'text-primary' : 'text-tertiary'}`}
      />
      {text}
    </span>
  );
}
