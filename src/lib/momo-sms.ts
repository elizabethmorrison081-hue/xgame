// Reads the SMS that MTN MoMo, Telecel Cash and AT Money send when the merchant number
// receives money, as forwarded to /api/momo/sms. The database matches what's found here
// against open deposits (pay code, transaction id, or name for cross-network transfers), so
// this only needs to pull out the facts; anything it can't read stays in the SMS log.
//
// Formats seen (the platform's pay code can sit in the reference or anywhere in the text):
//   MTN      "Payment received for GHS 50.00 from KWAME MENSAH Current Balance: GHS 1,050.00 .
//             Available Balance: GHS 1,050.00. Reference: KX472. Transaction ID: 41234567890. ..."
//   Telecel  "0000011841337627 Confirmed. You have received GHS30.20 from 233201112233 - AKUA DONKOR
//             on 2026-01-23 at 20:16:20. Your Telecel Cash balance is GHS154.30. Reference: KX472."
//   Telecel, from another network:
//            "0000011980473267 Confirmed. You have received GHS50.00 from MTN MOBILE MONEY with
//             transaction reference: Transfer From: 233531112244-KWAKU MENSAH BOAKYE on 2026-02-05
//             at 21:28:33. Your Telecel Cash balance is GHS1,007.89. Ref: 1"
//   AT       "You have received GHS 50.00 from KOFI ASANTE (0271234567). Ref: KX472. Trans ID:
//             AT2611030001. Your new AT Money balance is GHS 80.00."

export type MomoNetwork = 'mtn' | 'telecel' | 'at';

export type ParsedMomoSms = {
  /** Money came in (not a payment the phone made, a withdrawal or a balance notice). */
  incoming: boolean;
  /** The phone that received it, from the sender id or the text; null if unclear. */
  network: MomoNetwork | null;
  amount: number | null;
  transactionId: string | null;
  senderName: string | null;
  /** Sender's number in local form (0XXXXXXXXX). */
  senderPhone: string | null;
  /** What the payer typed as the reference (same-network transfers). */
  reference: string | null;
  /** Sent from another network (no reference of ours travels with these). */
  crossNetwork: boolean;
};

const MONEY = String.raw`(?:GHS|GH₵|GH¢|GHC|¢)\s?([\d,]+(?:\.\d{1,2})?)`;
const PHONE = String.raw`(\+?233\d{9}|0\d{9})`;
const NAME = String.raw`([A-Z][A-Z .'-]*[A-Z])`;
const NETWORK_NAMES = /^(MTN( MOBILE MONEY| MOMO)?|AIRTEL ?-?TIGO( MONEY)?|AT MONEY|TELECEL( CASH)?|VODAFONE( CASH)?)$/i;

const toNumber = (text: string | undefined) => {
  const value = text ? Number(text.replace(/,/g, '')) : NaN;
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
};

const localPhone = (text: string | undefined) => {
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (/^233\d{9}$/.test(digits)) return `0${digits.slice(3)}`;
  return /^0\d{9}$/.test(digits) ? digits : null;
};

const cleanName = (text: string | undefined) => {
  const name = text?.replace(/\s+/g, ' ').trim().toUpperCase();
  return name && name.length >= 3 && !NETWORK_NAMES.test(name) ? name : null;
};

function networkOf(sender: string, body: string): MomoNetwork | null {
  const id = sender.toLowerCase();
  if (/mobile ?money|mtn/.test(id)) return 'mtn';
  if (/t-?cash|telecel|vodafone/.test(id)) return 'telecel';
  if (/airtel|tigo|at ?money|^at$/.test(id)) return 'at';
  if (/telecel cash balance|vodafone cash balance/i.test(body)) return 'telecel';
  if (/at money balance|airteltigo money balance/i.test(body)) return 'at';
  if (/^payment received for/i.test(body) || /current balance:.*available balance:/i.test(body)) return 'mtn';
  return null;
}

function senderOf(body: string): { name: string | null; phone: string | null } {
  const patterns: RegExp[] = [
    // Telecel cross-network: "Transfer From: 233531112244-KWAKU MENSAH BOAKYE on 2026-..."
    new RegExp(String.raw`Transfer\s+From:\s*${PHONE}\s*[-–]\s*${NAME}\s+on\s+\d`, 'i'),
    // Telecel: "from 233201112233 - AKUA DONKOR on 2026-..."
    new RegExp(String.raw`\bfrom\s+${PHONE}\s*[-–]\s*${NAME}\s+on\s+\d`, 'i'),
  ];
  for (const pattern of patterns) {
    const m = body.match(pattern);
    if (m) return { phone: localPhone(m[1]), name: cleanName(m[2]) };
  }
  // MTN / AT: "from KWAME MENSAH Current Balance", "from KOFI ASANTE (0271234567).",
  // "from 0244123456 KWAME MENSAH. Ref ..."
  const m = body.match(
    new RegExp(
      String.raw`\bfrom\s+(?:${PHONE}\s+)?${NAME}\s*(?:\(\s*${PHONE}\s*\))?(?=\s*(?:[.,]|Current|Available|Ref|Reference|Transaction|Trans|on\s+\d|with|Your|$))`,
      'i',
    ),
  );
  if (m) return { phone: localPhone(m[1] ?? m[3]), name: cleanName(m[2]) };
  return { name: null, phone: null };
}

export function parseMomoSms(sender: string, text: string): ParsedMomoSms {
  const body = text.replace(/\s+/g, ' ').trim();
  const outgoing = /\b(you have (sent|paid|withdrawn|transferred)|payment (made|sent) (for|to)|sent to|transfer to|withdrawal of|debited)\b/i.test(body);
  // Airtime, bundles and data aren't money: a notice about them never pays a deposit.
  const notMoney = /\b(airtime|bundle|data)\b/i.test(body);
  const incoming =
    !outgoing && !notMoney && /\b(received|credited|cash ?in|payment received|deposit (of|received))\b/i.test(body);

  const amount =
    toNumber(body.match(new RegExp(String.raw`(?:received|credited(?: with)?|cash ?in(?: of)?)\s*(?:for|of)?\s*${MONEY}`, 'i'))?.[1]) ??
    toNumber(body.match(new RegExp(MONEY, 'i'))?.[1]);

  const transactionId =
    body.match(/^(0{4}\d{12})\b/)?.[1] ??
    body
      .match(/(?:Financial\s+)?(?:Transaction|Trans|Txn)\.?\s*(?:ID|Id|No\.?)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9.\-]{4,39})/i)?.[1]
      ?.replace(/[.\-]+$/, '') ??
    null;

  const crossNetwork =
    /Transfer\s+From:/i.test(body) ||
    /\bfrom\s+(MTN(\s+MOBILE\s+MONEY|\s+MOMO)?|AIRTEL\s?-?TIGO(\s+MONEY)?|AT\s+MONEY|TELECEL(\s+CASH)?|VODAFONE(\s+CASH)?)\b/i.test(body) ||
    /\b(interop|GHIPSS|cross[- ]?network)\b/i.test(body);

  // Cross-network SMS carry no reference from the payer: their "transaction reference:" is the
  // transfer route and the trailing "Ref:" is the receiving network's own.
  const reference = crossNetwork
    ? null
    : (body.match(/(?<!transaction\s)\bReference\s*[:\-]\s*([^\s.,;]+)/i)?.[1] ??
      body.match(/\bRef\s*[:\-]\s*([^\s.,;]+)/i)?.[1] ??
      null);

  const { name, phone } = senderOf(body);
  return {
    incoming,
    network: networkOf(sender, body),
    amount,
    transactionId,
    senderName: name,
    senderPhone: phone,
    reference,
    crossNetwork,
  };
}
