import type { NextRequest } from 'next/server';
import { visitorCountry } from '@/lib/server/geo';

/**
 * The visitor's country, worked out on the server from their internet address: the hosting
 * platform's geolocation header, or a lookup of the address. `country` is null if unknown.
 */
export async function GET(request: NextRequest) {
  const { country, source } = await visitorCountry(request.headers);
  return Response.json({ country, source }, { headers: { 'Cache-Control': 'private, no-store' } });
}
