'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMoney } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { QrCode } from '@/components/payments/qr-code';
import { postJson } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num } from '@/lib/money';
import { isUsdtNetwork, NETWORK_NAMES, shortHash, txLink, type UsdtNetwork } from '@/lib/usdt';

export type ChainTransfer = {
  network: UsdtNetwork;
  txid: string;
  amount: number | string;
  status: 'pending' | 'credited';
  /** below_min: waiting until the address has received the minimum; balance_check: being checked. */
  note: string | null;
  created_at: number;
  credited_at: number | null;
  amount_ghs: number | string | null;
};

type Reply = {
  ok: true;
  configured: boolean;
  networks?: string[];
  addresses?: Partial<Record<UsdtNetwork, string>> | null;
  min_usd?: number;
  fx?: number;
  transfers?: ChainTransfer[];
};

export type AutoCrypto = {
  /** loading: asking the server; ready: addresses known; off: not set up on the server; error: try again. */
  state: 'loading' | 'ready' | 'off' | 'error';
  networks: UsdtNetwork[];
  addresses: Partial<Record<UsdtNetwork, string>>;
  transfers: ChainTransfer[];
  minUsd: number | null;
  fx: number | null;
  /** When the server last looked for the player's transfers (epoch ms). */
  checkedAt: number | null;
  error: string;
  retry: () => void;
};

// While the deposit screen is open (and visible), the server is asked to look for the player's
// transfers every 15 seconds, for up to 30 minutes; the scheduled jobs keep watching after that.
const POLL_MS = 15_000;
const POLL_FOR_MS = 30 * 60_000;

/**
 * The player's own USDT deposit addresses and their recent USDT transfers. `onCredited` is
 * called for each transfer credited while the screen is open.
 */
export function useAutoCrypto(enabled: boolean, onCredited: (t: ChainTransfer) => void): AutoCrypto {
  const [reply, setReply] = useState<Omit<AutoCrypto, 'retry'>>({
    state: 'loading',
    networks: [],
    addresses: {},
    transfers: [],
    minUsd: null,
    fx: null,
    checkedAt: null,
    error: '',
  });
  const [attempt, setAttempt] = useState(0);
  const known = useRef<Map<string, string> | null>(null);
  const credited = useRef(onCredited);
  useEffect(() => {
    credited.current = onCredited;
  }, [onCredited]);

  const take = useCallback((data: Reply) => {
    const transfers = Array.isArray(data.transfers) ? data.transfers : [];
    // Say so once for each transfer that became credited since the screen opened.
    const before = known.current;
    if (before) {
      for (const t of transfers) {
        const key = `${t.network}:${t.txid}`;
        if (t.status === 'credited' && before.get(key) !== 'credited') credited.current(t);
      }
    }
    known.current = new Map(transfers.map((t) => [`${t.network}:${t.txid}`, t.status]));
    setReply((r) => ({
      state: data.configured ? 'ready' : 'off',
      networks: (data.networks ?? []).filter(isUsdtNetwork),
      addresses: data.addresses ? { ...r.addresses, ...data.addresses } : r.addresses,
      transfers,
      minUsd: typeof data.min_usd === 'number' ? data.min_usd : r.minUsd,
      fx: typeof data.fx === 'number' ? data.fx : r.fx,
      checkedAt: Date.now(),
      error: '',
    }));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const started = Date.now();
    known.current = null;

    const poll = async () => {
      if (!alive) return;
      if (document.visibilityState === 'visible') {
        try {
          const data = await postJson<Reply>('/api/crypto/deposit', { open: false });
          if (alive) take(data);
        } catch {
          // a missed look is fine: the next one, or the scheduled jobs, catch up
        }
      }
      if (alive && Date.now() - started < POLL_FOR_MS) timer = setTimeout(poll, POLL_MS);
    };

    postJson<Reply>('/api/crypto/deposit', { open: true }).then(
      (data) => {
        if (!alive) return;
        take(data);
        if (data.configured) timer = setTimeout(poll, POLL_MS);
      },
      (err: unknown) => {
        if (alive) setReply((r) => ({ ...r, state: 'error', error: friendlyMessage(err) }));
      },
    );
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, attempt, take]);

  const retry = useCallback(() => {
    setReply((r) => ({ ...r, state: 'loading', error: '' }));
    setAttempt((a) => a + 1);
  }, []);
  return { ...reply, retry };
}

const NOTE_TEXT: Record<string, string> = {
  below_min: 'Below the minimum: credited once your transfers to this address add up to it',
  balance_check: 'Being checked',
};

/** Where to send USDT on one network: the player's own address, and what happens next. */
export function AutoCryptoPanel({
  network,
  auto,
  minUsd,
  fx,
  copied,
  onCopy,
}: {
  network: UsdtNetwork;
  auto: AutoCrypto;
  minUsd: number;
  fx: number;
  copied: string;
  onCopy: (text: string, label: string) => void;
}) {
  const money = useMoney();
  const address = auto.addresses[network] ?? '';
  const mine = auto.transfers.filter((t) => t.network === network);
  const min = auto.minUsd ?? minUsd;
  const rate = auto.fx ?? fx;
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 5_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  const checked = auto.checkedAt && now ? Math.max(0, Math.round((now - auto.checkedAt) / 1000)) : null;

  if (!address) {
    return (
      <div className="bg-surface-container-lowest p-space-md flex flex-col items-center gap-space-sm shadow-inner text-center">
        <p className="font-body-sm text-body-sm text-on-surface-variant">Your {NETWORK_NAMES[network]} address could not be loaded.</p>
        <button type="button" onClick={auto.retry} className="font-label-md text-label-md text-primary font-bold">
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-space-md">
      <div className="bg-surface-container-lowest p-space-md flex flex-col items-center justify-center space-y-space-sm shadow-inner">
        <div className="w-40 h-40 bg-white p-1 rounded-xl flex items-center justify-center shadow-md">
          <QrCode value={address} className="w-full h-full" />
        </div>
        <div className="text-center">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider block">
            Your USDT address · {NETWORK_NAMES[network]}
          </span>
          <p className="font-label-md text-label-md text-on-surface font-mono break-all mt-1 px-4 text-center">{address}</p>
        </div>
        <button
          type="button"
          onClick={() => onCopy(address, 'address')}
          className="w-full py-3 rounded-full bg-secondary-container text-on-secondary-container font-label-lg text-label-lg flex items-center justify-center gap-2 active:scale-95 transition-all shadow-md"
        >
          <Icon name="content_copy" className="text-[18px]" />
          <span>{copied === 'address' ? 'Copied to Clipboard!' : 'Copy Address'}</span>
        </button>
      </div>

      <ul className="flex flex-col gap-space-xs font-body-sm text-body-sm text-on-surface-variant">
        <li className="flex items-start gap-2">
          <Icon name="warning" className="text-[18px] text-tertiary shrink-0" />
          <span>
            Send only <strong className="text-on-surface">USDT on {NETWORK_NAMES[network]}</strong>. Other coins, or USDT on another
            network, can&apos;t be recovered.
          </span>
        </li>
        <li className="flex items-start gap-2">
          <Icon name="bolt" className="text-[18px] text-primary shrink-0" />
          <span>
            Credited automatically once the network confirms it ({network === 'TRC20' ? 'about a minute' : 'a few seconds'}), at{' '}
            {money.format(rate)} per USDT. Minimum {formatMoney(min)} USDT; smaller transfers add up.
          </span>
        </li>
        <li className="flex items-start gap-2">
          <Icon name="verified_user" className="text-[18px] text-primary shrink-0" />
          <span>This address is yours alone. You can use it again for later deposits.</span>
        </li>
      </ul>

      <div className="flex items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md py-2.5" role="status" aria-live="polite">
        <span className="w-2 h-2 shrink-0 rounded-full bg-primary animate-pulse" />
        <span className="font-body-sm text-body-sm text-on-surface-variant">
          Watching for your transfer{checked !== null ? ` · checked ${checked < 5 ? 'just now' : `${checked}s ago`}` : '…'}
        </span>
      </div>

      {mine.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1">Your USDT transfers</span>
          {mine.map((t) => (
            <div key={`${t.txid}`} className="flex items-center justify-between gap-space-sm rounded-lg bg-surface-container-low px-space-md py-2">
              <div className="flex flex-col min-w-0">
                <span className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums">{formatMoney(num(t.amount))} USDT</span>
                <a
                  href={txLink(t.network, t.txid)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-body-sm text-body-sm text-secondary font-mono truncate underline decoration-white/20 underline-offset-2"
                >
                  {shortHash(t.txid, 8, 6)}
                </a>
                {t.status === 'pending' && t.note && NOTE_TEXT[t.note] && (
                  <span className="font-body-sm text-body-sm text-on-surface-variant">{NOTE_TEXT[t.note]}</span>
                )}
              </div>
              {t.status === 'credited' ? (
                <span className="shrink-0 px-2 py-0.5 rounded-full bg-primary/15 text-primary font-label-sm text-label-sm font-semibold flex items-center gap-1">
                  <Icon name="check_circle" className="text-[12px]" />
                  {t.amount_ghs !== null ? money.format(num(t.amount_ghs)) : 'Credited'}
                </span>
              ) : (
                <span className="shrink-0 px-2 py-0.5 rounded-full bg-surface-container-highest text-on-surface-variant font-label-sm text-label-sm font-semibold flex items-center gap-1">
                  <Icon name="hourglass_top" className="text-[12px]" />
                  Confirming
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
