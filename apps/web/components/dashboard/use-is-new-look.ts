'use client';

import { useSyncExternalStore } from 'react';

function subscribeToLook(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-look'] });
  return () => observer.disconnect();
}

/**
 * Two looks: for a screen whose new look is a different structure, not a restyle CSS can reach. The
 * server renders today's look, so the new one paints after hydration.
 */
export function useIsNewLook(): boolean {
  return useSyncExternalStore(
    subscribeToLook,
    () => document.documentElement.getAttribute('data-look') === 'v2',
    () => false,
  );
}
