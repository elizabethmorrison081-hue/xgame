// Collects what the browser can tell about this device. The server turns these into two
// SHA-256 fingerprints (see src/lib/server/device-signals.ts): a full one for this browser on
// this device, and a hardware one that stays the same across browsers on the same device.

export type DeviceComponents = {
  v: 1;
  ua: string;
  uaData: {
    platform?: string;
    platformVersion?: string;
    model?: string;
    mobile?: boolean;
    architecture?: string;
    bitness?: string;
  } | null;
  platform: string;
  vendor: string;
  languages: string[];
  timezone: string;
  tzOffset: number;
  screen: { w: number; h: number; aw: number; ah: number; cd: number; dpr: number };
  cores: number | null;
  memory: number | null;
  touchPoints: number;
  canvas: string | null;
  webgl: { vendor: string; renderer: string; params: string; extensions: string; precision: string } | null;
  audio: string | null;
  fonts: string[];
  math: string;
  intl: string;
  media: string;
  webdriver: boolean;
  pdf: boolean;
};

/** Short non-cryptographic hash (cyrb53) to keep large values like canvas images small. */
export function shortHash(text: string) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

function drawCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#f60';
  ctx.fillRect(110, 2, 70, 22);
  ctx.fillStyle = '#069';
  ctx.font = '15px "Times New Roman", serif';
  ctx.fillText('Apex GH₵ \u{1F3B2} Ωπ✓ 1.2345', 2, 17);
  ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
  ctx.font = '18px Arial, sans-serif';
  ctx.fillText('Apex GH₵ \u{1F3B2} Ωπ✓ 1.2345', 4, 44);
  ctx.globalCompositeOperation = 'multiply';
  const gradient = ctx.createLinearGradient(0, 0, 240, 64);
  gradient.addColorStop(0, 'rgb(255, 0, 255)');
  gradient.addColorStop(1, 'rgb(0, 255, 255)');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(60, 40, 22, 0, Math.PI * 2, true);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(190, 44, 34, 14, Math.PI / 7, 0, Math.PI * 2);
  ctx.fill();
  return canvas.toDataURL();
}

/** Canvas rendering differs with GPU, drivers, fonts and anti-aliasing. 'noisy' = browser randomizes it. */
function canvasFingerprint(): string | null {
  try {
    const first = drawCanvas();
    if (!first) return null;
    const second = drawCanvas();
    return first === second ? shortHash(first) : 'noisy';
  } catch {
    return null;
  }
}

function webglFingerprint(): DeviceComponents['webgl'] {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return null;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = String(debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    const renderer = String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const params = [
      gl.MAX_TEXTURE_SIZE,
      gl.MAX_RENDERBUFFER_SIZE,
      gl.MAX_VIEWPORT_DIMS,
      gl.ALIASED_LINE_WIDTH_RANGE,
      gl.ALIASED_POINT_SIZE_RANGE,
      gl.MAX_VERTEX_ATTRIBS,
      gl.MAX_VARYING_VECTORS,
      gl.MAX_FRAGMENT_UNIFORM_VECTORS,
      gl.MAX_VERTEX_UNIFORM_VECTORS,
      gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS,
      gl.MAX_CUBE_MAP_TEXTURE_SIZE,
      gl.MAX_TEXTURE_IMAGE_UNITS,
      gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS,
    ]
      .map((p) => {
        const value = gl.getParameter(p);
        return value && typeof value === 'object' ? Array.from(value as ArrayLike<number>).join('x') : String(value);
      })
      .join('|');
    const extensions = shortHash((gl.getSupportedExtensions() ?? []).slice().sort().join(','));
    const precision = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]
      .flatMap((shader) =>
        [gl.HIGH_FLOAT, gl.MEDIUM_FLOAT, gl.LOW_FLOAT, gl.HIGH_INT].map((type) => {
          const f = gl.getShaderPrecisionFormat(shader, type);
          return f ? `${f.rangeMin},${f.rangeMax},${f.precision}` : '';
        }),
      )
      .join('|');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { vendor, renderer, params, extensions, precision };
  } catch {
    return null;
  }
}

/** The audio stack (DSP, compressor implementation) renders the same oscillator slightly differently per device. */
async function audioFingerprint(): Promise<string | null> {
  try {
    const AudioCtx =
      window.OfflineAudioContext ??
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx(1, 5000, 44100);
    const oscillator = ctx.createOscillator();
    oscillator.type = 'triangle';
    oscillator.frequency.value = 10000;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -50;
    compressor.knee.value = 40;
    compressor.ratio.value = 12;
    compressor.attack.value = 0;
    compressor.release.value = 0.25;
    oscillator.connect(compressor);
    compressor.connect(ctx.destination);
    oscillator.start(0);
    const rendered = new Promise<AudioBuffer>((resolve, reject) => {
      ctx.oncomplete = (event) => resolve(event.renderedBuffer);
      const result = ctx.startRendering() as Promise<AudioBuffer> | undefined;
      result?.then(resolve, reject);
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500));
    const buffer = await Promise.race([rendered, timeout]);
    if (!buffer) return null;
    const data = buffer.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < data.length; i++) sum += Math.abs(data[i]);
    return sum.toString();
  } catch {
    return null;
  }
}

const FONTS = [
  'Arial', 'Arial Black', 'Calibri', 'Cambria', 'Comic Sans MS', 'Consolas', 'Courier New', 'Ebrima', 'Gadugi',
  'Georgia', 'Helvetica', 'Helvetica Neue', 'Impact', 'Lucida Console', 'Lucida Grande', 'Malgun Gothic', 'Meiryo',
  'Microsoft YaHei', 'MS Gothic', 'Nirmala UI', 'Palatino', 'Segoe UI', 'SimSun', 'Tahoma', 'Times New Roman',
  'Trebuchet MS', 'Verdana', 'Roboto', 'Noto Sans', 'Droid Sans', 'Ubuntu', 'Cantarell', 'DejaVu Sans',
  'Liberation Sans', 'Menlo', 'Monaco', 'Gill Sans', 'Futura', 'Avenir', 'Optima', 'Baskerville', 'Didot',
  'American Typewriter', 'SamsungOne', 'Samsung Sans', 'MiSans', 'HarmonyOS Sans', 'OPPOSans', 'Source Han Sans',
];

/** Installed fonts, found by measuring text against the generic fallbacks. */
function detectFonts(): string[] {
  try {
    const span = document.createElement('span');
    span.style.cssText =
      'position:absolute;left:-9999px;top:-9999px;font-size:72px;visibility:hidden;white-space:nowrap;line-height:normal';
    span.textContent = 'mmmmmmmmmmlli1WQ@#';
    document.body.appendChild(span);
    const bases = ['monospace', 'sans-serif', 'serif'];
    const baseSizes = bases.map((base) => {
      span.style.fontFamily = base;
      return [span.offsetWidth, span.offsetHeight];
    });
    const found = FONTS.filter((font) =>
      bases.some((base, i) => {
        span.style.fontFamily = `'${font}', ${base}`;
        return span.offsetWidth !== baseSizes[i][0] || span.offsetHeight !== baseSizes[i][1];
      }),
    );
    span.remove();
    return found;
  } catch {
    return [];
  }
}

function mediaFeatures() {
  const q = (query: string) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };
  const gamut = q('(color-gamut: rec2020)') ? 'rec2020' : q('(color-gamut: p3)') ? 'p3' : q('(color-gamut: srgb)') ? 'srgb' : '';
  return [
    gamut,
    q('(dynamic-range: high)') ? 'hdr' : 'sdr',
    q('(pointer: coarse)') ? 'coarse' : q('(pointer: fine)') ? 'fine' : 'none',
    q('(hover: hover)') ? 'hover' : 'nohover',
  ].join('|');
}

function mathFingerprint() {
  return [
    Math.acos(0.123124234234234242),
    Math.acosh(1e308),
    Math.asinh(1),
    Math.atanh(0.5),
    Math.cbrt(100),
    Math.cosh(1),
    Math.expm1(1),
    Math.log1p(10),
    Math.sinh(1),
    Math.tan(-1e300),
    Math.tanh(1),
    Math.pow(Math.PI, -100),
  ].join(',');
}

async function clientHints(): Promise<DeviceComponents['uaData']> {
  type UAData = {
    mobile?: boolean;
    platform?: string;
    getHighEntropyValues?: (hints: string[]) => Promise<Record<string, unknown>>;
  };
  const data = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
  if (!data) return null;
  try {
    const values = (await data.getHighEntropyValues?.(['platform', 'platformVersion', 'model', 'architecture', 'bitness'])) ?? {};
    const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
    return {
      platform: text(values.platform) ?? data.platform,
      platformVersion: text(values.platformVersion),
      model: text(values.model),
      mobile: data.mobile,
      architecture: text(values.architecture),
      bitness: text(values.bitness),
    };
  } catch {
    return { platform: data.platform, mobile: data.mobile };
  }
}

export async function collectDeviceComponents(): Promise<DeviceComponents> {
  const [uaData, audio] = await Promise.all([clientHints(), audioFingerprint()]);
  let timezone = '';
  let intl = '';
  try {
    const dt = Intl.DateTimeFormat().resolvedOptions();
    timezone = dt.timeZone;
    intl = [dt.locale, dt.calendar, dt.numberingSystem, Intl.NumberFormat().resolvedOptions().locale].join('|');
  } catch {}
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    v: 1,
    ua: navigator.userAgent,
    uaData,
    platform: navigator.platform ?? '',
    vendor: navigator.vendor ?? '',
    languages: [...(navigator.languages ?? [navigator.language])].slice(0, 10),
    timezone,
    tzOffset: new Date().getTimezoneOffset(),
    screen: {
      w: screen.width,
      h: screen.height,
      aw: screen.availWidth,
      ah: screen.availHeight,
      cd: screen.colorDepth,
      dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
    },
    cores: navigator.hardwareConcurrency ?? null,
    memory: nav.deviceMemory ?? null,
    touchPoints: navigator.maxTouchPoints ?? 0,
    canvas: canvasFingerprint(),
    webgl: webglFingerprint(),
    audio,
    fonts: detectFonts(),
    math: mathFingerprint(),
    intl,
    media: mediaFeatures(),
    webdriver: Boolean(navigator.webdriver),
    pdf: Boolean((navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled),
  };
}
