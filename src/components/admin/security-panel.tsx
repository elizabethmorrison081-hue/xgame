'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useApp } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { SECTIONS } from './admin-sections';
import { BTN_PRIMARY, Card, Chip, ErrorNote, Field, SearchBox, useAction, useAdminHref, useConfirm, useLoad } from './admin-ui';
import {
  CardHead,
  chars,
  checkInt,
  More,
  Notice,
  numOr,
  NumInput,
  obj,
  parse,
  Row,
  SettingCard,
  SettingsState,
  Switch,
  text,
  TextBox,
  useAdminSettings,
  useSettingForm,
  type FormSpec,
  type SettingsApi,
} from './settings-kit';

// ---- Sign-ups open or paused --------------------------------------------------------------------

type SignupForm = { open: boolean; message: string };

const SIGNUPS: FormSpec<SignupForm> = {
  keys: ['signup_status'],
  read: (v) => {
    const s = obj(v.signup_status);
    return { open: s.open !== false, message: text(s.message) };
  },
  write: (f, v) => [['signup_status', { ...obj(v.signup_status), open: f.open, message: f.message.trim() }]],
  check: (f) => (chars(f.message.trim()) > 200 ? 'Message: 200 characters at most.' : ''),
  confirm: (f, v) =>
    !f.open && obj(v.signup_status).open !== false
      ? {
          title: 'Pause sign-ups?',
          body: 'New players can’t create an account until you open sign-ups again. Players who already have an account can still log in and play.',
          confirmLabel: 'Pause sign-ups',
          danger: true,
        }
      : null,
};

// ---- Sign-up checks -----------------------------------------------------------------------------

type ChecksForm = { countryMatch: boolean; perNetwork: string };

const CHECKS: FormSpec<ChecksForm> = {
  keys: ['signup_country_match', 'signup_max_per_ip_per_day'],
  read: (v) => ({ countryMatch: v.signup_country_match === true, perNetwork: text(v.signup_max_per_ip_per_day) }),
  write: (f) => [
    ['signup_country_match', f.countryMatch],
    ['signup_max_per_ip_per_day', parse(f.perNetwork)],
  ],
  check: (f) => checkInt(f.perNetwork, 1, 10000, 'Sign-ups per network'),
};

// ---- Accounts per device (moved here from Devices) ----------------------------------------------

type LockMode = 'strict' | 'balanced';

const MODES: { id: LockMode; title: string; text: string }[] = [
  {
    id: 'strict',
    title: 'Strict: one account per device',
    text: 'Refuses a second account on the same phone or computer, even from another browser. Two identical phone models can look the same, so a rare player may need you to allow their device (Devices).',
  },
  {
    id: 'balanced',
    title: 'Balanced',
    text: 'Refuses a second account in the same browser or with the same device id. Someone switching browsers on one phone can get a second account.',
  },
];

const DEVICES: FormSpec<{ mode: LockMode }> = {
  keys: ['device_lock_mode'],
  read: (v) => ({ mode: v.device_lock_mode === 'balanced' ? 'balanced' : 'strict' }),
  write: (f) => [['device_lock_mode', f.mode]],
};

// ---- Admin sessions -----------------------------------------------------------------------------

const SESSIONS: FormSpec<{ hours: string }> = {
  keys: ['admin_security'],
  read: (v) => ({ hours: text(numOr(obj(v.admin_security).session_hours, 12)) }),
  write: (f, v) => [['admin_security', { ...obj(v.admin_security), session_hours: parse(f.hours) }]],
  check: (f) => checkInt(f.hours, 1, 720, 'Hours'),
};

/** Sign-ups, the phone country and network checks, device lock, admin sessions and the owner. */
export function SecurityPanel() {
  const s = useAdminSettings(SECTIONS.security.live);
  if (!s.values) return <SettingsState error={s.error} />;
  return <Forms api={{ values: s.values, remember: s.remember, reload: s.reload }} />;
}

function Forms({ api }: { api: SettingsApi }) {
  const adminHref = useAdminHref();
  const signups = useSettingForm(api, SIGNUPS);
  const checks = useSettingForm(api, CHECKS);
  const devices = useSettingForm(api, DEVICES);
  const sessions = useSettingForm(api, SESSIONS);

  return (
    <div className="flex flex-col gap-space-md">
      {/* Old "Support & security" links land here; the support contacts moved. */}
      <Notice
        icon="support_agent"
        tone="muted"
        action={
          <Link href={adminHref('?s=app')} className="shrink-0 font-label-md text-label-md font-bold text-secondary underline underline-offset-2">
            Open
          </Link>
        }
      >
        Support contacts (WhatsApp, Telegram, live chat) are in App &amp; content.
      </Notice>
      <SettingCard
        form={signups}
        icon="person_add"
        title="Sign-ups"
        help="Pause new accounts for a while, e.g. during an attack. Existing players are not affected."
        aside={signups.form.open ? <Chip tone="good">Open</Chip> : <Chip tone="warn">Paused</Chip>}
      >
        <Switch
          label="New players can sign up"
          hint={signups.form.open ? 'The sign-up form is open.' : 'Paused: the sign-up page shows your message.'}
          checked={signups.form.open}
          onChange={(v) => signups.set({ open: v })}
        />
        {!signups.form.open && (
          <Field label="Message on the sign-up page" hint="Leave empty for a short standard message.">
            <TextBox value={signups.form.message} onChange={(v) => signups.set({ message: v })} max={200} placeholder="Sign-ups are closed for today. Please come back tomorrow." />
          </Field>
        )}
      </SettingCard>

      <SettingCard form={checks} icon="policy" title="Sign-up checks" help="Refused sign-ups show in Devices, with the reason.">
        <Switch
          label="Phone number must match location"
          hint="Refuse a sign-up when the phone number is from another country than the one it connects from (a VPN, a proxy or a foreign SIM). Sign-ups that can’t be located are let through."
          checked={checks.form.countryMatch}
          onChange={(v) => checks.set({ countryMatch: v })}
        />
        <Row>
          <Field label="Sign-ups per network a day" hint="New accounts allowed from one internet connection each day (1 to 10000).">
            <NumInput value={checks.form.perNetwork} onChange={(v) => checks.set({ perNetwork: v })} step="1" unit="a day" />
          </Field>
        </Row>
      </SettingCard>

      <SettingCard form={devices} icon="devices" title="Accounts per device" help="How hard the app tries to stop one person from opening several accounts.">
        <div role="radiogroup" aria-label="Accounts per device" className="flex flex-col gap-space-xs">
          {MODES.map((m) => {
            const on = devices.form.mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => devices.set({ mode: m.id })}
                className={`rounded-lg p-space-sm flex items-start gap-space-sm text-left transition-all ${on ? 'bg-surface-container-high ring-1 ring-secondary-container' : 'bg-surface-container-low'}`}
              >
                <Icon name={on ? 'check_circle' : 'lock'} filled={on} className={`text-[20px] mt-0.5 shrink-0 ${on ? 'text-secondary' : 'text-on-surface-variant'}`} />
                <span className="min-w-0">
                  <span className="block font-label-lg text-label-lg text-on-surface font-semibold">{m.title}</span>
                  <span className="block font-body-sm text-body-sm text-on-surface-variant">{m.text}</span>
                </span>
              </button>
            );
          })}
        </div>
      </SettingCard>

      <SettingCard form={sessions} icon="lock_reset" title="Admin sessions" help="Admins must log in again after this many hours, so a lost or shared phone can’t stay in Admin for long.">
        <Row>
          <Field label="Log in again after" hint="1 to 720 hours (30 days). 12 is a good default.">
            <NumInput value={sessions.form.hours} onChange={(v) => sessions.set({ hours: v })} step="1" unit="hours" />
          </Field>
        </Row>
      </SettingCard>

      <OwnerCard api={api} />
    </div>
  );
}

type AdminUser = { id: string; name: string; phone: string; role: string; status: string };

/** Who the owner is; the owner can hand the role to another admin. */
function OwnerCard({ api }: { api: SettingsApi }) {
  const { profile } = useApp();
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [handing, setHanding] = useState(false);
  const onSearch = useCallback((q: string) => setSearch(q), []);
  const hasKey = Object.hasOwn(api.values, 'owner_id');
  const ownerId = typeof api.values.owner_id === 'string' ? api.values.owner_id : null;
  const mine = Boolean(profile && ownerId === profile.id);
  const owner = useLoad<{ profile: AdminUser } | null>('admin_user', { p_user: ownerId }, Boolean(ownerId));
  // Admins to hand over to, once that part is open: the newest 200 accounts (or a search) filtered to admins.
  const list = useLoad<{ users: AdminUser[] }>('admin_users', { p_search: search || null, p_limit: 200, p_offset: 0 }, hasKey && (mine || !ownerId) && handing);
  const action = useAction(api.reload);
  const admins = (list.data?.users ?? []).filter((u) => u.role === 'admin' && u.id !== ownerId && u.status !== 'suspended');
  const chosen = admins.find((u) => u.id === pick) ?? null;

  async function handOver() {
    if (!chosen) return;
    const ok = await confirm({
      title: `Make ${chosen.name} the owner?`,
      body: mine
        ? 'You stay an admin, but you can no longer change other admins’ accounts, and only the new owner can give this role back.'
        : 'They become the only admin who can change other admins’ accounts.',
      confirmLabel: 'Hand over',
      danger: true,
      requireText: 'OWNER',
    });
    if (!ok) return;
    const row = await action.run<{ value?: unknown; updated_at?: unknown }>('owner', 'admin_update_setting', { p_key: 'owner_id', p_value: chosen.id });
    if (row) {
      api.remember('owner_id', obj(row).value ?? chosen.id, obj(row).updated_at);
      setPick(null);
    }
  }

  const person = owner.data?.profile ?? null;
  return (
    <Card className="gap-space-md">
      <CardHead
        icon="workspace_premium"
        title="Owner"
        help="The owner is the only admin who can change, sign out or credit other admins, and the only one who can hand this role over."
      />
      {!hasKey ? (
        <Notice icon="construction">This needs the latest database update.</Notice>
      ) : !ownerId ? (
        <Notice icon="info">No owner is set yet.</Notice>
      ) : !person ? (
        owner.error ? <ErrorNote message={owner.error} /> : <div className="h-14 rounded-lg bg-surface-container-low animate-pulse" />
      ) : (
        <div className="rounded-lg bg-surface-container-low p-space-sm flex items-center gap-space-sm min-w-0">
          <span className="w-10 h-10 shrink-0 rounded-full bg-tertiary/15 text-tertiary flex items-center justify-center">
            <Icon name="workspace_premium" filled className="text-[22px]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-label-lg text-label-lg text-on-surface font-semibold truncate">{person.name}</span>
            <span className="block font-body-sm text-body-sm text-on-surface-variant">{person.phone}</span>
          </span>
          {mine && <Chip tone="good">You</Chip>}
        </div>
      )}

      {hasKey && (mine || !ownerId) && (
        <More label={ownerId ? 'Hand over ownership' : 'Set the owner'} onToggle={setHanding}>
          <SearchBox placeholder="Find an admin by name or phone" onSearch={onSearch} />
          <ErrorNote message={list.data ? '' : list.error} />
          {!list.data ? (
            <div className="h-24 rounded-lg bg-surface-container animate-pulse" />
          ) : admins.length === 0 ? (
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              No other admin found. Make a player an admin in Players first{search ? ', or try another search' : ''}.
            </p>
          ) : (
            <div role="radiogroup" aria-label="New owner" className="flex flex-col gap-space-xs">
              {admins.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  role="radio"
                  aria-checked={pick === u.id}
                  onClick={() => setPick(u.id)}
                  className={`rounded-lg px-space-sm py-2 flex items-center gap-space-sm text-left transition-all ${pick === u.id ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container text-on-surface'}`}
                >
                  <Icon name="admin_panel_settings" className="text-[20px] shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-label-md text-label-md font-semibold truncate">{u.name}</span>
                    <span className="block font-body-sm text-[11px] opacity-80">{u.phone}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          <ErrorNote message={action.error} />
          <button type="button" disabled={!chosen || action.busy !== null} onClick={() => void handOver()} className={`${BTN_PRIMARY} self-start`}>
            {action.busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            {chosen ? `Hand over to ${chosen.name}` : 'Choose an admin'}
          </button>
        </More>
      )}
    </Card>
  );
}
