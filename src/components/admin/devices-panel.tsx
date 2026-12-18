'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@/components/icon';
import { num } from '@/lib/money';
import { SECTIONS } from './admin-sections';
import {
  ago,
  BTN_DANGER,
  BTN_QUIET,
  Card,
  Chip,
  Empty,
  ErrorNote,
  INPUT,
  Loading,
  type PersonRef,
  place,
  PlayerLink,
  useAction,
  useAdminHref,
  useConfirm,
  useLoad,
  when,
} from './admin-ui';

type Block = {
  id: number;
  event: 'signup_blocked' | 'login_blocked';
  reason: string;
  created_at: string;
  ip: string | null;
  browser: string | null;
  os: string | null;
  screen: number[] | null;
  /** Where the attempt came from (the server's lookup of the address). */
  country: string | null;
  /** The phone number's country, on sign-ups. */
  phone_country: string | null;
  user: PersonRef | null;
  /** The account the device belongs to (device_taken only). */
  holder: PersonRef | null;
  allowed: boolean;
};

/** A device let through the one-account-per-device check (admin_device_allows). */
type Allow = { key: string; note: string | null; created_by_name: string | null; created_at: string };

const LIVE = SECTIONS.devices.live;
const NO_ARGS = {};
const SHOW_ALLOWS = 5;

export function DevicesPanel({ onOpenPlayer }: { onOpenPlayer: (id: string) => void }) {
  const adminHref = useAdminHref();
  const blocks = useLoad<Block[]>('admin_device_blocks', { p_limit: 100 }, true, { live: LIVE });
  const allowAction = useAction(blocks.reload);

  return (
    <div className="flex flex-col gap-space-sm">
      <p className="flex items-start gap-1.5 px-1 font-body-sm text-body-sm text-on-surface-variant">
        <Icon name="info" className="text-[16px] shrink-0 mt-0.5" />
        <span>
          How many accounts one device may have (strict or balanced) is set in{' '}
          <Link href={adminHref('?s=security')} className="font-semibold text-secondary underline decoration-white/20 underline-offset-2">
            {SECTIONS.security.label}
          </Link>
          .
        </span>
      </p>

      <AllowedDevices />

      <h2 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider px-1 pt-space-xs">Refused sign-ups and logins</h2>
      <ErrorNote message={allowAction.error || (blocks.data ? '' : blocks.error)} />
      {!blocks.data ? (
        <Loading />
      ) : blocks.data.length === 0 ? (
        <Empty text="No sign-up or login has been refused yet." icon="verified_user" />
      ) : (
        blocks.data.map((b) => <BlockCard key={b.id} block={b} action={allowAction} onOpenPlayer={onOpenPlayer} />)
      )}
    </div>
  );
}

/** Devices an admin let through, with Revoke. */
function AllowedDevices() {
  const confirm = useConfirm();
  const { data, error, code, reload } = useLoad<Allow[]>('admin_device_allows', NO_ARGS, true, { live: LIVE });
  const action = useAction(reload);
  const [all, setAll] = useState(false);
  const rows = Array.isArray(data) ? data : [];
  const shown = all ? rows : rows.slice(0, SHOW_ALLOWS);

  const revoke = async (a: Allow) => {
    const ok = await confirm({
      title: 'Revoke this allowed device?',
      body: 'The device goes back to the normal check: another account on it is refused again. Accounts already using it are not logged out.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (ok) await action.run<{ removed: number }>(a.key, 'admin_revoke_device_allow', { p_key: a.key });
  };

  return (
    <Card>
      <div className="flex items-center justify-between gap-space-sm">
        <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
          <Icon name="verified_user" className="text-[18px] text-primary" />
          Allowed devices
        </h2>
        {rows.length > 0 && <span className="font-label-md text-label-md text-on-surface-variant tabular-nums">{rows.length}</span>}
      </div>
      <p className="font-body-sm text-body-sm text-on-surface-variant">Devices you let a second account use. Revoke one to apply the normal check again.</p>
      {code === 'database_not_ready' ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">This list needs the latest database update.</p>
      ) : !data ? (
        error ? <ErrorNote message={error} /> : <div className="h-12 rounded bg-surface-container-high animate-pulse" />
      ) : rows.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">None yet. Use “Allow device” on a refused sign-up or login below.</p>
      ) : (
        <>
          <ErrorNote message={action.error} />
          <ul className="flex flex-col divide-y divide-white/5">
            {shown.map((a) => (
              <li key={a.key} className="py-1.5 flex items-center justify-between gap-space-sm">
                <span className="min-w-0">
                  <span className="block font-label-md text-label-md text-on-surface break-words">{a.note?.trim() || 'No note'}</span>
                  <span className="block font-body-sm text-[11px] text-on-surface-variant truncate">
                    {a.created_by_name ? `By ${a.created_by_name} · ` : ''}
                    {ago(a.created_at)} · <span className="font-mono">{a.key.length > 14 ? `${a.key.slice(0, 12)}…` : a.key}</span>
                  </span>
                </span>
                <button type="button" disabled={action.busy !== null} onClick={() => void revoke(a)} className={`${BTN_DANGER} h-8 shrink-0`}>
                  {action.busy === a.key ? '…' : 'Revoke'}
                </button>
              </li>
            ))}
          </ul>
          {rows.length > SHOW_ALLOWS && (
            <button type="button" onClick={() => setAll((v) => !v)} className={`${BTN_QUIET} h-8 self-start`}>
              {all ? 'Show fewer' : `Show all ${num(rows.length)}`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

function BlockCard({ block: b, action, onOpenPlayer }: { block: Block; action: ReturnType<typeof useAction>; onOpenPlayer: (id: string) => void }) {
  const confirm = useConfirm();
  const [note, setNote] = useState('');
  const device = [b.os, b.browser, b.screen ? b.screen.join('×') : null].filter(Boolean).join(' · ') || 'Unknown device';
  if (b.reason === 'country_mismatch') {
    return (
      <Card>
        <p className="font-label-lg text-label-lg text-on-surface font-semibold">Sign-up refused: phone from another country</p>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          {when(b.created_at)} · {ago(b.created_at)}
          {b.ip ? ` · ${b.ip}` : ''}
        </p>
        <p className="font-body-sm text-body-sm text-on-surface-variant">{device}</p>
        <div className="flex items-center justify-between gap-space-sm">
          <span className="font-body-sm text-body-sm text-on-surface-variant shrink-0">Phone number from</span>
          <span className="font-label-md text-label-md text-on-surface truncate">{place(b.phone_country) ?? 'Unknown'}</span>
        </div>
        <div className="flex items-center justify-between gap-space-sm">
          <span className="font-body-sm text-body-sm text-on-surface-variant shrink-0">Connecting from</span>
          <span className="font-label-md text-label-md text-on-surface truncate">{place(b.country) ?? 'Unknown'}</span>
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <div className="flex items-start justify-between gap-space-sm">
        <div className="min-w-0">
          <p className="font-label-lg text-label-lg text-on-surface font-semibold">{b.event === 'signup_blocked' ? 'Sign-up refused' : 'Login refused'}</p>
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {when(b.created_at)} · {ago(b.created_at)}
            {b.ip ? ` · ${b.ip}` : ''}
            {b.country ? ` · ${place(b.country)}` : ''}
          </p>
          <p className="font-body-sm text-body-sm text-on-surface-variant">{device}</p>
        </div>
        {b.allowed && <Chip tone="good">Allowed</Chip>}
      </div>
      {b.user && (
        <div className="flex items-center justify-between gap-space-sm">
          <span className="font-body-sm text-body-sm text-on-surface-variant shrink-0">Tried to use</span>
          <PlayerLink person={b.user} onOpen={onOpenPlayer} />
        </div>
      )}
      <div className="flex items-center justify-between gap-space-sm">
        <span className="font-body-sm text-body-sm text-on-surface-variant shrink-0">Device belongs to</span>
        <PlayerLink person={b.holder} onOpen={onOpenPlayer} />
      </div>
      {!b.allowed && (
        <div className="grid grid-cols-[1fr_auto] gap-space-xs pt-space-xs">
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (e.g. family phone)" aria-label="Note" className={INPUT} />
          <button
            type="button"
            disabled={action.busy !== null}
            onClick={async () => {
              const ok = await confirm({
                title: 'Allow another account on this device?',
                body: 'Only if you are sure it is a different person, like a family phone. You can revoke it later under Allowed devices.',
                confirmLabel: 'Allow device',
              });
              if (ok) void action.run(String(b.id), 'admin_allow_device', { p_event: b.id, p_note: note });
            }}
            className={BTN_QUIET}
          >
            Allow device
          </button>
        </div>
      )}
    </Card>
  );
}
