'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { NetworkLogo } from '@/components/payments/network-logo';
import { StatusPill } from '@/components/payments/status-pill';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { formatMoney, num, parseTime, timeAgo } from '@/lib/money';
import { useRemote } from '@/lib/use-remote';

type QueueDeposit = {
  id: string;
  reference: string;
  method: string;
  network: string | null;
  amount: number;
  usd_amount: number | null;
  payer_phone: string | null;
  pay_to: string | null;
  tx_reference: string | null;
  status: string;
  created_at: string;
  player: string;
  player_phone: string;
};

type QueueWithdrawal = {
  id: string;
  reference: string;
  method: string;
  destination: string;
  amount: number;
  fee: number;
  net_amount: number;
  status: string;
  created_at: string;
  player: string;
  player_phone: string;
  balance: number;
};

type Queue = { deposits: QueueDeposit[]; withdrawals: QueueWithdrawal[] };

const METHOD_NAMES: Record<string, string> = {
  mtn: 'MTN MoMo',
  telecel: 'Telecel Cash',
  at: 'AT Money',
  crypto: 'Crypto',
  usdt_trc20: 'USDT TRC-20',
};

const fetchQueue = () => rpc<Queue>('admin_queue');

/** The network's logo for mobile money, a coin for crypto. */
function MethodBadge({ method }: { method: string }) {
  if (method === 'crypto' || method === 'usdt_trc20') {
    return (
      <span className="w-9 h-9 shrink-0 rounded-full bg-surface-container-highest text-tertiary flex items-center justify-center">
        <Icon name="currency_bitcoin" className="text-[20px]" />
      </span>
    );
  }
  return <NetworkLogo network={method} className="w-9 h-9" />;
}

/** Pending deposits to confirm and withdrawals to pay out. */
export function AdminQueue() {
  const { profile } = useApp();
  const { data: queue, error: loadError, errorCode: loadCode, reload } = useRemote(fetchQueue, Boolean(profile));
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<'deposits' | 'withdrawals'>('deposits');
  const forbidden = loadCode === 'forbidden';
  const error = actionError || loadError;

  // New requests show up without reloading the page.
  useEffect(() => {
    if (!profile) return;
    const id = setInterval(reload, 15_000);
    return () => clearInterval(id);
  }, [profile, reload]);

  async function act(id: string, fn: string, args: Record<string, unknown>) {
    setBusy(id);
    setActionError('');
    try {
      await rpc(fn, args);
      reload();
    } catch (err) {
      setActionError(friendlyMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (forbidden) {
    return (
      <div className="px-space-md py-space-lg">
        <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center">
          <Icon name="lock" className="text-[30px] text-on-surface-variant" />
          <p className="font-body-md text-body-md text-on-surface-variant">This screen is for XGAME admins only.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
      <div className="flex p-1 bg-surface-container-lowest rounded-full shadow-inner">
        {(['deposits', 'withdrawals'] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex-1 py-2 rounded-full font-label-md text-label-md font-bold transition-all ${tab === id ? 'bg-secondary-container text-on-secondary-container shadow-md' : 'text-on-surface-variant'}`}
          >
            {id === 'deposits' ? `Deposits (${queue?.deposits.length ?? '…'})` : `Withdrawals (${queue?.withdrawals.length ?? '…'})`}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-1.5 p-2 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
          <Icon name="warning" className="text-[18px] shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!queue ? (
        <div className="h-40 rounded-lg bg-surface-container animate-pulse" />
      ) : tab === 'deposits' ? (
        queue.deposits.length === 0 ? (
          <Empty text="No deposits waiting." />
        ) : (
          queue.deposits.map((d) => (
            <DepositCard
              key={d.id}
              deposit={d}
              busy={busy === d.id}
              onApprove={(amount) => act(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: true, p_amount: amount })}
              onReject={(note) => act(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: false, p_note: note })}
            />
          ))
        )
      ) : queue.withdrawals.length === 0 ? (
        <Empty text="No withdrawals waiting." />
      ) : (
        queue.withdrawals.map((w) => (
          <WithdrawalCard
            key={w.id}
            withdrawal={w}
            busy={busy === w.id}
            onPaid={(ref) => act(w.id, 'admin_review_withdrawal', { p_withdrawal: w.id, p_paid: true, p_payout_reference: ref })}
            onReject={(note) => act(w.id, 'admin_review_withdrawal', { p_withdrawal: w.id, p_paid: false, p_note: note })}
          />
        ))
      )}

      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        Check each payment in your MoMo merchant account or on the blockchain before approving. Approving a deposit
        credits the player straight away; rejecting a withdrawal refunds it.
      </p>
    </div>
  );
}

function DepositCard({
  deposit: d,
  busy,
  onApprove,
  onReject,
}: {
  deposit: QueueDeposit;
  busy: boolean;
  onApprove: (amount: number | null) => void;
  onReject: (note: string) => void;
}) {
  const [amount, setAmount] = useState(String(num(d.amount)));
  const [note, setNote] = useState('');
  return (
    <div className="rounded-lg bg-surface-container p-space-md space-y-space-sm shadow-md">
      <div className="flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <MethodBadge method={d.method} />
          <div className="flex flex-col min-w-0">
            <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{d.player}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">{d.player_phone}</span>
          </div>
        </div>
        <StatusPill status={d.status} />
      </div>
      <Detail label="Amount" value={`${formatMoney(num(d.amount))} GHS${d.usd_amount ? ` ($${formatMoney(num(d.usd_amount))})` : ''}`} />
      <Detail label="Method" value={`${METHOD_NAMES[d.method] ?? d.method}${d.network ? ` · ${d.network}` : ''}`} />
      {d.payer_phone && <Detail label="Paid from" value={d.payer_phone} />}
      <Detail label="Paid to" value={d.pay_to ?? '—'} mono />
      <Detail label="Reference" value={d.reference} mono />
      <Detail label="Transaction ID" value={d.tx_reference ?? 'Not submitted yet'} mono />
      <Detail label="Requested" value={timeAgo(parseTime(d.created_at))} />
      <div className="grid grid-cols-2 gap-space-xs pt-space-xs">
        <input
          type="number"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label="Amount to credit (GHS)"
          className="h-10 rounded-full bg-surface-container-lowest px-space-md font-label-lg text-label-lg text-on-surface outline-none"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => onApprove(parseFloat(amount) > 0 ? parseFloat(amount) : null)}
          className="h-10 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold disabled:opacity-60"
        >
          {busy ? '…' : 'Approve & Credit'}
        </button>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Reason (shown to player)"
          aria-label="Rejection reason"
          className="h-10 rounded-full bg-surface-container-lowest px-space-md font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => onReject(note)}
          className="h-10 rounded-full bg-surface-container-highest text-error font-label-md text-label-md font-bold disabled:opacity-60"
        >
          Reject
        </button>
      </div>
    </div>
  );
}

function WithdrawalCard({
  withdrawal: w,
  busy,
  onPaid,
  onReject,
}: {
  withdrawal: QueueWithdrawal;
  busy: boolean;
  onPaid: (ref: string) => void;
  onReject: (note: string) => void;
}) {
  const [payoutRef, setPayoutRef] = useState('');
  const [note, setNote] = useState('');
  return (
    <div className="rounded-lg bg-surface-container p-space-md space-y-space-sm shadow-md">
      <div className="flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <MethodBadge method={w.method} />
          <div className="flex flex-col min-w-0">
            <span className="font-label-lg text-label-lg text-on-surface font-semibold truncate">{w.player}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">{w.player_phone}</span>
          </div>
        </div>
        <StatusPill status={w.status} />
      </div>
      <Detail label="Send" value={`${formatMoney(num(w.net_amount))} GHS`} />
      <Detail label="Requested" value={`${formatMoney(num(w.amount))} GHS (fee ${formatMoney(num(w.fee))})`} />
      <Detail label="To" value={`${METHOD_NAMES[w.method] ?? w.method} · ${w.destination}`} mono />
      <Detail label="Reference" value={w.reference} mono />
      <Detail label="Player balance" value={`${formatMoney(num(w.balance))} GHS`} />
      <Detail label="Requested" value={timeAgo(parseTime(w.created_at))} />
      <div className="grid grid-cols-2 gap-space-xs pt-space-xs">
        <input
          type="text"
          value={payoutRef}
          onChange={(e) => setPayoutRef(e.target.value)}
          placeholder="Payout transaction ID"
          aria-label="Payout transaction ID"
          className="h-10 rounded-full bg-surface-container-lowest px-space-md font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => onPaid(payoutRef)}
          className="h-10 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold disabled:opacity-60"
        >
          {busy ? '…' : 'Mark as Paid'}
        </button>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Reason (shown to player)"
          aria-label="Rejection reason"
          className="h-10 rounded-full bg-surface-container-lowest px-space-md font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => onReject(note)}
          className="h-10 rounded-full bg-surface-container-highest text-error font-label-md text-label-md font-bold disabled:opacity-60"
        >
          Reject &amp; Refund
        </button>
      </div>
    </div>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-space-sm font-body-sm text-body-sm">
      <span className="text-on-surface-variant shrink-0">{label}</span>
      <span className={`text-on-surface text-right break-all${mono ? ' font-mono' : ''}`}>{value}</span>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-lg bg-surface-container p-space-lg flex flex-col items-center gap-space-xs text-center shadow-md">
      <Icon name="task_alt" className="text-[30px] text-primary" />
      <p className="font-body-md text-body-md text-on-surface-variant">{text}</p>
    </div>
  );
}
