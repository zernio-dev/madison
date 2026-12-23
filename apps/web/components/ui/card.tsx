import * as React from "react";
import { cn } from "@/libs/design-system";

const CARD_VARIANTS = {
  default: "border-border bg-card look-v2:border-[hsl(var(--border-subtle))]",
  muted: "border-border bg-muted/40 look-v2:border-[hsl(var(--border-subtle))] look-v2:bg-muted",
  dashed: "border-dashed border-border bg-transparent",
} as const;

const CARD_PADDING = {
  none: "",
  sm: "p-3 look-v2:px-1.5 look-v2:py-2",
  md: "p-4 look-v2:p-2",
  lg: "p-6 look-v2:p-4",
} as const;

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: keyof typeof CARD_VARIANTS;
  /** Defaults to 'none' so CardHeader / CardContent keep their own padding. */
  padding?: keyof typeof CARD_PADDING;
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, variant = "default", padding = "none", ...props }, ref) => (
    <div
      ref={ref}
      data-slot="card"
      className={cn(
        "min-w-0 rounded-lg border",
        CARD_VARIANTS[variant],
        CARD_PADDING[padding],
        className
      )}
      {...props}
    />
  )
);
Card.displayName = "Card";

const CardHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex flex-col space-y-1.5 p-6 look-v2:p-4", className)}
    {...props}
  />
));
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("type-section-title", className)}
    {...props}
  />
));
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("type-caption", className)}
    {...props}
  />
));
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("p-6 pt-0", className)} {...props} />
));
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex items-center p-6 pt-0", className)}
    {...props}
  />
));
CardFooter.displayName = "CardFooter";

/** A card's own surface (white with the subtle border), for a floating piece that should read as one more card. */
const cardSurface = CARD_VARIANTS.default;

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent, cardSurface };
