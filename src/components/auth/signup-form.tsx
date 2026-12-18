'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useSettings } from '@/components/app/app-provider';
import { Icon } from '@/components/icon';
import { collectDevicePayload, verifyDevice } from '@/lib/device/verify';
import { friendlyMessage } from '@/lib/errors';
import { countryName, dialCode, isCountryCode, parseMobile } from '@/lib/phone';
import { createClient } from '@/utils/supabase/client';
import { CountryHint } from './country-hint';
import { FormError, PasswordField, PhoneField, SubmitButton, TextField } from './fields';
import { useCountry } from './use-country';

const REFERRAL = /^[A-Za-z0-9-]{3,32}$/;

type SignupReply = { ok?: boolean; reason?: string; email?: string; phoneCountry?: string; connectsFrom?: string };

/** Why the server refused, naming both countries when the number is from another country. */
function refusal({ reason, phoneCountry, connectsFrom }: SignupReply) {
  if (reason === 'country_mismatch' && isCountryCode(phoneCountry) && isCountryCode(connectsFrom)) {
    return `This number is from ${countryName(phoneCountry)}, but you're connecting from ${countryName(connectsFrom)}. Use a number from the country you're in, or turn off your VPN or proxy.`;
  }
  return friendlyMessage(reason ?? 'server_error');
}

export function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const refFromLink = (params.get('ref') ?? '').trim().toUpperCase();
  const { country, source, choose } = useCountry();
  // An admin can pause sign-ups (live); the server refuses them anyway ('signups_paused').
  const { signupStatus } = useSettings();
  const paused = !signupStatus.open;
  const pausedMessage = signupStatus.message.trim() || friendlyMessage('signups_paused');

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [referral, setReferral] = useState(REFERRAL.test(refFromLink) ? refFromLink : '');
  const [showReferral, setShowReferral] = useState(Boolean(referral));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (paused) return setError(pausedMessage);

    const name = fullName.trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60) return setError(friendlyMessage('invalid_name'));
    const parsed = parseMobile(phone, country);
    if (!parsed) return setError(`Enter a valid ${countryName(country)} mobile number, or tap +${dialCode(country)} to change the country.`);
    if (password.length < 8) return setError('Your password needs at least 8 characters.');
    if (password !== confirm) return setError(friendlyMessage('password_mismatch'));
    if (referral && !REFERRAL.test(referral.trim())) return setError('That invite code doesn’t look right.');

    try {
      setBusy('Checking this device…');
      const device = await collectDevicePayload();

      setBusy('Creating your account…');
      let timezone: string | null = null;
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      } catch {}
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: name,
          country,
          phone,
          password,
          confirmPassword: confirm,
          referralCode: referral.trim(),
          timezone,
          device,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as SignupReply;
      if (body.reason === 'signups_paused') return setError(pausedMessage);
      if (!res.ok || !body.ok || !body.email) return setError(refusal(body));

      setBusy('Signing you in…');
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({ email: body.email, password });
      if (signInError) {
        router.replace('/login?reason=account_created');
        return;
      }
      const check = await verifyDevice();
      if (!check.ok) {
        await supabase.auth.signOut({ scope: 'local' });
        return setError(friendlyMessage(check.reason));
      }
      router.replace('/');
    } catch {
      setError(friendlyMessage('network_error'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-space-md" noValidate>
      {paused && (
        <div role="status" className="flex items-start gap-space-sm rounded border border-tertiary/40 bg-tertiary-container/10 p-space-md">
          <Icon name="pause_circle" className="text-[22px] text-tertiary shrink-0" />
          <div className="min-w-0">
            <p className="font-label-lg text-label-lg text-on-surface font-bold">Sign-ups are paused</p>
            <p className="font-body-sm text-body-sm text-on-surface-variant whitespace-pre-line break-words">{pausedMessage}</p>
          </div>
        </div>
      )}

      {/* Paused: every field and button is off (a disabled fieldset disables them all). */}
      <fieldset disabled={paused} className="flex flex-col gap-space-md min-w-0 disabled:opacity-50">
        <TextField
          id="signup-name"
          label="Full name"
          icon="person"
          autoComplete="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="e.g. Kwame Mensah"
          maxLength={60}
        />
        <PhoneField
          id="signup-phone"
          country={country}
          onCountryChange={choose}
          value={phone}
          onChange={setPhone}
          hint={<CountryHint country={country} source={source} />}
        />
        <PasswordField
          id="signup-password"
          label="Password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 8 characters"
          maxLength={72}
        />
        <PasswordField
          id="signup-confirm"
          label="Confirm password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Type it again"
          maxLength={72}
        />

        {showReferral ? (
          <TextField
            id="signup-referral"
            label="Invite code (optional)"
            icon="group_add"
            value={referral}
            onChange={(e) => setReferral(e.target.value.toUpperCase())}
            placeholder="e.g. XGAME-GH-7K3Q"
            autoCapitalize="characters"
            maxLength={32}
          />
        ) : (
          <button
            type="button"
            onClick={() => setShowReferral(true)}
            className="self-start flex items-center gap-1 font-label-md text-label-md text-secondary"
          >
            <Icon name="group_add" className="text-[16px]" />
            Have an invite code?
          </button>
        )}

        <FormError message={error} />

        <SubmitButton busy={Boolean(busy)} label={paused ? 'Sign-ups paused' : 'Create Account'} busyLabel={busy ?? ''} icon={paused ? 'pause_circle' : 'person_add'} />
      </fieldset>

      <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
        <Icon name="devices" className="text-[16px] text-tertiary shrink-0 mt-px" />
        <span>
          One account per device. By signing up you confirm you are 18 or older and that this is your only XGAME
          account.
        </span>
      </p>
    </form>
  );
}
