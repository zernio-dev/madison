'use client';

import { useState, type ReactElement } from 'react';
import { Tooltip } from '@/components/ui/tooltip';

/**
 * Explains why the wrapped control is disabled: a disabled button gets no hover or focus, so the reason sits on a focusable
 * wrapper. A tap opens it too (phones have no hover): on pointer up, since Radix closes the bubble on pointer down and some
 * browsers send a disabled button no click, and on the click, whose default is prevented so Radix's close-on-click skips it.
 */
export function DisabledReason({ reason, children }: { reason: string | null; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  if (!reason) return children;
  return (
    <Tooltip content={reason} delay={100} open={open} onOpenChange={setOpen}>
      <span tabIndex={0} title={reason} onPointerUp={() => setOpen(true)} onClick={(event) => { event.preventDefault(); setOpen(true); }} className="inline-flex rounded-md [&>*]:grow focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
        {children}
      </span>
    </Tooltip>
  );
}
