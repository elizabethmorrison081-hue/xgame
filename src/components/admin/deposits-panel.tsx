'use client';

import { useCallback, useState } from 'react';
import { Icon } from '@/components/icon';
import { StatusPill } from '@/components/payments/status-pill';
import { num } from '@/lib/money';
import { SECTIONS } from './admin-sections';
import {
  ago,
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_QUIET,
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
  useConfirm,
  useLoad,
  when,
  useMoneyLocked,
} from './admin-ui';
import { wholeIn } from './ops-format';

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
  const { data, error, reload } = useLoad<AdminDeposit[]>(
    'admin_deposits',
    { p_status: status, p_search: search || null, p_limit: 100 },
    true,
    { live: SECTIONS.deposits.live },
  );
  const done = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);
  const action = useAction(done);
  const locked = useMoneyLocked();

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
        <>
          <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
            MoMo deposits confirm themselves when the payment SMS arrives. Approve by hand only after checking the money is in
            your merchant account; approving credits the player at once.
          </p>
          {!locked && <StaleCleanup onDone={done} />}
        </>
      )}
    </div>
  );
}

const HOURS_MIN = 1;
const HOURS_MAX = 720;

/** Cancels deposit requests nobody paid, so the open list only shows what may still arrive. */
function StaleCleanup({ onDone }: { onDone: () => void }) {
  const confirm = useConfirm();
  const action = useAction(onDone);
  const [hours, setHours] = useState('24');
  const [message, setMessage] = useState('');
  const n = wholeIn(hours, HOURS_MIN, HOURS_MAX);

  const run = async () => {
    if (n === null) return;
    setMessage('');
    const ok = await confirm({
      title: `Cancel unpaid requests older than ${n} ${n === 1 ? 'hour' : 'hours'}?`,
      body: 'Deposit requests still waiting for payment after this long are cancelled. If a player pays one of them anyway, the payment SMS shows under Payment SMS for you to check.',
      confirmLabel: 'Cancel requests',
      danger: true,
    });
    if (!ok) return;
    // Newer databases never cancel a request that can still be paid by SMS: `hours` is what they used.
    const r = await action.run<{ cancelled: number; hours?: number }>('stale', 'admin_cancel_stale_deposits', { p_hours: n });
    if (r) {
      const c = num(r.cancelled);
      const used = num(r.hours, n);
      const cancelled = c > 0 ? `Cancelled ${c} unpaid ${c === 1 ? 'request' : 'requests'}` : '';
      setMessage(
        used > n
          ? `${cancelled ? `${cancelled} older than ${used} hours` : `Nothing older than ${used} hours was waiting`}. Newer requests can still be paid and confirmed by SMS, so they were kept.`
          : `${cancelled || 'Nothing that old was waiting'}.`,
      );
    }
  };

  return (
    <Card>
      <h3 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
        <Icon name="event_busy" className="text-[18px] text-on-surface-variant" />
        Clean up unpaid requests
      </h3>
      <p className="font-body-sm text-body-sm text-on-surface-variant">Cancel requests that are still waiting for payment after some time.</p>
      <div className="flex flex-wrap items-end gap-space-xs">
        <label className="flex flex-col gap-1 w-32">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Older than (hours)</span>
          <input
            type="number"
            inputMode="numeric"
            min={HOURS_MIN}
            max={HOURS_MAX}
            step={1}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            aria-invalid={n === null}
            className={`${INPUT}${n === null ? ' ring-1 ring-error/70' : ''}`}
          />
        </label>
        <button type="button" disabled={n === null || action.busy !== null} onClick={() => void run()} className={BTN_QUIET}>
          {action.busy ? <Icon name="progress_activity" className="text-[16px] animate-spin" /> : <Icon name="cancel" className="text-[16px]" />}
          Cancel unpaid requests
        </button>
      </div>
      {n === null && <p className="font-body-sm text-body-sm text-error">Use a whole number of hours from 1 to 720 (30 days).</p>}
      <ErrorNote message={action.error} />
      {message && (
        <p role="status" className="font-body-sm text-body-sm text-primary">
          {message}
        </p>
      )}
    </Card>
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
  const confirm = useConfirm();
  const locked = useMoneyLocked();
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

      {open && !locked && (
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
            onClick={async () => {
              const value = parseFloat(amount);
              const ok = await confirm({
                title: `Credit ${ghs(value)} to ${d.player}?`,
                body:
                  value !== num(d.amount)
                    ? `They asked to deposit ${ghs(d.amount)}. Only credit what is in your merchant account.`
                    : 'Only once the money is in your merchant account: the player can spend it at once.',
                confirmLabel: 'Approve & credit',
              });
              if (ok) void action.run(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: true, p_amount: value });
            }}
            className={BTN_PRIMARY}
          >
            {busy ? '…' : 'Approve & credit'}
          </button>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (shown to player)" aria-label="Rejection reason" className={INPUT} />
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const ok = await confirm({
                title: 'Reject this deposit?',
                body: `Nothing is credited to ${d.player}.${note.trim() ? ` They see: "${note.trim()}"` : ''}`,
                confirmLabel: 'Reject',
                danger: true,
              });
              if (ok) void action.run(d.id, 'admin_review_deposit', { p_deposit: d.id, p_approve: false, p_note: note });
            }}
            className={BTN_DANGER}
          >
            Reject
          </button>
        </div>
      )}
    </Card>
  );
}
