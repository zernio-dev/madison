import { useRef } from "react"

/**
 * For an overlay with no Radix trigger (opened from a table row or a page button): Radix returns focus only to its
 * trigger, so on close focus fell to the page. `remember` runs as it opens, `restore` is its `onCloseAutoFocus` and
 * `watchOutside` wraps its `onInteractOutside`. A caller's own close handler runs first and wins by calling
 * `preventDefault()`. An outside interaction that closes it, other than on its backdrop (`data-overlay-backdrop`), keeps
 * focus where the user put it, as Radix does for its trigger; one it stays open for on a row that opens a detail makes
 * that row the one focus returns to.
 */
export function useReturnFocusOnClose(onCloseAutoFocus?: (event: Event) => void) {
  const opener = useRef<HTMLElement | null>(null)
  const interactedOutside = useRef(false)
  const remember = () => {
    const active = document.activeElement
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null
    interactedOutside.current = false
  }
  const watchOutside =
    <E extends Event>(handler: (event: E) => void) =>
    (event: E) => {
      handler(event)
      if (!(event.target instanceof Element)) return
      if (!event.defaultPrevented) interactedOutside.current = !event.target.closest("[data-overlay-backdrop]")
      else opener.current = event.target.closest<HTMLElement>("[data-opens-detail]") ?? opener.current
    }
  const restore = (event: Event) => {
    onCloseAutoFocus?.(event)
    const target = opener.current
    const leftByOutsideInteraction = interactedOutside.current
    opener.current = null
    interactedOutside.current = false
    if (event.defaultPrevented || leftByOutsideInteraction || !target?.isConnected) return
    const active = document.activeElement
    const focusLost = !active || active === document.body || !active.isConnected
    if (!focusLost) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }
  return { remember, watchOutside, restore }
}
