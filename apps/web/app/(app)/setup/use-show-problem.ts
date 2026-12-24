'use client';

import { type RefObject, useEffect, useRef } from 'react';

/**
 * Brings `part` into view once, when it has a problem to tell (`tells`) that the person did not see happen: on a phone it can be below the
 * screen. Not when the page was scrolled before: the person reads something else then.
 */
export function useShowProblem(part: RefObject<HTMLElement | null>, tells: boolean): void {
  const scrolled = useRef(false);
  useEffect(() => {
    const note = () => {
      scrolled.current = true;
    };
    // The app scrolls inside the page, and a scroll of a part does not bubble.
    window.addEventListener('scroll', note, true);
    return () => window.removeEventListener('scroll', note, true);
  }, []);
  useEffect(() => {
    if (!tells || scrolled.current) return;
    scrolled.current = true;
    part.current?.scrollIntoView?.({ block: 'nearest' });
  }, [part, tells]);
}
