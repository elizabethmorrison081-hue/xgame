import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'About XGAME',
};

const FEATURES: { title: string; body: string; icon: IconName; tone: string; href: string }[] = [
  {
    title: 'Quick Games',
    body: 'Crash and card games built for phones: Aviator, Red or Black and more on the way.',
    icon: 'sports_esports',
    tone: 'text-primary',
    href: '/games',
  },
  {
    title: 'Free Money',
    body: 'A daily bonus program: check in, finish small tasks and redeem promo codes.',
    icon: 'redeem',
    tone: 'text-tertiary',
    href: '/free-money',
  },
  {
    title: 'Invest',
    body: 'Buy an investment plan and get its daily income in your wallet at 12am each day for the whole cycle.',
    icon: 'trending_up',
    tone: 'text-secondary',
    href: '/invest',
  },
  {
    title: 'Local Payments',
    body: 'Deposit and withdraw with MTN MoMo, Telecel Cash, AT Money or USDT.',
    icon: 'payments',
    tone: 'text-primary',
    href: '/deposit',
  },
];

export default function AboutPage() {
  return (
    <>
      <StackHeader title="About XGAME" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <div className="flex flex-col w-full px-space-md py-space-sm space-y-space-md pb-12">
          <div className="relative overflow-hidden rounded-lg bg-surface-container-high p-space-lg shadow-xl">
            <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-primary/10 blur-2xl pointer-events-none" />
            <div className="absolute -left-8 -bottom-8 w-32 h-32 rounded-full bg-secondary-container/15 blur-xl pointer-events-none" />
            <div className="relative space-y-space-xs">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-container-lowest text-primary shadow-sm">
                <Icon name="verified_user" className="text-[14px]" />
                <span className="font-label-sm text-label-sm uppercase tracking-wider">Made in Ghana 🇬🇭</span>
              </div>
              <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">
                Fast games, <span className="text-primary">local payments</span>
              </h1>
              <p className="font-body-md text-body-md text-on-surface-variant">
                XGAME is a mobile gaming lobby built around quick rounds and mobile money. Every screen is designed for
                one-hand play on a phone.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-space-sm">
            {FEATURES.map((f) => (
              <Link
                key={f.title}
                href={f.href}
                className="rounded-lg bg-surface-container p-space-md flex flex-col gap-space-xs shadow-md active:scale-[0.98] transition-all"
              >
                <div className={`w-10 h-10 rounded-full bg-surface-container-high flex items-center justify-center ${f.tone}`}>
                  <Icon name={f.icon} className="text-[20px]" />
                </div>
                <span className="font-label-lg text-label-lg text-on-surface font-bold">{f.title}</span>
                <span className="font-body-sm text-body-sm text-on-surface-variant">{f.body}</span>
              </Link>
            ))}
          </div>

          <div className="rounded-lg bg-surface-container-low p-space-md space-y-space-xs shadow-inner">
            <div className="flex items-center gap-1.5 text-tertiary">
              <Icon name="info" className="text-[18px]" />
              <h2 className="font-label-lg text-label-lg font-bold">Play responsibly</h2>
            </div>
            <ul className="list-disc pl-5 font-body-sm text-body-sm text-on-surface-variant space-y-1 leading-relaxed">
              <li>XGAME is for players aged 18 and over.</li>
              <li>Game results are random. Only stake what you can afford to lose.</li>
              <li>Take breaks, and reach out to support if you want limits set on your account.</li>
            </ul>
          </div>

          <Link
            href="/support"
            className="w-full h-12 rounded-full bg-surface-container-highest text-on-surface font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 active:scale-95 transition-all"
          >
            <Icon name="support_agent" className="text-[20px] text-tertiary" />
            Contact Support
          </Link>
        </div>
      </main>
    </>
  );
}
