'use client';

import { useSettings } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

type Channel = { label: string; detail: string; icon: IconName; bubble: string; href: string | null };

/** A Telegram link from "@name", "name" or a t.me address (invite links may have '+' and '-'); null for anything else. */
function telegramLink(value: string): string | null {
  const v = value.trim();
  const path = v.match(/^(?:https?:\/\/)?(?:www\.)?t\.me\/([A-Za-z0-9_/+-]{1,100})$/);
  if (path) return `https://t.me/${path[1]}`;
  const name = v.replace(/^@/, '');
  return /^[A-Za-z0-9_]{2,64}$/.test(name) ? `https://t.me/${name}` : null;
}

/**
 * Support channels; each one links out once its contact is set in app_settings.support_contacts
 * (live: an admin's change shows straight away).
 */
export function SupportChannels() {
  const { supportContacts } = useSettings();
  const whatsapp = supportContacts.whatsapp.replace(/\D/g, '');
  const telegram = telegramLink(supportContacts.telegram);
  const liveChat = /^https:\/\//.test(supportContacts.liveChatUrl) ? supportContacts.liveChatUrl : '';

  const channels: Channel[] = [
    { label: 'Live Chat', detail: 'In-app, any time', icon: 'chat', bubble: 'bg-primary-container/20 text-primary', href: liveChat || null },
    {
      label: 'WhatsApp',
      detail: 'Message our agents',
      icon: 'send_to_mobile',
      bubble: 'bg-secondary-container/20 text-secondary',
      href: whatsapp ? `https://wa.me/${whatsapp}` : null,
    },
    {
      label: 'Telegram',
      detail: 'Community + help',
      icon: 'send',
      bubble: 'bg-surface-container-highest text-on-surface',
      href: telegram,
    },
  ];

  return (
    <div className="grid grid-cols-3 gap-space-xs">
      {channels.map((c) => {
        const content = (
          <>
            <div className={`w-10 h-10 rounded-full ${c.bubble} flex items-center justify-center shadow-inner`}>
              <Icon name={c.icon} className="text-[22px]" />
            </div>
            <span className="font-label-md text-label-md text-on-surface font-bold">{c.label}</span>
            <span className="font-label-sm text-label-sm text-on-surface-variant">{c.detail}</span>
            <span
              className={`mt-1 px-2 py-0.5 rounded-full font-label-sm text-[9px] font-bold uppercase ${c.href ? 'bg-primary/15 text-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}
            >
              {c.href ? 'Open' : 'At launch'}
            </span>
          </>
        );
        const className = 'relative rounded-lg bg-surface-container p-space-sm flex flex-col items-center gap-1 text-center shadow-md';
        return c.href ? (
          <a key={c.label} href={c.href} target="_blank" rel="noopener noreferrer" className={`${className} active:scale-95 transition-all`}>
            {content}
          </a>
        ) : (
          <div key={c.label} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}
