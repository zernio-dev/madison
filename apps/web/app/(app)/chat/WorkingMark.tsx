'use client';

import { useReducedMotion, type Transition } from 'motion/react';

import { CatIcon, EYES_REACH } from '@/components/shell/CatIcon';

/** One look to each side: left, hold, right, hold, and back to the middle, with a blink on the way across. */
const LOOK: Transition = {
  duration: 3.6,
  times: [0, 0.12, 0.42, 0.56, 0.86, 1],
  ease: 'easeInOut',
  repeat: Number.POSITIVE_INFINITY,
};
const BLINK: Transition = { ...LOOK, times: [0, 0.45, 0.49, 0.53, 1] };

/** The cat of the tab icon looks to each side with its head and eyes, and blinks: Madison is working. */
export function WorkingMark({ className }: { className?: string }) {
  if (useReducedMotion()) return <CatIcon className={className} />;
  return (
    <CatIcon
      className={className}
      head={{ animate: { x: [0, -22, -22, 22, 22, 0], rotate: [0, -5, -5, 5, 5, 0] }, transition: LOOK }}
      eyes={{ animate: { x: [0, -EYES_REACH.left, -EYES_REACH.left, EYES_REACH.right, EYES_REACH.right, 0] }, transition: LOOK }}
      lids={{ animate: { scaleY: [1, 1, 0.08, 1, 1] }, transition: BLINK }}
    />
  );
}
