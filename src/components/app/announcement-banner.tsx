'use client';

import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { useSettings, type Settings } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

type Tone = Settings['announcement']['tone'];

// Info is outlined in Ice; warnings and promos are amber.
const TONES: Record<Tone, { box: string; icon: IconName; iconClassName: string }> = {
  info: { box: 'border-secondary-container/40 bg-surface-container-low', icon: 'campaign', iconClassName: 'text-secondary' },
  warning: { box: 'border-tertiary/50 bg-tertiary-container/10', icon: 'warning', iconClassName: 'text-tertiary' },
  promo: {
    box: 'border-tertiary/40 bg-gradient-to-r from-tertiary-container/20 to-surface-container-low',
    icon: 'redeem',
    iconClassName: 'text-tertiary',
  },
};

// The text of the last announcement the player closed, kept on this device: a new text shows again.
const STORAGE_KEY = 'xgame:announcement-dismissed';
let dismissed: string | null | undefined;
const listeners = new Set<() => void>();

function readDismissed(): string | null {
  if (dismissed === undefined) {
    try {
      dismissed = localStorage.getItem(STORAGE_KEY);
    } catch {
      dismissed = null; // storage blocked (private browsing): show it
    }
  }
  return dismissed;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Closed in another tab: hide it here too.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY && e.key !== null) return;
    dismissed = undefined;
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function dismiss(text: string) {
  dismissed = text;
  try {
    localStorage.setItem(STORAGE_KEY, text);
  } catch {
    // Not saved: hidden until the page is closed.
  }
  listeners.forEach((listener) => listener());
}

/**
 * The admin's announcement (app_settings.announcement), shown until the player closes it. It
 * changes live with the settings. `className` places it (e.g. padding); nothing renders while
 * there is no announcement.
 */
export function AnnouncementBanner({ className }: { className?: string }) {
  const { announcement } = useSettings();
  const closed = useSyncExternalStore(subscribe, readDismissed, () => null);
  const text = announcement.text.trim();
  if (!announcement.enabled || !text || closed === announcement.text) return null;

  const tone = TONES[announcement.tone] ?? TONES.info;
  const link = announcement.link;
  const internal = link.startsWith('/') && !link.startsWith('//');
  const external = !internal && /^https:\/\//i.test(link);
  const body = (
    <>
      <span className="min-w-0 flex-1 font-body-sm text-body-sm text-on-surface whitespace-pre-line break-words">{text}</span>
      {(internal || external) && (
        <Icon name={internal ? 'chevron_right' : 'open_in_new'} className="shrink-0 text-[16px] text-on-surface-variant mt-px" />
      )}
    </>
  );
  const linkClass = 'min-w-0 flex-1 flex items-start gap-1 active:opacity-80';

  return (
    <div className={className}>
      <aside aria-label="Announcement" className={`flex items-start gap-space-sm rounded border px-space-md py-2.5 ${tone.box}`}>
        <Icon name={tone.icon} className={`shrink-0 text-[18px] ${tone.iconClassName}`} />
        {internal ? (
          <Link href={link} className={linkClass}>
            {body}
          </Link>
        ) : external ? (
          <a href={link} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {body}
          </a>
        ) : (
          <div className="min-w-0 flex-1 flex items-start">{body}</div>
        )}
        <button
          type="button"
          aria-label="Dismiss announcement"
          onClick={() => dismiss(announcement.text)}
          className="shrink-0 -my-1 -mr-2 w-7 h-7 rounded-full flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/40"
        >
          <Icon name="close" className="text-[16px]" />
        </button>
      </aside>
    </div>
  );
}
