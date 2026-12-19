'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { SECTIONS } from './admin-sections';
import { BTN_QUIET, Field } from './admin-ui';
import {
  chars,
  FieldGroup,
  obj,
  Row,
  Segmented,
  SettingCard,
  SettingsState,
  Switch,
  Text,
  text,
  TextBox,
  useAdminSettings,
  useSettingForm,
  type FormSpec,
  type SettingsApi,
} from './settings-kit';
import { contactsProblem, FAQ_MAX_A, FAQ_MAX_ITEMS, FAQ_MAX_Q, faqProblem, linkProblem, type ContactsForm, type FaqItem } from './settings-rules';

// ---- Maintenance mode ---------------------------------------------------------------------------

type MaintenanceForm = { enabled: boolean; message: string };

const MAINTENANCE: FormSpec<MaintenanceForm> = {
  keys: ['maintenance'],
  read: (v) => {
    const m = obj(v.maintenance);
    return { enabled: m.enabled === true, message: text(m.message) };
  },
  write: (f, v) => [['maintenance', { ...obj(v.maintenance), enabled: f.enabled, message: f.message.trim() }]],
  check: (f) => (chars(f.message.trim()) > 300 ? 'Message: 300 characters at most.' : ''),
  confirm: (f, v) =>
    f.enabled && obj(v.maintenance).enabled !== true
      ? {
          title: 'Turn on maintenance mode?',
          body: 'Players see your message instead of the app until you turn it off and can’t start new bets, deposits or withdrawals. Bets already in the air can still be cashed out, and payments already started can still be finished or cancelled. Admins keep full access.',
          confirmLabel: 'Turn it on',
          danger: true,
        }
      : null,
};

// ---- Announcement -------------------------------------------------------------------------------

type Tone = 'info' | 'warning' | 'promo';
type AnnouncementForm = { enabled: boolean; text: string; tone: Tone; link: string };

const TONES: { id: Tone; label: string; icon: IconName }[] = [
  { id: 'info', label: 'Info', icon: 'campaign' },
  { id: 'warning', label: 'Warning', icon: 'warning' },
  { id: 'promo', label: 'Promo', icon: 'redeem' },
];

// The player banner's look (src/components/app/announcement-banner.tsx).
const TONE_STYLE: Record<Tone, { box: string; icon: IconName; iconClassName: string }> = {
  info: { box: 'border-secondary-container/40 bg-surface-container-low', icon: 'campaign', iconClassName: 'text-secondary' },
  warning: { box: 'border-tertiary/50 bg-tertiary-container/10', icon: 'warning', iconClassName: 'text-tertiary' },
  promo: { box: 'border-tertiary/40 bg-gradient-to-r from-tertiary-container/20 to-surface-container-low', icon: 'redeem', iconClassName: 'text-tertiary' },
};

const ANNOUNCEMENT: FormSpec<AnnouncementForm> = {
  keys: ['announcement'],
  read: (v) => {
    const a = obj(v.announcement);
    const tone = a.tone === 'warning' || a.tone === 'promo' ? a.tone : 'info';
    return { enabled: a.enabled === true, text: text(a.text), tone, link: text(a.link) };
  },
  write: (f, v) => [['announcement', { ...obj(v.announcement), enabled: f.enabled, text: f.text.trim(), tone: f.tone, link: f.link.trim() }]],
  check: (f) => {
    if (chars(f.text.trim()) > 280) return 'Text: 280 characters at most.';
    if (f.enabled && !f.text.trim()) return 'Write the text players should see.';
    return linkProblem(f.link.trim());
  },
};

// ---- Support contacts ---------------------------------------------------------------------------

const CONTACTS: FormSpec<ContactsForm> = {
  keys: ['support_contacts'],
  read: (v) => {
    const c = obj(v.support_contacts);
    return { whatsapp: text(c.whatsapp), telegram: text(c.telegram), live_chat_url: text(c.live_chat_url) };
  },
  // Only these three: the server refuses any other key.
  write: (f) => [['support_contacts', { whatsapp: f.whatsapp.trim(), telegram: f.telegram.trim(), live_chat_url: f.live_chat_url.trim() }]],
  check: contactsProblem,
};

// ---- FAQ ----------------------------------------------------------------------------------------

type FaqForm = { showBuiltin: boolean; items: FaqItem[] };

const FAQ: FormSpec<FaqForm> = {
  keys: ['faq'],
  read: (v) => {
    const f = obj(v.faq);
    const items = Array.isArray(f.items) ? f.items.map((x) => ({ q: text(obj(x).q), a: text(obj(x).a) })) : [];
    return { showBuiltin: f.show_builtin !== false, items };
  },
  write: (f, v) => [['faq', { ...obj(v.faq), show_builtin: f.showBuiltin, items: f.items.map((x) => ({ q: x.q.trim(), a: x.a.trim() })) }]],
  check: (f) => faqProblem(f.items),
};

// ---- Time zone ----------------------------------------------------------------------------------

type ZoneForm = { zone: string };

/** Whether the browser knows the time zone (the server checks its own list too). */
function knownZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const ZONE: FormSpec<ZoneForm> = {
  keys: ['platform_timezone'],
  read: (v) => ({ zone: text(v.platform_timezone) }),
  write: (f) => [['platform_timezone', f.zone.trim()]],
  check: (f) => (f.zone.trim() && knownZone(f.zone.trim()) ? '' : 'Time zone: a name like Africa/Accra.'),
};

const COMMON_ZONES = ['Africa/Accra', 'Africa/Lagos', 'Africa/Abidjan', 'Africa/Nairobi', 'Africa/Johannesburg', 'Europe/London', 'UTC'];

/** Maintenance, announcement, support contacts, FAQ and time zone. */
export function AppContentPanel() {
  const s = useAdminSettings(SECTIONS.app.live);
  if (!s.values) return <SettingsState error={s.error} />;
  return <Forms api={{ values: s.values, remember: s.remember, reload: s.reload }} />;
}

function Forms({ api }: { api: SettingsApi }) {
  const maintenance = useSettingForm(api, MAINTENANCE);
  const announcement = useSettingForm(api, ANNOUNCEMENT);
  const contacts = useSettingForm(api, CONTACTS);
  const faq = useSettingForm(api, FAQ);
  const zone = useSettingForm(api, ZONE);
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : COMMON_ZONES;

  return (
    <div className="flex flex-col gap-space-md">
      <SettingCard
        form={maintenance}
        icon="construction"
        title="Maintenance mode"
        help="Closes the app for players while you fix something. Admins keep full access."
        aside={maintenance.form.enabled ? <OnChip tone="warn">On</OnChip> : undefined}
      >
        <Switch
          label="Maintenance mode"
          hint={maintenance.form.enabled ? 'Players see the message below instead of the app.' : 'Off: players use the app as usual.'}
          checked={maintenance.form.enabled}
          onChange={(v) => maintenance.set({ enabled: v })}
        />
        <Field label="Message players see" hint="Leave empty for a short standard message.">
          <TextBox
            value={maintenance.form.message}
            onChange={(v) => maintenance.set({ message: v })}
            max={300}
            rows={3}
            placeholder="We’re upgrading XGAME. Back in about 30 minutes. Your balance is safe."
          />
        </Field>
      </SettingCard>

      <SettingCard
        form={announcement}
        icon="campaign"
        title="Announcement"
        help="A banner at the top of the app. Players can close it; a new text shows again."
        aside={announcement.form.enabled ? <OnChip tone="good">Showing</OnChip> : undefined}
      >
        <Switch label="Show the announcement" checked={announcement.form.enabled} onChange={(v) => announcement.set({ enabled: v })} />
        <Field label="Text">
          <TextBox
            value={announcement.form.text}
            onChange={(v) => announcement.set({ text: v })}
            max={280}
            rows={3}
            placeholder="Double check-in rewards this weekend!"
          />
        </Field>
        <FieldGroup label="Look">
          <Segmented value={announcement.form.tone} options={TONES} onChange={(tone) => announcement.set({ tone })} label="Look" />
        </FieldGroup>
        <Field label="Link (optional)" hint="Opens when tapped: a page of the app like /deposit or /games/aviator, or an https:// address.">
          <Text value={announcement.form.link} onChange={(v) => announcement.set({ link: v })} placeholder="/free-money" mono />
        </Field>
        <AnnouncementPreview form={announcement.form} />
      </SettingCard>

      <SettingCard form={contacts} icon="support_agent" title="Support contacts" help="Shown on the Support page. Leave one empty to hide it.">
        <Row three>
          <Field label="WhatsApp number">
            <Text value={contacts.form.whatsapp} onChange={(v) => contacts.set({ whatsapp: v })} placeholder="+233 24 123 4567" />
          </Field>
          <Field label="Telegram">
            <Text value={contacts.form.telegram} onChange={(v) => contacts.set({ telegram: v })} placeholder="@xgame_support or t.me/…" />
          </Field>
          <Field label="Live chat link">
            <Text value={contacts.form.live_chat_url} onChange={(v) => contacts.set({ live_chat_url: v })} placeholder="https://…" />
          </Field>
        </Row>
      </SettingCard>

      <FaqCard form={faq} />

      <SettingCard form={zone} icon="public" title="Time zone" help="The platform’s clock: withdrawal hours, daily check-ins, daily limits, the 12am plan income and “today” follow it.">
        <Field label="Time zone" hint="A name like Africa/Accra.">
          <input
            type="text"
            list="xgame-time-zones"
            value={zone.form.zone}
            onChange={(e) => zone.set({ zone: e.target.value })}
            placeholder="Africa/Accra"
            spellCheck={false}
            autoComplete="off"
            className="h-10 w-full min-w-0 rounded-full bg-surface-container-lowest px-space-md font-body-sm text-body-sm text-on-surface outline-none placeholder:text-on-surface-variant/50 focus:ring-1 focus:ring-primary/60"
          />
          <datalist id="xgame-time-zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </Field>
      </SettingCard>
    </div>
  );
}

function OnChip({ tone, children }: { tone: 'good' | 'warn'; children: string }) {
  return (
    <span className={`px-2 py-0.5 rounded-full font-label-sm text-label-sm font-semibold whitespace-nowrap ${tone === 'good' ? 'bg-primary/15 text-primary' : 'bg-tertiary-container/25 text-tertiary'}`}>
      {children}
    </span>
  );
}

/** The banner as players will see it. */
function AnnouncementPreview({ form }: { form: AnnouncementForm }) {
  const style = TONE_STYLE[form.tone];
  const body = form.text.trim();
  const link = form.link.trim();
  const internal = link.startsWith('/') && !link.startsWith('//');
  const external = !internal && /^https:\/\//i.test(link);
  return (
    <div className="flex flex-col gap-1">
      <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
        Preview{!form.enabled && ' (hidden: switch it on to show it)'}
      </span>
      <div className={`flex items-start gap-space-sm rounded border px-space-md py-2.5 ${style.box}${form.enabled ? '' : ' opacity-60'}`}>
        <Icon name={style.icon} className={`shrink-0 text-[18px] ${style.iconClassName}`} />
        <span className="min-w-0 flex-1 font-body-sm text-body-sm text-on-surface whitespace-pre-line break-words">
          {body || <span className="text-on-surface-variant">Your text shows here.</span>}
        </span>
        {(internal || external) && <Icon name={internal ? 'chevron_right' : 'open_in_new'} className="shrink-0 text-[16px] text-on-surface-variant mt-px" />}
        <Icon name="close" className="shrink-0 text-[16px] text-on-surface-variant mt-px" />
      </div>
    </div>
  );
}

function FaqCard({ form: faq }: { form: ReturnType<typeof useSettingForm<FaqForm>> }) {
  // The question open for editing, by its place in the list.
  const [open, setOpen] = useState<number | null>(null);
  const items = faq.form.items;
  const full = items.length >= FAQ_MAX_ITEMS;

  const change = (i: number, patch: Partial<FaqItem>) => faq.update((f) => ({ ...f, items: f.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= items.length) return;
    faq.update((f) => {
      const next = [...f.items];
      [next[i], next[j]] = [next[j], next[i]];
      return { ...f, items: next };
    });
    if (open === i) setOpen(j);
    else if (open === j) setOpen(i);
  };
  const remove = (i: number) => {
    faq.update((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }));
    if (open === i) setOpen(null);
    else if (open !== null && open > i) setOpen(open - 1);
  };
  const add = () => {
    faq.update((f) => ({ ...f, items: [...f.items, { q: '', a: '' }] }));
    setOpen(items.length);
  };

  return (
    <SettingCard form={faq} icon="quiz" title="FAQ" help="Questions on the Support page. Yours show first, then the built-in answers if you keep them.">
      <Switch
        label="Show the built-in answers too"
        hint="The standard answers about deposits, withdrawals and games."
        checked={faq.form.showBuiltin}
        onChange={(v) => faq.set({ showBuiltin: v })}
      />
      {items.length === 0 ? (
        <p className="rounded-lg bg-surface-container-low p-space-sm font-body-sm text-body-sm text-on-surface-variant">
          No questions of your own yet. Add one for anything players often ask you.
        </p>
      ) : (
        <ol className="flex flex-col gap-space-xs">
          {items.map((item, i) => (
            <li key={i} className="rounded-lg bg-surface-container-low p-space-sm flex flex-col gap-space-xs">
              <div className="flex flex-wrap items-start gap-space-xs">
                <span className="w-6 h-6 shrink-0 rounded-full bg-surface-container-highest font-label-sm text-[11px] font-bold text-on-surface-variant flex items-center justify-center">
                  {i + 1}
                </span>
                <button type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className="min-w-[9rem] flex-1 text-left">
                  <span className="block font-label-md text-label-md text-on-surface font-semibold break-words">
                    {item.q.trim() || <span className="text-error">Question needed</span>}
                  </span>
                  {open !== i && <span className="block font-body-sm text-body-sm text-on-surface-variant line-clamp-2 break-words">{item.a.trim() || '—'}</span>}
                </button>
                <div className="ml-auto flex shrink-0 items-center">
                  <IconButton icon="arrow_upward" label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon="arrow_downward" label={`Move question ${i + 1} down`} disabled={i === items.length - 1} onClick={() => move(i, 1)} />
                  <IconButton icon={open === i ? 'check' : 'edit'} label={open === i ? 'Done' : `Edit question ${i + 1}`} onClick={() => setOpen(open === i ? null : i)} />
                  <IconButton icon="delete" label={`Delete question ${i + 1}`} danger onClick={() => remove(i)} />
                </div>
              </div>
              {open === i && (
                <div className="flex flex-col gap-space-sm pt-1">
                  <Field label="Question">
                    <TextBox value={item.q} onChange={(v) => change(i, { q: v })} max={FAQ_MAX_Q} rows={1} placeholder="How long do withdrawals take?" />
                  </Field>
                  <Field label="Answer">
                    <TextBox value={item.a} onChange={(v) => change(i, { a: v })} max={FAQ_MAX_A} rows={4} placeholder="Most are paid within a few hours…" />
                  </Field>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-space-sm">
        <button type="button" onClick={add} disabled={full} className={`${BTN_QUIET} h-9`}>
          <Icon name="add" className="text-[18px]" />
          Add a question
        </button>
        <span className="font-body-sm text-[11px] text-on-surface-variant">
          {items.length} of {FAQ_MAX_ITEMS}
          {items.length > 0 && ' · Save to publish your changes'}
        </span>
      </div>
    </SettingCard>
  );
}

function IconButton({ icon, label, onClick, disabled, danger }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors disabled:opacity-30 hover:bg-surface-container-highest ${danger ? 'text-error' : 'text-on-surface-variant'}`}
    >
      <Icon name={icon} className="text-[18px]" />
    </button>
  );
}
