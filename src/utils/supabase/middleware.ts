import { createServerClient } from "@supabase/ssr";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { resilientFetch } from "./resilient-fetch";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** Pages a signed-out visitor may open. Every other page needs a signed-in player. */
const PUBLIC_PAGES = ["/login", "/signup", "/about", "/support"];
/** Pages a signed-in player is sent away from. */
const AUTH_PAGES = ["/login", "/signup"];

export const createClient = (request: NextRequest, rewriteTo?: URL) => {
  // Passes the request on with its (refreshed) cookies: to rewriteTo when given, which keeps the
  // address in the browser.
  const forward = () =>
    rewriteTo
      ? NextResponse.rewrite(rewriteTo, { request: { headers: request.headers } })
      : NextResponse.next({ request: { headers: request.headers } });
  let supabaseResponse = forward();

  const supabase = createServerClient(
    supabaseUrl!,
    supabaseKey!,
    {
      global: { fetch: resilientFetch },
      // Auth cookies only travel over https in production.
      cookieOptions: { secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = forward()
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
          // Responses that set auth cookies must never be cached by a CDN.
          Object.entries(headers ?? {}).forEach(([key, value]) => supabaseResponse.headers.set(key, value))
        },
      },
    },
  );

  return { supabase, response: () => supabaseResponse };
};

/**
 * Refreshes the session cookies on every request and keeps signed-out visitors on the
 * login page (and signed-in players off it). `rewriteTo`: the page that answers this address.
 */
export async function updateSession(request: NextRequest, rewriteTo?: URL) {
  const { supabase, response } = createClient(request, rewriteTo);

  // Nothing may run between creating the client and this call: it refreshes the session.
  const { data, error } = await supabase.auth.getClaims();
  // If Supabase couldn't be reached, keep a visitor who has a session cookie signed in rather
  // than sending them to the login page. This is only the page gate; the database checks every
  // request's token itself.
  const unreachable =
    isAuthRetryableFetchError(error) &&
    request.cookies.getAll().some(({ name }) => name.startsWith("sb-") && name.includes("-auth-token"));
  const signedIn = Boolean(data?.claims?.sub) || unreachable;
  const path = request.nextUrl.pathname;

  if (!signedIn && !PUBLIC_PAGES.includes(path)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (path !== "/") url.searchParams.set("next", path + request.nextUrl.search);
    return redirectKeepingCookies(url, response());
  }

  if (signedIn && AUTH_PAGES.includes(path)) {
    // Back to where they were going (?next=), but only somewhere on this site.
    const url = request.nextUrl.clone();
    const target = new URL(safeNext(request.nextUrl.searchParams.get("next"), request.nextUrl.origin), request.nextUrl.origin);
    url.pathname = target.pathname;
    url.search = target.search;
    return redirectKeepingCookies(url, response());
  }

  return response();
}

function redirectKeepingCookies(url: URL, from: NextResponse) {
  const redirect = NextResponse.redirect(url);
  from.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  from.headers.forEach((value, key) => {
    const name = key.toLowerCase();
    if (name !== "location" && name !== "set-cookie" && name !== "x-middleware-rewrite") redirect.headers.set(key, value);
  });
  return redirect;
}
