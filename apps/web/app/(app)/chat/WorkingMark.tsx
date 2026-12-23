'use client';

import { motion, useReducedMotion } from 'motion/react';
import { CAT_VIEW_BOX, TAB_ICON_PATH } from '@/components/shell/MadisonMark';
import { cn } from '@/libs/utils/cn';

const LOOP_S = 1.6;

/** The cat of the tab icon breathes while a light runs around its outline: Madison is working. */
export function WorkingMark({ className }: { className?: string }) {
  const still = useReducedMotion();
  return (
    <svg viewBox={CAT_VIEW_BOX} fill="none" aria-hidden className={cn('shrink-0 overflow-visible text-foreground', className)}>
      <motion.path
        d={TAB_ICON_PATH}
        fill="currentColor"
        initial={{ opacity: 0.35 }}
        animate={still ? undefined : { opacity: [0.35, 0.85, 0.35] }}
        transition={{ duration: LOOP_S, ease: 'easeInOut', repeat: Number.POSITIVE_INFINITY }}
      />
      {still ? null : (
        <motion.path
          d={TAB_ICON_PATH}
          stroke="currentColor"
          strokeWidth={32}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray="0.22 0.78"
          initial={{ strokeDashoffset: 0 }}
          animate={{ strokeDashoffset: -1 }}
          transition={{ duration: LOOP_S, ease: 'linear', repeat: Number.POSITIVE_INFINITY }}
        />
      )}
    </svg>
  );
}
