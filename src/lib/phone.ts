import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/mobile';

export type { CountryCode };

/**
 * Supabase Auth has phone sign-in switched off (it needs an SMS provider), so each player
 * signs in with an internal address derived from their phone number. Nothing is ever sent
 * to it; `.invalid` is a reserved domain that can't receive mail.
 */
export const AUTH_EMAIL_DOMAIN = process.env.NEXT_PUBLIC_AUTH_EMAIL_DOMAIN || 'phone.apex.invalid';

export function phoneToAuthEmail(e164: string) {
  return `${e164.replace(/\D/g, '')}@${AUTH_EMAIL_DOMAIN}`;
}

export type ParsedPhone = { e164: string; country: CountryCode; national: string };

/**
 * Validates a mobile number typed for `country` (national format, or international with
 * a leading +) and returns it in E.164, or null if it isn't a valid mobile number.
 */
export function parseMobile(input: string, country: CountryCode): ParsedPhone | null {
  const phone = parsePhoneNumberFromString(input.trim(), country);
  if (!phone || !phone.isValid()) return null;
  return { e164: phone.number, country: phone.country ?? country, national: phone.formatNational() };
}

export function isCountryCode(value: unknown): value is CountryCode {
  return typeof value === 'string' && (getCountries() as string[]).includes(value);
}

export type Country = { code: CountryCode; name: string; dial: string; flag: string };

/** Regional-indicator flag emoji for an ISO country code. */
export function flagEmoji(code: string) {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

let cachedCountries: Country[] | null = null;

/** Every country with a phone numbering plan, sorted by name. */
export function listCountries(): Country[] {
  if (cachedCountries) return cachedCountries;
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {}
  cachedCountries = getCountries()
    .map((code) => ({
      code,
      name: names?.of(code) ?? code,
      dial: getCountryCallingCode(code),
      flag: flagEmoji(code),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return cachedCountries;
}

export function countryName(code: string) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function dialCode(code: CountryCode) {
  return getCountryCallingCode(code);
}
