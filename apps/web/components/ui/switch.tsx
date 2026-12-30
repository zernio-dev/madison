"use client"

import * as React from "react"
import { Switch as SwitchPrimitives } from "radix-ui"

import { cn } from "@/libs/utils/cn"

const TRACK =
  "group/switch look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 look-v2:focus-visible:data-[state=checked]:bg-subtle-foreground look-v2:h-4 look-v2:w-(--size-control-md) look-v2:data-[state=checked]:bg-foreground peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:data-[state=checked]:bg-control-on-disabled disabled:data-[state=unchecked]:bg-control-off-disabled data-[state=checked]:bg-primary data-[state=unchecked]:bg-control-off"
const THUMB =
  "look-v2:size-3 look-v2:bg-card look-v2:group-focus-visible/switch:data-[state=unchecked]:bg-foreground look-v2:shadow-none look-v2:data-[state=checked]:translate-x-[calc(var(--size-control-md)-1rem)] pointer-events-none block h-4 w-4 rounded-full bg-background shadow-sm ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0"

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitives.Root
    className={cn(
      TRACK,
      className
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className={cn(
        THUMB
      )}
    />
  </SwitchPrimitives.Root>
))
Switch.displayName = SwitchPrimitives.Root.displayName

/** A switch that is only drawn: for a menu row that is itself the control, and says its state to a screen reader. */
const SwitchMark = ({ on, className }: { on: boolean; className?: string }) => {
  const state = on ? "checked" : "unchecked"
  return (
    <span aria-hidden data-state={state} className={cn(TRACK, className)}>
      <span data-state={state} className={THUMB} />
    </span>
  )
}

export { Switch, SwitchMark }
