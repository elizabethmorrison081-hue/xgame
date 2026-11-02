// Errors where the connection never opened, so the request was never sent and is safe to retry.
const NOT_SENT = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

function neverSent(error: unknown) {
  const cause = (error as { cause?: { code?: string; message?: string } } | null)?.cause;
  if (NOT_SENT.has(cause?.code ?? '')) return true;
  // Some platforms only put the code in the message, e.g. "connect ECONNREFUSED 1.2.3.4:443".
  const code = cause?.message?.match(/\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/)?.[1];
  return code !== undefined && NOT_SENT.has(code);
}

/**
 * fetch for server-side Supabase clients: retries up to twice when a connection to Supabase
 * couldn't be opened (flaky networks), never after a request may have reached the server.
 */
export const resilientFetch: typeof fetch = async (input, init) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      if (attempt >= 3 || !neverSent(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
};
