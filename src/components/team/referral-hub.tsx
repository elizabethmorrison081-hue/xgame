'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

function shareTargets(code: string, link: string): { label: string; icon: IconName; bubbleClassName: string; url: string }[] {
  return [
    {
      label: 'WhatsApp',
      icon: 'chat',
      bubbleClassName: 'bg-primary-container/20 text-primary',
      url: `https://api.whatsapp.com/send?text=${encodeURIComponent(`Join me on XGAME with my invite code ${code}: ${link}`)}`,
    },
    {
      label: 'Telegram',
      icon: 'send',
      bubbleClassName: 'bg-secondary-container/20 text-secondary',
      url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(
        `Play quick games and earn daily rewards on XGAME. My invite code: ${code}`,
      )}`,
    },
    {
      label: 'X / Twitter',
      icon: 'share',
      bubbleClassName: 'bg-surface-container-highest text-on-surface',
      url: `https://twitter.com/intent/tweet?text=${encodeURIComponent(`Join me on XGAME! Use my invite code ${code}: ${link}`)}`,
    },
    {
      label: 'Facebook',
      icon: 'public',
      bubbleClassName: 'bg-secondary-container/20 text-secondary-fixed',
      url: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`,
    },
  ];
}

/** The player's referral link, code and share shortcuts, with a "copied" toast. */
export function ReferralHub({ code }: { code: string; bonus: number }) {
  // The link opens this site's sign-up page with the invite code filled in.
  const link = `${typeof window === 'undefined' ? '' : window.location.origin}/signup?ref=${encodeURIComponent(code)}`;
  const targets = shareTargets(code, link);
  // A fresh object per copy restarts the hide timer; the message stays put while the toast fades out.
  const [toast, setToast] = useState({ message: 'Copied to clipboard!', visible: false });
  const linkInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!toast.visible) return;
    const id = setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2200);
    return () => clearTimeout(id);
  }, [toast]);

  const showToast = (message: string) => setToast({ message, visible: true });

  function copyLink() {
    if (!navigator.clipboard) {
      linkInput.current?.select();
      document.execCommand('copy');
      showToast('Referral link copied!');
      return;
    }
    navigator.clipboard
      .writeText(link)
      .then(() => showToast('Referral link copied!'))
      .catch(() => {
        linkInput.current?.select();
        document.execCommand('copy');
        showToast('Referral link copied!');
      });
  }

  function copyCode() {
    navigator.clipboard
      ?.writeText(code)
      .then(() => showToast(`Code ${code} copied!`))
      .catch(() => {});
  }

  return (
    <>
      <div className="rounded-lg bg-surface-container p-space-lg space-y-space-md shadow-lg">
        <div className="flex items-center justify-between">
          <h2 className="font-headline-md text-headline-md text-on-surface">Referral Hub</h2>
          <span className="px-2 py-0.5 rounded-full bg-surface-container-highest text-secondary font-label-sm text-label-sm">
            Instant Share
          </span>
        </div>
        <div className="space-y-space-sm">
          <div className="space-y-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
              Your Unique Referral Link
            </span>
            <div className="flex items-center rounded-lg bg-surface-container-lowest p-1.5 shadow-inner">
              <div className="px-2 text-on-surface-variant flex items-center">
                <Icon name="link" className="text-[18px]" />
              </div>
              <input
                ref={linkInput}
                type="text"
                readOnly
                aria-label="Your unique referral link"
                value={link}
                className="w-full bg-transparent text-on-surface font-body-sm text-body-sm outline-none select-all truncate"
              />
              <button
                type="button"
                onClick={copyLink}
                className="shrink-0 h-9 px-3 rounded-full bg-secondary-container text-on-secondary-container font-label-sm text-label-sm font-bold flex items-center gap-1 active:scale-95 transition-all shadow-[0_2px_10px_rgba(234,240,255,0.18)]"
              >
                <Icon name="content_copy" className="text-[16px]" />
                <span>Copy</span>
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
              Referral Code
            </span>
            <div className="flex items-center justify-between rounded-lg bg-surface-container-lowest px-space-md py-2.5">
              <span className="font-label-lg text-label-lg tracking-widest text-primary font-mono font-extrabold">{code}</span>
              <button
                type="button"
                onClick={copyCode}
                className="flex items-center gap-1 font-label-sm text-label-sm font-bold text-secondary hover:text-on-surface transition-colors"
              >
                <Icon name="copy_all" className="text-[16px]" />
                <span>Copy Code</span>
              </button>
            </div>
          </div>
        </div>
        <div className="space-y-space-xs pt-space-xs">
          <span className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider block">
            Share Instantly with Friends
          </span>
          <div className="grid grid-cols-4 gap-space-xs">
            {targets.map((target) => (
              <button
                key={target.label}
                type="button"
                onClick={() => window.open(target.url, '_blank', 'noopener')}
                className="flex flex-col items-center justify-center p-2 rounded-lg bg-surface-container-low hover:bg-surface-container-highest transition-all group active:scale-95 shadow-sm"
              >
                <div
                  className={`w-10 h-10 rounded-full ${target.bubbleClassName} flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform`}
                >
                  <Icon name={target.icon} className="text-[22px]" />
                </div>
                <span className="mt-1 font-label-sm text-label-sm text-on-surface font-semibold">{target.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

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
