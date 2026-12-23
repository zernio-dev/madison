"use client"

import * as React from "react"
import { X } from "@/components/ui/icons"
import { Button } from "./button"
import { cn } from "@/libs/utils/cn"

/** The X every overlay closes with: the drawer's tile, the dialog's corner, a header that draws its own close (a confirm, a back step). */
const CloseButton = React.forwardRef<HTMLButtonElement, Omit<React.ComponentPropsWithoutRef<typeof Button>, "children" | "size">>(
  ({ className, variant = "outline", ...props }, ref) => (
    <Button
      ref={ref}
      type="button"
      variant={variant}
      size="icon-sm"
      aria-label="Close"
      // `after:-inset-1.5` widens the hit area past the tile: a 16px X drew rage clicks from near misses.
      className={cn("relative shrink-0 text-muted-foreground hover:text-foreground after:absolute after:-inset-1.5 after:content-['']", className)}
      {...props}
    >
      <X className="size-4" />
    </Button>
  )
)
CloseButton.displayName = "CloseButton"

export { CloseButton }
