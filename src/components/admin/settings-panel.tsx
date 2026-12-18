'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { rpc } from '@/lib/api';
import { friendlyMessage } from '@/lib/errors';
import { BTN_PRIMARY, Card, ErrorNote } from './admin-ui';
import { SETTING_LABELS, stable, type Values } from './settings-kit';

// The settings screens now live in their own sections (withdraw-rules-panel, deposit-settings-panel,
// security-panel, app-panel, rewards-panel), built from settings-kit. This file keeps the older
// names other screens import.

export { Num, obj, parse, Switch, Text, text, type SettingRow, type Values } from './settings-kit';

/** Saves the settings in `entries` that differ from what was loaded. */
export function useSave(s: Values, onSaved: () => void) {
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
            throw new Error(`${SETTING_LABELS[key] ?? key}: ${friendlyMessage(err)}`);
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

/** A titled settings form with one Save button. */
export function Group({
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
