'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useApp, useMoney } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { NetworkLogo } from '@/components/payments/network-logo';
import { QrCode } from '@/components/payments/qr-code';
import { StatusPill } from '@/components/payments/status-pill';
import { useOwnRows } from '@/components/payments/use-own-rows';
import { rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { countryName, flagEmoji } from '@/lib/phone';
import { isUsdtNetwork } from '@/lib/usdt';
import { AutoCryptoPanel, useAutoCrypto, type ChainTransfer } from './auto-crypto';

type Mode = 'gh' | 'intl';
type Method = 'mtn' | 'telecel' | 'at';
type Network = 'TRC20' | 'BEP20' | 'ERC20' | 'BTC';

type Deposit = {
  id: string;
  reference: string;
  /** Short code the player types in the MoMo reference, e.g. KX472. */
  pay_code: string | null;
  method: Method | 'crypto';
  network: Network | null;
  amount: number;
  usd_amount: number | null;
  payer_phone: string | null;
  payer_name: string | null;
  pay_to: string | null;
  /** The name on the account paid to (set by the admin). */
  pay_to_name?: string | null;
  tx_reference: string | null;
  status: 'awaiting_payment' | 'pending' | 'completed' | 'rejected' | 'cancelled';
  confirmed_via: 'sms' | 'admin' | 'chain' | null;
  admin_note: string | null;
  created_at: string;
};

/**
 * What a transaction id looks like on each network (from the payer's confirmation SMS). The server
 * takes 6 to 40 letters, digits, dots or dashes with at least 6 digits in a row.
 */
const TX_FORMATS: Record<Method, { test: RegExp; hint: string; example: string }> = {
  mtn: { test: /^\d{8,14}$/, hint: 'MTN transaction IDs are 11 digits.', example: 'e.g. 41234567890' },
  telecel: { test: /^\d{12,20}$/, hint: 'Telecel transaction IDs are 16 digits and start with 0000.', example: 'e.g. 0000011841337627' },
  at: {
    test: /^(?=.*\d{6})[A-Za-z0-9.-]{6,40}$/,
    hint: 'Enter the transaction ID exactly as it appears in the SMS (it has at least 6 digits in a row).',
    example: 'e.g. AT2611030001',
  },
};

const NETWORKS: Record<Network, { label: string; asset: string }> = {
  TRC20: { label: 'TRON (TRC-20) - Lowest Fee', asset: 'USDT' },
  BEP20: { label: 'BNB Smart Chain (BEP-20)', asset: 'USDT' },
  ERC20: { label: 'Ethereum (ERC-20)', asset: 'USDT' },
  BTC: { label: 'Bitcoin Native Network', asset: 'BTC' },
};

const CHECK_GREEN = { badge: 'w-4 h-4 rounded-full bg-primary items-center justify-center text-on-primary flex', icon: 'text-[12px] font-bold' };

const METHODS: { id: Method; name: string }[] = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
];
const methodName = (m: string) => METHODS.find((x) => x.id === m)?.name ?? 'Mobile Money';

/** The network of a Ghana MoMo number from its prefix (024, 020, 027, ...), or null. */
function networkOf(phone: string | null | undefined): Method | null {
  const d = (phone ?? '').replace(/\D/g, '');
  const local = d.startsWith('233') ? `0${d.slice(3)}` : d.startsWith('0') ? d : `0${d}`;
  const prefix = local.slice(0, 3);
  if (['024', '025', '053', '054', '055', '059'].includes(prefix)) return 'mtn';
  if (['020', '050'].includes(prefix)) return 'telecel';
  if (['026', '027', '056', '057'].includes(prefix)) return 'at';
  return null;
}

const QUICK_AMOUNTS = [50, 100, 250, 500, 1000];
/** How often to look at a waiting deposit, besides the live updates. */
const WAITING_POLL_MS = 20_000;

const MODE_ACTIVE =
  'flex-1 py-2 px-3 rounded-full font-label-md text-label-md flex items-center justify-center gap-1.5 transition-all duration-200 bg-secondary-container text-on-secondary-container shadow-md';
const MODE_IDLE =
  'flex-1 py-2 px-3 rounded-full font-label-md text-label-md flex items-center justify-center gap-1.5 transition-all duration-200 text-on-surface-variant hover:text-on-surface';
const GATEWAY_SELECTED =
  'cursor-pointer bg-surface-container-high p-space-md flex flex-col justify-between h-28 relative overflow-hidden transition-all shadow-md';
const GATEWAY_IDLE =
  'cursor-pointer bg-surface-container p-space-md flex flex-col justify-between h-28 relative overflow-hidden transition-all opacity-80 hover:opacity-100 shadow-sm';
const GATEWAY_OFF = 'bg-surface-container p-space-md flex flex-col justify-between h-28 relative overflow-hidden opacity-40 cursor-not-allowed';
const AMOUNT_SELECTED =
  'py-2 rounded-full font-label-md text-label-md bg-secondary-container text-on-secondary-container active:scale-95 transition-all text-center shadow-md';
const AMOUNT_IDLE =
  'py-2 rounded-full font-label-md text-label-md bg-surface-container-high text-on-surface active:scale-95 transition-all text-center';

/** Lets a non-button element act like one for keyboard users. */
function pressable(onPress: () => void) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onPress();
      }
    },
  };
}

/** Local number for the MoMo field from an E.164 Ghana number, e.g. +233241234567 -> 24 123 4567. */
function ghanaLocal(e164: string | undefined) {
  if (!e164?.startsWith('+233')) return '';
  const d = e164.slice(4);
  return `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
}

export function DepositFlow() {
  const { profile, settings, money } = useApp();
  const { rows: deposits, upsert, reload: reloadDeposits } = useOwnRows<Deposit>('deposits');
  const [mode, setMode] = useState<Mode | null>(null);
  const [amount, setAmount] = useState('100');
  const [phoneInput, setPhone] = useState<string | null>(null);
  const [networkChoice, setNetwork] = useState<Network>('TRC20');
  const [cryptoUsd, setCryptoUsd] = useState('');
  const [txHash, setTxHash] = useState('');
  const [openDeposit, setOpenDeposit] = useState<Deposit | null>(null);
  const [momoTx, setMomoTx] = useState('');
  const [payerName, setPayerName] = useState<string | null>(null);
  const [error, setError] = useState('');
  // Deposits from this visit and their last known status, to say so when one is confirmed.
  const [watched, setWatched] = useState<Record<string, Deposit['status']>>({});
  const watch = (d: Deposit) => setWatched((w) => ({ ...w, [d.id]: d.status }));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [toast, setToast] = useState({ title: '', body: '', visible: false });
  const amountInput = useRef<HTMLInputElement>(null);

  const country = profile?.country_code ?? 'GH';
  const activeMode: Mode = mode ?? (country === 'GH' ? 'gh' : 'intl');
  // Maintenance: no new deposits from players; an open MoMo request can still be paid, finished or cancelled.
  const maintenance = settings.maintenance.enabled && profile?.role !== 'admin';
  // One Mobile Money option: the server gives each request one of the admin's accounts at random.
  const momoOn = settings.depositMethods.momo;
  const networksOn = settings.depositMethods.crypto
    ? (Object.keys(NETWORKS) as Network[]).filter((n) => settings.cryptoAddresses[n])
    : [];
  // Automatic USDT: the player's own address on each network that is on (asked for only once
  // the crypto screen is open); otherwise the shared address and a hash to type in.
  const autoWanted = settings.depositMethods.crypto && (settings.cryptoAuto.networks.TRC20 || settings.cryptoAuto.networks.BEP20);
  const onCredited = useCallback((t: ChainTransfer) => {
    const ghs = t.amount_ghs === null ? null : num(t.amount_ghs);
    setToast({ title: 'Deposit confirmed', body: ghs === null ? 'Your USDT is in your wallet.' : `${money.format(ghs)} is in your wallet.`, visible: true });
  }, [money]);
  const auto = useAutoCrypto(activeMode === 'intl' && autoWanted && !maintenance, onCredited);
  const autoLoading = activeMode === 'intl' && autoWanted && !maintenance && auto.state === 'loading';
  const autoNetworks = auto.state === 'ready' ? auto.networks.filter((n) => settings.cryptoAuto.networks[n]) : [];
  const isAutoNetwork = (n: Network) => isUsdtNetwork(n) && autoNetworks.includes(n);
  const cryptoNetworks = (Object.keys(NETWORKS) as Network[]).filter((n) => isAutoNetwork(n) || networksOn.includes(n));
  // Fall back to a network / method that is actually configured.
  const network = cryptoNetworks.includes(networkChoice) ? networkChoice : (cryptoNetworks[0] ?? networkChoice);
  const autoNetwork = isUsdtNetwork(network) && isAutoNetwork(network) ? network : null;
  const address = settings.cryptoAddresses[network];
  // Prefilled with the player's own number until they type another.
  const phone = phoneInput ?? ghanaLocal(profile?.phone);
  // The open payment request, with its live status; it closes once it is no longer awaiting payment.
  const latest = openDeposit ? (deposits?.find((d) => d.id === openDeposit.id) ?? openDeposit) : null;
  const payment = latest?.status === 'awaiting_payment' ? latest : null;

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 4500);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = (title: string, body: string) => setToast({ title, body, visible: true });

  // Deposits update live (useOwnRows); while one is still waiting, look again now and then too, in
  // case a live signal is missed (or the database has none yet).
  const waiting = deposits?.some((d) => d.status === 'awaiting_payment' || d.status === 'pending') ?? false;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reloadDeposits();
    }, WAITING_POLL_MS);
    return () => clearInterval(id);
  }, [waiting, reloadDeposits]);

  // The merchant phone's SMS can confirm a deposit at any moment (live update): say so.
  const changed = deposits?.find((d) => watched[d.id] !== undefined && watched[d.id] !== d.status);
  if (changed) {
    watch(changed);
    if (changed.status === 'completed') {
      setToast({ title: 'Deposit confirmed', body: `${money.format(num(changed.amount))} is in your wallet.`, visible: true });
    }
  }

  function copy(text: string, label: string) {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(label);
    setTimeout(() => setCopied((c) => (c === label ? '' : c)), 2000);
  }

  /** A MoMo request to one of the admin's accounts, picked at random by the server. */
  async function createMomoDeposit(value: number, local: string) {
    try {
      return await rpc<Deposit>('create_deposit', { p_method: 'momo', p_amount: value, p_payer_phone: local });
    } catch (err) {
      // A database without the account list takes a network: one of the numbers set there.
      const legacy = METHODS.map((m) => m.id).filter((m) => settings.momoAccounts[m].enabled && settings.momoAccounts[m].number);
      if (errorCode(err) !== 'invalid_method' || legacy.length === 0) throw err;
      const pick = legacy[Math.floor(Math.random() * legacy.length)];
      return rpc<Deposit>('create_deposit', { p_method: pick, p_amount: value, p_payer_phone: local });
    }
  }

  async function requestMomo(e: FormEvent) {
    e.preventDefault();
    setError('');
    const value = Math.round((parseFloat(amount) || 0) * 100) / 100;
    const digits = phone.replace(/\D/g, '');
    const local = digits.startsWith('233') ? `0${digits.slice(3)}` : digits.startsWith('0') ? digits : `0${digits}`;
    if (!/^0\d{9}$/.test(local)) return setError('Enter the 9-digit MoMo number after +233, e.g. 24 123 4567.');
    if (value < settings.depositLimits.min || value > settings.depositLimits.max) {
      return setError(`Deposits are ${formatMoney(settings.depositLimits.min)} to ${formatMoney(settings.depositLimits.max)} GHS.`);
    }
    setBusy(true);
    try {
      const deposit = await createMomoDeposit(value, local);
      watch(deposit);
      upsert(deposit);
      setOpenDeposit(deposit);
      setMomoTx('');
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmMomo(e: FormEvent) {
    e.preventDefault();
    if (!payment) return;
    setError('');
    const tx = momoTx.replace(/\s+/g, '');
    const payerNet = networkOf(payment.payer_phone);
    const format = payerNet ? TX_FORMATS[payerNet] : null;
    if (format && !format.test.test(tx)) return setError(format.hint);
    if (!/^(?=.*\d{6})[A-Za-z0-9.-]{6,40}$/.test(tx)) return setError(friendlyMessage('invalid_reference'));
    const name = (payerName ?? profile?.full_name ?? '').trim();
    if (name.length < 2) return setError(friendlyMessage('invalid_payer_name'));
    setBusy(true);
    try {
      const deposit = await rpc<Deposit>('submit_deposit_reference', {
        p_deposit: payment.id,
        p_tx_reference: tx,
        p_payer_name: name,
      });
      watch(deposit);
      upsert(deposit);
      setOpenDeposit(null);
      if (deposit.status === 'completed') {
        showToast('Deposit confirmed', `${money.format(num(deposit.amount))} is in your wallet.`);
      } else {
        showToast('Payment submitted', 'It’s confirmed automatically when your payment arrives, usually within minutes.');
      }
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancelMomo() {
    if (!payment) return;
    setBusy(true);
    try {
      upsert(await rpc<Deposit>('cancel_deposit', { p_deposit: payment.id }));
      setOpenDeposit(null);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCrypto(e: FormEvent) {
    e.preventDefault();
    setError('');
    const usd = Math.round((parseFloat(cryptoUsd) || 0) * 100) / 100;
    if (usd < settings.cryptoDepositMinUsd) return setError(`The minimum crypto deposit is ${settings.cryptoDepositMinUsd} USD.`);
    if (txHash.trim().length < 10) return setError(friendlyMessage('invalid_reference'));
    setBusy(true);
    try {
      const deposit = await rpc<Deposit>('create_deposit', {
        p_method: 'crypto',
        p_amount: usd,
        p_network: network,
        p_tx_reference: txHash.trim(),
      });
      watch(deposit);
      upsert(deposit);
      setCryptoUsd('');
      setTxHash('');
      showToast('Deposit submitted', `${money.format(num(deposit.amount))} will be credited once the transfer is confirmed.`);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const value = parseFloat(amount) || 0;

  // Settings (methods, numbers, limits) are live through AppProvider; the player's own deposits
  // through useOwnRows. The admin's announcement shows above this (StackHeader).
  return (
    <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
      {maintenance && <MaintenanceNote open={deposits?.some((d) => d.status === 'awaiting_payment') ?? false} />}

      {/* Region + switch */}
      <div className="relative overflow-hidden bg-surface-container-low rounded-lg p-space-md shadow-lg">
        <div className="flex items-center justify-between gap-space-sm">
          <div className="flex items-center gap-space-sm">
            <div className="w-8 h-8 rounded-full bg-surface-container flex items-center justify-center text-primary shrink-0 shadow-sm">
              <Icon name="near_me" className="text-[18px]" />
            </div>
            <div>
              <span className="font-label-sm text-label-sm text-on-surface-variant block uppercase tracking-wider">Geo Target</span>
              <p className="font-headline-md text-headline-md text-on-surface flex items-center gap-1.5 leading-none mt-0.5">
                {countryName(country)} <span className="text-base leading-none">{flagEmoji(country)}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 bg-surface-container px-2.5 py-1 rounded-full shadow-inner">
            <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
            <span className="font-label-sm text-label-sm text-primary">Your Region</span>
          </div>
        </div>
        <div className="mt-space-md bg-surface-container-lowest p-1 rounded-full flex gap-1 shadow-inner">
          <button type="button" aria-pressed={activeMode === 'gh'} onClick={() => setMode('gh')} className={activeMode === 'gh' ? MODE_ACTIVE : MODE_IDLE}>
            <span>🇬🇭</span>
            <span>Ghana (MoMo &amp; Crypto)</span>
          </button>
          <button type="button" aria-pressed={activeMode === 'intl'} onClick={() => setMode('intl')} className={activeMode === 'intl' ? MODE_ACTIVE : MODE_IDLE}>
            <Icon name="public" className="text-[16px]" />
            <span>Other Countries</span>
          </button>
        </div>
      </div>

      {activeMode === 'gh' ? (
        <div className="flex flex-col space-y-space-md">
          <div className="bg-surface-container flex items-center justify-between px-space-md py-space-sm shadow-sm">
            <div className="flex items-center gap-space-sm">
              <Icon name="verified_user" className="text-primary text-[20px]" filled />
              <span className="font-label-md text-label-md text-on-surface">Local Mobile Money &amp; Global Crypto Enabled</span>
            </div>
            <span className="font-label-sm text-label-sm bg-primary-container text-on-primary-container px-2 py-0.5 rounded-full font-bold">0% FEES</span>
          </div>

          {payment ? (
            <PaymentCard
              deposit={payment}
              merchantName={payment.pay_to_name ?? settings.momoAccounts[payment.method as Method]?.name ?? ''}
              copied={copied}
              onCopy={copy}
              tx={momoTx}
              onTxChange={setMomoTx}
              payerName={payerName ?? profile?.full_name ?? ''}
              onPayerNameChange={setPayerName}
              onSubmit={confirmMomo}
              onCancel={cancelMomo}
              busy={busy}
              error={error}
            />
          ) : maintenance ? null : (
            <>
              <div className="space-y-space-xs">
                <div className="flex items-center justify-between px-1">
                  <span className="font-label-md text-label-md text-on-surface-variant">Select Gateway</span>
                  <span className="font-body-sm text-body-sm text-primary flex items-center gap-1">
                    <Icon name="bolt" className="text-[14px]" /> Pay from your phone
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-space-xs">
                  <div aria-pressed={momoOn ? true : undefined} aria-disabled={momoOn ? undefined : true} className={momoOn ? GATEWAY_SELECTED : GATEWAY_OFF}>
                    <div className="flex justify-between items-start">
                      <div className="flex -space-x-2.5" aria-hidden>
                        {METHODS.map((m) => (
                          <NetworkLogo key={m.id} network={m.id} className="w-9 h-9 shadow-sm ring-2 ring-surface-container-high" />
                        ))}
                      </div>
                      {momoOn && (
                        <span className={CHECK_GREEN.badge}>
                          <Icon name="check" className={CHECK_GREEN.icon} />
                        </span>
                      )}
                    </div>
                    <div>
                      <p className="font-headline-md text-headline-md text-on-surface leading-tight">Mobile Money</p>
                      <p className="font-body-sm text-body-sm text-on-surface-variant">
                        {momoOn ? 'MTN • Telecel • AT' : 'Unavailable right now'}
                      </p>
                    </div>
                  </div>
                  <div {...pressable(() => setMode('intl'))} className={GATEWAY_IDLE}>
                    <div className="flex justify-between items-start">
                      <div className="w-9 h-9 rounded-full bg-surface-variant text-primary flex items-center justify-center shadow-sm">
                        <Icon name="currency_bitcoin" className="text-[20px]" />
                      </div>
                      <Icon name="open_in_new" className="text-on-surface-variant text-[16px]" />
                    </div>
                    <div>
                      <p className="font-headline-md text-headline-md text-on-surface leading-tight">Crypto</p>
                      <p className="font-body-sm text-body-sm text-secondary">USDT • BTC • ETH</p>
                    </div>
                  </div>
                </div>
              </div>

              {momoOn ? (
                <form onSubmit={requestMomo} className="bg-surface-container-low p-space-md space-y-space-md shadow-lg">
                  <div className="space-y-space-xs">
                    <label htmlFor="deposit-amount" className="font-label-md text-label-md text-on-surface-variant block">
                      Deposit Amount (GHS)
                    </label>
                    <div className="relative flex items-center bg-surface-container-highest rounded-full px-space-md py-space-sm shadow-inner">
                      <span className="font-headline-md text-headline-md text-primary font-bold pr-2">GH₵</span>
                      <input
                        ref={amountInput}
                        id="deposit-amount"
                        type="number"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        className="w-full bg-transparent font-headline-lg text-headline-lg text-on-surface focus:outline-none"
                      />
                      <span className="font-label-sm text-label-sm bg-surface-container text-on-surface-variant px-2 py-1 rounded-full uppercase">GHS</span>
                    </div>
                  </div>

                  <div className="space-y-space-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Fast Select</span>
                      <span className="font-label-sm text-label-sm text-secondary">
                        {settings.depositLimits.min.toLocaleString('en-US')} – {settings.depositLimits.max.toLocaleString('en-US')} GHS
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {QUICK_AMOUNTS.map((q) => (
                        <button key={q} type="button" onClick={() => setAmount(String(q))} className={value === q ? AMOUNT_SELECTED : AMOUNT_IDLE}>
                          {`${q.toLocaleString('en-US')} GHS`}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setAmount('');
                          amountInput.current?.focus();
                        }}
                        className={AMOUNT_IDLE}
                      >
                        Custom
                      </button>
                    </div>
                  </div>

                  <div className="space-y-space-xs">
                    <label htmlFor="momo-number" className="font-label-md text-label-md text-on-surface-variant block">
                      Subscriber MoMo Number
                    </label>
                    <div className="flex items-center bg-surface-container-highest rounded-full px-space-md py-space-sm shadow-inner gap-2">
                      <div className="flex items-center gap-1 border-none pr-1">
                        <span className="text-base leading-none">🇬🇭</span>
                        <span className="font-label-md text-label-md text-on-surface">+233</span>
                      </div>
                      <div className="w-px h-5 bg-surface-variant" />
                      <input
                        id="momo-number"
                        type="tel"
                        inputMode="tel"
                        placeholder="XX XXX XXXX"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="w-full bg-transparent font-headline-md text-headline-md text-on-surface tracking-wider focus:outline-none"
                      />
                      <Icon name="contact_phone" className="text-on-surface-variant text-[20px]" />
                    </div>
                  </div>

                  {error && <ErrorNote message={error} />}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-4 rounded-full bg-primary-container text-on-primary-container font-headline-md text-headline-md flex items-center justify-center gap-2 shadow-[0_8px_24px_rgba(132,204,22,0.35)] active:scale-[0.98] transition-all disabled:opacity-70"
                  >
                    <Icon name={busy ? 'progress_activity' : 'send_to_mobile'} className={`text-[24px]${busy ? ' animate-spin' : ''}`} />
                    <span>Deposit via MoMo</span>
                  </button>
                  <div className="flex items-center justify-center gap-1.5 text-on-surface-variant">
                    <Icon name="timer" className="text-[16px] text-primary" />
                    <span className="font-body-sm text-body-sm">Next you’ll get the number to pay and a short reference. Pay from any network: it’s confirmed automatically</span>
                  </div>
                </form>
              ) : (
                <Unavailable text="Mobile money deposits are being set up. Please use crypto or check back soon." />
              )}
            </>
          )}
        </div>
      ) : maintenance ? null : (
        <div className="flex flex-col space-y-space-md">
          <div className="bg-surface-container-low p-space-md flex gap-space-sm shadow-md">
            <div className="w-8 h-8 rounded-full bg-surface-variant flex items-center justify-center text-secondary shrink-0">
              <Icon name="info" className="text-[20px]" />
            </div>
            <div>
              <p className="font-label-lg text-label-lg text-on-surface">International Access Mode</p>
              <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5 leading-relaxed">
                Only cryptocurrency deposit methods (USDT-TRC20, Bitcoin, Ethereum) are supported. Mobile Money networks are
                reserved for Ghana residents.
              </p>
            </div>
          </div>

          {autoLoading ? (
            <div className="h-80 rounded-lg bg-surface-container animate-pulse" aria-label="Loading your deposit address" />
          ) : cryptoNetworks.length === 0 ? (
            auto.state === 'error' ? (
              <div className="bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center shadow-md rounded">
                <p className="font-body-md text-body-md text-on-surface-variant">{auto.error}</p>
                <button type="button" onClick={auto.retry} className="font-label-lg text-label-lg text-primary font-bold">
                  Try again
                </button>
              </div>
            ) : (
              <Unavailable text="Crypto deposits are being set up. Please check back soon." />
            )
          ) : (
            <form onSubmit={autoNetwork ? (e) => e.preventDefault() : submitCrypto} className="bg-surface-container p-space-md space-y-space-md shadow-lg">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-space-xs">
                  <div className="w-7 h-7 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center">
                    <Icon name="account_balance_wallet" className="text-[16px]" />
                  </div>
                  <span className="font-headline-md text-headline-md text-on-surface">Crypto Gateway</span>
                </div>
                <span className="font-label-sm text-label-sm bg-surface-container-highest text-secondary px-2.5 py-1 rounded-full uppercase">
                  {autoNetwork ? 'Automatic' : 'Step 1: Send'}
                </span>
              </div>

              <div className="space-y-space-xs">
                <label htmlFor="deposit-network" className="font-label-md text-label-md text-on-surface-variant block">
                  Deposit Network
                </label>
                <div className="relative bg-surface-container-highest rounded-full px-space-md py-3 shadow-inner flex items-center justify-between cursor-pointer">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-primary" />
                    <span className="font-label-lg text-label-lg text-on-surface">{NETWORKS[network].label}</span>
                  </div>
                  <Icon name="expand_more" className="text-on-surface-variant text-[20px]" />
                  <select
                    id="deposit-network"
                    value={network}
                    onChange={(e) => setNetwork(e.target.value as Network)}
                    className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                  >
                    {cryptoNetworks.map((key) => (
                      <option key={key} value={key}>
                        {NETWORKS[key].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {autoNetwork ? (
                <AutoCryptoPanel
                  network={autoNetwork}
                  auto={auto}
                  minUsd={settings.cryptoDepositMinUsd}
                  fx={settings.fxGhsPerUsd}
                  copied={copied}
                  onCopy={copy}
                />
              ) : (
                <>
                <div className="bg-surface-container-lowest p-space-md flex flex-col items-center justify-center space-y-space-sm shadow-inner">
                  <div className="w-40 h-40 bg-white p-1 rounded-xl flex items-center justify-center shadow-md">
                    <QrCode value={address} className="w-full h-full" />
                  </div>
                  <div className="text-center">
                    <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider block">
                      {NETWORKS[network].asset} Deposit Address
                    </span>
                    <p className="font-label-md text-label-md text-on-surface font-mono break-all mt-1 px-4 text-center">{address}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy(address, 'address')}
                    className="w-full py-3 rounded-full bg-secondary-container text-on-secondary-container font-label-lg text-label-lg flex items-center justify-center gap-2 active:scale-95 transition-all shadow-md"
                  >
                    <Icon name="content_copy" className="text-[18px]" />
                    <span>{copied === 'address' ? 'Copied to Clipboard!' : 'Copy Address'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2 px-1">
                  <Icon name="warning" className="text-[18px] text-tertiary" />
                  <span className="font-body-sm text-body-sm text-on-surface-variant">
                    Send only {NETWORKS[network].asset} on {network}. Minimum deposit: {settings.cryptoDepositMinUsd} USD.
                  </span>
                </div>

                <div className="pt-space-xs space-y-space-sm">
                  <span className="font-label-sm text-label-sm text-secondary uppercase tracking-wider">Step 2: Tell us what you sent</span>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Amount sent (USD value)</span>
                    <div className="flex items-center rounded-full bg-surface-container-highest px-space-md h-12 shadow-inner">
                      <span className="font-headline-md text-headline-md text-on-surface-variant mr-2">$</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        value={cryptoUsd}
                        onChange={(e) => setCryptoUsd(e.target.value)}
                        placeholder={String(settings.cryptoDepositMinUsd)}
                        className="w-full bg-transparent outline-none font-headline-md text-headline-md text-on-surface"
                      />
                      <span className="shrink-0 font-label-sm text-label-sm text-primary">
                        ≈ {money.format((parseFloat(cryptoUsd) || 0) * settings.fxGhsPerUsd)}
                      </span>
                    </div>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Transaction hash</span>
                    <input
                      type="text"
                      value={txHash}
                      onChange={(e) => setTxHash(e.target.value)}
                      placeholder="Paste the transaction ID from your wallet"
                      spellCheck={false}
                      className="h-12 rounded-full bg-surface-container-highest px-space-md shadow-inner outline-none font-body-sm text-body-sm font-mono text-on-surface placeholder:text-on-surface-variant/50"
                    />
                  </label>
                  {error && <ErrorNote message={error} />}
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-3 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70"
                  >
                    <Icon name={busy ? 'progress_activity' : 'task_alt'} className={`text-[18px]${busy ? ' animate-spin' : ''}`} />
                    I&apos;ve Sent It
                  </button>
                </div>
                </>
              )}
            </form>
          )}
        </div>
      )}

      <div className="bg-surface-container-lowest rounded-full py-3 px-space-md flex items-center justify-center gap-2 shadow-sm">
        <Icon name="verified" className="text-primary text-[18px]" />
        <span className="font-label-md text-label-md text-on-surface">Credited as soon as your payment is confirmed</span>
      </div>

      <RecentDeposits deposits={deposits} onContinue={(d) => setOpenDeposit(d)} />

      {/* Confirmation toast */}
      <div
        role="status"
        aria-live="polite"
        inert={!toast.visible}
        className={`fixed inset-x-4 bottom-8 bg-surface-bright text-on-surface p-space-md shadow-[0_16px_32px_rgba(0,0,0,0.8)] flex items-center gap-space-sm transform transition-all duration-300 z-50 ${toast.visible ? 'translate-y-0 opacity-100' : 'translate-y-32 opacity-0'}`}
      >
        <div className="w-10 h-10 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
          <Icon name="phonelink_ring" className="text-[24px]" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-headline-md text-headline-md leading-tight">{toast.title}</p>
          <p className="font-body-sm text-body-sm text-on-surface-variant">{toast.body}</p>
        </div>
        <button type="button" aria-label="Dismiss" onClick={() => setToast((t) => ({ ...t, visible: false }))} className="text-on-surface-variant p-1">
          <Icon name="close" className="text-[18px]" />
        </button>
      </div>
    </div>
  );
}

type PaymentCardProps = {
  deposit: Deposit;
  merchantName: string;
  copied: string;
  onCopy: (text: string, label: string) => void;
  tx: string;
  onTxChange: (value: string) => void;
  payerName: string;
  onPayerNameChange: (value: string) => void;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
  busy: boolean;
  error: string;
};

/**
 * Where and how to pay an open MoMo deposit request. It confirms itself when the payment
 * arrives with the pay code as its reference; otherwise the player gives the payer's name and
 * the transaction id.
 */
function PaymentCard(props: PaymentCardProps) {
  const { deposit, merchantName, copied, onCopy, tx, onTxChange, payerName, onPayerNameChange } = props;
  const { onSubmit, onCancel, busy, error } = props;
  const code = deposit.pay_code ?? deposit.reference;
  // The transaction id comes from the payer's own network's SMS.
  const payerNet = networkOf(deposit.payer_phone);
  const format = payerNet ? TX_FORMATS[payerNet] : null;
  return (
    <form onSubmit={onSubmit} className="bg-surface-container-low p-space-md space-y-space-md shadow-lg rounded">
      <div className="flex items-center justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <NetworkLogo network={deposit.method} className="w-8 h-8" />
          <span className="font-headline-md text-headline-md text-on-surface">Complete your payment</span>
        </div>
        <StatusPill status={deposit.status} />
      </div>
      <ol className="space-y-space-sm font-body-md text-body-md text-on-surface-variant list-decimal pl-5">
        <li>
          On your phone, send <strong className="text-on-surface">GH₵ {formatMoney(num(deposit.amount))}</strong> by Mobile Money (any network) to
          this {methodName(deposit.method)} number:
        </li>
      </ol>
      <CopyRow label={merchantName ? `${methodName(deposit.method)} · ${merchantName}` : `${methodName(deposit.method)} number`} value={deposit.pay_to ?? ''} copied={copied === 'merchant'} onCopy={() => onCopy(deposit.pay_to ?? '', 'merchant')} />
      <CopyRow label="Reference: type this in the payment" value={code} copied={copied === 'reference'} onCopy={() => onCopy(code, 'reference')} />
      <div className="flex items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md py-2.5" role="status">
        <span className="w-2 h-2 shrink-0 rounded-full bg-primary animate-pulse" />
        <span className="font-body-sm text-body-sm text-on-surface-variant">
          Waiting for your payment. With the reference <strong className="text-on-surface">{code}</strong> it’s confirmed
          automatically the moment it arrives.
        </span>
      </div>
      <ol start={2} className="font-body-md text-body-md text-on-surface-variant list-decimal pl-5">
        <li>Paid without the reference, or still waiting? Tell us who paid and the transaction ID from your SMS:</li>
      </ol>
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Name on the paying MoMo account</span>
        <input
          type="text"
          value={payerName}
          onChange={(e) => onPayerNameChange(e.target.value)}
          autoComplete="name"
          maxLength={60}
          className="w-full h-12 rounded-full bg-surface-container-highest px-space-md shadow-inner outline-none font-label-lg text-label-lg text-on-surface"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Transaction ID</span>
        <input
          type="text"
          inputMode={payerNet === 'at' || payerNet === null ? 'text' : 'numeric'}
          value={tx}
          onChange={(e) => onTxChange(e.target.value)}
          placeholder={format?.example ?? 'From the confirmation SMS'}
          spellCheck={false}
          className="w-full h-12 rounded-full bg-surface-container-highest px-space-md shadow-inner outline-none font-label-lg text-label-lg text-on-surface tracking-wide placeholder:font-normal placeholder:text-on-surface-variant/50"
        />
      </label>
      {error && <ErrorNote message={error} />}
      <button
        type="submit"
        disabled={busy || tx.replace(/\s+/g, '').length < 6}
        className="w-full py-4 rounded-full bg-primary-container text-on-primary-container font-headline-md text-headline-md flex items-center justify-center gap-2 shadow-[0_8px_24px_rgba(132,204,22,0.35)] active:scale-[0.98] transition-all disabled:opacity-60"
      >
        <Icon name={busy ? 'progress_activity' : 'task_alt'} className={`text-[22px]${busy ? ' animate-spin' : ''}`} />
        I&apos;ve Paid
      </button>
      <button type="button" onClick={onCancel} disabled={busy} className="w-full font-label-md text-label-md text-on-surface-variant">
        Cancel this request
      </button>
    </form>
  );
}

function CopyRow({ label, value, copied, onCopy }: { label: string; value: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-surface-container-lowest px-space-md py-2.5">
      <div className="flex flex-col min-w-0">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{label}</span>
        <span className="font-label-lg text-label-lg text-primary font-mono font-extrabold tracking-wider truncate">{value}</span>
      </div>
      <button type="button" onClick={onCopy} className="shrink-0 flex items-center gap-1 font-label-sm text-label-sm font-bold text-secondary">
        <Icon name={copied ? 'check' : 'content_copy'} className="text-[16px]" />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function RecentDeposits({ deposits, onContinue }: { deposits: Deposit[] | null; onContinue: (d: Deposit) => void }) {
  const money = useMoney();
  if (!deposits?.length) return null;
  return (
    <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
      <div className="p-space-md bg-surface-container-high flex items-center gap-1.5">
        <Icon name="history" className="text-[20px] text-primary" />
        <h2 className="font-headline-md text-headline-md text-on-surface">Recent Deposits</h2>
      </div>
      {deposits.map((d, i) => (
        <div key={d.id} className={`p-space-md flex items-center justify-between gap-space-sm${i % 2 ? ' bg-surface-container-low/40' : ''}`}>
          <div className="flex items-center gap-space-sm min-w-0">
            {d.method === 'crypto' ? (
              <span className="w-8 h-8 shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
                <Icon name="currency_bitcoin" className="text-[18px]" />
              </span>
            ) : (
              <NetworkLogo network={d.method} className="w-8 h-8" />
            )}
            <div className="flex flex-col min-w-0">
              <span className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums">{money.format(num(d.amount))}</span>
              <span className="font-body-sm text-body-sm text-on-surface-variant truncate">
                {d.method === 'crypto' ? `${d.network} · $${formatMoney(num(d.usd_amount))}` : 'Mobile Money'} ·{' '}
                {d.pay_code ?? d.reference} · {timeAgo(parseTime(d.created_at))}
                {d.status === 'completed' && (d.confirmed_via === 'sms' || d.confirmed_via === 'chain') ? ' · confirmed automatically' : ''}
              </span>
              {d.status === 'rejected' && d.admin_note && (
                <span className="font-body-sm text-body-sm text-error truncate">{d.admin_note}</span>
              )}
            </div>
          </div>
          {d.status === 'awaiting_payment' ? (
            <button
              type="button"
              onClick={() => onContinue(d)}
              className="shrink-0 h-8 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold"
            >
              Continue
            </button>
          ) : (
            <StatusPill status={d.status} />
          )}
        </div>
      ))}
    </div>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
      <Icon name="warning" className="text-[18px] shrink-0" />
      <span>{message}</span>
    </div>
  );
}

/** Maintenance mode: new deposits are refused; an open request can still be finished. */
function MaintenanceNote({ open }: { open: boolean }) {
  return (
    <section role="status" className="rounded-lg border border-tertiary/40 bg-tertiary-container/10 p-space-md flex items-start gap-space-sm">
      <span className="w-10 h-10 shrink-0 rounded-full bg-tertiary-container/20 text-tertiary flex items-center justify-center">
        <Icon name="construction" className="text-[22px]" />
      </span>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Deposits are paused during maintenance</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          New deposits open again as soon as we&apos;re done.
          {open ? ' Already paid an open request? You can still finish or cancel it below.' : ''}
        </p>
      </div>
    </section>
  );
}

function Unavailable({ text }: { text: string }) {
  return (
    <div className="bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center shadow-md rounded">
      <Icon name="schedule" className="text-[28px] text-on-surface-variant" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
    </div>
  );
}
