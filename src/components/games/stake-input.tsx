'use client';

import { useState } from 'react';
import { useMoney } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { playSound } from '@/lib/sound';
import { STAKE_CLICK } from './game-sounds';

type StakeInputProps = {
  /** The stake in GHS (what the server takes). */
  value: number;
  onChange: (value: number) => void;
  /** Quick-pick stakes in GHS; shown as round amounts in the player's currency. */
  quick?: number[];
  min?: number;
  max?: number;
  disabled?: boolean;
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));

/**
 * Stake box from the Aviator layout: − amount + with quick-pick amounts underneath. The player
 * sees and types amounts in their own currency; the game gets cedis.
 */
export function StakeInput({ value, onChange, quick = [5, 10, 20, 50], min = 5, max = 1000, disabled }: StakeInputProps) {
  const money = useMoney();
  const set = (ghs: number) => onChange(clamp(ghs, min, max));
  /** A button press: the stake click, then the new amount. */
  const press = (ghs: number) => {
    playSound(STAKE_CLICK);
    set(ghs);
  };
  // − / + move by a round amount: 1 cedi, or its round equivalent (e.g. 100 naira).
  const step = money.nice(1);
  const shown = money.of(value);
  // Text being typed; null shows the stake as "1.00" like the Aviator layout.
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <div className={`flex flex-col gap-1.5 w-[44%] shrink-0${disabled ? ' opacity-50 pointer-events-none' : ''}`}>
      <div className="flex items-center justify-between h-9 rounded-full bg-black/60 px-1">
        <button
          type="button"
          aria-label="Decrease stake"
          onClick={() => press(money.toGhs(Math.max(0, shown - step)))}
          className="w-7 h-7 rounded-full border border-white/30 text-white/80 flex items-center justify-center active:scale-90 transition-all"
        >
          <Icon name="remove" className="text-[16px]" />
        </button>
        <input
          type="text"
          inputMode="decimal"
          aria-label={`Stake amount in ${money.code}`}
          value={draft ?? shown.toFixed(money.decimals)}
          onFocus={(e) => {
            setDraft(shown.toFixed(money.decimals));
            e.target.select();
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            const next = parseFloat(e.target.value.replace(/,/g, ''));
            if (Number.isFinite(next)) onChange(money.toGhs(next));
          }}
          onBlur={() => {
            setDraft(null);
            set(value);
          }}
          className="w-14 bg-transparent text-center font-label-lg text-label-lg text-white font-extrabold outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button
          type="button"
          aria-label="Increase stake"
          onClick={() => press(money.toGhs(shown + step))}
          className="w-7 h-7 rounded-full border border-white/30 text-white/80 flex items-center justify-center active:scale-90 transition-all"
        >
          <Icon name="add" className="text-[16px]" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {[...new Set(quick.map((amount) => money.nice(amount)))].map((local) => {
          return (
            <button
              key={local}
              type="button"
              onClick={() => press(money.toGhs(local))}
              className="h-7 rounded-full bg-black/40 text-white/60 font-label-md text-label-md hover:text-white active:scale-95 transition-all"
            >
              {local.toLocaleString('en-US', { maximumFractionDigits: money.decimals })}
            </button>
          );
        })}
      </div>
    </div>
  );
}
