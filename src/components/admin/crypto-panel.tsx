'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import { getJson, postJson, rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { useLive, type LiveTopic } from '@/lib/live';
import { formatMoney, num } from '@/lib/money';
import { addressLink, gasText, hourText, NETWORK_NAMES, shortHash, txLink, USDT_NETWORKS, type UsdtNetwork } from '@/lib/usdt';
import { SECTIONS } from './admin-sections';
import {
  ago,
  BTN_PRIMARY,
  BTN_QUIET,
  Card,
  Chip,
  CopyButton,
  Detail,
  ErrorNote,
  Field,
  INPUT,
  LiveSavedNote,
  Loading,
  Stat,
  Toggle,
  useConfirm,
  usePoll,
  when,
  MoneyLock,
} from './admin-ui';
import { StaleNote, useFormSync, type FormSync } from './ops-form-sync';
import { CRON_SECRET_MIN, cronSecretProblem } from './settings-rules';

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(obj) : []);
const usdt = (v: unknown) => `${formatMoney(num(v))} USDT`;
const strings = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

type Wallet = { hot: string; cold: string; usdt?: string; gas?: string; transfer_fee?: string; error?: string };
type Server =
  | { configured: false; missing: string[] }
  | {
      configured: true;
      /** CRYPTO_CRON_SECRET on the server: set, missing, or set but shorter than 32 (refused). */
      cron_secret: boolean | 'too_short';
      /** ok, invalid (TronGrid refuses it), unreachable (couldn't check), missing. */
      trongrid: 'ok' | 'invalid' | 'unreachable' | 'missing';
      limits: { max_payout: string; daily_payout: string; hot_target: string };
      wallets: Partial<Record<UsdtNetwork, Wallet>>;
    };
type Reply = { ok: true; overview: Raw; server: Server; /** When the browser got it (epoch ms). */ loadedAt?: number };

const LIVE: readonly LiveTopic[] = SECTIONS.crypto.live ?? [];

const ENV_HELP: Record<string, string> = {
  CRYPTO_MNEMONIC: 'the 24-word deposit seed (from npm run crypto:setup)',
  CRYPTO_COLD_TRON: 'your own TRON wallet address',
  CRYPTO_COLD_BSC: 'your own BNB Smart Chain wallet address',
};

/** Admin > Crypto wallets: automatic USDT deposits, collection and the daily payouts. */
export function CryptoPanel({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<Reply | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    getJson<Reply>('/api/crypto/admin').then(
      (reply) => {
        if (alive) {
          setData({ ...reply, loadedAt: Date.now() });
          setError('');
        }
      },
      (err: unknown) => {
        if (alive) setError(friendlyMessage(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [version]);

  // The page asks the chains for wallet balances, so live changes reload it at most every few
  // seconds; and every minute in case a change was missed.
  useLive(LIVE, reload, 3000);
  usePoll(reload, 60_000);
  const { formFor, done } = useFormSync();
  // Kept here: the form starts again from the saved values right after a save.
  const [payoutSaved, setPayoutSaved] = useState(false);

  const changed = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);

  if (!data) {
    return error ? (
      <Card>
        <ErrorNote message={error} />
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          If you haven&apos;t yet, run supabase/migrations/20261108120000_crypto_auto.sql in the Supabase SQL Editor.
        </p>
        <button type="button" onClick={reload} className={BTN_QUIET}>
          Try again
        </button>
      </Card>
    ) : (
      <Loading rows={3} />
    );
  }

  const { overview, server } = data;
  const settings = obj(overview.settings);
  const tick = obj(overview.tick);
  const result = obj(tick.last_result);
  const keysChanged = result.error === 'keys_changed';
  const auto = obj(settings.auto);
  const payout = formFor('payouts', { hour: auto.payout_hour, fee: auto.network_fee, rules: settings.rules });

  return (
    <div className="flex flex-col gap-space-sm">
      {keysChanged && (
        <div role="alert" className="rounded-lg bg-error-container/40 p-space-md flex items-start gap-space-xs text-error">
          <Icon name="warning" className="text-[22px] shrink-0" />
          <p className="font-body-sm text-body-sm">
            <strong>Everything automatic is stopped.</strong> The deposit seed (CRYPTO_MNEMONIC) on the server is not the one first used,
            so the deposit addresses players were given would not match. Put the original seed back where the app is hosted.
          </p>
        </div>
      )}
      <Checklist server={server} settings={settings} tick={tick} loadedAt={data.loadedAt ?? 0} />
      {/* Support admins see these but can't change them. */}
      <MoneyLock className="flex flex-col gap-space-md">
      <Scheduler settings={settings} tick={tick} server={server} onChanged={changed} />
      {USDT_NETWORKS.map((n) => (
        <NetworkCard key={n} network={n} overview={overview} server={server} onChanged={changed} />
      ))}
      <PayoutSettings
        key={payout.key}
        settings={settings}
        server={server}
        sync={payout.sync}
        saved={payoutSaved}
        onChanged={() => {
          done('payouts');
          setPayoutSaved(true);
          setTimeout(() => setPayoutSaved(false), 2500);
          changed();
        }}
      />
      </MoneyLock>
      <Activity overview={overview} />
      <button type="button" onClick={reload} className={`${BTN_QUIET} self-center`}>
        <Icon name="refresh" className="text-[18px]" />
        Refresh
      </button>
    </div>
  );
}

function Step({ done, title, children }: { done: boolean; title: string; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-space-xs">
      <Icon name={done ? 'check_circle' : 'pending'} className={`text-[20px] shrink-0 ${done ? 'text-primary' : 'text-tertiary'}`} filled={done} />
      <div className="min-w-0 flex flex-col gap-0.5">
        <span className="font-label-lg text-label-lg text-on-surface font-semibold">{title}</span>
        {children && <span className="font-body-sm text-body-sm text-on-surface-variant">{children}</span>}
      </div>
    </div>
  );
}

function Checklist({ server, settings, tick, loadedAt }: { server: Server; settings: Raw; tick: Raw; loadedAt: number }) {
  const networks = obj(obj(settings.auto).networks);
  const anyOn = networks.TRC20 === true || networks.BEP20 === true;
  const lastRun = tick.last_run_at ? Date.parse(String(tick.last_run_at)) : NaN;
  const running = Number.isFinite(lastRun) && loadedAt - lastRun < 3 * 60_000;
  return (
    <Card>
      <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Setup</h2>
      <Step done={server.configured} title="Server keys">
        {server.configured ? (
          'The deposit seed and your own wallets are set where the app is hosted.'
        ) : (
          <>
            Set these where the app is hosted, then redeploy:{' '}
            {server.missing.map((m, i) => (
              <span key={m}>
                {i > 0 && ', '}
                <code className="font-mono text-on-surface">{m}</code>
                {ENV_HELP[m] ? ` (${ENV_HELP[m]})` : ''}
              </span>
            ))}
            . See &quot;Automatic USDT&quot; in the README.
          </>
        )}
      </Step>
      {server.configured && (
        <Step done={server.trongrid === 'ok'} title="TronGrid API key">
          {server.trongrid === 'ok'
            ? 'Working: TRON is read without the strict free limit.'
            : server.trongrid === 'invalid'
              ? 'TronGrid refuses this key, so nothing on TRON works: copy TRONGRID_API_KEY again from trongrid.io and redeploy.'
              : server.trongrid === 'unreachable'
                ? 'Set, but TronGrid could not be reached to check it just now.'
                : 'Strongly recommended: a free key from trongrid.io in TRONGRID_API_KEY. Without one TRON allows 3 requests a second.'}
        </Step>
      )}
      <Step done={running} title="Scheduler">
        {running ? `Runs every minute. Last run ${ago(tick.last_run_at)}.` : 'Not running yet: set it up below.'}
      </Step>
      <Step done={anyOn} title="Networks on">
        {anyOn
          ? `On: ${USDT_NETWORKS.filter((n) => networks[n] === true).map((n) => NETWORK_NAMES[n]).join(' and ')}.`
          : 'Turn on TRON and BNB Smart Chain below once the steps above are done.'}
      </Step>
    </Card>
  );
}

function Scheduler({ settings, tick, server, onChanged }: { settings: Raw; tick: Raw; server: Server; onChanged: () => void }) {
  const savedUrl = String(settings.cron_url ?? '');
  // Shown only once loaded in the browser, so the page's own address is known.
  const [url, setUrl] = useState(() => savedUrl || window.location.origin);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const result = obj(tick.last_result);

  async function act(name: string, work: () => Promise<string>) {
    setBusy(name);
    setMessage(null);
    try {
      setMessage({ text: await work() });
      onChanged();
    } catch (err) {
      setMessage({ text: friendlyMessage(err), bad: true });
    } finally {
      setBusy('');
    }
  }

  const cleanUrl = url.trim().replace(/\/+$/, '');
  const secretProblem = secret.trim() ? cronSecretProblem(secret) : '';
  // A new secret saves both; with the saved secret and address, it only schedules again.
  const canSave = secret.trim()
    ? !secretProblem
    : Boolean(settings.cron_secret_set) && savedUrl !== '' && cleanUrl === savedUrl;
  const save = () =>
    act('save', async () => {
      if (secret.trim()) {
        await rpc('admin_update_setting', { p_key: 'crypto_cron', p_value: { url: cleanUrl, secret: secret.trim() } });
      }
      const scheduled = await postJson<{ result: { ok: boolean; error?: string } }>('/api/crypto/admin', { action: 'schedule' });
      setSecret('');
      return scheduled.result.ok
        ? 'Saved. The database now calls the app every minute.'
        : `Saved, but the database could not schedule it (${scheduled.result.error ?? 'pg_cron is off'}): turn on the pg_cron and pg_net extensions in Supabase, then try again.`;
    });

  return (
    <Card>
      <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Scheduler</h2>
      <p className="font-body-sm text-body-sm text-on-surface-variant">
        Every minute the database asks the app to look for deposits, move them on and, from the payout time, pay USDT withdrawals.
      </p>
      <Field label="App address" hint="Where the app is live, e.g. https://xgame.example.com">
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} className={INPUT} spellCheck={false} />
      </Field>
      <Field
        label="Scheduler secret"
        hint={
          settings.cron_secret_set
            ? 'Saved. Type it again only to change it: the same value as CRYPTO_CRON_SECRET on the server.'
            : `The same value as CRYPTO_CRON_SECRET on the server (${CRON_SECRET_MIN} or more letters, digits, - or _).`
        }
      >
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          aria-invalid={secretProblem !== ''}
          className={`${INPUT}${secretProblem ? ' ring-1 ring-error/70' : ''}`}
          autoComplete="off"
        />
      </Field>
      {secretProblem && <p className="font-body-sm text-body-sm text-error -mt-1">Scheduler secret: {secretProblem}</p>}
      {server.configured && server.cron_secret === 'too_short' ? (
        <ErrorNote
          message={`CRYPTO_CRON_SECRET on the server is shorter than ${CRON_SECRET_MIN} characters, so the server refuses the scheduler's calls. Set a longer one where the app is hosted, redeploy, and save the same value here.`}
        />
      ) : server.configured && !server.cron_secret ? (
        <ErrorNote message="CRYPTO_CRON_SECRET is not set on the server, so it refuses the scheduler's calls." />
      ) : null}
      <div className="grid grid-cols-2 gap-space-xs">
        <button type="button" disabled={busy !== '' || !canSave} onClick={() => void save()} className={BTN_PRIMARY}>
          {busy === 'save' ? '…' : 'Save & schedule'}
        </button>
        <button
          type="button"
          disabled={busy !== '' || !server.configured}
          onClick={() =>
            act('run', async () => {
              const r = await postJson<{ report: Raw }>('/api/crypto/admin', { action: 'run' });
              return r.report.skipped === 'busy' ? 'A run is already going; try again in a minute.' : 'Done. See the last run below.';
            })
          }
          className={BTN_QUIET}
        >
          {busy === 'run' ? 'Running…' : 'Run now'}
        </button>
      </div>
      {message && (
        <p role="status" className={`font-body-sm text-body-sm ${message.bad ? 'text-error' : 'text-primary'}`}>
          {message.text}
        </p>
      )}
      {tick.last_run_at ? (
        <div className="rounded-lg bg-surface-container-high p-space-sm flex flex-col gap-1">
          <Detail label="Last run" value={`${when(tick.last_run_at)} · ${ago(tick.last_run_at)}`} />
          {result.error ? <Detail label="Stopped" value={String(result.error)} /> : null}
          {USDT_NETWORKS.map((n) => {
            const r = obj(obj(result.networks)[n]);
            if (r.skipped) return <Detail key={n} label={NETWORK_NAMES[n]} value="Off" />;
            const notes = [...strings(r.errors), ...strings(r.notes)];
            return (
              <div key={n} className="flex flex-col gap-0.5">
                <Detail
                  label={NETWORK_NAMES[n]}
                  value={`checked ${num(r.scanned)} · credited ${num(r.credited)} · paid ${num(r.paid)} · collected ${num(r.swept)}`}
                />
                {[...new Set(notes)].map((t) => (
                  <span key={t} className="font-body-sm text-[11px] leading-snug text-tertiary">
                    {t}
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}
    </Card>
  );
}

function NetworkCard({ network, overview, server, onChanged }: { network: UsdtNetwork; overview: Raw; server: Server; onChanged: () => void }) {
  const settings = obj(overview.settings);
  const auto = obj(settings.auto);
  const on = obj(auto.networks)[network] === true;
  const stats = obj(obj(overview.networks)[network]);
  const wallet = server.configured ? server.wallets[network] : undefined;
  const queued = obj(stats.queued);
  const paidToday = obj(stats.paid_today);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const gas = network === 'TRC20' ? 'TRX' : 'BNB';

  async function toggle(next: boolean) {
    if (next && !server.configured) return setError('Set the server keys first (see Setup).');
    const ok = await confirm(
      next
        ? {
            title: `Turn on automatic USDT on ${NETWORK_NAMES[network]}?`,
            body: 'Players then get their own deposit address, and USDT withdrawals you approve are paid from the payout wallet.',
            confirmLabel: 'Turn on',
          }
        : {
            title: `Turn off automatic USDT on ${NETWORK_NAMES[network]}?`,
            body: 'Players go back to the manual crypto deposit, and approved USDT payouts on this network wait until you turn it on again or pay them by hand.',
            confirmLabel: 'Turn off',
            danger: true,
          },
    );
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await rpc('admin_update_setting', { p_key: 'crypto_auto', p_value: { ...auto, networks: { ...obj(auto.networks), [network]: next } } });
      onChanged();
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-space-sm">
        <div className="min-w-0">
          <h2 className="font-label-lg text-label-lg text-on-surface font-bold">USDT on {NETWORK_NAMES[network]}</h2>
          <p className="font-body-sm text-body-sm text-on-surface-variant">{on ? 'On: automatic deposits, and payouts once you approve them.' : 'Off: players use the manual crypto deposit.'}</p>
        </div>
        <Toggle checked={on} onChange={(next) => !busy && void toggle(next)} label={`Automatic USDT on ${NETWORK_NAMES[network]}`} />
      </div>
      <ErrorNote message={error} />

      {wallet && (
        <div className="rounded-lg bg-surface-container-high p-space-sm flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Payout wallet (on the server)</span>
          <AddressRow network={network} address={wallet.hot} />
          {wallet.error ? (
            <ErrorNote message={`Could not read its balance: ${wallet.error}`} />
          ) : (
            <>
              <Detail label="USDT" value={usdt(wallet.usdt)} />
              <Detail label={`${gas} for fees`} value={gasText(network, wallet.gas)} />
              <Detail label="One payout costs about" value={gasText(network, wallet.transfer_fee)} />
            </>
          )}
          <span className="font-body-sm text-[11px] leading-snug text-on-surface-variant/80">
            Keep {gas} here for fees{network === 'TRC20' ? ' (each USDT transfer burns about 13 to 27 TRX unless you stake TRX for energy)' : ''}.
            Collected deposits top up its USDT to {server.configured ? usdt(server.limits.hot_target) : 'the float'}; the rest goes to your
            wallet.
          </span>
        </div>
      )}
      {wallet && (
        <div className="rounded-lg bg-surface-container-high p-space-sm flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Your wallet (keys never on the server)</span>
          <AddressRow network={network} address={wallet.cold} />
        </div>
      )}

      <div className="grid grid-cols-2 gap-space-xs">
        <Stat label="Received today" value={usdt(stats.received_today)} />
        <Stat label="Credited today" value={usdt(stats.credited_today)} />
        <Stat label="Confirming" value={usdt(stats.pending)} />
        <Stat label="Not collected yet" value={usdt(stats.unswept)} />
        <Stat label="Collected today" value={usdt(stats.swept_today)} />
        <Stat label="Deposit addresses" value={`${num(stats.addresses)}`} sub={`${num(stats.watched)} watched this week`} />
        <Stat label="Payouts scheduled" value={usdt(queued.usdt)} sub={`${num(queued.count)} withdrawal${num(queued.count) === 1 ? '' : 's'}`} />
        <Stat label="Paid today" value={usdt(paidToday.usdt)} sub={`${num(paidToday.count)} withdrawal${num(paidToday.count) === 1 ? '' : 's'}`} />
      </div>
      {(num(stats.held) > 0 || num(stats.failed) > 0 || num(stats.sweeps_failed_24h) > 0) && (
        <div className="flex flex-wrap gap-space-xs">
          {num(stats.held) > 0 && <Chip tone="warn">{num(stats.held)} held for you in Withdrawals</Chip>}
          {num(stats.failed) > 0 && <Chip tone="bad">{num(stats.failed)} failed payout(s) in Withdrawals</Chip>}
          {num(stats.sweeps_failed_24h) > 0 && <Chip tone="warn">{num(stats.sweeps_failed_24h)} collection(s) retried</Chip>}
        </div>
      )}
    </Card>
  );
}

function AddressRow({ network, address }: { network: UsdtNetwork; address: string }) {
  return (
    <span className="flex items-center justify-between gap-space-sm">
      <a href={addressLink(network, address)} target="_blank" rel="noreferrer" className="min-w-0 font-mono font-body-sm text-body-sm text-on-surface break-all underline decoration-white/20 underline-offset-2">
        {address}
      </a>
      <CopyButton text={address} />
    </span>
  );
}

/** Whether a typed number is within limits (the same as the server's check). */
const within = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max;

function PayoutSettings({
  settings,
  server,
  sync,
  saved,
  onChanged,
}: {
  settings: Raw;
  server: Server;
  sync: FormSync;
  saved: boolean;
  onChanged: () => void;
}) {
  const auto = obj(settings.auto);
  const rules = obj(settings.rules);
  const fees = obj(auto.network_fee);
  const mins = obj(rules.sweep_min);
  const [form, setForm] = useState(() => ({
    hour: String(auto.payout_hour ?? 16),
    feeTron: String(fees.TRC20 ?? 2),
    feeBsc: String(fees.BEP20 ?? 0.1),
    max: String(rules.auto_max_usd ?? 300),
    hold: String(rules.address_hold_hours ?? 24),
    minTron: String(mins.TRC20 ?? 50),
    minBsc: String(mins.BEP20 ?? 2),
  }));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [changed, setChanged] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setFailed('');
    if (!changed) {
      setChanged(true);
      sync.onEdit();
    }
  };
  const n = (v: string) => (v.trim() === '' ? NaN : Number(v));
  // The same limits as the server's checks of crypto_auto and crypto_rules.
  const problem = !(Number.isInteger(n(form.hour)) && within(n(form.hour), 0, 23))
    ? 'The payout time is a whole hour from 0 to 23.'
    : !within(n(form.feeTron), 0, 100) || !within(n(form.feeBsc), 0, 100)
      ? 'Network fees must be from 0 to 100 USDT.'
      : !within(n(form.max), 0, 1_000_000)
        ? 'The warning amount must be from 0 to 1,000,000 USD.'
        : !within(n(form.hold), 0, 720)
          ? 'The address change warning must be from 0 to 720 hours.'
          : !within(n(form.minTron), 1, 100_000) || !within(n(form.minBsc), 0.5, 100_000)
            ? 'Collect TRON from 1 USDT and BNB Chain from 0.5 USDT (up to 100,000).'
            : '';

  async function save() {
    if (problem) return;
    setBusy(true);
    setFailed('');
    try {
      await rpc('admin_update_setting', {
        p_key: 'crypto_auto',
        p_value: { ...auto, payout_hour: n(form.hour), network_fee: { TRC20: n(form.feeTron), BEP20: n(form.feeBsc) } },
      });
      await rpc('admin_update_setting', {
        p_key: 'crypto_rules',
        p_value: { ...rules, auto_max_usd: n(form.max), address_hold_hours: n(form.hold), sweep_min: { TRC20: n(form.minTron), BEP20: n(form.minBsc) } },
      });
      onChanged();
    } catch (err) {
      setFailed(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const serverMax = server.configured ? num(server.limits.max_payout) : null;
  return (
    <Card>
      <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Payouts and collection</h2>
      <div className="grid grid-cols-2 gap-space-sm">
        <Field label="Payout time" hint={`Hour of the day in platform time (${hourText(num(form.hour))}). Approved requests made before it are sent that day, later ones the next day.`}>
          <input type="number" min={0} max={23} step={1} value={form.hour} onChange={set('hour')} className={INPUT} />
        </Field>
        <Field label="Warn above (USD)" hint={`Larger requests are flagged in Withdrawals.${serverMax !== null ? ` The server never sends more than ${formatMoney(serverMax)} at once.` : ''}`}>
          <input type="number" min={0} step={1} value={form.max} onChange={set('max')} className={INPUT} />
        </Field>
        <Field label="TRON network fee (USDT)" hint="Taken from each TRC-20 withdrawal.">
          <input type="number" min={0} step={0.1} value={form.feeTron} onChange={set('feeTron')} className={INPUT} />
        </Field>
        <Field label="BNB Chain network fee (USDT)" hint="Taken from each BEP-20 withdrawal.">
          <input type="number" min={0} step={0.01} value={form.feeBsc} onChange={set('feeBsc')} className={INPUT} />
        </Field>
        <Field label="Collect TRON at (USDT)" hint="A deposit address is emptied once it holds this much (each move costs TRX).">
          <input type="number" min={1} step={1} value={form.minTron} onChange={set('minTron')} className={INPUT} />
        </Field>
        <Field label="Collect BNB Chain at (USDT)" hint="A deposit address is emptied once it holds this much.">
          <input type="number" min={0.5} step={0.5} value={form.minBsc} onChange={set('minBsc')} className={INPUT} />
        </Field>
        <Field label="Warn on address change (hours)" hint="Requests to a payout address changed this recently are flagged.">
          <input type="number" min={0} max={720} step={1} value={form.hold} onChange={set('hold')} className={INPUT} />
        </Field>
      </div>
      {changed && problem && <p className="font-body-sm text-body-sm text-error">{problem}</p>}
      <StaleNote stale={sync.stale} onReload={sync.onReload} />
      <div className="flex flex-wrap items-center gap-space-sm">
        <button type="button" disabled={busy || !changed || Boolean(problem)} onClick={() => void save()} className={BTN_PRIMARY}>
          {busy ? '…' : 'Save'}
        </button>
        <LiveSavedNote show={saved} />
      </div>
      <ErrorNote message={failed} />
    </Card>
  );
}

function Activity({ overview }: { overview: Raw }) {
  const transfers = list(overview.transfers);
  const sweeps = list(overview.sweeps);
  const runs = list(overview.runs);
  if (!transfers.length && !sweeps.length && !runs.length) return null;
  return (
    <Card>
      <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Recent activity</h2>
      {transfers.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Deposits</span>
          {transfers.map((t) => {
            const network = t.network as UsdtNetwork;
            return (
              <div key={`${t.network}:${t.txid}`} className="flex items-center justify-between gap-space-sm font-body-sm text-body-sm">
                <span className="min-w-0 truncate text-on-surface">
                  {usdt(t.amount)} · {String(t.player ?? '')} ·{' '}
                  <a href={txLink(network, String(t.txid))} target="_blank" rel="noreferrer" className="text-secondary font-mono underline decoration-white/20">
                    {shortHash(String(t.txid))}
                  </a>
                </span>
                <Chip tone={t.status === 'credited' ? 'good' : 'muted'}>{t.status === 'credited' ? 'Credited' : t.note === 'below_min' ? 'Below minimum' : 'Confirming'}</Chip>
              </div>
            );
          })}
        </div>
      )}
      {sweeps.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Collected</span>
          {sweeps.map((s) => {
            const network = s.network as UsdtNetwork;
            return (
              <div key={String(s.id)} className="flex items-center justify-between gap-space-sm font-body-sm text-body-sm">
                <span className="min-w-0 truncate text-on-surface">
                  {usdt(s.amount)} to {s.dest_kind === 'hot' ? 'payout wallet' : 'your wallet'} ·{' '}
                  {s.txid ? (
                    <a href={txLink(network, String(s.txid))} target="_blank" rel="noreferrer" className="text-secondary font-mono underline decoration-white/20">
                      {shortHash(String(s.txid))}
                    </a>
                  ) : (
                    'paying its fee first'
                  )}
                  {s.error ? <span className="text-tertiary"> · {String(s.error)}</span> : null}
                </span>
                <Chip tone={s.state === 'done' ? 'good' : s.state === 'failed' ? 'warn' : 'muted'}>
                  {s.state === 'done' ? 'Done' : s.state === 'failed' ? 'Retried later' : 'On its way'}
                </Chip>
              </div>
            );
          })}
        </div>
      )}
      {runs.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Daily payouts</span>
          {runs.map((r) => (
            <Detail key={`${r.day}:${r.network}`} label={`${String(r.day)} · ${r.network === 'TRC20' ? 'TRON' : 'BNB Chain'}`} value={`${num(r.paid_count)} paid · ${usdt(r.paid_usdt)}`} />
          ))}
        </div>
      )}
    </Card>
  );
}
