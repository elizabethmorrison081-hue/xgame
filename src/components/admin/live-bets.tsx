'use client';

import { Icon } from '@/components/icon';
import { formatMoney, formatWhole, num } from '@/lib/money';
import { Card, Chip, ErrorNote, Loading, useLoad } from './admin-ui';

type Totals = { rounds: number; players: number; staked: number; paid: number };
type AviatorRound = {
  id: number;
  phase: 'betting' | 'flying' | 'crashed';
  crash_point: number | null;
  bets: number;
  players: number;
  staked: number;
  cashed: number;
  paid: number;
  biggest: number;
};
type RecentRound = { id: number; crash_point: number; bets: number; players: number; staked: number; paid: number };
type LiveBets = {
  aviator: { current: AviatorRound | null; queued: { bets: number; staked: number }; recent: RecentRound[] };
  instant: Record<'red_or_black' | 'bottle_flip', { last5m: Totals; last24h: Totals }>;
};

/** How often the live bets load again while the screen is in view. */
const LIVE_BETS_POLL_MS = 2_000;
const noArgs = {};
const ghs = (value: unknown) => `${formatMoney(num(value))} GHS`;

const PHASE: Record<AviatorRound['phase'], { label: string; tone: 'good' | 'warn' | 'muted' }> = {
  betting: { label: 'Taking bets', tone: 'warn' },
  flying: { label: 'In the air', tone: 'good' },
  crashed: { label: 'Crashed', tone: 'muted' },
};

/**
 * Admin > Games: the real money in play right now, from real players only (the simulated crowd
 * never counts here). Aviator shows the round in progress and the last 10 rounds; Red or Black
 * and Bottle Flip show the last 5 minutes and 24 hours. Loads again every 2 s.
 */
export function LiveBetsCard() {
  const { data, error, code } = useLoad<LiveBets>('admin_live_bets', noArgs, true, { pollMs: LIVE_BETS_POLL_MS });
  return (
    <Card>
      <div className="flex items-center justify-between gap-space-sm">
        <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
          <Icon name="monetization_on" className="text-[20px] text-primary" />
          Bets right now
        </h2>
        <Chip>Real players only</Chip>
      </div>
      {!data ? (
        code === 'database_not_ready' || /admin_live_bets/.test(error) ? (
          <ErrorNote message="Paste the admin-control SQL (20261205120000_admin_control.sql) in the Supabase SQL editor to see live bets here." />
        ) : error ? (
          <ErrorNote message={error} />
        ) : (
          <Loading rows={2} />
        )
      ) : (
        <>
          <AviatorNow round={data.aviator.current} queued={data.aviator.queued} />
          <RecentRounds rounds={data.aviator.recent} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-xs">
            <InstantGame name="Red or Black" totals={data.instant.red_or_black} />
            <InstantGame name="Bottle Flip" totals={data.instant.bottle_flip} />
          </div>
        </>
      )}
    </Card>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-surface-container-low p-space-sm min-w-0">
      <span className="block font-label-sm text-label-sm text-on-surface-variant">{label}</span>
      <span className="block font-label-lg text-label-lg text-on-surface font-bold tabular-nums truncate">{value}</span>
      {sub && <span className="block font-body-sm text-[11px] text-on-surface-variant">{sub}</span>}
    </div>
  );
}

function AviatorNow({ round, queued }: { round: AviatorRound | null; queued: { bets: number; staked: number } }) {
  const phase = round ? PHASE[round.phase] : null;
  return (
    <section aria-label="Aviator round in progress" className="flex flex-col gap-space-xs">
      <div className="flex items-center justify-between gap-space-sm">
        <span className="font-label-md text-label-md text-on-surface font-semibold">
          Aviator{round ? ` · round #${round.id}` : ''}
        </span>
        {phase && (
          <Chip tone={phase.tone}>
            {round?.phase === 'crashed' && round.crash_point !== null ? `Crashed at ${num(round.crash_point).toFixed(2)}x` : phase.label}
          </Chip>
        )}
      </div>
      {round ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-space-xs">
          <Stat label="Bet this round" value={ghs(round.staked)} sub={`${formatWhole(num(round.bets))} bets · ${formatWhole(num(round.players))} players`} />
          <Stat label="Cashed out" value={ghs(round.paid)} sub={`${formatWhole(num(round.cashed))} bets`} />
          <Stat label="Biggest bet" value={ghs(round.biggest)} />
          <Stat label="Waiting for next round" value={ghs(queued.staked)} sub={`${formatWhole(num(queued.bets))} bets`} />
        </div>
      ) : (
        <p className="font-body-sm text-body-sm text-on-surface-variant">No round yet. One starts when a player opens Aviator.</p>
      )}
    </section>
  );
}

function RecentRounds({ rounds }: { rounds: RecentRound[] }) {
  if (!rounds.length) return null;
  return (
    <section aria-label="Last Aviator rounds" className="overflow-x-auto">
      <table className="w-full font-body-sm text-body-sm tabular-nums">
        <thead>
          <tr className="text-left text-on-surface-variant font-label-sm text-label-sm">
            <th className="py-1 pr-2 font-semibold">Round</th>
            <th className="py-1 pr-2 font-semibold">Crash</th>
            <th className="py-1 pr-2 font-semibold text-right">Bets</th>
            <th className="py-1 pr-2 font-semibold text-right">Bet</th>
            <th className="py-1 pr-2 font-semibold text-right">Paid out</th>
            <th className="py-1 font-semibold text-right">House</th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => {
            const house = num(r.staked) - num(r.paid);
            return (
              <tr key={r.id} className="border-t border-outline-variant/30 text-on-surface">
                <td className="py-1 pr-2">#{r.id}</td>
                <td className="py-1 pr-2">{num(r.crash_point).toFixed(2)}x</td>
                <td className="py-1 pr-2 text-right">{formatWhole(num(r.bets))}</td>
                <td className="py-1 pr-2 text-right">{formatMoney(num(r.staked))}</td>
                <td className="py-1 pr-2 text-right">{formatMoney(num(r.paid))}</td>
                <td className={`py-1 text-right font-semibold ${house < 0 ? 'text-error' : house > 0 ? 'text-primary' : 'text-on-surface-variant'}`}>
                  {house > 0 ? '+' : ''}
                  {formatMoney(house)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function InstantGame({ name, totals }: { name: string; totals: { last5m: Totals; last24h: Totals } }) {
  const row = (label: string, t: Totals) => (
    <div className="flex items-baseline justify-between gap-space-sm">
      <span className="text-on-surface-variant">{label}</span>
      <span className="text-right text-on-surface tabular-nums">
        <span className="font-semibold">{ghs(t.staked)}</span> bet · {ghs(t.paid)} paid
        <span className="block text-[11px] text-on-surface-variant">
          {formatWhole(num(t.rounds))} rounds · {formatWhole(num(t.players))} players
        </span>
      </span>
    </div>
  );
  return (
    <section aria-label={`${name} bets`} className="rounded-lg bg-surface-container-low p-space-sm flex flex-col gap-1 font-body-sm text-body-sm">
      <span className="font-label-md text-label-md text-on-surface font-semibold">{name}</span>
      {row('Last 5 min', totals.last5m)}
      {row('Last 24 h', totals.last24h)}
    </section>
  );
}
