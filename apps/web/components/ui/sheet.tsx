"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "radix-ui"
import { cva, type VariantProps } from "class-variance-authority"
import { CloseButton } from "./close-button"
import { focusContentOnOpen } from "./focus-on-open"
import { useReturnFocusOnClose } from "./return-focus-on-close"

import { cn } from "@/libs/utils/cn"
import { usePortalContainer, usePortaledRef } from "./portal-container"
import { overlayMotion, panelMotion } from "./motion"
import { DismissLockProvider, guardDismiss, useDismissLockRegistry } from "./dismiss-lock"
import { DrawerStepLayer, useDrawerStepHost } from "./drawer-step-host"

const Sheet = SheetPrimitive.Root

const SheetTrigger = SheetPrimitive.Trigger

const SheetClose = SheetPrimitive.Close

const SheetPortal = (props: React.ComponentPropsWithoutRef<typeof SheetPrimitive.Portal>) => (
  <SheetPrimitive.Portal container={usePortalContainer()} {...props} />
)

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    className={cn(
      // The new look leaves the page undimmed: the drawer stands apart by its border and shadow, as the sidebar does.
      // Inert while it fades out, so the first click after closing a drawer reaches the page instead of the leaving overlay.
      "look-v2:bg-transparent look-v2:backdrop-blur-none fixed inset-0 z-50 bg-black/40 data-[state=closed]:pointer-events-none",
      overlayMotion,
      className
    )}
    data-overlay-backdrop=""
    {...props}
    ref={usePortaledRef(ref)}
  />
))
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName

// Padding and gap are variables the look sets, so a caller's `p-0` / `gap-0` clears both looks: a plain
// `look-v2:p-3` here would survive the caller's `p-0` (`cn` keeps variant classes apart) and pad the sheet twice.
// A sheet that draws its own header, body and footer pads their sides with `--sheet-gutter`.
const sheetVariants = cva(
  `[--sheet-padding:--spacing(6)] [--sheet-gutter:--spacing(6)] [--sheet-gap:--spacing(4)] look-v2:[--sheet-padding:var(--size-page-gutter)] look-v2:[--sheet-gutter:var(--size-page-gutter)] look-v2:[--sheet-gap:var(--size-page-gutter)] [--sheet-close-room:calc(var(--sheet-gutter)+--spacing(9))] look-v2:bg-popover look-v2:shadow-(--shadow-lg) fixed z-50 min-w-0 gap-(--sheet-gap) overflow-x-hidden border-border bg-background px-(--sheet-gutter) py-(--sheet-padding) shadow-lg will-change-transform ${panelMotion}`,
  {
    variants: {
      side: {
        top: "inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top",
        bottom:
          "inset-x-0 bottom-0 border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom",
        left: "inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left",
        right:
          "inset-y-0 right-0 h-full w-full border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:w-3/4",
      },
    },
    defaultVariants: {
      side: "right",
    },
  }
)

const SHEET_SIZES = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-md",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-4xl",
  // A work drawer with a live preview beside it (Create post): two `lg` columns from `xl` up, one `lg` below.
  split: "[--sheet-split-width:calc(var(--container-2xl)*2)] sm:max-w-2xl xl:max-w-(--sheet-split-width)",
} as const

interface SheetContentProps
  extends React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  /** Override the backdrop classes. */
  overlayClassName?: string
  /** Dims the page behind it in the new look, for a drawer that takes over the screen to work in (Create post). */
  dimmed?: boolean
  /** Width of a left or right sheet; top and bottom sheets span the viewport. */
  size?: keyof typeof SHEET_SIZES
}

// Toasts stay clickable over a sheet.
const FLOATING_UI_OUTSIDE_SHEETS = `[data-sonner-toaster]`

const ignoreFloatingUi =
  <E extends Event>(handler?: (event: E) => void) =>
  (event: E) => {
    if (event.target instanceof Element && event.target.closest(FLOATING_UI_OUTSIDE_SHEETS)) event.preventDefault()
    else handler?.(event)
  }

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  SheetContentProps
>(({ side = "right", size = "md", className, overlayClassName, dimmed = false, children, onEscapeKeyDown, onInteractOutside, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const dismissLock = useDismissLockRegistry()
  const returnFocus = useReturnFocusOnClose(onCloseAutoFocus)
  const focusContent = focusContentOnOpen({ handler: onOpenAutoFocus, textField: false })
  const steps = useDrawerStepHost(dismissLock.register)
  const escape = (event: KeyboardEvent) => {
    if (steps.back(event)) event.preventDefault()
    else onEscapeKeyDown?.(event)
  }
  // The X with a step open that asks first (a form with unsaved edits): held until it agrees, then clicked again to close.
  const closeButton = React.useRef<HTMLButtonElement>(null)
  const closeAgreed = React.useRef(false)
  const askBeforeClosing = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (closeAgreed.current) { closeAgreed.current = false; return }
    const asking = steps.confirmClose()
    if (!asking) return
    event.preventDefault()
    void asking.then((ok) => {
      if (!ok) return
      closeAgreed.current = true
      closeButton.current?.click()
    })
  }
  return (
    <SheetPortal>
      <SheetOverlay data-dimmed={dimmed || undefined} className={overlayClassName} />
      <SheetPrimitive.Content
        ref={usePortaledRef(ref)}
        className={cn(sheetVariants({ side }), (side === "left" || side === "right") && SHEET_SIZES[size], "font-sans outline-none", className)}
        onEscapeKeyDown={guardDismiss(dismissLock.locked, escape)}
        // A step is work inside the drawer: only its Back, Escape or the X leave it.
        onInteractOutside={returnFocus.watchOutside(guardDismiss(dismissLock.locked || steps.active, ignoreFloatingUi(onInteractOutside)))}
        onOpenAutoFocus={(event) => {
          returnFocus.remember()
          focusContent(event)
        }}
        onCloseAutoFocus={returnFocus.restore}
        {...props}
      >
        <SheetPrimitive.Close asChild ref={closeButton} onClick={askBeforeClosing}>
          <CloseButton disabled={dismissLock.locked} className="absolute right-(--sheet-gutter) top-2.5 z-10" />
        </SheetPrimitive.Close>
        <DismissLockProvider lock={dismissLock}>
          {side === "right" ? <DrawerStepLayer state={steps}>{children}</DrawerStepLayer> : children}
        </DismissLockProvider>
      </SheetPrimitive.Content>
    </SheetPortal>
  )
})
SheetContent.displayName = SheetPrimitive.Content.displayName

const SheetHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex min-w-0 flex-col space-y-2 pr-8 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
SheetHeader.displayName = "SheetHeader"

const SheetFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2",
      className
    )}
    {...props}
  />
)
SheetFooter.displayName = "SheetFooter"

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    className={cn("min-w-0 break-words look-v2:type-heading-16 type-section-title", className)}
    {...props}
  />
))
SheetTitle.displayName = SheetPrimitive.Title.displayName

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    className={cn("min-w-0 break-words type-caption", className)}
    {...props}
  />
))
SheetDescription.displayName = SheetPrimitive.Description.displayName

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
