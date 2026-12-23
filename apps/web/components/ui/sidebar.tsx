"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { Slot } from "radix-ui"
import { cva, type VariantProps } from "class-variance-authority"
import { ChevronLeft, Menu } from "@/components/ui/icons"

import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/libs/utils/cn"
import { useHasMore } from "@/components/ui/use-has-more"
import { QuietBoundary } from "@/components/ui/quiet-boundary"
import { WholeRowsAtRest } from "@/components/ui/use-whole-rows-at-rest"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { foldMotion } from "@/components/ui/motion"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip } from "@/components/ui/tooltip"

const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
const SIDEBAR_WIDTH_ICON = "3rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"
// Reads that start right after one another each end with a moment of nothing: the sidebar does not open for it.
const SIDEBAR_ROOM_FREE_MS = 300
const ABOVE_BELOW = ["above", "below"] as const

type SidebarContextProps = {
  state: "expanded" | "collapsed"
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
}

type SidebarControlsProps = Omit<SidebarContextProps, "openMobile">

const SidebarContext = React.createContext<SidebarContextProps | null>(null)
const SidebarControlsContext = React.createContext<SidebarControlsProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.")
  }

  return context
}

/** `useSidebar` without `openMobile`: a component that reads this does not render again each time the phone drawer
 *  opens or closes. The drawer's nav rows use it, so opening the drawer does not render the whole nav again. */
function useSidebarControls() {
  const context = React.useContext(SidebarControlsContext)
  if (!context) {
    throw new Error("useSidebarControls must be used within a SidebarProvider.")
  }

  return context
}

type SidebarRoom = { hold: () => () => void; set: (panel: boolean) => void }

const SidebarRoomContext = React.createContext<SidebarRoom | null>(null)

/**
 * Folds the desktop sidebar while a panel beside the page takes its room, and opens it again when the panel goes. The person's
 * toggle wins until the next panel. `null`: not known yet, and the sidebar stays as it is.
 */
function useSidebarRoomFor(panel: boolean | null) {
  const room = React.useContext(SidebarRoomContext)
  React.useLayoutEffect(() => room?.hold(), [room])
  React.useLayoutEffect(() => {
    if (panel) room?.set(true)
    if (panel !== false) return
    const free = setTimeout(() => room?.set(false), SIDEBAR_ROOM_FREE_MS)
    return () => clearTimeout(free)
  }, [room, panel])
}

const SidebarProvider = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    defaultOpen?: boolean
    open?: boolean
    onOpenChange?: (open: boolean) => void
  }
>(
  (
    {
      defaultOpen = true,
      open: openProp,
      onOpenChange: setOpenProp,
      className,
      style,
      children,
      ...props
    },
    ref
  ) => {
    const isMobile = useIsMobile()
    const [openMobile, setOpenMobile] = React.useState(false)

    // This is the internal state of the sidebar.
    // We use openProp and setOpenProp for control from outside the component.
    const [_open, _setOpen] = React.useState(defaultOpen)
    // Beside a panel (`useSidebarRoomFor`): folded by itself, or as the person set it since. Null with no panel.
    const [beside, setBeside] = React.useState<"folded" | "theirs" | null>(null)
    const [room] = React.useState<SidebarRoom>(() => {
      let holders = 0
      return {
        hold: () => {
          holders += 1
          return () => {
            holders -= 1
            // One panel can take the place of another in the same commit: then nothing moves.
            queueMicrotask(() => {
              if (holders === 0) setBeside(null)
            })
          }
        },
        set: (panel) => setBeside((now) => (panel ? (now ?? "folded") : null)),
      }
    })
    const open = (openProp ?? _open) && beside !== "folded"
    const setOpen = React.useCallback(
      (value: boolean | ((value: boolean) => boolean)) => {
        const openState = typeof value === "function" ? value(open) : value
        if (setOpenProp) {
          setOpenProp(openState)
        } else {
          _setOpen(openState)
        }
        setBeside((now) => now && "theirs")

        // This sets the cookie to keep the sidebar state.
        document.cookie = `${SIDEBAR_COOKIE_NAME}=${openState}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`
      },
      [setOpenProp, open]
    )

    // Helper to toggle the sidebar.
    const toggleSidebar = React.useCallback(() => {
      return isMobile
        ? setOpenMobile((open) => !open)
        : setOpen((open) => !open)
    }, [isMobile, setOpen, setOpenMobile])

    // Adds a keyboard shortcut to toggle the sidebar.
    React.useEffect(() => {
      const handleKeyDown = (event: KeyboardEvent) => {
        if (
          event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
          (event.metaKey || event.ctrlKey)
        ) {
          event.preventDefault()
          toggleSidebar()
        }
      }

      window.addEventListener("keydown", handleKeyDown)
      return () => window.removeEventListener("keydown", handleKeyDown)
    }, [toggleSidebar])

    // We add a state so that we can do data-state="expanded" or "collapsed".
    // This makes it easier to style the sidebar with Tailwind classes.
    const state = open ? "expanded" : "collapsed"

    const controls = React.useMemo<SidebarControlsProps>(
      () => ({
        state,
        open,
        setOpen,
        isMobile,
        setOpenMobile,
        toggleSidebar,
      }),
      [state, open, setOpen, isMobile, setOpenMobile, toggleSidebar]
    )
    const contextValue = React.useMemo<SidebarContextProps>(() => ({ ...controls, openMobile }), [controls, openMobile])

    return (
      <SidebarControlsContext.Provider value={controls}>
      <SidebarContext.Provider value={contextValue}>
      <SidebarRoomContext.Provider value={room}>
        <div
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH,
              "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
              ...style,
            } as React.CSSProperties
          }
          className={cn(
            "group/sidebar-wrapper flex min-h-svh w-full has-data-[variant=inset]:bg-sidebar",
            "look-v2:[--sidebar-width:var(--size-sidebar)]! look-v2:[--sidebar-width-icon:var(--size-sidebar-collapsed)]!",
            className
          )}
          ref={ref}
          {...props}
        >
          {children}
        </div>
      </SidebarRoomContext.Provider>
      </SidebarContext.Provider>
      </SidebarControlsContext.Provider>
    )
  }
)
SidebarProvider.displayName = "SidebarProvider"

/**
 * The phone drawer. Its nav (some 640 elements) is built once, on the first open, and kept: it renders through a portal
 * into one node that sits in the drawer while it is open and in a hidden, inert holder while it is closed. Building it
 * again on every open was most of the cost of the tap (slow on a phone and much slower at 4x CPU in dev). The sheet
 * itself (overlay, focus trap, Escape, scroll lock) still mounts per open; it is a handful of nodes.
 */
function MobileSidebarDrawer({
  side,
  open,
  onOpenChange,
  children,
  ...props
}: React.ComponentProps<"div"> & { side: "left" | "right"; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [nav] = React.useState(() => {
    const node = document.createElement("div")
    node.className = "flex h-full w-full flex-col look-v2:gap-(--size-page-gutter) look-v2:p-(--size-page-gutter)"
    return node
  })
  const [built, setBuilt] = React.useState(open)
  if (open && !built) setBuilt(true)
  const holder = React.useRef<HTMLDivElement | null>(null)
  const hold = React.useCallback((node: HTMLDivElement | null) => {
    holder.current = node
    if (node && !nav.isConnected) node.appendChild(nav)
  }, [nav])
  const slot = React.useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    node.appendChild(nav)
    return () => {
      holder.current?.appendChild(nav)
      // Focus left on a row stays there once the row is hidden (still connected, and React puts it back after the
      // commit), and the sheet only returns focus to the toggle once focus is lost: drop it after the commit, before then.
      queueMicrotask(() => {
        const focused = document.activeElement
        if (focused instanceof HTMLElement && holder.current?.contains(focused)) focused.blur()
      })
    }
  }, [nav])
  // The nav is a React child of this component, not of the sheet, so the sheet cannot tell from its React tree that a
  // tap or focus in the nav, or in a menu the nav opened (portaled outside it), is inside the drawer. Mark the events
  // that pass through the nav's React tree, as Radix does for its own, and keep the drawer open for those.
  const navEvent = React.useRef<Event | null>(null)
  const markNavEvent = (event: React.SyntheticEvent) => {
    navEvent.current = event.nativeEvent
  }
  const insideNav = (event: Event) => {
    const original = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent
    const inside = (original !== undefined && original === navEvent.current) || (event.target instanceof Node && nav.contains(event.target))
    if (inside) event.preventDefault()
  }

  return (
    <>
      <div ref={hold} hidden inert aria-hidden="true" data-sidebar-parked="" />
      {built && createPortal(<div className="contents" onPointerDownCapture={markNavEvent} onFocusCapture={markNavEvent}>{children}</div>, nav)}
      <Sheet open={open} onOpenChange={onOpenChange} {...props}>
        <SheetContent
          data-sidebar="sidebar"
          data-mobile="true"
          className="w-(--sidebar-width) bg-sidebar p-0 text-sidebar-foreground ease-out look-v2:bg-sidebar look-v2:p-0 [&>button]:hidden data-[state=closed]:duration-150 data-[state=open]:duration-200 look-v2:data-[state=open]:duration-enter look-v2:data-[state=open]:ease-enter look-v2:data-[state=closed]:duration-exit look-v2:data-[state=closed]:ease-exit"
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
          onInteractOutside={insideNav}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Sidebar</SheetTitle>
            <SheetDescription>Displays the mobile sidebar.</SheetDescription>
          </SheetHeader>
          <div ref={slot} className="contents" />
        </SheetContent>
      </Sheet>
    </>
  )
}

const Sidebar = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    side?: "left" | "right"
    variant?: "sidebar" | "floating" | "inset"
    collapsible?: "offcanvas" | "icon" | "none"
  }
>(
  (
    {
      side = "left",
      variant = "sidebar",
      collapsible = "offcanvas",
      className,
      children,
      ...props
    },
    ref
  ) => {
    const { isMobile, state, openMobile, setOpenMobile } = useSidebar()

    if (collapsible === "none") {
      return (
        <div
          className={cn(
            "flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground",
            className
          )}
          ref={ref}
          {...props}
        >
          {children}
        </div>
      )
    }

    if (isMobile) {
      return (
        <MobileSidebarDrawer side={side} open={openMobile} onOpenChange={setOpenMobile} {...props}>
          {children}
        </MobileSidebarDrawer>
      )
    }

    return (
      <div
        ref={ref}
        className="group peer hidden text-sidebar-foreground lg:block"
        data-state={state}
        data-collapsible={state === "collapsed" ? collapsible : ""}
        data-variant={variant}
        data-side={side}
      >
        {/* This is what handles the sidebar gap on desktop */}
        <div
          className={cn(
            "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear",
            foldMotion,
            "group-data-[collapsible=offcanvas]:w-0",
            "group-data-[side=right]:rotate-180",
            variant === "floating" || variant === "inset"
              ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]"
              : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)"
          )}
        />
        <div
          className={cn(
            "fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-linear lg:flex",
            foldMotion,
            side === "left"
              ? "left-0 group-data-[collapsible=offcanvas]:-left-(--sidebar-width)"
              : "right-0 group-data-[collapsible=offcanvas]:-right-(--sidebar-width)",
            // Adjust the padding for floating and inset variants.
            variant === "floating" || variant === "inset"
              ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
              : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
            className
          )}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            className="flex h-full w-full flex-col bg-sidebar look-v2:gap-(--size-page-gutter) look-v2:p-(--size-page-gutter) group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm"
          >
            {children}
          </div>
        </div>
      </div>
    )
  }
)
Sidebar.displayName = "Sidebar"

const SidebarTrigger = React.forwardRef<
  React.ElementRef<typeof Button>,
  React.ComponentProps<typeof Button>
>(({ className, onClick, ...props }, ref) => {
  const { toggleSidebar } = useSidebar()

  return (
    <Button
      ref={ref}
      data-sidebar="trigger"
      variant="ghost"
      size="icon"
      className={cn("h-7 w-7", className)}
      onClick={(event) => {
        onClick?.(event)
        toggleSidebar()
      }}
      {...props}
    >
      <Menu />
      <span className="sr-only">Toggle Sidebar</span>
    </Button>
  )
})
SidebarTrigger.displayName = "SidebarTrigger"

const SidebarRail = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button">
>(({ className, ...props }, ref) => {
  const { toggleSidebar } = useSidebar()

  return (
    <button
      ref={ref}
      data-sidebar="rail"
      aria-label="Toggle Sidebar"
      tabIndex={-1}
      onClick={toggleSidebar}
      title="Toggle Sidebar"
      className={cn(
        "absolute inset-y-0 z-20 hidden w-4 -translate-x-1/2 transition-all ease-linear after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] hover:after:bg-sidebar-border group-data-[side=left]:-right-4 group-data-[side=right]:left-0 lg:flex",
        "in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize",
        "[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize",
        "group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar",
        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",
        "[[data-side=right][data-collapsible=offcanvas]_&]:-left-2",
        className
      )}
      {...props}
    />
  )
})
SidebarRail.displayName = "SidebarRail"

const SidebarInset = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"main">
>(({ className, ...props }, ref) => {
  return (
    <main
      ref={ref}
      className={cn(
        "relative flex w-full flex-1 flex-col bg-background",
        "lg:peer-data-[variant=inset]:m-2 lg:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2 lg:peer-data-[variant=inset]:ml-0 lg:peer-data-[variant=inset]:rounded-lg lg:peer-data-[variant=inset]:shadow-sm",
        className
      )}
      {...props}
    />
  )
})
SidebarInset.displayName = "SidebarInset"

const SidebarInput = React.forwardRef<
  React.ElementRef<typeof Input>,
  React.ComponentProps<typeof Input>
>(({ className, ...props }, ref) => {
  return (
    <Input
      ref={ref}
      data-sidebar="input"
      className={cn(
        "h-8 w-full bg-background shadow-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        className
      )}
      {...props}
    />
  )
})
SidebarInput.displayName = "SidebarInput"

// Reaches the sidebar's edges through its padding, so a rule spans the full width and the content keeps its inset.
const SIDEBAR_BLEED = "look-v2:-mx-(--size-page-gutter) look-v2:px-(--size-page-gutter)"

const SidebarHeader = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="header"
      className={cn("flex flex-col gap-2 p-2 look-v2:-mt-(--size-page-gutter) look-v2:h-(--size-shell-bar) look-v2:shrink-0 look-v2:justify-center look-v2:border-b look-v2:border-sidebar-border look-v2:py-0", SIDEBAR_BLEED, className)}
      {...props}
    />
  )
})
SidebarHeader.displayName = "SidebarHeader"

/** A footer block set off by a rule across the whole sidebar, like the head's: the account row. */
const SidebarFooterSection = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="footer-section"
      className={cn("look-v2:border-t look-v2:border-sidebar-border look-v2:pt-(--size-page-gutter)", SIDEBAR_BLEED, className)}
      {...props}
    />
  )
})
SidebarFooterSection.displayName = "SidebarFooterSection"

const SidebarFooter = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2 look-v2:gap-3 look-v2:p-0", className)}
      {...props}
    />
  )
})
SidebarFooter.displayName = "SidebarFooter"

const SidebarContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, children, ...props }, ref) => {
  const contentRef = React.useRef<HTMLDivElement>(null)
  React.useImperativeHandle(ref, () => contentRef.current as HTMLDivElement)
  const { above: hasMoreAbove, below: hasMoreBelow } = useHasMore({ ref: contentRef, edges: ABOVE_BELOW })
  return (
    <>
    <div
      ref={contentRef}
      data-sidebar="content"
      data-more-above={hasMoreAbove || undefined}
      data-more-below={hasMoreBelow || undefined}
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto look-v2:gap-3 look-v2:[scrollbar-width:none] look-v2:[&::-webkit-scrollbar]:hidden group-data-[collapsible=icon]:overflow-hidden",
        // No scrollbar: a classic one (Windows, Linux, macOS "always show") coming and going changed the rows' width, which
        // fed a render loop (React #185). More past an edge (below at rest, above once scrolled): a hairline and a
        // soft inner shadow that fades out on that edge, not a fade over the rows, so a row on screen is never half hidden.
        "look-v2:border-y look-v2:border-transparent look-v2:data-more-above:border-t-sidebar-border look-v2:data-more-below:border-b-sidebar-border",
        "look-v2:[box-shadow:inset_0_var(--more-above,0px)_8px_-8px_rgb(0_0_0/0.10),inset_0_var(--more-below,0px)_8px_-8px_rgb(0_0_0/0.10)] look-v2:data-more-above:[--more-above:8px] look-v2:data-more-below:[--more-below:-8px]",
        className
      )}
      {...props}
    >
      {children}
    </div>
    {/* The whole-rows trim (it sets the box's bottom margin, no DOM of its own): if it ever throws, no trim, never no page.
        A sibling after the box, not a child: React sets the box's ref only after its children's layout effects ran. */}
    <QuietBoundary name="sidebar-trim">
      <WholeRowsAtRest boxRef={contentRef} />
    </QuietBoundary>
    </>
  )
})
SidebarContent.displayName = "SidebarContent"

const SidebarGroup = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col p-2 look-v2:gap-0.5 look-v2:p-0", className)}
      {...props}
    />
  )
})
SidebarGroup.displayName = "SidebarGroup"

/** Drilling into a list slides it left and going back slides it right; `custom` is 1 going in, -1 going back. */
const DRILL_SLIDE = {
  enter: (direction: number) => ({ x: 16 * direction, opacity: 0 }),
  // Omit pointerEvents on center: inline `pointer-events: auto` overrides Radix DismissableLayer's `body { pointer-events: none }`.
  center: { x: 0, opacity: 1 },
  exit: (direction: number) => ({ x: -16 * direction, opacity: 0, pointerEvents: "none" as const }),
}
const DRILL_SLIDE_TRANSITION = { duration: 0.1, ease: "easeOut" } as const

const SidebarGroupLabel = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & { asChild?: boolean }
>(({ className, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot.Root : "div"

  return (
    <Comp
      ref={ref}
      data-sidebar="group-label"
      className={cn(
        "flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 outline-hidden ring-sidebar-ring transition-[margin,opacity] duration-200 ease-linear focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
        "look-v2:h-(--size-control-md) look-v2:w-full look-v2:rounded-none look-v2:type-pixel-12 look-v2:text-muted-foreground",
        "group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0",
        foldMotion,
        className
      )}
      {...props}
    />
  )
})
SidebarGroupLabel.displayName = "SidebarGroupLabel"

/** The sidebar's scroll box reaches up to the head's rule (cancelling the shell's gutter between them) so the first row can
 *  own that strip; the first row of each list takes it back as its top padding (SIDEBAR_FIRST_ROW_REACH), so nothing moves. */
const SIDEBAR_NAV_UNDER_HEAD = "look-v2:-mt-(--size-page-gutter) look-v2:data-more-above:border-t-transparent"
const SIDEBAR_FIRST_ROW_REACH = "look-v2:pt-(--size-page-gutter)"
/** SIDEBAR_FIRST_ROW_REACH for a SidebarGroupBack: its click area runs up to the head's rule. People aim just above the
 *  small label, and that strip used to swallow the click (people aiming for "Back from Inbox" missed it
 *  there, then hit). */
const SIDEBAR_BACK_ROW_REACH = `${SIDEBAR_FIRST_ROW_REACH} look-v2:h-[calc(var(--size-control-md)+var(--size-page-gutter))]`

/** A group label that leads back out of a drilled-in list: chevron left, then the list's name. Stays visible as the
 *  bare chevron when the sidebar collapses, so the way back is never lost. */
const SidebarGroupBack = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button">
>(({ className, children, ...props }, ref) => (
  <SidebarGroupLabel
    asChild
    className={cn(
      "look-v2:gap-2 look-v2:transition-colors look-v2:hover:text-foreground look-v2:focus-visible:ring-0 look-v2:focus-visible:text-foreground group-data-[collapsible=icon]:mt-0 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:opacity-100",
      className
    )}
  >
    <button ref={ref} type="button" data-sidebar="group-back" {...props}>
      <ChevronLeft aria-hidden />
      <span className="truncate group-data-[collapsible=icon]:hidden">{children}</span>
    </button>
  </SidebarGroupLabel>
))
SidebarGroupBack.displayName = "SidebarGroupBack"

const SidebarGroupAction = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & { asChild?: boolean }
>(({ className, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      ref={ref}
      data-sidebar="group-action"
      className={cn(
        "absolute right-3 top-3.5 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground outline-hidden ring-sidebar-ring transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 lg:after:hidden",
        "group-data-[collapsible=icon]:hidden",
        className
      )}
      {...props}
    />
  )
})
SidebarGroupAction.displayName = "SidebarGroupAction"

const SidebarGroupContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    data-sidebar="group-content"
    className={cn("w-full text-sm", className)}
    {...props}
  />
))
SidebarGroupContent.displayName = "SidebarGroupContent"

const SidebarMenu = React.forwardRef<
  HTMLUListElement,
  React.ComponentProps<"ul">
>(({ className, ...props }, ref) => (
  <ul
    ref={ref}
    data-sidebar="menu"
    className={cn("flex w-full min-w-0 flex-col gap-1 look-v2:gap-0.5", className)}
    {...props}
  />
))
SidebarMenu.displayName = "SidebarMenu"

const SidebarMenuItem = React.forwardRef<
  HTMLLIElement,
  React.ComponentProps<"li">
>(({ className, ...props }, ref) => (
  <li
    ref={ref}
    data-sidebar="menu-item"
    className={cn("group/menu-item relative", className)}
    {...props}
  />
))
SidebarMenuItem.displayName = "SidebarMenuItem"

const sidebarMenuButtonVariants = cva(
  "look-v2:in-data-[mobile=true]:h-(--size-row) look-v2:in-data-[mobile=true]:type-body-14 look-v2:in-data-[mobile=true]:[&>svg]:size-(--size-icon-lg) look-v2:rounded-(--radius-item) look-v2:text-sidebar-foreground look-v2:hover:bg-accent look-v2:active:bg-accent look-v2:focus-visible:ring-0 look-v2:focus-visible:bg-accent look-v2:data-[active=true]:bg-sidebar-accent look-v2:data-[active=true]:font-normal look-v2:transition-colors peer/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm outline-hidden ring-sidebar-ring transition-[width,height,padding] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[state=open]:hover:bg-sidebar-accent data-[state=open]:hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        outline:
          "bg-background shadow-[0_0_0_1px_hsl(var(--sidebar-border))] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:shadow-[0_0_0_1px_hsl(var(--sidebar-accent))]",
      },
      size: {
        default: "h-8 text-sm look-v2:px-2 look-v2:type-body-14",
        sm: "h-7 text-xs look-v2:type-body-14",
        lg: "h-12 text-sm group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const SidebarMenuButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & {
    asChild?: boolean
    isActive?: boolean
    tooltip?: string
  } & VariantProps<typeof sidebarMenuButtonVariants>
>(
  (
    {
      asChild = false,
      isActive = false,
      variant = "default",
      size = "default",
      tooltip,
      className,
      ...props
    },
    ref
  ) => {
    const Comp = asChild ? Slot.Root : "button"
    const { isMobile, state } = useSidebarControls()

    const button = (
      <Comp
        ref={ref}
        data-sidebar="menu-button"
        data-size={size}
        data-active={isActive}
        className={cn(sidebarMenuButtonVariants({ variant, size }), className)}
        {...props}
      />
    )

    // The mobile drawer never shows these hints (they are for the icon rail), and a Radix tooltip per row was a large
    // part of mounting the drawer on each open. The drawer is its own tree, so no trigger here ever gains a hint.
    if (isMobile) return button

    return (
      <Tooltip
        content={state === "collapsed" ? tooltip : undefined}
        side="right"
        align="center"
        delay={0}
      >
        {button}
      </Tooltip>
    )
  }
)
SidebarMenuButton.displayName = "SidebarMenuButton"

// A button next to this action needs pr-8 so its label clears it. That used to come from
// a group-has variant on the menu item (":has(action) button"), but that :has() rule made Chrome restyle the whole
// dashboard on every DOM change (each keystroke in the composer), so pass pr-8 where you use this.
const SidebarMenuAction = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & {
    asChild?: boolean
    showOnHover?: boolean
  }
>(({ className, asChild = false, showOnHover = false, ...props }, ref) => {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      ref={ref}
      data-sidebar="menu-action"
      className={cn(
        "absolute right-1 top-1.5 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground outline-hidden ring-sidebar-ring transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 peer-hover/menu-button:text-sidebar-accent-foreground [&>svg]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 lg:after:hidden",
        "peer-data-[size=sm]/menu-button:top-1",
        "peer-data-[size=default]/menu-button:top-1.5",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        showOnHover &&
          "group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 data-[state=open]:opacity-100 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground lg:opacity-0",
        className
      )}
      {...props}
    />
  )
})
SidebarMenuAction.displayName = "SidebarMenuAction"

const SidebarMenuBadge = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    data-sidebar="menu-badge"
    className={cn(
      "pointer-events-none absolute right-1 flex h-5 min-w-5 select-none items-center justify-center rounded-md px-1 text-xs font-medium tabular-nums text-sidebar-foreground",
      "peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[active=true]/menu-button:text-sidebar-accent-foreground",
      "peer-data-[size=sm]/menu-button:top-1",
      "peer-data-[size=default]/menu-button:top-1.5",
      "peer-data-[size=lg]/menu-button:top-2.5",
      "group-data-[collapsible=icon]:hidden",
      className
    )}
    {...props}
  />
))
SidebarMenuBadge.displayName = "SidebarMenuBadge"

const SidebarMenuSkeleton = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    showIcon?: boolean
  }
>(({ className, showIcon = false, ...props }, ref) => {
  // Random width between 50 to 90%.
  const [width] = React.useState(() => `${Math.floor(Math.random() * 40) + 50}%`)

  return (
    <div
      ref={ref}
      data-sidebar="menu-skeleton"
      className={cn("flex h-8 items-center gap-2 rounded-md px-2", className)}
      {...props}
    >
      {showIcon && (
        <Skeleton
          className="size-4 rounded-md"
          data-sidebar="menu-skeleton-icon"
        />
      )}
      <Skeleton
        className="h-4 max-w-(--skeleton-width) flex-1"
        data-sidebar="menu-skeleton-text"
        style={
          {
            "--skeleton-width": width,
          } as React.CSSProperties
        }
      />
    </div>
  )
})
SidebarMenuSkeleton.displayName = "SidebarMenuSkeleton"

const SidebarMenuSub = React.forwardRef<
  HTMLUListElement,
  React.ComponentProps<"ul">
>(({ className, ...props }, ref) => (
  <ul
    ref={ref}
    data-sidebar="menu-sub"
    className={cn(
      "ml-3.5 mr-0 flex min-w-0 translate-x-px flex-col gap-1 border-l border-sidebar-border px-2.5 py-0.5",
      "group-data-[collapsible=icon]:hidden",
      className
    )}
    {...props}
  />
))
SidebarMenuSub.displayName = "SidebarMenuSub"

const SidebarMenuSubItem = React.forwardRef<
  HTMLLIElement,
  React.ComponentProps<"li">
>(({ ...props }, ref) => <li ref={ref} {...props} />)
SidebarMenuSubItem.displayName = "SidebarMenuSubItem"

const SidebarMenuSubButton = React.forwardRef<
  HTMLAnchorElement,
  React.ComponentProps<"a"> & {
    asChild?: boolean
    size?: "sm" | "md"
    isActive?: boolean
  }
>(({ asChild = false, size = "md", isActive, className, ...props }, ref) => {
  const Comp = asChild ? Slot.Root : "a"

  return (
    <Comp
      ref={ref}
      data-sidebar="menu-sub-button"
      data-size={size}
      data-active={isActive}
      className={cn(
        "flex h-8 w-full -translate-x-px items-center gap-2 overflow-hidden rounded-md px-2 text-sidebar-foreground outline-hidden ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-sidebar-accent-foreground",
        "data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground",
        size === "sm" && "text-sm",
        size === "md" && "text-sm",
        "group-data-[collapsible=icon]:hidden",
        className
      )}
      {...props}
    />
  )
})
SidebarMenuSubButton.displayName = "SidebarMenuSubButton"

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarFooterSection,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupBack,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  DRILL_SLIDE,
  DRILL_SLIDE_TRANSITION,
  SIDEBAR_BACK_ROW_REACH,
  SIDEBAR_FIRST_ROW_REACH,
  SIDEBAR_NAV_UNDER_HEAD,
  sidebarMenuButtonVariants,
  useSidebar,
  useSidebarControls,
  useSidebarRoomFor,
}
