import 'server-only';
import { countryFromHeaders, isLocalIp, lookupUrls, readLookup } from '@/lib/geo/ip-country';
import { isCountryCode, type CountryCode } from '@/lib/phone';
import { clientIp } from './device-signals';

export type VisitorCountry = {
  /** Where the visitor is connecting from, or null if it couldn't be worked out. */
  country: CountryCode | null;
  /**
   * header: the hosting platform's geolocation header. ip: a lookup of the visitor's address.
   * network: a lookup of this server's own address, for a visitor on localhost or the same
   * network during development.
   */
  source: 'header' | 'ip' | 'network' | null;
};

const FOUND_FOR = 6 * 60 * 60 * 1000;
const OWN_ADDRESS_FOR = 10 * 60 * 1000;
const NOT_FOUND_FOR = 60 * 1000;
const MAX_CACHED = 5000;
const cache = new Map<string, { country: CountryCode | null; until: number }>();
const running = new Map<string, Promise<CountryCode | null>>();

async function ask(url: string): Promise<CountryCode> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const code = readLookup(await res.json());
  if (!isCountryCode(code)) throw new Error(`${url}: no country`);
  return code;
}

/**
 * The country of an address (or of this server's own internet connection when `ip` is null),
 * from whichever lookup service answers first. Answers are kept for a few hours.
 */
export function lookupCountry(ip: string | null): Promise<CountryCode | null> {
  if (ip !== null && !/^[0-9a-f:.]{2,45}$/i.test(ip)) return Promise.resolve(null);
  const key = ip ?? 'self';
  const kept = cache.get(key);
  if (kept && kept.until > Date.now()) return Promise.resolve(kept.country);
  const pending = running.get(key);
  if (pending) return pending;

  const lookup = Promise.any(lookupUrls(ip).map(ask))
    .catch(() => null)
    .then((country) => {
      running.delete(key);
      cache.delete(key);
      if (cache.size >= MAX_CACHED) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, { country, until: Date.now() + (!country ? NOT_FOUND_FOR : ip ? FOUND_FOR : OWN_ADDRESS_FOR) });
      return country;
    });
  running.set(key, lookup);
  return lookup;
}

/**
 * Where the visitor behind this request is connecting from, worked out on the server: the
 * browser's time zone, language or extensions don't come into it.
 */
export async function visitorCountry(headers: Headers): Promise<VisitorCountry> {
  const fromHeader = countryFromHeaders((name) => headers.get(name), {
    pinned: process.env.CLIENT_COUNTRY_HEADER,
    vercel: Boolean(process.env.VERCEL),
  });
  if (isCountryCode(fromHeader)) return { country: fromHeader, source: 'header' };

  const ip = clientIp(headers);
  if (ip && !isLocalIp(ip)) {
    const country = await lookupCountry(ip);
    return { country, source: country ? 'ip' : null };
  }
  // On localhost or the same Wi-Fi the visitor shares this computer's connection. Only in
  // development: a live server that sees local addresses is behind a proxy that hides them.
  if (ip && process.env.NODE_ENV !== 'production') {
    const country = await lookupCountry(null);
    return { country, source: country ? 'network' : null };
  }
  return { country: null, source: null };
}

/** The device details stored with a sign-up or login, plus where the visitor connected from. */
export function withVisitorCountry(components: Record<string, unknown>, visitor: VisitorCountry) {
  return { ...components, ipCountry: visitor.country, ipCountrySource: visitor.source };
}
