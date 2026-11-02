'use client';

import { useState } from 'react';
import { useWallet } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { formatMoney } from '@/lib/money';

/** Balance line of the home wallet strip. */
export function WalletBalance() {
  const { balance, fx } = useWallet();

  return (
    <div className="flex items-baseline gap-2 mt-0.5">
      <span className="font-headline-md text-headline-md text-on-surface font-extrabold">
        {balance === null ? '— GHS' : `${formatMoney(balance)} GHS`}
      </span>
      <span className="font-label-sm text-label-sm text-secondary font-bold">
        ≈ ${balance === null ? '—' : Math.round(balance / fx).toLocaleString('en-US')} USDT
      </span>
    </div>
  );
}

/** Reloads the balance from the server. */
export function RefreshBalanceButton() {
  const { refresh } = useWallet();
  const [spinning, setSpinning] = useState(false);

  return (
    <button
      type="button"
      aria-label="Refresh balance"
      onClick={async () => {
        setSpinning(true);
        await refresh();
        setSpinning(false);
      }}
      className="w-8 h-8 rounded-full bg-surface-container flex items-center justify-center text-on-surface-variant hover:text-on-surface active:rotate-180 transition-all"
    >
      <Icon name="sync" className={`text-[18px]${spinning ? ' animate-spin' : ''}`} />
    </button>
  );
}
