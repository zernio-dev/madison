"use client"

import * as React from "react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"
import { Check, Minus } from "@/components/ui/icons"

import { cn } from "@/libs/utils/cn"

const CHECKBOX_CLASS =
  "group look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 look-v2:focus-visible:data-[state=unchecked]:bg-secondary look-v2:focus-visible:data-[state=checked]:border-subtle-foreground look-v2:focus-visible:data-[state=checked]:bg-subtle-foreground look-v2:size-3.5 peer h-4 w-4 shrink-0 rounded-sm border border-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground look-v2:rounded-xs look-v2:border-control-off look-v2:bg-card look-v2:data-[state=checked]:border-foreground look-v2:data-[state=checked]:bg-foreground look-v2:data-[state=checked]:text-background look-v2:data-[state=indeterminate]:border-foreground look-v2:data-[state=indeterminate]:bg-foreground look-v2:data-[state=indeterminate]:text-background"

function CheckboxIndicator() {
  return (
    // Always mounted and hidden with CSS while unchecked: unmounting goes through Radix Presence, which reads
    // getComputedStyle on every toggle.
    <CheckboxPrimitive.Indicator forceMount className="flex items-center justify-center text-current data-[state=unchecked]:invisible">
      <Check className="h-3 w-3 look-v2:size-2.5 group-data-[state=indeterminate]:hidden" strokeWidth={3} />
      <Minus className="hidden h-3 w-3 look-v2:size-2.5 group-data-[state=indeterminate]:block" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  )
}

/**
 * Inside a <form>, Radix adds a hidden native input and, on every change (also programmatic ones), dispatches a bubbling
 * "click" from it. The analytics tool's click capture handles each of those and reads computed styles up the tree, a forced style
 * recalc per box: one toggle was slow and "Select all" over many rows was much slower. The input only matters
 * for native form submission (name), required validation or a form attribute, so it is rendered only then.
 */
const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, name, required, form, checked, defaultChecked, onCheckedChange, disabled, value, ...props }, ref) => {
  if (name || required || form) {
    return (
      <CheckboxPrimitive.Root
        ref={ref}
        className={cn(CHECKBOX_CLASS, className)}
        {...{ name, required, form, checked, defaultChecked, onCheckedChange, disabled, value }}
        {...props}
      >
        <CheckboxIndicator />
      </CheckboxPrimitive.Root>
    )
  }
  return (
    <CheckboxPrimitive.unstable_Provider
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      value={value}
    >
      <CheckboxPrimitive.unstable_Trigger ref={ref} className={cn(CHECKBOX_CLASS, className)} {...props}>
        <CheckboxIndicator />
      </CheckboxPrimitive.unstable_Trigger>
    </CheckboxPrimitive.unstable_Provider>
  )
})
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
