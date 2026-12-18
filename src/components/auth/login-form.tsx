'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { verifyDevice } from '@/lib/device/verify';
import { friendlyMessage } from '@/lib/errors';
import { countryName, dialCode, parseMobile, phoneToAuthEmail } from '@/lib/phone';
import { safeNext } from '@/lib/safe-next';
import { createClient } from '@/utils/supabase/client';
import { CountryHint } from './country-hint';
import { FormError, PasswordField, PhoneField, SubmitButton } from './fields';
import { useCountry } from './use-country';

/** Why the player landed on the login page (sent by the app when it ends a session). */
function reasonMessage(reason: string | null) {
  if (!reason || reason === 'signed_out') return '';
  if (reason === 'account_created') return 'Your account is ready. Log in to continue.';
  return friendlyMessage(reason);
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next');
  const { country, source, choose } = useCountry();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(() => reasonMessage(params.get('reason')));
  const [busy, setBusy] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    const parsed = parseMobile(phone, country);
    if (!parsed) return setError(`Enter a valid ${countryName(country)} mobile number, or tap +${dialCode(country)} to change the country.`);
    if (!password) return setError('Enter your password.');

    const supabase = createClient();
    try {
      setBusy('Logging in…');
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: phoneToAuthEmail(parsed.e164),
        password,
      });
      if (signInError) {
        const tooMany = signInError.status === 429 || /rate limit|too many/i.test(signInError.message);
        return setError(tooMany ? 'Too many attempts. Wait a few minutes and try again.' : friendlyMessage('invalid_credentials'));
      }

      setBusy('Checking this device…');
      const check = await verifyDevice();
      if (!check.ok) {
        await supabase.auth.signOut({ scope: 'local' });
        return setError(friendlyMessage(check.reason));
      }
      router.replace(safeNext(next, window.location.origin));
    } catch {
      setError(friendlyMessage('network_error'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-space-md" noValidate>
      <PhoneField
        id="login-phone"
        country={country}
        onCountryChange={choose}
        value={phone}
        onChange={setPhone}
        hint={<CountryHint country={country} source={source} />}
      />
      <PasswordField
        id="login-password"
        label="Password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Your password"
        maxLength={72}
      />
      <FormError message={error} />
      <SubmitButton busy={Boolean(busy)} label="Log In" busyLabel={busy ?? ''} icon="login" />
    </form>
  );
}
