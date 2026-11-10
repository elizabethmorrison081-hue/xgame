// What players see money in: their own country's currency. The ledger, and every amount sent to
// the server, stays in cedis (GHS). A player elsewhere sees the USDT value of their cedis (at the
// platform's own rate, fx_ghs_per_usd) in their currency at today's exchange rate. Ghana sees
// cedis, as before.

// ISO 3166 country -> ISO 4217 currency (where several circulate, the one people price things in).
const PAIRS =
  'AC:SHP AD:EUR AE:AED AF:AFN AG:XCD AI:XCD AL:ALL AM:AMD AO:AOA AQ:USD AR:ARS AS:USD AT:EUR AU:AUD AW:AWG AX:EUR ' +
  'AZ:AZN BA:BAM BB:BBD BD:BDT BE:EUR BF:XOF BG:EUR BH:BHD BI:BIF BJ:XOF BL:EUR BM:BMD BN:BND BO:BOB BQ:USD BR:BRL ' +
  'BS:BSD BT:BTN BV:NOK BW:BWP BY:BYN BZ:BZD CA:CAD CC:AUD CD:CDF CF:XAF CG:XAF CH:CHF CI:XOF CK:NZD CL:CLP CM:XAF ' +
  'CN:CNY CO:COP CR:CRC CU:CUP CV:CVE CW:XCG CX:AUD CY:EUR CZ:CZK DE:EUR DJ:DJF DK:DKK DM:XCD DO:DOP DZ:DZD EC:USD ' +
  'EE:EUR EG:EGP EH:MAD ER:ERN ES:EUR ET:ETB FI:EUR FJ:FJD FK:FKP FM:USD FO:DKK FR:EUR GA:XAF GB:GBP GD:XCD GE:GEL ' +
  'GF:EUR GG:GBP GH:GHS GI:GIP GL:DKK GM:GMD GN:GNF GP:EUR GQ:XAF GR:EUR GS:GBP GT:GTQ GU:USD GW:XOF GY:GYD HK:HKD ' +
  'HM:AUD HN:HNL HR:EUR HT:HTG HU:HUF ID:IDR IE:EUR IL:ILS IM:GBP IN:INR IO:USD IQ:IQD IR:IRR IS:ISK IT:EUR JE:GBP ' +
  'JM:JMD JO:JOD JP:JPY KE:KES KG:KGS KH:KHR KI:AUD KM:KMF KN:XCD KP:KPW KR:KRW KW:KWD KY:KYD KZ:KZT LA:LAK LB:LBP ' +
  'LC:XCD LI:CHF LK:LKR LR:LRD LS:LSL LT:EUR LU:EUR LV:EUR LY:LYD MA:MAD MC:EUR MD:MDL ME:EUR MF:EUR MG:MGA MH:USD ' +
  'MK:MKD ML:XOF MM:MMK MN:MNT MO:MOP MP:USD MQ:EUR MR:MRU MS:XCD MT:EUR MU:MUR MV:MVR MW:MWK MX:MXN MY:MYR MZ:MZN ' +
  'NA:NAD NC:XPF NE:XOF NF:AUD NG:NGN NI:NIO NL:EUR NO:NOK NP:NPR NR:AUD NU:NZD NZ:NZD OM:OMR PA:USD PE:PEN PF:XPF ' +
  'PG:PGK PH:PHP PK:PKR PL:PLN PM:EUR PN:NZD PR:USD PS:ILS PT:EUR PW:USD PY:PYG QA:QAR RE:EUR RO:RON RS:RSD RU:RUB ' +
  'RW:RWF SA:SAR SB:SBD SC:SCR SD:SDG SE:SEK SG:SGD SH:SHP SI:EUR SJ:NOK SK:EUR SL:SLE SM:EUR SN:XOF SO:SOS SR:SRD ' +
  'SS:SSP ST:STN SV:USD SX:XCG SY:SYP SZ:SZL TA:GBP TC:USD TD:XAF TF:EUR TG:XOF TH:THB TJ:TJS TK:NZD TL:USD TM:TMT ' +
  'TN:TND TO:TOP TR:TRY TT:TTD TV:AUD TW:TWD TZ:TZS UA:UAH UG:UGX UM:USD US:USD UY:UYU UZ:UZS VA:EUR VC:XCD VE:VES ' +
  'VG:USD VI:USD VN:VND VU:VUV WF:XPF WS:WST XK:EUR YE:YER YT:EUR ZA:ZAR ZM:ZMW ZW:USD';
const COUNTRY_CURRENCY: Record<string, string> = Object.fromEntries(PAIRS.split(' ').map((pair) => pair.split(':')));

/** The currency a player in `country` sees (US dollars when the country is unknown). */
export function currencyOf(country: string | null | undefined) {
  return (country && COUNTRY_CURRENCY[country.toUpperCase()]) || 'USD';
}

/** Units of each currency (upper-case code) per US dollar. */
export type Rates = Record<string, number>;

export type Money = {
  /** The currency shown, e.g. 'NGN' ('USD' until today's rate is in, for a currency without one). */
  code: string;
  /** Its sign, e.g. '₦' (the code where there is no short one). */
  symbol: string;
  decimals: number;
  /** Units shown per cedi. */
  rate: number;
  /** Not cedis. */
  local: boolean;
  /** Cedis -> the currency shown. */
  of: (ghs: number) => number;
  /** "16,000" */
  number: (ghs: number) => string;
  /** "16,000 NGN" */
  format: (ghs: number) => string;
  /** "16,000", without decimals. */
  whole: (ghs: number) => string;
  /** An amount typed in the currency shown -> cedis, to the pesewa. */
  toGhs: (local: number) => number;
  /** A round amount in the currency shown, near `ghs` cedis and not below it (for quick-pick buttons). */
  nice: (ghs: number) => number;
};

function symbolOf(code: string) {
  try {
    const parts = new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value ?? code;
  } catch {
    return code;
  }
}

/** 1, 2, 2.5 or 5 times a power of ten, at least `value`. */
function niceUp(value: number) {
  if (!(value > 0)) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value - 1e-9) return step * power;
  return 10 * power;
}

/**
 * Money shown in `code`: cedis as they are, any other currency as the USDT value of the cedis
 * (at `fxGhsPerUsd`) at `rates`. Without a rate for it yet, US dollars: the USDT value itself.
 */
export function makeMoney(code: string, fxGhsPerUsd: number, rates: Rates | null): Money {
  let shown = 'GHS';
  let rate = 1;
  if (code !== 'GHS' && fxGhsPerUsd > 0) {
    const perUsd = code === 'USD' ? 1 : rates?.[code];
    shown = perUsd && perUsd > 0 ? code : 'USD';
    rate = (perUsd && perUsd > 0 ? perUsd : 1) / fxGhsPerUsd;
  }
  // Small units (naira, shillings, francs): whole numbers. Cedis, dollars, euros: two decimals.
  const decimals = shown === 'GHS' ? 2 : rate >= 5 ? 0 : 2;
  const fixed = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const of = (ghs: number) => ghs * rate;
  return {
    code: shown,
    symbol: symbolOf(shown),
    decimals,
    rate,
    local: shown !== 'GHS',
    of,
    number: (ghs) => fixed.format(of(ghs)),
    format: (ghs) => `${fixed.format(of(ghs))} ${shown}`,
    whole: (ghs) => whole.format(Math.floor(of(ghs))),
    toGhs: (local) => Math.round((local / rate) * 100) / 100,
    nice: (ghs) => (shown === 'GHS' ? ghs : niceUp(of(ghs))),
  };
}

// --- today's exchange rates -----------------------------------------------------------------
// Free, keyless, daily; read in the browser and kept for 12 hours.
const SOURCES: { url: string; field: string }[] = [
  { url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json', field: 'usd' },
  { url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json', field: 'usd' },
  { url: 'https://open.er-api.com/v6/latest/USD', field: 'rates' },
];
const CACHE_KEY = 'xgame:rates';
const MAX_AGE = 12 * 3600_000;

function clean(raw: unknown): Rates | null {
  if (!raw || typeof raw !== 'object') return null;
  const rates: Rates = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (/^[a-z]{3}$/i.test(key) && typeof value === 'number' && value > 0 && Number.isFinite(value)) rates[key.toUpperCase()] = value;
  }
  // A sane list: dollars at 1 and plenty of currencies.
  return Math.abs((rates.USD ?? 0) - 1) < 1e-6 && Object.keys(rates).length >= 50 ? rates : null;
}

function readCache(): { at: number; rates: Rates } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { at?: unknown; rates?: unknown } | null;
    const rates = clean(saved?.rates);
    return rates && typeof saved?.at === 'number' ? { at: saved.at, rates } : null;
  } catch {
    return null;
  }
}

/** The rates saved on this device, however old (null on the server or when there are none). */
export const savedRates = () => readCache()?.rates ?? null;

/** Today's rates, fetched again when the saved ones are over 12 hours old; null if none can be had. */
export async function freshRates(): Promise<Rates | null> {
  const saved = readCache();
  if (saved && Date.now() - saved.at < MAX_AGE) return saved.rates;
  for (const source of SOURCES) {
    try {
      const res = await fetch(source.url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const rates = clean(((await res.json()) as Record<string, unknown>)[source.field]);
      if (!rates) continue;
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), rates }));
      } catch {
        // private mode: fine, fetched again next time
      }
      return rates;
    } catch {
      // try the next one
    }
  }
  return saved?.rates ?? null;
}
