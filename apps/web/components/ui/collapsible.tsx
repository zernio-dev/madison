"use client"

import type { ComponentProps } from "react"
import { Collapsible as CollapsiblePrimitive } from "radix-ui"

import { cn } from "@/libs/utils/cn"
import { collapseMotion } from "./motion"

const Collapsible = CollapsiblePrimitive.Root

const CollapsibleTrigger = CollapsiblePrimitive.CollapsibleTrigger

function CollapsibleContent({ className, ...props }: ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent>) {
  return <CollapsiblePrimitive.CollapsibleContent className={cn(collapseMotion, className)} {...props} />
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
