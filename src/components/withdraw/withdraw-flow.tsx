'use client';

import { useState, type FormEvent } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { NetworkLogo } from '@/components/payments/network-logo';
import { StatusPill } from '@/components/payments/status-pill';
import { useOwnRows } from '@/components/payments/use-own-rows';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';

type Mode = 'momo' | 'crypto';
type Method = 'mtn' | 'telecel' | 'at';

type Withdrawal = {
  id: string;
  reference: string;
  method: Method | 'usdt_trc20';
  destination: string;
  amount: number;
  fee: number;
  net_amount: number;
  status: 'pending' | 'paid' | 'rejected' | 'cancelled';
  admin_note: string | null;
  created_at: string;
};

const METHODS: { id: Method; name: string }[] = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
];

const QUICK = [50, 100, 250, 500];

const TOGGLE_ACTIVE =
  'flex-1 py-2 px-3 rounded-full font-label-md text-label-md flex items-center justify-center gap-1.5 transition-all duration-200 bg-secondary-container text-on-secondary-container shadow-md';
const TOGGLE_IDLE =
  'flex-1 py-2 px-3 rounded-full font-label-md text-label-md flex items-center justify-center gap-1.5 transition-all duration-200 text-on-surface-variant hover:text-on-surface';

function describe(w: Withdrawal) {
  if (w.method === 'usdt_trc20') return `USDT TRC-20 · ${w.destination.slice(0, 6)}…${w.destination.slice(-4)}`;
  const digits = w.destination.replace(/\D/g, '');
  return `${METHODS.find((m) => m.id === w.method)?.name ?? 'MoMo'} · ${digits.slice(0, 3)} ••• ${digits.slice(-4)}`;
}

export function WithdrawFlow() {
  const { profile, balance, setBalance, settings } = useApp();
  const { rows: requests, upsert } = useOwnRows<Withdrawal>('withdrawals');
  const [mode, setMode] = useState<Mode>('momo');
  const [method, setMethod] = useState<Method>('mtn');
  const [phoneInput, setPhone] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [amount, setAmount] = useState('100');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  // Prefilled with the player's own Ghana number until they type another.
  const phone = phoneInput ?? (profile?.phone.startsWith('+233') ? `0${profile.phone.slice(4)}` : '');

  const { min, max, feeRate } = settings.withdrawLimits;
  const value = parseFloat(amount) || 0;
  const fee = Math.round(value * feeRate * 100) / 100;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    const digits = phone.replace(/\D/g, '');
    const local = digits.startsWith('233') ? `0${digits.slice(3)}` : digits;
    if (mode === 'momo' && !/^0\d{9}$/.test(local)) return setError('Enter a 10-digit mobile number, e.g. 024 123 4567.');
    if (mode === 'crypto' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address.trim()))
      return setError('Enter a valid TRC-20 address (starts with T, 34 characters).');
    if (value < min) return setError(`The minimum withdrawal is ${formatMoney(min)} GHS.`);
    if (value > max) return setError(`The maximum withdrawal is ${formatMoney(max)} GHS.`);
    if (balance !== null && value > balance) return setError('That is more than your available balance.');

    setError('');
    setBusy('submit');
    try {
      const result = await rpc<Withdrawal & { balance: number }>('request_withdrawal', {
        p_method: mode === 'momo' ? method : 'usdt_trc20',
        p_destination: mode === 'momo' ? local : address.trim(),
        p_amount: Math.round(value * 100) / 100,
      });
      setBalance(num(result.balance));
      upsert(result);
      setNotice(`Request ${result.reference} received. You'll get ${formatMoney(num(result.net_amount))} GHS once it's sent.`);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function cancel(w: Withdrawal) {
    setBusy(w.id);
    try {
      const result = await rpc<Withdrawal & { balance: number }>('cancel_withdrawal', { p_withdrawal: w.id });
      setBalance(num(result.balance));
      upsert(result);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
      {/* Available balance */}
      <div className="relative overflow-hidden bg-surface-container-high rounded-lg p-space-md shadow-xl">
        <div className="absolute -right-8 -top-8 w-32 h-32 rounded-full bg-primary/10 blur-2xl pointer-events-none" />
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Available to withdraw</span>
        <div className="flex items-baseline gap-2 mt-0.5">
          <span className="font-headline-lg text-headline-lg text-on-surface font-extrabold tabular-nums">
            {balance === null ? '—' : formatMoney(balance)}
          </span>
          <span className="font-label-md text-label-md text-primary font-bold">GHS</span>
        </div>
        <div className="mt-space-sm flex items-center gap-1.5 font-label-sm text-label-sm text-on-surface-variant">
          <Icon name="schedule" className="text-[14px] text-secondary" />
          <span>Sent by our team once your request is checked.</span>
        </div>
      </div>

      {/* Destination */}
      <div className="bg-surface-container-low rounded-lg p-space-md space-y-space-md shadow-lg">
        <div className="flex p-1 rounded-full bg-surface-container-lowest shadow-inner">
          <button type="button" onClick={() => setMode('momo')} className={mode === 'momo' ? TOGGLE_ACTIVE : TOGGLE_IDLE}>
            <Icon name="send_to_mobile" className="text-[16px]" />
            Mobile Money
          </button>
          <button type="button" onClick={() => setMode('crypto')} className={mode === 'crypto' ? TOGGLE_ACTIVE : TOGGLE_IDLE}>
            <Icon name="currency_bitcoin" className="text-[16px]" />
            Crypto
          </button>
        </div>

        {mode === 'momo' ? (
          <>
            <div className="grid grid-cols-3 gap-space-xs">
              {METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMethod(m.id)}
                  className={`rounded-lg p-space-sm flex flex-col items-center gap-1.5 transition-all ${method === m.id ? 'bg-surface-container-high shadow-md ring-1 ring-primary/60' : 'bg-surface-container opacity-80'}`}
                >
                  <NetworkLogo network={m.id} className="w-8 h-8" />
                  <span className="font-label-sm text-label-sm text-on-surface font-semibold">{m.name}</span>
                </button>
              ))}
            </div>
            <label className="flex flex-col gap-1">
              <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Mobile number</span>
              <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-12 shadow-inner">
                <Icon name="contact_phone" className="text-[18px] text-on-surface-variant mr-2" />
                <input
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="024 123 4567"
                  className="w-full bg-transparent outline-none font-label-lg text-label-lg text-on-surface placeholder:text-on-surface-variant/50"
                />
              </div>
            </label>
          </>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">USDT address (TRON TRC-20)</span>
            <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-12 shadow-inner">
              <Icon name="account_balance_wallet" className="text-[18px] text-on-surface-variant mr-2" />
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="T…"
                spellCheck={false}
                className="w-full bg-transparent outline-none font-body-sm text-body-sm font-mono text-on-surface placeholder:text-on-surface-variant/50"
              />
            </div>
          </label>
        )}
      </div>

      {/* Amount */}
      <div className="bg-surface-container-low rounded-lg p-space-md space-y-space-sm shadow-lg">
        <label className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Amount (GHS)</span>
          <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-14 shadow-inner">
            <span className="font-headline-md text-headline-md text-on-surface-variant mr-2">₵</span>
            <input
              type="number"
              inputMode="decimal"
              min={min}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full bg-transparent outline-none font-headline-md text-headline-md text-on-surface"
            />
            <button
              type="button"
              onClick={() => setAmount(String(Math.floor(Math.min(balance ?? 0, max))))}
              className="shrink-0 px-3 py-1 rounded-full bg-surface-container-high text-secondary font-label-sm text-label-sm font-bold"
            >
              MAX
            </button>
          </div>
        </label>
        <div className="grid grid-cols-4 gap-space-xs">
          {QUICK.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => setAmount(String(q))}
              className={`py-2 rounded-full font-label-md text-label-md active:scale-95 transition-all ${value === q ? 'bg-secondary-container text-on-secondary-container shadow-md' : 'bg-surface-container-high text-on-surface'}`}
            >
              {q} GHS
            </button>
          ))}
        </div>
        <div className="pt-space-xs space-y-1 font-label-md text-label-md">
          <div className="flex justify-between text-on-surface-variant">
            <span>Network fee ({Math.round(feeRate * 1000) / 10}%)</span>
            <span className="tabular-nums">−{formatMoney(fee)} GHS</span>
          </div>
          <div className="flex justify-between text-on-surface font-bold">
            <span>You receive</span>
            <span className="text-primary tabular-nums">{formatMoney(Math.max(0, value - fee))} GHS</span>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
          <Icon name="warning" className="text-[18px] shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start gap-1.5 p-2 rounded bg-primary/10 text-primary font-body-sm text-body-sm">
          <Icon name="check_circle" className="text-[18px] shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={busy === 'submit'}
        className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70"
      >
        <Icon name={busy === 'submit' ? 'progress_activity' : 'arrow_outward'} className={`text-[20px]${busy === 'submit' ? ' animate-spin' : ''}`} />
        Request Withdrawal
      </button>

      {requests && requests.length > 0 && (
        <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
          <div className="p-space-md bg-surface-container-high flex items-center gap-1.5">
            <Icon name="history" className="text-[20px] text-primary" />
            <h2 className="font-headline-md text-headline-md text-on-surface">Recent Requests</h2>
          </div>
          {requests.map((r, i) => (
            <div key={r.id} className={`p-space-md flex items-center justify-between gap-space-sm${i % 2 ? ' bg-surface-container-low/40' : ''}`}>
              <div className="flex items-center gap-space-sm min-w-0">
                {r.method === 'usdt_trc20' ? (
                  <span className="w-8 h-8 shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
                    <Icon name="currency_bitcoin" className="text-[18px]" />
                  </span>
                ) : (
                  <NetworkLogo network={r.method} className="w-8 h-8" />
                )}
                <div className="flex flex-col min-w-0">
                  <span className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums">{formatMoney(num(r.amount))} GHS</span>
                  <span className="font-body-sm text-body-sm text-on-surface-variant truncate">
                    {describe(r)} · {timeAgo(parseTime(r.created_at))}
                  </span>
                  {r.status === 'rejected' && r.admin_note && (
                    <span className="font-body-sm text-body-sm text-error truncate">{r.admin_note}</span>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <StatusPill status={r.status} />
                {r.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => cancel(r)}
                    disabled={busy === r.id}
                    className="font-label-sm text-label-sm text-secondary font-bold"
                  >
                    {busy === r.id ? 'Cancelling…' : 'Cancel'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        Withdrawals are checked and sent by our team.
        {settings.withdrawRequiresDeposit ? ' Your first withdrawal needs a completed deposit.' : ''} If a request is rejected or
        cancelled, the full amount returns to your balance.
      </p>
    </form>
  );
}
