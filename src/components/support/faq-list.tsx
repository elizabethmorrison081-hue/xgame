'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';

const FAQ = [
  {
    q: 'How do I deposit?',
    a: 'Tap Deposit at the top of any screen and choose MTN MoMo, Telecel Cash, AT Money or crypto. Send the amount to the number or address shown, then enter the transaction ID. Your wallet is credited as soon as the payment is confirmed.',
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
    a: 'Predict the colour of the next card from a shuffled deck. Call it right and you win double your stake; call it wrong and you lose the stake.',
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

/** Accordion of common questions; one answer open at a time. */
export function FaqList() {
  const [open, setOpen] = useState<number | null>(0);

  return (
    <div className="rounded-lg bg-surface-container overflow-hidden shadow-lg">
      {FAQ.map((item, i) => {
        const expanded = open === i;
        return (
          <div key={item.q} className={i % 2 ? 'bg-surface-container-low/40' : undefined}>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : i)}
              className="w-full p-space-md flex items-center justify-between gap-space-sm text-left"
            >
              <span className="font-label-lg text-label-lg text-on-surface font-semibold">{item.q}</span>
              <Icon
                name="expand_more"
                className={`text-[20px] shrink-0 transition-transform ${expanded ? 'rotate-180 text-primary' : 'text-on-surface-variant'}`}
              />
            </button>
            {expanded && (
              <p className="px-space-md pb-space-md -mt-1 font-body-sm text-body-sm text-on-surface-variant leading-relaxed">
                {item.a}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
