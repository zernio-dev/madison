import type { ReactNode } from "react";
import { cn } from "@/libs/design-system";

type SectionHeading = "bar" | "above";

interface SectionProps {
  /** Text becomes the section's `h2`; anything else keeps the heading's type but no `h2`, so it can carry its own heading and controls. */
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** `bar` (a list, grid or table of items) heads the panel with a grey bar; `above` (a group of settings) puts the title over it. */
  heading?: SectionHeading;
  id?: string;
  className?: string;
}

const SECTION_CLASS: Record<SectionHeading, string> = {
  // A table's own header row tops the panel, so the panel's bar stays only for screen readers, unless it holds actions or tabs.
  bar: "look-v2:border look-v2:border-border look-v2:bg-card look-v2:[&:has([data-slot=data-table])>[data-slot=section-bar]:not(:has([data-slot=section-actions],[data-slot=section-tabs]))]:sr-only",
  // A section that follows another starts further down, so each title reads with its own block, not the one above.
  above: "look-v2:flex look-v2:flex-col look-v2:gap-2 look-v2:[[data-slot=section]+&]:mt-4",
};

const BAR_CLASS: Record<SectionHeading, string> = {
  bar: "look-v2:h-(--size-control-md) look-v2:border-b look-v2:border-border look-v2:bg-muted look-v2:px-2",
  above: "look-v2:min-h-(--size-control-md)",
};

const BODY_CLASS: Record<SectionHeading, string> = {
  bar: "look-v2:p-2",
  above: "look-v2:border look-v2:border-border look-v2:bg-card look-v2:p-2",
};

// A card that is the panel's whole content would draw a second border inside it: the panel takes its place.
const CARD_IS_THE_PANEL =
  "look-v2:has-[>[data-slot=card]:only-child]:p-0 look-v2:[&>[data-slot=card]:only-child]:rounded-none look-v2:[&>[data-slot=card]:only-child]:border-0";

function SectionTitle({ title, heading }: { title: ReactNode; heading: SectionHeading }) {
  const Tag = typeof title === "string" ? "h2" : "div";
  if (heading === "above") return <Tag className="truncate type-section-title">{title}</Tag>;
  return (
    <>
      {/* Two looks: one heading per look, since a text role cannot be swapped by a variant. */}
      <Tag className="type-section-title look-v2:hidden">{title}</Tag>
      <Tag className="hidden truncate type-eyebrow look-v2:block">{title}</Tag>
    </>
  );
}

/**
 * A titled block inside a page: heading and description on the left, actions on the right, then the content. Under the
 * new look the content is a bordered panel (a table fills it edge to edge) headed by a grey bar or titled above it, by
 * `heading`; a bar shows no description, a title above keeps it under the title.
 */
export function Section({ title, description, actions, children, heading = "bar", id, className }: SectionProps) {
  return (
    <section id={id} data-slot="section" className={cn("min-w-0", SECTION_CLASS[heading], className)}>
      <div data-slot="section-bar" className={cn("flex flex-wrap items-start justify-between gap-3 look-v2:flex-nowrap look-v2:items-center", BAR_CLASS[heading])}>
        <div className="min-w-0 look-v2:flex-1">
          <SectionTitle title={title} heading={heading} />
          {description && <p className={cn("mt-0.5 type-caption", heading === "bar" && "look-v2:hidden")}>{description}</p>}
        </div>
        {actions && <div data-slot="section-actions" className="flex shrink-0 items-center gap-2 look-v2:gap-1">{actions}</div>}
      </div>
      <div data-slot="section-body" className={cn("mt-3 min-w-0 look-v2:mt-0 look-v2:has-data-[slot=data-table]:p-0", CARD_IS_THE_PANEL, BODY_CLASS[heading])}>
        {children}
      </div>
    </section>
  );
}
