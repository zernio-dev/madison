import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/libs/design-system";

const statusDotVariants = cva("inline-block size-1.5 shrink-0 rounded-full look-v2:size-1 look-v2:rounded-none", {
  variants: {
    tone: {
      success: "bg-muted-foreground",
      warning: "bg-foreground",
      danger: "bg-foreground",
      neutral: "bg-muted-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

type StatusDotProps = Omit<ComponentProps<"span">, "children"> & VariantProps<typeof statusDotVariants>;

/** Decorative unless given an `aria-label`: the text beside it carries the status. */
function StatusDot({ tone, className, ...props }: StatusDotProps) {
  return (
    <span
      data-slot="status-dot"
      aria-hidden={props["aria-label"] ? undefined : true}
      role={props["aria-label"] ? "img" : undefined}
      className={cn(statusDotVariants({ tone }), className)}
      {...props}
    />
  );
}

export { StatusDot };
