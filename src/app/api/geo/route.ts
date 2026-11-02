import type { NextRequest } from 'next/server';

// Country headers that hosting platforms add from the visitor's IP address.
const COUNTRY_HEADERS = [
  'x-vercel-ip-country',
  'cf-ipcountry',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-appengine-country',
  'fastly-client-geo-country',
];

/** The visitor's country as seen by the hosting platform, or null (e.g. on localhost). */
export async function GET(request: NextRequest) {
  let country: string | null = null;
  for (const name of COUNTRY_HEADERS) {
    const value = request.headers.get(name)?.trim().toUpperCase();
    if (value && /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1') {
      country = value;
      break;
    }
  }
  return Response.json({ country }, { headers: { 'Cache-Control': 'private, no-store' } });
}
