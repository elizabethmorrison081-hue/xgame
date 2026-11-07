# XGAME — Play & Earn

Next.js + Tailwind CSS build of the Stitch project "Crypto Gaming Investment Platform", rebranded as
XGAME and backed by Supabase: accounts, a wallet ledger, server-settled games, daily rewards,
referrals, investment plans, deposits and withdrawals. No demo balances: every amount on screen comes
from the database. The one simulated thing is the crowd players see on the games (see "Players
online" below); admins always see the real numbers.

## Set up

1. `npm install`
2. **Create the database.** Supabase Dashboard → SQL Editor → paste and run each file in
   `supabase/migrations`, oldest first (or `supabase db push` with the CLI):
   `20261031120000_apex_backend.sql` (the backend), `20261102150000_xgame_brand.sql` (XGAME names and
   `XGAME-` invite codes; old `APEX-` invite codes keep working), `20261103180000_payments_admin.sql`
   (MoMo SMS deposits, withdrawal rules, the admin dashboard), `20261104120000_house_edge.sql` and
   `20261107120000_plans_crowds_odds.sql` (game odds, the simulated crowd, investment plans). Paste a
   new migration before deploying the app that needs it.
3. **Add the server key.** Supabase Dashboard → Project Settings → API Keys → Secret keys, and put it in
   `.env.local` as `SUPABASE_SECRET_KEY=...` (see `.env.example`). It stays on the server; sign-up,
   the device check and Bottle Flip need it.
4. **Recommended:** Authentication → Sign In / Providers → turn off "Allow new users to sign up".
   Accounts are only created by this app's server, so this closes the public sign-up endpoint
   completely. (Accounts made there could never be used anyway: they get no profile or wallet.)
5. `npm run dev` and open http://localhost:3000. Restart the dev server if it was already running,
   so it picks up `src/proxy.ts` and the new routes.
6. Make yourself an admin after signing up:
   ```sql
   update public.profiles set role = 'admin' where phone = '+233241234567';
   ```
   **Admin** then appears on your Profile screen.
7. Set where players pay (until these are set, the payment methods show as unavailable):
   ```sql
   update public.app_settings set value = '{"mtn": {"number": "0240000000", "name": "XGAME Ltd"},
     "telecel": {"number": "", "name": ""}, "at": {"number": "", "name": ""}}' where key = 'momo_accounts';
   update public.app_settings set value = '{"TRC20": "T...", "BEP20": "", "ERC20": "", "BTC": ""}'
     where key = 'crypto_addresses';
   ```

Promo codes: `insert into public.promo_codes (code, reward, max_redemptions) values ('XGAME10', 10, 500);`

## Screens

| Route | Screen |
| --- | --- |
| `/signup`, `/login` | Name, phone (country code preset from the visitor's location, with a searchable dropdown of every country), password + confirm. Log in with phone + password. |
| `/` | Home dashboard. **My Team** is opened from its shortcut here. |
| `/games`, `/invest`, `/free-money` | The other three tabs (the tab bar has 4 tabs: Home, Games, Invest, Free Money) |
| `/team` | My Team: refer & earn, reached only from the Home dashboard |
| `/games/aviator`, `/games/red-or-black`, `/games/bottle-flip` | The playable games, with real stakes |
| `/deposit`, `/withdraw`, `/profile`, `/about`, `/support` | Pushed screens |
| `/admin` | Admin dashboard (admins only): what is waiting (withdrawals to pay, deposits to check), today's money in and out, and a section each for withdrawals, deposits, payment SMS, players, devices, games, investment plans, rewards and settings (`/admin?s=games`, ...) |

Signed-out visitors can open `/login`, `/signup`, `/about` and `/support`; everything else redirects
to `/login` (`src/proxy.ts`).

## One account per device

Checked on the server at sign-up and on every login (`src/app/api/auth/*`, SQL functions
`device_reserve_signup` and `device_verify_session`):

- **Device ID**: a random id the server issues, kept in an httpOnly cookie and mirrored in
  localStorage and IndexedDB.
- **Browser fingerprint**: canvas and WebGL rendering, GPU, audio stack, installed fonts, screen,
  CPU cores, memory, touch support, OS and phone model (client hints), time zone, languages and more,
  hashed on the server (`src/lib/device/fingerprint.ts`, `src/lib/server/device-signals.ts`).
- **Hardware fingerprint + network**: the same phone/computer on the same IP address (IPv6: same
  /64) as another account is refused, which catches a second browser on the same device.
- **IP limit**: at most `signup_max_per_ip_per_day` (3) sign-ups per IP per day.
- **Automation**: browsers driven by automation tools are refused. The user agent and every signal
  are stored in `device_events` for review.

Each device identifier belongs to the first account that signs up or logs in on it, permanently. A
login from a device tied to another account is refused and its session revoked, and only sessions
that passed the check (`verified_sessions`) can move money. To free a device for a genuine case:
`delete from public.device_claims where user_id = '<account id>';`

Set `CLIENT_IP_HEADER` if your host passes the visitor's IP in a header other than `x-real-ip` /
`x-forwarded-for` (e.g. `cf-connecting-ip` behind Cloudflare).

## Where players connect from

The server works out each visitor's country from their internet address (`/api/geo`,
`src/lib/server/geo.ts`): the host's geolocation header (Vercel, Cloudflare and others), otherwise a
lookup of the address (GeoJS, then country.is), kept for a few hours. In development a visitor on
localhost or the same Wi-Fi gets this computer's own country. The browser's time zone, language and
extensions don't come into it; the time zone is only a labelled guess when no lookup works, and the
lookup is retried.

- It presets the dialling code on sign-up and login, checked again on every visit.
- It is stored with every sign-up and login (`device_events.components.ipCountry`). Admin > Players
  shows where each player connects from, flags a phone number from another country, and points out a
  device whose clock is set to another country's time (a VPN, a proxy or a time zone changer).
- **Phone number must match location** (Admin > Settings > Security and time, off by default):
  refuses a sign-up whose phone number is from another country than the one it connects from, e.g.
  on a VPN or with a foreign SIM (`signup_country_match`, checked in `device_reserve_signup`). The
  form names both countries, and refused attempts are listed in Admin > Devices. A sign-up the server
  can't locate is let through, and logins are never refused for this.

On Vercel only Vercel's own country header is trusted. Elsewhere, set `CLIENT_COUNTRY_HEADER` to the
header your host sets (e.g. `cf-ipcountry` behind Cloudflare), since visitors can send the others.

## How money moves

Everything is in cedis (GHS). Every balance change goes through one SQL function that also writes the
ledger (`wallet_transactions`), and the wallet updates live in the app via Supabase Realtime.

- **Deposits**: MoMo requests show your merchant number and a reference; the player pays and enters
  the transaction ID. Crypto shows your address as a QR code; the player enters the USD value and
  transaction hash. An admin checks the payment and approves it, which credits the wallet once.
  Setting `status = 'completed'` in the table editor does the same.
- **Withdrawals**: the amount (with a 1% fee) is held when requested; marking it paid finishes it,
  rejecting or cancelling refunds it. A completed deposit is required before the first withdrawal
  (`withdraw_requires_deposit`).
- **Games** are settled in the database: Aviator rounds are shared by all players, with the crash
  point hidden until the plane flies away; Red or Black is won with the game's win chance and shows
  a card of the colour that came up; Bottle Flip replays the player's swipe on the server.
- **Game odds** (Admin > Games, the `game_limits` setting): each game has a win chance, the same for
  every player and stake, and the games show it to players with what a win pays.
  - Aviator: the chance a round flies past 2x (default 48.5%). Crash points are 2c / (1 − u), so the
    plane reaches any x with a chance of 2c / x and players get back 2c of their stakes on average.
  - Red or Black: the chance a guess is right (default 50%) and what it pays (default 1.9×).
  - Bottle Flip: the landing difficulty (Easy, Normal, Hard, Expert: how straight the bottle must
    land; the app server replays each flick at it), the chance an upright landing stays standing
    (default 47.5%) and what that pays (default 2×).

  The difficulty buttons fill in the win chance for Aviator and Red or Black. The screen shows what
  players get back on average and warns when the house would lose money.
- **Free Money**: daily check-in streak, daily tasks counted from real rounds, promo codes.
- **My Team**: a referred friend qualifies after a deposit and one game round; every 10 qualified
  friends unlock the bonus.
- **Invest** (as in Kinetic): the admin creates plans in Admin > Investment plans: a price, a daily
  income and a number of days (total return = daily income × days), a tier (Primary, Intermediate,
  Advanced: the tabs players see), an icon, an optional badge and a limit per player. Players pay the
  price from their balance and get the daily income every 24 hours after buying, for the plan's days
  (a scheduled job with pg_cron every minute, or when the player next opens Invest). Editing a plan
  changes it for new buyers only. The old staking pools take no new stakes.

## Players online

The app reports which screen it is on every 15 seconds (`players_now`). Players are shown a
simulated crowd on top of the real players: on each game between `simulated_players.min` and `max`
(Admin > Games, 120 to 850 by default), busiest in the evening and quietest before dawn in platform
time, with Aviator always the busiest. The lobby's "today" counts and Aviator's bet list (masked
names, stakes and cash-outs that follow the real flight) include it. Everyone sees the same numbers
at the same moment. It is worked out on the server and never touches a wallet or the ledger.
Admins see only the real numbers (players with the app open in the last 75 seconds) and, in
Admin > Games, what players are shown. Turning the setting off shows everyone the real numbers.

Rates, limits, rewards and contacts live in `public.app_settings`, `public.investment_plans` and
`public.daily_tasks` (most of them in the Admin dashboard); no deploy needed. The lobby's game list is `public.games`
(only games with a page in the app: Aviator, Red or Black, Bottle Flip), and the Home banner shows
the daily check-in bonus from `check_in_rewards`. Support's WhatsApp / Telegram / live chat buttons
switch on once `support_contacts` is filled in.

## Development

- `npm run dev`, `npm run build`, `npm run start`, `npm run lint`
- `npm run test:db`: runs the migration in an in-process Postgres and checks sign-up and device
  rules, RLS, the ledger, games and their odds, rewards, referrals, payments, investment plans, the
  simulated crowd, the admin dashboard and the game list (81 checks).
- `npm run test:sms`: reads real MTN, Telecel and AT payment SMS. `npm run test:geo`: how a
  visitor's country is read from headers and addresses (add `-- --live` to ask the lookup services).
- `npm run fonts`: re-downloads the icon font after adding a name to `src/components/icon-names.ts`.

Code: `src/app` (routes and API handlers), `src/components` (a folder per screen),
`src/components/app/app-provider.tsx` (signed-in player, live balance, settings, players online),
`src/lib` (API calls, device checks, phone and money helpers), `src/utils/supabase` (clients),
`supabase/` (migration and tests).

## Notes

- **Tailwind v3 on purpose.** Stitch generates Tailwind v3 markup, so the same class names compile to
  the same CSS here.
- **Brand.** From the XGAME brand board (`03 · Power Pad@1x.png`). The logo is redrawn as vectors in
  `src/components/brand-logo.tsx` (mark + wordmark), with the browser and home-screen icons in
  `src/app/icon.svg` and `src/app/apple-icon.png`. The palette is the board's Midnight `#0B1020`,
  Lime `#A3E635` and Ice `#EAF0FF` (`tailwind.config.ts`): Lime for actions and the active tab, Ice
  for text and selected chips/tabs, a warm amber only for rewards and warnings.
- **Artwork.** The game covers, the daily-reward banner, the Live Multiplier emblem and the Aviator
  sky are SVG illustrations drawn for XGAME (`src/assets/art`). The Red or Black card back and the
  Bottle Flip scene and bottle are drawn in code in the same style; the Bottle Flip table matches
  the physics in `bottle-physics.ts`. The MTN, Telecel and AT Money logos are in
  `src/assets/payments`. The screenshots and placeholder images the Stitch export used are kept,
  unused, in `designs/retired-images`.
- **Artwork uses plain `<img>`** like the export (`src/components/art-image.tsx`).
- **Fonts.** Chakra Petch (the brand face; headlines, labels, numbers) and Plus Jakarta Sans (body
  text), both SIL Open Font License, are bundled in `src/fonts`, so dev and builds work without
  reaching Google Fonts. Material Symbols is cut down to the icons in `src/components/icon-names.ts`.
- **Flags.** Country flags use the Twemoji Country Flags font (art by Twemoji, CC-BY 4.0), limited to
  flag characters, because Windows has no flag emoji.
- **Changed from the Stitch designs** now that everything is real: the deposit amount pills
  highlight exactly the amount picked; a favourited game can be un-favourited and is saved to the
  account; the lobby lists only the games that exist (no "Soon" tiles, no third-party studio names,
  no "Load more"); the category chips and voice search work; the "Providers" button is gone; the
  "+500% Welcome Bonus" banner became the real check-in bonus; and claims the backend doesn't back up
  (custody guarantee, "NFT booster", "Most Popular", "Instant", "within 15 minutes") were replaced
  with what actually happens.
- Still as in the Stitch scripts: the Home "Live" ticker only shows its row every third step.
