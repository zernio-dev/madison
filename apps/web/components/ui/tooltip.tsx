"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/libs/utils/cn"
import { usePortalContainer, usePortaledRef } from "./portal-container"
import { popupMotion } from "./motion"

interface TooltipProps {
  content: React.ReactNode
  children: React.ReactElement
  side?: "top" | "right" | "bottom" | "left"
  align?: "start" | "center" | "end"
  delay?: number
  /** Classes for the bubble, merged over the default `max-w-[200px]` (pass `max-w-none` or a wider `max-w-*` for long copy). */
  className?: string
  /** Replaces the screen-reader copy Radix renders of `content`; required for media, which that copy would load and play a second time. */
  ariaLabel?: string
  /** Controls the bubble, for a hint that also opens on a click; left out, it follows hover and focus. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/** Hover hint on `children`; never opens while `content` is empty. */
function Tooltip({ content, children, side = "top", align, delay = 500, className, ariaLabel, open, onOpenChange }: TooltipProps) {
  // Same tree with or without content, so a trigger whose hint comes and goes (the collapsing sidebar) keeps its focus.
  return (
    <TooltipPrimitive.Provider delayDuration={delay}>
      <TooltipPrimitive.Root open={content ? open : false} onOpenChange={onOpenChange}>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal container={usePortalContainer()}>
          <TooltipPrimitive.Content
            ref={usePortaledRef(null)}
            side={side}
            align={align}
            sideOffset={4}
            aria-label={ariaLabel}
            className={cn(
              "look-v2:rounded-none look-v2:px-1.5 look-v2:py-0.5 look-v2:shadow-(--shadow-sm) z-50 max-w-[200px] overflow-hidden rounded-md bg-tooltip px-3 py-1.5 text-xs text-tooltip-foreground origin-(--radix-tooltip-content-transform-origin)",
              popupMotion,
              className
            )}
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  )
}

export { Tooltip, type TooltipProps }
