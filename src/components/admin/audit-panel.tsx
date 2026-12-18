'use client';

import { Fragment, useState } from 'react';
import { Icon } from '@/components/icon';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { parseTime } from '@/lib/money';
import { SECTIONS } from './admin-sections';
import { BTN_QUIET, Empty, ErrorNote, Filters, INPUT, Loading, useLoad } from './admin-ui';
import { AUDIT_TYPES, AuditEntry } from './ops-audit';
import { mergeAuditPages, type AuditPage, type AuditRow } from './ops-format';

export type AuditPanelProps = { onOpenPlayer: (id: string) => void };

const PAGE = 50;
const LIVE = SECTIONS.audit.live;
const TYPE_OPTIONS = [{ id: 'all', label: 'All' }, ...AUDIT_TYPES.map((t) => ({ id: t.id, label: t.label }))];

/** "Today", "Yesterday" or "Mon 14 Dec", in the admin's own time zone. */
function dayLabel(t: number, now = Date.now()) {
  const day = new Date(t).toDateString();
  if (day === new Date(now).toDateString()) return 'Today';
  if (day === new Date(now - 86_400_000).toDateString()) return 'Yesterday';
  return new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Every change made by an admin (or straight in the database), newest first, live. */
export function AuditPanel({ onOpenPlayer }: AuditPanelProps) {
  const [type, setType] = useState('all');
  const [admin, setAdmin] = useState<{ id: string; name: string } | null>(null);
  // Admins seen in the log so far, for the "Who" filter.
  const [admins, setAdmins] = useState<Map<string, string>>(() => new Map());
  const filters = { p_type: type === 'all' ? null : type, p_admin: admin?.id ?? null };
  const key = JSON.stringify(filters);

  const head = useLoad<AuditPage>('admin_audit_log', { p_limit: PAGE, ...filters }, true, { live: LIVE });

  // Older pages, loaded with "Load more" for these filters.
  const [older, setOlder] = useState<{ key: string; from: number; rows: AuditRow[]; next: number | null } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState('');
  const olderNow = older && older.key === key ? older : null;

  // The rows just below the newest page: when new changes push rows out of that page, they are
  // still shown here instead of leaving a hole above the older pages.
  const rows = head.data?.rows ?? [];
  const headLowest = rows.length > 0 ? rows[rows.length - 1].id : null;
  const fillerOn = olderNow !== null && headLowest !== null && head.data?.next != null;
  const filler = useLoad<AuditPage>('admin_audit_log', { p_limit: PAGE, ...filters, p_before: headLowest }, fillerOn);

  const merged = head.data
    ? fillerOn && !filler.data
      ? { rows: mergeAuditPages(head.data, olderNow, null).rows, gap: false } // still loading: no verdict yet
      : mergeAuditPages(head.data, olderNow, filler.data)
    : null;
  const cursor = merged && olderNow && !merged.gap ? olderNow.next : (head.data?.next ?? null);

  const remember = (list: AuditRow[]) => {
    const fresh = list.filter((r) => r.admin_id && r.actor !== 'sql' && r.admin_name && !admins.has(r.admin_id));
    if (fresh.length === 0) return;
    setAdmins((m) => {
      const next = new Map(m);
      for (const r of fresh) next.set(r.admin_id as string, r.admin_name as string);
      return next;
    });
  };
  // Names of admins on screen, plus any learned before (event handlers add to the list).
  const adminOptions = new Map(admins);
  for (const r of merged?.rows ?? []) {
    if (r.admin_id && r.actor !== 'sql' && r.admin_name && !adminOptions.has(r.admin_id)) adminOptions.set(r.admin_id, r.admin_name);
  }
  if (admin && !adminOptions.has(admin.id)) adminOptions.set(admin.id, admin.name);

  const changeFilters = (next: { type?: string; admin?: { id: string; name: string } | null }) => {
    remember(merged?.rows ?? []);
    if (next.type !== undefined) setType(next.type);
    if (next.admin !== undefined) setAdmin(next.admin);
    setOlder(null);
    setMoreError('');
  };

  const loadMore = async () => {
    if (cursor === null || moreBusy) return;
    setMoreBusy(true);
    setMoreError('');
    try {
      const page = await rpc<AuditPage>('admin_audit_log', { p_limit: PAGE, ...filters, p_before: cursor });
      const keep = olderNow && merged && !merged.gap ? olderNow : null;
      setOlder({
        key,
        from: keep ? keep.from : cursor,
        rows: [...(keep?.rows ?? []), ...(page?.rows ?? [])],
        next: page?.next ?? null,
      });
    } catch (err) {
      setMoreError(friendlyMessage(err));
    } finally {
      setMoreBusy(false);
    }
  };

  if (head.code === 'database_not_ready') {
    return <Empty icon="receipt_long" text="The activity log needs the latest database update. Paste the newest SQL file in Supabase, then come back." />;
  }

  return (
    <div className="flex flex-col gap-space-sm">
      <Filters value={type} options={TYPE_OPTIONS} onChange={(id) => changeFilters({ type: id })} />
      <div className="flex flex-wrap items-center gap-space-xs">
        <label className="flex items-center gap-space-xs min-w-0 flex-1 basis-56">
          <span className="shrink-0 font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Who</span>
          <select
            value={admin?.id ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              changeFilters({ admin: id ? { id, name: adminOptions.get(id) ?? 'Admin' } : null });
            }}
            className={`${INPUT} appearance-auto`}
          >
            <option value="">Everyone</option>
            {[...adminOptions].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {(admin || type !== 'all') && (
          <button type="button" onClick={() => changeFilters({ type: 'all', admin: null })} className={BTN_QUIET}>
            <Icon name="close" className="text-[16px]" />
            Clear filters
          </button>
        )}
      </div>

      <ErrorNote message={head.data ? '' : head.error} />
      {!merged ? (
        !head.error && <Loading rows={3} />
      ) : merged.rows.length === 0 ? (
        <Empty
          icon="receipt_long"
          text={admin || type !== 'all' ? 'No changes match these filters yet.' : 'No changes yet. Every change an admin makes will show here.'}
        />
      ) : (
        <>
          {merged.gap && (
            <p role="status" className="flex items-center gap-1.5 px-1 font-body-sm text-body-sm text-tertiary">
              <Icon name="info" className="text-[16px]" />
              Many new changes came in, so the list starts again from the newest.
            </p>
          )}
          <ul className="rounded-lg bg-surface-container px-space-md divide-y divide-white/5">
            {merged.rows.map((row, i) => {
              const day = dayLabel(parseTime(row.at));
              const prev = i > 0 ? dayLabel(parseTime(merged.rows[i - 1].at)) : null;
              return (
                <Fragment key={row.id}>
                  {day !== prev && (
                    <li className="pt-space-sm pb-1 font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
                      {day}
                    </li>
                  )}
                  <AuditEntry
                    row={row}
                    onOpenPlayer={onOpenPlayer}
                    showType={type === 'all'}
                    onAdmin={admin ? undefined : (id, name) => changeFilters({ admin: { id, name } })}
                  />
                </Fragment>
              );
            })}
          </ul>
          <ErrorNote message={moreError} />
          {cursor !== null ? (
            <button type="button" disabled={moreBusy} onClick={loadMore} className={`${BTN_QUIET} self-center`}>
              {moreBusy ? <Icon name="progress_activity" className="text-[18px] animate-spin" /> : <Icon name="expand_more" className="text-[18px]" />}
              Load more
            </button>
          ) : (
            <p className="text-center font-body-sm text-body-sm text-on-surface-variant">That is everything.</p>
          )}
        </>
      )}
    </div>
  );
}
