// A press's click follows its pointerup at once; the bound keeps a press that never clicks (a scroll, a right click, a
// drag) from swallowing a later click.
export const PRESS_CLICK_WINDOW_MS = 1000

const TAP_MOUSE_EVENTS = ["mousedown", "mouseup", "click"] as const

type PointerDownOutside = CustomEvent<{ originalEvent: PointerEvent }>

// Workaround: on a touch screen, Radix closes a menu, and a select's list, on the touchdown of a tap outside it, while
// the overlay still makes the page inert, so the touch lands on nothing live (the page root, a dialog's backdrop). Once
// the page is live again, the tap's mouse events and click land on whatever is under the finger (another row's Connect,
// a drawer's X), at once: menus and select lists close without an exit animation (`menuMotion`). Radix Dialog and
// Popover wait for the click before closing (deferPointerDownOutside); Radix Menu and Select do not pass that option on
// to their dismiss layer.
function dropStrayClicksOfTap(touch: PointerEvent) {
  const landed = touch.target
  if ((touch.pointerType !== "touch" && touch.pointerType !== "pen") || !(landed instanceof Element)) return
  const doc = landed.ownerDocument
  const isStray = (event: Event) =>
    event instanceof MouseEvent && event.detail > 0 &&
    (landed === doc.documentElement || !(event.target instanceof Node && (landed.contains(event.target) || event.target.contains(landed))))
  let expiry = 0
  const release = () => {
    window.clearTimeout(expiry)
    doc.removeEventListener("pointerdown", release, true)
    doc.removeEventListener("pointerup", endPress, true)
    doc.removeEventListener("pointercancel", endPress, true)
    for (const type of TAP_MOUSE_EVENTS) doc.removeEventListener(type, drop, true)
  }
  const endPress = (event: PointerEvent) => {
    if (event.pointerId !== touch.pointerId) return
    if (event.type === "pointercancel") release()
    else expiry = window.setTimeout(release, PRESS_CLICK_WINDOW_MS)
  }
  const drop = (event: Event) => {
    if (isStray(event)) {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.type === "click") release()
  }
  for (const type of TAP_MOUSE_EVENTS) doc.addEventListener(type, drop, true)
  doc.addEventListener("pointerdown", release, true)
  doc.addEventListener("pointerup", endPress, true)
  doc.addEventListener("pointercancel", endPress, true)
}

/**
 * An overlay's `onPointerDownOutside` that runs the caller's, then drops the mouse events and click of a touch or pen tap
 * that land somewhere other than where it went down, so a tap outside only closes the overlay. Mouse presses, and
 * keyboard and scripted clicks (detail 0), are never touched.
 */
export function dropStrayClicksOfOutsideTap<E extends PointerDownOutside>(onPointerDownOutside?: (event: E) => void) {
  return (event: E) => {
    onPointerDownOutside?.(event)
    dropStrayClicksOfTap(event.detail.originalEvent)
  }
}
