import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Debounces a rapidly changing value (such as search input text) without
 * introducing any typing lag on the controlled TextInput itself.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = 250): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

/**
 * Coordinates AbortController cancellation + monotonically increasing request IDs
 * so outdated in-flight search responses can never overwrite newer results.
 */
export function useLatestAsyncController() {
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const next = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    seqRef.current += 1;
    const seq = seqRef.current;
    return {
      signal: controller.signal,
      isLatest: () => seq === seqRef.current,
    };
  }, []);

  return useMemo(() => ({ next }), [next]);
}
