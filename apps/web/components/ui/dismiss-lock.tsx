"use client"

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"

type RegisterLock = () => () => void

const DismissLockContext = createContext<RegisterLock | null>(null)
const DismissLockedContext = createContext(false)

/** Set by Sheet and Dialog content around their children. */
export function DismissLockProvider({ lock, children }: { lock: { locked: boolean; register: RegisterLock }; children: ReactNode }) {
  return (
    <DismissLockContext.Provider value={lock.register}>
      <DismissLockedContext.Provider value={lock.locked}>{children}</DismissLockedContext.Provider>
    </DismissLockContext.Provider>
  )
}

/** True while something inside the nearest Sheet or Dialog holds the lock: a host's own Back or step jumps disable on it. */
export const useDismissLocked = (): boolean => useContext(DismissLockedContext)

/** The surface side: `locked` while any descendant holds a lock; pass it to `DismissLockProvider`. */
export function useDismissLockRegistry(): { locked: boolean; register: RegisterLock } {
  const [holders, setHolders] = useState(0)
  const register = useCallback<RegisterLock>(() => {
    setHolders((count) => count + 1)
    return () => setHolders((count) => count - 1)
  }, [])
  return { locked: holders > 0, register }
}

/**
 * While `locked`, the nearest Sheet or Dialog ignores Escape, outside clicks and its X: for work that closing would
 * lose, like a card payment in flight. A no-op outside one. The host's own buttons are the caller's to disable.
 */
export function useDismissLock(locked: boolean): void {
  const register = useContext(DismissLockContext)
  useEffect(() => (locked && register ? register() : undefined), [locked, register])
}

/** `useDismissLock` for the host that renders the Sheet or Dialog itself: place it inside the content. */
export function DismissLock({ locked }: { locked: boolean }): null {
  useDismissLock(locked)
  return null
}

/** A Radix dismiss handler that swallows the event while `blocked`, else defers to the caller's. */
export const guardDismiss =
  <E extends Event>(blocked: boolean, handler?: (event: E) => void) =>
  (event: E) => {
    if (blocked) event.preventDefault()
    else handler?.(event)
  }
