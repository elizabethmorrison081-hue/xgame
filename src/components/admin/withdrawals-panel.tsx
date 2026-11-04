'use client';

import { useCallback, useState } from 'react';
import { Icon } from '@/components/icon';
import { StatusPill } from '@/components/payments/status-pill';
import { num } from '@/lib/money';
import {
  ago,
  BTN_DANGER,
  BTN_PRIMARY,
  Card,
  CopyButton,
  Detail,
  Empty,
  ErrorNote,
  Filters,
  ghs,
  INPUT,
  Loading,
  METHOD_NAMES,
  MethodBadge,
  PlayerLink,
  SearchBox,
  useAction,
  useLoad,
  usePoll,
  when,
} from './admin-ui';

export type Linked = { id: string; name: string; phone: string; status: string; created_at: string; reasons: string[] };

type AdminWithdrawal = {
  id: string;
  reference: string;
  method: string;
  destination: string;
  account_name: string | null;
  amount: number;
  fee: number;
  net_amount: number;
  status: string;
  payout_reference: string | null;
  admin_note: string | null;
  created_at: string;
  processed_at: string | null;
  user_id: string;
  player: string;
  player_phone: string;
  balance: number;
  deposited: number;
  linked: Linked[];
};

type Status = 'pending' | 'paid' | 'rejected' | 'all';

export function WithdrawalsPanel({ onOpenPlayer, onChange }: { onOpenPlayer: (id: string) => void; onChange: () => void }) {
  const [status, setStatus] = useState<Status>('pending');
  const [search, setSearch] = useState('');
  const { data, error, reload } = useLoad<AdminWithdrawal[]>('admin_withdrawals', {
    p_status: status,
    p_search: search || null,
    p_limit: 100,
  });
  usePoll(reload);
  const done = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);
  const action = useAction(done);
  const total = status === 'pending' && data ? data.reduce((sum, w) => sum + num(w.net_amount), 0) : 0;

  return (
    <div className="flex flex-col gap-space-sm">
      <Filters
        value={status}
        onChange={setStatus}
        options={[
          { id: 'pending', label: 'To pay' },
          { id: 'paid', label: 'Paid' },
          { id: 'rejected', label: 'Rejected' },
          { id: 'all', label: 'All' },
        ]}
      />
      <SearchBox placeholder="Reference, number, name or phone" onSearch={setSearch} />
      {total > 0 && (
        <p className="font-body-sm text-body-sm text-on-surface-variant px-1">
          {data?.length} to pay, {ghs(total)} in total. Oldest first.
        </p>
      )}
      <ErrorNote message={action.error || (data ? '' : error)} />
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <Empty text={status === 'pending' ? 'No withdrawals to pay.' : 'No withdrawals found.'} />
      ) : (
        data.map((w) => <WithdrawalCard key={w.id} withdrawal={w} action={action} onOpenPlayer={onOpenPlayer} />)
      )}
      {status === 'pending' && (
        <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
          Send the money from your MoMo merchant account (or wallet), then mark it paid with the transaction ID. Rejecting
          refunds the full amount to the player.
        </p>
      )}
    </div>
  );
}

function WithdrawalCard({
  withdrawal: w,
  action,
  onOpenPlayer,
}: {
  withdrawal: AdminWithdrawal;
  action: ReturnType<typeof useAction>;
  onOpenPlayer: (id: string) => void;
}) {
  const [payoutRef, setPayoutRef] = useState('');
  const [note, setNote] = useState('');
  const busy = action.busy === w.id;
  const pending = w.status === 'pending';
  const neverDeposited = num(w.deposited) <= 0;

  return (
    <Card>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <MethodBadge method={w.method} />
          <PlayerLink person={{ id: w.user_id, name: w.player, phone: w.player_phone }} onOpen={onOpenPlayer} />
        </div>
        <StatusPill status={w.status} />
      </div>

      <div className="rounded-lg bg-surface-container-high p-space-sm flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Send</span>
        <span className="font-headline-md text-headline-md text-primary font-bold tabular-nums">{ghs(w.net_amount)}</span>
        <span className="flex items-center justify-between gap-space-sm">
          <span className="min-w-0">
            <span className="block font-label-lg text-label-lg text-on-surface font-mono break-all">{w.destination}</span>
            <span className="block font-body-sm text-body-sm text-on-surface-variant">
              {METHOD_NAMES[w.method] ?? w.method}
              {w.account_name ? ` · ${w.account_name}` : ''}
            </span>
          </span>
          <CopyButton text={w.destination} />
        </span>
      </div>

      {pending && w.linked.length > 0 && (
        <div className="rounded-lg bg-error-container/25 p-space-sm flex flex-col gap-1">
          <span className="flex items-center gap-1.5 font-label-md text-label-md text-error font-bold">
            <Icon name="warning" className="text-[16px]" />
            Linked to {w.linked.length} other account{w.linked.length === 1 ? '' : 's'}
          </span>
          {w.linked.map((l) => (
            <button key={l.id} type="button" onClick={() => onOpenPlayer(l.id)} className="text-left font-body-sm text-body-sm text-on-surface">
              <span className="underline decoration-white/20 underline-offset-2">{l.name}</span> · {l.phone}
              <span className="text-on-surface-variant"> · same {l.reasons.join(', ')}</span>
              {l.status === 'suspended' && <span className="text-error"> · suspended</span>}
            </button>
          ))}
        </div>
      )}

      <Detail label="Requested" value={`${ghs(w.amount)} (fee ${ghs(w.fee)})`} />
      <Detail label="Reference" value={w.reference} mono />
      <Detail label="Player balance now" value={ghs(w.balance)} />
      <Detail label="Deposited in total">
        <span className={neverDeposited ? 'text-error font-semibold' : undefined}>{neverDeposited ? 'Nothing yet' : ghs(w.deposited)}</span>
      </Detail>
      <Detail label="Asked" value={`${when(w.created_at)} · ${ago(w.created_at)}`} />
      {w.processed_at && <Detail label={w.status === 'paid' ? 'Paid' : 'Closed'} value={when(w.processed_at)} />}
      {w.payout_reference && <Detail label="Payout ID" value={w.payout_reference} mono />}
      {w.admin_note && <Detail label="Note" value={w.admin_note} />}

      {pending && (
        <div className="grid grid-cols-2 gap-space-xs pt-space-xs">
          <input
            type="text"
            value={payoutRef}
            onChange={(e) => setPayoutRef(e.target.value)}
            placeholder="Payout transaction ID"
            aria-label="Payout transaction ID"
            className={INPUT}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Mark ${ghs(w.net_amount)} to ${w.destination} as paid?`)) {
                void action.run(w.id, 'admin_review_withdrawal', { p_withdrawal: w.id, p_paid: true, p_payout_reference: payoutRef.trim() || null });
              }
            }}
            className={BTN_PRIMARY}
          >
            {busy ? '…' : 'Mark as paid'}
          </button>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (shown to player)" aria-label="Rejection reason" className={INPUT} />
          <button
            type="button"
            disabled={busy}
            onClick={() => void action.run(w.id, 'admin_review_withdrawal', { p_withdrawal: w.id, p_paid: false, p_note: note })}
            className={BTN_DANGER}
          >
            Reject &amp; refund
          </button>
        </div>
      )}
    </Card>
  );
}
