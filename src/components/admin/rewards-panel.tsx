'use client';

import { useState, type FormEvent } from 'react';
import { Icon } from '@/components/icon';
import { ICON_NAMES, type IconName } from '@/components/icon-names';
import { formatWhole, num } from '@/lib/money';
import { BTN_PRIMARY, BTN_QUIET, Card, Chip, ErrorNote, Field, ghs, INPUT, Toggle, useAction, useConfirm, useLoad } from './admin-ui';
import { PromosPanel } from './promos-panel';
import {
  CardHead,
  checkInt,
  checkNum,
  firstProblem,
  More,
  Notice,
  NumInput,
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
import { taskProblem, type TaskDraft } from './settings-rules';

// ---- Daily check-in -----------------------------------------------------------------------------

type CheckInForm = { days: string[] };

const CHECK_IN: FormSpec<CheckInForm> = {
  keys: ['check_in_rewards'],
  read: (v) => ({ days: Array.isArray(v.check_in_rewards) ? v.check_in_rewards.map(text) : ['1'] }),
  write: (f) => [['check_in_rewards', f.days.map(parse)]],
  check: (f) => {
    if (f.days.length < 1 || f.days.length > 31) return 'From 1 to 31 days.';
    const bad = f.days.findIndex((d) => checkNum(d, 0, undefined, 'x') !== '');
    return bad >= 0 ? `Day ${bad + 1}: enter an amount of 0 or more.` : '';
  },
};

// ---- Referral bonus -----------------------------------------------------------------------------

type ReferralForm = { target: string; bonus: string };

const REFERRAL: FormSpec<ReferralForm> = {
  keys: ['referral_target', 'referral_bonus'],
  read: (v) => ({ target: text(v.referral_target), bonus: text(v.referral_bonus) }),
  write: (f) => [
    ['referral_target', parse(f.target)],
    ['referral_bonus', parse(f.bonus)],
  ],
  check: (f) => firstProblem(checkInt(f.target, 1, 1000, 'Friends needed'), checkNum(f.bonus, 0, undefined, 'Bonus')),
};

/** Daily check-in, referral bonus, daily tasks and promo codes. */
export function RewardsPanel() {
  // Each part reloads on its own topic: settings here, tasks and promos in their cards.
  const s = useAdminSettings();
  return (
    <div className="flex flex-col gap-space-md">
      {s.values ? <SettingForms api={{ values: s.values, remember: s.remember, reload: s.reload }} /> : <SettingsState error={s.error} rows={2} />}
      <TasksCard />
      <PromosPanel />
    </div>
  );
}

function SettingForms({ api }: { api: SettingsApi }) {
  const checkIn = useSettingForm(api, CHECK_IN);
  const referral = useSettingForm(api, REFERRAL);
  const days = checkIn.form.days;
  const total = days.reduce((sum, d) => sum + (Number.isFinite(parse(d)) ? parse(d) : 0), 0);

  return (
    <div className="flex flex-col gap-space-md lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      <SettingCard
        form={checkIn}
        icon="calendar_month"
        title="Daily check-in"
        help={`What each day of a check-in streak pays. A full ${days.length}-day streak pays ${formatWhole(Math.round(total))} GHS.`}
      >
        <ol className="grid grid-cols-3 min-[400px]:grid-cols-4 sm:grid-cols-7 gap-space-xs">
          {days.map((d, i) => (
            <li key={i} className="flex flex-col gap-0.5 min-w-0">
              <span className="font-label-sm text-[11px] text-on-surface-variant uppercase tracking-wider">Day {i + 1}</span>
              <NumInput value={d} onChange={(v) => checkIn.update((f) => ({ days: f.days.map((x, j) => (j === i ? v : x)) }))} label={`Day ${i + 1} reward in GHS`} />
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-space-sm">
          <button
            type="button"
            disabled={days.length >= 31}
            onClick={() => checkIn.update((f) => ({ days: [...f.days, f.days[f.days.length - 1] ?? '1'] }))}
            className={`${BTN_QUIET} h-9`}
          >
            <Icon name="add" className="text-[18px]" />
            Add a day
          </button>
          <button type="button" disabled={days.length <= 1} onClick={() => checkIn.update((f) => ({ days: f.days.slice(0, -1) }))} className={`${BTN_QUIET} h-9`}>
            <Icon name="remove" className="text-[18px]" />
            Remove the last day
          </button>
          <span className="font-body-sm text-[11px] text-on-surface-variant">Amounts in GHS · up to 31 days</span>
        </div>
      </SettingCard>

      <SettingCard form={referral} icon="group_add" title="Referral bonus" help="Paid once a player has this many verified friends.">
        <Row>
          <Field label="Friends needed" hint="1 to 1000.">
            <NumInput value={referral.form.target} onChange={(v) => referral.set({ target: v })} step="1" unit="friends" />
          </Field>
          <Field label="Bonus">
            <NumInput value={referral.form.bonus} onChange={(v) => referral.set({ bonus: v })} unit="GHS" />
          </Field>
        </Row>
      </SettingCard>
    </div>
  );
}

// ---- Daily tasks --------------------------------------------------------------------------------

type Task = {
  id: string;
  title: string;
  detail: string;
  icon: string;
  reward: number;
  goal: number;
  metric: string;
  href: string | null;
  available: boolean;
  active: boolean;
  sort: number;
  claims_total?: number;
};

type TasksData = { tasks: Task[]; metrics: string[]; icons: string[] };

const METRIC_NAMES: Record<string, string> = {
  aviator_bets: 'Aviator bets',
  rb_rounds: 'Red or Black rounds',
  rb_wins: 'Red or Black wins',
  bf_flips: 'Bottle Flip flips',
  bf_wins: 'Bottle Flip wins',
  deposits: 'Deposits',
  phone_verified: 'Phone verified',
};

const metricName = (m: string) => METRIC_NAMES[m] ?? m;
const isIcon = (name: string): name is IconName => (ICON_NAMES as readonly string[]).includes(name);

/** The task as admin_save_task takes it. */
function taskInput(d: TaskDraft) {
  return {
    ...(d.id ? { id: d.id } : {}),
    title: d.title.trim(),
    detail: d.detail.trim(),
    icon: d.icon,
    reward: parse(d.reward),
    goal: parse(d.goal),
    metric: d.metric,
    // Empty: the server picks the game's page from the type.
    href: d.href.trim() || null,
    available: d.available,
    active: d.active,
    sort: parse(d.sort),
  };
}

const toDraft = (t: Task): TaskDraft => ({
  id: t.id,
  title: t.title,
  detail: t.detail ?? '',
  icon: t.icon,
  reward: String(num(t.reward)),
  goal: String(t.goal),
  metric: t.metric,
  href: t.href ?? '',
  available: t.available !== false,
  active: t.active !== false,
  sort: String(t.sort ?? 0),
});

function TasksCard() {
  const tasks = useLoad<TasksData>('admin_tasks', undefined, true, { live: ['tasks'] });
  const action = useAction(tasks.reload);
  const confirm = useConfirm();
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [note, setNote] = useState('');
  const data = tasks.data;
  const metrics = data?.metrics ?? [];
  const icons = (data?.icons ?? []).filter(isIcon);
  const list = [...(data?.tasks ?? [])].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));

  const startNew = () => {
    setNote('');
    action.setError('');
    setDraft({
      id: null,
      title: '',
      detail: '',
      icon: icons[0] ?? 'task_alt',
      reward: '',
      goal: '1',
      metric: metrics[0] ?? '',
      href: '',
      available: true,
      active: true,
      sort: String(list.length ? Math.max(...list.map((t) => num(t.sort))) + 1 : 1),
    });
  };

  async function toggle(t: Task) {
    setNote('');
    await action.run('toggle:' + t.id, 'admin_save_task', { p_task: taskInput({ ...toDraft(t), active: !t.active }) });
  }

  async function remove(t: Task) {
    const claims = num(t.claims_total);
    const ok = await confirm({
      title: `Delete “${t.title}”?`,
      body:
        claims > 0
          ? `Players have claimed it ${formatWhole(claims)} times, so it will be switched off instead and their history stays.`
          : 'Players stop seeing it. This can’t be undone.',
      confirmLabel: claims > 0 ? 'Switch it off' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    const result = await action.run<{ deleted?: boolean }>('delete:' + t.id, 'admin_delete_task', { p_id: t.id });
    if (result) {
      setNote(result.deleted === false ? `“${t.title}” had claims, so it was switched off instead of deleted.` : `“${t.title}” was deleted.`);
      if (draft?.id === t.id) setDraft(null);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || taskProblem(draft, metrics, icons)) return;
    const saved = await action.run<Task>('save', 'admin_save_task', { p_task: taskInput(draft) });
    if (saved) {
      setDraft(null);
      setNote(`“${saved.title ?? draft.title.trim()}” saved · live for players now.`);
    }
  }

  const notReady = tasks.code === 'database_not_ready';

  return (
    <Card className="gap-space-md">
      <CardHead
        icon="task_alt"
        title="Daily tasks"
        help="Players finish these each day for a reward. A task someone already claimed is switched off instead of deleted, so their history stays."
        aside={
          data && !draft ? (
            <button type="button" onClick={startNew} className={`${BTN_PRIMARY} h-9`}>
              <Icon name="add" className="text-[18px]" />
              New
            </button>
          ) : undefined
        }
      />
      {notReady ? (
        <Notice icon="construction">Managing daily tasks needs the latest database update.</Notice>
      ) : !data ? (
        tasks.error ? <ErrorNote message={tasks.error} /> : <div className="h-32 rounded-lg bg-surface-container-low animate-pulse" />
      ) : (
        <>
          {note && <Notice tone="muted" icon="check_circle">{note}</Notice>}
          <ErrorNote message={draft ? '' : action.error} />
          {draft && <TaskEditor draft={draft} setDraft={setDraft} metrics={metrics} icons={icons} busy={action.busy === 'save'} error={action.error} onSubmit={save} />}
          {list.length === 0 ? (
            <p className="rounded-lg bg-surface-container-low p-space-sm font-body-sm text-body-sm text-on-surface-variant">No daily tasks yet. Add one with New.</p>
          ) : (
            <ul className="flex flex-col gap-space-xs">
              {list.map((t) => (
                <li key={t.id} className={`rounded-lg bg-surface-container-low p-space-sm flex flex-wrap items-center gap-space-sm ${t.active ? '' : 'opacity-70'}`}>
                  <span className="w-10 h-10 shrink-0 rounded-full bg-surface-container-high text-primary flex items-center justify-center">
                    <Icon name={isIcon(t.icon) ? t.icon : 'task_alt'} className="text-[22px]" />
                  </span>
                  <span className="min-w-[10rem] flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="font-label-lg text-label-lg text-on-surface font-semibold break-words">{t.title}</span>
                      {!t.active ? <Chip>Off</Chip> : !t.available ? <Chip tone="warn">Soon</Chip> : <Chip tone="good">Live</Chip>}
                    </span>
                    <span className="block font-body-sm text-body-sm text-on-surface-variant break-words">
                      {ghs(t.reward)} · {formatWhole(num(t.goal))} × {metricName(t.metric)}
                      {num(t.claims_total) > 0 ? ` · claimed ${formatWhole(num(t.claims_total))}×` : ''}
                    </span>
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-space-xs">
                    <Toggle checked={t.active} onChange={() => void toggle(t)} label={`${t.title} on`} disabled={action.busy !== null} />
                    <button
                      type="button"
                      onClick={() => {
                        setNote('');
                        action.setError('');
                        setDraft(toDraft(t));
                      }}
                      aria-label={`Edit ${t.title}`}
                      title="Edit"
                      className="w-9 h-9 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container-highest"
                    >
                      <Icon name="edit" className="text-[18px]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(t)}
                      disabled={action.busy !== null}
                      aria-label={`Delete ${t.title}`}
                      title="Delete"
                      className="w-9 h-9 rounded-full flex items-center justify-center text-error hover:bg-surface-container-highest disabled:opacity-40"
                    >
                      <Icon name="delete" className="text-[18px]" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function TaskEditor({
  draft,
  setDraft,
  metrics,
  icons,
  busy,
  error,
  onSubmit,
}: {
  draft: TaskDraft;
  setDraft: (d: TaskDraft | null) => void;
  metrics: string[];
  icons: IconName[];
  busy: boolean;
  error: string;
  onSubmit: (e: FormEvent) => void;
}) {
  const set = (patch: Partial<TaskDraft>) => setDraft({ ...draft, ...patch });
  const problem = taskProblem(draft, metrics, icons);
  const touched = draft.title.trim() !== '' || draft.reward.trim() !== '';
  return (
    <form onSubmit={onSubmit} noValidate className="rounded-lg bg-surface-container-low ring-1 ring-secondary-container/50 p-space-sm flex flex-col gap-space-md">
      <h3 className="font-label-lg text-label-lg text-on-surface font-bold">{draft.id ? `Edit “${draft.title || draft.id}”` : 'New daily task'}</h3>
      <Row>
        <Field label="Title" hint="2 to 60 characters.">
          <Text value={draft.title} onChange={(v) => set({ title: v })} placeholder="Place 3 bets on Aviator" maxLength={60} />
        </Field>
        <Field label="Details" hint="Optional, 120 characters at most.">
          <Text value={draft.detail} onChange={(v) => set({ detail: v })} placeholder="Any stake, any cash-out" maxLength={120} />
        </Field>
      </Row>
      <Row three>
        <Field label="What to do">
          <select value={draft.metric} onChange={(e) => set({ metric: e.target.value })} className={INPUT}>
            {metrics.map((m) => (
              <option key={m} value={m}>
                {metricName(m)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="How many times" hint="1 to 1000.">
          <NumInput value={draft.goal} onChange={(v) => set({ goal: v })} step="1" unit="times" />
        </Field>
        <Field label="Reward" hint="Up to 1000.">
          <NumInput value={draft.reward} onChange={(v) => set({ reward: v })} unit="GHS" />
        </Field>
      </Row>
      {icons.length > 0 && (
        <div className="flex flex-col gap-space-xs">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Icon</span>
          <div role="radiogroup" aria-label="Icon" className="flex flex-wrap gap-space-xs">
            {icons.map((name) => (
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={draft.icon === name}
                aria-label={name.replace(/_/g, ' ')}
                title={name.replace(/_/g, ' ')}
                onClick={() => set({ icon: name })}
                className={`w-10 h-10 rounded-full flex items-center justify-center transition-all ${draft.icon === name ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-high text-on-surface-variant'}`}
              >
                <Icon name={name} className="text-[20px]" />
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-space-md gap-y-space-sm">
        <Switch label="On" hint="Players see it today." checked={draft.active} onChange={(v) => set({ active: v })} />
        <Switch label="Ready to play" hint="Off: shown locked as “Soon”." checked={draft.available} onChange={(v) => set({ available: v })} />
      </div>
      <More label="Order and link">
        <Row>
          <Field label="Order" hint="Smaller numbers show first.">
            <NumInput value={draft.sort} onChange={(v) => set({ sort: v })} step="1" />
          </Field>
          <Field label="Link" hint="Empty: the game’s page for that kind of task.">
            <Text value={draft.href} onChange={(v) => set({ href: v })} placeholder="/games/aviator" mono />
          </Field>
        </Row>
      </More>
      {touched && problem && (
        <p role="alert" className="flex items-start gap-1.5 font-body-sm text-body-sm text-error">
          <Icon name="warning" className="text-[16px] shrink-0 mt-px" />
          {problem}
        </p>
      )}
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-space-sm">
        <button type="submit" disabled={busy || Boolean(problem)} className={BTN_PRIMARY}>
          {busy && <Icon name="progress_activity" className="text-[16px] animate-spin" />}
          {draft.id ? 'Save task' : 'Add task'}
        </button>
        <button type="button" onClick={() => setDraft(null)} className={BTN_QUIET}>
          Cancel
        </button>
      </div>
    </form>
  );
}
