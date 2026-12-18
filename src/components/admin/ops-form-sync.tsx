'use client';

import { useCallback, useState } from 'react';
import { Icon } from '@/components/icon';
import { BTN_QUIET } from './admin-ui';

/** What a settings form needs to keep its unsaved edits while the same setting changes elsewhere. */
export type FormSync = {
  /** The saved value changed (another admin or device) while this form has unsaved edits. */
  stale: boolean;
  /** Call on the first edit: from then on the form keeps its values. */
  onEdit: () => void;
  /** Drop the edits and show the saved values. */
  onReload: () => void;
};

/**
 * Lets forms follow live changes. A form shows the newest saved value (it starts again through
 * its `key`) until it is edited; from then on it keeps the edits, and `sync.stale` says the saved
 * value changed elsewhere meanwhile. Call `done(id)` after a save.
 */
export function useFormSync() {
  // For each form being edited: the saved value it started from.
  const [editing, setEditing] = useState<Record<string, string>>({});
  const done = useCallback(
    (id: string) =>
      setEditing((e) => {
        if (!(id in e)) return e;
        const next = { ...e };
        delete next[id];
        return next;
      }),
    [],
  );
  const formFor = (id: string, value: unknown): { key: string; sync: FormSync } => {
    const stamp = JSON.stringify(value ?? null);
    const base = editing[id];
    return {
      key: `${id}:${base ?? stamp}`,
      sync: {
        stale: base !== undefined && base !== stamp,
        onEdit: () => setEditing((e) => (id in e ? e : { ...e, [id]: stamp })),
        onReload: () => done(id),
      },
    };
  };
  return { formFor, done };
}

/** "Changed on another device" with a button to drop the edits and show the saved values. */
export function StaleNote({ stale, onReload }: { stale: boolean; onReload: () => void }) {
  if (!stale) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-space-xs rounded bg-tertiary/10 px-space-sm py-1.5">
      <span className="flex items-center gap-1.5 font-body-sm text-body-sm text-tertiary">
        <Icon name="info" className="text-[16px]" />
        Changed on another device
      </span>
      <button type="button" onClick={onReload} className={`${BTN_QUIET} h-8`}>
        <Icon name="refresh" className="text-[16px]" />
        Reload
      </button>
    </div>
  );
}
