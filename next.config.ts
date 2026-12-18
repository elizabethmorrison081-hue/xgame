import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/** The Supabase origin and its websocket twin for Realtime (https -> wss, http -> ws). */
function supabaseOrigins(raw: string | undefined): string[] {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];
    return [url.origin, `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`];
  } catch {
    return [];
  }
}

// Where pages may connect: this site, Supabase, and the exchange-rate and country lookups.
const connectSrc = [
  "'self'",
  ...supabaseOrigins(process.env.NEXT_PUBLIC_SUPABASE_URL),
  "https://cdn.jsdelivr.net",
  "https://latest.currency-api.pages.dev",
  "https://open.er-api.com",
  "https://get.geojs.io",
  "https://api.country.is",
  // The dev server's reload socket, also when it is opened by LAN address from a phone.
  ...(isDev ? ["ws:"] : []),
];

// A static policy (no nonces: cacheComponents is on). The inline scripts are Next's own bootstrap
// and page data; eval is only for React's dev tooling.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  `connect-src ${connectSrc.join(" ")}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // clipboard-write and web-share keep their defaults: the copy and share buttons use them.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), browsing-topics=()",
  },
  // https only, once a browser has seen the site (not in dev: it runs over http).
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      // Game sounds: importing an .mp3 gives its URL. The file is served from /_next/static/media
      // with a hashed name, so it's cached long-term and skips the session proxy.
      '*.mp3': { type: 'asset' },
    },
  },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
