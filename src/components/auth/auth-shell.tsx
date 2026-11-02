import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandMark, Wordmark } from '@/components/brand-logo';

type AuthShellProps = {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
};

/** Frame of the login and sign-up screens: brand, heading, form card and a footer link. */
export function AuthShell({ title, subtitle, children, footer }: AuthShellProps) {
  return (
    <main className="relative flex flex-col w-full min-h-screen bg-surface overflow-hidden pt-safe pb-safe">
      <div className="absolute -right-24 -top-24 w-72 h-72 rounded-full bg-primary/10 blur-3xl pointer-events-none" />
      <div className="absolute -left-24 top-1/3 w-64 h-64 rounded-full bg-secondary-container/15 blur-3xl pointer-events-none" />

      <div className="relative flex flex-col w-full max-w-md mx-auto px-space-md py-space-xl gap-space-lg flex-1">
        <Link href="/about" aria-label="About XGAME" className="flex items-center gap-space-sm self-start">
          <BrandMark className="h-11 w-11 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <Wordmark className="text-[24px] leading-none" />
            <span className="font-label-sm text-label-sm uppercase tracking-[0.2em] text-on-surface-variant font-bold leading-none">
              Play &amp; Earn
            </span>
          </div>
        </Link>

        <div className="flex flex-col gap-1 pt-space-sm">
          <h1 className="font-headline-lg text-headline-lg text-on-surface font-extrabold tracking-tight">{title}</h1>
          <p className="font-body-md text-body-md text-on-surface-variant">{subtitle}</p>
        </div>

        <div className="rounded-lg bg-surface-container p-space-lg shadow-xl">{children}</div>

        <div className="flex flex-col items-center gap-space-sm pb-space-lg">{footer}</div>
      </div>
    </main>
  );
}
