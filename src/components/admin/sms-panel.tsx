'use client';

import Link from 'next/link';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Icon } from '@/components/icon';
import { num } from '@/lib/money';
import { SECTIONS } from './admin-sections';
import {
  ago,
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_QUIET,
  Card,
  Chip,
  CopyButton,
  Detail,
  Empty,
  ErrorNote,
  Filters,
  ghs,
  INPUT,
  Loading,
  METHOD_NAMES,
  SearchBox,
  useAction,
  useAdminHref,
  useConfirm,
  useLoad,
  useMoneyLocked,
  when,
} from './admin-ui';
import type { AdminDeposit } from './deposits-panel';
import { Notice, useAdminSettings } from './settings-kit';
import { isPhoneSender, isUnknownSender, senderTrusted } from './settings-rules';

type Sms = {
  id: string;
  sender: string;
  body: string;
  network: string | null;
  amount: number | null;
  transaction_id: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  reference: string | null;
  cross_network: boolean;
  status: 'unmatched' | 'matched' | 'ignored';
  match_rule: string | null;
  note: string | null;
  received_at: string | null;
  created_at: string;
  deposit: { id: string; reference: string; pay_code: string | null; amount: number; player: string } | null;
};

type SmsList = { counts: { unmatched: number; matched: number; ignored: number }; rows: Sms[] };
type Status = 'unmatched' | 'matched' | 'ignored' | 'all';

const RULES: Record<string, string> = {
  code: 'pay code + amount',
  transaction_id: 'transaction ID + amount',
  name: 'sender name + amount',
  admin: 'by an admin',
};

const noSubscribe = () => () => {};
const LIVE = SECTIONS.sms.live;
/** The note momo_sms_ingest leaves on an SMS from a sender that is not on the trusted list. */
const UNTRUSTED = 'untrusted_sender';
/** The note "Mark as checked" leaves: still untrusted, but no longer counted as waiting. */
const UNTRUSTED_CHECKED = 'untrusted_sender_checked';

export function SmsPanel({
  onOpenPlayer,
  onChange,
  untrusted = 0,
}: {
  onOpenPlayer: (id: string) => void;
  onChange: () => void;
  /** SMS from untrusted senders in the last 7 days (admin_overview). */
  untrusted?: number;
}) {
  const [status, setStatus] = useState<Status>('unmatched');
  const [search, setSearch] = useState('');
  const { data, error, reload } = useLoad<SmsList>('admin_sms', { p_status: status, p_search: search || null, p_limit: 100 }, true, { live: LIVE });
  // The trusted senders, to know which untrusted SMS can be restored now.
  const senders = useAdminSettings().values?.momo_senders;
  const done = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);
  const action = useAction(done);
  const total = data ? num(data.counts.unmatched) + num(data.counts.matched) + num(data.counts.ignored) : null;

  return (
    <div className="flex flex-col gap-space-sm">
      <Filters
        value={status}
        onChange={setStatus}
        options={[
          { id: 'unmatched', label: 'Not matched', count: data ? num(data.counts.unmatched) : undefined },
          { id: 'matched', label: 'Matched' },
          { id: 'ignored', label: 'Ignored', count: data ? num(data.counts.ignored) : undefined },
          { id: 'all', label: 'All' },
        ]}
      />
      {untrusted > 0 && status !== 'ignored' && (
        <Notice
          icon="shield"
          action={
            <button type="button" onClick={() => setStatus('ignored')} className="shrink-0 font-label-md text-label-md font-bold underline underline-offset-2">
              Show them
            </button>
          }
        >
          {untrusted === 1 ? '1 payment SMS' : `${untrusted} payment SMS`} from senders you don&apos;t trust came in over the last 7 days. They
          confirmed nothing.
        </Notice>
      )}
      <SearchBox placeholder="Search the SMS text or sender" onSearch={setSearch} />
      <ErrorNote message={action.error || (data ? '' : error)} />
      {total === 0 && <ForwarderSetup />}
      {!data ? (
        <Loading />
      ) : data.rows.length === 0 ? (
        total === 0 ? null : (
          <Empty
            text={status !== 'unmatched' ? 'No SMS found.' : untrusted > 0 ? 'Every payment SMS from a trusted sender is matched.' : 'Every payment SMS is matched.'}
          />
        )
      ) : (
        data.rows.map((s) => <SmsCard key={s.id} sms={s} senders={senders} action={action} onOpenPlayer={onOpenPlayer} />)
      )}
      {total !== null && total > 0 && (
        <details className="rounded-lg bg-surface-container-low px-space-md py-space-sm">
          <summary className="font-label-md text-label-md text-on-surface-variant cursor-pointer">How SMS confirmation works</summary>
          <ForwarderSetup bare />
        </details>
      )}
    </div>
  );
}

function SmsCard({
  sms: s,
  senders,
  action,
  onOpenPlayer,
}: {
  sms: Sms;
  /** The trusted sender list (momo_senders), when loaded. */
  senders: unknown;
  action: ReturnType<typeof useAction>;
  onOpenPlayer: (id: string) => void;
}) {
  const confirm = useConfirm();
  const locked = useMoneyLocked();
  const [matching, setMatching] = useState(false);
  const [note, setNote] = useState('');
  const [trusted, setTrusted] = useState(false);
  const busy = action.busy === s.id;
  const checked = s.note === UNTRUSTED_CHECKED;
  const untrusted = s.status === 'ignored' && (s.note === UNTRUSTED || checked);
  const phone = isPhoneSender(s.sender);
  const unknown = isUnknownSender(s.sender);
  // Trusted since this SMS came in: just now on this card, or in Deposit settings.
  const trustedNow = !phone && !unknown && (trusted || senderTrusted(senders, s.sender));
  // The server matches a restored SMS only when its sender is trusted (older databases, with no
  // trusted list, match any).
  const restorable = trustedNow || (!Array.isArray(senders) && !untrusted);

  const trust = async () => {
    const ok = await confirm({
      title: `Trust "${s.sender}"?`,
      body: "SMS from this sender will confirm deposits by themselves. Only trust your mobile money network's own sender name, exactly as it shows on the merchant phone.",
      confirmLabel: 'Trust this sender',
      danger: true,
    });
    if (!ok) return;
    const r = await action.run<{ senders: string[] }>(s.id, 'admin_trust_sms_sender', { p_sender: s.sender });
    if (r) setTrusted(true);
  };

  const restore = async () => {
    const ok = await confirm({
      title: 'Restore this SMS and match it again?',
      body: 'It goes back to Not matched and is checked against the open deposits at once. If it fits one, that deposit is credited straight away.',
      confirmLabel: 'Restore',
    });
    if (ok) void action.run(s.id, 'admin_set_sms_status', { p_sms: s.id, p_status: 'unmatched' });
  };

  return (
    <Card>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="min-w-0">
          <p className="font-label-lg text-label-lg text-on-surface font-semibold">
            {s.amount !== null ? ghs(s.amount) : 'No amount'}
            {s.network && <span className="ml-1.5 font-body-sm text-body-sm text-on-surface-variant">{METHOD_NAMES[s.network] ?? s.network}</span>}
          </p>
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            From {s.sender} · {when(s.received_at ?? s.created_at)} · {ago(s.created_at)}
          </p>
        </div>
        <Chip tone={s.status === 'matched' ? 'good' : untrusted ? 'warn' : s.status === 'ignored' ? 'muted' : 'warn'}>
          {s.status === 'matched' ? 'Matched' : untrusted ? 'Untrusted sender' : s.status === 'ignored' ? 'Ignored' : 'Not matched'}
        </Chip>
      </div>
      <p className="rounded bg-surface-container-lowest p-2 font-body-sm text-[12px] text-on-surface whitespace-pre-wrap break-words">{s.body}</p>
      <div className="grid grid-cols-2 gap-x-space-md gap-y-0.5">
        <Detail label="Sender" value={s.sender_name ?? '—'} />
        <Detail label="Phone" value={s.sender_phone ?? '—'} mono />
        <Detail label="Txn ID" value={s.transaction_id ?? '—'} mono />
        <Detail label="Reference" value={s.reference ?? (s.cross_network ? 'Other network' : '—')} mono />
      </div>
      {s.deposit && (
        <Detail label="Deposit">
          <span>
            {s.deposit.pay_code ?? s.deposit.reference} · {s.deposit.player} · {ghs(s.deposit.amount)}
            {s.match_rule && <span className="text-on-surface-variant"> · {RULES[s.match_rule] ?? s.match_rule}</span>}
          </span>
        </Detail>
      )}
      {untrusted ? (
        <div className="rounded bg-tertiary/10 p-space-sm flex flex-col gap-space-xs">
          <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-on-surface">
            <Icon name="shield" className="text-[16px] text-tertiary shrink-0 mt-0.5" />
            {unknown ? (
              <span>
                Ignored: <strong>sender unknown</strong>. This SMS came without the name or number it was sent from, so it confirmed nothing.
              </span>
            ) : (
              <span>
                Ignored: <strong>untrusted sender</strong>. &ldquo;{s.sender}&rdquo; {trustedNow ? "wasn't" : 'is not'} on your list of trusted SMS
                senders{trustedNow ? ' when this came in' : ''}, so this message confirmed nothing.
              </span>
            )}
          </p>
          {unknown ? (
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              Your SMS forwarder app didn&apos;t send who the SMS is from, so it can&apos;t be checked or trusted. In the forwarder app, make
              sure each SMS is sent with its sender (the From field), not just the text.
            </p>
          ) : phone ? (
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              It came from a phone number, which is never trusted: anyone can send an SMS from a phone.
            </p>
          ) : trustedNow ? (
            <p role="status" className="font-body-sm text-body-sm text-primary">
              {trusted ? 'Trusted.' : `“${s.sender}” is trusted now.`} New SMS from it confirm deposits by themselves. Restore this one to match
              it.
            </p>
          ) : locked ? null : (
            <button type="button" disabled={busy} onClick={() => void trust()} className={`${BTN_QUIET} self-start`}>
              <Icon name="verified_user" className="text-[16px]" />
              Trust this sender
            </button>
          )}
          {checked && <p className="font-body-sm text-[12px] text-on-surface-variant">Marked as checked: it no longer counts as waiting.</p>}
        </div>
      ) : (
        s.note && (
          <Detail label="Note" value={s.note === UNTRUSTED || checked ? "Its sender wasn't trusted when it came in" : s.note} />
        )
      )}

      {s.status === 'unmatched' && !matching && !locked && (
        <div className="grid grid-cols-[1fr_auto_auto] gap-space-xs pt-space-xs">
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label="Note" className={INPUT} />
          <button type="button" disabled={busy} onClick={() => void action.run(s.id, 'admin_set_sms_status', { p_sms: s.id, p_status: 'ignored', p_note: note })} className={BTN_DANGER}>
            Ignore
          </button>
          <button type="button" disabled={busy} onClick={() => setMatching(true)} className={BTN_PRIMARY}>
            Match…
          </button>
        </div>
      )}
      {s.status === 'ignored' && !matching && !locked && (
        <div className="flex flex-wrap gap-space-xs">
          {/* An SMS goes back for automatic matching only when its sender is trusted. */}
          {restorable ? (
            <button type="button" disabled={busy} onClick={() => void restore()} className={BTN_QUIET}>
              <Icon name="refresh" className="text-[16px]" />
              Restore and try matching again
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => setMatching(true)} className={BTN_QUIET}>
              <Icon name="link" className="text-[16px]" />
              Match by hand…
            </button>
          )}
          {untrusted && !checked && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void action.run(s.id, 'admin_set_sms_status', { p_sms: s.id, p_status: 'ignored', p_note: UNTRUSTED_CHECKED })}
              className={BTN_QUIET}
            >
              <Icon name="check" className="text-[16px]" />
              Mark as checked
            </button>
          )}
        </div>
      )}
      {matching && (
        <MatchPicker sms={s} untrusted={untrusted || !restorable} action={action} onClose={() => setMatching(false)} onOpenPlayer={onOpenPlayer} />
      )}
    </Card>
  );
}

/** Open MoMo deposits to confirm with this SMS, those for the same amount first. */
function MatchPicker({
  sms,
  untrusted,
  action,
  onClose,
  onOpenPlayer,
}: {
  sms: Sms;
  /** From a sender that isn't trusted: anyone could have written it. */
  untrusted: boolean;
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onOpenPlayer: (id: string) => void;
}) {
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const { data, error } = useLoad<AdminDeposit[]>('admin_deposits', { p_status: 'open', p_search: search || null, p_limit: 100 }, true, { live: LIVE });
  const rows = (data ?? [])
    .filter((d) => d.method !== 'crypto')
    .sort((a, b) => Number(num(b.amount) === num(sms.amount)) - Number(num(a.amount) === num(sms.amount)));

  return (
    <div className="flex flex-col gap-space-xs rounded-lg bg-surface-container-high p-space-sm">
      <div className="flex items-center justify-between">
        <span className="font-label-md text-label-md text-on-surface font-bold">Confirm which deposit?</span>
        <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant">
          <Icon name="close" className="text-[18px]" />
        </button>
      </div>
      <SearchBox placeholder="Pay code, name or phone" onSearch={setSearch} />
      <ErrorNote message={data ? '' : error} />
      {!data ? (
        <div className="h-16 rounded bg-surface-container animate-pulse" />
      ) : rows.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant p-2">No open MoMo deposits.</p>
      ) : (
        rows.map((d) => {
          const same = num(d.amount) === num(sms.amount);
          return (
            <div key={d.id} className="flex items-center justify-between gap-space-sm rounded bg-surface-container p-2">
              <button type="button" onClick={() => onOpenPlayer(d.user_id)} className="min-w-0 text-left">
                <span className="block font-label-md text-label-md text-on-surface truncate">
                  {d.pay_code ?? d.reference} · {d.player}
                </span>
                <span className="block font-body-sm text-body-sm text-on-surface-variant truncate">
                  <span className={same ? 'text-primary font-semibold' : 'text-tertiary font-semibold'}>{ghs(d.amount)}</span> ·{' '}
                  {METHOD_NAMES[d.method] ?? d.method}
                  {d.payer_name ? ` · ${d.payer_name}` : ''} · {ago(d.created_at)}
                </span>
              </button>
              <button
                type="button"
                disabled={action.busy === sms.id}
                onClick={async () => {
                  const credit = sms.amount !== null ? ghs(sms.amount) : ghs(d.amount);
                  const ok = await confirm({
                    title: `Credit ${credit} to ${d.player}?`,
                    body: `${untrusted ? "This SMS is from a sender you don't trust, and anyone can fake one: check the money is in your merchant account first. " : ''}This SMS confirms deposit ${d.pay_code ?? d.reference}${sms.amount !== null && num(sms.amount) !== num(d.amount) ? `, which asked for ${ghs(d.amount)}` : ''}. The player can spend it at once.`,
                    confirmLabel: 'Match & credit',
                    danger: untrusted,
                  });
                  if (ok) void action.run(sms.id, 'admin_match_sms', { p_sms: sms.id, p_deposit: d.id });
                }}
                className={`${BTN_PRIMARY} h-8 shrink-0`}
              >
                Match
              </button>
            </div>
          );
        })
      )}
      <p className="font-body-sm text-[11px] text-on-surface-variant">The player is credited the amount in the SMS.</p>
    </div>
  );
}

/** How to send the merchant phones' SMS here. */
function ForwarderSetup({ bare }: { bare?: boolean }) {
  const adminHref = useAdminHref();
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  const url = `${origin}/api/momo/sms`;
  const body = (
    <div className="flex flex-col gap-space-xs font-body-sm text-body-sm text-on-surface-variant">
      <p>
        Deposits confirm themselves when the phone that holds your MoMo merchant number forwards the payment SMS here. On
        each of those Android phones, install an SMS forwarder app (for example “SMS Forwarder” or “SMS to URL Forwarder”)
        and add a rule that sends every SMS from MobileMoney / T-CASH / AT Money to:
      </p>
      <div className="flex items-center justify-between gap-space-sm rounded bg-surface-container-lowest p-2">
        <code className="font-mono text-[12px] text-on-surface break-all">{url}</code>
        <CopyButton text={url} />
      </div>
      <p>
        Method POST, with the header <code className="font-mono text-on-surface">X-Webhook-Secret</code> set to the{' '}
        <code className="font-mono text-on-surface">MOMO_WEBHOOK_SECRET</code> from the server settings (or add{' '}
        <code className="font-mono text-on-surface">?secret=…</code> to the address if the app can’t set headers).
      </p>
      <p>
        Make sure the app sends who each SMS is from (the From or sender field), not just the text. Only SMS from your{' '}
        <Link href={adminHref('?s=payments')} className="text-secondary font-semibold underline underline-offset-2">
          trusted senders
        </Link>{' '}
        confirm deposits; any other SMS is kept here as from an untrusted sender.
      </p>
      <p>
        A payment matches a deposit by its pay code and amount, by the transaction ID the player gave and the amount, or,
        for transfers from another network, by the sender’s full name and amount. Anything that doesn’t match waits here.
      </p>
    </div>
  );
  if (bare) return <div className="pt-space-sm">{body}</div>;
  return (
    <Card>
      <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
        <Icon name="phonelink_ring" className="text-[20px] text-primary" />
        No payment SMS received yet
      </h2>
      {body}
    </Card>
  );
}
