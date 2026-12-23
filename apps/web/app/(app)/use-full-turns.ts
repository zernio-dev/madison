'use client';

import { useState } from 'react';

/**
 * Keeps an icon spinning until it finishes the turn it is on, so it never snaps back to upright mid-rotation.
 * Put `onAnimationIteration` on the spinning element: it is how the hook learns a turn ended.
 */
export function useFullTurns(active: boolean): { spinning: boolean; onAnimationIteration: () => void } {
  const [spinning, setSpinning] = useState(active);
  if (active && !spinning) setSpinning(true);
  return {
    spinning,
    onAnimationIteration: () => {
      if (!active) setSpinning(false);
    },
  };
}
