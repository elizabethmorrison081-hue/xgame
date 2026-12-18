// The settings screens' checks, with the same limits as the database's setting_valid() and the
// admin functions, so the admin sees what is wrong before saving. Plain functions, no React.

/** A typed number, or NaN when empty (the server refuses it, so nothing half-typed is saved). */
export const parse = (t: string) => (t.trim() === '' ? NaN : Number(t));
/** A setting's number, or `fallback` when it is missing or not a number. */
export const numOr = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
/** Length the way the database counts it (characters, not UTF-16 units). */
export const chars = (t: string) => [...t].length;

/** JSON with object keys sorted, to compare values whatever order the database returns. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  // NaN and Infinity are not JSON: keep them apart from null.
  if (typeof v === 'number' && !Number.isFinite(v)) return `"#${String(v)}"`;
  return JSON.stringify(v ?? null);
}

/** '' when `t` is a whole number from `min` to `max`, else what is wrong with it. */
export function checkInt(t: string, min: number, max: number, name: string) {
  const n = parse(t);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return `${name}: enter a whole number.`;
  if (n < min || n > max) return `${name}: from ${min} to ${max}.`;
  return '';
}

/** '' when `t` is a number from `min` (or above it, when `minExclusive`) to `max` (no top limit when undefined). */
export function checkNum(t: string, min: number, max: number | undefined, name: string, minExclusive = false) {
  const n = parse(t);
  if (!Number.isFinite(n)) return `${name}: enter a number.`;
  if (minExclusive ? n <= min : n < min) return `${name}: ${minExclusive ? 'more than' : 'at least'} ${min}.`;
  if (max !== undefined && n > max) return `${name}: at most ${max}.`;
  return '';
}

/** The first problem in the list, or ''. */
export const firstProblem = (...problems: string[]) => problems.find(Boolean) ?? '';

// ---- App & content ------------------------------------------------------------------------------

/** '' or a path in the app (/games/aviator) or an https:// link: the server's rule for announcement.link. */
export function linkProblem(link: string) {
  if (link === '') return '';
  if (chars(link) > 300) return 'Link: 300 characters at most.';
  if (APP_PATH.test(link)) return '';
  if (/^https:\/\/\S{1,292}$/.test(link)) return '';
  return 'Link: a page of the app starting with / (like /deposit) or a full https:// address.';
}

/** A page of the app: /deposit, /games/aviator?x=1 (never //host). */
const APP_PATH = /^\/([A-Za-z0-9_?=&.%-][A-Za-z0-9/_?=&.%-]*)?$/;

export type ContactsForm = { whatsapp: string; telegram: string; live_chat_url: string };

/** What is wrong with the support contacts ('' when fine). */
export function contactsProblem(f: ContactsForm) {
  const w = f.whatsapp.trim();
  const t = f.telegram.trim();
  const c = f.live_chat_url.trim();
  if (w && !/^\+?[0-9 ]{7,20}$/.test(w)) return 'WhatsApp: digits only (spaces and a leading + are fine), 7 to 20 long.';
  // Invite links (t.me/+AbC-dEf) can hold '-'.
  if (t && !/^@?[A-Za-z0-9_]{4,32}$/.test(t) && !/^(https?:\/\/)?(www\.)?t\.me\/[A-Za-z0-9_/+-]{1,100}$/.test(t)) {
    return 'Telegram: a username like @xgame_support or a t.me link.';
  }
  if (c && (!/^https:\/\/\S+$/.test(c) || chars(c) > 200)) return 'Live chat: a full https:// address, 200 characters at most.';
  return '';
}

export type FaqItem = { q: string; a: string };
export const FAQ_MAX_ITEMS = 30;
export const FAQ_MAX_Q = 160;
export const FAQ_MAX_A = 1000;

/** What is wrong with the FAQ items ('' when fine). */
export function faqProblem(items: FaqItem[]) {
  if (items.length > FAQ_MAX_ITEMS) return `At most ${FAQ_MAX_ITEMS} questions.`;
  for (const [i, item] of items.entries()) {
    const q = item.q.trim();
    const a = item.a.trim();
    if (!q || !a) return `Question ${i + 1}: write both the question and the answer.`;
    if (chars(q) > FAQ_MAX_Q) return `Question ${i + 1}: the question is longer than ${FAQ_MAX_Q} characters.`;
    if (chars(a) > FAQ_MAX_A) return `Question ${i + 1}: the answer is longer than ${FAQ_MAX_A} characters.`;
  }
  return '';
}

// ---- Deposits -----------------------------------------------------------------------------------

/** 0XXXXXXXXX from whatever was typed (spaces, +233). */
export function localNumber(t: string) {
  const d = t.replace(/\D/g, '');
  return d.startsWith('233') && d.length === 12 ? `0${d.slice(3)}` : d;
}

export const SENDERS_MAX = 30;

/** A phone number as an SMS sender: never trusted, anyone can send an SMS from one. */
export const isPhoneSender = (sender: string) => /^[+]?[0-9 ]+$/.test(sender.trim());

/** 'unknown' is what an SMS shows when the forwarder app didn't send who it came from. */
export const isUnknownSender = (sender: string) => sender.trim().toLowerCase() === 'unknown';

/** Why `name` can't be added to the trusted SMS senders ('' when it can). */
export function senderProblem(name: string, list: string[]) {
  const t = name.trim();
  if (chars(t) < 2 || chars(t) > 30) return 'A sender name is 2 to 30 characters.';
  // The server never trusts a phone number: anyone can send an SMS from one.
  if (isPhoneSender(t)) return 'Phone numbers are never trusted: anyone can send from one.';
  if (isUnknownSender(t)) return '“unknown” is what an SMS without a sender shows, so it can never be trusted.';
  if (list.some((s) => s.toLowerCase() === t.toLowerCase())) return 'Already in the list.';
  if (list.length >= SENDERS_MAX) return `At most ${SENDERS_MAX} senders.`;
  return '';
}

/** Whether `sender` is on the trusted list the way the server checks it (trimmed, any capitals). */
export function senderTrusted(list: unknown, sender: string) {
  const t = sender.trim().toLowerCase();
  if (!Array.isArray(list) || t === '' || isPhoneSender(t) || isUnknownSender(t)) return false;
  return list.some((s) => typeof s === 'string' && s.trim().toLowerCase() === t);
}

// ---- Crypto -------------------------------------------------------------------------------------

/** The scheduler secret's rule, the same as the server's (/api/crypto/tick needs 32 or more). */
export const CRON_SECRET_MIN = 32;

/** What is wrong with a typed scheduler secret ('' when it can be saved). */
export function cronSecretProblem(secret: string) {
  const t = secret.trim();
  if (!/^[A-Za-z0-9_-]*$/.test(t)) return 'Use only letters, digits, - and _.';
  if (t.length < CRON_SECRET_MIN) return `At least ${CRON_SECRET_MIN} characters (${t.length} now).`;
  if (t.length > 128) return '128 characters at most.';
  return '';
}

// ---- Daily tasks --------------------------------------------------------------------------------

export type TaskDraft = {
  id: string | null;
  title: string;
  detail: string;
  icon: string;
  reward: string;
  goal: string;
  metric: string;
  href: string;
  available: boolean;
  active: boolean;
  sort: string;
};

/** What is wrong with a task ('' when fine). Empty `metrics` / `icons` lists are not checked. */
export function taskProblem(d: TaskDraft, metrics: string[], icons: string[]) {
  const title = chars(d.title.trim());
  if (title < 2 || title > 60) return 'Title: 2 to 60 characters.';
  if (chars(d.detail.trim()) > 120) return 'Details: 120 characters at most.';
  return firstProblem(
    checkNum(d.reward, 0, 1000, 'Reward', true),
    checkInt(d.goal, 1, 1000, 'Goal'),
    metrics.length > 0 && !metrics.includes(d.metric) ? 'Choose what players must do.' : '',
    icons.length > 0 && !icons.includes(d.icon) ? 'Choose an icon.' : '',
    checkInt(d.sort, -1000, 100000, 'Order'),
    d.href.trim() && (!APP_PATH.test(d.href.trim()) || chars(d.href.trim()) > 200) ? 'Link: a page of the app starting with /, like /games/aviator.' : '',
  );
}

// ---- Promo codes --------------------------------------------------------------------------------

export type PromoDraft = { code: string; reward: string; max: string; starts: string; expires: string; active: boolean };

/** What is wrong with a promo code ('' when fine). Dates are yyyy-mm-dd. */
export function promoProblem(d: PromoDraft) {
  const code = d.code.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return 'Code: 3 to 32 letters, digits, - or _.';
  const reward = parse(d.reward);
  if (!Number.isFinite(reward) || reward <= 0 || reward > 100000) return 'Reward: more than 0, up to 100000 GHS.';
  if (d.max.trim() !== '') {
    const max = Number(d.max);
    if (!Number.isInteger(max) || max <= 0) return 'Max uses: a whole number above 0, or empty for unlimited.';
  }
  if (d.starts && d.expires && d.starts > d.expires) return 'The start date is after the end date.';
  return '';
}
