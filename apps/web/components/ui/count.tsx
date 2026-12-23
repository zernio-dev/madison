import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/libs/design-system";

const countVariants = cva(
  "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums look-v2:h-auto look-v2:rounded-sm look-v2:py-0.5",
  {
    variants: {
      tone: {
        brand: "bg-coral-solid text-white look-v2:bg-brand-subtle look-v2:text-sm look-v2:font-normal look-v2:text-brand-text",
        neutral: "bg-muted text-muted-foreground look-v2:bg-secondary look-v2:text-sm look-v2:font-normal look-v2:text-subtle-foreground",
        // Today's page-title count is bare text, so the outline only exists under the new look.
        outline: "h-auto min-w-0 px-0 text-sm font-normal text-muted-foreground look-v2:border look-v2:border-border look-v2:px-1 look-v2:py-px look-v2:type-pixel-14 look-v2:text-subtle-foreground",
      },
    },
    defaultVariants: { tone: "neutral" },
  }
);

type CountProps = Omit<ComponentProps<"span">, "children"> & VariantProps<typeof countVariants> & {
  count: number;
};

function Count({ count, tone, className, ...props }: CountProps) {
  return (
    <span data-slot="count" className={cn(countVariants({ tone }), className)} {...props}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

export { Count };
