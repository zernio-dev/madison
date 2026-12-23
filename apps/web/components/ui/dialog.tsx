"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/libs/utils/cn"
import { usePortalContainer, usePortaledRef } from "./portal-container"
import { overlayMotion, panelMotion } from "./motion"
import { CloseButton } from "./close-button"
import { focusContentOnOpen } from "./focus-on-open"
import { DismissLockProvider, guardDismiss, useDismissLockRegistry } from "./dismiss-lock"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = (props: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Portal>) => (
  <DialogPrimitive.Portal container={usePortalContainer()} {...props} />
)

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={usePortaledRef(ref)}
    className={cn(
      "look-v2:bg-[hsl(var(--overlay-scrim))] look-v2:backdrop-blur-none fixed inset-0 z-50 bg-black/50 backdrop-blur-xs",
      overlayMotion,
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

const DIALOG_SIZES = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
} as const

interface DialogContentProps extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  size?: keyof typeof DIALOG_SIZES
  /** False ignores Escape and outside clicks, for a choice the user must make with the dialog's own buttons. */
  dismissible?: boolean
  overlayClassName?: string
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, overlayClassName, size = "md", dismissible = true, children, onEscapeKeyDown, onInteractOutside, onOpenAutoFocus, ...props }, ref) => {
  const dismissLock = useDismissLockRegistry()
  const blocked = !dismissible || dismissLock.locked
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        ref={usePortaledRef(ref)}
        className={cn(
          // Padding and gap are variables the look sets, so a caller's `p-0` / `gap-0` clears both looks (as in `Sheet`).
          // Centered by inset-0 + m-auto + h-fit, never translate-*: Tailwind 4 emits the `translate` property, which Chrome < 104 ignores, and
          // Android phones on Chrome 101 got the dialog's top-left corner at the screen center, cut off. max-h + scroll keep a tall form reachable.
          "[--dialog-padding:--spacing(6)] [--dialog-gap:--spacing(4)] look-v2:[--dialog-padding:--spacing(3)] look-v2:[--dialog-gap:--spacing(3)] look-v2:bg-popover look-v2:shadow-(--shadow-lg) look-v2:max-sm:w-[calc(100%-1.5rem)] fixed inset-0 m-auto z-50 grid h-fit max-h-[calc(100%-1.5rem)] w-full overflow-y-auto gap-(--dialog-gap) outline-none border border-border bg-background p-(--dialog-padding) shadow-lg font-sans sm:rounded-lg",
          panelMotion,
          "data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2 data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          DIALOG_SIZES[size],
          className
        )}
        onEscapeKeyDown={guardDismiss(blocked, onEscapeKeyDown)}
        onInteractOutside={guardDismiss(blocked, onInteractOutside)}
        onOpenAutoFocus={focusContentOnOpen({ handler: onOpenAutoFocus, textField: true })}
        {...props}
      >
        <DismissLockProvider lock={dismissLock}>{children}</DismissLockProvider>
        <DialogPrimitive.Close asChild>
          {/* Ghost and offset so the X sits where the bare icon did (16px in), with the tile only on hover. */}
          <CloseButton variant="ghost" disabled={dismissLock.locked} className="absolute right-2 top-2 look-v2:right-2.5 look-v2:top-2.5" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
})
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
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
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "look-v2:type-heading-16 type-section-title leading-none tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("type-caption", className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
