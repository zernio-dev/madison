import type { ReactNode } from 'react';
import { cn } from '@/libs/utils/cn';

export type Tone = 'danger' | 'warning' | 'info' | 'success' | 'neutral';
/** `strong`: black on grey, for a label that asks for a look and is no severity. */
export type TagTone = Tone | 'strong';

const TEXT: Record<Tone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  info: 'text-info',
  success: 'text-success',
  neutral: 'text-muted-foreground',
};
/** The two colours of a tag or a pill: its ground and its text. */
const TAG_TONE: Record<TagTone, string> = {
  danger: 'bg-danger-subtle text-danger',
  warning: 'bg-warning-subtle text-warning',
  info: 'bg-info-subtle text-info',
  success: 'bg-success-subtle text-success',
  strong: 'bg-muted text-foreground',
  neutral: 'bg-muted text-muted-foreground',
};

/** A status colour carried by a small dot, so a list of rows reads at a glance without a badge on each. */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn('h-2 w-2 shrink-0 rounded-full bg-current', TEXT[tone], className)} />;
}

export function Tag({ tone, children, className }: { tone: TagTone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium', TAG_TONE[tone], className)}>
      {children}
    </span>
  );
}
