import { isCountryCode, type CountryCode } from '@/lib/phone';
import { TIMEZONE_COUNTRY } from './timezone-country';

export type DetectedCountry = { code: CountryCode; source: 'network' | 'timezone' | 'language' | 'default' };

const DEFAULT_COUNTRY: CountryCode = 'GH';

async function fetchJson(url: string, ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Works out which country the visitor is in, to preselect their dialling code:
 *  1. our own server (the hosting platform's IP geolocation header, e.g. Vercel / Cloudflare),
 *  2. a public IP lookup from the browser (GeoJS),
 *  3. the device's time zone, then its language region,
 *  4. Ghana.
 */
export async function detectCountry(): Promise<DetectedCountry> {
  const own = await fetchJson('/api/geo', 2500);
  if (isCountryCode(own?.country)) return { code: own.country, source: 'network' };

  const geo = await fetchJson('https://get.geojs.io/v1/ip/country.json', 3500);
  if (isCountryCode(geo?.country)) return { code: geo.country, source: 'network' };

  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const fromZone = TIMEZONE_COUNTRY[zone];
    if (isCountryCode(fromZone)) return { code: fromZone, source: 'timezone' };
  } catch {}

  for (const lang of navigator.languages ?? [navigator.language]) {
    const region = lang?.split('-')[1]?.toUpperCase();
    if (isCountryCode(region)) return { code: region, source: 'language' };
  }

  return { code: DEFAULT_COUNTRY, source: 'default' };
}

const CACHE_KEY = 'apex_detected_country';

/** detectCountry(), remembered for the rest of the browser session. */
export async function detectCountryCached(): Promise<DetectedCountry> {
  try {
    const cached = JSON.parse(window.sessionStorage.getItem(CACHE_KEY) ?? 'null') as DetectedCountry | null;
    if (cached && isCountryCode(cached.code)) return cached;
  } catch {}
  const result = await detectCountry();
  try {
    window.sessionStorage.setItem(CACHE_KEY, JSON.stringify(result));
  } catch {}
  return result;
}
