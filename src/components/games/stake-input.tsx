'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import { playSound } from '@/lib/sound';
import { STAKE_CLICK } from './game-sounds';

type StakeInputProps = {
  value: number;
  onChange: (value: number) => void;
  quick?: number[];
  min?: number;
  max?: number;
  disabled?: boolean;
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));

/** Stake box from the Aviator layout: − amount + with quick-pick amounts underneath. */
export function StakeInput({ value, onChange, quick = [1, 2, 5, 10], min = 1, max = 1000, disabled }: StakeInputProps) {
  const set = (v: number) => onChange(clamp(v, min, max));
  /** A button press: the stake click, then the new amount. */
  const press = (v: number) => {
    playSound(STAKE_CLICK);
    set(v);
  };
  // Text being typed; null shows the stake as "1.00" like the Aviator layout.
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <div className={`flex flex-col gap-1.5 w-[44%] shrink-0${disabled ? ' opacity-50 pointer-events-none' : ''}`}>
      <div className="flex items-center justify-between h-9 rounded-full bg-black/60 px-1">
        <button
          type="button"
          aria-label="Decrease stake"
          onClick={() => press(value - 1)}
          className="w-7 h-7 rounded-full border border-white/30 text-white/80 flex items-center justify-center active:scale-90 transition-all"
        >
          <Icon name="remove" className="text-[16px]" />
        </button>
        <input
          type="text"
          inputMode="decimal"
          aria-label="Stake amount"
          value={draft ?? value.toFixed(2)}
          onFocus={(e) => {
            setDraft(String(value));
            e.target.select();
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            const next = parseFloat(e.target.value);
            if (Number.isFinite(next)) onChange(next);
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
          onClick={() => press(value + 1)}
          className="w-7 h-7 rounded-full border border-white/30 text-white/80 flex items-center justify-center active:scale-90 transition-all"
        >
          <Icon name="add" className="text-[16px]" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {quick.map((amount) => (
          <button
            key={amount}
            type="button"
            onClick={() => press(amount)}
            className="h-7 rounded-full bg-black/40 text-white/60 font-label-md text-label-md hover:text-white active:scale-95 transition-all"
          >
            {amount}
          </button>
        ))}
      </div>
    </div>
  );
}
