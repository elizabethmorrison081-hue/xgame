import type { NextConfig } from "next";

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
};

export default nextConfig;
