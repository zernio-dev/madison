import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { X } from "@/components/ui/icons";
import { cn } from "@/libs/design-system";

// Two looks: colour means state, which is StatusPill's job, so under the new look the coloured variants are drawn as the
// outline label chip.
const LABEL_IN_NEW_LOOK = "look-v2:border look-v2:border-border look-v2:bg-transparent! look-v2:text-subtle-foreground!";

const badgeVariants = cva(
  "look-v2:h-6 look-v2:gap-1.5 look-v2:px-2 look-v2:has-[>svg:first-child]:pl-1.5 look-v2:py-0 look-v2:font-normal look-v2:text-sm look-v2:leading-4 look-v2:[&_svg]:size-4 look-v2:[&_svg]:shrink-0 inline-flex max-w-full items-center whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        neutral: "bg-muted text-muted-foreground look-v2:border look-v2:border-border look-v2:bg-transparent look-v2:text-subtle-foreground",
        outline: "border border-border text-foreground look-v2:text-subtle-foreground",
        // No coral-subtle token yet, so the dark pair stays explicit.
        soft: `bg-coral-muted/20 text-coral dark:bg-coral/20 dark:text-coral-muted ${LABEL_IN_NEW_LOOK}`,
        success: `bg-success-subtle text-success ${LABEL_IN_NEW_LOOK}`,
        // Blue, not coral: brand coral reads as an error on a status badge.
        info: `bg-info-subtle text-info ${LABEL_IN_NEW_LOOK}`,
        warning: `bg-warning-subtle text-warning ${LABEL_IN_NEW_LOOK}`,
        destructive: `bg-danger-subtle text-danger ${LABEL_IN_NEW_LOOK}`,
      },
      // A label the item lacks stays a chip, greyed, never struck through; a selected one is a pressed filter.
      state: {
        default: "",
        missing: "text-[hsl(var(--text-disabled))]!",
        selected: "border border-tooltip bg-tooltip! text-tooltip-foreground! look-v2:border-tooltip",
      },
      // Set when a button wraps the chip: the button's hover tints the chip.
      interactive: {
        false: "",
        true: "min-w-0 in-[button:hover]:border-foreground/40 in-[button:hover]:bg-card! in-[button:hover]:text-foreground! look-v2:in-[button:hover]:border-foreground/40 look-v2:in-[button:hover]:bg-card! look-v2:in-[button:hover]:text-foreground!",
      },
    },
    compoundVariants: [
      {
        state: "selected",
        interactive: true,
        className: "in-[button:hover]:border-tooltip in-[button:hover]:bg-tooltip/85! in-[button:hover]:text-tooltip-foreground! look-v2:in-[button:hover]:border-tooltip",
      },
    ],
    defaultVariants: {
      variant: "neutral",
      state: "default",
      interactive: false,
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {
  onRemove?: () => void;
  removeLabel?: string;
}

// A flex box cannot end its own text in an ellipsis, so the text gets a span that can when the chip is narrower than it.
// Adjacent text pieces (`Revision {n}`) share one span: as separate flex items they would lose the spaces between them.
function withTruncatingText(children: React.ReactNode): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let text = "";
  const flushText = () => {
    if (text.trim()) parts.push(<span key={`text-${parts.length}`} className="min-w-0 truncate">{text}</span>);
    text = "";
  };
  for (const child of React.Children.toArray(children)) {
    if (typeof child === "string" || typeof child === "number") {
      text += child;
      continue;
    }
    flushText();
    parts.push(child);
  }
  flushText();
  return parts;
}

function Badge({ className, variant, state, interactive, onRemove, removeLabel, children, ...props }: BadgeProps) {
  return (
    <div data-slot="badge" className={cn(badgeVariants({ variant, state, interactive }), onRemove && "gap-1.5 look-v2:pr-1.5", className)} {...props}>
      {withTruncatingText(children)}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel ?? "Remove"}
          className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

export { Badge, badgeVariants };
