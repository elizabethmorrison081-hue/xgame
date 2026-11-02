import { Icon } from '@/components/icon';
import { countryName, type CountryCode } from '@/lib/phone';
import type { CountrySource } from './use-country';

/** Line under the phone field saying where the preselected country code came from. */
export function CountryHint({ country, source }: { country: CountryCode; source: CountrySource }) {
  const text =
    source === 'detecting'
      ? 'Finding your location…'
      : source === 'manual'
        ? `${countryName(country)} selected`
        : source === 'default'
          ? 'Tap the code to choose your country'
          : `${countryName(country)} · set from your location, tap the code to change`;
  return (
    <span className="flex items-center gap-1 font-body-sm text-body-sm text-on-surface-variant">
      <Icon
        name={source === 'detecting' ? 'progress_activity' : 'near_me'}
        className={`text-[14px] ${source === 'detecting' ? 'animate-spin' : 'text-primary'}`}
      />
      {text}
    </span>
  );
}
