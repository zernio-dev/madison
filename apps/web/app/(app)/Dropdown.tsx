'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { revealMotion } from '@/components/ui/motion';

/** A section that opens on its icon and title; what is inside is only mounted, and so only loaded, once it is open. */
export function Dropdown({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={title} className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          {title}
        </span>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open ? <div className={`px-4 pb-4 ${revealMotion}`}>{children}</div> : null}
    </section>
  );
}
