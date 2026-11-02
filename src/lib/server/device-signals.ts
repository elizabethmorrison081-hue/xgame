import 'server-only';
import { createHash, randomUUID } from 'node:crypto';

/** httpOnly cookie that holds the device id the server issued to this browser. */
export const DEVICE_COOKIE = 'apex_did';
export const DEVICE_COOKIE_MAX_AGE = 400 * 24 * 60 * 60; // the most browsers allow

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export type DeviceSignals = {
  /** Device ids from the cookie, localStorage and IndexedDB; the first is the one to keep. */
  deviceIds: string[];
  /** SHA-256 of everything the browser exposes (this browser on this device), or null if too little. */
  fpFull: string | null;
  /** SHA-256 of the hardware alone (same for every browser on this device), or null. */
  fpHardware: string | null;
  ip: string | null;
  userAgent: string;
  /** What was hashed, kept with each sign-up/login for review. */
  components: Record<string, unknown>;
  automated: boolean;
};

/**
 * The visitor's IP. Hosts put it in different headers; set CLIENT_IP_HEADER to the one your
 * host controls (e.g. cf-connecting-ip behind Cloudflare). Defaults suit Vercel and most proxies.
 */
export function clientIp(headers: Headers): string | null {
  const custom = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  const candidates = custom ? [headers.get(custom)] : [headers.get('x-real-ip'), headers.get('x-forwarded-for')];
  for (const raw of candidates) {
    let ip = raw?.split(',')[0]?.trim();
    if (!ip) continue;
    ip = ip.replace(/^\[([^\]]+)\](:\d+)?$/, '$1').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');
    if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(':'));
    if (/^[0-9a-f:.]+$/i.test(ip)) return ip;
  }
  return null;
}

// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strs = (v: unknown, maxItems = 60) => (Array.isArray(v) ? v.slice(0, maxItems).map((s) => str(s, 60)).filter(Boolean) : []);

/** JSON with sorted keys, so the same values always hash the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Obj)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const sha256 = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');

function osFromUserAgent(ua: string) {
  const android = ua.match(/Android (\d+)/);
  if (android) return { os: 'android', version: android[1] };
  const ios = ua.match(/(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/);
  if (ios) return { os: 'ios', version: ios[1] };
  const windows = ua.match(/Windows NT ([\d.]+)/);
  if (windows) return { os: 'windows', version: windows[1] };
  if (/Mac OS X/.test(ua)) return { os: 'macos', version: '' };
  if (/CrOS/.test(ua)) return { os: 'chromeos', version: '' };
  if (/Linux/.test(ua)) return { os: 'linux', version: '' };
  return { os: 'other', version: '' };
}

function browserFamily(ua: string) {
  if (/SamsungBrowser\//.test(ua)) return 'samsung';
  if (/OPR\/|Opera/.test(ua)) return 'opera';
  if (/Edg(A|iOS)?\//.test(ua)) return 'edge';
  if (/UCBrowser\//.test(ua)) return 'uc';
  if (/MiuiBrowser\//.test(ua)) return 'miui';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

/**
 * Reads the device payload a page sent and the request headers, and works out the device
 * ids and fingerprints. Browser versions are left out on purpose so updates don't change them.
 */
export function readDeviceSignals(body: unknown, headers: Headers, cookieDeviceId?: string): DeviceSignals {
  const input = obj(body);
  const c = obj(input.components);
  const uaData = obj(c.uaData);
  const screen = obj(c.screen);
  const webgl = obj(c.webgl);
  const userAgent = (headers.get('user-agent') ?? '').slice(0, 512);
  const ua = userAgent || str(c.ua, 512);

  const fromUa = osFromUserAgent(ua);
  const model = str(uaData.model, 80);
  const platform = str(uaData.platform, 40) || str(c.platform, 40);
  // Chrome freezes the Android version in its user agent; client hints carry the real one.
  const osVersion = str(uaData.platformVersion, 20).split('.')[0] || fromUa.version;
  const w = num(screen.w) ?? 0;
  const h = num(screen.h) ?? 0;
  const dims = w && h ? [Math.min(w, h), Math.max(w, h)] : null;
  const canvas = str(c.canvas, 40);
  const renderer = str(webgl.renderer, 160);

  const hardware = {
    os: fromUa.os,
    osVersion,
    platform,
    model,
    screen: dims,
    dpr: num(screen.dpr),
    colorDepth: num(screen.cd),
    gpu: [str(webgl.vendor, 120), renderer],
    cores: num(c.cores),
    memory: num(c.memory),
    touch: num(c.touchPoints),
    timezone: str(c.timezone, 60),
  };

  const full = {
    ...hardware,
    browser: browserFamily(ua),
    vendor: str(c.vendor, 60),
    languages: strs(c.languages, 10),
    canvas: canvas === 'noisy' ? null : canvas,
    webgl: [str(webgl.params, 300), str(webgl.extensions, 40), str(webgl.precision, 300)],
    audio: str(c.audio, 40),
    fonts: strs(c.fonts, 80),
    math: str(c.math, 400),
    intl: str(c.intl, 120),
    media: str(c.media, 80),
    pdf: Boolean(c.pdf),
  };

  // Too little to tell devices apart (e.g. a script posting nothing): no fingerprint.
  const enoughForFull = Boolean(dims && hardware.timezone && (full.canvas || renderer));
  const enoughForHardware = Boolean(dims && (renderer || model));

  const clientIds = Array.isArray(input.deviceIds) ? input.deviceIds : [];
  const deviceIds = [...new Set([cookieDeviceId, ...clientIds].filter(isUuid).map((id) => id.toLowerCase()))].slice(0, 4);
  if (deviceIds.length === 0) deviceIds.push(randomUUID());

  return {
    deviceIds,
    fpFull: enoughForFull ? sha256(full) : null,
    fpHardware: enoughForHardware ? sha256(hardware) : null,
    ip: clientIp(headers),
    userAgent,
    components: { ...full, screen: dims, avail: [num(screen.aw), num(screen.ah)], webdriver: Boolean(c.webdriver) },
    automated: Boolean(c.webdriver),
  };
}

export function deviceCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: DEVICE_COOKIE_MAX_AGE,
  };
}
