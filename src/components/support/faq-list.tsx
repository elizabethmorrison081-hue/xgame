'use client';

import { useState } from 'react';
import { useSettings, type Settings } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';

/** "A", "A or B", "A, B or C". */
function orList(items: string[]) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/** The deposit methods players can use now (as on the Deposit screen). */
function depositMethods(settings: Settings) {
  // One Mobile Money option, paid from any network (the admin's numbers are not public).
  const momo = settings.depositMethods.momo ? ['Mobile Money (MTN, Telecel or AT)'] : [];
  const crypto =
    settings.depositMethods.crypto &&
    (Object.values(settings.cryptoAddresses).some((address) => address.trim() !== '') ||
      settings.cryptoAuto.networks.TRC20 ||
      settings.cryptoAuto.networks.BEP20);
  return crypto ? [...momo, 'crypto'] : momo;
}

// The built-in answers. Those about rules the admin sets (deposit methods, the Red or Black
// payout) are written from the settings.
const FAQ: { q: string; a: string | ((settings: Settings) => string) }[] = [
  {
    q: 'How do I deposit?',
    a: (settings) => {
      const methods = depositMethods(settings);
      return `Tap Deposit at the top of any screen and choose ${methods.length > 0 ? orList(methods) : 'how you want to pay'}. Send the amount to the number or address shown, then enter the transaction ID. Your wallet is credited as soon as the payment is confirmed.`;
    },
  },
  {
    q: 'How long do withdrawals take?',
    a: 'Withdrawals are checked and sent by our team, and you can follow each request on the Withdraw screen. Crypto transfers also depend on network confirmations. A rejected or cancelled request returns the full amount to your balance.',
  },
  {
    q: 'How does Aviator work?',
    a: 'Place a bet before the round starts. The multiplier climbs as the plane flies; cash out before it flies away to win your stake times the multiplier.',
  },
  {
    q: 'How does Red or Black work?',
    a: (settings) =>
      `Predict the colour of the next card from a shuffled deck. Call it right and you're paid ${Number(settings.gameLimits.red_or_black.payout.toFixed(2))}x your stake; call it wrong and you lose the stake.`,
  },
  {
    q: 'What is the difference between Free Money and My Team?',
    a: 'Free Money is your own daily bonus program: check-ins, tasks and promo codes. My Team (on your Home dashboard) is Refer & Earn, where you get rewarded for friends who join with your code.',
  },
  {
    q: 'Can I have more than one account?',
    a: 'No. XGAME allows one account per device. Signing up again, or logging into a second account, from the same phone or computer is blocked, and duplicate accounts lose their rewards.',
  },
  {
    q: 'I forgot my password. What do I do?',
    a: 'Contact support from the phone number on your account and we will help you reset it.',
  },
];

/**
 * Accordion of common questions, one answer open at a time: the admin's own (app_settings.faq,
 * live) first, then the built-in ones unless the admin turned them off.
 */
export function FaqList() {
  const settings = useSettings();
  const { faq } = settings;
  // Which answer is open, by key; undefined: the first one.
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  const items = [
    ...faq.items.map((item, i) => ({ ...item, key: `admin-${i}-${item.q}` })),
    ...(faq.showBuiltin
      ? FAQ.map((item, i) => ({ q: item.q, a: typeof item.a === 'string' ? item.a : item.a(settings), key: `builtin-${i}` }))
      : []),
  ];

  if (items.length === 0) {
    return (
      <p className="rounded-lg bg-surface-container p-space-lg text-center font-body-md text-body-md text-on-surface-variant">
        Ask us anything on one of the channels above.
      </p>
    );
  }

  return (
    <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
      {items.map((item, i) => {
        const expanded = open === undefined ? i === 0 : open === item.key;
        return (
          <div key={item.key} className={i % 2 ? 'bg-surface-container-low/40' : undefined}>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : item.key)}
              className="w-full p-space-md flex items-center justify-between gap-space-sm text-left"
            >
              <span className="min-w-0 font-label-lg text-label-lg text-on-surface font-semibold break-words">{item.q}</span>
              <Icon
                name="expand_more"
                className={`text-[20px] shrink-0 transition-transform ${expanded ? 'rotate-180 text-primary' : 'text-on-surface-variant'}`}
              />
            </button>
            {expanded && (
              <p className="px-space-md pb-space-md -mt-1 font-body-sm text-body-sm text-on-surface-variant leading-relaxed whitespace-pre-line break-words">
                {item.a}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
