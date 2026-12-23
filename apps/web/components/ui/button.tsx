import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/libs/design-system";
import { Spinner } from "./spinner";

// Icons are sized by the button through a zero-specificity `:where()` selector, so a caller's own `size-*` / `h-* w-*` on the icon still wins.
// Pressed: the button sinks a pixel and darkens while held, so a click shows it landed before any work starts (people clicked again
// and again when nothing seemed to happen). A disabled or busy button does not move.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors not-disabled:active:translate-y-px focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:not-aria-busy:cursor-not-allowed disabled:not-aria-busy:opacity-50 aria-busy:cursor-wait aria-busy:opacity-85 [:where(&)_svg]:size-4 [:where(&)_svg]:shrink-0 look-v2:gap-1.5 look-v2:font-normal look-v2:disabled:not-aria-busy:opacity-100 look-v2:disabled:not-aria-busy:text-[hsl(var(--text-disabled))]",
  {
    variants: {
      variant: {
        default: "bg-coral-solid text-white hover:bg-coral-text not-disabled:active:brightness-90 look-v2:bg-primary look-v2:text-primary-foreground look-v2:hover:bg-brand-hover look-v2:disabled:not-aria-busy:bg-[hsl(var(--fill-active))]",
        // Marketing only: the logo coral, below AA on purpose (one coral per surface). Product keeps `default`.
        brand: "bg-coral text-white hover:bg-coral-hover not-disabled:active:brightness-90",
        outline: "border border-input bg-card text-foreground hover:bg-muted not-disabled:active:bg-foreground/10 aria-pressed:border-foreground aria-pressed:bg-secondary look-v2:hover:bg-accent look-v2:disabled:not-aria-busy:border-[hsl(var(--border-subtle))]",
        ghost: "text-foreground hover:bg-muted not-disabled:active:bg-foreground/10 look-v2:hover:bg-accent",
        /** A remove or revoke action that should not shout: danger text, a danger tint on hover. */
        "ghost-danger": "text-danger hover:bg-danger-subtle hover:text-danger not-disabled:active:bg-danger-subtle look-v2:hover:bg-accent",
        link: "text-coral-text underline-offset-4 hover:underline not-disabled:active:opacity-70 look-v2:text-brand-text look-v2:hover:text-brand-hover look-v2:underline look-v2:underline-offset-2",
        destructive: "bg-danger-solid text-white hover:bg-danger-solid/90 not-disabled:active:brightness-90 look-v2:disabled:not-aria-busy:bg-[hsl(var(--fill-active))]",
      },
      size: {
        sm: "h-8 px-3 text-xs [:where(&)_svg]:size-3.5 look-v2:h-(--size-control-sm) look-v2:px-2 look-v2:text-sm look-v2:[:where(&)_svg]:size-4",
        md: "look-v2:h-(--size-control-md) look-v2:px-3 h-9 px-4 text-sm",
        lg: "h-10 px-5 text-sm look-v2:h-(--size-control-lg) look-v2:px-4",
        icon: "look-v2:size-(--size-control-md) h-9 w-9",
        "icon-lg": "look-v2:size-(--size-control-lg) h-10 w-10",
        "icon-sm": "look-v2:size-(--size-control-sm) look-v2:[:where(&)_svg]:size-4 h-8 w-8 [:where(&)_svg]:size-3.5",
        "icon-xs": "look-v2:size-(--size-control-sm) look-v2:[:where(&)_svg]:size-4 h-7 w-7 [:where(&)_svg]:size-3.5",
        /** Text link inside running copy: no box, inherits the surrounding text size. Pair with `variant="link"`. */
        inline: "h-auto p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** Render as child element (e.g. wrapping a Link) */
  asChild?: boolean;
  /** Shows a Spinner before the children and disables the button. With `asChild` it only disables: Slot takes exactly one child. */
  loading?: boolean;
}

// The size variant's `look-v2:h-*` outranks a caller's plain `h-auto` (variant utilities sort later), which clips multi-line buttons in v2.
const keepsAutoHeightInV2 = (className?: string) =>
  className?.split(/\s+/).includes("h-auto") ? "look-v2:h-auto" : undefined;

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot.Root : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size }), keepsAutoHeightInV2(className), className)}
        ref={ref}
        data-slot="button"
        data-variant={variant ?? "default"}
        data-size={size ?? "md"}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading && !asChild ? <><Spinner />{children}</> : children}
      </Comp>
    );
  }
);
Button.displayName = "Button";

/**
 * Two looks: callers size their buttons for the current look, while under the new look a row of controls
 * (the top row, a toolbar, a drawer's actions) is always medium. Put it on the row, not on each button.
 */
const mediumControlsInRow =
  "look-v2:[&_[data-size=sm]]:h-(--size-control-md) look-v2:[&_[data-size=sm]]:px-2 look-v2:[&_[data-size^=icon]]:size-(--size-control-md)";

export { Button, buttonVariants, mediumControlsInRow };
