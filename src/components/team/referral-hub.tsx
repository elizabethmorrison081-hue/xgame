'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

/** Copies text, falling back to a hidden text box where the Clipboard API is missing or blocked. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.appendChild(box);
    box.select();
    document.execCommand('copy');
    box.remove();
  }
}

/** The player's invite code and the quickest ways to share it, with a "copied" toast. */
export function ReferralHub({ code }: { code: string }) {
  // The link opens this site's sign-up page with the invite code filled in.
  const link = `${typeof window === 'undefined' ? '' : window.location.origin}/signup?ref=${encodeURIComponent(code)}`;
  const message = `Join me on XGAME with my invite code ${code}: ${link}`;
  // The phone's own share menu (every app), where the browser has one. (This card only renders in
  // the browser, once the team has loaded.)
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  // A fresh object per copy restarts the hide timer; the message stays put while the toast fades out.
  const [toast, setToast] = useState({ message: '', visible: false });

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2200);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = (text: string) => setToast({ message: text, visible: true });
  const open = (url: string) => window.open(url, '_blank', 'noopener');

  const actions: { label: string; icon: IconName; onClick: () => void }[] = [
    { label: 'WhatsApp', icon: 'chat', onClick: () => open(`https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`) },
    {
      label: 'Telegram',
      icon: 'send',
      onClick: () => open(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`Join me on XGAME with my invite code ${code}`)}`),
    },
    { label: 'Copy link', icon: 'link', onClick: () => void copyText(link).then(() => showToast('Invite link copied')) },
  ];
  if (canShare) {
    actions.push({
      label: 'More',
      icon: 'share',
      onClick: () => void navigator.share({ title: 'XGAME', text: message, url: link }).catch(() => {}),
    });
  }

  return (
    <>
      <section className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-sm">
        <h2 className="font-label-lg text-label-lg text-on-surface font-bold">Your invite code</h2>
        <div className="flex items-center justify-between gap-space-sm rounded-lg bg-surface-container-lowest pl-space-md pr-1.5 h-12">
          <span className="font-label-lg text-label-lg tracking-widest text-primary font-mono font-extrabold truncate">{code}</span>
          <button
            type="button"
            onClick={() => void copyText(code).then(() => showToast(`Code ${code} copied`))}
            className="shrink-0 h-9 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold flex items-center gap-1 active:scale-95 transition-all"
          >
            <Icon name="content_copy" className="text-[16px]" />
            Copy
          </button>
        </div>
        <div className="grid gap-space-xs" style={{ gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))` }}>
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={action.onClick}
              className="flex flex-col items-center gap-1 py-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container-highest active:scale-95 transition-all"
            >
              <Icon name={action.icon} className="text-[20px] text-secondary" />
              <span className="font-label-sm text-label-sm font-semibold">{action.label}</span>
            </button>
          ))}
        </div>
      </section>

      <div
        role="status"
        aria-live="polite"
        className={`fixed bottom-8 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-full bg-primary text-on-primary font-label-md text-label-md font-bold shadow-[0_8px_24px_rgba(163,230,53,0.4)] transition-all duration-300 z-50 flex items-center gap-1.5 whitespace-nowrap ${toast.visible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      >
        <Icon name="check_circle" className="text-[18px]" />
        <span>{toast.message}</span>
      </div>
    </>
  );
}
