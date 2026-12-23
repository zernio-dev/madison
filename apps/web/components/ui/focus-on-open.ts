const CANDIDATES = 'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]'
const TEXT_FIELD = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], input[type="number"], textarea, [contenteditable="true"]'

function tabbables(content: HTMLElement): HTMLElement[] {
  return [...content.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && (element.checkVisibility?.({ checkVisibilityCSS: true }) ?? element.getClientRects().length > 0)
  )
}

/** Shift+Tab from the focused panel itself would leave the overlay, since the focus trap only wraps from its first tabbable. */
function wrapShiftTabFromPanel(content: HTMLElement) {
  content.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || !event.shiftKey || document.activeElement !== content) return
    event.preventDefault()
    tabbables(content).at(-1)?.focus()
  })
}

/**
 * An overlay's `onOpenAutoFocus`, in place of Radix's focus on the first tabbable: a programmatic focus on a button
 * (the X) draws its keyboard ring even when the overlay was opened with the mouse. With `textField`, a text field that
 * comes first still takes focus. A caller's own handler runs first and wins by calling `preventDefault()`.
 */
export const focusContentOnOpen =
  ({ handler, textField }: { handler?: (event: Event) => void; textField: boolean }) =>
  (event: Event) => {
    handler?.(event)
    if (event.defaultPrevented || !(event.currentTarget instanceof HTMLElement)) return
    event.preventDefault()
    const content = event.currentTarget
    wrapShiftTabFromPanel(content)
    const first = textField ? tabbables(content).find((element) => !(element instanceof HTMLAnchorElement)) : undefined
    if (!first?.matches(TEXT_FIELD)) return content.focus({ preventScroll: true })
    first.focus({ preventScroll: true })
    if (first instanceof HTMLInputElement) first.select()
  }
