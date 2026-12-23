'use client';

import { useRef, type CSSProperties } from 'react';
import { useInView } from 'framer-motion';
import { cn } from '@/libs/design-system';
import { DRAWINGS } from './drawings';
import { EMPTY_ILLUSTRATION_MOTION } from './motion';
import type { EmptyIllustrationPage } from './pages';

const token = (name: string) => `hsl(var(--${name}))`;

const PALETTE = {
  '--ill-line': token('text-primary'),
  '--ill-ink': token('text-primary'),
  '--ill-face': token('bg-raised'),
  '--ill-ghost': token('bg-base'),
  '--ill-side-l': token('border-default'),
  '--ill-side-r': token('text-disabled'),
} as CSSProperties;

export function EmptyIllustration({ page, className }: { page: EmptyIllustrationPage; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref, { amount: 0.4 });
  return (
    <svg
      ref={ref}
      viewBox="0 0 277 156"
      fill="none"
      aria-hidden
      data-in-view={inView || undefined}
      className={cn('empty-illustration h-auto w-[277px] max-w-full', className)}
      style={PALETTE}
    >
      <style>{EMPTY_ILLUSTRATION_MOTION}</style>
      {DRAWINGS[page]}
    </svg>
  );
}
