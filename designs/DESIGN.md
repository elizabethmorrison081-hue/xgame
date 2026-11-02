---
name: Apex Dark iGaming System
colors:
  surface: '#0f131d'
  surface-dim: '#0f131d'
  surface-bright: '#353944'
  surface-container-lowest: '#0a0e18'
  surface-container-low: '#171b26'
  surface-container: '#1c1f2a'
  surface-container-high: '#262a35'
  surface-container-highest: '#313540'
  on-surface: '#dfe2f1'
  on-surface-variant: '#bbcbb9'
  inverse-surface: '#dfe2f1'
  inverse-on-surface: '#2c303b'
  outline: '#869584'
  outline-variant: '#3c4a3c'
  surface-tint: '#3ee271'
  primary: '#3fe372'
  on-primary: '#003914'
  primary-container: '#00c659'
  on-primary-container: '#004b1d'
  inverse-primary: '#006e2e'
  secondary: '#b3c5ff'
  on-secondary: '#002b75'
  secondary-container: '#0266ff'
  on-secondary-container: '#f9f7ff'
  tertiary: '#ffb5a1'
  on-tertiary: '#5f1600'
  tertiary-container: '#ff8c6a'
  on-tertiary-container: '#7a1e00'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#67ff8c'
  primary-fixed-dim: '#3ee271'
  on-primary-fixed: '#002109'
  on-primary-fixed-variant: '#005321'
  secondary-fixed: '#dae1ff'
  secondary-fixed-dim: '#b3c5ff'
  on-secondary-fixed: '#001849'
  on-secondary-fixed-variant: '#003fa4'
  tertiary-fixed: '#ffdbd1'
  tertiary-fixed-dim: '#ffb59f'
  on-tertiary-fixed: '#3b0a00'
  on-tertiary-fixed-variant: '#862200'
  background: '#0f131d'
  on-background: '#dfe2f1'
  surface-variant: '#313540'
typography:
  headline-xl:
    fontFamily: Plus Jakarta Sans
    fontSize: 36px
    fontWeight: '800'
    lineHeight: 44px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 24px
    fontWeight: '700'
    lineHeight: 32px
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 18px
    fontWeight: '700'
    lineHeight: 24px
  body-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 16px
    fontWeight: '500'
    lineHeight: 24px
  body-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  body-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 16px
  label-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: '700'
    lineHeight: 18px
    letterSpacing: 0.01em
  label-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: '600'
    lineHeight: 16px
  label-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 10px
    fontWeight: '700'
    lineHeight: 12px
    letterSpacing: 0.04em
rounded:
  sm: 0.5rem
  DEFAULT: 1rem
  md: 1.5rem
  lg: 2rem
  xl: 3rem
  full: 9999px
spacing:
  gutter: 0.75rem
  gutter-desktop: 1rem
  margin: 1rem
  margin-desktop: 2rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-lg: 1rem
  space-xl: 1.5rem
---

## Brand & Style

The design system is engineered for high-octane digital gaming, live sports betting, and fintech investment experiences. The brand personality conveys agility, thrill, and razor-sharp modern precision. It is designed to inspire user confidence during financial transactions while maintaining the energetic atmosphere of competitive gaming.

The visual style blends **High-Contrast Digital Modernism** with subtle **Fintech Glassmorphism**:
- **Atmosphere:** Deep, ink-charcoal and midnight-slate surfaces that reduce eye fatigue during extended nocturnal play sessions, providing an infinite canvas where luminous game artwork and bright state indicators pop cleanly.
- **Tension & Release:** High-contrast energy points guide user impulse. High-yield win states and core conversion buttons command authority in vivid emerald green, while navigational tabs and secondary actions pulse with electric cobalt blue.
- **Precision:** Dense, ergonomic layouts tuned for lightning-quick interaction, live odds updates, and rapid deposit/play loops.

## Colors

The palette establishes an aggressive visual hierarchy tailored for nocturnal high-focus dashboards:

- **Primary (`#00C659` / `#10B981`):** Represents high-yield actions, deposit/register conversions, winning numbers, and positive ROI states. It evokes instant reward and forward momentum.
- **Secondary (`#0066FF` / `#0075FF`):** Electric blue for system-level navigation, active segmented controls, focused states, and interactive links.
- **Tertiary (`#FF5924`):** An alert accent utilized exclusively for urgency cues: notification counts, live counters, hot games, and VIP status pings.
- **Neutral Base (`#0B0F19` to `#1A2438`):** Deep charcoal navy spectrum. 
  - Canvas base: `#0B0F19`
  - Elevated surfaces & drawer containers: `#131B2A`
  - Cards, chips, and input wells: `#1A2438`
  - Subtle borders and dividers: `#25324B` with neutral greys (`#8E9BAE`) for non-interactive metadata.

## Typography

The typography utilizes **Plus Jakarta Sans** across all levels to balance geometric legibility with modern fintech poise. Its geometric proportions ensure rapid reading of complex numerical odds, balance updates, and dense drawer lists on mobile screens.

- **Headlines:** Display weights (700 and 800) use negative tracking (`-0.01em` to `-0.02em`) to produce impactful, compact banners for tournaments and promotions.
- **Numbers & Metrics:** Betting multipliers, real-time counters, and account balances leverage bold weights with tabular sizing conventions where possible to prevent shifting numbers.
- **Micro-labels & Badges:** `label-sm` is scaled down to 10px with increased tracking (`0.04em`) to maintain sharp readability within compact live badges (e.g., "113 playing", "NEW", "100HP").

## Layout & Spacing

The layout is built on a tight 4px/8px incremental grid system tailored for content-dense, scrollable mobile and responsive web platforms.

- **Grid Structure:** A 4-column structure on mobile devices transitioning to a 12-column grid on desktop. Mobile layouts optimize for single-thumb horizontal carousels (game covers, lobby pills, active bets) with minimal horizontal margin bleed (`1rem`).
- **Density:** Spacing is calibrated to be information-dense. Component gaps (`space-xs` to `space-md`) allow maximum exposure of game titles and navigation nodes within the viewport fold.
- **Modals & Drawers:** Full-width bottom sheets or 85%-width navigation drawers anchor firmly to screen edges with zero border radius on canvas boundaries, maximizing touch area.

## Elevation & Depth

Visual depth is achieved through layered tonal hierarchy rather than heavy drop shadows:

- **Level 0 (App Canvas):** Pure obsidian `#0B0F19` backdrop.
- **Level 1 (Panels & Sidebar Drawers):** `#131B2A` with a subtle `1px` outline tinted with `#25324B`.
- **Level 2 (Game Cards, Interactive Wells):** `#1A2438` providing distinct boundaries without requiring stark borders.
- **Level 3 (Popovers, Modals & Floating Menus):** Layered at `#1F2B42` with an ambient glow (`box-shadow: 0 16px 32px -8px rgba(0, 0, 0, 0.6)`).
- **Active State Glow:** Primary green and electric blue buttons utilize soft directional ambient glows (`0 4px 16px rgba(0, 198, 89, 0.35)` and `0 4px 16px rgba(0, 102, 255, 0.35)`) to signal focus and positive user momentum.

## Shapes

The design system implements a **Pill-shaped (Round 3)** aesthetic for all interactive controls to promote smooth touch navigation and approachable interactions:

- **Buttons & Pills:** Full pill radius (`9999px` or `rounded-full`) for CTA action buttons, segmented lobby toggles, and promotional filter tags.
- **Inputs & Field Wells:** Softened squircle curvature (`0.75rem` / `12px`) preventing harsh corners while accommodating country-code icons, custom flags, and trailing secure-eye indicators.
- **Game Cards & Media Tiles:** Smooth squircle frames (`0.875rem` / `14px`) creating polished physical boundaries for thumbnail artwork, with flush overlays for category and player count chips.

## Components

### Buttons
- **Primary CTA ("Log in", "Register", "Deposit"):** Pill-shaped, energetic `#00C659` emerald fill with pure `#FFFFFF` bold typography. Hover/active state introduces a subtle luminescent inner light.
- **Secondary Actions & Segmented Selectors ("Lobby", "Phone/Email"):** Pill-shaped active state filled with electric blue `#0066FF`. Inactive state takes `#1A2438` background with muted grey `#8E9BAE` text.
- **Quick-Access Social Login Buttons:** Soft squircle (`12px`) or circular nodes styled in `#1A2438` or clean neutral white `#F1F3F7` with dark contrast icons for high third-party recognizable clarity.

### Input Fields & Controls
- **Form Controls:** Set against an elevated `#1A2438` well with light grey placeholder text (`#627189`). When active/focused, borders highlight in high-contrast electric blue `#0066FF` with a subtle outer ring.
- **Phone Prefix Selector:** Inline combo element embedding country flags, chevron indicators, and vertical divider bars seamlessly into the input container.
- **Checkboxes & Radios:** Pill-rounded custom checkboxes filled with vibrant `#0066FF` on check, bordered by `#3B4A66` when unchecked.

### Chips & Badges
- **Live Badges ("113 playing"):** Micro-sized dark translucent pods with glowing green pulse dots (`#00C659`) indicating live traffic.
- **Notification Badges:** High-saturation tertiary orange (`#FF5924`) circular badges with centered white bold numerals for tournaments, loyalty alerts, and unread promotions.

### Game & Product Cards
- **Vertical Ratio Poster Cards:** Aspect ratio 3:4 cards styled with deep corner radii, overflow hidden, featuring high-resolution artwork, top-pinned badge tags ("1WIN GAMES"), and bottom overlay gradients displaying title and live participant counts.

### Bottom Navigation & Drawer Lists
- **Fixed Tab Bar:** Deep `#0B0F19` backdrop with top micro-border, featuring icon-and-label pairs whose active state lights up with secondary electric blue `#0066FF`.
- **Drawer List Items:** Clean rows with left-aligned glyphs, right-aligned category counts or carets, bordered by subtle `#1C263A` separators.