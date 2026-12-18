'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { errorCode, friendlyMessage } from '@/lib/errors';
import { SECTIONS } from './admin-sections';
import { BTN_PRIMARY, BTN_QUIET, Card, ErrorNote, Field, INPUT, LiveSavedNote, Toggle, useConfirm, useLoad } from './admin-ui';
import { gameTitleProblem, reorder, TAG_COLOURS, type CatalogGame } from './ops-format';
import { FieldGroup } from './settings-kit';

const ICONS: Record<string, IconName> = { aviator: 'rocket_launch', 'red-or-black': 'playing_cards', 'bottle-flip': 'sports_bar' };
/** The same colours as the tag on the players' game cards (games-view.tsx). */
const TAG_STYLES: Record<string, string> = {
  primary: 'bg-primary/20 text-primary',
  secondary: 'bg-secondary-container/30 text-secondary',
  tertiary: 'bg-tertiary-container/30 text-tertiary',
};
/** The colour dot on each tag colour choice. */
const DOTS: Record<string, string> = { primary: 'bg-primary', secondary: 'bg-secondary', tertiary: 'bg-tertiary' };
const TAG_MAX = 20;
const SUBTITLE_MAX = 40;
const TITLE_MAX = 40;
const NO_ARGS = {};

type TagStyle = (typeof TAG_COLOURS)[number]['id'];
const isTagStyle = (v: string): v is TagStyle => TAG_COLOURS.some((c) => c.id === v);

/** What EditGame saves: only the changed name and colour are sent (older databases lack them). */
type GameEdits = { tag: string; subtitle: string; title?: string; tagStyle?: TagStyle };

/** Admin > Games, first card: which games players see, in what order, with what tag. */
export function GamesCatalogCard() {
  const confirm = useConfirm();
  const { data, error, code, reload } = useLoad<CatalogGame[]>('admin_games_catalog', NO_ARGS, true, { live: SECTIONS.games.live });
  const [busy, setBusy] = useState<string | null>(null);
  const [fail, setFail] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const update = async (id: string, calls: Record<string, unknown>[]) => {
    setBusy(id);
    setFail('');
    setSaved(false);
    try {
      for (const args of calls) await rpc('admin_update_game', args);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      return true;
    } catch (err) {
      const newArgs = calls.some((args) => 'p_title' in args || 'p_tag_style' in args);
      setFail(
        newArgs && errorCode(err) === 'database_not_ready'
          ? 'Changing a game’s name or tag colour needs the latest database update.'
          : friendlyMessage(err),
      );
      return false;
    } finally {
      setBusy(null);
      reload();
    }
  };

  const games = Array.isArray(data) ? [...data].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title)) : [];

  const setActive = async (g: CatalogGame, on: boolean) => {
    if (!on) {
      const ok = await confirm({
        title: `Pause ${g.title}?`,
        body: 'Players see it as paused and cannot start new rounds until you turn it back on. Rounds already running finish normally.',
        confirmLabel: 'Pause game',
        danger: true,
      });
      if (!ok) return;
    }
    await update(g.slug, [{ p_slug: g.slug, p_active: on }]);
  };

  const move = (g: CatalogGame, dir: -1 | 1) =>
    update(
      g.slug,
      reorder(games, g.slug, dir).map((u) => ({ p_slug: u.slug, p_sort: u.sort })),
    );

  return (
    <Card className="gap-space-sm">
      <div>
        <h2 className="flex items-center gap-1.5 font-label-lg text-label-lg text-on-surface font-bold">
          <Icon name="apps" className="text-[20px] text-primary" />
          Games in the app
        </h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
          Players see the games in this order. A game you turn off shows as paused and takes no new bets.
        </p>
      </div>
      {code === 'database_not_ready' ? (
        <p className="font-body-sm text-body-sm text-on-surface-variant">Turning games on or off needs the latest database update.</p>
      ) : !data ? (
        error ? <ErrorNote message={error} /> : <div className="h-28 rounded bg-surface-container-high animate-pulse" />
      ) : (
        <>
          <ErrorNote message={fail} />
          <ul className="flex flex-col gap-space-xs">
            {games.map((g, i) => (
              <li key={g.slug} className={`rounded bg-surface-container-high p-space-sm flex flex-col gap-space-xs${g.active ? '' : ' ring-1 ring-tertiary/40'}`}>
                <div className="flex items-center gap-space-sm min-w-0">
                  <span className="w-9 h-9 shrink-0 rounded-full bg-surface-container-highest text-primary flex items-center justify-center">
                    <Icon name={ICONS[g.slug] ?? 'sports_esports'} className="text-[20px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5">
                      <span className="font-label-lg text-label-lg text-on-surface font-semibold">{g.title}</span>
                      {g.tag && (
                        <span className={`px-2 py-0.5 rounded-full font-label-sm text-[11px] font-semibold whitespace-nowrap ${TAG_STYLES[g.tag_style] ?? TAG_STYLES.primary}`}>
                          {g.tag}
                        </span>
                      )}
                      {!g.active && <span className="font-label-sm text-[11px] font-bold text-tertiary uppercase">Paused</span>}
                    </p>
                    <p className="font-body-sm text-body-sm text-on-surface-variant truncate">{g.subtitle || 'No subtitle'}</p>
                  </div>
                  <Toggle checked={g.active} disabled={busy !== null} onChange={(on) => void setActive(g, on)} label={`${g.title} on`} />
                </div>
                <div className="flex items-center gap-1 pl-11">
                  <IconButton icon="arrow_upward" label={`Move ${g.title} up`} disabled={busy !== null || i === 0} onClick={() => void move(g, -1)} />
                  <IconButton icon="arrow_downward" label={`Move ${g.title} down`} disabled={busy !== null || i === games.length - 1} onClick={() => void move(g, 1)} />
                  <button
                    type="button"
                    aria-expanded={editing === g.slug}
                    aria-label={`Edit ${g.title}: name, tag and subtitle`}
                    onClick={() => setEditing((e) => (e === g.slug ? null : g.slug))}
                    className="h-8 px-2.5 rounded-full flex items-center gap-1 font-label-md text-label-md font-bold text-secondary"
                  >
                    <Icon name="edit" className="text-[16px]" />
                    Edit
                  </button>
                  {busy === g.slug && <Icon name="progress_activity" className="text-[16px] text-on-surface-variant animate-spin ml-auto" />}
                </div>
                {editing === g.slug && (
                  <EditGame
                    game={g}
                    busy={busy !== null}
                    onCancel={() => setEditing(null)}
                    onSave={async (edits) => {
                      const args: Record<string, unknown> = { p_slug: g.slug, p_tag: edits.tag, p_subtitle: edits.subtitle };
                      if (edits.title !== undefined) args.p_title = edits.title;
                      if (edits.tagStyle !== undefined) args.p_tag_style = edits.tagStyle;
                      if (await update(g.slug, [args])) setEditing(null);
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
          <LiveSavedNote show={saved && busy === null && !fail} />
        </>
      )}
    </Card>
  );
}

function IconButton({ icon, label, disabled, onClick }: { icon: IconName; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="w-8 h-8 rounded-full bg-surface-container-highest text-on-surface flex items-center justify-center disabled:opacity-30 active:scale-95 transition-all"
    >
      <Icon name={icon} className="text-[16px]" />
    </button>
  );
}

/** A game's name, tag (with its colour) and subtitle, as players see them. */
function EditGame({
  game,
  busy,
  onCancel,
  onSave,
}: {
  game: CatalogGame;
  busy: boolean;
  onCancel: () => void;
  onSave: (edits: GameEdits) => Promise<void>;
}) {
  const savedStyle: TagStyle = isTagStyle(game.tag_style) ? game.tag_style : 'primary';
  const [title, setTitle] = useState(game.title);
  const [tag, setTag] = useState(game.tag);
  const [tagStyle, setTagStyle] = useState<TagStyle>(savedStyle);
  const [subtitle, setSubtitle] = useState(game.subtitle);
  const titleChanged = title.trim() !== game.title;
  const styleChanged = tagStyle !== savedStyle;
  const changed = titleChanged || styleChanged || tag.trim() !== game.tag || subtitle.trim() !== game.subtitle;
  const problem = titleChanged ? gameTitleProblem(title) : '';
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!changed || problem) return;
        void onSave({
          tag: tag.trim(),
          subtitle: subtitle.trim(),
          title: titleChanged ? title.trim() : undefined,
          tagStyle: styleChanged ? tagStyle : undefined,
        });
      }}
      className="flex flex-col gap-space-sm pt-space-xs"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-xs">
        <Field label="Name" hint={`2 to ${TITLE_MAX} characters.`}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TITLE_MAX} aria-invalid={problem !== ''} className={INPUT} />
        </Field>
        <Field label="Subtitle" hint={`Up to ${SUBTITLE_MAX} characters.`}>
          <input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} maxLength={SUBTITLE_MAX} placeholder="e.g. Crash multiplier" className={INPUT} />
        </Field>
        <Field label="Tag" hint={`Up to ${TAG_MAX} characters. Leave empty for no tag.`}>
          <input value={tag} onChange={(e) => setTag(e.target.value)} maxLength={TAG_MAX} placeholder="e.g. Up to 1000x" className={INPUT} />
        </Field>
        <FieldGroup label="Tag colour">
          <div role="radiogroup" aria-label="Tag colour" className="flex flex-wrap items-center gap-space-xs">
            {TAG_COLOURS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={tagStyle === c.id}
                onClick={() => setTagStyle(c.id)}
                className={`h-8 px-3 rounded-full flex items-center gap-1.5 font-label-md text-label-md font-semibold transition-all ${tagStyle === c.id ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container-highest text-on-surface-variant'}`}
              >
                <span aria-hidden="true" className={`w-2.5 h-2.5 rounded-full ${DOTS[c.id]}`} />
                {c.label}
              </button>
            ))}
          </div>
        </FieldGroup>
      </div>
      {tag.trim() && (
        <p className="flex flex-wrap items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
          Players see
          <span className={`px-1.5 py-0.5 rounded font-label-sm text-[10px] font-extrabold uppercase whitespace-nowrap ${TAG_STYLES[tagStyle]}`}>{tag.trim()}</span>
        </p>
      )}
      {problem && <p className="font-body-sm text-body-sm text-error">{problem}</p>}
      <div className="flex flex-wrap gap-space-xs">
        <button type="submit" disabled={busy || !changed || problem !== ''} className={BTN_PRIMARY}>
          Save
        </button>
        <button type="button" onClick={onCancel} className={BTN_QUIET}>
          Cancel
        </button>
      </div>
    </form>
  );
}
