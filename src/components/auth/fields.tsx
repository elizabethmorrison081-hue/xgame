'use client';

import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { dialCode, flagEmoji, type CountryCode } from '@/lib/phone';
import { CountryPicker } from './country-picker';

const BOX = 'flex items-center rounded-lg bg-surface-container-lowest px-space-md h-12 shadow-inner focus-within:ring-1 focus-within:ring-primary/60 transition-shadow';
const INPUT = 'w-full bg-transparent outline-none font-label-lg text-label-lg text-on-surface placeholder:font-normal placeholder:text-on-surface-variant/50';

export function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">
      {children}
    </label>
  );
}

type TextFieldProps = InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; icon: IconName };

export function TextField({ id, label, icon, ...input }: TextFieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className={BOX}>
        <Icon name={icon} className="text-[18px] text-on-surface-variant mr-2" />
        <input id={id} className={INPUT} {...input} />
      </div>
    </div>
  );
}

type PasswordFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { id: string; label: string };

export function PasswordField({ id, label, ...input }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className={BOX}>
        <Icon name="lock" className="text-[18px] text-on-surface-variant mr-2" />
        <input id={id} type={visible ? 'text' : 'password'} className={INPUT} {...input} />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="shrink-0 w-9 h-9 -mr-2 rounded-full flex items-center justify-center text-on-surface-variant hover:text-on-surface"
        >
          <Icon name={visible ? 'visibility_off' : 'visibility'} className="text-[20px]" />
        </button>
      </div>
    </div>
  );
}

type PhoneFieldProps = {
  id: string;
  country: CountryCode;
  onCountryChange: (code: CountryCode) => void;
  value: string;
  onChange: (value: string) => void;
  /** Shown under the field, e.g. where the country code came from. */
  hint?: ReactNode;
  autoFocus?: boolean;
};

/** Mobile number with a country-code dropdown in front of it. */
export function PhoneField({ id, country, onCountryChange, value, onChange, hint, autoFocus }: PhoneFieldProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <FieldLabel htmlFor={id}>Phone number</FieldLabel>
      <div className={`${BOX} pl-1`}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Country code +${dialCode(country)}, change`}
          className="shrink-0 h-10 pl-2.5 pr-1.5 rounded-full flex items-center gap-1 hover:bg-surface-container active:scale-95 transition-all"
        >
          <span className="text-[20px] leading-none" aria-hidden="true">
            {flagEmoji(country)}
          </span>
          <span className="font-label-lg text-label-lg text-on-surface tabular-nums">+{dialCode(country)}</span>
          <Icon name="expand_more" className="text-[18px] text-on-surface-variant" />
        </button>
        <div className="w-px h-6 bg-surface-variant mx-2" />
        <input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Mobile number"
          autoFocus={autoFocus}
          className={`${INPUT} tracking-wide`}
        />
      </div>
      {hint}
      <CountryPicker open={open} value={country} onSelect={onCountryChange} onClose={() => setOpen(false)} />
    </div>
  );
}

export function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-1.5 p-2.5 rounded bg-surface-container-lowest text-error font-body-sm text-body-sm">
      <Icon name="warning" className="text-[18px] shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function SubmitButton({ busy, label, busyLabel, icon }: { busy: boolean; label: string; busyLabel: string; icon: IconName }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="w-full h-12 rounded-full bg-primary text-on-primary font-label-lg text-label-lg font-bold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(163,230,53,0.35)] active:scale-95 transition-all disabled:opacity-70 disabled:active:scale-100"
    >
      <Icon name={busy ? 'progress_activity' : icon} className={`text-[20px]${busy ? ' animate-spin' : ''}`} />
      {busy ? busyLabel : label}
    </button>
  );
}
