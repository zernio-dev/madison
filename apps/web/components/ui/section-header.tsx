"use client";

import type { ReactNode } from "react";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronUp } from "@/components/ui/icons";
import { cn } from "@/libs/design-system";

const SECTION_HEADER = "flex w-full h-(--size-control-md) items-center gap-4 border-b border-border bg-muted px-2 text-left type-eyebrow";

/** With `collapsible` it is the trigger of the enclosing shadcn `Collapsible`, so it must sit inside one. */
function SectionHeader({ children, collapsible, className }: { children: ReactNode; collapsible?: boolean; className?: string }) {
  if (!collapsible) return <div data-slot="section-header" className={cn(SECTION_HEADER, className)}>{children}</div>;
  return (
    <CollapsibleTrigger data-slot="section-header" className={cn(SECTION_HEADER, "group", className)}>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronUp className="size-3 shrink-0 transition-transform group-data-[state=closed]:rotate-180" />
    </CollapsibleTrigger>
  );
}

export { SectionHeader };
