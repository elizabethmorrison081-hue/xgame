import type { Config } from 'tailwindcss';

// XGAME theme, built from the brand board ("03 · Power Pad"): Midnight #0B1020 surfaces,
// Lime #A3E635 for actions and the active tab, Ice #EAF0FF for text and selected states. The
// surface scale is Midnight stepped lighter at the same navy hue; secondary text is an
// Ice-blue, tertiary a warm amber kept for rewards, streaks and warnings. Token names follow
// the Material 3 roles the screens use.
//
// Type: Chakra Petch (the brand face) for headlines and labels, Plus Jakarta Sans for body copy.
const display = ['var(--font-display)'];
const body = ['var(--font-jakarta)'];

const config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: '#0b1020',
        surface: '#0b1020',
        'surface-dim': '#0b1020',
        'surface-bright': '#2c3655',
        'surface-variant': '#252e4e',
        'surface-tint': '#a3e635',
        'surface-container-lowest': '#070b17',
        'surface-container-low': '#10172b',
        'surface-container': '#151c33',
        'surface-container-high': '#1c2440',
        'surface-container-highest': '#252e4e',
        'on-background': '#eaf0ff',
        'on-surface': '#eaf0ff',
        'on-surface-variant': '#a6b0cc',
        'inverse-surface': '#eaf0ff',
        'inverse-on-surface': '#1c2440',
        'inverse-primary': '#4d7c0f',
        outline: '#737d9c',
        'outline-variant': '#2e3858',
        primary: '#a3e635',
        'on-primary': '#0b1020',
        'primary-container': '#84cc16',
        'on-primary-container': '#0b1020',
        'primary-fixed': '#bef264',
        'primary-fixed-dim': '#a3e635',
        'on-primary-fixed': '#0b1020',
        'on-primary-fixed-variant': '#365314',
        secondary: '#b4c4ff',
        'on-secondary': '#0b1020',
        // Selected chips, tabs and secondary buttons: Ice pills with Midnight text.
        'secondary-container': '#eaf0ff',
        'on-secondary-container': '#0b1020',
        'secondary-fixed': '#dce4ff',
        'secondary-fixed-dim': '#b4c4ff',
        'on-secondary-fixed': '#0b1020',
        'on-secondary-fixed-variant': '#2b3a70',
        tertiary: '#ffc15e',
        'on-tertiary': '#2a1a00',
        'tertiary-container': '#f59e0b',
        'on-tertiary-container': '#1f1300',
        'tertiary-fixed': '#ffe2b0',
        'tertiary-fixed-dim': '#ffc15e',
        'on-tertiary-fixed': '#2a1a00',
        'on-tertiary-fixed-variant': '#6b4500',
        error: '#ffb4ab',
        'on-error': '#690005',
        'error-container': '#93000a',
        'on-error-container': '#ffdad6',
        // Brand swatches, for artwork and the logo.
        midnight: '#0b1020',
        lime: '#a3e635',
        ice: '#eaf0ff',
      },
      borderRadius: {
        DEFAULT: '1rem',
        lg: '2rem',
        xl: '3rem',
        full: '9999px',
      },
      spacing: {
        'space-xs': '0.25rem',
        'space-sm': '0.5rem',
        'space-md': '0.75rem',
        'space-lg': '1rem',
        'space-xl': '1.5rem',
        gutter: '0.75rem',
        'gutter-desktop': '1rem',
        margin: '1rem',
        'margin-desktop': '2rem',
      },
      fontFamily: {
        display,
        'headline-xl': display,
        'headline-lg': display,
        'headline-md': display,
        'body-lg': body,
        'body-md': body,
        'body-sm': body,
        'label-lg': display,
        'label-md': display,
        'label-sm': display,
      },
      fontSize: {
        'headline-xl': ['36px', { lineHeight: '44px', letterSpacing: '-0.01em', fontWeight: '700' }],
        'headline-lg': ['24px', { lineHeight: '32px', letterSpacing: '-0.005em', fontWeight: '700' }],
        'headline-md': ['18px', { lineHeight: '24px', fontWeight: '700' }],
        'body-lg': ['16px', { lineHeight: '24px', fontWeight: '500' }],
        'body-md': ['14px', { lineHeight: '20px', fontWeight: '400' }],
        'body-sm': ['12px', { lineHeight: '16px', fontWeight: '400' }],
        'label-lg': ['14px', { lineHeight: '18px', letterSpacing: '0.01em', fontWeight: '700' }],
        'label-md': ['12px', { lineHeight: '16px', fontWeight: '600' }],
        'label-sm': ['10px', { lineHeight: '12px', letterSpacing: '0.04em', fontWeight: '700' }],
      },
    },
  },
  plugins: [],
} satisfies Config;

export default config;
