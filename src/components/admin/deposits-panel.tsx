'use client';

import { useCallback, useState } from 'react';
import { StatusPill } from '@/components/payments/status-pill';
import { num } from '@/lib/money';
import {
  ago,
  BTN_DANGER,
  BTN_PRIMARY,
  Card,
  Chip,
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

export type AdminDeposit = {
  id: string;
  reference: string;
  pay_code: string | null;
  method: string;
  network: string | null;
  amount: number;
  usd_amount: number | null;
  payer_phone: string | null;
  payer_name: string | null;
  pay_to: string | null;
  tx_reference: string | null;
  status: string;
  confirmed_via: 'sms' | 'admin' | null;
  match_rule: string | null;
  admin_note: string | null;
  created_at: string;
  completed_at: string | null;
  user_id: string;
  player: string;
  player_phone: string;
  sms: { id: string; body: string; sender_name: string | null; amount: number | null; created_at: string } | null;
};

type Status = 'open' | 'completed' | 'rejected' | 'all';

const RULES: Record<string, string> = {
  code: 'pay code + amount',
  transaction_id: 'transaction ID + amount',
  name: 'sender name + amount',
  admin: 'matched by an admin',
};

export function DepositsPanel({ onOpenPlayer, onChange }: { onOpenPlayer: (id: string) => void; onChange: () => void }) {
  const [status, setStatus] = useState<Status>('open');
  const [search, setSearch] = useState('');
  const { data, error, reload } = useLoad<AdminDeposit[]>('admin_deposits', { p_status: status, p_search: search || null, p_limit: 100 });
  usePoll(reload);
  const done = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);
  const action = useAction(done);

  return (
    <div className="flex flex-col gap-space-sm">
      <Filters
        value={status}
        onChange={setStatus}
        options={[
          { id: 'open', label: 'Open' },
          { id: 'completed', label: 'Credited' },
          { id: 'rejected', label: 'Rejected' },
          { id: 'all', label: 'All' },
        ]}
      />
      <SearchBox placeholder="Pay code, transaction ID, name or phone" onSearch={setSearch} />
      <ErrorNote message={action.error || (data ? '' : error)} />
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <Empty text={status === 'open' ? 'No open deposits.' : 'No deposits found.'} />
      ) : (
        data.map((d) => <DepositCard key={d.id} deposit={d} action={action} onOpenPlayer={onOpenPlayer} />)
      )}
      {status === 'open' && (
        <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
          MoMo deposits confirm themselves when the payment SMS arrives. Approve by hand only after checking the money is in
          your merchant account; approving credits the player at once.
        </p>
      )}
    </div>
  );
}

function DepositCard({
  deposit: d,
  action,
  onOpenPlayer,
}: {
  deposit: AdminDeposit;
  action: ReturnType<typeof useAction>;
  onOpenPlayer: (id: string) => void;
}) {
  const [amount, setAmount] = useState(String(num(d.amount)));
  const [note, setNote] = useState('');
  const open = d.status === 'awaiting_payment' || d.status === 'pending';
  const busy = action.busy === d.id;
  const crypto = d.method === 'crypto';

  return (
    <Card>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          <MethodBadge method={d.method} />
          <PlayerLink person={{ id: d.user_id, name: d.player, phone: d.player_phone }} onOpen={onOpenPlayer} />
        </div>
        <StatusPill status={d.status} />
      </div>
      <div className="flex items-baseline justify-between gap-space-sm">
        <span className="font-headline-md text-headline-md text-on-surface font-bold tabular-nums">
          {ghs(d.amount)}
          {d.usd_amount ? <span className="ml-1 font-body-sm text-body-sm text-on-surface-variant">(${num(d.usd_amount)})</span> : null}
        </span>
        {!crypto && d.pay_code && (
          <span className="font-mono font-bold text-label-lg text-secondary tracking-wider" title="Pay code">
            {d.pay_code}
          </span>
        )}
      </div>
      <Detail label="Method" value={`${METHOD_NAMES[d.method] ?? d.method}${d.network ? ` · ${d.network}` : ''}`} />
      {d.payer_phone && <Detail label="Paying from" value={d.payer_phone} mono />}
      {d.payer_name && <Detail label="Payer name" value={d.payer_name} />}
      <Detail label="Paid to" value={d.pay_to ?? '—'} mono />
      <Detail label={crypto ? 'Transaction hash' : 'Transaction ID'} value={d.tx_reference ?? 'Not given yet'} mono />
      <Detail label="Requested" value={`${when(d.created_at)} · ${ago(d.created_at)}`} />
      {d.status === 'completed' && (
        <Detail label="Confirmed">
          <span className="flex items-center gap-1 justify-end flex-wrap">
            <Chip tone={d.confirmed_via === 'sms' ? 'good' : 'muted'}>{d.confirmed_via === 'sms' ? 'Auto (SMS)' : 'By admin'}</Chip>
            {d.match_rule && <span className="text-on-surface-variant">{RULES[d.match_rule] ?? d.match_rule}</span>}
          </span>
        </Detail>
      )}
      {d.admin_note && <Detail label="Note" value={d.admin_note} />}
      {d.sms && <p className="rounded bg-surface-container-lowest p-2 font-body-sm text-[12px] text-on-surface-variant whitespace-pre-wrap break-words">{d.sms.body}</p>}

      {open && (
        <div className="grid grid-cols-2 gap-space-xs pt-space-xs">
          <input
            type="number"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="Amount to credit (GHS)"
            className={INPUT}
          />
          <button
            type="button"
            disabled={busy || !(parseFloat(amount) > 0)}
            onClick={() => {
              if (window.confirm(`Credit ${ghs(parseFloat(amount))} to ${d.player}?`)) {
                void action.run(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: true, p_amount: parseFloat(amount) });
              }
            }}
            className={BTN_PRIMARY}
          >
            {busy ? '…' : 'Approve & credit'}
          </button>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (shown to player)" aria-label="Rejection reason" className={INPUT} />
          <button
            type="button"
            disabled={busy}
            onClick={() => void action.run(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: false, p_note: note })}
            className={BTN_DANGER}
          >
            Reject
          </button>
        </div>
      )}
    </Card>
  );
}
