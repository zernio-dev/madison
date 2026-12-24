"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { cn } from "@/libs/utils/cn"

export interface DrawerStepEntry {
  /** With the Escape event when Escape asked; the step may prevent it. */
  back: (event?: KeyboardEvent) => void
  /** Called when the drawer holding the step closes, so the step does not come back with the next drawer. */
  dismiss: () => void
  /** Asked before the drawer's X closes it with the step open (a form with unsaved edits): false keeps it open. A plain `true` closes in the same tick. */
  confirmClose?: () => boolean | Promise<boolean>
}

export interface DrawerStepHost {
  layer: () => HTMLElement | null
  isOpen: () => boolean
  push: (entry: DrawerStepEntry) => () => void
  /** Holds the drawer's dismiss lock from a step rendered outside its tree (a payment in flight). */
  lockDismiss: () => () => void
}

const openHosts: DrawerStepHost[] = []

/** The drawer a step opened from outside any drawer's tree (a page sibling, a global opener) lands in: the last one opened that is not closing. */
export function topOpenDrawerHost(): DrawerStepHost | null {
  for (let i = openHosts.length - 1; i >= 0; i--) if (openHosts[i].isOpen()) return openHosts[i]
  return null
}

export function openDrawerCount(): number {
  return openHosts.filter((host) => host.isOpen()).length
}

const DrawerStepHostContext = createContext<DrawerStepHost | null>(null)

/** Whether a step covers the drawer's own view. A step itself starts without it. */
export const DrawerCoveredContext = createContext(false)

export const useNearestDrawerHost = (): DrawerStepHost | null => useContext(DrawerStepHostContext)

/**
 * A second drawer must not open over an open one: it must be a step of the open drawer
 * (`DrawerStepPortal`). Reported outside production so tests and the dev server surface it.
 */
function reportStackedDrawer() {
  if (process.env.NODE_ENV === "production") return
  console.error("[stacked-drawer] A drawer opened over another open drawer. Build it on DrawerShell, FormView or DetailView, or render it through DrawerStepPortal, so it becomes a step of the open drawer.")
}

/** SheetContent's side: the steps it shows over its own content, the newest on top; Escape and Back pop the newest. */
export function useDrawerStepHost(lockDismiss: () => () => void) {
  const [steps, setSteps] = useState<DrawerStepEntry[]>([])
  const stepsRef = useRef(steps)
  useEffect(() => {
    stepsRef.current = steps
  }, [steps])
  const layerRef = useRef<HTMLElement | null>(null)
  const push = useCallback((entry: DrawerStepEntry) => {
    setSteps((current) => [...current, entry])
    return () => setSteps((current) => current.filter((candidate) => candidate !== entry))
  }, [])
  const host = useMemo<DrawerStepHost>(() => ({
    layer: () => layerRef.current,
    isOpen: () => layerRef.current?.parentElement?.getAttribute("data-state") === "open",
    push,
    lockDismiss,
  }), [push, lockDismiss])
  const back = (event?: KeyboardEvent) => {
    const top = steps.at(-1)
    top?.back(event)
    return !!top
  }
  /** Every open step agrees to the drawer closing, the newest asked first; null when none has to ask (the X closes at once). */
  const confirmClose = (): Promise<boolean> | null => {
    let asking: Promise<boolean> | null = null
    for (const entry of [...steps].reverse()) {
      if (!entry.confirmClose) continue
      if (asking) {
        asking = asking.then((ok) => ok && entry.confirmClose!())
        continue
      }
      const answer = entry.confirmClose()
      if (answer !== true) asking = Promise.resolve(answer)
    }
    return asking
  }
  return { host, layerRef, stepsRef, active: steps.length > 0, depth: steps.length, back, confirmClose }
}

type HostState = ReturnType<typeof useDrawerStepHost>

/** Rendered inside the sheet's content: registers the drawer as open, holds the layer steps portal into, and hides the drawer's own view under a step. */
export function DrawerStepLayer({ state, children }: { state: HostState; children: ReactNode }) {
  const { host, layerRef, stepsRef, active, depth } = state
  useEffect(() => {
    if (openDrawerCount() > 0) reportStackedDrawer()
    openHosts.push(host)
    return () => {
      openHosts.splice(openHosts.indexOf(host), 1)
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- must dismiss the steps open at close, not the ones open when the effect ran; stepsRef tracks the latest
      stepsRef.current.forEach((entry) => entry.dismiss())
    }
  }, [host, stepsRef])
  useEffect(() => {
    const panels = Array.from(layerRef.current?.children ?? [])
    panels.forEach((panel, index) => panel.toggleAttribute("inert", index < panels.length - 1))
  }, [depth, layerRef])
  return (
    <DrawerStepHostContext.Provider value={host}>
      {/* Before the children, so the layer's ref is set when a child step that is open from the start looks for it. */}
      <div ref={(node) => { layerRef.current = node }} data-drawer-step-layer="" className={cn("absolute inset-0 z-[1] overflow-x-hidden bg-background look-v2:bg-popover", !active && "hidden")} />
      <div className={cn("contents", active && "invisible")} inert={active}><DrawerCoveredContext.Provider value={active}>{children}</DrawerCoveredContext.Provider></div>
    </DrawerStepHostContext.Provider>
  )
}
