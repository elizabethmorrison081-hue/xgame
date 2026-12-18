import type { NextRequest } from 'next/server';
import { parseMomoSms } from '@/lib/momo-sms';
import { MIN_SECRET_LENGTH, envSecret, isMissingSchema, json, sameSecret } from '@/lib/server/http';
import { createAdminClient } from '@/utils/supabase/admin';

/**
 * Receives the SMS that arrive on the phones holding the MoMo merchant numbers, sent by an SMS
 * forwarder app on each phone. Every SMS about money is kept (Admin > SMS), and a payment that
 * fits an open deposit confirms it at once: the pay code and amount, the transaction id the
 * player gave and amount, or (cross-network) the sender's full name and amount.
 *
 * POST JSON, form data or plain text with the SMS sender and text. Field names from the common
 * forwarder apps are understood (from / sender, text / message / body, timestamp / sentStamp).
 * The forwarder must send the sender: an SMS without one is kept but never confirms a deposit.
 * Auth: the MOMO_WEBHOOK_SECRET value (32+ characters) in the X-Webhook-Secret header. Apps that
 * can't set headers may send ?secret= instead, unless MOMO_WEBHOOK_HEADER_ONLY=1 (a secret in the URL
 * ends up in request logs, so prefer the header).
 */
export async function POST(request: NextRequest) {
  const expected = envSecret('MOMO_WEBHOOK_SECRET');
  if (!expected) {
    console.error(`[momo/sms] MOMO_WEBHOOK_SECRET is not set or shorter than ${MIN_SECRET_LENGTH} characters`);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }
  const header = request.headers.get('x-webhook-secret')?.trim();
  const query = process.env.MOMO_WEBHOOK_HEADER_ONLY?.trim() === '1' ? '' : request.nextUrl.searchParams.get('secret')?.trim();
  if (!sameSecret(header || query || '', expected)) return json({ ok: false, reason: 'unauthorized' }, 401);

  const payload = await readPayload(request);
  if (!payload) return json({ ok: false, reason: 'invalid_request' }, 400);
  // No sender field: sent as null, so it is never a trusted sender (it is stored as 'unknown').
  const sender = pick(payload, ['from', 'sender', 'address', 'phone', 'number', 'originatingAddress', 'msisdn']);
  const body = pick(payload, ['body', 'message', 'text', 'msg', 'content', 'sms', 'messageBody']);
  if (!body || body.length > 5000) return json({ ok: false, reason: 'invalid_request' }, 400);

  const parsed = parseMomoSms(sender ?? '', body);
  // Only money messages are kept; anything else on the phone (personal texts, codes) is not.
  if (parsed.amount === null) return json({ ok: true, stored: false, reason: 'not_money' });

  let admin;
  try {
    admin = createAdminClient();
  } catch (error) {
    console.error(error);
    return json({ ok: false, reason: 'server_not_configured' }, 503);
  }
  const { data, error } = await admin.rpc('momo_sms_ingest', {
    p_sender: sender,
    p_body: body,
    p_received_at: timestampOf(payload),
    p_network: parsed.network,
    p_amount: parsed.amount,
    p_transaction_id: parsed.transactionId,
    p_sender_name: parsed.senderName,
    p_sender_phone: parsed.senderPhone,
    p_reference: parsed.reference,
    p_cross_network: parsed.crossNetwork,
    p_ignore: !parsed.incoming,
  });
  if (error) {
    if (isMissingSchema(error)) return json({ ok: false, reason: 'database_not_ready' }, 503);
    console.error('[momo/sms] momo_sms_ingest', error);
    return json({ ok: false, reason: 'server_error' }, 500);
  }
  return json({ ok: true, stored: true, ...(data as Record<string, unknown>), parsed });
}

type Payload = Record<string, unknown>;

/** The request body as fields, whatever form the forwarder app sends it in. */
async function readPayload(request: NextRequest): Promise<Payload | null> {
  const type = request.headers.get('content-type')?.toLowerCase() ?? '';
  try {
    if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
      const form = await request.formData();
      return Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '']));
    }
    const text = await request.text();
    if (text.length > 20_000) return null;
    if (type.includes('json') || /^\s*[{[]/.test(text)) {
      const value: unknown = JSON.parse(text);
      // Some apps wrap the message: { data: {...} } or [{...}].
      const first = Array.isArray(value) ? value[0] : value;
      if (!first || typeof first !== 'object') return null;
      const record = first as Payload;
      return record.data && typeof record.data === 'object' ? { ...record, ...(record.data as Payload) } : record;
    }
    return text.trim() ? { body: text } : null;
  } catch {
    return null;
  }
}

function pick(payload: Payload, keys: string[]) {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return null;
}

/** The phone's own timestamp (ms, seconds or ISO text), when the app sends one. */
function timestampOf(payload: Payload) {
  const raw = pick(payload, ['timestamp', 'receivedStamp', 'sentStamp', 'received_at', 'sent_at', 'time', 'date']);
  if (!raw) return null;
  const n = Number(raw);
  const date = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
