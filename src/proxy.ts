import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_BASE_HEADER, adminPath } from '@/lib/server/admin-path';
import { updateSession } from '@/utils/supabase/middleware';

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Only this proxy marks a request as the admin dashboard's.
  request.headers.delete(ADMIN_BASE_HEADER);
  // The dashboard is never at /admin: that address shows the "not found" page.
  if (path === '/admin' || path.startsWith('/admin/')) {
    return NextResponse.rewrite(new URL('/admin-not-found', request.url), { request: { headers: request.headers } });
  }
  // It is served at its secret address instead (see admin-path.ts).
  const base = await adminPath();
  if (base && (path === base || path.startsWith(`${base}/`))) {
    request.headers.set(ADMIN_BASE_HEADER, base);
    const to = request.nextUrl.clone();
    to.pathname = `/admin${path.slice(base.length)}`;
    return updateSession(request, to);
  }
  return updateSession(request);
}

export const config = {
  matcher: [
    // Everything except API routes (they check the session themselves), Next.js assets and static files.
    '/((?!api/|_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff2?)$).*)',
  ],
};
