import type { ReactNode } from 'react';

/** The status dot of a page that needs a person, on the corner of an avatar or an icon: larger than beside a word, with a ring so that it stands out. */
export function CornerBadge({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span
      id={id}
      className="absolute -top-0.5 -right-0.5 flex **:data-[slot=status-dot]:size-2 **:data-[slot=status-dot]:rounded-full **:data-[slot=status-dot]:ring-2 **:data-[slot=status-dot]:ring-sidebar"
    >
      {children}
    </span>
  );
}
