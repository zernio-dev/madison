'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { AlertTriangle, CheckCircle2, ErrorCircle, Info, type LucideIcon } from '@/components/ui/icons';
import { cn } from '@/libs/utils/cn';

export type NoticeTone = 'neutral' | 'info' | 'warning' | 'danger' | 'success';

const TONES: Record<NoticeTone, { bar: string; icon: LucideIcon }> = {
  neutral: { bar: 'bg-muted text-foreground', icon: Info },
  info: { bar: 'bg-muted text-foreground', icon: Info },
  success: { bar: 'bg-muted text-foreground', icon: CheckCircle2 },
  warning: { bar: 'bg-muted text-foreground', icon: AlertTriangle },
  danger: { bar: 'bg-muted text-foreground', icon: ErrorCircle },
};

/** Where the shell shows the bars; null until it is on the page, and undefined with no shell around (then a bar stays in its place). */
const NoticeSlot = createContext<HTMLElement | null | undefined>(undefined);
export const NoticeSlotProvider = NoticeSlot.Provider;

/**
 * What a whole page has to say, as a bar over the app, from edge to edge: over the sidebar and the top bar, wherever in the page it is
 * written. A problem of one field or one card stays beside it (`Callout`).
 */
export function NoticeBar({
  tone,
  title,
  action,
  role,
  children,
}: {
  tone: NoticeTone;
  /** What it is about, in one sentence; `children` say the rest. */
  title: ReactNode;
  action?: ReactNode;
  role?: 'note' | 'status';
  children?: ReactNode;
}) {
  const slot = useContext(NoticeSlot);
  const { bar, icon: Icon } = TONES[tone];
  const shown = (
    <div
      data-slot="notice-bar"
      role={role ?? (tone === 'danger' ? 'alert' : undefined)}
      className={cn(
        'flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-(--size-page-gutter) py-2 text-sm',
        bar,
      )}
    >
      <Icon className="ml-2 size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 basis-56">
        <span className="font-medium">{title}</span>
        {children ? <> {children}</> : null}
      </p>
      {action ? <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
  if (slot === undefined) return shown;
  return slot ? createPortal(shown, slot) : null;
}
