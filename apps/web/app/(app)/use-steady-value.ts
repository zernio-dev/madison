'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Shows each value for at least `minMs`, so a state that flips back and forth within a moment reads as one instead of flickering. A value
 * is held only for the thing that it is `of`: another one shows its own at once.
 */
export function useSteadyValue<T>(value: T, minMs: number, of: string | null = null): T {
  const [shown, setShown] = useState({ value, of });
  const shownAt = useRef(0);

  useEffect(() => {
    if (Object.is(value, shown.value) && of === shown.of) return undefined;
    const timer = setTimeout(
      () => {
        shownAt.current = Date.now();
        setShown({ value, of });
      },
      of === shown.of ? Math.max(0, shownAt.current + minMs - Date.now()) : 0,
    );
    return () => clearTimeout(timer);
  }, [value, of, shown, minMs]);

  return of === shown.of ? shown.value : value;
}
