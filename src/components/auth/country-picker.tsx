'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/icon';
import { listCountries, type CountryCode } from '@/lib/phone';

type CountryPickerProps = {
  open: boolean;
  value: CountryCode;
  onSelect: (code: CountryCode) => void;
  onClose: () => void;
};

/** Bottom sheet listing every country with its flag and dialling code, with search. */
export function CountryPicker({ open, value, onSelect, onClose }: CountryPickerProps) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const countries = useMemo(() => listCountries(), []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => search.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const term = query.trim().toLowerCase().replace(/^\+/, '');
  const matches = term
    ? countries.filter(
        (c) => c.name.toLowerCase().includes(term) || c.dial.startsWith(term) || c.code.toLowerCase() === term,
      )
    : countries;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose your country code"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[82vh] flex flex-col rounded-t-2xl bg-surface-container-high shadow-[0_-12px_32px_rgba(0,0,0,0.6)] pb-safe"
      >
        <div className="flex items-center justify-between px-space-md pt-space-md pb-space-sm">
          <span className="font-headline-md text-headline-md text-on-surface">Country code</span>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-variant/40"
          >
            <Icon name="close" className="text-[20px]" />
          </button>
        </div>
        <div className="px-space-md pb-space-sm">
          <div className="flex items-center rounded-full bg-surface-container-lowest px-space-md h-11 shadow-inner">
            <Icon name="search" className="text-[20px] text-on-surface-variant mr-2" />
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search country or code"
              aria-label="Search country or code"
              className="w-full bg-transparent outline-none font-body-md text-body-md text-on-surface placeholder:text-on-surface-variant/60"
            />
          </div>
        </div>
        <ul className="flex-1 overflow-y-auto px-space-xs pb-space-md" role="listbox" aria-label="Countries">
          {matches.map((c) => {
            const selected = c.code === value;
            return (
              <li key={c.code} role="option" aria-selected={selected}>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(c.code);
                    setQuery('');
                    onClose();
                  }}
                  className={`w-full flex items-center gap-space-sm px-space-md py-2.5 rounded-lg text-left transition-colors ${selected ? 'bg-secondary-container/25' : 'hover:bg-surface-container'}`}
                >
                  <span className="text-[22px] leading-none w-7 text-center" aria-hidden="true">
                    {c.flag}
                  </span>
                  <span className="flex-1 font-body-md text-body-md text-on-surface truncate">{c.name}</span>
                  <span className="font-label-md text-label-md text-on-surface-variant tabular-nums">+{c.dial}</span>
                  {selected && <Icon name="check" className="text-[18px] text-primary" />}
                </button>
              </li>
            );
          })}
          {matches.length === 0 && (
            <li className="px-space-md py-space-lg text-center font-body-sm text-body-sm text-on-surface-variant">
              No country matches “{query}”.
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
