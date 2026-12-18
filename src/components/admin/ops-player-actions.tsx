'use client';

import { useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import { postJson, rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { formatMoney, num } from '@/lib/money';
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, Chip, CopyButton, ErrorNote, Field, INPUT, ghs, useConfirm } from './admin-ui';
import { amountIn, cleanName, makeTempPassword, nameProblem, PLAYER_TIERS } from './ops-format';

/** The parts of admin_user's profile the account controls need (older databases lack the holds). */
export type ControlledPlayer = {
  id: string;
  name: string;
  role: 'player' | 'admin';
  status: 'active' | 'suspended';
  tier?: string | null;
  payout_destination: string | null;
  withdraw_hold?: boolean | null;
  withdraw_hold_reason?: string | null;
  play_hold?: boolean | null;
  play_hold_reason?: string | null;
  is_owner?: boolean | null;
  /** 'owner', 'main' or 'support' for an admin (missing on an older database). */
  admin_level?: AdminLevel | null;
};

export type AdminLevel = 'owner' | 'main' | 'support';

type HoldKind = 'withdraw' | 'play';

// Plainer words than the app's generic ones, for refusals only admins meet.
const ADMIN_MESSAGES: Record<string, string> = {
  owner_only: "Only the owner can make, change or remove admins, or change another admin's account.",
  cannot_change_self: "You can't suspend or change the role of your own account.",
  support_admin_no_money: "Support admins can see money but can't add, take away or change it.",
  cannot_sign_out_self: 'To sign yourself out, use Log out.',
  database_not_ready: 'This control needs the latest database update. Paste the newest SQL file in Supabase first.',
  note_required: 'Write a reason of 3 to 200 characters.',
  amount_out_of_range: 'The amount must be between 0.01 and 1,000,000 GHS.',
  invalid_name: 'A name is 2 to 60 characters, with at least one letter.',
};

function message(err: unknown) {
  const code = errorCode(err);
  return Object.hasOwn(ADMIN_MESSAGES, code) ? ADMIN_MESSAGES[code] : friendlyMessage(err);
}

/** Controls that say "needs the latest database update" themselves when their function is missing. */
const OWN_NOTE = new Set(['rename', 'tier', 'password']);

const NOTE_MIN = 3;
const NOTE_MAX = 200;
const AMOUNT_MAX = 1_000_000;
const REASON_MAX = 200;

/**
 * Everything an admin can do to one account, most used first: holds, suspend and sign out,
 * then money, then rarer controls under "More". Every action asks first.
 * `canManage` is admin_user's can_manage (false: only the owner may change this account),
 * `canSetRole` its can_set_role (only the owner makes or changes admins) and `myLevel` the
 * signed-in admin's level (support admins can't move money). Both are missing on older databases.
 */
export function AccountControls({
  player: p,
  self,
  canManage,
  canSetRole,
  myLevel,
  onDone,
}: {
  player: ControlledPlayer;
  self: boolean;
  canManage?: boolean;
  canSetRole?: boolean;
  myLevel?: AdminLevel | null;
  onDone: () => void;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [more, setMore] = useState(false);
  // New controls whose database function is missing (an older database).
  const [old, setOld] = useState<ReadonlySet<string>>(new Set());
  const suspended = p.status === 'suspended';
  // Only the owner may change an admin's account, the owner's own included (the server refuses
  // with 'owner_only'). Older databases don't say (canManage undefined): the owner's page is locked.
  const locked = canManage === false || (Boolean(p.is_owner) && !self);
  const holdsKnown = typeof p.withdraw_hold === 'boolean' || typeof p.play_hold === 'boolean';
  const noMoney = myLevel === 'support';

  /** Runs one action; true when it worked. */
  const attempt = async <T,>(id: string, call: () => Promise<T>, success: (result: T) => string) => {
    setBusy(id);
    setError('');
    setDone('');
    try {
      const result = await call();
      setDone(success(result));
      onDone();
      return true;
    } catch (err) {
      if (OWN_NOTE.has(id) && errorCode(err) === 'database_not_ready') setOld((s) => new Set(s).add(id));
      else setError(message(err));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const run: Runner = <T,>(id: string, fn: string, args: Record<string, unknown>, success: (result: T) => string) =>
    attempt<T>(id, () => rpc<T>(fn, args), success);

  const toggleSuspend = async () => {
    const ok = suspended
      ? await confirm({ title: `Reactivate ${p.name}?`, body: 'They can log in and play again.', confirmLabel: 'Reactivate' })
      : await confirm({
          title: `Suspend ${p.name}?`,
          body: 'They are logged out on every device at once and cannot log in, play or withdraw until you reactivate them.',
          confirmLabel: 'Suspend',
          danger: true,
          requireText: 'SUSPEND',
        });
    if (!ok) return;
    await run('status', 'admin_update_user', { p_user: p.id, p_status: suspended ? 'active' : 'suspended' }, () =>
      suspended ? `${p.name} is active again.` : `${p.name} is suspended and logged out.`,
    );
  };

  const signOut = async () => {
    const ok = await confirm({
      title: `Sign ${p.name} out everywhere?`,
      body: 'Every phone and browser they are logged in on is logged out now. They can log in again with their password.',
      confirmLabel: 'Sign out everywhere',
      danger: true,
      requireText: 'SIGN OUT',
    });
    if (!ok) return;
    await run<{ sessions_ended?: number }>('signout', 'admin_sign_out_user', { p_user: p.id }, (r) => {
      const n = num(r?.sessions_ended);
      return n > 0 ? `Signed out of ${n} ${n === 1 ? 'session' : 'sessions'}.` : 'Signed out everywhere.';
    });
  };

  const changeRole = async (to: RoleChoice) => {
    const choice = ROLE_CHOICES.find((c) => c.value === to)!;
    const ok = await confirm(
      to === 'player'
        ? {
            title: `Remove ${p.name}'s admin access?`,
            body: 'They become a normal player and lose access to Admin.',
            confirmLabel: 'Remove admin',
            danger: true,
            requireText: 'REMOVE',
          }
        : {
            title: `Make ${p.name} a ${choice.label.toLowerCase()}?`,
            body: choice.help,
            confirmLabel: `Make ${choice.label.toLowerCase()}`,
            danger: true,
            requireText: 'ADMIN',
          },
    );
    if (!ok) return;
    // An older database knows only 'admin' and 'player'.
    const role = canSetRole === undefined ? (to === 'player' ? 'player' : 'admin') : to;
    await run('role', 'admin_update_user', { p_user: p.id, p_role: role }, () =>
      to === 'player' ? `${p.name} is now a player.` : `${p.name} is now a ${choice.label.toLowerCase()}.`,
    );
  };

  const releaseDevices = async () => {
    const ok = await confirm({
      title: `Release ${p.name}'s devices?`,
      body: 'Their phones and browsers stop being locked to this account, so another account can sign up or log in on them.',
      confirmLabel: 'Release devices',
    });
    if (!ok) return;
    await run<{ released?: number }>('devices', 'admin_release_devices', { p_user: p.id }, (r) => {
      const n = num(r?.released);
      return n > 0 ? `Released ${n} ${n === 1 ? 'device' : 'devices'}.` : 'No devices were locked to this account.';
    });
  };

  const clearPayout = async () => {
    const ok = await confirm({
      title: `Clear ${p.name}'s payout account?`,
      body: 'Their saved payout number is removed. They must add one again before they can withdraw.',
      confirmLabel: 'Clear payout account',
      danger: true,
    });
    if (!ok) return;
    await run('payout', 'admin_clear_payout_account', { p_user: p.id }, () => 'Payout account cleared.');
  };

  const disabled = busy !== null;

  return (
    <div className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-md">
      <div className="flex items-center justify-between gap-space-sm">
        <h3 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
          <Icon name="manage_accounts" className="text-[18px] text-on-surface-variant" />
          Account controls
        </h3>
        {busy && <Icon name="progress_activity" className="text-[18px] text-on-surface-variant animate-spin" />}
      </div>
      {locked ? (
        <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-on-surface-variant -mt-space-xs">
          <Icon name="lock" className="text-[16px] shrink-0 mt-0.5" />
          {p.is_owner && !self
            ? "This is the owner's account: only the owner can change it."
            : self
              ? "Only the owner can change admins' accounts, your own included, so most controls are off."
              : "Only the owner can change another admin's account, so most controls are off."}
        </p>
      ) : (
        self && <p className="font-body-sm text-body-sm text-on-surface-variant -mt-space-xs">This is your own account: some controls are off.</p>
      )}
      <ErrorNote message={error} />
      {done && (
        <p role="status" className="flex items-center gap-1 font-label-md text-label-md font-semibold text-primary -mt-space-xs">
          <Icon name="check_circle" filled className="text-[16px]" />
          {done}
        </p>
      )}

      <Section title="Holds" help="Stop one thing for this player while you look into it. They see that it is on hold, with your message if you write one.">
        {holdsKnown ? (
          <>
            <HoldRow
              kind="withdraw"
              label="Withdrawals"
              held={Boolean(p.withdraw_hold)}
              reason={p.withdraw_hold_reason ?? ''}
              player={p}
              disabled={disabled || locked}
              run={run}
            />
            <HoldRow
              kind="play"
              label="Playing games"
              held={Boolean(p.play_hold)}
              reason={p.play_hold_reason ?? ''}
              player={p}
              disabled={disabled || locked}
              run={run}
            />
          </>
        ) : (
          <p className="font-body-sm text-body-sm text-on-surface-variant">Holds need the latest database update.</p>
        )}
      </Section>

      <Section title="Access">
        <div className="flex flex-wrap gap-space-xs">
          <button type="button" disabled={self || locked || disabled} onClick={toggleSuspend} className={suspended ? BTN_PRIMARY : BTN_DANGER}>
            <Icon name={suspended ? 'check_circle' : 'block'} className="text-[18px]" />
            {suspended ? 'Reactivate' : 'Suspend'}
          </button>
          <button type="button" disabled={self || locked || disabled} onClick={signOut} className={BTN_QUIET}>
            <Icon name="logout" className="text-[18px]" />
            Sign out everywhere
          </button>
        </div>
      </Section>

      <RoleSection
        player={p}
        self={self}
        canSetRole={canSetRole}
        disabled={disabled || (canSetRole === undefined && locked)}
        onChange={(to) => void changeRole(to)}
      />

      {noMoney ? (
        <Section title="Money">
          <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
            <Icon name="lock" className="text-[16px] shrink-0 mt-0.5" />
            Support admins can&apos;t add money to or take money from a wallet.
          </p>
        </Section>
      ) : (
        <MoneyForms player={p} disabled={disabled || locked} run={run} />
      )}

      <div className="flex flex-col gap-space-sm border-t border-white/5 pt-space-sm">
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((m) => !m)}
          className="self-start flex items-center gap-1 font-label-md text-label-md text-on-surface-variant font-bold"
        >
          More controls
          <Icon name="expand_more" className={`text-[18px] transition-transform ${more ? 'rotate-180' : ''}`} />
        </button>
        {more && (
          <div className="flex flex-col gap-space-md">
            <PasswordRow player={p} self={self} disabled={disabled || locked} old={old.has('password')} attempt={attempt} />
            <RenameRow player={p} disabled={disabled || locked} old={old.has('rename')} run={run} />
            <TierRow player={p} disabled={disabled || locked} old={old.has('tier')} run={run} />
            <Row title="Release devices" help="Unlock the phones and browsers tied to this account, so another account can use them.">
              <button type="button" disabled={disabled} onClick={releaseDevices} className={BTN_QUIET}>
                <Icon name="devices" className="text-[18px]" />
                Release
              </button>
            </Row>
            <Row
              title="Clear payout account"
              help={p.payout_destination ? 'Remove the saved payout number. Not possible while a withdrawal is waiting.' : 'No payout account saved.'}
            >
              <button type="button" disabled={disabled || locked || noMoney || !p.payout_destination} onClick={clearPayout} className={BTN_DANGER}>
                <Icon name="delete" className="text-[18px]" />
                Clear
              </button>
            </Row>
          </div>
        )}
      </div>
    </div>
  );
}

type RoleChoice = 'player' | 'support_admin' | 'main_admin';

const ROLE_CHOICES: { value: RoleChoice; label: string; help: string }[] = [
  { value: 'player', label: 'Player', help: 'No access to Admin.' },
  {
    value: 'support_admin',
    label: 'Support admin',
    help: "Everything in Admin except money: they see deposits, withdrawals, payment SMS and crypto, but can't approve, decline or change them, or add to or take from a wallet.",
  },
  { value: 'main_admin', label: 'Main admin', help: "Everything in Admin, except making, changing or removing admins." },
];

/** Player, support admin or main admin. Only the owner changes it (nobody changes their own). */
function RoleSection({
  player: p,
  self,
  canSetRole,
  disabled,
  onChange,
}: {
  player: ControlledPlayer;
  self: boolean;
  canSetRole?: boolean;
  disabled: boolean;
  onChange: (to: RoleChoice) => void;
}) {
  if (p.is_owner) {
    return (
      <Section title="Admin access">
        <p className="font-body-sm text-body-sm text-on-surface-variant">The owner: full access, and the only one who can make or change admins.</p>
      </Section>
    );
  }
  // An older database: no levels, so admin is admin.
  const levels = canSetRole !== undefined;
  const current: RoleChoice = p.role !== 'admin' ? 'player' : p.admin_level === 'support' ? 'support_admin' : 'main_admin';
  const choices = levels ? ROLE_CHOICES : ROLE_CHOICES.filter((c) => c.value !== 'support_admin');
  const allowed = !self && (canSetRole ?? true) && !disabled;
  const note = self
    ? "You can't change your own access."
    : canSetRole === false
      ? 'Only the owner can make, change or remove admins.'
      : ROLE_CHOICES.find((c) => c.value === current)!.help;
  return (
    <Section title="Admin access" help={note}>
      <div
        role="radiogroup"
        aria-label={`${p.name}'s admin access`}
        className="grid gap-1 rounded-full bg-surface-container-low p-1"
        style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}
      >
        {choices.map((c) => {
          const on = (levels ? current : current === 'support_admin' ? 'main_admin' : current) === c.value;
          return (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!allowed || on}
              onClick={() => onChange(c.value)}
              className={`h-9 rounded-full font-label-sm text-label-sm font-bold transition-all ${on ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant enabled:hover:text-on-surface disabled:opacity-60'}`}
            >
              {levels || c.value === 'player' ? c.label : 'Admin'}
            </button>
          );
        })}
      </div>
    </Section>
  );
}

type Runner = <T>(id: string, fn: string, args: Record<string, unknown>, success: (result: T) => string) => Promise<boolean>;
type Attempt = <T>(id: string, call: () => Promise<T>, success: (result: T) => string) => Promise<boolean>;

function Section({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-space-xs">
      <h4 className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{title}</h4>
      {help && <p className="font-body-sm text-[12px] leading-snug text-on-surface-variant/80 -mt-0.5">{help}</p>}
      {children}
    </section>
  );
}

function Row({ title, help, children }: { title: string; help: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-space-sm">
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-label-md text-label-md text-on-surface font-semibold">{title}</p>
        <p className="font-body-sm text-[12px] leading-snug text-on-surface-variant">{help}</p>
      </div>
      {children}
    </div>
  );
}

/** Shown in place of a control whose database function isn't installed yet. */
function NeedsUpdate() {
  return (
    <p className="flex items-center gap-1 font-body-sm text-[12px] text-tertiary">
      <Icon name="construction" className="text-[16px]" />
      Needs the latest database update.
    </p>
  );
}

function HoldRow({
  kind,
  label,
  held,
  reason,
  player: p,
  disabled,
  run,
}: {
  kind: HoldKind;
  label: string;
  held: boolean;
  reason: string;
  player: ControlledPlayer;
  disabled: boolean;
  run: Runner;
}) {
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const what = kind === 'withdraw' ? 'withdrawals' : 'play';

  const hold = async () => {
    const why = text.trim();
    const ok = await confirm({
      title: `Hold ${p.name}'s ${what}?`,
      body:
        (kind === 'withdraw'
          ? 'They cannot ask for new withdrawals, and their automatic USDT payouts wait, until you release the hold.'
          : 'They cannot place bets until you release the hold. Games already running can still finish.') +
        (why ? ` They see your message: "${why}"` : ''),
      confirmLabel: kind === 'withdraw' ? 'Hold withdrawals' : 'Hold play',
      danger: true,
    });
    if (!ok) return;
    const worked = await run('hold-' + kind, 'admin_set_player_hold', { p_user: p.id, p_kind: kind, p_hold: true, p_reason: why || null }, () =>
      kind === 'withdraw' ? 'Withdrawals are on hold.' : 'Play is on hold.',
    );
    if (worked) {
      setEditing(false);
      setText('');
    }
  };

  const release = async () => {
    const ok = await confirm({
      title: `Release ${p.name}'s ${what}?`,
      body: kind === 'withdraw' ? 'They can ask for withdrawals again.' : 'They can play again.',
      confirmLabel: 'Release hold',
    });
    if (!ok) return;
    await run('hold-' + kind, 'admin_set_player_hold', { p_user: p.id, p_kind: kind, p_hold: false, p_reason: null }, () =>
      kind === 'withdraw' ? 'Withdrawals are allowed again.' : 'Play is allowed again.',
    );
  };

  return (
    <div className="rounded bg-surface-container-high p-space-sm flex flex-col gap-space-xs">
      <div className="flex flex-wrap items-center justify-between gap-space-xs">
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="font-label-md text-label-md text-on-surface font-semibold">{label}</span>
          <Chip tone={held ? 'warn' : 'good'}>{held ? 'On hold' : 'Allowed'}</Chip>
        </span>
        {held ? (
          <button type="button" disabled={disabled} onClick={release} className={BTN_PRIMARY}>
            Release
          </button>
        ) : (
          !editing && (
            <button type="button" disabled={disabled} onClick={() => setEditing(true)} className={BTN_QUIET}>
              <Icon name="pause_circle" className="text-[18px]" />
              Hold…
            </button>
          )
        )}
      </div>
      {held && reason && <p className="font-body-sm text-body-sm text-on-surface-variant break-words">Message the player sees: {reason}</p>}
      {!held && editing && (
        <div className="flex flex-col gap-space-xs">
          <Field label="Message the player sees (optional)" hint={`Up to ${REASON_MAX} characters. Keep private notes out of it.`}>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={REASON_MAX}
              placeholder={kind === 'withdraw' ? 'e.g. Please contact support to confirm your account' : 'e.g. Please contact support'}
              className={INPUT}
              autoFocus
            />
          </Field>
          <div className="flex flex-wrap gap-space-xs">
            <button type="button" disabled={disabled} onClick={hold} className={BTN_DANGER}>
              <Icon name="pause_circle" className="text-[18px]" />
              {kind === 'withdraw' ? 'Hold withdrawals' : 'Hold play'}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setText('');
              }}
              className={BTN_QUIET}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Sets a new password made in this browser, for a player who forgot theirs: they are logged out
 * everywhere and log in with it. It is shown once, here, for the admin to pass on.
 */
function PasswordRow({ player: p, self, disabled, old, attempt }: { player: ControlledPlayer; self: boolean; disabled: boolean; old: boolean; attempt: Attempt }) {
  const confirm = useConfirm();
  const [shown, setShown] = useState<{ password: string; signedOut: boolean } | null>(null);

  const reset = async () => {
    const ok = await confirm({
      title: `Set a temporary password for ${p.name}?`,
      body: 'A new password replaces theirs now, and they are logged out on every device. You see it once, to give to them.',
      confirmLabel: 'Set password',
      danger: true,
      requireText: 'PASSWORD',
    });
    if (!ok) return;
    const password = makeTempPassword();
    let signedOut = true;
    const worked = await attempt<{ signed_out?: boolean }>(
      'password',
      () => postJson('/api/admin/password', { user: p.id, password }),
      (r) => {
        signedOut = r?.signed_out !== false;
        return signedOut ? `New password set. ${p.name} was logged out everywhere.` : 'New password set.';
      },
    );
    if (worked) setShown({ password, signedOut });
  };

  return (
    <div className="flex flex-col gap-space-xs">
      <Row
        title="Password"
        help={self ? 'Not for your own account.' : 'For a player who forgot theirs: they are logged out everywhere and log in with the new one.'}
      >
        {old ? (
          <NeedsUpdate />
        ) : (
          <button type="button" disabled={disabled || self} onClick={() => void reset()} className={BTN_QUIET}>
            <Icon name="lock_reset" className="text-[18px]" />
            Set a temporary password…
          </button>
        )}
      </Row>
      {shown && (
        <div role="status" className="rounded bg-surface-container-high ring-1 ring-primary/40 p-space-sm flex flex-col gap-space-xs">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">{p.name}&apos;s new password</span>
          <div className="flex items-center justify-between gap-space-sm">
            <code className="min-w-0 font-mono text-[18px] font-semibold tracking-wider text-on-surface break-all select-all">{shown.password}</code>
            <CopyButton text={shown.password} />
          </div>
          <p className="font-body-sm text-[12px] leading-snug text-on-surface-variant">
            {shown.signedOut
              ? 'Their sessions have ended on every device. '
              : "They couldn't be logged out by themselves: use Sign out everywhere above. "}
            They now log in with their phone number and this password. Give it to them privately, for example in a call, not in a group
            chat. It is shown only this once.
          </p>
          <button type="button" onClick={() => setShown(null)} className={`${BTN_QUIET} self-start`}>
            Done, hide it
          </button>
        </div>
      )}
    </div>
  );
}

/** Fixes a misspelled name. Phone numbers are how players log in, so they stay as they are. */
function RenameRow({ player: p, disabled, old, run }: { player: ControlledPlayer; disabled: boolean; old: boolean; run: Runner }) {
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const next = cleanName(name);
  const problem = name.trim() ? nameProblem(name) : '';
  const ready = next !== '' && next !== p.name && !problem && !disabled;

  const save = async () => {
    if (!ready) return;
    const ok = await confirm({
      title: `Rename ${p.name} to ${next}?`,
      body: 'Players see the new name on their profile; admins see it everywhere.',
      confirmLabel: 'Rename',
    });
    if (!ok) return;
    const worked = await run<{ name?: string }>('rename', 'admin_rename_player', { p_user: p.id, p_name: next }, (r) => `Renamed to ${r?.name ?? next}.`);
    if (worked) {
      setEditing(false);
      setName('');
    }
  };

  return (
    <div className="flex flex-col gap-space-xs">
      <Row title="Name" help="Fix a misspelled name. The phone number is how they log in, so it can't be changed.">
        {old ? (
          <NeedsUpdate />
        ) : (
          !editing && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setName(p.name);
                setEditing(true);
              }}
              className={BTN_QUIET}
            >
              <Icon name="edit" className="text-[18px]" />
              Rename…
            </button>
          )
        )}
      </Row>
      {editing && !old && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="flex flex-col gap-space-xs"
        >
          <Field label="New name" hint="2 to 60 characters, like at sign-up.">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" aria-invalid={problem !== ''} className={INPUT} autoFocus />
          </Field>
          {problem && <p className="font-body-sm text-body-sm text-error">{problem}</p>}
          <div className="flex flex-wrap gap-space-xs">
            <button type="submit" disabled={!ready} className={BTN_PRIMARY}>
              Save name
            </button>
            <button type="button" onClick={() => setEditing(false)} className={BTN_QUIET}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** The tier shown on the player's profile. */
function TierRow({ player: p, disabled, old, run }: { player: ControlledPlayer; disabled: boolean; old: boolean; run: Runner }) {
  const confirm = useConfirm();
  const current = p.tier ?? 'Bronze';
  const [pick, setPick] = useState<string | null>(null);
  const chosen = pick ?? current;

  const save = async () => {
    if (chosen === current) return;
    const ok = await confirm({ title: `Make ${p.name} ${chosen}?`, body: 'Their profile shows the new tier straight away.', confirmLabel: `Set ${chosen}` });
    if (!ok) return;
    const worked = await run<{ tier?: string }>('tier', 'admin_set_player_tier', { p_user: p.id, p_tier: chosen }, (r) => `${p.name} is now ${r?.tier ?? chosen}.`);
    if (worked) setPick(null);
  };

  return (
    <div className="flex flex-col gap-space-xs">
      <Row title="Tier" help={`Shown on their profile. Now ${current}.`}>
        {old && <NeedsUpdate />}
      </Row>
      {!old && (
        <div className="flex flex-wrap items-center gap-space-xs">
          <div role="radiogroup" aria-label="Tier" className="flex flex-wrap gap-space-xs">
            {PLAYER_TIERS.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={chosen === t}
                disabled={disabled}
                onClick={() => setPick(t === current ? null : t)}
                className={`h-8 px-3 rounded-full font-label-md text-label-md font-semibold transition-all disabled:opacity-50 ${chosen === t ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface-variant'}`}
              >
                {t}
              </button>
            ))}
          </div>
          {chosen !== current && (
            <button type="button" disabled={disabled} onClick={() => void save()} className={`${BTN_PRIMARY} h-8`}>
              Save tier
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Give a bonus (to play through) or correct the balance (withdrawable), one form at a time. */
function MoneyForms({ player: p, disabled, run }: { player: ControlledPlayer; disabled: boolean; run: Runner }) {
  const confirm = useConfirm();
  const [mode, setMode] = useState<'bonus' | 'adjust'>('bonus');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const bonus = mode === 'bonus';
  const value = amountIn(amount, bonus ? { min: 0.01, max: AMOUNT_MAX } : { min: -AMOUNT_MAX, max: AMOUNT_MAX, allowNegative: true });
  const why = note.trim();
  const noteOk = why.length >= NOTE_MIN && why.length <= NOTE_MAX;
  const ready = value !== null && value !== 0 && noteOk && !disabled;
  const amountBad = amount.trim() !== '' && (value === null || value === 0);

  const submit = async () => {
    if (value === null || value === 0) return;
    let ok: boolean;
    if (bonus) {
      ok = await confirm({
        title: `Give ${p.name} a ${ghs(value)} bonus?`,
        body: `It is added to their balance now. They must play it through before it can be withdrawn. Note: "${why}"`,
        confirmLabel: 'Give bonus',
        requireText: 'BONUS',
      });
    } else {
      const add = value > 0;
      ok = await confirm({
        title: add ? `Add ${ghs(value)} to ${p.name}'s balance?` : `Take ${ghs(-value)} from ${p.name}'s balance?`,
        body: `${add ? 'They can withdraw it straight away.' : 'Their balance goes down by this amount.'} Note: "${why}"`,
        confirmLabel: add ? 'Add money' : 'Take money',
        danger: !add,
        requireText: add ? 'ADD' : 'TAKE',
      });
    }
    if (!ok) return;
    const worked = bonus
      ? await run<{ balance?: number }>('bonus', 'admin_give_bonus', { p_user: p.id, p_amount: value, p_note: why }, (r) =>
          `Bonus given. New balance ${formatMoney(num(r?.balance))} GHS.`,
        )
      : await run<{ balance?: number }>('adjust', 'admin_adjust_wallet', { p_user: p.id, p_amount: value, p_note: why }, (r) =>
          `Balance changed. New balance ${formatMoney(num(r?.balance))} GHS.`,
        );
    if (worked) {
      setAmount('');
      setNote('');
    }
  };

  return (
    <Section title="Money">
      <div role="radiogroup" aria-label="Money action" className="grid grid-cols-2 gap-1 p-1 rounded-full bg-surface-container-lowest">
        {(
          [
            ['bonus', 'Give bonus'],
            ['adjust', 'Adjust balance'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={mode === id}
            onClick={() => setMode(id)}
            className={`h-8 rounded-full font-label-md text-label-md font-semibold transition-colors ${mode === id ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="font-body-sm text-[12px] leading-snug text-on-surface-variant">
        {bonus
          ? 'A gift, like a promo code: it must be played through (the play-through rule in Withdrawal rules) before it can be withdrawn.'
          : 'A correction: added to or taken from their balance and withdrawable at once. Use a minus sign to take money.'}
      </p>
      <div className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-space-xs">
        <Field label="GHS">
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={bonus ? '20' : '+50 or -20'}
            aria-invalid={amountBad}
            className={`${INPUT}${amountBad ? ' ring-1 ring-error/70' : ''}`}
          />
        </Field>
        <Field label="Note (players see it)">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            placeholder={bonus ? 'Welcome gift' : 'Refund for failed game'}
            className={INPUT}
          />
        </Field>
      </div>
      {amountBad && (
        <p className="font-body-sm text-body-sm text-error">
          {bonus ? 'Enter an amount from 0.01 to 1,000,000 GHS.' : 'Enter an amount like 50 or -20 (up to 1,000,000 GHS).'}
        </p>
      )}
      <button type="button" disabled={!ready} onClick={submit} className={`${bonus ? BTN_PRIMARY : value !== null && value < 0 ? BTN_DANGER : BTN_PRIMARY} self-start`}>
        <Icon name={bonus ? 'card_giftcard' : 'payments'} className="text-[18px]" />
        {bonus ? 'Give bonus' : value !== null && value < 0 ? 'Take money' : 'Add money'}
      </button>
    </Section>
  );
}
