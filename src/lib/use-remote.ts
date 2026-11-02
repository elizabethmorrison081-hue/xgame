'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorCode, friendlyMessage } from '@/lib/errors';

type Result<T> = { data: T | null; error: string; code: string | null };

/**
 * Loads data with `fetcher` once `enabled` is true, and again whenever `reload()` is called.
 * Keeps the last good data if a reload fails.
 */
export function useRemote<T>(fetcher: () => Promise<T>, enabled: boolean) {
  const fetcherRef = useRef(fetcher);
  const [result, setResult] = useState<Result<T>>({ data: null, error: '', code: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetcherRef.current().then(
      (data) => {
        if (alive) setResult({ data, error: '', code: null });
      },
      (error: unknown) => {
        if (alive) setResult((current) => ({ ...current, error: friendlyMessage(error), code: errorCode(error) }));
      },
    );
    return () => {
      alive = false;
    };
  }, [enabled, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  /** Changes the data locally, e.g. right after the player's own action. */
  const update = useCallback(
    (fn: (current: T | null) => T) => setResult((r) => ({ data: fn(r.data), error: '', code: null })),
    [],
  );

  return { data: result.data, error: result.error, errorCode: result.code, reload, update };
}
