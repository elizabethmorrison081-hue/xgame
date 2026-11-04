// Working out a visitor's country from their internet address. No imports, so it runs in the
// browser, on the server and in scripts/test-geo.mjs alike.

/** Geolocation headers hosting platforms add to each request (the visitor's country, from their IP). */
export const COUNTRY_HEADERS = [
  'x-vercel-ip-country',
  'cf-ipcountry',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-appengine-country',
  'fastly-client-geo-country',
];

/** A two-letter country code, or null for blanks and the placeholders hosts use for "unknown" and Tor. */
export function countryCode(value: unknown): string | null {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'ZZ' && code !== 'T1' ? code : null;
}

/**
 * The country from the request's geolocation header. Only headers the host sets can be trusted
 * (anyone can send the others), so: the header named in CLIENT_COUNTRY_HEADER if set, Vercel's own
 * header on Vercel, otherwise the usual platform headers.
 */
export function countryFromHeaders(
  get: (name: string) => string | null | undefined,
  { pinned, vercel }: { pinned?: string | null; vercel?: boolean } = {},
): string | null {
  const names = pinned?.trim() ? [pinned.trim().toLowerCase()] : vercel ? ['x-vercel-ip-country'] : COUNTRY_HEADERS;
  for (const name of names) {
    const code = countryCode(get(name));
    if (code) return code;
  }
  return null;
}

/**
 * Loopback, private, link-local and carrier-grade NAT addresses: a visitor on this computer or
 * its local network, whose country is wherever this server's own connection is.
 */
export function isLocalIp(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v6 = ip.toLowerCase();
  // ::1 loopback, fc00::/7 unique local, fe80::/10 link-local.
  return v6 === '::' || v6 === '::1' || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6);
}

/**
 * Free lookup services (no key, open to browsers) that turn an address into a country. Both
 * answer with {"country": "GH", ...}. Without an address they look up the caller's own.
 */
export function lookupUrls(ip: string | null): string[] {
  return ip
    ? [`https://get.geojs.io/v1/ip/country/${ip}.json`, `https://api.country.is/${ip}`]
    : ['https://get.geojs.io/v1/ip/country.json', 'https://api.country.is/'];
}

/** The country in a lookup service's answer (or our /api/geo's), or null. */
export function readLookup(json: unknown): string | null {
  return json && typeof json === 'object' ? countryCode((json as { country?: unknown }).country) : null;
}
