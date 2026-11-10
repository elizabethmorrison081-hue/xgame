'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { NetworkLogo } from '@/components/payments/network-logo';
import { StatusPill, withdrawalStatus } from '@/components/payments/status-pill';
import { useOwnRows } from '@/components/payments/use-own-rows';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';
import { METHOD_NETWORK, NETWORK_NAMES, txLink, usdtFor, type UsdtNetwork } from '@/lib/usdt';

type Method = 'mtn' | 'telecel' | 'at' | 'usdt_trc20' | 'usdt_bep20';

type Withdrawal = {
  id: string;
  reference: string;
  method: Method;
  destination: string;
  account_name: string | null;
  amount: number;
  fee: number;
  net_amount: number;
  status: 'pending' | 'paid' | 'rejected' | 'cancelled';
  admin_note: string | null;
  payout_reference?: string | null;
  created_at: string;
  network?: UsdtNetwork | null;
  /** USDT sent, fixed when requested. */
  crypto_amount?: number | null;
  /** review: waits for approval; queued: approved, paid at its payout time; held / failed: our team checks it; sending: on its way. */
  crypto_state?: 'review' | 'queued' | 'held' | 'sending' | 'failed' | null;
  crypto_txid?: string | null;
};

type Account = { method: Method; destination: string; name: string; updated_at: string };

type WithdrawState = {
  balance: number;
  withdrawable: number;
  bonus_locked: number;
  account: Account | null;
  open_now: boolean;
  has_deposit: boolean;
  pending: number;
  /** Automatic USDT payouts (missing before that migration). */
  crypto?: {
    networks: Partial<Record<UsdtNetwork, boolean>>;
    payout_hour: number;
    network_fee: Partial<Record<UsdtNetwork, number>>;
    fx: number;
    /** When the next automatic payout starts (epoch ms). */
    next_payout_at: number;
  };
};

const METHODS: { id: Method; name: string }[] = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
  { id: 'usdt_trc20', name: 'USDT TRC-20' },
  { id: 'usdt_bep20', name: 'USDT BEP-20' },
];

const QUICK = [50, 100, 250, 500];

const methodName = (m: Method) => METHODS.find((x) => x.id === m)?.name ?? 'MoMo';
const isCrypto = (m: Method) => m === 'usdt_trc20' || m === 'usdt_bep20';

function masked(method: Method, destination: string) {
  if (isCrypto(method)) return `${destination.slice(0, 6)}…${destination.slice(-4)}`;
  const digits = destination.replace(/\D/g, '');
  return `${digits.slice(0, 3)} ••• ${digits.slice(-4)}`;
}

/** "09:00 – 18:00", or null when withdrawals are open all day. */
function hoursText(start: number, end: number) {
  if (start <= 0 && end >= 24) return null;
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  return `${hh(start)} – ${hh(end)}`;
}

/** "today at 4:00 PM" / "tomorrow at 4:00 PM" / "on 9 Nov at 4:00 PM", in the player's own time. */
function payoutWhen(at: number) {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (day(date) === day(today)) return `today at ${time}`;
  if (day(date) === day(tomorrow)) return `tomorrow at ${time}`;
  return `on ${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
}

const CRYPTO_STATE: Record<string, string> = {
  review: 'waiting for approval',
  queued: 'approved, sent at the payout time',
  held: 'being checked by our team',
  sending: 'on its way',
  failed: 'being checked by our team',
};

const fetchState = () => rpc<WithdrawState>('withdraw_state');

export function WithdrawFlow() {
  const { profile, setBalance, settings, money } = useApp();
  const { rows: requests, upsert } = useOwnRows<Withdrawal>('withdrawals');
  const { data: state, error: loadError, reload } = useRemote(fetchState, Boolean(profile));
  const [editing, setEditing] = useState(false);
  const [typed, setAmount] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  // A withdrawal paid or rejected by an admin changes what can be withdrawn.
  useEffect(() => {
    if (requests) reload();
  }, [requests, reload]);

  const { min, max, feeRate } = settings.withdrawLimits;
  const hours = hoursText(settings.withdrawHours.start, settings.withdrawHours.end);
  const amount = typed ?? String(money.nice(100));
  // What is sent: cedis, from the amount typed in the player's currency.
  const value = money.toGhs(parseFloat(amount) || 0);
  const fee = Math.round(value * feeRate * 100) / 100;
  const withdrawable = state ? num(state.withdrawable) : null;
  const account = state?.account ?? null;
  // Paid by the server at the daily payout time, in USDT: the player's network and its fee.
  const network = account ? (METHOD_NETWORK[account.method] ?? null) : null;
  const auto = network && state?.crypto?.networks[network] ? state.crypto : null;
  const networkFee = auto && network ? num(auto.network_fee[network]) : 0;
  const usdt = auto ? usdtFor(value, feeRate, num(auto.fx), networkFee) : null;

  function check(): string | null {
    if (!state?.open_now) return friendlyMessage('withdrawals_closed');
    if (value < min) return `The minimum withdrawal is ${money.format(min)}.`;
    if (value > max) return `The maximum withdrawal is ${money.format(max)}.`;
    if (withdrawable !== null && value > withdrawable) {
      return num(state?.bonus_locked) > 0 && value <= num(state?.balance)
        ? friendlyMessage('bonus_locked')
        : 'That is more than you can withdraw right now.';
    }
    if (settings.withdrawRequiresDeposit && state && !state.has_deposit) return friendlyMessage('deposit_required');
    if (usdt !== null && usdt < 1) return friendlyMessage('crypto_amount_too_small');
    return null;
  }

  function review(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    const problem = check();
    setError(problem ?? '');
    if (!problem) setConfirming(true);
  }

  async function submit() {
    setBusy('submit');
    setError('');
    try {
      const result = await rpc<Withdrawal & { balance: number }>('request_withdrawal', { p_amount: value });
      setBalance(num(result.balance));
      upsert(result);
      setConfirming(false);
      setNotice(
        (result.crypto_state === 'review' || result.crypto_state === 'queued') && auto
          ? `Request ${result.reference} received. Once it's approved, ${formatMoney(num(result.crypto_amount))} USDT is sent to your wallet, ${payoutWhen(auto.next_payout_at)} at the earliest.`
          : `Request ${result.reference} received. You'll get ${money.format(num(result.net_amount))} once it's sent.`,
      );
      reload();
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
      reload();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (!state) {
    return (
      <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
        {loadError ? (
          <div className="rounded-lg bg-surface-container p-space-lg text-center space-y-space-sm">
            <p className="font-body-md text-body-md text-on-surface-variant">{loadError}</p>
            <button type="button" onClick={reload} className="font-label-lg text-label-lg text-primary font-bold">
              Try again
            </button>
          </div>
        ) : (
          [0, 1].map((i) => <div key={i} className="h-36 rounded-lg bg-surface-container animate-pulse" />)
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full px-space-md py-space-sm gap-space-md pb-12">
      {/* What can be withdrawn */}
      <section className="rounded-lg bg-surface-container-high p-space-md flex flex-col gap-space-xs">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Available to withdraw</span>
        <div className="flex items-baseline gap-2">
          <span className="font-headline-lg text-headline-lg text-on-surface font-extrabold tabular-nums">{money.number(num(state.withdrawable))}</span>
          <span className="font-label-md text-label-md text-primary font-bold">{money.code}</span>
        </div>
        {num(state.bonus_locked) > 0 && (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {money.format(num(state.bonus_locked))} of your {money.format(num(state.balance))} balance is bonus money: play it
            {settings.bonusWagering > 1 ? ` ${settings.bonusWagering} times` : ''} to unlock it.
          </p>
        )}
        <p className={`font-label-sm text-label-sm flex items-center gap-1.5 ${state.open_now ? 'text-on-surface-variant' : 'text-tertiary'}`}>
          <Icon name="schedule" className="text-[14px]" />
          {hours
            ? state.open_now
              ? `Withdrawals are open ${hours} every day.`
              : `Withdrawals are closed now. Open ${hours} every day.`
            : 'Withdrawals are open any time.'}
        </p>
      </section>

      {/* Where the money goes */}
      {!account || editing ? (
        <PayoutForm
          account={account}
          defaultName={profile?.full_name ?? ''}
          defaultNumber={profile?.phone.startsWith('+233') ? `0${profile.phone.slice(4)}` : ''}
          canCancel={Boolean(account)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <section className="rounded-lg bg-surface-container p-space-md flex items-center gap-space-sm">
          {isCrypto(account.method) ? (
            <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
              <Icon name="currency_bitcoin" className="text-[20px]" />
            </span>
          ) : (
            <NetworkLogo network={account.method} className="w-10 h-10" />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Paid to</p>
            <p className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{account.name}</p>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              {methodName(account.method)} · {masked(account.method, account.destination)}
            </p>
            {auto && (
              <p className="font-body-sm text-body-sm text-primary flex items-center gap-1">
                <Icon name="bolt" className="text-[14px]" />
                Sent once approved, at the earliest {payoutWhen(auto.next_payout_at)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={state.pending > 0}
            title={state.pending > 0 ? friendlyMessage('withdrawal_pending') : undefined}
            className="shrink-0 h-8 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold disabled:opacity-50"
          >
            Change
          </button>
        </section>
      )}

      {/* Amount, then confirm */}
      {account && !editing && (
        <form onSubmit={review} className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-sm">
          {confirming ? (
            <>
              <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Confirm withdrawal</h2>
              <dl className="font-label-md text-label-md flex flex-col gap-1">
                <Line label="To" value={`${account.name} · ${masked(account.method, account.destination)}`} />
                <Line label="Amount" value={money.format(value)} />
                <Line label={`Fee (${Math.round(feeRate * 1000) / 10}%)`} value={`−${money.format(fee)}`} />
                {auto && usdt !== null ? (
                  <>
                    <Line label="Network fee" value={`−${formatMoney(networkFee)} USDT`} />
                    <Line label="You receive" value={`${formatMoney(Math.max(0, usdt))} USDT`} strong />
                    <Line label="Sent once approved" value={`from ${payoutWhen(auto.next_payout_at)}`} />
                  </>
                ) : (
                  <Line label="You receive" value={money.format(Math.max(0, value - fee))} strong />
                )}
              </dl>
              {auto && network && (
                <p className="font-body-sm text-body-sm text-on-surface-variant">
                  USDT on {NETWORK_NAMES[network]}, at {money.format(num(auto.fx))} per USDT. Once approved, requests made before
                  the daily payout time are sent that day; later ones the next day.
                </p>
              )}
              {error && <ErrorNote message={error} />}
              <button
                type="button"
                onClick={submit}
                disabled={busy === 'submit'}
                className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70"
              >
                {busy === 'submit' && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
                Confirm withdrawal
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="font-label-md text-label-md text-on-surface-variant">
                Back
              </button>
            </>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Amount ({money.code})</span>
                <div className="flex items-center rounded-lg bg-surface-container-lowest px-space-md h-14 shadow-inner">
                  <span className="font-headline-md text-headline-md text-on-surface-variant mr-2">{money.symbol}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setError('');
                    }}
                    className="w-full bg-transparent outline-none font-headline-md text-headline-md text-on-surface"
                  />
                  <button
                    type="button"
                    onClick={() => setAmount(String(Math.floor(money.of(Math.min(withdrawable ?? 0, max)))))}
                    className="shrink-0 px-3 py-1 rounded-full bg-surface-container-high text-secondary font-label-sm text-label-sm font-bold"
                  >
                    MAX
                  </button>
                </div>
              </label>
              <div className="grid grid-cols-4 gap-space-xs">
                {[...new Set(QUICK.map((q) => money.nice(q)))].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setAmount(String(q))}
                    className={`py-2 rounded-full font-label-md text-label-md active:scale-95 transition-all ${parseFloat(amount) === q ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface'}`}
                  >
                    {q.toLocaleString('en-US')}
                  </button>
                ))}
              </div>
              <div className="flex justify-between font-label-md text-label-md text-on-surface-variant">
                <span>
                  Fee {Math.round(feeRate * 1000) / 10}% · limits {money.number(min)}–{money.number(max)}
                </span>
                <span className="text-primary font-bold tabular-nums">
                  {usdt !== null ? `You get ≈ ${formatMoney(Math.max(0, usdt))} USDT` : `You get ${money.number(Math.max(0, value - fee))}`}
                </span>
              </div>
              {error && <ErrorNote message={error} />}
              {notice && (
                <div role="status" className="flex items-start gap-1.5 p-2 rounded bg-primary/10 text-primary font-body-sm text-body-sm">
                  <Icon name="check_circle" className="text-[18px] shrink-0" />
                  <span>{notice}</span>
                </div>
              )}
              <button
                type="submit"
                disabled={!state.open_now}
                className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-50"
              >
                <Icon name="arrow_outward" className="text-[20px]" />
                Continue
              </button>
            </>
          )}
        </form>
      )}

      {requests && requests.length > 0 && (
        <section className="rounded-lg bg-surface-container">
          <h2 className="px-space-md pt-space-md pb-space-xs font-label-lg text-label-lg text-on-surface font-bold">Recent requests</h2>
          <ul className="divide-y divide-white/5">
            {requests.map((r) => (
              <li key={r.id} className="px-space-md py-space-sm flex items-center justify-between gap-space-sm">
                <div className="min-w-0">
                  <p className="font-label-lg text-label-lg text-on-surface font-semibold tabular-nums">{money.format(num(r.amount))}</p>
                  <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
                    {methodName(r.method)} · {masked(r.method, r.destination)} · {timeAgo(parseTime(r.created_at))}
                  </p>
                  {r.crypto_amount !== null && r.crypto_amount !== undefined && r.network && (
                    <p className="font-body-sm text-body-sm text-on-surface-variant truncate">
                      {formatMoney(num(r.crypto_amount))} USDT
                      {r.status === 'pending' && r.crypto_state ? ` · ${CRYPTO_STATE[r.crypto_state]}` : ''}
                      {r.status === 'paid' && (r.payout_reference ?? r.crypto_txid) && (
                        <>
                          {' · '}
                          <a
                            href={txLink(r.network, String(r.payout_reference ?? r.crypto_txid))}
                            target="_blank"
                            rel="noreferrer"
                            className="text-secondary underline decoration-white/20 underline-offset-2"
                          >
                            View transfer
                          </a>
                        </>
                      )}
                    </p>
                  )}
                  {r.status === 'rejected' && r.admin_note && <p className="font-body-sm text-body-sm text-error truncate">{r.admin_note}</p>}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <StatusPill status={withdrawalStatus(r)} />
                  {r.status === 'pending' && r.crypto_state !== 'sending' && (
                    <button type="button" onClick={() => cancel(r)} disabled={busy === r.id} className="font-label-sm text-label-sm text-secondary font-bold">
                      {busy === r.id ? 'Cancelling…' : 'Cancel'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        {auto
          ? 'USDT withdrawals are checked by our team, then sent to the wallet above: requests made before the daily payout time go out that day, later ones the next day.'
          : 'Withdrawals are checked and sent by our team to the account above.'}
        {settings.withdrawRequiresDeposit ? ' Your first withdrawal needs a completed deposit.' : ''} If a request is rejected or
        cancelled, the full amount returns to your balance.
      </p>
    </div>
  );
}

function PayoutForm({
  account,
  defaultName,
  defaultNumber,
  canCancel,
  onSaved,
  onCancel,
}: {
  account: Account | null;
  defaultName: string;
  defaultNumber: string;
  canCancel: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [method, setMethod] = useState<Method>(account?.method ?? 'mtn');
  const [destination, setDestination] = useState(account?.destination ?? defaultNumber);
  const [name, setName] = useState(account?.name ?? defaultName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const crypto = isCrypto(method);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await rpc('set_payout_account', { p_method: method, p_destination: destination, p_name: name });
      onSaved();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="rounded-lg bg-surface-container-low p-space-md flex flex-col gap-space-sm">
      <div>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">{account ? 'Change payout account' : 'Where should we send your money?'}</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant">Withdrawals are only sent to this account.</p>
      </div>
      <div className="grid grid-cols-3 gap-space-xs">
        {METHODS.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMethod(m.id)}
            aria-pressed={method === m.id}
            className={`rounded-lg p-space-xs flex flex-col items-center gap-1 transition-all ${method === m.id ? 'bg-surface-container-high ring-1 ring-primary/60' : 'bg-surface-container opacity-80'}`}
          >
            {isCrypto(m.id) ? (
              <span className="w-8 h-8 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
                <Icon name="currency_bitcoin" className="text-[18px]" />
              </span>
            ) : (
              <NetworkLogo network={m.id} className="w-8 h-8" />
            )}
            <span className="font-label-sm text-[10px] text-on-surface font-semibold text-center leading-tight">{m.name}</span>
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
          {method === 'usdt_trc20' ? 'USDT address (TRON TRC-20)' : method === 'usdt_bep20' ? 'USDT address (BNB Smart Chain BEP-20)' : 'Mobile money number'}
        </span>
        <input
          type={crypto ? 'text' : 'tel'}
          inputMode={crypto ? 'text' : 'tel'}
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder={method === 'usdt_trc20' ? 'T…' : method === 'usdt_bep20' ? '0x…' : '024 123 4567'}
          spellCheck={false}
          className={`h-12 rounded-lg bg-surface-container-lowest px-space-md shadow-inner outline-none text-on-surface placeholder:text-on-surface-variant/50 ${crypto ? 'font-body-sm text-body-sm font-mono' : 'font-label-lg text-label-lg'}`}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
          {crypto ? 'Your name' : 'Name on the mobile money account'}
        </span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          maxLength={60}
          className="h-12 rounded-lg bg-surface-container-lowest px-space-md shadow-inner outline-none font-label-lg text-label-lg text-on-surface"
        />
      </label>
      {crypto ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Paste the address from your own wallet, for USDT on {method === 'usdt_trc20' ? 'TRON (TRC-20)' : 'BNB Smart Chain (BEP-20)'} only.
          USDT sent to a wrong address or network can&apos;t be recovered.
        </p>
      ) : (
        <p className="font-body-sm text-body-sm text-on-surface-variant">The name must match the one registered with your network, or the payout may be delayed.</p>
      )}
      {error && <ErrorNote message={error} />}
      <button
        type="submit"
        disabled={busy}
        className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-70"
      >
        {busy && <Icon name="progress_activity" className="text-[20px] animate-spin" />}
        Save account
      </button>
      {canCancel && (
        <button type="button" onClick={onCancel} className="font-label-md text-label-md text-on-surface-variant">
          Keep the current account
        </button>
      )}
    </form>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-space-sm">
      <dt className="text-on-surface-variant">{label}</dt>
      <dd className={`text-right tabular-nums ${strong ? 'text-primary font-bold' : 'text-on-surface'}`}>{value}</dd>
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
