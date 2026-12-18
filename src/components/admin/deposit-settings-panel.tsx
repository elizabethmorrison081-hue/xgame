'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import { NetworkLogo } from '@/components/payments/network-logo';
import { SECTIONS } from './admin-sections';
import { BTN_QUIET, Field, INPUT } from './admin-ui';
import {
  chars,
  checkInt,
  checkNum,
  firstProblem,
  More,
  numOr,
  NumInput,
  obj,
  parse,
  Row,
  SettingCard,
  SettingsState,
  Switch,
  Text,
  text,
  useAdminSettings,
  useSettingForm,
  type FormSpec,
  type SettingsApi,
} from './settings-kit';
import { isPhoneSender, isUnknownSender, localNumber, SENDERS_MAX, senderProblem } from './settings-rules';

// ---- Deposit methods and limits -----------------------------------------------------------------

type MethodsForm = { momo: boolean; crypto: boolean; min: string; max: string };

const METHODS: FormSpec<MethodsForm> = {
  keys: ['deposit_methods', 'deposit_limits'],
  read: (v) => {
    const m = obj(v.deposit_methods);
    const l = obj(v.deposit_limits);
    return { momo: m.momo !== false, crypto: m.crypto !== false, min: text(l.min), max: text(l.max) };
  },
  write: (f, v) => [
    ['deposit_methods', { ...obj(v.deposit_methods), momo: f.momo, crypto: f.crypto }],
    ['deposit_limits', { ...obj(v.deposit_limits), min: parse(f.min), max: parse(f.max) }],
  ],
  check: (f) =>
    firstProblem(
      checkNum(f.min, 0, undefined, 'Smallest deposit', true),
      checkNum(f.max, 0, undefined, 'Largest deposit', true),
      parse(f.min) > parse(f.max) ? 'The smallest deposit can’t be above the largest.' : '',
    ),
  confirm: (f, v) => {
    const m = obj(v.deposit_methods);
    const stopped = [m.momo !== false && !f.momo ? 'mobile money' : '', m.crypto !== false && !f.crypto ? 'crypto' : ''].filter(Boolean);
    return stopped.length > 0
      ? {
          title: `Stop ${stopped.join(' and ')} deposits?`,
          body: 'Players can’t start new deposits that way until you turn it back on. Deposits already started still confirm.',
          confirmLabel: 'Stop deposits',
          danger: true,
        }
      : null;
  },
};

// ---- MoMo numbers -------------------------------------------------------------------------------

const NETWORKS = [
  { id: 'mtn', name: 'MTN MoMo' },
  { id: 'telecel', name: 'Telecel Cash' },
  { id: 'at', name: 'AT Money' },
] as const;

type NetworkId = (typeof NETWORKS)[number]['id'];
type Account = { number: string; name: string; enabled: boolean };
type AccountsForm = Record<NetworkId, Account>;

const ACCOUNTS: FormSpec<AccountsForm> = {
  keys: ['momo_accounts'],
  read: (v) => {
    const all = obj(v.momo_accounts);
    return Object.fromEntries(
      NETWORKS.map((n) => {
        const a = obj(all[n.id]);
        return [n.id, { number: text(a.number), name: text(a.name), enabled: a.enabled !== false }];
      }),
    ) as AccountsForm;
  },
  write: (f, v) => [
    [
      'momo_accounts',
      {
        ...obj(v.momo_accounts),
        ...Object.fromEntries(NETWORKS.map((n) => [n.id, { ...obj(obj(v.momo_accounts)[n.id]), number: localNumber(f[n.id].number), name: f[n.id].name.trim(), enabled: f[n.id].enabled }])),
      },
    ],
  ],
  check: (f) => {
    for (const n of NETWORKS) {
      const number = localNumber(f[n.id].number);
      if (number && !/^0[0-9]{9}$/.test(number)) return `${n.name}: the number is 10 digits starting with 0.`;
      if (chars(f[n.id].name.trim()) > 60) return `${n.name}: the name is 60 characters at most.`;
    }
    return '';
  },
};

// ---- MoMo deposit accounts (any number, one at random per request) -----------------------------

type PoolAccount = { network: NetworkId; number: string; name: string; enabled: boolean };
const POOL_MAX = 30;
const isNetwork = (v: unknown): v is NetworkId => v === 'mtn' || v === 'telecel' || v === 'at';

const POOL: FormSpec<{ list: PoolAccount[] }> = {
  keys: ['momo_deposit_accounts'],
  read: (v) => ({
    list: (Array.isArray(v.momo_deposit_accounts) ? v.momo_deposit_accounts : []).map((raw) => {
      const a = obj(raw);
      return { network: isNetwork(a.network) ? a.network : 'mtn', number: text(a.number), name: text(a.name), enabled: a.enabled !== false };
    }),
  }),
  write: (f) => [
    ['momo_deposit_accounts', f.list.map((a) => ({ network: a.network, number: localNumber(a.number), name: a.name.trim(), enabled: a.enabled }))],
  ],
  check: (f) => {
    if (f.list.length > POOL_MAX) return `At most ${POOL_MAX} accounts.`;
    const seen = new Set<string>();
    for (const [i, a] of f.list.entries()) {
      const number = localNumber(a.number);
      const which = `Account ${i + 1}`;
      if (!/^0[0-9]{9}$/.test(number)) return `${which}: the number is 10 digits starting with 0.`;
      if (seen.has(number)) return `${which}: ${number} is in the list twice.`;
      seen.add(number);
      if (chars(a.name.trim()) > 60) return `${which}: the name is 60 characters at most.`;
    }
    return '';
  },
  confirm: (f, v) => {
    const before = Array.isArray(v.momo_deposit_accounts) ? v.momo_deposit_accounts.map((a) => text(obj(a).number)) : [];
    const removed = before.filter((n) => !f.list.some((a) => localNumber(a.number) === n));
    if (removed.length > 0) {
      return {
        title: `Remove ${removed.join(', ')}?`,
        body: 'New deposit requests won’t use it. Requests already made to it still show it, and still confirm from its SMS.',
        confirmLabel: 'Remove',
        danger: true,
      };
    }
    return f.list.some((a) => a.enabled) || f.list.length === 0 && before.length === 0
      ? null
      : {
          title: 'No account in use?',
          body: 'Players can’t make mobile money deposits until an account is in use.',
          confirmLabel: 'Save anyway',
          danger: true,
        };
  },
};

// ---- Auto-confirm (MoMo SMS matching) -----------------------------------------------------------

type MatchForm = { window: string; nameWindow: string; autoMax: string };

const MATCH: FormSpec<MatchForm> = {
  keys: ['momo_match'],
  read: (v) => {
    const m = obj(v.momo_match);
    return { window: text(numOr(m.window_minutes, 120)), nameWindow: text(numOr(m.name_window_minutes, 30)), autoMax: text(numOr(m.auto_max, 0)) };
  },
  write: (f, v) => [
    ['momo_match', { ...obj(v.momo_match), window_minutes: parse(f.window), name_window_minutes: parse(f.nameWindow), auto_max: parse(f.autoMax) }],
  ],
  check: (f) =>
    firstProblem(
      checkInt(f.window, 5, 1440, 'Code / ID match'),
      checkInt(f.nameWindow, 5, 240, 'Name match'),
      checkNum(f.autoMax, 0, 100_000_000, 'Largest automatic deposit'),
    ),
};

// ---- Trusted SMS senders ------------------------------------------------------------------------

const SENDERS: FormSpec<{ list: string[] }> = {
  keys: ['momo_senders'],
  read: (v) => ({ list: Array.isArray(v.momo_senders) ? v.momo_senders.map(text) : [] }),
  write: (f) => [['momo_senders', f.list]],
  check: (f) => {
    // Saved before these were refused: the server won't take the list back with them in it.
    const never = f.list.filter((s) => isUnknownSender(s) || isPhoneSender(s));
    if (never.length > 0) return `Remove ${never.map((s) => `“${s}”`).join(', ')}: ${never.length === 1 ? 'it' : 'they'} can never be trusted.`;
    if (f.list.length === 0) return 'Keep at least one trusted sender, or no payment SMS can confirm a deposit.';
    return f.list.length > SENDERS_MAX ? `At most ${SENDERS_MAX} senders.` : '';
  },
  confirm: (f, v) => {
    const before = Array.isArray(v.momo_senders) ? v.momo_senders.map(text) : [];
    const removed = before.filter((s) => !f.list.includes(s));
    return removed.length > 0
      ? {
          title: `Stop trusting ${removed.join(', ')}?`,
          body: 'Payment SMS from a sender not in the list are kept as “untrusted sender” and never confirm a deposit.',
          confirmLabel: 'Save',
          danger: true,
        }
      : null;
  },
};

// ---- Crypto -------------------------------------------------------------------------------------

const ADDRESS_LABELS = { TRC20: 'USDT · TRON (TRC-20)', BEP20: 'USDT · BNB Chain (BEP-20)', ERC20: 'USDT · Ethereum (ERC-20)', BTC: 'Bitcoin' } as const;
type AddressKey = keyof typeof ADDRESS_LABELS;
type CryptoForm = { minUsd: string; fx: string; addresses: Record<AddressKey, string> };

const CRYPTO: FormSpec<CryptoForm> = {
  keys: ['crypto_deposit_min_usd', 'fx_ghs_per_usd', 'crypto_addresses'],
  read: (v) => {
    const a = obj(v.crypto_addresses);
    return {
      minUsd: text(v.crypto_deposit_min_usd),
      fx: text(v.fx_ghs_per_usd),
      addresses: { TRC20: text(a.TRC20), BEP20: text(a.BEP20), ERC20: text(a.ERC20), BTC: text(a.BTC) },
    };
  },
  write: (f) => [
    ['crypto_deposit_min_usd', parse(f.minUsd)],
    ['fx_ghs_per_usd', parse(f.fx)],
    ['crypto_addresses', Object.fromEntries(Object.entries(f.addresses).map(([k, a]) => [k, a.trim()]))],
  ],
  check: (f) =>
    firstProblem(
      checkNum(f.minUsd, 0, undefined, 'Smallest crypto deposit'),
      checkNum(f.fx, 0, undefined, 'Exchange rate', true),
      Object.values(f.addresses).some((a) => chars(a.trim()) > 120) ? 'An address is 120 characters at most.' : '',
    ),
};

/** MoMo numbers, deposit methods and limits, auto-confirm, trusted senders and crypto. */
export function DepositSettingsPanel() {
  const s = useAdminSettings(SECTIONS.payments.live);
  if (!s.values) return <SettingsState error={s.error} />;
  return <Forms api={{ values: s.values, remember: s.remember, reload: s.reload }} />;
}

function Forms({ api }: { api: SettingsApi }) {
  const methods = useSettingForm(api, METHODS);
  const accounts = useSettingForm(api, ACCOUNTS);
  const pool = useSettingForm(api, POOL);
  const match = useSettingForm(api, MATCH);
  const senders = useSettingForm(api, SENDERS);
  const crypto = useSettingForm(api, CRYPTO);
  // Settings added with the cap and the sender list arrive together (the admin-control database update).
  const newDb = senders.has('momo_senders');
  const patch = (id: NetworkId, change: Partial<Account>) => accounts.update((f) => ({ ...f, [id]: { ...f[id], ...change } }));

  return (
    <div className="flex flex-col gap-space-md">
      <SettingCard form={methods} icon="add_card" title="Deposit methods and limits" help="How players can add money, and how much at a time.">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-space-md gap-y-space-sm">
          <Switch label="Mobile money" hint="Paid to your MoMo accounts below, from any network." checked={methods.form.momo} onChange={(v) => methods.set({ momo: v })} />
          <Switch label="Crypto" hint="USDT and the addresses below." checked={methods.form.crypto} onChange={(v) => methods.set({ crypto: v })} />
        </div>
        <Row>
          <Field label="Smallest deposit">
            <NumInput value={methods.form.min} onChange={(v) => methods.set({ min: v })} unit="GHS" />
          </Field>
          <Field label="Largest deposit">
            <NumInput value={methods.form.max} onChange={(v) => methods.set({ max: v })} unit="GHS" />
          </Field>
        </Row>
      </SettingCard>

      {pool.has('momo_deposit_accounts') ? (
        <PoolCard form={pool} />
      ) : (
      <SettingCard
        form={accounts}
        icon="send_to_mobile"
        title="MoMo numbers"
        help="The merchant numbers players pay to. Each phone must forward its payment SMS (Payment SMS) for deposits to confirm themselves."
      >
        {NETWORKS.map((n) => (
          <div key={n.id} className="flex flex-col gap-space-xs rounded-lg bg-surface-container-low p-space-sm">
            <Switch
              label={n.name}
              hint={
                !accounts.form[n.id].enabled
                  ? 'Hidden from players.'
                  : localNumber(accounts.form[n.id].number)
                    ? 'Players can pay to this number.'
                    : 'Add the number players pay to.'
              }
              icon={<NetworkLogo network={n.id} className="w-7 h-7" />}
              checked={accounts.form[n.id].enabled}
              onChange={(v) => patch(n.id, { enabled: v })}
            />
            <Row>
              <Field label="Number">
                <Text value={accounts.form[n.id].number} onChange={(v) => patch(n.id, { number: v })} placeholder="0XX XXX XXXX" mono />
              </Field>
              <Field label="Name players see">
                <Text value={accounts.form[n.id].name} onChange={(v) => patch(n.id, { name: v })} placeholder="XGAME Ltd" maxLength={60} />
              </Field>
            </Row>
          </div>
        ))}
      </SettingCard>
      )}

      <SettingCard form={match} icon="bolt" title="Auto-confirm" help="How a payment SMS confirms a deposit by itself. Anything that doesn’t match waits for you in Deposits.">
        <Row three>
          <Field label="Code / ID match" hint="How long a payment SMS can confirm a deposit by its pay code or transaction ID (5 to 1440).">
            <NumInput value={match.form.window} onChange={(v) => match.set({ window: v })} step="1" unit="min" />
          </Field>
          <Field label="Name match" hint="Transfers from another network, matched by the sender’s full name (5 to 240).">
            <NumInput value={match.form.nameWindow} onChange={(v) => match.set({ nameWindow: v })} step="1" unit="min" />
          </Field>
          <Field label="Largest automatic" hint="Bigger payments are linked to their SMS but wait for your approval. 0 = no cap.">
            <NumInput value={match.form.autoMax} onChange={(v) => match.set({ autoMax: v })} unit="GHS" disabled={!newDb} />
          </Field>
        </Row>
      </SettingCard>

      <SendersCard form={senders} />

      <SettingCard form={crypto} icon="currency_bitcoin" title="Crypto deposits" help="The smallest crypto deposit and the rate used to turn dollars into GHS.">
        <Row>
          <Field label="Smallest crypto deposit">
            <NumInput value={crypto.form.minUsd} onChange={(v) => crypto.set({ minUsd: v })} unit="USD" />
          </Field>
          <Field label="Exchange rate" hint="GHS for 1 USD.">
            <NumInput value={crypto.form.fx} onChange={(v) => crypto.set({ fx: v })} unit="GHS" />
          </Field>
        </Row>
        <More label="Fixed wallet addresses">
          <p className="font-body-sm text-body-sm text-on-surface-variant">Leave one empty to hide that network. Deposits to these addresses are checked by hand in Deposits.</p>
          {(Object.keys(ADDRESS_LABELS) as AddressKey[]).map((k) => (
            <Field key={k} label={ADDRESS_LABELS[k]}>
              <Text
                value={crypto.form.addresses[k]}
                onChange={(v) => crypto.update((f) => ({ ...f, addresses: { ...f.addresses, [k]: v } }))}
                placeholder="Wallet address"
                mono
                maxLength={120}
              />
            </Field>
          ))}
        </More>
      </SettingCard>
    </div>
  );
}

function PoolCard({ form: pool }: { form: ReturnType<typeof useSettingForm<{ list: PoolAccount[] }>> }) {
  const list = pool.form.list;
  const patch = (i: number, change: Partial<PoolAccount>) =>
    pool.update((f) => ({ list: f.list.map((a, j) => (j === i ? { ...a, ...change } : a)) }));
  const inUse = list.filter((a) => a.enabled).length;

  return (
    <SettingCard
      form={pool}
      icon="send_to_mobile"
      title="MoMo deposit accounts"
      help="The numbers players pay to. Players see one Mobile Money option; each deposit request is given one account in use, at random, and players can pay it from any network. Each phone must forward its payment SMS (Payment SMS) for deposits to confirm themselves."
    >
      {list.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">No accounts yet: players can’t deposit by mobile money until you add one.</p>
      ) : (
        <ul className="flex flex-col gap-space-xs" aria-label="MoMo deposit accounts">
          {list.map((a, i) => (
            <li key={i} className={`flex flex-col gap-space-xs rounded-lg bg-surface-container-low p-space-sm${a.enabled ? '' : ' opacity-70'}`}>
              <div className="flex items-center justify-between gap-space-sm">
                <div role="radiogroup" aria-label={`Account ${i + 1} network`} className="flex gap-1.5">
                  {NETWORKS.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      role="radio"
                      aria-checked={a.network === n.id}
                      title={n.name}
                      aria-label={n.name}
                      onClick={() => patch(i, { network: n.id })}
                      className={`rounded-full p-0.5 transition-all ${a.network === n.id ? 'ring-2 ring-secondary-container' : 'opacity-40 hover:opacity-80'}`}
                    >
                      <NetworkLogo network={n.id} className="w-7 h-7" />
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-space-sm">
                  <Switch label="In use" checked={a.enabled} onChange={(v) => patch(i, { enabled: v })} />
                  <button
                    type="button"
                    aria-label={`Remove account ${i + 1}`}
                    title="Remove"
                    onClick={() => pool.update((f) => ({ list: f.list.filter((_, j) => j !== i) }))}
                    className="w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-on-surface-variant hover:text-error hover:bg-surface-container-highest"
                  >
                    <Icon name="delete" className="text-[18px]" />
                  </button>
                </div>
              </div>
              <Row>
                <Field label={`${NETWORKS.find((n) => n.id === a.network)?.name ?? 'MoMo'} number`}>
                  <Text value={a.number} onChange={(v) => patch(i, { number: v })} placeholder="0XX XXX XXXX" mono />
                </Field>
                <Field label="Name players see">
                  <Text value={a.name} onChange={(v) => patch(i, { name: v })} placeholder="XGAME Ltd" maxLength={60} />
                </Field>
              </Row>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between gap-space-sm">
        <p className="font-body-sm text-[11px] text-on-surface-variant">
          {list.length} of {POOL_MAX} · {inUse} in use
        </p>
        <button
          type="button"
          disabled={list.length >= POOL_MAX}
          onClick={() => pool.update((f) => ({ list: [...f.list, { network: 'mtn', number: '', name: '', enabled: true }] }))}
          className={`${BTN_QUIET} shrink-0`}
        >
          <Icon name="add" className="text-[18px]" />
          Add account
        </button>
      </div>
    </SettingCard>
  );
}

function SendersCard({ form: senders }: { form: ReturnType<typeof useSettingForm<{ list: string[] }>> }) {
  const [name, setName] = useState('');
  const [why, setWhy] = useState('');
  const list = senders.form.list;

  const add = () => {
    const problem = senderProblem(name, list);
    setWhy(problem);
    if (problem) return;
    senders.update((f) => ({ list: [...f.list, name.trim()] }));
    setName('');
  };

  return (
    <SettingCard
      form={senders}
      icon="verified_user"
      title="Trusted SMS senders"
      help="Only payment SMS from these sender names can confirm a deposit. Others are kept as “untrusted sender” in Payment SMS."
    >
      {list.length === 0 ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">No trusted senders yet.</p>
      ) : (
        <ul className="flex flex-wrap gap-space-xs" aria-label="Trusted senders">
          {list.map((s) => (
            <li
              key={s}
              className={`h-8 pl-3 pr-1 rounded-full flex items-center gap-1 font-label-md text-label-md ${isUnknownSender(s) || isPhoneSender(s) ? 'bg-error-container/40 text-error' : 'bg-surface-container-high text-on-surface'}`}
            >
              <span className="max-w-[14rem] truncate">{s}</span>
              <button
                type="button"
                aria-label={`Remove ${s}`}
                title={`Remove ${s}`}
                onClick={() => senders.update((f) => ({ list: f.list.filter((x) => x !== s) }))}
                className="w-6 h-6 rounded-full flex items-center justify-center text-on-surface-variant hover:text-error hover:bg-surface-container-highest"
              >
                <Icon name="close" className="text-[16px]" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex gap-space-xs">
          <input
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setWhy('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                // Enter adds the name instead of saving the card.
                e.preventDefault();
                add();
              }
            }}
            placeholder="Sender name, e.g. MobileMoney"
            aria-label="Sender name to trust"
            maxLength={30}
            spellCheck={false}
            className={INPUT}
          />
          <button type="button" onClick={add} disabled={!name.trim()} className={`${BTN_QUIET} shrink-0`}>
            <Icon name="add" className="text-[18px]" />
            Add
          </button>
        </div>
        {why && <p className="font-body-sm text-body-sm text-error">{why}</p>}
        <p className="font-body-sm text-[11px] text-on-surface-variant">
          {list.length} of 30 · The name exactly as the phone shows it as the SMS sender. Capitals don’t matter. Phone numbers and “unknown” (an SMS
          sent without its sender) are never trusted.
        </p>
      </div>
    </SettingCard>
  );
}
