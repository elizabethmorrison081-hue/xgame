import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { CSSProperties } from 'react';
import { AppProvider } from '@/components/app/app-provider';
import { MaintenanceGate } from '@/components/app/maintenance-gate';
import { PageLoader } from '@/components/app/page-loader';
import './globals.css';

// Plus Jakarta Sans (latin, variable 200–800, SIL Open Font License), bundled so dev and builds
// never depend on reaching fonts.googleapis.com.
const jakarta = localFont({
  src: '../fonts/plus-jakarta-sans-latin.woff2',
  weight: '200 800',
  display: 'swap',
  adjustFontFallback: false,
});

// Chakra Petch (latin, 500/600/700, SIL Open Font License): the XGAME brand face, used for
// headlines, labels and numbers. Bundled for the same reason as Plus Jakarta Sans.
const chakraPetch = localFont({
  src: [
    { path: '../fonts/chakra-petch-latin-500.woff2', weight: '500' },
    { path: '../fonts/chakra-petch-latin-600.woff2', weight: '600' },
    { path: '../fonts/chakra-petch-latin-700.woff2', weight: '700' },
  ],
  display: 'swap',
  adjustFontFallback: false,
});

// Only the first family of each next/font list is used: the list can also carry an
// Arial-based fallback face (Turbopack adds one despite adjustFontFallback: false), which would
// catch characters a brand font lacks (e.g. "≈") before the next brand font could.
const jakartaFamily = jakarta.style.fontFamily.split(',')[0].trim();
const chakraFamily = chakraPetch.style.fontFamily.split(',')[0].trim();

// Material Symbols Outlined (the weight + fill variant the Stitch pages end up using), cut down to
// the icons in src/components/icon-names.ts.
const materialSymbols = localFont({
  src: '../fonts/material-symbols-outlined.woff2',
  variable: '--font-material-symbols',
  weight: '100 700',
  display: 'swap',
  adjustFontFallback: false,
});

// Country flag emoji (Twemoji art, CC-BY 4.0). Windows has no flag glyphs and would print "GH";
// the unicode-range keeps this font to the flag letters only, so everything else renders as before.
const countryFlags = localFont({
  src: '../fonts/twemoji-country-flags.woff2',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [{ prop: 'unicode-range', value: 'U+1F1E6-1F1FF, U+1F3F4, U+E0062-E0063, U+E0065, U+E0067, U+E006C, U+E006E, U+E0073-E0074, U+E0077, U+E007F' }],
});
const flagsFamily = countryFlags.style.fontFamily.split(',')[0].trim();

export const metadata: Metadata = {
  title: {
    default: 'XGAME',
    template: '%s · XGAME',
  },
  description: 'Play quick games, buy daily-income plans and earn referral rewards on XGAME.',
  applicationName: 'XGAME',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  themeColor: '#0b1020',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      className={`dark ${materialSymbols.variable}`}
      style={
        {
          '--font-jakarta': `${flagsFamily}, ${jakartaFamily}`,
          // Characters Chakra Petch lacks (₵, ≈, …) fall back to Plus Jakarta Sans.
          '--font-display': `${flagsFamily}, ${chakraFamily}, ${jakartaFamily}`,
        } as CSSProperties
      }
    >
      <body className="bg-surface font-body-md text-on-surface flex flex-col min-h-screen selection:bg-primary selection:text-on-primary">
        <PageLoader />
        <AppProvider>
          <MaintenanceGate>{children}</MaintenanceGate>
        </AppProvider>
      </body>
    </html>
  );
}
