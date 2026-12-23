'use client';

import { Button } from '@/components/ui/button';
import { ChevronLeft } from "@/components/ui/icons";
import { useDismissLocked } from '@/components/ui/dismiss-lock';

/** The chevron left of a drawer's title that returns to the previous step; off while the drawer is locked (a payment in flight). */
export function SheetBackButton({ onClick }: { onClick: () => void }) {
  const locked = useDismissLocked();
  return (
    <Button type="button" variant="ghost" size="icon-xs" onClick={onClick} disabled={locked} aria-label="Back" className="-ml-1 shrink-0 text-muted-foreground hover:text-foreground">
      <ChevronLeft className="size-4" />
    </Button>
  );
}
