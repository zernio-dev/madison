import * as React from "react";
import { cn } from "@/libs/design-system";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        data-slot="input"
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-sm text-foreground look-v2:h-(--size-control-md) look-v2:focus-visible:border-ring look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 look-v2:disabled:opacity-100 look-v2:disabled:bg-muted look-v2:disabled:border-[hsl(var(--border-subtle))] look-v2:disabled:text-[hsl(var(--text-disabled))] look-v2:aria-invalid:border-foreground look-v2:aria-invalid:inset-ring look-v2:aria-invalid:inset-ring-foreground",
          "placeholder:text-muted-foreground look-v2:placeholder:text-[hsl(var(--text-placeholder))]",
          "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          "disabled:cursor-not-allowed disabled:opacity-50",
          "file:border-0 file:bg-transparent file:text-sm file:font-medium",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
