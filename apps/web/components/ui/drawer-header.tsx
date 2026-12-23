"use client";

import type { ComponentType, ReactNode } from "react";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PlatformTile } from "@/libs/platform-icons";
import { cn } from "@/libs/design-system";

/** A drawer's icon framed like an item's picture, so a form or a tool drawer opens with the same tile a detail does. */
export function DrawerIconTile({ icon }: { icon: ComponentType<{ className?: string }> }) {
  return <PlatformTile platform="" glyph={icon} size="xl" />;
}

/**
 * THE drawer header, top to bottom: the picture, the title with its state, the description, chips, the actions, and the tabs
 * standing on the rule that closes it. `tools` (icon actions, a "More actions" menu) sit at the top right, beside the close tile.
 */
export interface DrawerHeaderProps {
  picture?: ReactNode;
  title: ReactNode;
  status?: ReactNode;
  /** Without one, screen readers still get a description, as Radix asks. */
  description?: ReactNode;
  chips?: ReactNode;
  actions?: ReactNode;
  tools?: ReactNode;
  tabs?: ReactNode;
  /** A drawer step's header: plain heading tags, since the drawer's own Radix title and description already label the dialog. */
  inStep?: boolean;
  /**
   * `screen-reader` hands the description's height to the fields on a short screen (under 560px tall: a phone on its side or
   * with the keyboard up, a zoomed laptop) and leaves it to screen readers there. Only for a description nothing depends on:
   * never a price, a charge or a warning, which must stay visible.
   */
  shortScreenDescription?: 'show' | 'screen-reader';
  /** Centres the title, description and tabs on the drawer's width, as the composer does while its tabs switch Edit and Preview. */
  centered?: boolean;
}

export function DrawerHeader({ picture, title, status, description, chips, actions, tools, tabs, inStep, shortScreenDescription = 'show', centered = false }: DrawerHeaderProps) {
  const Title = inStep ? "h2" : SheetTitle;
  const Description = inStep ? "p" : SheetDescription;
  return (
    <div className={cn("min-w-0 shrink-0 border-b border-border px-(--sheet-gutter) pt-(--sheet-padding)", !tabs && "pb-(--sheet-padding)")}>
      <div className={cn("flex min-w-0 items-start gap-2 pr-(--sheet-close-room)", centered && "pl-(--sheet-close-room) text-center [&_[data-title-row]]:justify-center")}>
        <div className="min-w-0 flex-1">
          {picture && <div data-drawer-picture className="mb-3 flex short:hidden">{picture}</div>}
          <div data-title-row className="flex min-h-(--size-control-sm) min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Title className={cn("min-w-0 max-w-full break-words wrap-anywhere", inStep && "look-v2:type-heading-16 type-section-title")}>{title}</Title>
            {status}
          </div>
        </div>
        {tools && <div className="-mt-0.5 flex shrink-0 items-center gap-1">{tools}</div>}
      </div>
      {description ? (
        <Description className={cn("mt-1 min-w-0 break-words wrap-anywhere look-v2:type-body-14 look-v2:text-muted-foreground", inStep && "type-caption", centered && "text-center", shortScreenDescription === 'screen-reader' && "short:sr-only")}>{description}</Description>
      ) : (
        !inStep && <SheetDescription className="sr-only">Details</SheetDescription>
      )}
      {chips && <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1">{chips}</div>}
      {actions && <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      {/* On phones a tab's own actions (a date range) sit above the tabs, so the tabs keep the full width. */}
      {/* Above the body: the picked tab's mark hangs 2px under the rule, and a tinted body (the composer's preview) would cover half of it. */}
      {tabs && <div className={cn("relative z-10 mt-3 -mb-px flex min-w-0 items-end gap-3 max-sm:flex-col-reverse max-sm:gap-2 max-sm:[&>*]:max-w-full", centered ? "justify-center max-sm:items-center" : "justify-between max-sm:items-start")}>{tabs}</div>}
    </div>
  );
}
