'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { NetworkLogo } from '@/components/payments/network-logo';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { num } from '@/lib/money';
import { BTN_PRIMARY, Card, ErrorNote, Field, INPUT, Loading, Toggle, useLoad } from './admin-ui';

export type SettingRow = { key: string; value: unknown; is_public: boolean; description: string | null; updated_at: string };

type Values = Record<string, unknown>;
type GroupProps = { s: Values; saved: boolean; onSaved: () => void };

const LABELS: Record<string, string> = {
  momo_accounts: 'MoMo accounts',
  deposit_methods: 'Deposit methods',
  deposit_limits: 'Deposit limits',
  momo_match: 'Auto-confirm windows',
  crypto_addresses: 'Crypto addresses',
  crypto_deposit_min_usd: 'Minimum crypto deposit',
  fx_ghs_per_usd: 'Exchange rate',
  withdraw_limits: 'Withdrawal limits',
  withdraw_hours: 'Withdrawal hours',
  withdraw_requires_deposit: 'Deposit before withdrawing',
  bonus_wagering: 'Bonus wagering',
  check_in_rewards: 'Check-in rewards',
  referral_target: 'Friends needed',
  referral_bonus: 'Referral bonus',
  game_limits: 'Game stakes',
  support_contacts: 'Support contacts',
  signup_max_per_ip_per_day: 'Sign-ups per network',
  signup_country_match: 'Phone country check',
  platform_timezone: 'Time zone',
};

const GAMES: Record<string, string> = { aviator: 'Aviator', red_or_black: 'Red or Black', bottle_flip: 'Bottle Flip' };
const CONTACTS: Record<string, { label: string; placeholder: string }> = {
  whatsapp: { label: 'WhatsApp number', placeholder: '+233 24 123 4567' },
  telegram: { label: 'Telegram', placeholder: '@xgame_support or https://t.me/…' },
  live_chat_url: { label: 'Live chat link', placeholder: 'https://…' },
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
/** A typed number, or NaN when empty (the server refuses it, so nothing half-typed is saved). */
const parse = (t: string) => (t.trim() === '' ? NaN : Number(t));

/** JSON with object keys sorted, to compare values whatever order the database returns. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Saves the settings in `entries` that differ from what was loaded. */
function useSave(s: Values, onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = useCallback(
    async (entries: [string, unknown][]) => {
      const changed = entries.filter(([k, v]) => stable(v) !== stable(s[k]));
      setError('');
      if (changed.length === 0) return;
      setBusy(true);
      try {
        for (const [key, value] of changed) {
          try {
            await rpc('admin_update_setting', { p_key: key, p_value: value });
          } catch (err) {
            throw new Error(`${LABELS[key] ?? key}: ${friendlyMessage(err)}`);
          }
        }
        onSaved();
      } catch (err) {
        setError(err instanceof Error ? err.message : friendlyMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [s, onSaved],
  );
  return { busy, error, save };
}

export function SettingsPanel() {
  const { data, error, reload } = useLoad<SettingRow[]>('admin_settings');
  const [saved, setSaved] = useState('');
  if (!data) return error ? <ErrorNote message={error} /> : <Loading rows={4} />;

  const s: Values = Object.fromEntries(data.map((r) => [r.key, r.value]));
  const stamp = (keys: string[]) => keys.map((k) => data.find((r) => r.key === k)?.updated_at ?? '').join('|');
  const props = (id: string) => ({
    s,
    saved: saved === id,
    onSaved: () => {
      setSaved(id);
      setTimeout(() => setSaved((c) => (c === id ? '' : c)), 2500);
      reload();
    },
  });

  return (
    <div className="flex flex-col gap-space-md">
      <MomoSettings key={stamp(['momo_accounts', 'deposit_methods', 'deposit_limits', 'momo_match'])} {...props('momo')} />
      <WithdrawSettings key={stamp(['withdraw_limits', 'withdraw_hours', 'withdraw_requires_deposit', 'bonus_wagering'])} {...props('withdraw')} />
      <CryptoSettings key={stamp(['crypto_addresses', 'crypto_deposit_min_usd', 'fx_ghs_per_usd'])} {...props('crypto')} />
      <RewardSettings key={stamp(['check_in_rewards', 'referral_target', 'referral_bonus'])} {...props('rewards')} />
      <GameSettings key={stamp(['game_limits'])} {...props('games')} />
      <SupportSettings key={stamp(['support_contacts'])} {...props('support')} />
      <SecuritySettings key={stamp(['signup_country_match', 'signup_max_per_ip_per_day', 'platform_timezone'])} {...props('security')} />
      <p className="font-body-sm text-body-sm text-on-surface-variant/70 text-center">
        Changes apply on the server at once. Players see them the next time they open the app.
      </p>
    </div>
  );
}

function Group({
  title,
  icon,
  intro,
  children,
  busy,
  error,
  saved,
  onSave,
}: {
  title: string;
  icon: IconName;
  intro?: string;
  children: ReactNode;
  busy: boolean;
  error: string;
  saved: boolean;
  onSave: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <Card className="gap-space-md">
        <div>
          <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
            <Icon name={icon} className="text-[20px] text-primary" />
            {title}
          </h2>
          {intro && <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">{intro}</p>}
        </div>
        {children}
        <ErrorNote message={error} />
        <div className="flex items-center gap-space-sm">
          <button type="submit" disabled={busy} className={BTN_PRIMARY}>
            {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
            Save
          </button>
          {saved && (
            <span role="status" className="flex items-center gap-1 font-label-md text-label-md text-primary">
              <Icon name="check_circle" className="text-[16px]" />
              Saved
            </span>
          )}
        </div>
      </Card>
    </form>
  );
}

function Num({ value, onChange, step = 'any', label }: { value: string; onChange: (v: string) => void; step?: string; label?: string }) {
  return <input type="number" inputMode="decimal" step={step} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={INPUT} />;
}

function Text({ value, onChange, placeholder, mono, label }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean; label?: string }) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      className={`${INPUT}${mono ? ' font-mono' : ''}`}
    />
  );
}

function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-space-sm">
      <span className="min-w-0">
        <span className="block font-label-md text-label-md text-on-surface">{label}</span>
        {hint && <span className="block font-body-sm text-[11px] text-on-surface-variant">{hint}</span>}
      </span>
      <Toggle checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

const NETWORKS = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
] as const;

/** 0XXXXXXXXX from whatever was typed (spaces, +233). */
function localNumber(t: string) {
  const d = t.replace(/\D/g, '');
  return d.startsWith('233') && d.length === 12 ? `0${d.slice(3)}` : d;
}

function MomoSettings({ s, saved, onSaved }: GroupProps) {
  const accounts = obj(s.momo_accounts);
  const methods = obj(s.deposit_methods);
  const limits = obj(s.deposit_limits);
  const match = obj(s.momo_match);
  const [acc, setAcc] = useState(() =>
    Object.fromEntries(
      NETWORKS.map((n) => {
        const a = obj(accounts[n.id]);
        return [n.id, { number: text(a.number), name: text(a.name), enabled: a.enabled !== false }];
      }),
    ) as Record<(typeof NETWORKS)[number]['id'], { number: string; name: string; enabled: boolean }>,
  );
  const [momoOn, setMomoOn] = useState(methods.momo !== false);
  const [cryptoOn, setCryptoOn] = useState(methods.crypto !== false);
  const [min, setMin] = useState(text(limits.min));
  const [max, setMax] = useState(text(limits.max));
  const [windowMin, setWindowMin] = useState(text(match.window_minutes ?? 120));
  const [nameWindow, setNameWindow] = useState(text(match.name_window_minutes ?? 30));
  const { busy, error, save } = useSave(s, onSaved);
  const patch = (id: keyof typeof acc, change: Partial<(typeof acc)[keyof typeof acc]>) => setAcc((a) => ({ ...a, [id]: { ...a[id], ...change } }));

  return (
    <Group
      title="Deposits"
      icon="add_card"
      intro="The MoMo numbers players pay to. Each number's phone must forward its payment SMS (see the SMS tab) for deposits to confirm themselves."
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          [
            'momo_accounts',
            Object.fromEntries(NETWORKS.map((n) => [n.id, { number: localNumber(acc[n.id].number), name: acc[n.id].name.trim(), enabled: acc[n.id].enabled }])),
          ],
          ['deposit_methods', { momo: momoOn, crypto: cryptoOn }],
          ['deposit_limits', { min: parse(min), max: parse(max) }],
          ['momo_match', { window_minutes: parse(windowMin), name_window_minutes: parse(nameWindow) }],
        ])
      }
    >
      <Switch label="Mobile money deposits" checked={momoOn} onChange={setMomoOn} />
      <Switch label="Crypto deposits" checked={cryptoOn} onChange={setCryptoOn} />
      {NETWORKS.map((n) => (
        <div key={n.id} className="flex flex-col gap-space-xs rounded-lg bg-surface-container-low p-space-sm">
          <div className="flex items-center justify-between gap-space-sm">
            <span className="flex items-center gap-space-xs font-label-md text-label-md text-on-surface font-semibold">
              <NetworkLogo network={n.id} className="w-6 h-6" />
              {n.name}
            </span>
            <Toggle checked={acc[n.id].enabled} onChange={(v) => patch(n.id, { enabled: v })} label={`${n.name} on`} />
          </div>
          <div className="grid grid-cols-2 gap-space-xs">
            <Text value={acc[n.id].number} onChange={(v) => patch(n.id, { number: v })} placeholder="Merchant number 0XX…" mono label={`${n.name} number`} />
            <Text value={acc[n.id].name} onChange={(v) => patch(n.id, { name: v })} placeholder="Name players see" label={`${n.name} account name`} />
          </div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Min deposit (GHS)">
          <Num value={min} onChange={setMin} />
        </Field>
        <Field label="Max deposit (GHS)">
          <Num value={max} onChange={setMax} />
        </Field>
        <Field label="Code / ID match (min)" hint="How long a payment SMS can confirm a deposit by its pay code or transaction ID.">
          <Num value={windowMin} onChange={setWindowMin} step="1" />
        </Field>
        <Field label="Name match (min)" hint="For transfers from another network, matched by the sender's full name only.">
          <Num value={nameWindow} onChange={setNameWindow} step="1" />
        </Field>
      </div>
    </Group>
  );
}

function WithdrawSettings({ s, saved, onSaved }: GroupProps) {
  const limits = obj(s.withdraw_limits);
  const hours = obj(s.withdraw_hours);
  const [min, setMin] = useState(text(limits.min));
  const [max, setMax] = useState(text(limits.max));
  const [fee, setFee] = useState(text(Math.round(num(limits.fee_rate) * 10000) / 100));
  const [start, setStart] = useState(num(hours.start, 0));
  const [end, setEnd] = useState(num(hours.end, 24));
  const [needDeposit, setNeedDeposit] = useState(s.withdraw_requires_deposit !== false);
  const [wagering, setWagering] = useState(text(s.bonus_wagering ?? 1));
  const { busy, error, save } = useSave(s, onSaved);
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

  return (
    <Group
      title="Withdrawals"
      icon="arrow_outward"
      intro="Players withdraw only to the payout account they saved. Requests wait for you in the Withdrawals tab."
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          ['withdraw_limits', { min: parse(min), max: parse(max), fee_rate: Math.round(parse(fee) * 100) / 10000 }],
          ['withdraw_hours', { start, end }],
          ['withdraw_requires_deposit', needDeposit],
          ['bonus_wagering', parse(wagering)],
        ])
      }
    >
      <div className="grid grid-cols-3 gap-space-xs">
        <Field label="Min (GHS)">
          <Num value={min} onChange={setMin} />
        </Field>
        <Field label="Max (GHS)">
          <Num value={max} onChange={setMax} />
        </Field>
        <Field label="Fee (%)">
          <Num value={fee} onChange={setFee} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Opens at" hint="Platform time zone (see Security).">
          <select value={start} onChange={(e) => setStart(Number(e.target.value))} className={INPUT}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {hh(h)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Closes at" hint={start === 0 && end === 24 ? 'Open all day.' : undefined}>
          <select value={end} onChange={(e) => setEnd(Number(e.target.value))} className={INPUT}>
            {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => (
              <option key={h} value={h} disabled={h <= start}>
                {h === 24 ? '24:00 (midnight)' : hh(h)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Switch label="Deposit before the first withdrawal" hint="Players must have a credited deposit to withdraw." checked={needDeposit} onChange={setNeedDeposit} />
      <Field label="Bonus wagering (times)" hint="Bonus money (check-ins, tasks, promo codes, referrals) must be bet this many times before it can be withdrawn. 0 turns the lock off.">
        <Num value={wagering} onChange={setWagering} />
      </Field>
    </Group>
  );
}

function CryptoSettings({ s, saved, onSaved }: GroupProps) {
  const addresses = obj(s.crypto_addresses);
  const [addr, setAddr] = useState({
    TRC20: text(addresses.TRC20),
    BEP20: text(addresses.BEP20),
    ERC20: text(addresses.ERC20),
    BTC: text(addresses.BTC),
  });
  const [minUsd, setMinUsd] = useState(text(s.crypto_deposit_min_usd));
  const [fx, setFx] = useState(text(s.fx_ghs_per_usd));
  const { busy, error, save } = useSave(s, onSaved);
  const LABEL = { TRC20: 'USDT · TRON (TRC-20)', BEP20: 'USDT · BNB Chain (BEP-20)', ERC20: 'USDT · Ethereum (ERC-20)', BTC: 'Bitcoin' } as const;

  return (
    <Group
      title="Crypto"
      icon="currency_bitcoin"
      intro="Leave an address empty to hide that network. Crypto deposits are checked by hand in the Deposits tab."
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          ['crypto_addresses', Object.fromEntries(Object.entries(addr).map(([k, v]) => [k, v.trim()]))],
          ['crypto_deposit_min_usd', parse(minUsd)],
          ['fx_ghs_per_usd', parse(fx)],
        ])
      }
    >
      {(Object.keys(addr) as (keyof typeof addr)[]).map((k) => (
        <Field key={k} label={LABEL[k]}>
          <Text value={addr[k]} onChange={(v) => setAddr((a) => ({ ...a, [k]: v }))} placeholder="Wallet address" mono />
        </Field>
      ))}
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Min deposit (USD)">
          <Num value={minUsd} onChange={setMinUsd} />
        </Field>
        <Field label="GHS per 1 USD">
          <Num value={fx} onChange={setFx} />
        </Field>
      </div>
    </Group>
  );
}

function RewardSettings({ s, saved, onSaved }: GroupProps) {
  const [rewards, setRewards] = useState(Array.isArray(s.check_in_rewards) ? s.check_in_rewards.join(', ') : '');
  const [target, setTarget] = useState(text(s.referral_target));
  const [bonus, setBonus] = useState(text(s.referral_bonus));
  const { busy, error, save } = useSave(s, onSaved);
  return (
    <Group
      title="Rewards"
      icon="card_giftcard"
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          ['check_in_rewards', rewards.split(/[\s,]+/).filter(Boolean).map(Number)],
          ['referral_target', parse(target)],
          ['referral_bonus', parse(bonus)],
        ])
      }
    >
      <Field label="Daily check-in rewards (GHS)" hint="One amount per day of the streak, separated by commas (up to 31 days).">
        <Text value={rewards} onChange={setRewards} placeholder="1, 2, 3, 5, 8, 10, 20" />
      </Field>
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Friends needed" hint="Verified friends for the referral bonus.">
          <Num value={target} onChange={setTarget} step="1" />
        </Field>
        <Field label="Referral bonus (GHS)">
          <Num value={bonus} onChange={setBonus} />
        </Field>
      </div>
    </Group>
  );
}

/** House edge as a percentage for the form: 0.05 -> "5". */
const percent = (v: unknown) => text(Math.round(num(v) * 10000) / 100);
/** A typed percentage as the stored fraction: "5" -> 0.05 (NaN when empty). */
const fraction = (t: string) => Math.round(parse(t) * 100) / 10000;

function GameSettings({ s, saved, onSaved }: GroupProps) {
  const limits = obj(s.game_limits);
  const [games, setGames] = useState(() =>
    Object.fromEntries(
      Object.entries(limits).map(([k, v]) => [
        k,
        // The edge only shows once the house-edge SQL has added it (before that the games ignore it).
        { min: text(obj(v).min), max: text(obj(v).max), edge: 'edge' in obj(v) ? percent(obj(v).edge) : null },
      ]),
    ),
  );
  const withEdge = Object.values(games).some((g) => g.edge !== null);
  const cols = withEdge ? 'grid-cols-[1fr_4.25rem_4.25rem_3.75rem]' : 'grid-cols-[1fr_5.5rem_5.5rem]';
  const { busy, error, save } = useSave(s, onSaved);
  const set = (k: string, change: Partial<(typeof games)[string]>) => setGames((g) => ({ ...g, [k]: { ...g[k], ...change } }));
  return (
    <Group
      title="Game stakes"
      icon="sports_esports"
      intro={
        withEdge
          ? 'Smallest and largest bet per round in GHS, and the house edge: the share of all stakes the game keeps on average (0 to 25%).'
          : 'Smallest and largest bet per round, in GHS.'
      }
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          [
            'game_limits',
            Object.fromEntries(
              Object.entries(games).map(([k, v]) => [
                k,
                { min: parse(v.min), max: parse(v.max), ...(v.edge === null ? {} : { edge: fraction(v.edge) }) },
              ]),
            ),
          ],
        ])
      }
    >
      <div className={`grid ${cols} gap-space-xs font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider`}>
        <span>Game</span>
        <span>Min</span>
        <span>Max</span>
        {withEdge && <span>Edge %</span>}
      </div>
      {Object.entries(games).map(([k, v]) => (
        <div key={k} className={`grid ${cols} items-center gap-space-xs`}>
          <span className="font-label-md text-label-md text-on-surface">{GAMES[k] ?? k}</span>
          <Num value={v.min} onChange={(t) => set(k, { min: t })} label={`${GAMES[k] ?? k} minimum`} />
          <Num value={v.max} onChange={(t) => set(k, { max: t })} label={`${GAMES[k] ?? k} maximum`} />
          {v.edge !== null && <Num value={v.edge} onChange={(t) => set(k, { edge: t })} step="0.1" label={`${GAMES[k] ?? k} house edge %`} />}
        </div>
      ))}
      {withEdge && (
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Aviator builds the edge into where the plane flies away. Red or Black pays 2 × (1 − edge) for a right guess.
          In Bottle Flip an upright landing stays standing (1 − edge) ÷ 2 of the time, so even a perfect flipper gets
          back at most 1 − edge.
        </p>
      )}
    </Group>
  );
}

function SupportSettings({ s, saved, onSaved }: GroupProps) {
  const contacts = obj(s.support_contacts);
  const keys = Array.from(new Set([...Object.keys(CONTACTS), ...Object.keys(contacts)]));
  const [values, setValues] = useState(() => Object.fromEntries(keys.map((k) => [k, text(contacts[k])])));
  const { busy, error, save } = useSave(s, onSaved);
  return (
    <Group
      title="Support contacts"
      icon="support_agent"
      intro="Shown on the Support page. Leave empty to hide one."
      busy={busy}
      error={error}
      saved={saved}
      onSave={() => save([['support_contacts', Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]))]])}
    >
      {keys.map((k) => (
        <Field key={k} label={CONTACTS[k]?.label ?? k}>
          <Text value={values[k]} onChange={(v) => setValues((c) => ({ ...c, [k]: v }))} placeholder={CONTACTS[k]?.placeholder} />
        </Field>
      ))}
    </Group>
  );
}

function SecuritySettings({ s, saved, onSaved }: GroupProps) {
  const [perIp, setPerIp] = useState(text(s.signup_max_per_ip_per_day));
  const [zone, setZone] = useState(text(s.platform_timezone));
  const [sameCountry, setSameCountry] = useState(s.signup_country_match === true);
  const { busy, error, save } = useSave(s, onSaved);
  return (
    <Group
      title="Security and time"
      icon="verified_user"
      intro="One account per device is set in the Devices tab."
      busy={busy}
      error={error}
      saved={saved}
      onSave={() =>
        save([
          ['signup_country_match', sameCountry],
          ['signup_max_per_ip_per_day', parse(perIp)],
          ['platform_timezone', zone.trim()],
        ])
      }
    >
      <Switch
        label="Phone number must match location"
        hint="Refuse a sign-up when the phone number is from another country than the one it connects from (a VPN, a proxy or a foreign SIM). Sign-ups that can't be located are let through. Refusals show in the Devices tab."
        checked={sameCountry}
        onChange={setSameCountry}
      />
      <div className="grid grid-cols-2 gap-space-xs">
        <Field label="Sign-ups per network a day" hint="New accounts allowed from one internet connection each day.">
          <Num value={perIp} onChange={setPerIp} step="1" />
        </Field>
        <Field label="Time zone" hint="For withdrawal hours, check-ins and “today”, e.g. Africa/Accra.">
          <Text value={zone} onChange={setZone} placeholder="Africa/Accra" />
        </Field>
      </div>
    </Group>
  );
}
