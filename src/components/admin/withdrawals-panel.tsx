'use client';

import { useCallback, useState } from 'react';
import { Icon } from '@/components/icon';
import { StatusPill, withdrawalStatus } from '@/components/payments/status-pill';
import { formatMoney, num } from '@/lib/money';
import { hourText, isUsdtNetwork, NETWORK_NAMES, txLink } from '@/lib/usdt';
import { SECTIONS } from './admin-sections';
import {
  ago,
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_QUIET,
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
  place,
  PlayerLink,
  SearchBox,
  Stat,
  useAction,
  useConfirm,
  useLoad,
  when,
  useMoneyLocked,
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
  /** Automatic USDT (missing before that migration). */
  network?: string | null;
  crypto_amount?: number | null;
  crypto_fee?: number | null;
  /** review: waits for approval; queued: approved; sending: on its way; held / failed: needs a look. */
  crypto_state?: 'review' | 'queued' | 'held' | 'sending' | 'failed' | null;
  crypto_hold?: string | null;
  crypto_txid?: string | null;
  crypto_error?: string | null;
  crypto_approved_at?: string | null;
  /** Requested before the last payout time: sent as soon as it is approved. */
  due_now?: boolean;
  country?: string | null;
  player_status?: string;
  player_since?: string;
  payout_updated_at?: string | null;
  deposits?: number;
  withdrawn?: number;
  wagered?: number;
  won?: number;
  /** What to look at before approving (see FLAG_TEXT). */
  flags?: string[];
};

type Stats = {
  payout_hour: number;
  next_today: boolean;
  review: { count: number; ghs: number; usdt: number; now: number; now_usdt: number; next: number; next_usdt: number };
  momo: { count: number; ghs: number };
  scheduled: { count: number; usdt: number };
  sending: number;
  attention: number;
  paid_today: { count: number; ghs: number; usdt: number };
  declined_today: { count: number; ghs: number };
};

type Status = 'review' | 'approved' | 'paid' | 'rejected' | 'all';

const usdt = (value: unknown) => `${formatMoney(num(value))} USDT`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Still open: can be approved or declined (not on its way, not finished). */
const open = (w: AdminWithdrawal) => w.status === 'pending' && w.crypto_state !== 'sending';
/** Paid by the server once approved (mobile money is paid by hand). */
const approvable = (w: AdminWithdrawal) => w.status === 'pending' && (w.crypto_state === 'review' || w.crypto_state === 'held');

const LIVE = SECTIONS.withdrawals.live;
const NO_ARGS = {};

/** Why the server held a USDT payout, for the reasons stored as a code. */
const HOLD_TEXT: Record<string, string> = {
  withdraw_hold: 'Withdrawals are on hold for this player.',
};

const FLAG_TEXT: Record<string, string> = {
  address_changed: 'Payout address changed just before the request',
  large: 'Large amount',
  no_deposit: 'Has never deposited',
  site_address: "Pays to one of this site's own deposit addresses",
  suspended: 'Account suspended',
};

export function WithdrawalsPanel({ onOpenPlayer, onChange }: { onOpenPlayer: (id: string) => void; onChange: () => void }) {
  const [status, setStatus] = useState<Status>('review');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const confirm = useConfirm();
  const { data, error, reload } = useLoad<AdminWithdrawal[]>(
    'admin_withdrawals',
    { p_status: status, p_search: search || null, p_limit: 200 },
    true,
    { live: LIVE },
  );
  const stats = useLoad<Stats>('admin_withdrawal_stats', NO_ARGS, true, { live: LIVE });
  const reloadStats = stats.reload;
  const reloadAll = useCallback(() => {
    reload();
    reloadStats();
  }, [reload, reloadStats]);
  const done = useCallback(() => {
    reloadAll();
    onChange();
  }, [reloadAll, onChange]);
  const action = useAction(done);
  const locked = useMoneyLocked();

  const rows = data ?? [];
  const selectable = rows.filter(open);
  const chosen = selectable.filter((w) => selected.has(w.id));
  // With nothing ticked, the buttons act on everything shown.
  const target = chosen.length ? chosen : selectable;
  const toApprove = target.filter(approvable);
  const allTicked = selectable.length > 0 && chosen.length === selectable.length;
  const s = stats.data;
  const nextTime = s ? `${hourText(s.payout_hour)} ${s.next_today ? 'today' : 'tomorrow'}` : 'the next payout time';

  const tick = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const show = (next: Status) => {
    setStatus(next);
    setSelected(new Set());
    setMessage('');
  };

  async function approve(list: AdminWithdrawal[]) {
    const auto = list.filter(approvable);
    const byHand = list.filter((w) => !w.network);
    if (!auto.length) {
      setMessage(byHand.length ? 'Mobile money is paid by hand: send it, then mark each one paid.' : 'Nothing here to approve.');
      return;
    }
    const total = auto.reduce((sum, w) => sum + num(w.crypto_amount), 0);
    const ok = await confirm({
      title: auto.length === 1 ? `Approve ${usdt(total)}?` : `Approve ${plural(auto.length, 'USDT payout')}?`,
      body: `${usdt(total)} in total, sent from the payout wallet. This can't be undone once sent.`,
      confirmLabel: auto.length === 1 ? 'Approve' : `Approve ${auto.length}`,
    });
    if (!ok) return;
    const r = await action.run<{ approved: number; skipped: number }>('bulk', 'admin_approve_withdrawals', { p_ids: auto.map((w) => w.id) });
    if (!r) return;
    setSelected(new Set());
    setMessage(
      `Approved ${r.approved}.${byHand.length ? ` ${plural(byHand.length, 'mobile money request')} still to pay by hand.` : ''}` +
        (r.skipped ? ` ${r.skipped} had already changed.` : ''),
    );
  }

  async function decline(list: AdminWithdrawal[], reason: string) {
    if (!list.length) return;
    const total = list.reduce((sum, w) => sum + num(w.amount), 0);
    const ok = await confirm({
      title: list.length === 1 ? 'Decline this withdrawal?' : `Decline ${plural(list.length, 'withdrawal')}?`,
      body: `${ghs(total)} goes back to ${list.length === 1 ? "the player's balance" : "the players' balances"}.${reason.trim() ? ` They see: "${reason.trim()}"` : ''}`,
      confirmLabel: list.length === 1 ? 'Decline & refund' : `Decline ${list.length}`,
      danger: true,
    });
    if (!ok) return;
    const r = await action.run<{ declined: number; skipped: number }>('bulk', 'admin_decline_withdrawals', {
      p_ids: list.map((w) => w.id),
      p_note: reason.trim() || null,
    });
    if (!r) return;
    setSelected(new Set());
    setNote('');
    setMessage(`Declined ${r.declined}: the amounts went back to the players.${r.skipped ? ` ${r.skipped} had already been sent or closed.` : ''}`);
  }

  return (
    <div className="flex flex-col gap-space-sm">
      {s && (
        <div className="grid grid-cols-2 gap-space-xs">
          <Stat
            label="USDT to approve"
            value={`${s.review.count} · ${usdt(s.review.usdt)}`}
            sub={`${s.review.now} sent at once · ${s.review.next} at ${nextTime}`}
            tone={s.review.count > 0 ? 'warn' : undefined}
          />
          <Stat label="Mobile money to pay" value={`${s.momo.count} · ${ghs(s.momo.ghs)}`} sub="Sent by hand, then marked paid" tone={s.momo.count > 0 ? 'warn' : undefined} />
          <Stat label="Approved, not sent yet" value={`${s.scheduled.count} · ${usdt(s.scheduled.usdt)}`} sub={`${s.sending} on the way now`} />
          <Stat label="Need a look" value={String(s.attention)} sub="Held or failed payouts" tone={s.attention > 0 ? 'bad' : undefined} />
          <Stat label="Paid today" value={`${s.paid_today.count} · ${ghs(s.paid_today.ghs)}`} sub={`${usdt(s.paid_today.usdt)} in USDT`} />
          <Stat label="Declined today" value={`${s.declined_today.count} · ${ghs(s.declined_today.ghs)}`} sub="Refunded to the players" />
        </div>
      )}
      <p className="font-body-sm text-body-sm text-on-surface-variant px-1">
        Approved USDT payouts are sent by the server: requests made before {s ? hourText(s.payout_hour) : 'the payout time'} are sent that day (at
        once if it has passed), later ones at {s ? hourText(s.payout_hour) : 'the payout time'} the next day.
      </p>

      <Filters
        value={status}
        onChange={show}
        options={[
          { id: 'review', label: 'To approve' },
          { id: 'approved', label: 'Approved' },
          { id: 'paid', label: 'Paid' },
          { id: 'rejected', label: 'Declined' },
          { id: 'all', label: 'All' },
        ]}
      />
      <SearchBox
        placeholder="Reference, number, name or phone"
        onSearch={(q) => {
          setSearch(q);
          setSelected(new Set());
        }}
      />

      {!locked && selectable.length > 0 && (status === 'review' || status === 'approved') && (
        <div className="rounded-lg bg-surface-container p-space-sm flex flex-col gap-space-xs">
          <label className="flex items-center gap-2 font-label-md text-label-md text-on-surface">
            <input
              type="checkbox"
              checked={allTicked}
              onChange={() => setSelected(allTicked ? new Set() : new Set(selectable.map((w) => w.id)))}
              className="w-4 h-4 accent-primary"
            />
            {allTicked ? `All ${selectable.length} ticked` : chosen.length ? `${chosen.length} of ${selectable.length} ticked` : `Tick all ${selectable.length}`}
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Reason players see if declined (optional)"
            aria-label="Reason for declining"
            maxLength={200}
            className={INPUT}
          />
          <div className={`grid gap-space-xs ${status === 'review' ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {status === 'review' && (
              <button type="button" disabled={action.busy !== null || !toApprove.length} onClick={() => void approve(target)} className={BTN_PRIMARY}>
                {action.busy === 'bulk' ? '…' : chosen.length ? `Approve ${toApprove.length}` : `Approve all (${toApprove.length})`}
              </button>
            )}
            <button type="button" disabled={action.busy !== null} onClick={() => void decline(target, note)} className={BTN_DANGER}>
              {chosen.length ? `Decline ${chosen.length}` : `Decline all (${selectable.length})`}
            </button>
          </div>
          {status === 'review' && target.length > toApprove.length && (
            <p className="font-body-sm text-[11px] leading-snug text-on-surface-variant">
              Mobile money requests aren&apos;t approved here: send the money, then mark each one paid.
            </p>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="font-body-sm text-body-sm text-primary px-1">
          {message}
        </p>
      )}
      <ErrorNote message={action.error || (data ? '' : error)} />

      {!data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty text={status === 'review' ? 'Nothing waiting for you.' : status === 'approved' ? 'No approved payouts waiting.' : 'No withdrawals found.'} />
      ) : (
        rows.map((w) => (
          <WithdrawalCard
            key={w.id}
            withdrawal={w}
            nextTime={nextTime}
            ticked={selected.has(w.id)}
            onTick={!locked && open(w) && (status === 'review' || status === 'approved') ? () => tick(w.id) : undefined}
            action={action}
            onApprove={() => void approve([w])}
            onDecline={(reason) => void decline([w], reason)}
            onOpenPlayer={onOpenPlayer}
          />
        ))
      )}
    </div>
  );
}

function WithdrawalCard({
  withdrawal: w,
  nextTime,
  ticked,
  onTick,
  action,
  onApprove,
  onDecline,
  onOpenPlayer,
}: {
  withdrawal: AdminWithdrawal;
  nextTime: string;
  ticked: boolean;
  onTick?: () => void;
  action: ReturnType<typeof useAction>;
  onApprove: () => void;
  onDecline: (reason: string) => void;
  onOpenPlayer: (id: string) => void;
}) {
  const confirm = useConfirm();
  const locked = useMoneyLocked();
  const [payoutRef, setPayoutRef] = useState('');
  const [note, setNote] = useState('');
  const busy = action.busy !== null;
  const pending = w.status === 'pending';
  const network = isUsdtNetwork(w.network) ? w.network : null;
  const state = pending ? (w.crypto_state ?? null) : null;
  const txid = w.crypto_txid ?? (network ? w.payout_reference : null);
  const flags = w.flags ?? [];
  const neverDeposited = num(w.deposited) <= 0;
  const from = place(w.country);

  return (
    <Card className={ticked ? 'ring-1 ring-primary/70' : ''}>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm min-w-0">
          {onTick && (
            <input type="checkbox" checked={ticked} onChange={onTick} aria-label={`Tick ${w.reference}`} className="w-4 h-4 shrink-0 accent-primary" />
          )}
          <MethodBadge method={w.method} />
          <PlayerLink person={{ id: w.user_id, name: w.player, phone: w.player_phone }} onOpen={onOpenPlayer} />
        </div>
        <StatusPill status={withdrawalStatus(w)} />
      </div>

      <div className="rounded-lg bg-surface-container-high p-space-sm flex flex-col gap-1">
        <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Send</span>
        {network && w.crypto_amount !== null && w.crypto_amount !== undefined ? (
          <>
            <span className="font-headline-md text-headline-md text-primary font-bold tabular-nums">{usdt(w.crypto_amount)}</span>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              {ghs(w.net_amount)} at the rate, less the {formatMoney(num(w.crypto_fee))} USDT network fee · {NETWORK_NAMES[network]}
            </span>
          </>
        ) : (
          <span className="font-headline-md text-headline-md text-primary font-bold tabular-nums">{ghs(w.net_amount)}</span>
        )}
        <span className="flex items-center justify-between gap-space-sm">
          <span className="min-w-0">
            <span className="block font-label-lg text-label-lg text-on-surface font-mono break-all">{w.destination}</span>
            <span className="block font-body-sm text-body-sm text-on-surface-variant">
              {METHOD_NAMES[w.method] ?? w.method}
              {w.account_name ? ` · ${w.account_name}` : ''}
              {w.payout_updated_at ? ` · saved ${ago(w.payout_updated_at)}` : ''}
            </span>
          </span>
          <CopyButton text={w.destination} />
        </span>
      </div>

      {state && (
        <div
          className={`rounded-lg p-space-sm flex flex-col gap-1 ${state === 'failed' ? 'bg-error-container/25' : state === 'held' || state === 'review' ? 'bg-tertiary-container/20' : 'bg-primary/10'}`}
        >
          <span className="font-label-md text-label-md text-on-surface font-bold">
            {state === 'review'
              ? w.due_now
                ? 'Sent as soon as you approve it'
                : `Sent at ${nextTime} once you approve it`
              : state === 'queued'
                ? w.due_now
                  ? 'Approved: sending now'
                  : `Approved: sent at ${nextTime}`
                : state === 'sending'
                  ? 'On its way: confirming on the chain'
                  : state === 'held'
                    ? "The server didn't send it"
                    : 'The payout did not go through'}
          </span>
          {state === 'held' && w.crypto_hold && (
            <span className="font-body-sm text-body-sm text-on-surface">{Object.hasOwn(HOLD_TEXT, w.crypto_hold) ? HOLD_TEXT[w.crypto_hold] : w.crypto_hold}</span>
          )}
          {state === 'failed' && w.crypto_error && <span className="font-body-sm text-body-sm text-on-surface break-words">{w.crypto_error}</span>}
          {state === 'failed' && (
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              Check the transaction on the explorer first. If nothing was sent, retry it (or pay it by hand and mark it paid); otherwise
              decline it.
            </span>
          )}
        </div>
      )}

      {pending && (flags.length > 0 || w.linked.length > 0) && (
        <div className="rounded-lg bg-error-container/25 p-space-sm flex flex-col gap-1">
          <span className="flex items-center gap-1.5 font-label-md text-label-md text-error font-bold">
            <Icon name="warning" className="text-[16px]" />
            Check before approving
          </span>
          {flags.map((f) => (
            <span key={f} className="font-body-sm text-body-sm text-on-surface">
              {FLAG_TEXT[f] ?? f}
              {f === 'large' && network ? ` (${usdt(w.crypto_amount)})` : ''}
            </span>
          ))}
          {w.linked.length > 0 && (
            <span className="font-body-sm text-body-sm text-on-surface">Linked to {plural(w.linked.length, 'other account')}:</span>
          )}
          {w.linked.map((l) => (
            <button key={l.id} type="button" onClick={() => onOpenPlayer(l.id)} className="text-left font-body-sm text-body-sm text-on-surface">
              <span className="underline decoration-white/20 underline-offset-2">{l.name}</span> · {l.phone}
              <span className="text-on-surface-variant"> · same {l.reasons.join(', ')}</span>
              {l.status === 'suspended' && <span className="text-error"> · suspended</span>}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-space-xs">
        <Stat label="Balance now" value={ghs(w.balance)} />
        <Stat label="Deposited" value={neverDeposited ? 'Nothing yet' : ghs(w.deposited)} sub={w.deposits !== undefined ? plural(num(w.deposits), 'deposit') : undefined} tone={neverDeposited ? 'bad' : undefined} />
        <Stat label="Withdrawn before" value={ghs(w.withdrawn ?? 0)} />
        <Stat label="Played" value={ghs(w.wagered ?? 0)} sub={`won ${ghs(w.won ?? 0)}`} />
        <Stat label="Player since" value={w.player_since ? when(w.player_since) : '—'} sub={w.player_since ? ago(w.player_since) : undefined} />
        <Stat label="Country" value={from ?? '—'} sub={w.player_status && w.player_status !== 'active' ? w.player_status : undefined} tone={w.player_status === 'suspended' ? 'bad' : undefined} />
      </div>

      <Detail label="Requested" value={`${ghs(w.amount)} (fee ${ghs(w.fee)})`} />
      <Detail label="Reference" value={w.reference} mono />
      <Detail label="Asked" value={`${when(w.created_at)} · ${ago(w.created_at)}`} />
      {w.crypto_approved_at && <Detail label="Approved" value={`${when(w.crypto_approved_at)} · ${ago(w.crypto_approved_at)}`} />}
      {w.processed_at && <Detail label={w.status === 'paid' ? 'Paid' : 'Closed'} value={when(w.processed_at)} />}
      {network && txid ? (
        <Detail label="Transaction">
          <a href={txLink(network, txid)} target="_blank" rel="noreferrer" className="font-mono text-secondary underline decoration-white/20 underline-offset-2">
            {txid.slice(0, 10)}…{txid.slice(-8)}
          </a>
        </Detail>
      ) : (
        w.payout_reference && <Detail label="Payout ID" value={w.payout_reference} mono />
      )}
      {w.admin_note && <Detail label="Note" value={w.admin_note} />}

      {pending && state !== 'sending' && !locked && (
        <div className="grid grid-cols-2 gap-space-xs pt-space-xs">
          {state === 'review' || state === 'held' ? (
            <button type="button" disabled={busy} onClick={onApprove} className={`${BTN_PRIMARY} col-span-2`}>
              {state === 'held' ? 'Approve again' : 'Approve'}
            </button>
          ) : state === 'failed' ? (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const ok = await confirm({
                  title: 'Retry this payout?',
                  body: 'Only do this if the explorer shows the earlier transaction never went through, or the player is paid twice.',
                  confirmLabel: 'Retry payout',
                  danger: true,
                });
                if (ok) void action.run(w.id, 'admin_crypto_withdrawal', { p_withdrawal: w.id, p_action: 'retry' });
              }}
              className={`${BTN_QUIET} col-span-2`}
            >
              Retry the payout
            </button>
          ) : null}
          {(state === null || state === 'held' || state === 'failed') && (
            <>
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
                onClick={async () => {
                  const what = network ? usdt(w.crypto_amount) : ghs(w.net_amount);
                  const ok = await confirm({
                    title: `Mark ${what} as paid?`,
                    body: `To ${w.destination}. Only once you have sent it yourself: the request closes and the player sees it as paid.`,
                    confirmLabel: 'Mark as paid',
                  });
                  if (ok) void action.run(w.id, 'admin_review_withdrawal', { p_withdrawal: w.id, p_paid: true, p_payout_reference: payoutRef.trim() || null });
                }}
                className={state === null ? BTN_PRIMARY : BTN_QUIET}
              >
                {action.busy === w.id ? '…' : state === null ? 'Mark as paid' : 'Paid by hand'}
              </button>
            </>
          )}
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Reason (shown to player)"
            aria-label="Reason for declining"
            maxLength={200}
            className={INPUT}
          />
          <button type="button" disabled={busy} onClick={() => onDecline(note)} className={BTN_DANGER}>
            Decline &amp; refund
          </button>
        </div>
      )}
    </Card>
  );
}
