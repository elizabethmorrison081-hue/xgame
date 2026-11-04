'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { watchCountry, type DetectedCountry } from '@/lib/geo/detect-country';
import type { CountryCode } from '@/lib/phone';

export type CountrySource = DetectedCountry['source'] | 'detecting' | 'manual';

/**
 * The dialling-code country for the phone field: preset from where the visitor is connecting
 * from, checked on every visit, until they pick one themselves.
 */
export function useCountry(initial: CountryCode = 'GH') {
  const [country, setCountry] = useState<CountryCode>(initial);
  const [source, setSource] = useState<CountrySource>('detecting');
  const chosen = useRef(false);

  useEffect(
    () =>
      watchCountry((detected) => {
        if (chosen.current) return;
        setCountry(detected.code);
        setSource(detected.source);
      }),
    [],
  );

  const choose = useCallback((code: CountryCode) => {
    chosen.current = true;
    setCountry(code);
    setSource('manual');
  }, []);

  return { country, source, choose };
}
