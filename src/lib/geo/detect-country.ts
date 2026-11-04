import { isCountryCode, type CountryCode } from '@/lib/phone';
import { lookupUrls, readLookup } from './ip-country';
import { TIMEZONE_COUNTRY } from './timezone-country';

/**
 * network: from the visitor's internet address (where they really are). timezone: a guess from
 * the device's time zone, which anyone can change, used only when the address can't be looked up.
 */
export type DetectedCountry = { code: CountryCode; source: 'network' | 'timezone' | 'default' };

const DEFAULT_COUNTRY: CountryCode = 'GH';

async function fetchCountry(url: string, ms: number): Promise<CountryCode> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const code = readLookup(await res.json());
    if (!isCountryCode(code)) throw new Error('no country');
    return code;
  } finally {
    clearTimeout(timer);
  }
}

/** The first of `tasks` to succeed (Promise.any, which some older phones lack). */
function firstOf<T>(tasks: Promise<T>[]): Promise<T> {
  return new Promise((resolve, reject) => {
    let failed = 0;
    for (const task of tasks) task.then(resolve, () => ++failed === tasks.length && reject(new Error('all failed')));
  });
}

/** Our server's answer (it reads the visitor's address); if it has none, the lookup services asked directly. */
async function networkCountry(): Promise<CountryCode | null> {
  try {
    return await fetchCountry('/api/geo', 6000);
  } catch {}
  try {
    return await firstOf(lookupUrls(null).map((url) => fetchCountry(url, 4000)));
  } catch {
    return null;
  }
}

/** Only for when the address can't be looked up: the device's time zone, else Ghana. */
function guessCountry(): DetectedCountry {
  try {
    const fromZone = TIMEZONE_COUNTRY[Intl.DateTimeFormat().resolvedOptions().timeZone];
    if (isCountryCode(fromZone)) return { code: fromZone, source: 'timezone' };
  } catch {}
  return { code: DEFAULT_COUNTRY, source: 'default' };
}

let inFlight: Promise<DetectedCountry> | null = null;

/** Works out which country the visitor is in, to preselect their dialling code. */
export function detectCountry(): Promise<DetectedCountry> {
  inFlight ??= networkCountry()
    .then((code): DetectedCountry => (code ? { code, source: 'network' } : guessCountry()))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

const CACHE_KEY = 'xgame_country';

function rememberedCountry(): DetectedCountry | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(CACHE_KEY) ?? 'null') as DetectedCountry | null;
    return kept?.source === 'network' && isCountryCode(kept.code) ? kept : null;
  } catch {
    return null;
  }
}

/**
 * Calls `onResult` with the visitor's country: straight away if this tab found it earlier, then
 * again once it has been checked afresh (a VPN may have been switched on since). When the address
 * can't be looked up, the guess is used and the lookup is tried twice more. Returns a stop function.
 */
export function watchCountry(onResult: (detected: DetectedCountry) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const report = (detected: DetectedCountry) => {
    if (!stopped) onResult(detected);
  };

  const remembered = rememberedCountry();
  if (remembered) queueMicrotask(() => report(remembered));

  let attempt = 0;
  const check = () => {
    void detectCountry().then((detected) => {
      if (stopped) return;
      if (detected.source === 'network') {
        try {
          window.sessionStorage.setItem(CACHE_KEY, JSON.stringify(detected));
        } catch {}
        report(detected);
        return;
      }
      // Keep showing a location found earlier rather than a guess.
      if (!remembered) report(detected);
      attempt += 1;
      if (attempt < 3) timer = setTimeout(check, attempt * 5000);
    });
  };
  check();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
