'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import {
  ago,
  BTN_QUIET,
  Card,
  Chip,
  Empty,
  ErrorNote,
  INPUT,
  Loading,
  place,
  PlayerLink,
  type PersonRef,
  useAction,
  useLoad,
  when,
} from './admin-ui';
import type { SettingRow } from './settings-panel';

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

const MODES = [
  {
    id: 'strict',
    title: 'Strict: one account per device',
    text: 'Refuses a second account on the same phone or computer, even from another browser. Two identical phone models can look the same, so a rare player may need you to allow their device below.',
  },
  {
    id: 'balanced',
    title: 'Balanced',
    text: 'Refuses a second account in the same browser or with the same device id. Someone switching browsers on one phone can get a second account.',
  },
] as const;

export function DevicesPanel({ onOpenPlayer }: { onOpenPlayer: (id: string) => void }) {
  const settings = useLoad<SettingRow[]>('admin_settings');
  const blocks = useLoad<Block[]>('admin_device_blocks', { p_limit: 100 });
  const modeAction = useAction(settings.reload);
  const allowAction = useAction(blocks.reload);
  const mode = settings.data?.find((s) => s.key === 'device_lock_mode')?.value ?? 'strict';

  return (
    <div className="flex flex-col gap-space-sm">
      <Card>
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Accounts per device</h2>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            disabled={!settings.data || modeAction.busy !== null}
            onClick={() => {
              if (mode !== m.id) void modeAction.run('mode', 'admin_update_setting', { p_key: 'device_lock_mode', p_value: m.id });
            }}
            aria-pressed={mode === m.id}
            className={`rounded-lg p-space-sm flex items-start gap-space-sm text-left transition-all ${mode === m.id ? 'bg-surface-container-high ring-1 ring-primary/60' : 'bg-surface-container-low'}`}
          >
            <Icon name={mode === m.id ? 'check_circle' : 'lock'} className={`text-[20px] mt-0.5 ${mode === m.id ? 'text-primary' : 'text-on-surface-variant'}`} filled={mode === m.id} />
            <span>
              <span className="block font-label-lg text-label-lg text-on-surface font-semibold">{m.title}</span>
              <span className="block font-body-sm text-body-sm text-on-surface-variant">{m.text}</span>
            </span>
          </button>
        ))}
        <ErrorNote message={modeAction.error || (settings.data ? '' : settings.error)} />
      </Card>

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

function BlockCard({ block: b, action, onOpenPlayer }: { block: Block; action: ReturnType<typeof useAction>; onOpenPlayer: (id: string) => void }) {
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
            onClick={() => {
              if (window.confirm('Allow another account on this device? Only do this if you are sure it is a different person.')) {
                void action.run(String(b.id), 'admin_allow_device', { p_event: b.id, p_note: note });
              }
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
