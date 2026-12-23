"use client"

import * as React from "react"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"
import { Check, ChevronRight, Circle } from "@/components/ui/icons"

import { cn } from "@/libs/utils/cn"
import { OptionWithDescription } from "./option-with-description"
import { usePortalContainer, usePortaledRef } from "./portal-container"
import { menuMotion, popupMotion } from "./motion"
import { dropStrayClicksOfOutsideTap, PRESS_CLICK_WINDOW_MS } from "./drop-stray-clicks-of-outside-tap"

const DropdownMenu = DropdownMenuPrimitive.Root

// Workaround: Radix toggles the menu on pointerdown (and Enter/Space, whose click it prevents) only, so a click with no
// press before it, which is how TalkBack, Voice Access and Switch Access activate, never opened any menu. Such a click
// replays the pointerdown. Suppressing the replay checks both a recent pointerup on this trigger (Safari trackpad
// tap-to-click fires click within ~9ms, before React commits data-state) and the expected data-state (a slow
// main-thread click >1s after pointerdown/pointerup has already committed data-state).
const DropdownMenuTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Trigger>
>(({ onPointerDown, onPointerUp, onPointerCancel, onClick, ...props }, ref) => {
  const expectedStateAfterPress = React.useRef<string | null>(null)
  const releasedAt = React.useRef<number | null>(null)
  const replaying = React.useRef(false)
  return (
    <DropdownMenuPrimitive.Trigger
      {...props}
      ref={ref}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        const radixToggles = event.button === 0 && !event.ctrlKey && !event.defaultPrevented
        if (radixToggles && !replaying.current) {
          expectedStateAfterPress.current = event.currentTarget.getAttribute("data-state") === "open" ? "closed" : "open"
          releasedAt.current = null
        }
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event)
        if (expectedStateAfterPress.current !== null && event.button === 0) {
          releasedAt.current = Date.now()
        }
      }}
      onPointerCancel={(event) => {
        onPointerCancel?.(event)
        expectedStateAfterPress.current = null
        releasedAt.current = null
      }}
      onClick={(event) => {
        onClick?.(event)
        const expected = expectedStateAfterPress.current
        const released = releasedAt.current
        expectedStateAfterPress.current = null
        releasedAt.current = null
        const uncommittedTap = released !== null && Date.now() - released < PRESS_CLICK_WINDOW_MS
        const committedToggle = expected !== null && event.currentTarget.getAttribute("data-state") === expected
        if (uncommittedTap || committedToggle || event.ctrlKey) return
        replaying.current = true
        try {
          event.currentTarget.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
        } finally {
          replaying.current = false
        }
      }}
    />
  )
})
DropdownMenuTrigger.displayName = DropdownMenuPrimitive.Trigger.displayName

const DropdownMenuGroup = DropdownMenuPrimitive.Group

const DropdownMenuPortal = (props: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Portal>) => (
  <DropdownMenuPrimitive.Portal container={usePortalContainer()} {...props} />
)

const DropdownMenuSub = DropdownMenuPrimitive.Sub

const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean
  }
>(({ className, inset, children, ...props }, ref) => (
  <DropdownMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      "look-v2:min-h-(--size-control-md) look-v2:px-1.5 look-v2:py-1 flex cursor-default gap-2 select-none items-center rounded-sm px-2 py-1.5 text-sm outline-hidden focus:bg-accent data-[state=open]:bg-accent [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
      inset && "pl-8",
      className
    )}
    {...props}
  >
    {children}
    <ChevronRight className="ml-auto" />
  </DropdownMenuPrimitive.SubTrigger>
))
DropdownMenuSubTrigger.displayName =
  DropdownMenuPrimitive.SubTrigger.displayName

const DropdownMenuSubContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.SubContent
    ref={usePortaledRef(ref)}
    className={cn(
      "look-v2:shadow-(--shadow-md) z-50 min-w-32 overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg origin-(--radix-dropdown-menu-content-transform-origin)",
      popupMotion,
      className
    )}
    {...props}
  />
))
DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName

const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, onPointerDownOutside, ...props }, ref) => (
  <DropdownMenuPortal>
    <DropdownMenuPrimitive.Content
      ref={usePortaledRef(ref)}
      sideOffset={sideOffset}
      onPointerDownOutside={dropStrayClicksOfOutsideTap(onPointerDownOutside)}
      className={cn(
        "look-v2:shadow-(--shadow-md) z-50 min-w-32 overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md origin-(--radix-dropdown-menu-content-transform-origin)",
        menuMotion,
        className
      )}
      {...props}
    />
  </DropdownMenuPortal>
))
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName

const DropdownMenuItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean
    variant?: "default" | "destructive"
  }
>(({ className, inset, variant = "default", ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(
      "look-v2:min-h-(--size-control-md) look-v2:px-1.5 look-v2:py-1 relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden transition-colors focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0",
      variant === "destructive" && "text-danger focus:bg-danger-subtle focus:text-danger",
      inset && "pl-8",
      className
    )}
    {...props}
  />
))
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName

const DropdownMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>
>(({ className, children, checked, ...props }, ref) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(
      "look-v2:min-h-(--size-control-md) look-v2:py-1 relative flex cursor-default select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-sm outline-hidden transition-colors focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
      className
    )}
    checked={checked}
    {...props}
  >
    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="h-4 w-4" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
))
DropdownMenuCheckboxItem.displayName =
  DropdownMenuPrimitive.CheckboxItem.displayName

const DropdownMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem> & {
    /** A line under the option, for what picking it means. */
    description?: React.ReactNode
  }
>(({ className, children, description, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      "look-v2:min-h-(--size-control-md) look-v2:py-1 relative flex cursor-default select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-sm outline-hidden transition-colors focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
      className
    )}
    {...props}
  >
    <span className={cn("absolute left-2 flex h-3.5 w-3.5 items-center justify-center", description && "top-2")}>
      <DropdownMenuPrimitive.ItemIndicator>
        <Circle fill="currentColor" className="h-2 w-2" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {description ? <OptionWithDescription description={description}>{children}</OptionWithDescription> : children}
  </DropdownMenuPrimitive.RadioItem>
))
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName

const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn(
      "look-v2:px-1.5 look-v2:text-sm look-v2:font-medium look-v2:text-muted-foreground px-2 py-1.5 text-sm font-semibold",
      inset && "pl-8",
      className
    )}
    {...props}
  />
))
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName

const DropdownMenuSeparator = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-border", className)}
    {...props}
  />
))
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName

const DropdownMenuShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span
      className={cn("ml-auto text-xs tracking-widest opacity-60", className)}
      {...props}
    />
  )
}
DropdownMenuShortcut.displayName = "DropdownMenuShortcut"

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
}
